use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Candle {
    pub time: i64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChartMeta {
    pub symbol: String,
    pub price: f64,
    pub change: f64,
    pub change_percent: f64,
    pub high: f64,
    pub low: f64,
    pub volume: f64,
    pub prev_close: f64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CandleResponse {
    pub candles: Vec<Candle>,
    pub meta: ChartMeta,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct KiteSession {
    pub access_token: String,
    pub date: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct InstrumentCache {
    pub instruments: std::collections::HashMap<String, u64>,
    pub cached_at: i64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SearchResult {
    pub tradingsymbol: String,
    pub instrument_token: u64,
}
