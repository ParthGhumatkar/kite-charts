// force-rebuild
mod kite;
mod models;

use models::CandleResponse;

#[tauri::command]
async fn get_login_url(app_handle: tauri::AppHandle) -> Result<String, String> {
    kite::start_oauth_server(app_handle).await?;
    Ok(kite::get_login_url())
}

#[tauri::command]
async fn check_session() -> Result<bool, String> {
    Ok(kite::get_session().is_some())
}

#[tauri::command]
async fn get_candles(
    symbol: String,
    interval: String,
    range: String,
) -> Result<CandleResponse, String> {
    kite::fetch_candles(&symbol, &interval, &range).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    dotenv::dotenv().ok();
    kite::load_session_from_disk();

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_login_url,
            check_session,
            get_candles
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
