// Kite Connect only — no fallback
import { NextRequest, NextResponse } from 'next/server'
import {
  getSession,
  getApiKey,
  getInstrumentToken,
  normalizeSymbol,
  toKiteInterval,
  getDateRange,
} from '@/lib/kite'

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const symbol = searchParams.get('symbol') || 'AKUMS'
  const interval = searchParams.get('interval') || '15m'
  const range = searchParams.get('range') || '1d'

  const accessToken = getSession()

  if (!accessToken) {
    return NextResponse.json(
      { error: 'Not authenticated. Login at /api/auth/login' },
      { status: 401 },
    )
  }

  try {
    const { tradingsymbol } = normalizeSymbol(symbol)
    const instrumentToken = await getInstrumentToken(symbol)
    const kiteInterval = toKiteInterval(interval)
    const { from, to } = getDateRange(range)

    const url = `https://api.kite.trade/instruments/historical/${instrumentToken}/${kiteInterval}?from=${from}&to=${to}&continuous=0&oi=0`

    const res = await fetch(url, {
      headers: {
        'X-Kite-Version': '3',
        Authorization: `token ${getApiKey()}:${accessToken}`,
      },
    })

    if (!res.ok) {
      const body = await res.text()
      throw new Error(`Kite API ${res.status}: ${body}`)
    }

    const data = await res.json()
    const rawCandles = data.data.candles

    const candles = rawCandles.map((c: any[]) => ({
      time: Math.floor(new Date(c[0]).getTime() / 1000),
      open: c[1],
      high: c[2],
      low: c[3],
      close: c[4],
      volume: c[5],
    }))

    const last = candles[candles.length - 1]
    const first = candles[0]

    const currentPrice = last?.close ?? 0
    const prevClose = first?.open ?? 0
    const change = currentPrice - prevClose
    const changePercent = prevClose ? (change / prevClose) * 100 : 0
    const dayHigh = Math.max(...candles.map((c: any) => c.high))
    const dayLow = Math.min(...candles.map((c: any) => c.low))
    const volume = candles.reduce((sum: number, c: any) => sum + c.volume, 0)

    return NextResponse.json({
      candles,
      source: 'kite',
      meta: {
        symbol: tradingsymbol,
        currentPrice,
        prevClose,
        change,
        changePercent,
        dayHigh,
        dayLow,
        volume,
      },
    })
  } catch (err) {
    console.error('Kite fetch error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Kite data fetch failed' },
      { status: 502 },
    )
  }
}