const IST_OFFSET = 19800

interface Candle {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}

function t(candle: Candle) {
  return candle.time + IST_OFFSET
}

export function calculateSMA(candles: Candle[], period: number): { time: number; value: number }[] {
  if (candles.length < period) return []
  const result = []
  for (let i = period - 1; i < candles.length; i++) {
    let sum = 0
    for (let j = 0; j < period; j++) sum += candles[i - j].close
    const value = sum / period
    if (isFinite(value)) result.push({ time: t(candles[i]), value })
  }
  return result
}

export function calculateEMA(candles: Candle[], period: number): { time: number; value: number }[] {
  if (candles.length < period) return []
  const k = 2 / (period + 1)
  let ema = candles.slice(0, period).reduce((s, c) => s + c.close, 0) / period
  const result = []
  for (let i = period - 1; i < candles.length; i++) {
    if (i === period - 1) {
      ema = candles.slice(0, period).reduce((s, c) => s + c.close, 0) / period
    } else {
      ema = candles[i].close * k + ema * (1 - k)
    }
    if (isFinite(ema)) result.push({ time: t(candles[i]), value: ema })
  }
  return result
}

export function calculateBollingerBands(
  candles: Candle[],
  period = 20,
  stdDevMult = 2,
): { time: number; upper: number; lower: number }[] {
  if (candles.length < period) return []
  const result = []
  for (let i = period - 1; i < candles.length; i++) {
    const slice = candles.slice(i - period + 1, i + 1)
    const mean = slice.reduce((s, c) => s + c.close, 0) / period
    const variance = slice.reduce((s, c) => s + (c.close - mean) ** 2, 0) / period
    const sd = Math.sqrt(variance)
    const upper = mean + stdDevMult * sd
    const lower = mean - stdDevMult * sd
    if (isFinite(upper) && isFinite(lower))
      result.push({ time: t(candles[i]), upper, lower })
  }
  return result
}

export function calculateVWAP(candles: Candle[]): { time: number; value: number }[] {
  if (!candles.length) return []
  const result = []
  let cumPV = 0
  let cumV = 0
  let lastDay = ''
  for (const c of candles) {
    const day = new Date((c.time + IST_OFFSET) * 1000).toISOString().slice(0, 10)
    if (day !== lastDay) { cumPV = 0; cumV = 0; lastDay = day }
    const tp = (c.high + c.low + c.close) / 3
    cumPV += tp * c.volume
    cumV += c.volume
    if (cumV > 0) {
      const value = cumPV / cumV
      if (isFinite(value)) result.push({ time: t(c), value })
    }
  }
  return result
}

export function calculateRSI(candles: Candle[], period = 14): { time: number; value: number }[] {
  if (candles.length < period + 1) return []
  const result = []
  let avgGain = 0
  let avgLoss = 0
  for (let i = 1; i <= period; i++) {
    const diff = candles[i].close - candles[i - 1].close
    if (diff > 0) avgGain += diff; else avgLoss += Math.abs(diff)
  }
  avgGain /= period
  avgLoss /= period
  for (let i = period; i < candles.length; i++) {
    if (i > period) {
      const diff = candles[i].close - candles[i - 1].close
      avgGain = (avgGain * (period - 1) + Math.max(diff, 0)) / period
      avgLoss = (avgLoss * (period - 1) + Math.max(-diff, 0)) / period
    }
    const rs = avgLoss === 0 ? 100 : avgGain / avgLoss
    const value = 100 - 100 / (1 + rs)
    if (isFinite(value)) result.push({ time: t(candles[i]), value })
  }
  return result
}

export function calculateMACD(
  candles: Candle[],
  fast = 12,
  slow = 26,
  signal = 9,
): { time: number; macd: number; signal: number; histogram: number }[] {
  const emaFast = calculateEMA(candles, fast)
  const emaSlow = calculateEMA(candles, slow)
  if (!emaFast.length || !emaSlow.length) return []

  const slowStart = slow - 1
  const fastStart = fast - 1
  const offset = slowStart - fastStart

  const macdLine: { time: number; value: number }[] = []
  for (let i = 0; i < emaSlow.length; i++) {
    const macdVal = emaFast[i + offset].value - emaSlow[i].value
    if (isFinite(macdVal)) macdLine.push({ time: emaSlow[i].time, value: macdVal })
  }

  if (macdLine.length < signal) return []
  const k = 2 / (signal + 1)
  let signalEma = macdLine.slice(0, signal).reduce((s, c) => s + c.value, 0) / signal
  const result = []
  for (let i = signal - 1; i < macdLine.length; i++) {
    if (i === signal - 1) {
      signalEma = macdLine.slice(0, signal).reduce((s, c) => s + c.value, 0) / signal
    } else {
      signalEma = macdLine[i].value * k + signalEma * (1 - k)
    }
    const macdVal = macdLine[i].value
    const histogram = macdVal - signalEma
    if (isFinite(macdVal) && isFinite(signalEma))
      result.push({ time: macdLine[i].time, macd: macdVal, signal: signalEma, histogram })
  }
  return result
}
