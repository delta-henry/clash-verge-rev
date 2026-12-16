use super::{CmdResult, WithErrorCode as _, coded_error};
use crate::{
    config::{
        Config, PrfOption, build_remote_profile,
        profiles::{append_profile, save_committed_profiles},
    },
    core::{
        handle,
        sub_store::{SubStoreEntries, SubStoreManager, SubStoreStatus, build_entry_download_path, normalize_base_url},
        timer::Timer,
    },
};
use clash_verge_logging::{Type, logging, logging_error};
use tristr::alias::String as TriString;

#[tauri::command]
#[specta::specta]
pub async fn get_sub_store_status() -> CmdResult<SubStoreStatus> {
    SubStoreManager::global()
        .status()
        .await
        .with_error_code("SUB_STORE_STATUS_FAILED")
}

#[tauri::command]
#[specta::specta]
pub async fn ensure_sub_store_services() -> CmdResult<SubStoreStatus> {
    SubStoreManager::global()
        .ensure_services()
        .await
        .with_error_code("SUB_STORE_START_FAILED")
}

#[tauri::command]
#[specta::specta]
pub async fn restart_sub_store_services() -> CmdResult<SubStoreStatus> {
    SubStoreManager::global()
        .restart()
        .await
        .with_error_code("SUB_STORE_RESTART_FAILED")
}

#[tauri::command]
#[specta::specta]
pub async fn stop_sub_store_services() -> CmdResult<SubStoreStatus> {
    let manager = SubStoreManager::global();
    manager.stop_all().await;
    manager.status().await.with_error_code("SUB_STORE_STOP_FAILED")
}

#[tauri::command]
#[specta::specta]
pub async fn download_sub_store_assets() -> CmdResult<SubStoreStatus> {
    SubStoreManager::global()
        .download_assets()
        .await
        .with_error_code("SUB_STORE_DOWNLOAD_FAILED")
}

#[tauri::command]
#[specta::specta]
pub async fn download_sub_store_node() -> CmdResult<SubStoreStatus> {
    SubStoreManager::global()
        .download_managed_node()
        .await
        .with_error_code("SUB_STORE_NODE_DOWNLOAD_FAILED")
}

#[tauri::command]
#[specta::specta]
pub async fn list_sub_store_entries() -> CmdResult<SubStoreEntries> {
    SubStoreManager::global()
        .list_entries()
        .await
        .with_error_code("SUB_STORE_LIST_FAILED")
}

#[tauri::command]
#[specta::specta]
pub async fn trigger_sub_store_backup(action: String) -> CmdResult {
    SubStoreManager::global()
        .trigger_backup_action(&action)
        .await
        .with_error_code("SUB_STORE_BACKUP_ACTION_FAILED")
}

#[tauri::command]
#[specta::specta]
pub async fn import_sub_store_profile(
    kind: String,
    name: String,
    display_name: Option<String>,
    use_proxy: Option<bool>,
) -> CmdResult {
    let download_path = build_entry_download_path(&kind, &name).with_error_code("PROFILE_IMPORT_FAILED")?;
    let (use_custom, custom_url) = {
        let verge = Config::verge().await;
        let data = verge.data_arc();
        (
            data.use_custom_sub_store.unwrap_or(false),
            data.custom_sub_store_url.as_deref().map_or_default(normalize_base_url),
        )
    };

    let (source_url, option) = if use_custom {
        if custom_url.is_empty() {
            return Err(coded_error(
                "PROFILE_IMPORT_FAILED",
                "Custom Sub-Store backend URL is not configured",
            ));
        }
        let suffix = if kind == "file" { "" } else { "?target=ClashMeta" };
        (
            format!("{custom_url}{download_path}{suffix}"),
            PrfOption {
                self_proxy: use_proxy,
                with_proxy: Some(false),
                ..Default::default()
            },
        )
    } else {
        (
            download_path,
            PrfOption {
                sub_store: Some(true),
                self_proxy: use_proxy,
                with_proxy: Some(false),
                ..Default::default()
            },
        )
    };

    let profile_name: TriString = display_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(name.as_str())
        .into();

    let mut item = build_remote_profile(&source_url, Some(&profile_name), None, Some(&option))
        .await
        .map_err(|err| {
            logging!(error, Type::Cmd, "Failed to import Sub-Store profile: {err:#}");
            coded_error("PROFILE_IMPORT_FAILED", format!("导入 Sub-Store 订阅失败: {err:#}"))
        })?;

    append_profile(&mut item)
        .await
        .with_error_code("PROFILE_IMPORT_FAILED")?;
    save_committed_profiles()
        .await
        .with_error_code("PROFILE_IMPORT_FAILED")?;
    logging_error!(Type::Timer, Timer::global().refresh().await);

    if let Some(uid) = &item.uid {
        handle::Handle::notify_profile_changed(uid);
    }

    Ok(())
}
