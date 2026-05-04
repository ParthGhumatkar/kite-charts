import { useState, useCallback, useEffect } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-shell'
import Chart from './components/Chart'
import type { CandleResponse } from './types'

const WATCHLIST = [
  { symbol: 'AKUMS.NS', name: 'AKUMS', fullName: 'Akums Drugs & Pharma' },
  { symbol: 'SHAKTIPUMP.NS', name: 'SHAKTIPUMP', fullName: 'Shakti Pumps India' },
  { symbol: '%5ENSEI', name: 'NIFTY 50', fullName: 'Nifty 50 Index' },
  { symbol: '%5ENSEBANK', name: 'BANKNIFTY', fullName: 'Bank Nifty Index' },
]

const TIMEFRAMES = [
  { label: '1m', range: '1d', interval: '1m' },
  { label: '1D', range: '1d', interval: '15m' },
  { label: '5D', range: '5d', interval: '1h' },
  { label: '1M', range: '1mo', interval: '1d' },
  { label: '3M', range: '3mo', interval: '1d' },
  { label: '1Y', range: '1y', interval: '1wk' },
]

const INDICATORS = [
  { id: 'sma20', label: 'SMA 20', color: '#f0c929' },
  { id: 'sma50', label: 'SMA 50', color: '#2962ff' },
  { id: 'ema9',  label: 'EMA 9',  color: '#e91e63' },
  { id: 'bb',    label: 'BB',     color: '#787b86' },
  { id: 'vwap',  label: 'VWAP',   color: '#00bcd4' },
  { id: 'rsi',   label: 'RSI',    color: '#7e57c2' },
  { id: 'macd',  label: 'MACD',   color: '#2962ff' },
]

type Meta = CandleResponse['meta']

function fmt(n: number, decimals = 2) {
  return n?.toFixed(decimals) ?? '--'
}

function fmtVol(n: number) {
  if (!n) return '--'
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M'
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K'
  return n.toString()
}

function displaySymbol(raw: string): string {
  if (raw === '^NSEI' || raw === '%5ENSEI') return 'NIFTY 50'
  if (raw === '^NSEBANK' || raw === '%5ENSEBANK') return 'NIFTY BANK'
  return raw.replace(/\.(NS|BO)$/i, '')
}

export default function App() {
  const [selected, setSelected] = useState(WATCHLIST[0])
  const [tf, setTf] = useState(TIMEFRAMES[0])
  const [meta, setMeta] = useState<Meta | null>(null)
  const [loading, setLoading] = useState(true)
  const [activeIndicators, setActiveIndicators] = useState(['sma20', 'rsi'])
  const [marketStatus, setMarketStatus] = useState<'live' | 'closed' | 'login_required'>('closed')
  const [authenticated, setAuthenticated] = useState(false)

  const handleMetaLoad = useCallback((m: Meta) => setMeta(m), [])
  const handleLoadingChange = useCallback((l: boolean) => setLoading(l), [])
  const handleMarketStatusChange = useCallback((s: 'live' | 'closed' | 'login_required') => setMarketStatus(s), [])
  const toggleIndicator = useCallback((id: string) =>
    setActiveIndicators(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  , [])

  useEffect(() => {
    invoke<boolean>('check_session').then(valid => {
      setAuthenticated(valid)
    }).catch(() => setAuthenticated(false))
  }, [])

  async function handleLogin() {
    try {
      const loginUrl = await invoke<string>('get_login_url')
      await open(loginUrl)
    } catch (e) {
      console.error('Login failed:', e)
    }
  }

  // Listen for OAuth callback from Rust
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const { listen } = await import('@tauri-apps/api/event')
      const unlisten = await listen<{ success: boolean }>('oauth-callback', (event) => {
        if (cancelled) return
        if (event.payload.success) {
          setAuthenticated(true)
          setMarketStatus('live')
        }
      })
      if (cancelled) unlisten()
      else {
        return () => { cancelled = true; unlisten() }
      }
    })()
    return () => { cancelled = true }
  }, [])

  const isPositive = (meta?.change ?? 0) >= 0

  return (
    <div className="flex h-screen bg-[#0d1117] text-[#e6edf3] overflow-hidden font-mono">

      {/* Sidebar Watchlist */}
      <aside className="w-52 flex-shrink-0 border-r border-[#21262d] flex flex-col">
        <div className="px-4 py-3 border-b border-[#21262d]">
          <span className="text-[10px] tracking-widest text-[#7d8590] uppercase">Watchlist</span>
        </div>
        <div className="flex-1 overflow-y-auto">
          {WATCHLIST.map((stock) => (
            <button
              key={stock.symbol}
              onClick={() => { setSelected(stock); setMeta(null) }}
              className={`w-full text-left px-4 py-3 border-b border-[#21262d] transition-colors ${
                selected.symbol === stock.symbol
                  ? 'bg-[#161b22] border-l-2 border-l-[#388bfd]'
                  : 'hover:bg-[#161b22]'
              }`}
            >
              <div className="text-sm font-bold text-[#e6edf3]">{stock.name}</div>
              <div className="text-[10px] text-[#7d8590] mt-0.5 truncate">{stock.fullName}</div>
            </button>
          ))}
        </div>
        <div className="p-4 border-t border-[#21262d]">
          <div className="text-[10px] text-[#7d8590] tracking-widest uppercase mb-1">Data</div>
          <div className="text-[10px] text-[#7d8590]">Kite Connect</div>
          {authenticated ? (
            <div className="flex items-center gap-1.5 mt-1">
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#00b37e]" />
              <span className="text-[10px] text-[#00b37e]">Connected</span>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 mt-1">
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#484f58]" />
              <span className="text-[10px] text-[#484f58]">Not connected</span>
            </div>
          )}
        </div>
      </aside>

      {/* Main */}
      <div className="flex-1 flex flex-col min-w-0">

        {/* Top Bar */}
        <header className="flex items-center justify-between px-5 py-3 border-b border-[#21262d] flex-shrink-0">
          <div className="flex items-center gap-5">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-base font-bold">{selected.name}</span>
                <span className="text-[10px] text-[#7d8590] tracking-wider">NSE</span>
                {authenticated && loading && (
                  <span className="text-[10px] text-[#388bfd] animate-pulse">Loading...</span>
                )}
              </div>
              <div className="text-[11px] text-[#7d8590]">{selected.fullName}</div>
            </div>

            {meta && (
              <div className="flex items-baseline gap-3">
                <span className="text-2xl font-bold tabular-nums">
                  ₹{fmt(meta.price)}
                </span>
                <span className={`text-sm font-semibold tabular-nums ${isPositive ? 'text-[#00b37e]' : 'text-[#e83f3f]'}`}>
                  {isPositive ? '+' : ''}{fmt(meta.change)} ({isPositive ? '+' : ''}{fmt(meta.change_percent)}%)
                </span>
              </div>
            )}
          </div>

          {/* Stats */}
          {meta && (
            <div className="hidden md:flex items-center gap-5 text-[11px]">
              <div>
                <div className="text-[#7d8590]">H</div>
                <div className="tabular-nums text-[#00b37e]">₹{fmt(meta.high)}</div>
              </div>
              <div>
                <div className="text-[#7d8590]">L</div>
                <div className="tabular-nums text-[#e83f3f]">₹{fmt(meta.low)}</div>
              </div>
              <div>
                <div className="text-[#7d8590]">Prev Close</div>
                <div className="tabular-nums">₹{fmt(meta.prev_close)}</div>
              </div>
              <div>
                <div className="text-[#7d8590]">Volume</div>
                <div className="tabular-nums">{fmtVol(meta.volume)}</div>
              </div>
            </div>
          )}

          {/* Timeframes + Live Status */}
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1">
              {TIMEFRAMES.map((t) => (
                <button
                  key={t.label}
                  onClick={() => setTf(t)}
                  className={`px-3 py-1.5 rounded text-[11px] font-semibold transition-all ${
                    tf.label === t.label
                      ? 'bg-[#388bfd] text-white'
                      : 'text-[#7d8590] hover:text-[#e6edf3] hover:bg-[#161b22]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <span
                className={`inline-block w-1.5 h-1.5 rounded-full ${
                  marketStatus === 'live' ? 'bg-[#00b37e] animate-pulse' : 'bg-[#484f58]'
                }`}
              />
              <span className={`text-[10px] font-semibold tracking-wider ${
                marketStatus === 'live' ? 'text-[#00b37e]' : 'text-[#484f58]'
              }`}>
                {marketStatus === 'live' ? 'LIVE' : marketStatus === 'login_required' ? 'LOGIN REQUIRED' : 'CLOSED'}
              </span>
            </div>
          </div>
        </header>

        {authenticated ? (
          <>
            {/* Indicator Toggles */}
            <div className="flex items-center gap-1 px-5 py-1.5 border-b border-[#21262d] flex-shrink-0 flex-wrap">
              {INDICATORS.map(ind => {
                const active = activeIndicators.includes(ind.id)
                return (
                  <button
                    key={ind.id}
                    onClick={() => toggleIndicator(ind.id)}
                    className={`flex items-center gap-1 px-2 py-1 rounded text-[10px] font-semibold transition-all ${
                      active ? 'bg-[#161b22] text-[#e6edf3]' : 'text-[#484f58] hover:text-[#7d8590]'
                    }`}
                  >
                    <span className="inline-block w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: active ? ind.color : '#484f58' }} />
                    {ind.label}
                  </button>
                )
              })}
            </div>

            {/* Chart Area */}
            <div className="flex-1 min-h-0 relative">
              <Chart
                symbol={selected.symbol}
                interval={tf.interval}
                range={tf.range}
                activeIndicators={activeIndicators}
                onMetaLoad={handleMetaLoad}
                onLoadingChange={handleLoadingChange}
                onMarketStatusChange={handleMarketStatusChange}
              />
            </div>
          </>
        ) : (
          /* Unauthenticated — centered login panel */
          <div className="flex-1 flex items-center justify-center">
            <div className="flex flex-col items-center gap-5 p-10 rounded-2xl border border-[#21262d] bg-[#0d1117]" style={{ minWidth: 360 }}>
              <div className="flex items-center justify-center w-14 h-14 rounded-full bg-[#161b22] border border-[#21262d]">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#484f58" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
              </div>
              <div className="text-center">
                <div className="text-base font-semibold text-[#e6edf3] mb-1">Zerodha Kite Session Expired</div>
                <div className="text-[11px] text-[#7d8590] leading-relaxed max-w-xs">
                  Your session has expired or you haven't logged in yet.<br />Login to load live market data.
                </div>
              </div>
              <button
                onClick={handleLogin}
                className="w-full py-2.5 rounded-lg text-sm font-semibold bg-[#1f6feb] text-white hover:bg-[#388bfd] transition-colors tracking-wide"
              >
                Login to Kite
              </button>
            </div>
          </div>
        )}

        {/* Footer */}
        <footer className="px-5 py-2 border-t border-[#21262d] flex items-center justify-between flex-shrink-0">
          <span className="text-[10px] text-[#7d8590]">
            Personal trading dashboard · Not financial advice
          </span>
          <span className="text-[10px] text-[#7d8590]">
            {displaySymbol(selected.symbol)} · {tf.label} · {tf.interval}
          </span>
        </footer>

      </div>
    </div>
  )
}
