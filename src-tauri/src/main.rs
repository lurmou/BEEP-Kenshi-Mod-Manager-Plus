#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod mods;

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            commands::platform,
            commands::get_config,
            commands::save_config,
            commands::save_load_order,
            commands::get_packs,
            commands::save_pack,
            commands::delete_pack,
            commands::load_mod_database,
            commands::save_mod_database,
            mods::discover_mods,
        ])
        .run(tauri::generate_context!())
        .expect("error while running BEEP Kenshi Mod Manager Plus");
}
