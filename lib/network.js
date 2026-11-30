// HTTP/HTTPS proxy support for outbound requests.
//
// Why this exists: Node's https module ignores the Windows system proxy, so a user
// running Clash / v2rayN / Shadowsocks still gets a timeout reaching GitHub unless
// the tool runs in TUN mode. Electron's net module follows the system proxy, but the
// updater and the Workshop fetcher are plain Node https calls.
//
// Only HTTP proxies (the kind Clash exposes on 7890 and v2rayN on 10809) can be
// tunnelled this way: HTTPS through an HTTP proxy requires CONNECT plus a TLS wrap
// that https.Agent does not do for us.
const https = require('https');
const net = require('net');
const tls = require('tls');
const { URL } = require('url');

let proxyUrl = '';
let cachedAgent = null;
let cachedFor = null;

class HttpProxyAgent extends https.Agent {
  constructor(target) {
    super({ keepAlive: false });
    this.proxy = new URL(target);
  }

  // The agent returns a socket that is already talking TLS to the target; https will
  // use it as-is instead of opening a direct connection.
  createConnection(options, callback) {
    const targetHost = options.host;
    const targetPort = options.port || 443;
    const proxyPort = Number(this.proxy.port) || 80;
    const proxyHost = this.proxy.hostname;

    const socket = net.connect(proxyPort, proxyHost, () => {
      let head = `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\n`;
      head += `Host: ${targetHost}:${targetPort}\r\n`;
      if (this.proxy.username) {
        const user = decodeURIComponent(this.proxy.username);
        const pass = decodeURIComponent(this.proxy.password || '');
        head += `Proxy-Authorization: Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}\r\n`;
      }
      head += '\r\n';
      socket.write(head);
    });

    let buf = Buffer.alloc(0);
    const fail = (err) => {
      socket.removeAllListeners();
      socket.destroy();
      callback(err);
    };

    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const sep = buf.indexOf('\r\n\r\n');
      if (sep === -1) {
        if (buf.length > 8192) fail(new Error('Proxy response too long'));
        return;
      }
      socket.removeListener('data', onData);

      const statusLine = buf.slice(0, sep).toString('latin1').split('\r\n')[0];
      if (!/\s200\b/.test(statusLine)) {
        fail(new Error(`Proxy refused CONNECT: ${statusLine}`));
        return;
      }

      const leftover = buf.slice(sep + 4);
      const secure = tls.connect({ socket, servername: targetHost });
      if (leftover.length) secure.unshift(leftover);
      secure.once('secureConnect', () => callback(null, secure));
      secure.once('error', (err) => callback(err));
    };

    socket.once('error', (err) => fail(err));
    socket.on('data', onData);
  }
}

function setProxy(url) {
  const next = String(url || '').trim();
  if (next === proxyUrl) return;
  proxyUrl = next;
  cachedAgent = null;
  cachedFor = null;
}

function getProxy() {
  return proxyUrl;
}

// Returns undefined when no proxy is configured, which keeps https on its default
// path — identical behaviour to before this feature existed.
function getAgent() {
  if (!proxyUrl) return undefined;
  if (cachedFor === proxyUrl && cachedAgent) return cachedAgent;
  cachedAgent = new HttpProxyAgent(proxyUrl);
  cachedFor = proxyUrl;
  return cachedAgent;
}

// Quick reachability check for the settings dialog: can we complete a CONNECT tunnel
// to the update endpoint at all?
function testProxy(url = 'https://api.github.com') {
  return new Promise((resolve) => {
    if (!proxyUrl) return resolve({ ok: false, error: 'No proxy configured' });
    let settled = false;
    const done = (payload) => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };
    const req = https.get(url, { agent: getAgent(), timeout: 8000 }, (res) => {
      res.resume();
      done({ ok: true, status: res.statusCode });
    });
    req.on('timeout', () => { req.destroy(); done({ ok: false, error: 'Timed out after 8s' }); });
    req.on('error', (err) => done({ ok: false, error: err.message }));
  });
}

module.exports = { setProxy, getProxy, getAgent, testProxy };
