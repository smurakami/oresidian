mod error;
mod vault;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let vault = vault::load_or_choose_vault(app.handle())?;
            app.asset_protocol_scope()
                .allow_directory(vault.root(), true)?;
            let vault_root = vault.root();
            app.manage(vault);
            vault::start_vault_watcher(app.handle().clone(), vault_root)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            vault::get_vault_info,
            vault::get_vault_appearance,
            vault::read_note,
            vault::write_note,
            vault::rename_note,
            vault::list_vault_tree,
            vault::create_note,
            vault::import_media,
            vault::duplicate_note,
            vault::move_note_to_trash,
            vault::search_vault,
            vault::query_dataview,
            vault::resolve_media,
            vault::open_external_url,
            vault::open_media,
            vault::open_vault_settings,
            vault::choose_vault
        ])
        .run(tauri::generate_context!())
        .expect("error while running Oresidian");
}
