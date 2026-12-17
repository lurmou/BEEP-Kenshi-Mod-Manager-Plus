//! Dual-mirror (GitHub / Gitee) concurrent head-start racing and speed-floor
//! streaming downloader.
//!
//! API JSON latency does not measure CDN transfer bandwidth (`api.github.com`
//! often responds in <1s while `release-assets` crawls at ~20 KB/s), and some
//! mirrors (such as Gitee's `foruda` attachment CDN) ignore HTTP `Range`.
//! Racing all same-version candidates concurrently over the first 64 KB solves
//! both: whichever CDN delivers valid non-HTML binary bytes fastest wins and
//! keeps its already-open TCP stream, while slower candidates are aborted right
//! away and retained as fallbacks in case the winner stalls mid-transfer.

use futures_util::future::{select, Either};
use futures_util::stream::{FuturesUnordered, StreamExt};
use std::future::Future;
use std::io::Write;
use std::path::Path;
use std::pin::Pin;
use std::time::{Duration, Instant};

pub type ChunkStream = Pin<Box<dyn futures_util::Stream<Item = Result<Vec<u8>, reqwest::Error>> + Send>>;

#[derive(Clone, Copy, Debug)]
pub struct StreamPolicy {
    pub warm_bytes: usize,
    pub warm_timeout: Duration,
    pub chunk_idle_timeout: Duration,
    pub stall_grace: Duration,
    pub min_bytes_per_sec: u64,
}

impl Default for StreamPolicy {
    fn default() -> Self {
        Self {
            warm_bytes: 64 * 1024,
            warm_timeout: Duration::from_secs(6),
            chunk_idle_timeout: Duration::from_secs(20),
            stall_grace: Duration::from_secs(8),
            min_bytes_per_sec: 24 * 1024,
        }
    }
}

pub struct WarmedStream {
    pub candidate_pos: usize,
    pub url: String,
    pub total_bytes: u64,
    pub prefix: Vec<u8>,
    pub stream: ChunkStream,
}

async fn with_deadline<F, T>(dur: Duration, fut: F) -> Result<T, ()>
where
    F: Future<Output = T>,
{
    let timer = std::pin::pin!(tokio::time::sleep(dur));
    let work = std::pin::pin!(fut);
    match select(work, timer).await {
        Either::Left((val, _)) => Ok(val),
        Either::Right((_, _)) => Err(()),
    }
}

async fn warm_one(
    client: &reqwest::Client,
    candidate_pos: usize,
    url: &str,
    expected_magic: Option<&[u8]>,
    policy: StreamPolicy,
) -> Result<WarmedStream, String> {
    let resp = with_deadline(policy.warm_timeout, client.get(url).send())
        .await
        .map_err(|()| format!("连接超时：{url}"))?
        .map_err(|e| format!("请求失败：{e}"))?;

    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if content_type.contains("text/html") {
        return Err("镜像返回了 HTML 页面而非二进制文件".into());
    }

    let total_bytes = resp.content_length().unwrap_or(0);
    let mut stream: ChunkStream = Box::pin(resp.bytes_stream().map(|r| r.map(|b| b.to_vec())));
    let mut prefix: Vec<u8> = Vec::with_capacity(policy.warm_bytes);
    let warm_start = Instant::now();

    while prefix.len() < policy.warm_bytes {
        let elapsed = warm_start.elapsed();
        let Some(remaining) = policy.warm_timeout.checked_sub(elapsed) else {
            return Err("预热测速超时".into());
        };
        let next = with_deadline(remaining, stream.next())
            .await
            .map_err(|()| "预热测速读取超时".to_string())?;
        match next {
            Some(Ok(chunk)) => {
                prefix.extend_from_slice(&chunk);
            }
            Some(Err(e)) => return Err(format!("下载流中断：{e}")),
            None => break,
        }
    }

    if prefix.is_empty() {
        return Err("镜像返回了空响应".into());
    }
    if let Some(magic) = expected_magic {
        if !prefix.starts_with(magic) {
            return Err("下载文件格式头校验不匹配".into());
        }
    }

    Ok(WarmedStream {
        candidate_pos,
        url: url.to_string(),
        total_bytes,
        prefix,
        stream,
    })
}

/// Concurrently open all `urls`, warm up to `policy.warm_bytes` per stream, and
/// return the fastest valid stream while dropping slower ones immediately.
pub async fn open_fastest_stream(
    client: &reqwest::Client,
    urls: &[String],
    expected_magic: Option<&[u8]>,
    policy: StreamPolicy,
) -> Result<WarmedStream, String> {
    if urls.is_empty() {
        return Err("未提供可用的下载地址".into());
    }
    if urls.len() == 1 {
        return warm_one(client, 0, &urls[0], expected_magic, policy).await;
    }

    let mut race: FuturesUnordered<_> = FuturesUnordered::new();
    for (idx, url) in urls.iter().enumerate() {
        race.push(warm_one(client, idx, url, expected_magic, policy));
    }

    let mut last_err = String::from("所有镜像源均不可用");
    while let Some(res) = race.next().await {
        match res {
            Ok(warm) => return Ok(warm),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

/// Windowed speed floor: throughput is judged per `stall_grace` window, not
/// as a whole-transfer average. A fast start followed by a trickle keeps the
/// cumulative average above the floor for minutes (5 MiB in the first second,
/// then 1 KiB/s, stays above 24 KiB/s for ~226 s), so an average-based check
/// never switches to the fallback mirror in time. Each window is judged on
/// the bytes that arrived inside it; the warmed prefix is excluded because it
/// was measured during the race, not during the drain. A burst that arrives
/// after a pause longer than one window is judged over the full elapsed span,
/// so bursty-but-healthy CDNs are not aborted for the pause alone.
struct SpeedFloor {
    grace: Duration,
    min_bytes_per_sec: u64,
    checkpoint_at: Instant,
    checkpoint_bytes: u64,
}

impl SpeedFloor {
    fn new(now: Instant, received: u64, policy: StreamPolicy) -> Self {
        Self {
            grace: policy.stall_grace,
            min_bytes_per_sec: policy.min_bytes_per_sec,
            checkpoint_at: now,
            checkpoint_bytes: received,
        }
    }

    /// Observe progress at `now`. Returns `Some(bps)` when the just-finished
    /// window ran below the floor, `None` while a window is still open or
    /// when it passed (the next window then starts from this observation).
    fn observe(&mut self, now: Instant, received: u64) -> Option<f64> {
        let elapsed = now.duration_since(self.checkpoint_at);
        if elapsed < self.grace {
            return None;
        }
        let bps = received.saturating_sub(self.checkpoint_bytes) as f64
            / elapsed.as_secs_f64().max(0.001);
        self.checkpoint_at = now;
        self.checkpoint_bytes = received;
        if bps < self.min_bytes_per_sec as f64 {
            Some(bps)
        } else {
            None
        }
    }
}

/// Drain an already-warmed stream to `dest_path`, aborting early if a faster
/// fallback candidate exists (`has_fallback == true`) and throughput drops below
/// `policy.min_bytes_per_sec` after `policy.stall_grace`.
pub async fn drain_stream_to_file<F>(
    mut warm: WarmedStream,
    dest_path: &Path,
    has_fallback: bool,
    policy: StreamPolicy,
    mut on_progress: F,
) -> Result<u64, String>
where
    F: FnMut(u64, u64),
{
    let mut file = std::fs::File::create(dest_path).map_err(|e| format!("创建临时文件失败：{e}"))?;
    file.write_all(&warm.prefix)
        .map_err(|e| format!("写入文件失败：{e}"))?;
    let mut received = warm.prefix.len() as u64;
    let total = warm.total_bytes;
    on_progress(received, total);

    let mut speed_floor = SpeedFloor::new(Instant::now(), received, policy);
    let mut last_emit = Instant::now();

    loop {
        let next = with_deadline(policy.chunk_idle_timeout, warm.stream.next())
            .await
            .map_err(|()| "下载数据流等待超时".to_string())?;

        match next {
            Some(Ok(chunk)) => {
                file.write_all(&chunk)
                    .map_err(|e| format!("写入文件失败：{e}"))?;
                received += chunk.len() as u64;

                if has_fallback {
                    if let Some(bps) = speed_floor.observe(Instant::now(), received) {
                        return Err(format!(
                            "当前源速度过慢（{:.1} KB/s），切换备用源",
                            bps / 1024.0
                        ));
                    }
                }

                if last_emit.elapsed() >= Duration::from_millis(150) {
                    last_emit = Instant::now();
                    on_progress(received, total);
                }
            }
            Some(Err(e)) => return Err(format!("下载流中断：{e}")),
            None => break,
        }
    }

    file.flush().map_err(|e| format!("刷新文件失败：{e}"))?;
    drop(file);
    on_progress(received, total);

    if total > 0 && received != total {
        return Err(format!("下载不完整（{received}/{total} 字节）"));
    }
    Ok(received)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write as IoWrite};
    use std::net::TcpListener;

    fn spawn_mock_http(
        delay_before_body: Duration,
        headers: &'static str,
        chunks: Vec<(Duration, Vec<u8>)>,
    ) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let chunks = chunks.clone();
                std::thread::spawn(move || {
                    let mut sock = stream;
                    let mut req_buf = [0u8; 1024];
                    let _ = sock.read(&mut req_buf);
                    if !delay_before_body.is_zero() {
                        std::thread::sleep(delay_before_body);
                    }
                    if sock.write_all(headers.as_bytes()).is_err() {
                        return;
                    }
                    let _ = sock.flush();
                    for (pause, data) in chunks {
                        if !pause.is_zero() {
                            std::thread::sleep(pause);
                        }
                        if sock.write_all(&data).is_err() {
                            return;
                        }
                        let _ = sock.flush();
                    }
                });
            }
        });
        format!("http://127.0.0.1:{}/asset.zip", addr.port())
    }

    #[test]
    fn race_picks_faster_valid_mirror_over_slow_and_html_mirrors() {
        let html_url = spawn_mock_http(
            Duration::ZERO,
            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 10\r\nConnection: close\r\n\r\n",
            vec![(Duration::ZERO, b"<html>hi".to_vec())],
        );
        let slow_url = spawn_mock_http(
            Duration::from_millis(800),
            "HTTP/1.1 200 OK\r\nContent-Type: application/zip\r\nContent-Length: 4096\r\nConnection: close\r\n\r\n",
            vec![(
                Duration::ZERO,
                [b'P', b'K', 3, 4]
                    .into_iter()
                    .chain(std::iter::repeat_n(b'S', 4092))
                    .collect(),
            )],
        );
        let fast_payload: Vec<u8> = [b'P', b'K', 3, 4]
            .into_iter()
            .chain(std::iter::repeat_n(b'F', 8188))
            .collect();
        let fast_url = spawn_mock_http(
            Duration::from_millis(10),
            "HTTP/1.1 200 OK\r\nContent-Type: application/zip\r\nContent-Length: 8192\r\nConnection: close\r\n\r\n",
            vec![(Duration::ZERO, fast_payload.clone())],
        );

        tauri::async_runtime::block_on(async move {
            let client = reqwest::Client::builder().no_proxy().build().unwrap();
            let policy = StreamPolicy {
                warm_bytes: 2048,
                warm_timeout: Duration::from_secs(2),
                chunk_idle_timeout: Duration::from_secs(2),
                stall_grace: Duration::from_secs(5),
                min_bytes_per_sec: 1024,
            };
            let urls = vec![slow_url, html_url, fast_url];
            let warm = open_fastest_stream(&client, &urls, Some(b"PK\x03\x04"), policy)
                .await
                .unwrap();
            assert_eq!(warm.candidate_pos, 2);

            let dest =
                std::env::temp_dir().join(format!("beep_mirror_fast_{}.zip", std::process::id()));
            let written = drain_stream_to_file(warm, &dest, true, policy, |_, _| {})
                .await
                .unwrap();
            assert_eq!(written, 8192);
            assert_eq!(std::fs::read(&dest).unwrap(), fast_payload);
            let _ = std::fs::remove_file(&dest);
        });
    }

    fn floor_policy() -> StreamPolicy {
        StreamPolicy {
            warm_bytes: 64 * 1024,
            warm_timeout: Duration::from_secs(6),
            chunk_idle_timeout: Duration::from_secs(20),
            stall_grace: Duration::from_secs(8),
            min_bytes_per_sec: 24 * 1024,
        }
    }

    #[test]
    fn speed_floor_judges_each_window_not_the_whole_transfer_average() {
        let policy = floor_policy();
        let t0 = Instant::now();
        // Warm prefix (64 KiB) is the checkpoint baseline, not drain progress.
        let mut floor = SpeedFloor::new(t0, 64 * 1024, policy);

        // Fast start: 5 MiB inside the first window passes at the boundary.
        let fast = 64 * 1024 + 5 * 1024 * 1024;
        assert_eq!(floor.observe(t0 + Duration::from_secs(8), fast), None);

        // Then a 1 KiB/s trickle: the next window must fail on its own bytes
        // even though the cumulative average is still far above the floor.
        let bps = floor
            .observe(t0 + Duration::from_secs(16), fast + 8 * 1024)
            .expect("trickle window must be judged below the floor");
        assert!(bps < 24.0 * 1024.0, "unexpected bps: {bps}");
    }

    #[test]
    fn speed_floor_healthy_forms_pass() {
        let policy = floor_policy();
        let t0 = Instant::now();

        // Slow from the start still fails in the first window.
        let mut floor = SpeedFloor::new(t0, 64 * 1024, policy);
        assert!(floor
            .observe(t0 + Duration::from_secs(8), 64 * 1024 + 80 * 1024)
            .is_some());

        // Steady above the floor passes window after window; observations
        // inside an open window never produce a verdict.
        let mut floor = SpeedFloor::new(t0, 0, policy);
        assert_eq!(floor.observe(t0 + Duration::from_secs(4), 0), None);
        assert_eq!(
            floor.observe(t0 + Duration::from_secs(8), 8 * 100 * 1024),
            None
        );
        assert_eq!(
            floor.observe(t0 + Duration::from_secs(16), 16 * 100 * 1024),
            None
        );

        // Exactly at the floor passes.
        let mut floor = SpeedFloor::new(t0, 0, policy);
        assert_eq!(
            floor.observe(t0 + Duration::from_secs(8), 8 * 24 * 1024),
            None
        );

        // Bursty CDN: a 1 MiB burst arriving after a 20 s pause is judged
        // over the whole 20 s span (still above the floor), not aborted
        // for the pause alone.
        let mut floor = SpeedFloor::new(t0, 0, policy);
        assert_eq!(
            floor.observe(t0 + Duration::from_secs(20), 1024 * 1024),
            None
        );
    }

    #[test]
    fn speed_floor_aborts_stalled_primary_when_fallback_exists() {
        let mut p1 = b"MZ".to_vec();
        p1.extend_from_slice(&[1u8; 64]);
        let trickle_url = spawn_mock_http(
            Duration::ZERO,
            "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 1000\r\nConnection: close\r\n\r\n",
            vec![
                (Duration::ZERO, p1),
                (Duration::from_millis(260), vec![2u8; 64]),
                (Duration::from_millis(260), vec![3u8; 64]),
            ],
        );

        tauri::async_runtime::block_on(async move {
            let client = reqwest::Client::builder().no_proxy().build().unwrap();
            let policy = StreamPolicy {
                warm_bytes: 32,
                warm_timeout: Duration::from_secs(2),
                chunk_idle_timeout: Duration::from_secs(2),
                stall_grace: Duration::from_millis(120),
                min_bytes_per_sec: 100 * 1024,
            };
            let urls = vec![trickle_url];
            let warm = open_fastest_stream(&client, &urls, Some(b"MZ"), policy)
                .await
                .unwrap();
            let dest =
                std::env::temp_dir().join(format!("beep_mirror_slow_{}.exe", std::process::id()));
            let err = drain_stream_to_file(warm, &dest, true, policy, |_, _| {})
                .await
                .unwrap_err();
            assert!(err.contains("速度过慢"), "unexpected err: {err}");
            let _ = std::fs::remove_file(&dest);
        });
    }
}
