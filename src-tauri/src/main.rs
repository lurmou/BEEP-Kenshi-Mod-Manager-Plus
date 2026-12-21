#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{Emitter, Manager};

mod binary_parser;
mod commands;
mod commands_ecosystem;
mod commands_feedback;
mod commands_fs;
mod commands_launch;
mod commands_links;
mod commands_network;
mod commands_shell;
mod commands_webview;
mod conflict;
mod crash_doctor;
mod kenshi_assets;
mod kenshi_patch;
mod mirror;
mod mod_fixer;
mod mods;
mod patcher_interop;
mod state;
mod steam;
mod steam_ugc;
mod updater;

fn main() {
    // Must run before tauri_plugin_single_instance so the short-lived Steamworks
    // UGC subprocess executes in isolation and exits immediately (~1s).
    if let Some(code) = steam_ugc::maybe_run_cli_worker() {
        std::process::exit(code);
    }

    // Elevated relaunch copy: wait for the predecessor to exit before the
    // single-instance plugin would reject this process as a second instance.
    commands_launch::wait_for_predecessor();

    tauri::Builder::default()
        // Must be the first plugin: a second launch should focus the existing
        // window instead of starting another manager on the same mods.cfg.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .setup(|app| {
            log::info!(
                "BEEP Kenshi Mod Manager Plus {} starting",
                env!("CARGO_PKG_VERSION")
            );
            state::init(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    if state::has_unsaved_changes() && !state::is_close_allowed() {
                        api.prevent_close();
                        let _ = window.emit("app-close-requested", ());
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::platform,
            commands::validate_game_path,
            commands::set_unsaved_changes,
            commands::confirm_close,
            commands::get_config,
            commands::save_config,
            commands::save_load_order,
            commands::list_load_order_backups,
            commands::restore_load_order_backup,
            commands::get_packs,
            commands::save_pack,
            commands::delete_pack,
            commands::load_mod_database,
            commands::save_mod_database,
            commands_fs::pick_folder,
            commands_fs::open_file_dialog,
            commands_fs::save_file_dialog,
            commands_fs::write_file,
            commands_fs::allow_asset_file,
            commands_launch::launch_game,
            commands_launch::launch_fcs,
            commands_launch::relaunch_as_admin,
            commands_shell::get_app_version,
            commands_shell::open_external,
            commands_shell::show_in_folder,
            commands_shell::open_mods_folder,
            commands_shell::create_desktop_shortcut,
            commands_links::check_mod_links,
            commands_links::create_mod_links,
            commands_links::remove_mod_links,
            commands_links::set_duplicate_primary,
            commands_webview::open_embedded_panel,
            commands_webview::set_embedded_bounds,
            commands_webview::show_embedded_panel,
            commands_webview::hide_embedded_panel,
            commands_webview::close_embedded_panel,
            steam::detect_steam,
            steam_ugc::check_steam_ugc_ready,
            steam_ugc::subscribe_workshop_items,
            steam_ugc::unsubscribe_workshop_items,
            commands_network::fetch_workshop_details,
            commands_network::fetch_steam_collection,
            commands_network::find_missing_dependencies,
            commands_network::test_proxy,
            commands_feedback::submit_feedback,
            commands_feedback::get_feedback_status,
            commands_ecosystem::discover_translate_providers,
            commands_ecosystem::ensure_translate_provider,
            commands_ecosystem::open_translate_provider_ui,
            commands_ecosystem::eco_translate_preview,
            commands_ecosystem::eco_translate_sync,
            commands_ecosystem::eco_translate_cancel,
            commands_ecosystem::check_unilang_update,
            commands_ecosystem::install_unilang_extension,
            commands_ecosystem::import_local_unilang_exe,
            updater::check_for_update,
            updater::download_update,
            updater::trigger_steam_workshop_update,
            mods::discover_mods,
            conflict::generate_conflicts,
            conflict::cancel_conflicts,
            conflict::invalidate_conflict_cache,
            conflict::diff_sector,
            conflict::diff_sector_conflict,
            crash_doctor::diagnose_crashes,
            patcher_interop::detect_external_tools,
            patcher_interop::run_kenshi_patcher,
            patcher_interop::launch_kenshi_fixer,
            patcher_interop::install_dotnet9_desktop,
            mod_fixer::scan_dangling_references,
            mod_fixer::generate_autofix_patch,
        ])
        .run(tauri::generate_context!())
        .expect("error while running BEEP Kenshi Mod Manager Plus");
}
