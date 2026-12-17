use std::{
    io::Write,
    os::unix::fs::PermissionsExt,
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
};

use ashpd::desktop::global_shortcuts::{GlobalShortcuts, NewShortcut};
use futures_util::{FutureExt, StreamExt};
use rusqlite::{Connection, OptionalExtension, params};
use tauri::{AppHandle, Emitter, Manager, WindowEvent, menu::MenuBuilder, tray::TrayIconBuilder};
use tauri_plugin_dialog::DialogExt;
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

const SERVICE: &str = "app.personalsync.desktop";

#[tauri::command]
async fn clipboard_read() -> Result<String, String> {
    let bus = zbus::Connection::session().await.map_err(to_error)?;
    let proxy = klipper(&bus).await?;
    proxy
        .call("getClipboardContents", &())
        .await
        .map_err(to_error)
}

#[tauri::command]
async fn clipboard_write(text: String) -> Result<(), String> {
    if text.is_empty() {
        return Err("Буфер пуст".into());
    }
    let bus = zbus::Connection::session().await.map_err(to_error)?;
    let proxy = klipper(&bus).await?;
    proxy
        .call("setClipboardContents", &(text,))
        .await
        .map_err(to_error)
}

async fn klipper(bus: &zbus::Connection) -> Result<zbus::Proxy<'_>, String> {
    zbus::Proxy::new(
        bus,
        "org.kde.klipper",
        "/klipper",
        "org.kde.klipper.klipper",
    )
    .await
    .map_err(to_error)
}

fn to_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

async fn watch_clipboard(app: AppHandle) -> Result<(), String> {
    let bus = zbus::Connection::session().await.map_err(to_error)?;
    let proxy = klipper(&bus).await?;
    let mut changes = proxy
        .receive_signal("clipboardHistoryUpdated")
        .await
        .map_err(to_error)?;
    while changes.next().await.is_some() {
        let _ = app.emit("clipboard-changed", ());
    }
    Ok(())
}

#[tauri::command]
async fn download_file(
    app: AppHandle,
    id: String,
    name: String,
    size: u64,
) -> Result<bool, String> {
    let id = Uuid::parse_str(&id).map_err(to_error)?;
    if name.is_empty() || name.contains(['/', '\\']) || name == "." || name == ".." {
        return Err("Недопустимое имя файла".into());
    }
    let session = session_read().await?.ok_or("Устройство не подключено")?;
    let credentials: serde_json::Value = serde_json::from_str(&session).map_err(to_error)?;
    let address = credentials["url"]
        .as_str()
        .ok_or("Адрес сервера отсутствует")?;
    let token = credentials["token"].as_str().ok_or("Токен отсутствует")?;
    let url = reqwest::Url::parse(&format!("{address}/v1/files/{id}")).map_err(to_error)?;
    let local = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    if url.scheme() != "https" && !(local && url.scheme() == "http") {
        return Err("Недопустимый адрес сервера".into());
    }
    let Some(destination) = app.dialog().file().set_file_name(name).blocking_save_file() else {
        return Ok(false);
    };
    let destination = destination.into_path().map_err(to_error)?;
    let parent = destination.parent().ok_or("Недопустимый путь")?;
    let temporary = tempfile::NamedTempFile::new_in(parent).map_err(to_error)?;
    let mut writer = tokio::fs::File::from_std(temporary.reopen().map_err(to_error)?);
    let mut response = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(to_error)?
        .get(url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(to_error)?
        .error_for_status()
        .map_err(to_error)?;
    if !response.status().is_success() {
        return Err("Сервер не вернул файл".into());
    }
    let mut written = 0;
    while let Some(chunk) = response.chunk().await.map_err(to_error)? {
        written += chunk.len() as u64;
        if written > size {
            return Err("Размер файла не совпадает с записью в ленте".into());
        }
        writer.write_all(&chunk).await.map_err(to_error)?;
    }
    if written != size {
        return Err("Загрузка файла прервалась".into());
    }
    writer.sync_all().await.map_err(to_error)?;
    drop(writer);
    temporary.persist(destination).map_err(to_error)?;
    Ok(true)
}

fn secret_tool(action: &str) -> Command {
    let mut command = Command::new("secret-tool");
    command.arg(action);
    if action == "store" {
        command.arg("--label=Personal Sync");
    }
    command.args(["application", SERVICE, "account", "device"]);
    command
}

#[tauri::command]
async fn session_read() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let output = secret_tool("lookup").output().map_err(to_error)?;
        if output.status.success() {
            return String::from_utf8(output.stdout)
                .map(|value| Some(value.trim_end().to_owned()))
                .map_err(to_error);
        }
        if output.status.code() == Some(1) && output.stderr.is_empty() {
            return Ok(None);
        }
        Err("Системное хранилище секретов недоступно".into())
    })
    .await
    .map_err(to_error)?
}

#[tauri::command]
async fn session_write(value: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let clearing = value.is_none();
        let output = if let Some(value) = value {
            let mut child = secret_tool("store")
                .stdin(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(to_error)?;
            child
                .stdin
                .take()
                .ok_or("Недоступен ввод")?
                .write_all(value.as_bytes())
                .map_err(to_error)?;
            child.wait_with_output().map_err(to_error)?
        } else {
            secret_tool("clear").output().map_err(to_error)?
        };
        if output.status.success()
            || (clearing && output.status.code() == Some(1) && output.stderr.is_empty())
        {
            Ok(())
        } else {
            Err("Не удалось обновить системное хранилище секретов".into())
        }
    })
    .await
    .map_err(to_error)?
}

fn cache(app: &AppHandle) -> Result<Connection, String> {
    let path = app.path().app_data_dir().map_err(to_error)?;
    std::fs::create_dir_all(&path).map_err(to_error)?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).map_err(to_error)?;
    let conn = Connection::open(path.join("personal-sync.db")).map_err(to_error)?;
    conn.execute(
        "CREATE TABLE IF NOT EXISTS cache (device TEXT PRIMARY KEY, payload TEXT NOT NULL)",
        [],
    )
    .map_err(to_error)?;
    Ok(conn)
}

#[tauri::command]
fn cache_read(app: AppHandle, key: String) -> Result<Option<String>, String> {
    cache(&app)?
        .query_row(
            "SELECT payload FROM cache WHERE device = ?1",
            [key],
            |row| row.get(0),
        )
        .optional()
        .map_err(to_error)
}

#[tauri::command]
fn cache_write(app: AppHandle, key: String, value: String) -> Result<(), String> {
    cache(&app)?
        .execute(
            "INSERT OR REPLACE INTO cache VALUES (?1, ?2)",
            params![key, value],
        )
        .map(|_| ())
        .map_err(to_error)
}

#[tauri::command]
async fn enable_shortcuts(app: AppHandle) -> Result<(), String> {
    let enabled = app.state::<AtomicBool>();
    if enabled.swap(true, Ordering::AcqRel) {
        return Ok(());
    }
    let result = bind_shortcuts(app.clone()).await;
    if result.is_err() {
        enabled.store(false, Ordering::Release);
    }
    result
}

async fn bind_shortcuts(app: AppHandle) -> Result<(), String> {
    let portal = GlobalShortcuts::new().await.map_err(to_error)?;
    let session = portal
        .create_session(Default::default())
        .await
        .map_err(to_error)?;
    let shortcuts = [
        NewShortcut::new("send", "Отправить из буфера").preferred_trigger("CTRL+ALT+s"),
        NewShortcut::new("copy", "Скопировать последнее полученное")
            .preferred_trigger("CTRL+ALT+c"),
    ];
    let signals = portal.receive_activated().await.map_err(to_error)?;
    let request = portal
        .bind_shortcuts(&session, &shortcuts, None, Default::default())
        .await
        .map_err(to_error)?;
    request.response().map_err(to_error)?;
    let path = serde_json::to_value(&session)
        .map_err(to_error)?
        .as_str()
        .ok_or("Недоступен путь сессии хоткеев")?
        .to_owned();
    tauri::async_runtime::spawn(async move {
        if let Ok(closed) = session.receive_closed().await {
            futures_util::pin_mut!(closed);
            let signals = signals.take_until(closed.next().map(|_| ()));
            futures_util::pin_mut!(signals);
            while let Some(signal) = signals.next().await {
                if signal.session_handle().as_str() == path {
                    let _ = app.emit("clipboard-action", signal.shortcut_id());
                }
            }
        }
        app.state::<AtomicBool>().store(false, Ordering::Release);
    });
    Ok(())
}

fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .manage(AtomicBool::new(false))
        .invoke_handler(tauri::generate_handler![
            clipboard_read,
            clipboard_write,
            session_read,
            session_write,
            cache_read,
            cache_write,
            enable_shortcuts,
            download_file
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = watch_clipboard(handle).await {
                    eprintln!("Не удалось подписаться на изменения Klipper: {error}");
                }
            });
            let menu = MenuBuilder::new(app)
                .text("open", "Открыть")
                .text("send", "Отправить из буфера")
                .text("copy", "Скопировать последнее полученное")
                .separator()
                .text("quit", "Выход")
                .build()?;
            let icon = app
                .default_window_icon()
                .cloned()
                .ok_or("Нет иконки трея")?;
            TrayIconBuilder::new()
                .icon(icon)
                .tooltip("Personal Sync")
                .menu(&menu)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show(app),
                    "quit" => app.exit(0),
                    action => {
                        let _ = app.emit("clipboard-action", action);
                    }
                })
                .build(app)?;
            if std::env::var_os("PERSONAL_SYNC_START_IN_TRAY").is_none() {
                if let Some(window) = app.get_webview_window("main") {
                    window.show()?;
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("Не удалось запустить Personal Sync");
}
