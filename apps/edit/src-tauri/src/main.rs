#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod files;
use files::{Entry, Files, Opened};
use tauri::{Emitter, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
async fn choose_files(
    app: tauri::AppHandle,
    files: State<'_, Files>,
) -> Result<Vec<Opened>, String> {
    let paths = app
        .dialog()
        .file()
        .add_filter("Markdown", &["md", "markdown", "txt"])
        .blocking_pick_files()
        .unwrap_or_default();
    paths
        .into_iter()
        .map(|path| files.open(path.into_path().map_err(|e| e.to_string())?))
        .collect()
}
#[tauri::command]
async fn choose_folder(
    app: tauri::AppHandle,
    files: State<'_, Files>,
) -> Result<Vec<Entry>, String> {
    match app.dialog().file().blocking_pick_folder() {
        Some(path) => files.folder(path.into_path().map_err(|e| e.to_string())?),
        None => Ok(vec![]),
    }
}
#[tauri::command]
async fn read_document(id: String, files: State<'_, Files>) -> Result<String, String> {
    files.read(&id)
}
#[tauri::command]
async fn write_document(
    id: String,
    text: String,
    expected: String,
    files: State<'_, Files>,
) -> Result<Entry, String> {
    files.write(&id, &text, &expected)
}
#[tauri::command]
async fn save_document(
    name: String,
    text: String,
    app: tauri::AppHandle,
    files: State<'_, Files>,
) -> Result<Option<Entry>, String> {
    // A renderer-supplied suggested name never becomes a path.
    let name = std::path::Path::new(&name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled.md");
    match app
        .dialog()
        .file()
        .set_file_name(name)
        .add_filter("Markdown", &["md"])
        .blocking_save_file()
    {
        Some(path) => files
            .save_as(path.into_path().map_err(|e| e.to_string())?, &text)
            .map(Some),
        None => Ok(None),
    }
}
#[tauri::command]
async fn read_asset(
    id: String,
    relative: String,
    files: State<'_, Files>,
) -> Result<String, String> {
    files.asset(&id, &relative)
}
#[tauri::command]
async fn confirm_action(message: String, app: tauri::AppHandle) -> bool {
    app.dialog()
        .message(message)
        .title("Sprig Edit")
        .buttons(MessageDialogButtons::OkCancel)
        .blocking_show()
}
#[tauri::command]
async fn open_external(url: String, app: tauri::AppHandle) -> Result<(), String> {
    let url = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(url.scheme(), "https" | "http" | "mailto") {
        return Err("Only web and email links may open externally.".into());
    }
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|e| e.to_string())
}
struct LaunchFiles(std::sync::Mutex<Vec<Opened>>);
#[tauri::command]
fn launch_files(files: State<'_, LaunchFiles>) -> Result<Vec<Opened>, String> {
    Ok(std::mem::take(
        &mut *files.0.lock().map_err(|e| e.to_string())?,
    ))
}
fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Files::default())
        .manage(LaunchFiles(std::sync::Mutex::new(vec![])))
        .on_menu_event(|app, event| {
            let _ = app.emit("menu-action", event.id().as_ref());
        })
        .setup(|app| {
            use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
            let file = SubmenuBuilder::new(app, "File")
                .item(
                    &MenuItemBuilder::with_id("new", "New")
                        .accelerator("CmdOrCtrl+N")
                        .build(app)?,
                )
                .item(
                    &MenuItemBuilder::with_id("open", "Open…")
                        .accelerator("CmdOrCtrl+O")
                        .build(app)?,
                )
                .text("folder", "Open Folder…")
                .separator()
                .item(
                    &MenuItemBuilder::with_id("save", "Save")
                        .accelerator("CmdOrCtrl+S")
                        .build(app)?,
                )
                .item(
                    &MenuItemBuilder::with_id("save-as", "Save As…")
                        .accelerator("CmdOrCtrl+Shift+S")
                        .build(app)?,
                )
                .separator()
                .close_window()
                .build()?;
            let edit = SubmenuBuilder::new(app, "Edit")
                .item(
                    &MenuItemBuilder::with_id("undo", "Undo")
                        .accelerator("CmdOrCtrl+Z")
                        .build(app)?,
                )
                .item(
                    &MenuItemBuilder::with_id("redo", "Redo")
                        .accelerator("CmdOrCtrl+Shift+Z")
                        .build(app)?,
                )
                .separator()
                .cut()
                .copy()
                .paste()
                .select_all()
                .separator()
                .item(
                    &MenuItemBuilder::with_id("find", "Find…")
                        .accelerator("CmdOrCtrl+F")
                        .build(app)?,
                )
                .separator()
                .text("bold", "Bold")
                .text("italic", "Italic")
                .text("link", "Insert Link…")
                .text("table", "Insert Table")
                .text("image", "Insert Image…")
                .build()?;
            let view = SubmenuBuilder::new(app, "View")
                .text("files", "Toggle Files")
                .text("inspector", "Toggle Inspector")
                .separator()
                .text("visual", "Visual")
                .text("source", "Source")
                .build()?;
            let help = SubmenuBuilder::new(app, "Help")
                .text("about", "About Sprig Edit")
                .build()?;
            let menu = MenuBuilder::new(app);
            #[cfg(target_os = "macos")]
            let application = SubmenuBuilder::new(app, "Sprig Edit")
                .about(None)
                .separator()
                .services()
                .separator()
                .hide()
                .hide_others()
                .show_all()
                .separator()
                .quit()
                .build()?;
            #[cfg(target_os = "macos")]
            let menu = menu.item(&application);
            let menu = menu.items(&[&file, &edit, &view, &help]).build()?;
            app.set_menu(menu)?;
            // OS launch arguments grant documents without exposing path-based IPC.
            for path in std::env::args_os()
                .skip(1)
                .filter(|p| !p.to_string_lossy().starts_with('-'))
            {
                if let Ok(doc) = app.state::<Files>().open(path.into()) {
                    if let Ok(mut queue) = app.state::<LaunchFiles>().0.lock() {
                        queue.push(doc);
                    }
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            choose_files,
            choose_folder,
            read_document,
            write_document,
            save_document,
            read_asset,
            confirm_action,
            launch_files,
            open_external
        ])
        .build(tauri::generate_context!())
        .expect("Unable to start Sprig Edit");
    app.run(|app, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = event {
            for url in urls {
                if let Ok(path) = url.to_file_path() {
                    if let Ok(doc) = app.state::<Files>().open(path) {
                        if let Ok(mut queue) = app.state::<LaunchFiles>().0.lock() {
                            queue.push(doc);
                        }
                    }
                }
            }
            let _ = app.emit("files-opened", ());
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app, event);
    });
}
