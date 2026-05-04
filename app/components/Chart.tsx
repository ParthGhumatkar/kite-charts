'use client'

import { useEffect, useRef, useCallback } from 'react'
import {
  calculateSMA,
  calculateEMA,
  calculateBollingerBands,
  calculateVWAP,
  calculateRSI,
  calculateMACD,
} from '@/lib/indicators'

const IST_OFFSET = 19800

interface Candle {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}

interface ChartMeta {
  symbol: string
  currentPrice: number
  prevClose: number
  change: number
  changePercent: number
  dayHigh: number
  dayLow: number
  volume: number
}

interface ChartProps {
  symbol: string
  interval: string
  range: string
  activeIndicators: string[]
  onMetaLoad?: (meta: ChartMeta) => void
  onLoadingChange?: (loading: boolean) => void
  onMarketStatusChange?: (status: 'live' | 'closed' | 'login_required') => void
}

const INTRADAY = new Set(['1m', '15m', '1h'])

function chartOptions(width: number, height: number): any {
  return {
    layout: {
      background: { type: 'solid' as const, color: '#0d1117' },
      textColor: '#7d8590',
      fontFamily: '"JetBrains Mono", monospace',
      fontSize: 11,
    },
    grid: { vertLines: { color: '#161b22' }, horzLines: { color: '#161b22' } },
    rightPriceScale: { borderColor: '#21262d', textColor: '#7d8590' },
    timeScale: { borderColor: '#21262d', timeVisible: true, secondsVisible: false, fixLeftEdge: true },
    crosshair: { vertLine: { color: '#388bfd', labelBackgroundColor: '#388bfd' }, horzLine: { color: '#388bfd', labelBackgroundColor: '#388bfd' } },
    width,
    height,
  }
}

function labelDiv(text: string) {
  const el = document.createElement('div')
  el.innerText = text
  el.style.cssText = 'position:absolute;top:6px;left:8px;font-size:10px;color:#7d8590;font-family:"JetBrains Mono",monospace;pointer-events:none;z-index:2'
  return el
}

function isMarketOpen(): boolean {
  const now = new Date()
  const istMs = now.getTime() + 330 * 60 * 1000
  const ist = new Date(istMs)
  const day = ist.getUTCDay()
  if (day === 0 || day === 6) return false
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes()
  return mins >= 555 && mins <= 930 // 9:15–15:30
}

export default function Chart({ symbol, interval, range, activeIndicators, onMetaLoad, onLoadingChange, onMarketStatusChange }: ChartProps) {
  const mainRef = useRef<HTMLDivElement>(null)
  const rsiRef = useRef<HTMLDivElement>(null)
  const macdRef = useRef<HTMLDivElement>(null)

  const chartRef = useRef<any>(null)
  const rsiChartRef = useRef<any>(null)
  const macdChartRef = useRef<any>(null)
  const candleSeriesRef = useRef<any>(null)
  const volumeSeriesRef = useRef<any>(null)
  const overlayRefs = useRef<any[]>([])

  const showRSI = activeIndicators.includes('rsi')
  const showMACD = activeIndicators.includes('macd')

  // Init main chart once
  const initChart = useCallback(async () => {
    if (!mainRef.current) return
    const { createChart, CrosshairMode } = await import('lightweight-charts')

    if (chartRef.current) { chartRef.current.remove(); chartRef.current = null }

    const chart = createChart(mainRef.current, {
      ...chartOptions(mainRef.current.clientWidth, mainRef.current.clientHeight),
      crosshair: { mode: CrosshairMode.Normal, vertLine: { color: '#388bfd', labelBackgroundColor: '#388bfd' }, horzLine: { color: '#388bfd', labelBackgroundColor: '#388bfd' } },
    })

    const candleSeries = chart.addCandlestickSeries({
      upColor: '#00b37e', downColor: '#e83f3f', borderVisible: false,
      wickUpColor: '#00b37e', wickDownColor: '#e83f3f',
    })
    const volumeSeries = chart.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: 'volume' })
    chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } })

    chartRef.current = chart
    candleSeriesRef.current = candleSeries
    volumeSeriesRef.current = volumeSeries

    const observer = new ResizeObserver(() => {
      if (mainRef.current && chartRef.current)
        chartRef.current.resize(mainRef.current.clientWidth, mainRef.current.clientHeight)
    })
    observer.observe(mainRef.current)
    return () => { observer.disconnect(); chart.remove() }
  }, [])

  useEffect(() => {
    let cleanup: (() => void) | undefined
    initChart().then(fn => { cleanup = fn })
    return () => { cleanup?.() }
  }, [initChart])

  // Init/destroy RSI sub-chart
  useEffect(() => {
    if (!showRSI || !rsiRef.current) {
      if (rsiChartRef.current) { rsiChartRef.current.remove(); rsiChartRef.current = null }
      return
    }
    ;(async () => {
      const { createChart } = await import('lightweight-charts')
      if (rsiChartRef.current) { rsiChartRef.current.remove(); rsiChartRef.current = null }
      const c = createChart(rsiRef.current!, { ...chartOptions(rsiRef.current!.clientWidth, 150), crosshair: { vertLine: { color: '#388bfd', labelBackgroundColor: '#388bfd' }, horzLine: { color: '#388bfd', labelBackgroundColor: '#388bfd' } } })
      c.priceScale('right').applyOptions({ autoScale: false, minimum: 0, maximum: 100 } as any)
      rsiRef.current!.style.position = 'relative'
      rsiRef.current!.appendChild(labelDiv('RSI 14'))
      rsiChartRef.current = c
      const obs = new ResizeObserver(() => { if (rsiRef.current) c.resize(rsiRef.current.clientWidth, 150) })
      obs.observe(rsiRef.current!)
    })()
  }, [showRSI])

  // Init/destroy MACD sub-chart
  useEffect(() => {
    if (!showMACD || !macdRef.current) {
      if (macdChartRef.current) { macdChartRef.current.remove(); macdChartRef.current = null }
      return
    }
    ;(async () => {
      const { createChart } = await import('lightweight-charts')
      if (macdChartRef.current) { macdChartRef.current.remove(); macdChartRef.current = null }
      const c = createChart(macdRef.current!, { ...chartOptions(macdRef.current!.clientWidth, 150), crosshair: { vertLine: { color: '#388bfd', labelBackgroundColor: '#388bfd' }, horzLine: { color: '#388bfd', labelBackgroundColor: '#388bfd' } } })
      macdRef.current!.style.position = 'relative'
      macdRef.current!.appendChild(labelDiv('MACD 12,26,9'))
      macdChartRef.current = c
      const obs = new ResizeObserver(() => { if (macdRef.current) c.resize(macdRef.current.clientWidth, 150) })
      obs.observe(macdRef.current!)
    })()
  }, [showMACD])

  // Fetch + render data + indicators + auto-refresh
  useEffect(() => {
    let cancelled = false
    let refreshTimer: ReturnType<typeof setInterval> | null = null

    const updateIndicators = (raw: Candle[], act: Set<string>) => {
      for (const s of overlayRefs.current) {
        try { chartRef.current?.removeSeries(s) } catch {}
      }
      overlayRefs.current = []
      const chart = chartRef.current
      if (!chart) return

      const lineSeries = (color: string, width = 1, priceScaleId = 'right') =>
        chart.addLineSeries({ color, lineWidth: width, priceScaleId, crosshairMarkerVisible: false, lastValueVisible: false, priceLineVisible: false })

      if (act.has('sma20')) { const s = lineSeries('#f0c929', 1); s.setData(calculateSMA(raw, 20)); overlayRefs.current.push(s) }
      if (act.has('sma50')) { const s = lineSeries('#2962ff', 1); s.setData(calculateSMA(raw, 50)); overlayRefs.current.push(s) }
      if (act.has('ema9'))  { const s = lineSeries('#e91e63', 1); s.setData(calculateEMA(raw, 9));  overlayRefs.current.push(s) }
      if (act.has('bb')) {
        const bands = calculateBollingerBands(raw, 20, 2)
        const upper = lineSeries('#787b86', 1); upper.setData(bands.map(b => ({ time: b.time, value: b.upper })))
        const lower = lineSeries('#787b86', 1); lower.setData(bands.map(b => ({ time: b.time, value: b.lower })))
        overlayRefs.current.push(upper, lower)
      }
      if (act.has('vwap') && INTRADAY.has(interval)) { const s = lineSeries('#00bcd4', 1); s.setData(calculateVWAP(raw)); overlayRefs.current.push(s) }

      if (act.has('rsi') && rsiChartRef.current) {
        const rsiData = calculateRSI(raw, 14)
        try { rsiChartRef.current.removeSeries(rsiChartRef.current._rsiLine) } catch {}
        try { rsiChartRef.current.removeSeries(rsiChartRef.current._ob) } catch {}
        try { rsiChartRef.current.removeSeries(rsiChartRef.current._os) } catch {}
        const rsiLine = rsiChartRef.current.addLineSeries({ color: '#7e57c2', lineWidth: 1, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false })
        rsiLine.setData(rsiData)
        if (rsiData.length >= 2) {
          const first = rsiData[0].time; const last = rsiData[rsiData.length - 1].time
          const ob = rsiChartRef.current.addLineSeries({ color: '#787b86', lineWidth: 1, lineStyle: 2, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false })
          ob.setData([{ time: first, value: 70 }, { time: last, value: 70 }])
          const os = rsiChartRef.current.addLineSeries({ color: '#787b86', lineWidth: 1, lineStyle: 2, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false })
          os.setData([{ time: first, value: 30 }, { time: last, value: 30 }])
          rsiChartRef.current._ob = ob; rsiChartRef.current._os = os
        }
        rsiChartRef.current._rsiLine = rsiLine
        rsiChartRef.current.timeScale().fitContent()
      }

      if (act.has('macd') && macdChartRef.current) {
        const macdData = calculateMACD(raw, 12, 26, 9)
        try { macdChartRef.current.removeSeries(macdChartRef.current._macdLine) } catch {}
        try { macdChartRef.current.removeSeries(macdChartRef.current._sigLine) } catch {}
        try { macdChartRef.current.removeSeries(macdChartRef.current._hist) } catch {}
        const macdLine = macdChartRef.current.addLineSeries({ color: '#2962ff', lineWidth: 1, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false })
        macdLine.setData(macdData.map(d => ({ time: d.time, value: d.macd })))
        const sigLine = macdChartRef.current.addLineSeries({ color: '#e91e63', lineWidth: 1, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false })
        sigLine.setData(macdData.map(d => ({ time: d.time, value: d.signal })))
        const hist = macdChartRef.current.addHistogramSeries({ lastValueVisible: false, priceLineVisible: false })
        hist.setData(macdData.map(d => ({ time: d.time, value: d.histogram, color: d.histogram >= 0 ? '#00b37e80' : '#e83f3f80' })))
        macdChartRef.current._macdLine = macdLine; macdChartRef.current._sigLine = sigLine; macdChartRef.current._hist = hist
        macdChartRef.current.timeScale().fitContent()
      }

      const syncSubs = (r: any) => {
        if (rsiChartRef.current) try { rsiChartRef.current.timeScale().setVisibleRange(r) } catch {}
        if (macdChartRef.current) try { macdChartRef.current.timeScale().setVisibleRange(r) } catch {}
      }
      chartRef.current?.timeScale().subscribeVisibleTimeRangeChange(syncSubs)
    }

    const fetchData = async (isRefresh = false) => {
      if (cancelled) return
      if (!candleSeriesRef.current || !volumeSeriesRef.current) return
      if (!isRefresh) onLoadingChange?.(true)
      try {
        const res = await fetch(`/api/candles?symbol=${symbol}&interval=${interval}&range=${range}`)
        if (cancelled) return

        if (res.status === 401) {
          onMarketStatusChange?.('login_required')
          if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null }
          return
        }

        const data = await res.json()
        if (cancelled) return
        if (data.error) throw new Error(data.error)

        const raw: Candle[] = data.candles
        const candles: Candle[] = raw.map(c => ({ ...c, time: c.time + IST_OFFSET }))

        candleSeriesRef.current.setData(candles)
        volumeSeriesRef.current.setData(candles.map(c => ({
          time: c.time, value: c.volume,
          color: c.close >= c.open ? '#00b37e40' : '#e83f3f40',
        })))
        if (!isRefresh) chartRef.current?.timeScale().fitContent()
        onMetaLoad?.(data.meta)

        updateIndicators(raw, new Set(activeIndicators))
      } catch (e) {
        if (!isRefresh) console.error('Chart data fetch failed:', e)
        else console.warn('[auto-refresh] fetch failed, keeping existing data:', e)
      } finally {
        if (!isRefresh) onLoadingChange?.(false)
      }
    }

    // Report initial market status
    onMarketStatusChange?.(isMarketOpen() ? 'live' : 'closed')

    // Initial fetch
    const initTimer = setTimeout(() => fetchData(false), 150)

    // Auto-refresh interval
    const refreshMs = INTRADAY.has(interval) ? 15_000 : 60_000
    refreshTimer = setInterval(() => {
      if (cancelled) return
      const open = isMarketOpen()
      onMarketStatusChange?.(open ? 'live' : 'closed')
      if (open) fetchData(true)
    }, refreshMs)

    return () => {
      cancelled = true
      clearTimeout(initTimer)
      if (refreshTimer) clearInterval(refreshTimer)
    }
  }, [symbol, interval, range, activeIndicators, onMetaLoad, onLoadingChange, onMarketStatusChange])

  return (
    <div className="flex flex-col w-full h-full">
      <div ref={mainRef} className="flex-1 min-h-0 w-full" />
      {showRSI && <div ref={rsiRef} className="w-full flex-shrink-0 border-t border-[#21262d]" style={{ height: 150 }} />}
      {showMACD && <div ref={macdRef} className="w-full flex-shrink-0 border-t border-[#21262d]" style={{ height: 150 }} />}
    </div>
  )
}