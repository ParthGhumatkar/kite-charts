export interface Candle {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}

export interface ChartMeta {
  symbol: string
  price: number
  change: number
  change_percent: number
  high: number
  low: number
  volume: number
  prev_close: number
}

export interface CandleResponse {
  candles: Candle[]
  meta: ChartMeta
}
