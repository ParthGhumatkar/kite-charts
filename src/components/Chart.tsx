import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  createChart, CrosshairMode,
  CandlestickSeries, HistogramSeries, LineSeries,
} from 'lightweight-charts'
import {
  calculateSMA,
  calculateEMA,
  calculateBollingerBands,
  calculateVWAP,
  calculateRSI,
  calculateMACD,
} from '../lib/indicators'
import type { Candle, CandleResponse } from '../types'

const IST_OFFSET = 19800

interface ChartProps {
  symbol: string
  interval: string
  range: string
  activeIndicators: string[]
  onMetaLoad?: (meta: CandleResponse['meta']) => void
  onLoadingChange?: (loading: boolean) => void
  onMarketStatusChange?: (status: 'live' | 'closed' | 'login_required') => void
}

const INTRADAY = new Set(['1m', '15m', '1h'])

function chartOptions(width: number, height: number): any {
  return {
    logo: { visible: false },
    layout: {
      background: { type: 'solid' as const, color: '#0d1117' },
      textColor: '#7d8590',
      fontFamily: '"JetBrains Mono", monospace',
      fontSize: 11,
    },
    grid: { vertLines: { color: '#161b22' }, horzLines: { color: '#161b22' } },
    leftPriceScale: { visible: false, borderColor: 'transparent' },
    rightPriceScale: { borderColor: '#21262d', textColor: '#7d8590' },
    timeScale: { borderColor: '#21262d', timeVisible: true, secondsVisible: false, fixLeftEdge: true },
    crosshair: {
      vertLine: { color: '#388bfd', labelBackgroundColor: '#388bfd' },
      horzLine: { color: '#388bfd', labelBackgroundColor: '#388bfd' },
    },
    width,
    height,
  }
}

function labelDiv(text: string) {
  const el = document.createElement('div')
  el.innerText = text
  el.style.cssText =
    'position:absolute;top:6px;left:8px;font-size:10px;color:#7d8590;font-family:"JetBrains Mono",monospace;pointer-events:none;z-index:2'
  return el
}

function isMarketOpen(): boolean {
  const now = new Date()
  const istMs = now.getTime() + 330 * 60 * 1000
  const ist = new Date(istMs)
  const day = ist.getUTCDay()
  if (day === 0 || day === 6) return false
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes()
  return mins >= 555 && mins <= 930
}

export default function Chart({
  symbol, interval, range, activeIndicators,
  onMetaLoad, onLoadingChange, onMarketStatusChange,
}: ChartProps) {
  const [chartError, setChartError] = useState<string | null>(null)
  const mainRef = useRef<HTMLDivElement>(null)
  const rsiRef = useRef<HTMLDivElement>(null)
  const macdRef = useRef<HTMLDivElement>(null)

  const chartRef = useRef<any>(null)
  const rsiChartRef = useRef<any>(null)
  const macdChartRef = useRef<any>(null)
  const candleSeriesRef = useRef<any>(null)
  const volumeSeriesRef = useRef<any>(null)
  const overlayRefs = useRef<any[]>([])
  const syncUnsubs = useRef<(() => void)[]>([])

  const showRSI = activeIndicators.includes('rsi')
  const showMACD = activeIndicators.includes('macd')

  // Single unified effect: chart init + data fetch + auto-refresh
  // Cleanup is always paired with init — no split lifecycle.
  useEffect(() => {
    const container = mainRef.current
    if (!container || container.clientWidth === 0) return

    let cancelled = false
    const isMounted = { current: true }
    let refreshTimer: ReturnType<typeof setInterval> | null = null
    let resizeObserver: ResizeObserver | null = null

    // --- Chart init ---
    let chart: any = null
    try {
      if (chartRef.current) {
        try { chartRef.current.remove() } catch {}
        chartRef.current = null
      }
      candleSeriesRef.current = null
      volumeSeriesRef.current = null

      chart = createChart(container, {
        ...chartOptions(container.clientWidth, container.clientHeight),
        crosshair: {
          mode: CrosshairMode.Normal,
          vertLine: { color: '#388bfd', labelBackgroundColor: '#388bfd' },
          horzLine: { color: '#388bfd', labelBackgroundColor: '#388bfd' },
        },
      })
      chartRef.current = chart

      candleSeriesRef.current = chart.addSeries(CandlestickSeries, {
        upColor: '#00b37e', downColor: '#e83f3f', borderVisible: false,
        wickUpColor: '#00b37e', wickDownColor: '#e83f3f',
      })
      volumeSeriesRef.current = chart.addSeries(HistogramSeries, {
        priceFormat: { type: 'volume' }, priceScaleId: 'volume',
      })
      chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } })

      resizeObserver = new ResizeObserver(() => {
        if (container && chartRef.current) {
          try { chartRef.current.resize(container.clientWidth, container.clientHeight) } catch {}
        }
      })
      resizeObserver.observe(container)
    } catch (initErr) {
      console.error('Chart init error:', initErr)
      return
    }

    // --- Sync helper ---
    function setupSync() {
      syncUnsubs.current.forEach(fn => fn())
      syncUnsubs.current = []
      const allCharts = [chartRef.current, rsiChartRef.current, macdChartRef.current].filter(Boolean)
      if (allCharts.length < 2) return
      let isSyncing = false
      allCharts.forEach((source: any, i: number) => {
        const targets = allCharts.filter((_: any, j: number) => j !== i)
        const unsub = source.timeScale().subscribeVisibleLogicalRangeChange((lr: any) => {
          if (isSyncing || !lr) return
          isSyncing = true
          targets.forEach((t: any) => { try { t.timeScale().setVisibleLogicalRange(lr) } catch {} })
          isSyncing = false
        })
        if (typeof unsub === 'function') syncUnsubs.current.push(unsub)
      })
    }

    // --- Indicator helper ---
    const updateIndicators = (raw: Candle[], act: Set<string>) => {
      for (const s of overlayRefs.current) {
        try { chartRef.current?.removeSeries(s) } catch {}
      }
      overlayRefs.current = []
      if (!chartRef.current) return

      const addLine = (color: string, width = 1, priceScaleId = 'right') =>
        chartRef.current.addSeries(LineSeries, {
          color, lineWidth: width, priceScaleId,
          crosshairMarkerVisible: false, lastValueVisible: false, priceLineVisible: false,
        })

      if (act.has('sma20')) { const s = addLine('#f0c929'); s.setData(calculateSMA(raw, 20)); overlayRefs.current.push(s) }
      if (act.has('sma50')) { const s = addLine('#2962ff'); s.setData(calculateSMA(raw, 50)); overlayRefs.current.push(s) }
      if (act.has('ema9'))  { const s = addLine('#e91e63'); s.setData(calculateEMA(raw, 9));  overlayRefs.current.push(s) }
      if (act.has('bb')) {
        const bands = calculateBollingerBands(raw, 20, 2)
        const upper = addLine('#787b86'); upper.setData(bands.map(b => ({ time: b.time, value: b.upper })))
        const lower = addLine('#787b86'); lower.setData(bands.map(b => ({ time: b.time, value: b.lower })))
        overlayRefs.current.push(upper, lower)
      }
      if (act.has('vwap') && INTRADAY.has(interval)) {
        const s = addLine('#00bcd4'); s.setData(calculateVWAP(raw)); overlayRefs.current.push(s)
      }
      if (act.has('rsi') && rsiChartRef.current) {
        const rsiData = calculateRSI(raw, 14)
        console.log('[RSI DEBUG] points:', rsiData.length, 'first 5:', rsiData.slice(0, 5))
        try { rsiChartRef.current.removeSeries(rsiChartRef.current._rsiLine) } catch {}
        try { rsiChartRef.current.removeSeries(rsiChartRef.current._ob) } catch {}
        try { rsiChartRef.current.removeSeries(rsiChartRef.current._os) } catch {}
        const rsiLine = rsiChartRef.current.addSeries(LineSeries, { color: '#7e57c2', lineWidth: 1, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false })
        rsiLine.setData(rsiData)
        if (rsiData.length >= 2) {
          const first = rsiData[0].time; const last = rsiData[rsiData.length - 1].time
          const ob = rsiChartRef.current.addSeries(LineSeries, { color: '#787b86', lineWidth: 1, lineStyle: 2, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false })
          ob.setData([{ time: first, value: 70 }, { time: last, value: 70 }])
          const os = rsiChartRef.current.addSeries(LineSeries, { color: '#787b86', lineWidth: 1, lineStyle: 2, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false })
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
        const macdLine = macdChartRef.current.addSeries(LineSeries, { color: '#2962ff', lineWidth: 1, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false })
        macdLine.setData(macdData.map(d => ({ time: d.time, value: d.macd })))
        const sigLine = macdChartRef.current.addSeries(LineSeries, { color: '#e91e63', lineWidth: 1, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false })
        sigLine.setData(macdData.map(d => ({ time: d.time, value: d.signal })))
        const hist = macdChartRef.current.addSeries(HistogramSeries, { lastValueVisible: false, priceLineVisible: false })
        hist.setData(macdData.map(d => ({ time: d.time, value: d.histogram, color: d.histogram >= 0 ? '#00b37e80' : '#e83f3f80' })))
        macdChartRef.current._macdLine = macdLine; macdChartRef.current._sigLine = sigLine; macdChartRef.current._hist = hist
        macdChartRef.current.timeScale().fitContent()
      }
      setupSync()
    }

    // --- Data fetch ---
    const fetchData = async (isRefresh = false) => {
      if (cancelled || !chartRef.current) return
      if (!candleSeriesRef.current || !volumeSeriesRef.current) return
      if (!isRefresh) onLoadingChange?.(true)
      try {
        console.log('FETCH TRIGGERED: Calling Rust for symbol:', symbol, 'interval:', interval, 'range:', range)
        const data = await invoke<CandleResponse>('get_candles', { symbol, interval, range })
        if (cancelled || !isMounted.current || !chartRef.current) return

        const raw: Candle[] = data.candles
        const candles: Candle[] = raw.map(c => ({ ...c, time: c.time + IST_OFFSET }))

        if (!candleSeriesRef.current || !volumeSeriesRef.current) return
        candleSeriesRef.current.setData(candles)
        volumeSeriesRef.current.setData(candles.map(c => ({
          time: c.time, value: c.volume,
          color: c.close >= c.open ? '#00b37e40' : '#e83f3f40',
        })))
        if (!isRefresh) { try { chartRef.current?.timeScale().fitContent() } catch {} }
        onMetaLoad?.(data.meta)
        if (isMounted.current && chartRef.current) updateIndicators(raw, new Set(activeIndicators))
      } catch (e: any) {
        if (cancelled) return
        const errStr = typeof e === 'string' ? e : (e?.message ?? JSON.stringify(e))
        console.error('Candle Fetch Error:', errStr)
        if (errStr.includes('Not authenticated')) {
          onMarketStatusChange?.('login_required')
          if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null }
          return
        }
        if (!isRefresh) setChartError(errStr)
        else console.warn('[auto-refresh] fetch failed:', errStr)
      } finally {
        if (!cancelled && !isRefresh) onLoadingChange?.(false)
      }
    }

    onMarketStatusChange?.(isMarketOpen() ? 'live' : 'closed')
    const initTimer = setTimeout(() => fetchData(false), 150)
    const refreshMs = INTRADAY.has(interval) ? 15_000 : 60_000
    refreshTimer = setInterval(() => {
      if (cancelled) return
      const open = isMarketOpen()
      onMarketStatusChange?.(open ? 'live' : 'closed')
      if (open) fetchData(true)
    }, refreshMs)

    return () => {
      cancelled = true
      isMounted.current = false
      clearTimeout(initTimer)
      if (refreshTimer) clearInterval(refreshTimer)
      resizeObserver?.disconnect()
      syncUnsubs.current.forEach(fn => fn())
      syncUnsubs.current = []
      overlayRefs.current = []
      candleSeriesRef.current = null
      volumeSeriesRef.current = null
      if (chartRef.current) {
        try { chartRef.current.remove() } catch {}
        chartRef.current = null
      }
    }
  }, [symbol, interval, range, activeIndicators, onMetaLoad, onLoadingChange, onMarketStatusChange])

  // RSI sub-chart
  useEffect(() => {
    if (!showRSI || !rsiRef.current) {
      if (rsiChartRef.current) { try { rsiChartRef.current.remove() } catch {}; rsiChartRef.current = null }
      return
    }
    if (rsiChartRef.current) { try { rsiChartRef.current.remove() } catch {}; rsiChartRef.current = null }
    const c = createChart(rsiRef.current!, { ...chartOptions(rsiRef.current!.clientWidth, 150) })
    c.priceScale('right').applyOptions({ autoScale: false, minimum: 0, maximum: 100 } as any)
    rsiRef.current!.style.position = 'relative'
    rsiRef.current!.appendChild(labelDiv('RSI 14'))
    rsiChartRef.current = c
    const obs = new ResizeObserver(() => { if (rsiRef.current) { try { c.resize(rsiRef.current.clientWidth, 150) } catch {} } })
    obs.observe(rsiRef.current!)
    return () => { obs.disconnect(); if (rsiChartRef.current) { try { rsiChartRef.current.remove() } catch {}; rsiChartRef.current = null } }
  }, [showRSI])

  // MACD sub-chart
  useEffect(() => {
    if (!showMACD || !macdRef.current) {
      if (macdChartRef.current) { try { macdChartRef.current.remove() } catch {}; macdChartRef.current = null }
      return
    }
    if (macdChartRef.current) { try { macdChartRef.current.remove() } catch {}; macdChartRef.current = null }
    const c = createChart(macdRef.current!, { ...chartOptions(macdRef.current!.clientWidth, 150) })
    macdRef.current!.style.position = 'relative'
    macdRef.current!.appendChild(labelDiv('MACD 12,26,9'))
    macdChartRef.current = c
    const obs = new ResizeObserver(() => { if (macdRef.current) { try { c.resize(macdRef.current.clientWidth, 150) } catch {} } })
    obs.observe(macdRef.current!)
    return () => { obs.disconnect(); if (macdChartRef.current) { try { macdChartRef.current.remove() } catch {}; macdChartRef.current = null } }
  }, [showMACD])

  return (
    <div className="flex flex-col w-full h-full">
      {chartError && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-[#0d1117] gap-3 px-8">
          <div className="text-[#e83f3f] text-xs font-semibold tracking-wider uppercase">Candle Fetch Error</div>
          <div className="text-[#7d8590] text-[11px] font-mono text-center break-all max-w-xl leading-relaxed">{chartError}</div>
          <button
            onClick={() => setChartError(null)}
            className="mt-2 px-4 py-1.5 rounded text-[10px] font-semibold bg-[#161b22] text-[#7d8590] hover:text-[#e6edf3] border border-[#21262d] transition-colors"
          >Dismiss</button>
        </div>
      )}
      <div ref={mainRef} className="flex-1 min-h-0 w-full" />
      {showRSI && <div ref={rsiRef} className="w-full flex-shrink-0 border-t border-[#21262d]" style={{ height: 150 }} />}
      {showMACD && <div ref={macdRef} className="w-full flex-shrink-0 border-t border-[#21262d]" style={{ height: 150 }} />}
    </div>
  )
}
