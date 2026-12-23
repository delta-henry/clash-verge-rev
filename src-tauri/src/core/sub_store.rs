use crate::{
    config::{Config, IVerge, MixedPort},
    process::AsyncHandler,
    utils::{
        dirs,
        network::{NetworkManager, ProxyType},
    },
};
use anyhow::{Context as _, Result, bail};
use clash_verge_logging::{Type, logging};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::{Component, Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::OnceLock,
    time::Duration,
};
use tauri::Url;
use tokio::sync::{Mutex, oneshot};
use warp::Filter as _;

const BACKEND_RELEASE_URL: &str =
    "https://github.com/sub-store-org/Sub-Store/releases/latest/download/sub-store.bundle.js";
const BACKEND_API_LATEST_URL: &str = "https://api.github.com/repos/sub-store-org/Sub-Store/releases/latest";
const FRONTEND_RELEASE_URL: &str =
    "https://github.com/sub-store-org/Sub-Store-Front-End/releases/latest/download/dist.zip";
const FRONTEND_API_LATEST_URL: &str = "https://api.github.com/repos/sub-store-org/Sub-Store-Front-End/releases/latest";
const NODE_DIST_INDEX_URL: &str = "https://nodejs.org/dist/index.json";
const FALLBACK_NODE_VERSION: &str = "v22.15.0";

const DEFAULT_BACKEND_PORT: u16 = 38324;
const DEFAULT_FRONTEND_PORT: u16 = 14122;
const PORT_SCAN_LIMIT: u16 = 200;
const DOWNLOAD_STALL_SECS: u64 = 30;
const DOWNLOAD_TIMEOUT_SECS: u64 = 120;
const MAX_ASSET_BYTES: usize = 32 * 1024 * 1024;
const MAX_NODE_ARCHIVE_BYTES: usize = 128 * 1024 * 1024;
const MAX_LOG_FILE_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct SubStoreStatus {
    pub enabled: bool,
    pub use_custom_backend: bool,
    pub backend_running: bool,
    pub backend_healthy: bool,
    pub backend_port: Option<u16>,
    pub backend_url: Option<String>,
    pub frontend_running: bool,
    pub frontend_port: Option<u16>,
    pub frontend_url: Option<String>,
    pub backend_installed: bool,
    pub frontend_installed: bool,
    pub backend_version: Option<String>,
    pub frontend_version: Option<String>,
    pub node_available: bool,
    pub node_path: Option<String>,
    pub node_version: Option<String>,
    pub node_source: String,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct SubStoreEntry {
    pub kind: String,
    pub name: String,
    pub display_name: String,
    pub icon: Option<String>,
    pub tags: Vec<String>,
    pub download_path: String,
    pub download_url: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
pub struct SubStoreEntries {
    pub subs: Vec<SubStoreEntry>,
    pub collections: Vec<SubStoreEntry>,
    pub files: Vec<SubStoreEntry>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct SubStoreMeta {
    backend_version: Option<String>,
    frontend_version: Option<String>,
    updated_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SubStoreSettings {
    enabled: bool,
    use_custom_backend: bool,
    custom_backend_url: String,
    host: String,
    use_proxy: bool,
    node_path: String,
    sync_cron: String,
    download_cron: String,
    upload_cron: String,
}

impl SubStoreSettings {
    fn from_verge(verge: &IVerge) -> Self {
        let host = verge
            .sub_store_host
            .as_deref()
            .map(str::trim)
            .filter(|h| !h.is_empty())
            .unwrap_or("127.0.0.1")
            .to_owned();
        let custom_backend_url = verge.custom_sub_store_url.as_deref().map_or_default(normalize_base_url);
        Self {
            enabled: verge.enable_sub_store.unwrap_or(false),
            use_custom_backend: verge.use_custom_sub_store.unwrap_or(false),
            custom_backend_url,
            host,
            use_proxy: verge.sub_store_use_proxy.unwrap_or(false),
            node_path: verge
                .sub_store_node_path
                .as_deref()
                .map_or_default(normalize_node_path_input),
            sync_cron: verge
                .sub_store_backend_sync_cron
                .as_deref()
                .unwrap_or_default()
                .trim()
                .to_owned(),
            download_cron: verge
                .sub_store_backend_download_cron
                .as_deref()
                .unwrap_or_default()
                .trim()
                .to_owned(),
            upload_cron: verge
                .sub_store_backend_upload_cron
                .as_deref()
                .unwrap_or_default()
                .trim()
                .to_owned(),
        }
    }
}

#[derive(Debug, Clone)]
struct NodeResolution {
    path: PathBuf,
    version: Option<String>,
    source: &'static str,
}

struct BackendHandle {
    child: Child,
    #[cfg(windows)]
    job: Option<std::os::windows::io::OwnedHandle>,
    port: u16,
    host: String,
    use_proxy: bool,
    node_path: PathBuf,
    sync_cron: String,
    download_cron: String,
    upload_cron: String,
}

struct FrontendHandle {
    port: u16,
    host: String,
    shutdown: Option<oneshot::Sender<()>>,
    task: Option<tauri::async_runtime::JoinHandle<()>>,
}

#[derive(Default)]
struct SubStoreState {
    backend: Option<BackendHandle>,
    frontend: Option<FrontendHandle>,
    last_error: Option<String>,
}

pub struct SubStoreManager {
    // Serializes lifecycle mutations (reconcile/start/stop/download) so concurrent
    // config patches and explicit ensure calls cannot race and spawn duplicate processes.
    op_lock: Mutex<()>,
    state: Mutex<SubStoreState>,
}

static INSTANCE: OnceLock<SubStoreManager> = OnceLock::new();

impl SubStoreManager {
    pub fn global() -> &'static Self {
        INSTANCE.get_or_init(|| Self {
            op_lock: Mutex::new(()),
            state: Mutex::new(SubStoreState::default()),
        })
    }

    pub async fn init_from_config(&self) {
        let _op_guard = self.op_lock.lock().await;
        let settings = current_settings().await;
        if !settings.enabled {
            return;
        }
        let _ = seed_prebundled_assets();
        if let Err(err) = self.reconcile_inner(&settings, false).await {
            logging!(warn, Type::Setup, "Sub-Store startup skipped or degraded: {err:#}");
        }
        drop(_op_guard);
    }

    pub async fn reconcile_from_config(&self) -> Result<SubStoreStatus> {
        let _op_guard = self.op_lock.lock().await;
        let settings = current_settings().await;
        let _ = seed_prebundled_assets();
        if let Err(err) = self.reconcile_inner(&settings, false).await {
            let mut state = self.state.lock().await;
            state.last_error = Some(format!("{err:#}"));
            drop(state);
            logging!(warn, Type::Core, "Sub-Store reconcile warning: {err:#}");
        }
        drop(_op_guard);
        self.status().await
    }

    pub async fn ensure_services(&self) -> Result<SubStoreStatus> {
        let _op_guard = self.op_lock.lock().await;
        let settings = current_settings().await;
        if !settings.enabled {
            drop(_op_guard);
            return self.status().await;
        }
        let _ = seed_prebundled_assets();
        let need_assets = !is_frontend_installed() || (!settings.use_custom_backend && !is_backend_installed());
        if need_assets {
            download_assets_files().await?;
        }
        self.reconcile_inner(&settings, true).await?;
        drop(_op_guard);
        self.status().await
    }

    pub async fn restart(&self) -> Result<SubStoreStatus> {
        let _op_guard = self.op_lock.lock().await;
        self.stop_all_locked().await;
        let settings = current_settings().await;
        if settings.enabled {
            let _ = seed_prebundled_assets();
            self.reconcile_inner(&settings, true).await?;
        }
        drop(_op_guard);
        self.status().await
    }

    pub async fn stop_all(&self) {
        let _op_guard = self.op_lock.lock().await;
        self.stop_all_locked().await;
        drop(_op_guard);
    }

    async fn stop_all_locked(&self) {
        let (backend, frontend) = {
            let mut state = self.state.lock().await;
            (state.backend.take(), state.frontend.take())
        };
        stop_frontend_handle_async(frontend).await;
        stop_backend_handle(backend).await;
    }

    /// Best-effort synchronous stop used during bounded session-ending cleanup.
    pub fn stop_all_blocking(&self) {
        if let Ok(mut state) = self.state.try_lock() {
            stop_frontend_handle_blocking(state.frontend.take());
            if let Some(mut backend) = state.backend.take() {
                terminate_backend_sync(&mut backend);
            }
        }
    }

    pub async fn download_assets(&self) -> Result<SubStoreStatus> {
        let _op_guard = self.op_lock.lock().await;
        self.stop_all_locked().await;
        download_assets_files().await?;
        let settings = current_settings().await;
        if settings.enabled {
            let _ = self.reconcile_inner(&settings, false).await;
        }
        drop(_op_guard);
        self.status().await
    }

    pub async fn download_managed_node(&self) -> Result<SubStoreStatus> {
        let _op_guard = self.op_lock.lock().await;
        let backend_was_running = {
            let mut state = self.state.lock().await;
            state.backend.take()
        };
        stop_backend_handle(backend_was_running).await;
        download_managed_node_runtime().await?;
        let settings = current_settings().await;
        if settings.enabled && !settings.use_custom_backend {
            let _ = self.reconcile_inner(&settings, false).await;
        }
        drop(_op_guard);
        self.status().await
    }

    pub async fn status(&self) -> Result<SubStoreStatus> {
        let settings = current_settings().await;
        let (backend_port, frontend_port, last_error) = {
            let mut state = self.state.lock().await;
            prune_exited_backend(&mut state);
            (
                state.backend.as_ref().map(|b| b.port),
                state.frontend.as_ref().map(|f| f.port),
                state.last_error.clone(),
            )
        };

        let backend_url = if settings.use_custom_backend {
            (!settings.custom_backend_url.is_empty()).then_some(settings.custom_backend_url.clone())
        } else {
            backend_port.map(|port| format!("http://127.0.0.1:{port}"))
        };

        let frontend_url = frontend_port.map(|port| format!("http://127.0.0.1:{port}"));
        let backend_healthy = match backend_url.as_deref() {
            Some(url) if settings.enabled => check_backend_health(url).await,
            _ => false,
        };

        let node = detect_node_runtime(&settings.node_path).await;
        let meta = read_meta();

        Ok(SubStoreStatus {
            enabled: settings.enabled,
            use_custom_backend: settings.use_custom_backend,
            backend_running: backend_port.is_some(),
            backend_healthy,
            backend_port,
            backend_url,
            frontend_running: frontend_port.is_some(),
            frontend_port,
            frontend_url,
            backend_installed: is_backend_installed(),
            frontend_installed: is_frontend_installed(),
            backend_version: meta.backend_version,
            frontend_version: meta.frontend_version,
            node_available: node.is_some(),
            node_path: node.as_ref().map(|n| n.path.to_string_lossy().into_owned()),
            node_version: node.as_ref().and_then(|n| n.version.clone()),
            node_source: node.map_or_else(|| "none".to_owned(), |n| n.source.to_owned()),
            last_error,
        })
    }

    pub async fn list_entries(&self) -> Result<SubStoreEntries> {
        let base_url = self.active_backend_base_url(true).await?;
        let (subs, collections, files) = tokio::try_join!(
            fetch_entry_list(&base_url, "/api/subs", "sub"),
            fetch_entry_list(&base_url, "/api/collections", "collection"),
            fetch_entry_list(&base_url, "/api/files", "file"),
        )?;
        Ok(SubStoreEntries {
            subs,
            collections,
            files,
        })
    }

    pub async fn trigger_backup_action(&self, action: &str) -> Result<()> {
        let endpoint = match action {
            "upload" => "/api/utils/backup?action=upload",
            "download" => "/api/utils/backup?action=download",
            "sync" => "/api/sync/artifacts",
            other => bail!("unsupported Sub-Store backup action: {other}"),
        };
        let base_url = self.active_backend_base_url(true).await?;
        let base = normalize_base_url(&base_url);
        let url = format!("{base}{endpoint}");
        let mut builder = reqwest::Client::builder().timeout(Duration::from_secs(60));
        if is_loopback_url(&base) {
            builder = builder.no_proxy();
        }
        let client = builder.build()?;
        let resp = client
            .get(&url)
            .send()
            .await
            .with_context(|| format!("failed to call Sub-Store {action} endpoint"))?;
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        parse_sub_store_action_response(status, &body, action)
    }

    /// Resolves a built-in Sub-Store relative path (`/download/...` or `/api/file/...`) or URL
    /// into a live request URL targeting the running backend.
    pub async fn resolve_subscription_url(&self, raw_url: &str, use_proxy: bool) -> Result<String> {
        let trimmed = raw_url.trim();
        let mut parsed = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
            Url::parse(trimmed).context("invalid Sub-Store URL")?
        } else {
            let base = self.active_backend_base_url(true).await?;
            let path = if trimmed.starts_with('/') {
                trimmed.to_owned()
            } else {
                format!("/{trimmed}")
            };
            Url::parse(&format!("{base}{path}")).context("failed to build Sub-Store download URL")?
        };

        let is_download_path = parsed.path().starts_with("/download/");
        let mut pairs: Vec<(String, String)> = parsed
            .query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();

        if is_download_path && !pairs.iter().any(|(k, _)| k == "target") {
            pairs.push(("target".to_owned(), "ClashMeta".to_owned()));
        }
        if !pairs.iter().any(|(k, _)| k == "noCache") {
            pairs.push(("noCache".to_owned(), "true".to_owned()));
        }
        if use_proxy && !pairs.iter().any(|(k, _)| k == "proxy") {
            let mixed_port = MixedPort::desired().await;
            if mixed_port != 0 {
                pairs.push(("proxy".to_owned(), format!("http://127.0.0.1:{mixed_port}")));
            }
        }

        parsed.set_query(None);
        {
            let mut query = parsed.query_pairs_mut();
            for (key, value) in pairs {
                query.append_pair(&key, &value);
            }
        }
        Ok(parsed.to_string())
    }

    pub async fn active_backend_base_url(&self, ensure_started: bool) -> Result<String> {
        let settings = current_settings().await;
        if settings.use_custom_backend {
            if settings.custom_backend_url.is_empty() {
                bail!("Custom Sub-Store backend URL is empty");
            }
            return Ok(settings.custom_backend_url);
        }

        if let Some(port) = self.live_backend_port().await {
            return Ok(format!("http://127.0.0.1:{port}"));
        }

        if ensure_started && settings.enabled {
            self.ensure_services().await?;
            if let Some(port) = self.live_backend_port().await {
                return Ok(format!("http://127.0.0.1:{port}"));
            }
        }

        bail!("Built-in Sub-Store backend is not running")
    }

    async fn live_backend_port(&self) -> Option<u16> {
        let mut state = self.state.lock().await;
        prune_exited_backend(&mut state);
        state.backend.as_ref().map(|b| b.port)
    }

    async fn reconcile_inner(&self, settings: &SubStoreSettings, strict: bool) -> Result<()> {
        if !settings.enabled {
            self.stop_all_locked().await;
            let mut state = self.state.lock().await;
            state.last_error = None;
            drop(state);
            return Ok(());
        }

        self.reconcile_frontend(settings, strict).await?;
        self.reconcile_backend(settings, strict).await?;

        let mut state = self.state.lock().await;
        state.last_error = None;
        drop(state);
        Ok(())
    }

    async fn reconcile_frontend(&self, settings: &SubStoreSettings, strict: bool) -> Result<()> {
        if !is_frontend_installed() {
            let old = {
                let mut state = self.state.lock().await;
                state.frontend.take()
            };
            stop_frontend_handle_async(old).await;
            if strict {
                bail!("Sub-Store frontend assets are not installed");
            }
            return Ok(());
        }

        let needs_restart = {
            let state = self.state.lock().await;
            state.frontend.as_ref().is_none_or(|f| f.host != settings.host)
        };
        if !needs_restart {
            return Ok(());
        }

        let old = {
            let mut state = self.state.lock().await;
            state.frontend.take()
        };
        stop_frontend_handle_async(old).await;

        let handle = start_frontend_server(&settings.host)?;
        let mut state = self.state.lock().await;
        state.frontend = Some(handle);
        drop(state);
        Ok(())
    }

    async fn reconcile_backend(&self, settings: &SubStoreSettings, strict: bool) -> Result<()> {
        if settings.use_custom_backend {
            let old = {
                let mut state = self.state.lock().await;
                state.backend.take()
            };
            stop_backend_handle(old).await;
            return Ok(());
        }

        if !is_backend_installed() {
            if strict {
                bail!("Sub-Store backend script is not installed");
            }
            return Ok(());
        }

        let Some(node) = detect_node_runtime(&settings.node_path).await else {
            if strict {
                bail!("Node.js runtime not found. Install Node.js or download the managed runtime in Settings.");
            }
            return Ok(());
        };

        let resolved_node_path = &node.path;
        let needs_restart = {
            let mut state = self.state.lock().await;
            prune_exited_backend(&mut state);
            state.backend.as_ref().is_none_or(|b| {
                b.host != settings.host
                    || b.use_proxy != settings.use_proxy
                    || b.node_path.as_path() != resolved_node_path.as_path()
                    || b.sync_cron != settings.sync_cron
                    || b.download_cron != settings.download_cron
                    || b.upload_cron != settings.upload_cron
            })
        };
        if !needs_restart {
            return Ok(());
        }

        let old = {
            let mut state = self.state.lock().await;
            state.backend.take()
        };
        stop_backend_handle(old).await;

        let handle = start_backend_process(settings, &node.path).await?;
        let port = handle.port;
        {
            let mut state = self.state.lock().await;
            state.backend = Some(handle);
        }

        if !wait_for_backend_health(port).await {
            let mut state = self.state.lock().await;
            prune_exited_backend(&mut state);
            if state.backend.is_none() {
                let msg = "Sub-Store backend exited unexpectedly during startup; check sub-store.log".to_owned();
                state.last_error = Some(msg.clone());
                drop(state);
                if strict {
                    bail!(msg);
                }
            } else {
                drop(state);
            }
        }
        Ok(())
    }
}

pub fn build_entry_download_path(kind: &str, name: &str) -> Result<String> {
    let encoded = utf8_percent_encode(name, NON_ALPHANUMERIC).to_string();
    match kind {
        "sub" => Ok(format!("/download/{encoded}")),
        "collection" => Ok(format!("/download/collection/{encoded}")),
        "file" => Ok(format!("/api/file/{encoded}")),
        other => bail!("unsupported Sub-Store entry kind: {other}"),
    }
}

pub fn normalize_base_url(raw: &str) -> String {
    raw.trim().trim_end_matches('/').to_owned()
}

async fn current_settings() -> SubStoreSettings {
    let verge = Config::verge().await;
    let data = verge.data_arc();
    SubStoreSettings::from_verge(&data)
}

fn is_backend_installed() -> bool {
    dirs::sub_store_backend_path().is_ok_and(|p| p.is_file())
}

fn is_frontend_installed() -> bool {
    dirs::sub_store_frontend_dir().is_ok_and(|d| d.join("index.html").is_file())
}

fn seed_prebundled_assets() -> Result<()> {
    let Ok(res_dir) = dirs::app_resources_dir() else {
        return Ok(());
    };
    let prebundled = res_dir.join("sub-store");
    if !prebundled.is_dir() {
        return Ok(());
    }

    let sub_dir = dirs::sub_store_dir()?;
    fs::create_dir_all(&sub_dir)?;

    let target_backend = dirs::sub_store_backend_path()?;
    if !target_backend.is_file() {
        for candidate in ["sub-store.bundle.cjs", "sub-store.bundle.js"] {
            let src = prebundled.join(candidate);
            if src.is_file() {
                fs::copy(&src, &target_backend)?;
                break;
            }
        }
    }

    let target_frontend = dirs::sub_store_frontend_dir()?;
    let src_frontend = prebundled.join("frontend");
    if !target_frontend.join("index.html").is_file() && src_frontend.join("index.html").is_file() {
        copy_dir_recursive(&src_frontend, &target_frontend)?;
    }

    Ok(())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let dst_path = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&entry.path(), &dst_path)?;
        } else if file_type.is_file() {
            fs::copy(entry.path(), dst_path)?;
        }
    }
    Ok(())
}

fn prune_exited_backend(state: &mut SubStoreState) {
    let exited = state
        .backend
        .as_mut()
        .is_some_and(|handle| handle.child.try_wait().ok().flatten().is_some());
    if exited {
        state.backend = None;
    }
}

fn normalize_node_path_input(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        trimmed[1..trimmed.len() - 1].trim().to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn stop_frontend_handle_blocking(frontend: Option<FrontendHandle>) {
    if let Some(mut handle) = frontend {
        if let Some(tx) = handle.shutdown.take() {
            let _ = tx.send(());
        }
        if let Some(task) = handle.task.take() {
            task.abort();
        }
    }
}

async fn stop_frontend_handle_async(frontend: Option<FrontendHandle>) {
    if let Some(mut handle) = frontend {
        if let Some(tx) = handle.shutdown.take() {
            let _ = tx.send(());
        }
        if let Some(task) = handle.task.take() {
            let abort_handle = task.inner().abort_handle();
            if tokio::time::timeout(Duration::from_millis(500), task).await.is_err() {
                abort_handle.abort();
            }
        }
    }
}

async fn stop_backend_handle(backend: Option<BackendHandle>) {
    if let Some(mut handle) = backend {
        let _ = tokio::task::spawn_blocking(move || terminate_backend_sync(&mut handle)).await;
    }
}

fn terminate_backend_sync(backend: &mut BackendHandle) {
    #[cfg(windows)]
    {
        // Closing the KILL_ON_JOB_CLOSE job handle terminates node.exe and any
        // grandchildren even if the parent process dies unexpectedly.
        drop(backend.job.take());
    }
    terminate_child_sync(&mut backend.child);
}

fn terminate_child_sync(child: &mut Child) {
    if child.try_wait().ok().flatten().is_some() {
        return;
    }
    #[cfg(unix)]
    {
        // SAFETY: sending SIGTERM to our own child PID before falling back to SIGKILL.
        unsafe {
            libc::kill(child.id() as libc::pid_t, libc::SIGTERM);
        }
        for _ in 0..20 {
            if child.try_wait().ok().flatten().is_some() {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(windows)]
fn create_and_assign_backend_job(child: &Child) -> Result<std::os::windows::io::OwnedHandle> {
    use std::os::windows::io::{AsRawHandle as _, FromRawHandle as _, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::HANDLE,
        System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation, SetInformationJobObject,
        },
    };

    // SAFETY: Win32 job object APIs with valid pointers and owned handle lifecycle.
    unsafe {
        let raw_job: HANDLE = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if raw_job.is_null() {
            return Err(io::Error::last_os_error()).context("CreateJobObjectW failed");
        }
        let job = OwnedHandle::from_raw_handle(raw_job);
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

        let set_ok = SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            (&raw mut info).cast(),
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if set_ok == 0 {
            return Err(io::Error::last_os_error()).context("SetInformationJobObject failed");
        }

        let assign_ok = AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle());
        if assign_ok == 0 {
            return Err(io::Error::last_os_error()).context("AssignProcessToJobObject failed");
        }

        Ok(job)
    }
}

fn bind_std_listener(addr: SocketAddr) -> io::Result<std::net::TcpListener> {
    use socket2::{Domain, Protocol, SockAddr, Socket, Type};

    let socket = Socket::new(Domain::for_address(addr), Type::STREAM, Some(Protocol::TCP))?;
    #[cfg(not(windows))]
    {
        socket.set_reuse_address(true)?;
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawSocket as _;
        use windows_sys::Win32::Networking::WinSock::{
            SO_EXCLUSIVEADDRUSE, SOCKET, SOCKET_ERROR, SOL_SOCKET, setsockopt,
        };

        let enabled = 1i32;
        let raw_socket = socket.as_raw_socket() as SOCKET;
        // SAFETY: socket is open and `enabled` lives across the setsockopt call.
        // SO_EXCLUSIVEADDRUSE ensures binding 0.0.0.0 rejects ports already bound on 127.0.0.1.
        let res = unsafe {
            setsockopt(
                raw_socket,
                SOL_SOCKET,
                SO_EXCLUSIVEADDRUSE,
                (&raw const enabled).cast(),
                std::mem::size_of::<i32>() as i32,
            )
        };
        if res == SOCKET_ERROR {
            return Err(io::Error::last_os_error());
        }
    }
    socket.set_nonblocking(true)?;
    socket.bind(&SockAddr::from(addr))?;
    socket.listen(128)?;
    Ok(socket.into())
}

fn bind_available_listener(host: &str, start_port: u16) -> Result<(tokio::net::TcpListener, u16)> {
    let bind_ip: IpAddr = host.parse().unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST));
    for offset in 0..PORT_SCAN_LIMIT {
        let port = start_port.saturating_add(offset);
        if port == 0 {
            break;
        }
        if let Ok(std_listener) = bind_std_listener(SocketAddr::new(bind_ip, port)) {
            let listener = tokio::net::TcpListener::from_std(std_listener)?;
            let actual_port = listener.local_addr()?.port();
            return Ok((listener, actual_port));
        }
    }
    let std_listener = bind_std_listener(SocketAddr::new(bind_ip, 0))?;
    let listener = tokio::net::TcpListener::from_std(std_listener)?;
    let actual_port = listener.local_addr()?.port();
    Ok((listener, actual_port))
}

fn find_available_port(host: &str, start_port: u16) -> Result<u16> {
    let bind_ip: IpAddr = host.parse().unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST));
    for offset in 0..PORT_SCAN_LIMIT {
        let port = start_port.saturating_add(offset);
        if port == 0 {
            break;
        }
        if let Ok(listener) = bind_std_listener(SocketAddr::new(bind_ip, port)) {
            let actual_port = listener.local_addr()?.port();
            drop(listener);
            return Ok(actual_port);
        }
    }
    let listener = bind_std_listener(SocketAddr::new(bind_ip, 0))?;
    let actual_port = listener.local_addr()?.port();
    drop(listener);
    Ok(actual_port)
}

fn start_frontend_server(host: &str) -> Result<FrontendHandle> {
    let frontend_dir = dirs::sub_store_frontend_dir()?;
    if !frontend_dir.join("index.html").is_file() {
        bail!("Sub-Store frontend directory is missing index.html");
    }

    let (listener, port) =
        bind_available_listener(host, DEFAULT_FRONTEND_PORT).context("failed to bind Sub-Store frontend port")?;
    let (shutdown_tx, shutdown_rx) = oneshot::channel();
    let dir = frontend_dir;

    let route = warp::get()
        .and(warp::path::tail())
        .and(warp::query::<HashMap<String, String>>())
        .map(move |tail: warp::path::Tail, query: HashMap<String, String>| {
            serve_frontend_asset(&dir, tail.as_str(), &query)
        });

    let task = AsyncHandler::spawn(move || async move {
        warp::serve(route)
            .incoming(listener)
            .graceful(async {
                let _ = shutdown_rx.await;
            })
            .run()
            .await;
    });

    logging!(info, Type::Core, "Sub-Store frontend server listening on {host}:{port}");

    Ok(FrontendHandle {
        port,
        host: host.to_owned(),
        shutdown: Some(shutdown_tx),
        task: Some(task),
    })
}

fn serve_frontend_asset(
    frontend_dir: &Path,
    rel_path: &str,
    query: &HashMap<String, String>,
) -> warp::http::Response<Vec<u8>> {
    if let Some(safe_path) = resolve_safe_static_path(frontend_dir, rel_path)
        && safe_path.is_file()
        && let Ok(bytes) = fs::read(&safe_path)
    {
        if safe_path.file_name().and_then(|n| n.to_str()) == Some("index.html") {
            return build_index_html_response(&bytes, query);
        }
        return warp::http::Response::builder()
            .status(warp::http::StatusCode::OK)
            .header("Content-Type", content_type_for_path(&safe_path))
            .header("Cache-Control", "no-cache")
            .body(bytes)
            .unwrap_or_default();
    }

    match fs::read(frontend_dir.join("index.html")) {
        Ok(bytes) => build_index_html_response(&bytes, query),
        Err(_) => warp::http::Response::builder()
            .status(warp::http::StatusCode::NOT_FOUND)
            .body(b"Sub-Store frontend not found".to_vec())
            .unwrap_or_default(),
    }
}

fn build_index_html_response(raw_html: &[u8], query: &HashMap<String, String>) -> warp::http::Response<Vec<u8>> {
    let body = inject_host_bridge_script(raw_html, query);
    warp::http::Response::builder()
        .status(warp::http::StatusCode::OK)
        .header("Content-Type", "text/html; charset=utf-8")
        .header("Cache-Control", "no-cache")
        .body(body)
        .unwrap_or_default()
}

fn inject_host_bridge_script(raw_html: &[u8], query: &HashMap<String, String>) -> Vec<u8> {
    let theme = query
        .get("verge_theme")
        .map(String::as_str)
        .filter(|v| matches!(*v, "dark" | "light"));
    let lang = query
        .get("verge_lang")
        .map(String::as_str)
        .filter(|v| matches!(*v, "zh" | "en" | "ru"));

    if theme.is_none() && lang.is_none() {
        return raw_html.to_vec();
    }

    let Ok(html) = std::str::from_utf8(raw_html) else {
        return raw_html.to_vec();
    };

    let mut script = String::from("<script>(function(){");
    if let Some(locale) = lang {
        script.push_str(&format!(
            "try{{localStorage.setItem('locale','{locale}');}}catch(_){{}}"
        ));
    }
    if let Some(mode) = theme {
        let wants_dark = if mode == "dark" { "true" } else { "false" };
        // Sub-Store's auto theme reads matchMedia('(prefers-color-scheme: dark)'); return a plain
        // MediaQueryList-shaped object (never Object.create(mql), which throws in WKWebView).
        script.push_str(&format!(
            "try{{var orig=window.matchMedia.bind(window);window.matchMedia=function(q){{if(q==='(prefers-color-scheme: dark)'){{return {{matches:{wants_dark},media:q,onchange:null,addEventListener:function(){{}},removeEventListener:function(){{}},addListener:function(){{}},removeListener:function(){{}},dispatchEvent:function(){{return false;}}}};}}return orig(q);}};}}catch(_){{}}"
        ));
    }
    script.push_str("})();</script>");

    if let Some(idx) = html.find("<head>") {
        let insert_at = idx + "<head>".len();
        let mut out = String::with_capacity(html.len() + script.len());
        out.push_str(&html[..insert_at]);
        out.push_str(&script);
        out.push_str(&html[insert_at..]);
        out.into_bytes()
    } else {
        let mut out = script.into_bytes();
        out.extend_from_slice(raw_html);
        out
    }
}

fn resolve_safe_static_path(root: &Path, rel: &str) -> Option<PathBuf> {
    if rel.is_empty() {
        return Some(root.join("index.html"));
    }
    let rel_path = Path::new(rel);
    let mut candidate = root.to_path_buf();
    for comp in rel_path.components() {
        match comp {
            Component::Normal(part) => candidate.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    Some(candidate)
}

fn content_type_for_path(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or_default() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" | "cjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "txt" => "text/plain; charset=utf-8",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

async fn start_backend_process(settings: &SubStoreSettings, node_path: &Path) -> Result<BackendHandle> {
    let script_path = dirs::sub_store_backend_path()?;
    let data_dir = dirs::sub_store_data_dir()?;
    fs::create_dir_all(&data_dir)?;

    let port = find_available_port(&settings.host, DEFAULT_BACKEND_PORT)
        .context("failed to allocate Sub-Store backend port")?;
    let mixed_port = MixedPort::desired().await;
    let app_home = dirs::app_home_dir()?;
    let log_file = open_capped_log_file()?;
    let log_file_err = log_file.try_clone()?;

    let mut cmd = Command::new(node_path);
    cmd.arg(&script_path)
        .current_dir(&data_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(log_file_err))
        .env("SUB_STORE_BACKEND_API_PORT", port.to_string())
        .env("SUB_STORE_BACKEND_API_HOST", &settings.host)
        .env("SUB_STORE_DATA_BASE_PATH", &data_dir)
        .env("SUB_STORE_BACKEND_CUSTOM_NAME", "Clash Verge")
        .env("SUB_STORE_MMDB_COUNTRY_PATH", app_home.join("Country.mmdb"))
        .env("SUB_STORE_MMDB_ASN_PATH", app_home.join("ASN.mmdb"));

    apply_validated_cron_env(&mut cmd, "SUB_STORE_BACKEND_SYNC_CRON", &settings.sync_cron);
    apply_validated_cron_env(&mut cmd, "SUB_STORE_BACKEND_DOWNLOAD_CRON", &settings.download_cron);
    apply_validated_cron_env(&mut cmd, "SUB_STORE_BACKEND_UPLOAD_CRON", &settings.upload_cron);
    if settings.use_proxy && mixed_port != 0 {
        let proxy_url = format!("http://127.0.0.1:{mixed_port}");
        cmd.env("HTTP_PROXY", &proxy_url)
            .env("HTTPS_PROXY", &proxy_url)
            .env("ALL_PROXY", &proxy_url);
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd
        .spawn()
        .with_context(|| format!("failed to start Sub-Store backend with {}", node_path.display()))?;

    #[cfg(windows)]
    let job = match create_and_assign_backend_job(&child) {
        Ok(job) => Some(job),
        Err(err) => {
            logging!(
                warn,
                Type::Core,
                "Failed to attach Sub-Store backend to Windows Job Object: {err:#}"
            );
            None
        }
    };

    logging!(
        info,
        Type::Core,
        "Sub-Store backend started (pid={}, host={}, port={})",
        child.id(),
        settings.host,
        port
    );

    Ok(BackendHandle {
        child,
        #[cfg(windows)]
        job,
        port,
        host: settings.host.clone(),
        use_proxy: settings.use_proxy,
        node_path: node_path.to_path_buf(),
        sync_cron: settings.sync_cron.clone(),
        download_cron: settings.download_cron.clone(),
        upload_cron: settings.upload_cron.clone(),
    })
}

fn open_capped_log_file() -> Result<File> {
    let log_path = dirs::sub_store_log_path()?;
    if let Some(parent) = log_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let truncate = fs::metadata(&log_path).is_ok_and(|meta| meta.len() > MAX_LOG_FILE_BYTES);
    let mut opts = OpenOptions::new();
    opts.create(true).write(true);
    if truncate {
        opts.truncate(true);
    } else {
        opts.append(true);
    }
    opts.open(&log_path)
        .with_context(|| format!("failed to open Sub-Store log file {}", log_path.display()))
}

async fn wait_for_backend_health(port: u16) -> bool {
    let base_url = format!("http://127.0.0.1:{port}");
    for _ in 0..40 {
        if check_backend_health(&base_url).await {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    false
}

async fn check_backend_health(base_url: &str) -> bool {
    let url = format!("{}/api/utils/env", normalize_base_url(base_url));
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(2))
        .build()
    else {
        return false;
    };
    let Ok(resp) = client.get(&url).send().await else {
        return false;
    };
    resp.status().is_success()
}

async fn fetch_entry_list(base_url: &str, api_path: &str, kind: &str) -> Result<Vec<SubStoreEntry>> {
    #[derive(Deserialize)]
    struct ApiEnvelope {
        #[serde(default)]
        data: Vec<RawEntry>,
    }

    #[derive(Deserialize)]
    struct RawEntry {
        name: String,
        #[serde(rename = "displayName")]
        display_name: Option<String>,
        icon: Option<String>,
        #[serde(default)]
        tag: Vec<String>,
    }

    let base = normalize_base_url(base_url);
    let url = format!("{base}{api_path}");
    let use_no_proxy = is_loopback_url(&base);
    let mut builder = reqwest::Client::builder().timeout(Duration::from_secs(10));
    if use_no_proxy {
        builder = builder.no_proxy();
    }
    let client = builder.build()?;
    let resp = client
        .get(&url)
        .send()
        .await
        .with_context(|| format!("failed to fetch Sub-Store endpoint {api_path}"))?;

    if !resp.status().is_success() {
        bail!("Sub-Store endpoint {api_path} returned status {}", resp.status());
    }

    let payload: ApiEnvelope = resp
        .json()
        .await
        .with_context(|| format!("invalid JSON from Sub-Store endpoint {api_path}"))?;

    let mut entries = Vec::with_capacity(payload.data.len());
    for item in payload.data {
        let download_path = build_entry_download_path(kind, &item.name)?;
        let suffix = if kind == "file" { "" } else { "?target=ClashMeta" };
        let download_url = format!("{base}{download_path}{suffix}");
        let display_name = item
            .display_name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| item.name.clone());
        entries.push(SubStoreEntry {
            kind: kind.to_owned(),
            name: item.name,
            display_name,
            icon: item.icon.filter(|s| !s.trim().is_empty()),
            tags: item.tag,
            download_path,
            download_url,
        });
    }
    Ok(entries)
}

fn is_loopback_url(url: &str) -> bool {
    Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
        .is_some_and(|host| matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1"))
}

async fn download_with_fallback(url: &str, max_bytes: usize) -> Result<Vec<u8>> {
    let network = NetworkManager::new();
    let proxies = [ProxyType::Localhost, ProxyType::None, ProxyType::System];
    let mut last_error = None;

    for proxy in proxies {
        let download = network.get_bytes(url, proxy, DOWNLOAD_STALL_SECS, max_bytes, &|_, _| {});
        let result = tokio::time::timeout(Duration::from_secs(DOWNLOAD_TIMEOUT_SECS), download)
            .await
            .unwrap_or_else(|_| Err(anyhow::anyhow!("download timed out after {DOWNLOAD_TIMEOUT_SECS} s")));
        match result {
            Ok(bytes) => return Ok(bytes),
            Err(err) => {
                logging!(
                    debug,
                    Type::Network,
                    "Sub-Store download attempt via {proxy:?} failed for {url}: {err:#}"
                );
                last_error = Some(err);
            }
        }
    }

    Err(last_error.unwrap_or_else(|| anyhow::anyhow!("failed to download {url}")))
}

async fn fetch_latest_release_tag(api_url: &str) -> Option<String> {
    #[derive(Deserialize)]
    struct ReleaseTag {
        tag_name: Option<String>,
    }
    let bytes = download_with_fallback(api_url, 256 * 1024).await.ok()?;
    serde_json::from_slice::<ReleaseTag>(&bytes)
        .ok()
        .and_then(|r| r.tag_name)
}

async fn download_assets_files() -> Result<()> {
    logging!(info, Type::Core, "Downloading Sub-Store backend and frontend assets");

    let (backend_bytes, frontend_zip, backend_tag, frontend_tag) = tokio::join!(
        download_with_fallback(BACKEND_RELEASE_URL, MAX_ASSET_BYTES),
        download_with_fallback(FRONTEND_RELEASE_URL, MAX_ASSET_BYTES),
        fetch_latest_release_tag(BACKEND_API_LATEST_URL),
        fetch_latest_release_tag(FRONTEND_API_LATEST_URL),
    );
    let backend_bytes = backend_bytes.context("failed to download sub-store.bundle.js")?;
    let frontend_zip = frontend_zip.context("failed to download Sub-Store frontend dist.zip")?;

    let sub_dir = dirs::sub_store_dir()?;
    let backend_path = dirs::sub_store_backend_path()?;
    let frontend_dir = dirs::sub_store_frontend_dir()?;
    let meta_path = dirs::sub_store_meta_path()?;

    tokio::task::spawn_blocking(move || -> Result<()> {
        fs::create_dir_all(&sub_dir)?;
        let temp_dir = sub_dir.join(format!(".tmp-assets-{}", chrono::Utc::now().timestamp_millis()));
        if temp_dir.exists() {
            let _ = fs::remove_dir_all(&temp_dir);
        }
        fs::create_dir_all(&temp_dir)?;

        let result = (|| -> Result<()> {
            let temp_backend = temp_dir.join("sub-store.bundle.cjs");
            fs::write(&temp_backend, &backend_bytes)?;

            let temp_extract = temp_dir.join("extract");
            extract_zip_safely(&frontend_zip, &temp_extract)?;

            let extracted_frontend = if temp_extract.join("dist").join("index.html").is_file() {
                temp_extract.join("dist")
            } else if temp_extract.join("index.html").is_file() {
                temp_extract
            } else {
                bail!("downloaded Sub-Store frontend archive does not contain index.html");
            };

            retry_windows_fs_op(|| fs::copy(&temp_backend, &backend_path))?;
            if frontend_dir.exists() {
                retry_windows_fs_op(|| fs::remove_dir_all(&frontend_dir))?;
            }
            copy_dir_recursive(&extracted_frontend, &frontend_dir)?;

            let meta = SubStoreMeta {
                backend_version: backend_tag,
                frontend_version: frontend_tag,
                updated_at: Some(chrono::Utc::now().timestamp()),
            };
            fs::write(&meta_path, serde_json::to_vec_pretty(&meta)?)?;
            Ok(())
        })();

        let _ = fs::remove_dir_all(&temp_dir);
        result
    })
    .await
    .context("Sub-Store asset installation task failed")??;

    logging!(info, Type::Core, "Sub-Store assets installed successfully");
    Ok(())
}

fn retry_windows_fs_op<T, F>(mut op: F) -> io::Result<T>
where
    F: FnMut() -> io::Result<T>,
{
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION};
        const MAX_ATTEMPTS: usize = 10;
        for attempt in 0..MAX_ATTEMPTS {
            match op() {
                Ok(val) => return Ok(val),
                Err(err)
                    if attempt + 1 < MAX_ATTEMPTS
                        && (err.kind() == io::ErrorKind::PermissionDenied
                            || err.raw_os_error() == Some(ERROR_SHARING_VIOLATION as i32)
                            || err.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32)) =>
                {
                    std::thread::sleep(Duration::from_millis(50));
                }
                Err(err) => return Err(err),
            }
        }
    }
    op()
}

fn extract_zip_safely(zip_bytes: &[u8], dest: &Path) -> Result<()> {
    fs::create_dir_all(dest)?;
    let cursor = io::Cursor::new(zip_bytes);
    let mut archive = zip::ZipArchive::new(cursor).context("failed to open zip archive")?;

    for idx in 0..archive.len() {
        let mut file = archive.by_index(idx)?;
        let Some(enclosed) = file.enclosed_name() else {
            bail!("zip archive contains unsafe entry path");
        };
        let out_path = dest.join(enclosed);
        if file.is_dir() {
            fs::create_dir_all(&out_path)?;
        } else {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut out_file = File::create(&out_path)?;
            io::copy(&mut file, &mut out_file)?;
        }
    }
    Ok(())
}

#[cfg(any(windows, test))]
fn extract_zip_single_entry(zip_bytes: &[u8], expected_rel_path: &Path, dest_file: &Path) -> Result<()> {
    let cursor = io::Cursor::new(zip_bytes);
    let mut archive = zip::ZipArchive::new(cursor).context("failed to open zip archive")?;

    for idx in 0..archive.len() {
        let mut file = archive.by_index(idx)?;
        if file.is_dir() {
            continue;
        }
        let Some(enclosed) = file.enclosed_name() else {
            continue;
        };
        if enclosed == expected_rel_path {
            if let Some(parent) = dest_file.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut out_file = File::create(dest_file)?;
            io::copy(&mut file, &mut out_file)?;
            return Ok(());
        }
    }
    bail!(
        "zip archive does not contain expected entry {}",
        expected_rel_path.display()
    )
}

fn read_meta() -> SubStoreMeta {
    dirs::sub_store_meta_path()
        .ok()
        .and_then(|path| fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn managed_node_binary_path() -> Result<PathBuf> {
    let runtime_dir = dirs::sub_store_runtime_dir()?;
    #[cfg(windows)]
    {
        Ok(runtime_dir.join("node.exe"))
    }
    #[cfg(not(windows))]
    {
        Ok(runtime_dir.join("bin").join("node"))
    }
}

async fn detect_node_runtime(custom_path: &str) -> Option<NodeResolution> {
    let custom = custom_path.trim().to_owned();
    tokio::task::spawn_blocking(move || detect_node_runtime_sync(&custom))
        .await
        .ok()
        .flatten()
}

fn detect_node_runtime_sync(custom_path: &str) -> Option<NodeResolution> {
    if !custom_path.is_empty() {
        let path = PathBuf::from(custom_path);
        if path.is_file() {
            return Some(NodeResolution {
                version: probe_node_version(&path),
                path,
                source: "custom",
            });
        }
    }

    if let Ok(managed) = managed_node_binary_path()
        && managed.is_file()
    {
        return Some(NodeResolution {
            version: probe_node_version(&managed),
            path: managed,
            source: "managed",
        });
    }

    for candidate in system_node_candidates() {
        if candidate.is_file()
            && let Some(version) = probe_node_version(&candidate)
        {
            return Some(NodeResolution {
                version: Some(version),
                path: candidate,
                source: "system",
            });
        }
    }

    None
}

fn system_node_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    #[cfg(windows)]
    let binary_name = "node.exe";
    #[cfg(not(windows))]
    let binary_name = "node";

    if let Some(path_env) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_env) {
            candidates.push(dir.join(binary_name));
        }
    }

    #[cfg(target_os = "macos")]
    {
        candidates.push(PathBuf::from("/opt/homebrew/bin/node"));
        candidates.push(PathBuf::from("/usr/local/bin/node"));
        candidates.push(PathBuf::from("/usr/bin/node"));
    }

    #[cfg(target_os = "linux")]
    {
        candidates.push(PathBuf::from("/usr/local/bin/node"));
        candidates.push(PathBuf::from("/usr/bin/node"));
        candidates.push(PathBuf::from("/snap/bin/node"));
    }

    #[cfg(not(windows))]
    if let Some(home) = ::dirs::home_dir() {
        candidates.push(home.join(".volta/bin/node"));
        candidates.push(home.join(".fnm/aliases/default/bin/node"));
        candidates.push(home.join(".local/share/mise/shims/node"));
        candidates.push(home.join(".asdf/shims/node"));
        if let Ok(entries) = fs::read_dir(home.join(".nvm/versions/node")) {
            let mut nvm_nodes: Vec<PathBuf> = entries
                .flatten()
                .map(|entry| entry.path().join("bin/node"))
                .filter(|path| path.is_file())
                .collect();
            nvm_nodes.sort();
            nvm_nodes.reverse();
            candidates.extend(nvm_nodes);
        }
    }

    #[cfg(windows)]
    {
        if let Ok(program_files) = std::env::var("ProgramFiles") {
            candidates.push(PathBuf::from(program_files).join("nodejs").join("node.exe"));
        }
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            candidates.push(
                PathBuf::from(&local_app_data)
                    .join("Programs")
                    .join("nodejs")
                    .join("node.exe"),
            );
            candidates.push(PathBuf::from(local_app_data).join("Volta").join("bin").join("node.exe"));
        }
        if let Ok(nvm_symlink) = std::env::var("NVM_SYMLINK") {
            candidates.push(PathBuf::from(nvm_symlink).join("node.exe"));
        }
    }

    candidates
}

fn probe_node_version(node_path: &Path) -> Option<String> {
    let mut cmd = Command::new(node_path);
    cmd.arg("-v").stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        cmd.creation_flags(0x0800_0000);
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let version = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (!version.is_empty()).then_some(version)
}

async fn resolve_latest_node_lts_version() -> String {
    #[derive(Deserialize)]
    struct NodeReleaseEntry {
        version: String,
        lts: serde_json::Value,
    }

    let Ok(bytes) = download_with_fallback(NODE_DIST_INDEX_URL, 4 * 1024 * 1024).await else {
        return FALLBACK_NODE_VERSION.to_owned();
    };
    let Ok(entries) = serde_json::from_slice::<Vec<NodeReleaseEntry>>(&bytes) else {
        return FALLBACK_NODE_VERSION.to_owned();
    };
    entries
        .into_iter()
        .find(|entry| entry.lts.as_str().is_some())
        .map_or_else(|| FALLBACK_NODE_VERSION.to_owned(), |entry| entry.version)
}

fn node_platform_archive_name(version: &str) -> Result<String> {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "linux" => "linux",
        "windows" => "win",
        other => bail!("unsupported OS for managed Node.js runtime: {other}"),
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        other => bail!("unsupported CPU architecture for managed Node.js runtime: {other}"),
    };
    let ext = if os == "win" { "zip" } else { "tar.gz" };
    Ok(format!("node-{version}-{os}-{arch}.{ext}"))
}

async fn download_managed_node_runtime() -> Result<()> {
    let version = resolve_latest_node_lts_version().await;
    let archive_name = node_platform_archive_name(&version)?;
    let url = format!("https://nodejs.org/dist/{version}/{archive_name}");
    logging!(info, Type::Core, "Downloading managed Node.js LTS runtime from {url}");

    let archive_bytes = download_with_fallback(&url, MAX_NODE_ARCHIVE_BYTES)
        .await
        .with_context(|| format!("failed to download Node.js runtime {archive_name}"))?;

    let runtime_dir = dirs::sub_store_runtime_dir()?;
    let sub_dir = dirs::sub_store_dir()?;
    let folder_stem = archive_name
        .trim_end_matches(".tar.gz")
        .trim_end_matches(".zip")
        .to_owned();

    tokio::task::spawn_blocking(move || -> Result<()> {
        fs::create_dir_all(&sub_dir)?;
        let temp_dir = sub_dir.join(format!(".tmp-node-{}", chrono::Utc::now().timestamp_millis()));
        if temp_dir.exists() {
            let _ = fs::remove_dir_all(&temp_dir);
        }
        fs::create_dir_all(&temp_dir)?;

        let result = install_node_from_archive(&archive_bytes, &folder_stem, &temp_dir, &runtime_dir);

        let _ = fs::remove_dir_all(&temp_dir);
        result
    })
    .await
    .context("managed Node.js installation task failed")??;

    let binary = managed_node_binary_path()?;
    if !binary.is_file() {
        bail!("managed Node.js binary was not found after extraction");
    }
    logging!(
        info,
        Type::Core,
        "Managed Node.js runtime installed at {}",
        binary.display()
    );
    Ok(())
}

fn install_node_from_archive(
    archive_bytes: &[u8],
    folder_stem: &str,
    temp_dir: &Path,
    runtime_dir: &Path,
) -> Result<()> {
    #[cfg(windows)]
    {
        // Extract only node.exe directly instead of unpacking ~2,400 npm files,
        // avoiding Windows 260-char MAX_PATH failures and Defender lock contention.
        let staged_node = temp_dir.join("node.exe");
        let expected_entry = Path::new(folder_stem).join("node.exe");
        extract_zip_single_entry(archive_bytes, &expected_entry, &staged_node)?;
        fs::create_dir_all(runtime_dir)?;
        let target_node = runtime_dir.join("node.exe");
        retry_windows_fs_op(|| fs::copy(&staged_node, &target_node))
            .context("failed to install node.exe from archive")?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let extract_root = temp_dir.join("extract");
        fs::create_dir_all(&extract_root)?;
        let archive_path = temp_dir.join("node.tar.gz");
        fs::write(&archive_path, archive_bytes)?;
        let status = Command::new("tar")
            .arg("-xzf")
            .arg(&archive_path)
            .arg("-C")
            .arg(&extract_root)
            .status()
            .context("failed to run tar to extract Node.js archive")?;
        if !status.success() {
            bail!("tar failed to extract Node.js archive with status {status}");
        }
        let extracted_dir = extract_root.join(folder_stem);
        if !extracted_dir.is_dir() {
            bail!("unexpected Node.js archive layout; missing {folder_stem}");
        }
        if runtime_dir.exists() {
            fs::remove_dir_all(runtime_dir)?;
        }
        let bin_dir = runtime_dir.join("bin");
        fs::create_dir_all(&bin_dir)?;
        let dst = bin_dir.join("node");
        fs::copy(extracted_dir.join("bin").join("node"), &dst).context("failed to copy node binary from archive")?;
        let mut perms = fs::metadata(&dst)?.permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&dst, perms)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_static_paths_and_rejects_traversal() {
        let root = Path::new("/tmp/sub-store-frontend");
        assert_eq!(resolve_safe_static_path(root, ""), Some(root.join("index.html")));
        assert_eq!(
            resolve_safe_static_path(root, "assets/app.js"),
            Some(root.join("assets").join("app.js"))
        );
        assert_eq!(resolve_safe_static_path(root, "../secret.txt"), None);
        assert_eq!(resolve_safe_static_path(root, "/etc/passwd"), None);
        #[cfg(windows)]
        {
            assert_eq!(resolve_safe_static_path(root, r"assets\..\secret.txt"), None);
            assert_eq!(resolve_safe_static_path(root, r"C:\Windows\win.ini"), None);
        }
    }

    #[test]
    fn normalizes_quoted_node_paths() {
        assert_eq!(
            normalize_node_path_input(r#"  "C:\Program Files\nodejs\node.exe"  "#),
            r"C:\Program Files\nodejs\node.exe"
        );
        assert_eq!(
            normalize_node_path_input(r"C:\Program Files\nodejs\node.exe"),
            r"C:\Program Files\nodejs\node.exe"
        );
        assert_eq!(normalize_node_path_input("   "), "");
    }

    fn build_test_zip(entries: &[(&str, &[u8])]) -> Result<Vec<u8>> {
        let mut cursor = io::Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut cursor);
            let options = zip::write::SimpleFileOptions::default();
            for (name, data) in entries {
                writer.start_file(*name, options)?;
                io::Write::write_all(&mut writer, data)?;
            }
            writer.finish()?;
        }
        Ok(cursor.into_inner())
    }

    #[test]
    fn extracts_only_requested_entry_from_node_zip() -> Result<()> {
        let zip_bytes = build_test_zip(&[
            ("node-v22.15.0-win-x64/node.exe", b"MZ-fake-node-binary"),
            (
                "node-v22.15.0-win-x64/node_modules/npm/node_modules/deep/nested/file.js",
                b"console.log('ignored')",
            ),
        ])?;
        let temp_dir = std::env::temp_dir().join(format!(
            "cvr-sub-store-node-zip-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        let dest = temp_dir.join("node.exe");
        extract_zip_single_entry(&zip_bytes, &Path::new("node-v22.15.0-win-x64").join("node.exe"), &dest)?;
        assert_eq!(fs::read(&dest)?, b"MZ-fake-node-binary");
        assert!(!temp_dir.join("node-v22.15.0-win-x64").exists());
        assert!(
            extract_zip_single_entry(
                &zip_bytes,
                &Path::new("node-v22.15.0-win-x64").join("missing.exe"),
                &temp_dir.join("missing.exe")
            )
            .is_err()
        );
        let _ = fs::remove_dir_all(&temp_dir);
        Ok(())
    }

    #[test]
    fn extracts_frontend_zip_safely_and_rejects_traversal() -> Result<()> {
        let good_zip = build_test_zip(&[
            ("dist/index.html", b"<html></html>"),
            ("dist/assets/main.js", b"console.log(1)"),
        ])?;
        let temp_dir = std::env::temp_dir().join(format!(
            "cvr-sub-store-fe-zip-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        extract_zip_safely(&good_zip, &temp_dir)?;
        assert_eq!(fs::read(temp_dir.join("dist").join("index.html"))?, b"<html></html>");
        assert_eq!(
            fs::read(temp_dir.join("dist").join("assets").join("main.js"))?,
            b"console.log(1)"
        );

        let bad_zip = build_test_zip(&[("../escape.txt", b"nope")])?;
        assert!(extract_zip_safely(&bad_zip, &temp_dir).is_err());

        let _ = fs::remove_dir_all(&temp_dir);
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn windows_job_object_terminates_child_on_drop() -> Result<()> {
        use std::os::windows::process::CommandExt as _;

        let mut cmd = Command::new("ping");
        cmd.args(["127.0.0.1", "-n", "30"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000);
        let mut child = cmd.spawn()?;
        let job = create_and_assign_backend_job(&child)?;
        assert!(child.try_wait()?.is_none());

        drop(job);

        let mut exited = false;
        for _ in 0..40 {
            if child.try_wait()?.is_some() {
                exited = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        if !exited {
            let _ = child.kill();
            let _ = child.wait();
        }
        assert!(
            exited,
            "child process should terminate when KILL_ON_JOB_CLOSE job handle drops"
        );
        Ok(())
    }

    #[test]
    fn builds_sub_store_download_paths_by_kind() -> Result<()> {
        assert_eq!(build_entry_download_path("sub", "My Sub")?, "/download/My%20Sub");
        assert_eq!(
            build_entry_download_path("collection", "All Nodes")?,
            "/download/collection/All%20Nodes"
        );
        assert_eq!(
            build_entry_download_path("file", "clash.yaml")?,
            "/api/file/clash%2Eyaml"
        );
        assert!(build_entry_download_path("unknown", "x").is_err());
        Ok(())
    }

    #[test]
    fn injects_theme_and_locale_bridge_into_index_html() {
        let html = b"<html><head><title>Sub-Store</title></head><body></body></html>";
        let query = HashMap::from([
            ("verge_theme".to_owned(), "dark".to_owned()),
            ("verge_lang".to_owned(), "zh".to_owned()),
        ]);
        let rendered = String::from_utf8(inject_host_bridge_script(html, &query)).unwrap_or_default();
        assert!(rendered.contains("localStorage.setItem('locale','zh')"));
        assert!(rendered.contains("matches:true"));
        assert!(rendered.contains("<title>Sub-Store</title>"));
    }

    #[test]
    fn validates_five_and_six_field_cron_expressions() {
        assert!(validate_cron_expression("").is_ok());
        assert!(validate_cron_expression("0 */6 * * *").is_ok());
        assert!(validate_cron_expression("30 3 * * 1-5").is_ok());
        assert!(validate_cron_expression("0 0 */12 * * *").is_ok());
        assert!(validate_cron_expression("0 15 10 * JAN-DEC MON,WED,FRI").is_ok());

        assert!(validate_cron_expression("* * *").is_err());
        assert!(validate_cron_expression("60 * * * *").is_err());
        assert!(validate_cron_expression("0 24 * * *").is_err());
        assert!(validate_cron_expression("*/0 * * * *").is_err());
        assert!(validate_cron_expression("5-2 * * * *").is_err());
        assert!(validate_cron_expression("bad cron expr here now").is_err());
    }

    #[test]
    fn parses_sub_store_backup_action_responses() {
        assert!(parse_sub_store_action_response(reqwest::StatusCode::OK, r#"{"status":"success"}"#, "upload").is_ok());
        let err = parse_sub_store_action_response(
            reqwest::StatusCode::BAD_REQUEST,
            r#"{"status":"failed","error":{"code":"GIST_TOKEN_NOT_FOUND","message":"GitHub Token is required for backup!"}}"#,
            "upload",
        )
        .err()
        .map_or_default(|e| e.to_string());
        assert!(err.contains("GitHub Token is required for backup!"));
    }
}

fn apply_validated_cron_env(cmd: &mut Command, env_key: &str, expr: &str) {
    let trimmed = expr.trim();
    if trimmed.is_empty() {
        return;
    }
    match validate_cron_expression(trimmed) {
        Ok(()) => {
            cmd.env(env_key, trimmed);
        }
        Err(err) => {
            logging!(
                warn,
                Type::Core,
                "Ignoring invalid {env_key} expression '{trimmed}': {err:#}"
            );
        }
    }
}

pub fn validate_cron_expression(expr: &str) -> Result<()> {
    let trimmed = expr.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let fields: Vec<&str> = trimmed.split_whitespace().collect();
    let specs: &[(u32, u32, CronFieldKind)] = match fields.len() {
        5 => &[
            (0, 59, CronFieldKind::Plain),
            (0, 23, CronFieldKind::Plain),
            (1, 31, CronFieldKind::Plain),
            (1, 12, CronFieldKind::Month),
            (0, 7, CronFieldKind::DayOfWeek),
        ],
        6 => &[
            (0, 59, CronFieldKind::Plain),
            (0, 59, CronFieldKind::Plain),
            (0, 23, CronFieldKind::Plain),
            (1, 31, CronFieldKind::Plain),
            (1, 12, CronFieldKind::Month),
            (0, 7, CronFieldKind::DayOfWeek),
        ],
        count => bail!("cron expression must have 5 or 6 fields, got {count}"),
    };
    for (field, &(min, max, kind)) in fields.iter().zip(specs.iter()) {
        validate_cron_field(field, min, max, kind)?;
    }
    Ok(())
}

#[derive(Clone, Copy)]
enum CronFieldKind {
    Plain,
    Month,
    DayOfWeek,
}

fn validate_cron_field(field: &str, min: u32, max: u32, kind: CronFieldKind) -> Result<()> {
    for part in field.split(',') {
        if part.is_empty() {
            bail!("empty list item in cron field '{field}'");
        }
        let (range_part, step_part) = match part.split_once('/') {
            Some((lhs, rhs)) => (lhs, Some(rhs)),
            None => (part, None),
        };
        if let Some(step) = step_part {
            let parsed_step: u32 = step
                .parse()
                .map_err(|_| anyhow::anyhow!("invalid cron step '{step}'"))?;
            if parsed_step == 0 || parsed_step > max.max(1) {
                bail!("cron step '{step}' out of range");
            }
        }
        if range_part == "*" {
            continue;
        }
        if let Some((start_str, end_str)) = range_part.split_once('-') {
            let start = parse_cron_value(start_str, min, max, kind)?;
            let end = parse_cron_value(end_str, min, max, kind)?;
            if start > end {
                bail!("cron range '{range_part}' start exceeds end");
            }
        } else {
            let _ = parse_cron_value(range_part, min, max, kind)?;
        }
    }
    Ok(())
}

fn parse_cron_value(token: &str, min: u32, max: u32, kind: CronFieldKind) -> Result<u32> {
    if let Ok(num) = token.parse::<u32>() {
        if num >= min && num <= max {
            return Ok(num);
        }
        bail!("cron value {num} out of range {min}..={max}");
    }
    let upper = token.to_ascii_uppercase();
    let mapped = match kind {
        CronFieldKind::Month => match upper.as_str() {
            "JAN" => Some(1),
            "FEB" => Some(2),
            "MAR" => Some(3),
            "APR" => Some(4),
            "MAY" => Some(5),
            "JUN" => Some(6),
            "JUL" => Some(7),
            "AUG" => Some(8),
            "SEP" => Some(9),
            "OCT" => Some(10),
            "NOV" => Some(11),
            "DEC" => Some(12),
            _ => None,
        },
        CronFieldKind::DayOfWeek => match upper.as_str() {
            "SUN" => Some(0),
            "MON" => Some(1),
            "TUE" => Some(2),
            "WED" => Some(3),
            "THU" => Some(4),
            "FRI" => Some(5),
            "SAT" => Some(6),
            _ => None,
        },
        CronFieldKind::Plain => None,
    };
    mapped.ok_or_else(|| anyhow::anyhow!("invalid cron token '{token}'"))
}

fn parse_sub_store_action_response(status: reqwest::StatusCode, body: &str, action: &str) -> Result<()> {
    #[derive(Deserialize)]
    struct ActionEnvelope {
        status: Option<String>,
        error: Option<ActionError>,
    }
    #[derive(Deserialize)]
    struct ActionError {
        message: Option<String>,
        details: Option<String>,
    }

    if let Ok(parsed) = serde_json::from_str::<ActionEnvelope>(body) {
        if parsed.status.as_deref() == Some("success") && status.is_success() {
            return Ok(());
        }
        if let Some(error) = parsed.error {
            let msg = [error.message, error.details]
                .into_iter()
                .flatten()
                .filter(|s| !s.trim().is_empty())
                .collect::<Vec<_>>()
                .join(": ");
            if !msg.is_empty() {
                bail!("{msg}");
            }
        }
    }

    if status.is_success() {
        return Ok(());
    }
    bail!("Sub-Store {action} failed with status {status}")
}
