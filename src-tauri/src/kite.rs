use crate::models::*;
use chrono::{Datelike, FixedOffset, TimeZone, Utc};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::Emitter;

static SESSION: Mutex<Option<KiteSession>> = Mutex::new(None);
static INSTRUMENTS: Mutex<Option<InstrumentCache>> = Mutex::new(None);

const CACHE_TTL_SECS: i64 = 12 * 60 * 60;
const SESSION_FILE: &str = ".kite-session.json";
const INSTRUMENTS_FILE: &str = ".kite-instruments.json";

fn api_key() -> String {
    std::env::var("KITE_API_KEY").unwrap_or_default()
}

fn api_secret() -> String {
    std::env::var("KITE_API_SECRET").unwrap_or_default()
}

fn ist_now() -> chrono::DateTime<FixedOffset> {
    let ist = FixedOffset::east_opt(5 * 3600 + 30 * 60).unwrap();
    Utc::now().with_timezone(&ist)
}

fn ist_today() -> String {
    ist_now().format("%Y-%m-%d").to_string()
}

fn data_dir() -> std::path::PathBuf {
    let exe = std::env::current_exe().unwrap_or_default();
    exe.parent().unwrap_or(std::path::Path::new(".")).to_path_buf()
}

// --- Session management ---

pub fn load_session_from_disk() {
    let path = data_dir().join(SESSION_FILE);
    if let Ok(contents) = std::fs::read_to_string(&path) {
        if let Ok(sess) = serde_json::from_str::<KiteSession>(&contents) {
            if sess.date == ist_today() {
                log::info!("[kite] loaded session from disk (date={})", sess.date);
                if let Ok(mut guard) = SESSION.lock() {
                    *guard = Some(sess);
                }
            } else {
                log::info!("[kite] disk session expired (date={})", sess.date);
            }
        }
    }
}

fn save_session_to_disk(sess: &KiteSession) {
    let path = data_dir().join(SESSION_FILE);
    if let Ok(json) = serde_json::to_string(sess) {
        let _ = std::fs::write(path, json);
    }
}

pub fn save_session(access_token: String) {
    let sess = KiteSession {
        access_token,
        date: ist_today(),
    };
    save_session_to_disk(&sess);
    if let Ok(mut guard) = SESSION.lock() {
        *guard = Some(sess);
    }
}

pub fn get_session() -> Option<String> {
    let guard = SESSION.lock().ok()?;
    let sess = guard.as_ref()?;
    if sess.date != ist_today() {
        return None;
    }
    Some(sess.access_token.clone())
}

pub fn get_login_url() -> String {
    format!(
        "https://kite.zerodha.com/connect/login?api_key={}&v=3",
        api_key()
    )
}

pub async fn generate_session(request_token: &str) -> Result<String, String> {
    let key = api_key();
    let secret = api_secret();

    let mut hasher = Sha256::new();
    hasher.update(format!("{}{}{}", key, request_token, secret));
    let checksum = hex::encode(hasher.finalize());

    let client = reqwest::Client::new();
    let res = client
        .post("https://api.kite.trade/session/token")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("X-Kite-Version", "3")
        .body(format!(
            "api_key={}&request_token={}&checksum={}",
            key, request_token, checksum
        ))
        .send()
        .await
        .map_err(|e| format!("Session request failed: {}", e))?;

    let status = res.status();
    let body: serde_json::Value = res
        .json()
        .await
        .map_err(|e| format!("Failed to parse session response: {}", e))?;

    if !status.is_success() {
        let msg = body["message"].as_str().unwrap_or("Unknown error");
        return Err(format!("Session generation failed: {}", msg));
    }

    let access_token = body["data"]["access_token"]
        .as_str()
        .ok_or("Missing access_token in response")?
        .to_string();

    save_session(access_token.clone());
    log::info!("[kite] session created successfully");
    Ok(access_token)
}

// --- Symbol normalization ---

pub struct NormalizedSymbol {
    pub tradingsymbol: String,
    pub is_index: bool,
}

pub fn normalize_symbol(raw: &str) -> NormalizedSymbol {
    let decoded = raw.replace("%5E", "^");
    match decoded.as_str() {
        "^NSEI" => NormalizedSymbol {
            tradingsymbol: "NIFTY 50".into(),
            is_index: true,
        },
        "^NSEBANK" => NormalizedSymbol {
            tradingsymbol: "NIFTY BANK".into(),
            is_index: true,
        },
        other => {
            let clean = other
                .trim_end_matches(".NS")
                .trim_end_matches(".BO")
                .trim_end_matches(".ns")
                .trim_end_matches(".bo")
                .to_string();
            NormalizedSymbol {
                tradingsymbol: clean,
                is_index: false,
            }
        }
    }
}

// --- Instrument cache ---

fn load_instruments_from_disk() -> Option<InstrumentCache> {
    let path = data_dir().join(INSTRUMENTS_FILE);
    let contents = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&contents).ok()
}

fn save_instruments_to_disk(cache: &InstrumentCache) {
    let path = data_dir().join(INSTRUMENTS_FILE);
    if let Ok(json) = serde_json::to_string(cache) {
        let _ = std::fs::write(path, json);
    }
}

async fn fetch_instruments(access_token: &str) -> Result<HashMap<String, u64>, String> {
    let client = reqwest::Client::new();
    let res = client
        .get("https://api.kite.trade/instruments/NSE")
        .header("X-Kite-Version", "3")
        .header(
            "Authorization",
            format!("token {}:{}", api_key(), access_token),
        )
        .send()
        .await
        .map_err(|e| format!("Instruments fetch failed: {}", e))?;

    if !res.status().is_success() {
        return Err(format!(
            "Instruments fetch failed: HTTP {}",
            res.status().as_u16()
        ));
    }

    let csv = res
        .text()
        .await
        .map_err(|e| format!("Failed to read instruments CSV: {}", e))?;

    let mut instruments: HashMap<String, u64> = HashMap::new();
    for line in csv.lines().skip(1) {
        let cols: Vec<&str> = line.split(',').collect();
        if cols.len() < 11 {
            continue;
        }
        let token: u64 = match cols[0].parse() {
            Ok(t) => t,
            Err(_) => continue,
        };
        let trading_symbol = cols[2];
        let instrument_type = cols[9];
        let segment = cols[10];

        if (segment == "NSE" && instrument_type == "EQ") || segment == "INDICES" {
            if !trading_symbol.is_empty() {
                instruments.insert(trading_symbol.to_string(), token);
            }
        }
    }

    let cache = InstrumentCache {
        instruments: instruments.clone(),
        cached_at: Utc::now().timestamp(),
    };
    save_instruments_to_disk(&cache);

    if let Ok(mut guard) = INSTRUMENTS.lock() {
        *guard = Some(cache);
    }

    log::info!(
        "[kite] instrument cache refreshed — {} instruments",
        instruments.len()
    );
    Ok(instruments)
}

pub async fn get_instrument_token(raw_symbol: &str) -> Result<u64, String> {
    let norm = normalize_symbol(raw_symbol);
    let access_token = get_session().ok_or("Not authenticated")?;
    let now = Utc::now().timestamp();

    // Try memory cache first
    let cached = {
        let guard = INSTRUMENTS.lock().map_err(|e| e.to_string())?;
        guard.clone()
    };

    let instruments = if let Some(ref c) = cached {
        if now - c.cached_at < CACHE_TTL_SECS {
            c.instruments.clone()
        } else {
            fetch_instruments(&access_token).await?
        }
    } else {
        // Try disk
        if let Some(disk) = load_instruments_from_disk() {
            if now - disk.cached_at < CACHE_TTL_SECS {
                let instr = disk.instruments.clone();
                if let Ok(mut guard) = INSTRUMENTS.lock() {
                    *guard = Some(disk);
                }
                instr
            } else {
                fetch_instruments(&access_token).await?
            }
        } else {
            fetch_instruments(&access_token).await?
        }
    };

    // Lookup
    if let Some(&token) = instruments.get(&norm.tradingsymbol) {
        log::info!(
            "[kite] resolved \"{}\" -> token {}",
            norm.tradingsymbol,
            token
        );
        return Ok(token);
    }

    // Cache miss — force refresh and retry once
    log::warn!(
        "[kite] \"{}\" not found — forcing cache refresh",
        norm.tradingsymbol
    );
    let fresh = fetch_instruments(&access_token).await?;

    if let Some(&token) = fresh.get(&norm.tradingsymbol) {
        log::info!(
            "[kite] resolved \"{}\" -> token {} (after refresh)",
            norm.tradingsymbol,
            token
        );
        return Ok(token);
    }

    // Still not found — show closest matches
    let total = fresh.len();
    let upper = norm.tradingsymbol.to_uppercase();
    let fuzzy: Vec<&String> = fresh
        .keys()
        .filter(|s| s.to_uppercase().contains(&upper))
        .take(5)
        .collect();
    Err(format!(
        "Symbol \"{}\" not found in {} NSE instruments. Closest matches: {:?}",
        norm.tradingsymbol, total, fuzzy
    ))
}

// --- Interval mapping ---

pub fn to_kite_interval(interval: &str) -> &str {
    match interval {
        "1m" => "minute",
        "5m" => "5minute",
        "15m" => "15minute",
        "30m" => "30minute",
        "1h" => "60minute",
        "1d" => "day",
        "1wk" => "week",
        _ => "15minute",
    }
}

// --- Date range ---

pub fn get_date_range(range: &str) -> (String, String) {
    let ist = FixedOffset::east_opt(5 * 3600 + 30 * 60).unwrap();
    let now = Utc::now().with_timezone(&ist);
    let to = now.format("%Y-%m-%d %H:%M:%S").to_string();

    let from_dt = match range {
        "1d" => now - chrono::Duration::days(1),
        "5d" => now - chrono::Duration::days(5),
        "1mo" => {
            let y = now.year();
            let m = now.month();
            let d = now.day();
            if m == 1 {
                ist.with_ymd_and_hms(y - 1, 12, d.min(31), 0, 0, 0)
                    .single()
                    .unwrap_or(now - chrono::Duration::days(30))
            } else {
                let prev_m = m - 1;
                let max_d = days_in_month(y, prev_m);
                ist.with_ymd_and_hms(y, prev_m, d.min(max_d), 0, 0, 0)
                    .single()
                    .unwrap_or(now - chrono::Duration::days(30))
            }
        }
        "3mo" => now - chrono::Duration::days(90),
        "1y" => {
            let y = now.year() - 1;
            let m = now.month();
            let d = now.day();
            let max_d = days_in_month(y, m);
            ist.with_ymd_and_hms(y, m, d.min(max_d), 0, 0, 0)
                .single()
                .unwrap_or(now - chrono::Duration::days(365))
        }
        _ => now - chrono::Duration::days(1),
    };

    let from = from_dt.format("%Y-%m-%d %H:%M:%S").to_string();
    (from, to)
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 {
                29
            } else {
                28
            }
        }
        _ => 30,
    }
}

// --- Candle fetch ---

pub async fn fetch_candles(
    symbol: &str,
    interval: &str,
    range: &str,
) -> Result<CandleResponse, String> {
    let access_token = get_session().ok_or("Not authenticated")?;

    // --- Step 1: Token lookup ---
    println!("[DEBUG fetch_candles] Symbol requested: {}", symbol);
    let instrument_token = get_instrument_token(symbol).await?;
    println!("[DEBUG fetch_candles] Resolved Instrument Token: {}", instrument_token);
    if instrument_token == 0 {
        return Err(format!("Instrument token not found in cache for symbol: {}", symbol));
    }

    let kite_interval = to_kite_interval(interval);
    let (from, to) = get_date_range(range);

    // --- Step 2: Build and print exact URL ---
    let request_url = format!(
        "https://api.kite.trade/instruments/historical/{}/{}",
        instrument_token, kite_interval
    );
    println!("[DEBUG fetch_candles] Fetching URL: {}", request_url);
    println!("[DEBUG fetch_candles] Params: from={} to={} interval={}", from, to, kite_interval);

    let client = reqwest::Client::new();
    let response = client
        .get(&request_url)
        .query(&[
            ("from", from.as_str()),
            ("to", to.as_str()),
            ("continuous", "0"),
            ("oi", "0"),
        ])
        .header("X-Kite-Version", "3")
        .header(
            "Authorization",
            format!("token {}:{}", api_key(), access_token),
        )
        .send()
        .await
        .map_err(|e| format!("HTTP request failed: {}", e))?;

    // --- Step 3: Capture raw text before JSON parse ---
    let status = response.status();
    println!("[DEBUG fetch_candles] HTTP Status Code: {}", status);

    let raw_text = response.text().await.unwrap_or_default();
    println!("[DEBUG fetch_candles] Raw API Response: {}", raw_text);

    if !status.is_success() {
        return Err(format!("Zerodha API Error ({}): {}", status, raw_text));
    }

    // --- Parse JSON from raw text ---
    let body: serde_json::Value = serde_json::from_str(&raw_text)
        .map_err(|e| format!("Failed to parse candle JSON: {} | raw={}", e, &raw_text[..raw_text.len().min(500)]))?;

    println!("[DEBUG fetch_candles] candles array length={}", body["data"]["candles"].as_array().map(|a| a.len()).unwrap_or(0));

    let raw_candles = body["data"]["candles"]
        .as_array()
        .ok_or_else(|| format!("Missing candles array. Body keys: {}",
            body.as_object().map(|o| o.keys().cloned().collect::<Vec<_>>().join(", ")).unwrap_or_default()
        ))?;

    let mut candles: Vec<Candle> = Vec::with_capacity(raw_candles.len());
    for c in raw_candles {
        let arr = c.as_array().ok_or("Invalid candle format")?;
        if arr.len() < 6 {
            continue;
        }

        let timestamp_str = arr[0].as_str().unwrap_or("");
        let time = parse_kite_timestamp(timestamp_str)?;

        candles.push(Candle {
            time,
            open: arr[1].as_f64().unwrap_or(0.0),
            high: arr[2].as_f64().unwrap_or(0.0),
            low: arr[3].as_f64().unwrap_or(0.0),
            close: arr[4].as_f64().unwrap_or(0.0),
            volume: arr[5].as_f64().unwrap_or(0.0),
        });
    }

    let meta = build_meta(symbol, &candles);
    Ok(CandleResponse { candles, meta })
}

fn parse_kite_timestamp(s: &str) -> Result<i64, String> {
    // Kite returns "2024-01-15T09:15:00+0530" format
    let ist = FixedOffset::east_opt(5 * 3600 + 30 * 60).unwrap();

    // Try parsing with timezone
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
        return Ok(dt.timestamp());
    }

    // Try "2024-01-15T09:15:00+0530"
    if let Ok(dt) = chrono::DateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%z") {
        return Ok(dt.timestamp());
    }

    // Try naive "2024-01-15 09:15:00" (assume IST)
    if let Ok(naive) = chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S") {
        if let Some(dt) = ist.from_local_datetime(&naive).single() {
            return Ok(dt.timestamp());
        }
    }

    // Try naive with T separator
    if let Ok(naive) = chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S") {
        if let Some(dt) = ist.from_local_datetime(&naive).single() {
            return Ok(dt.timestamp());
        }
    }

    Err(format!("Cannot parse timestamp: {}", s))
}

fn build_meta(symbol: &str, candles: &[Candle]) -> ChartMeta {
    if candles.is_empty() {
        return ChartMeta {
            symbol: symbol.to_string(),
            price: 0.0,
            change: 0.0,
            change_percent: 0.0,
            high: 0.0,
            low: 0.0,
            volume: 0.0,
            prev_close: 0.0,
        };
    }

    let last = &candles[candles.len() - 1];
    let first = &candles[0];

    let price = last.close;
    let prev_close = first.open;
    let change = price - prev_close;
    let change_percent = if prev_close != 0.0 {
        (change / prev_close) * 100.0
    } else {
        0.0
    };

    let high = candles.iter().map(|c| c.high).fold(f64::NEG_INFINITY, f64::max);
    let low = candles.iter().map(|c| c.low).fold(f64::INFINITY, f64::min);
    let volume: f64 = candles.iter().map(|c| c.volume).sum();

    ChartMeta {
        symbol: symbol.to_string(),
        price,
        change,
        change_percent,
        high,
        low,
        volume,
        prev_close,
    }
}

// --- OAuth localhost callback server ---

pub async fn start_oauth_server(
    app_handle: tauri::AppHandle,
) -> Result<(), String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:17380")
        .await
        .map_err(|e| format!("Failed to bind OAuth callback server: {}", e))?;

    log::info!("[kite] OAuth callback server listening on 127.0.0.1:17380");

    tokio::spawn(async move {
        // Accept one connection then shut down
        if let Ok((mut stream, _)) = listener.accept().await {
            let mut buf = vec![0u8; 4096];
            let n = stream.read(&mut buf).await.unwrap_or(0);
            let request = String::from_utf8_lossy(&buf[..n]).to_string();

            // Extract request_token from GET /callback?request_token=xxx&...
            let mut success = false;
            if let Some(query_start) = request.find('?') {
                let query_end = request[query_start..].find(' ').unwrap_or(request.len() - query_start);
                let query = &request[query_start + 1..query_start + query_end];
                for param in query.split('&') {
                    let parts: Vec<&str> = param.splitn(2, '=').collect();
                    if parts.len() == 2 && parts[0] == "request_token" {
                        let request_token = parts[1];
                        log::info!("[kite] received request_token from OAuth callback");

                        match generate_session(request_token).await {
                            Ok(_) => {
                                success = true;
                                log::info!("[kite] OAuth session exchange successful");
                            }
                            Err(e) => {
                                log::error!("[kite] OAuth session exchange failed: {}", e);
                            }
                        }
                        break;
                    }
                }
            }

            // Send response to browser
            let (status_text, body_text) = if success {
                ("200 OK", "<html><body style='background:#0d1117;color:#00b37e;font-family:sans-serif;display:flex;justify-content:center;align-items:center;height:100vh;margin:0'><h1>Login successful! You can close this tab.</h1></body></html>")
            } else {
                ("500 Internal Server Error", "<html><body style='background:#0d1117;color:#e83f3f;font-family:sans-serif;display:flex;justify-content:center;align-items:center;height:100vh;margin:0'><h1>Login failed. Please try again.</h1></body></html>")
            };

            let response = format!(
                "HTTP/1.1 {}\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n{}",
                status_text, body_text
            );
            let _ = stream.write_all(response.as_bytes()).await;
            let _ = stream.flush().await;

            // Emit event to frontend
            let _ = app_handle.emit("oauth-callback", serde_json::json!({ "success": success }));
        }
    });

    Ok(())
}
