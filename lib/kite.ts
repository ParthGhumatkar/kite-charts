import fs from 'fs'
import path from 'path'

const TOKEN_FILE = path.join(process.cwd(), '.kite-session.json')
const INSTRUMENTS_FILE = path.join(process.cwd(), '.kite-instruments.json')
const CACHE_TTL_MS = 12 * 60 * 60 * 1000 // 12 hours

// --- Credentials ---

export function getApiKey(): string {
  return process.env.KITE_API_KEY || ''
}

export function getApiSecret(): string {
  return process.env.KITE_API_SECRET || ''
}

// --- Session ---

export function saveSession(accessToken: string) {
  const today = new Date().toISOString().split('T')[0]
  fs.writeFileSync(TOKEN_FILE, JSON.stringify({ accessToken, date: today }))
}

export function getSession(): string | null {
  try {
    if (!fs.existsSync(TOKEN_FILE)) return null
    const data = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf-8'))
    const today = new Date().toISOString().split('T')[0]
    if (data.date !== today) return null
    return data.accessToken
  } catch {
    return null
  }
}

export function getLoginUrl(): string {
  return `https://kite.zerodha.com/connect/login?api_key=${getApiKey()}&v=3`
}

export async function generateSession(requestToken: string): Promise<string> {
  const crypto = await import('crypto')
  const apiKey = getApiKey()
  const apiSecret = getApiSecret()

  const checksum = crypto
    .createHash('sha256')
    .update(`${apiKey}${requestToken}${apiSecret}`)
    .digest('hex')

  const res = await fetch('https://api.kite.trade/session/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Kite-Version': '3' },
    body: new URLSearchParams({ api_key: apiKey, request_token: requestToken, checksum }),
  })

  const data = await res.json()
  if (!res.ok) throw new Error(data.message || 'Session generation failed')
  return data.data.access_token
}

// --- Symbol normalisation ---

const INDEX_MAP: Record<string, string> = {
  '^NSEI':    'NIFTY 50',
  '^NSEBANK': 'NIFTY BANK',
}

export function normalizeSymbol(raw: string): { tradingsymbol: string; isIndex: boolean } {
  if (INDEX_MAP[raw]) return { tradingsymbol: INDEX_MAP[raw], isIndex: true }
  const tradingsymbol = raw.replace(/\.NS$/i, '').replace(/\.BO$/i, '')
  return { tradingsymbol, isIndex: false }
}

// --- Instrument cache ---

interface InstrumentCache {
  instruments: Record<string, number>
  cachedAt: number
}

function readCache(): InstrumentCache | null {
  try {
    if (!fs.existsSync(INSTRUMENTS_FILE)) return null
    const data = JSON.parse(fs.readFileSync(INSTRUMENTS_FILE, 'utf-8'))
    if (typeof data.cachedAt !== 'number' || typeof data.instruments !== 'object') return null
    return data as InstrumentCache
  } catch {
    return null
  }
}

async function fetchInstruments(accessToken: string): Promise<Record<string, number>> {
  const res = await fetch('https://api.kite.trade/instruments/NSE', {
    headers: {
      'X-Kite-Version': '3',
      Authorization: `token ${getApiKey()}:${accessToken}`,
    },
  })
  if (!res.ok) throw new Error(`Instruments fetch failed: HTTP ${res.status}`)

  const csv = await res.text()
  const lines = csv.split('\n').slice(1) // skip header

  const instruments: Record<string, number> = {}
  for (const line of lines) {
    const cols = line.split(',')
    if (cols.length < 11) continue
    const token = parseInt(cols[0])
    if (isNaN(token)) continue
    const tradingSymbol = cols[2]
    const instrumentType = cols[9]
    const segment = cols[10]
    // equities: segment=NSE, instrument_type=EQ
    // indices:  segment=INDICES (also have instrument_type=EQ per Kite CSV)
    if ((segment === 'NSE' && instrumentType === 'EQ') || segment === 'INDICES') {
      if (tradingSymbol) instruments[tradingSymbol] = token
    }
  }

  const cache: InstrumentCache = { instruments, cachedAt: Date.now() }
  fs.writeFileSync(INSTRUMENTS_FILE, JSON.stringify(cache))
  console.log(`[kite] instrument cache refreshed — ${Object.keys(instruments).length} instruments`)
  return instruments
}

export async function getInstrumentToken(rawSymbol: string): Promise<number> {
  const { tradingsymbol } = normalizeSymbol(rawSymbol)
  const accessToken = getSession()
  if (!accessToken) throw new Error('Not authenticated')

  const now = Date.now()
  const cached = readCache()

  let instruments =
    cached && now - cached.cachedAt < CACHE_TTL_MS
      ? cached.instruments
      : await fetchInstruments(accessToken)

  let token = instruments[tradingsymbol]

  if (!token) {
    const cacheAgeMin = cached ? Math.round((now - cached.cachedAt) / 60_000) : null
    console.warn(
      `[kite] "${tradingsymbol}" not found — forcing cache refresh` +
      (cacheAgeMin !== null ? ` (cache was ${cacheAgeMin} min old)` : ''),
    )
    instruments = await fetchInstruments(accessToken)
    token = instruments[tradingsymbol]
  }

  if (!token) {
    const total = Object.keys(instruments).length
    const fuzzy = Object.keys(instruments)
      .filter((s) => s.toUpperCase().includes(tradingsymbol.toUpperCase()))
      .slice(0, 5)
    throw new Error(
      `Symbol "${tradingsymbol}" not found in ${total} NSE instruments. ` +
      `Closest matches: [${fuzzy.join(', ') || 'none'}]`,
    )
  }

  console.log(`[kite] resolved "${tradingsymbol}" → token ${token}`)
  return token
}

// --- Interval mapping ---

export function toKiteInterval(interval: string): string {
  const map: Record<string, string> = {
    '1m':  'minute',
    '5m':  '5minute',
    '15m': '15minute',
    '30m': '30minute',
    '1h':  '60minute',
    '1d':  'day',
    '1wk': 'week',
  }
  return map[interval] || '15minute'
}

// --- Date range ---

export function getDateRange(range: string): { from: string; to: string } {
  const toDate = new Date()
  const fromDate = new Date()

  if (range === '1d')       fromDate.setDate(fromDate.getDate() - 1)
  else if (range === '5d')  fromDate.setDate(fromDate.getDate() - 5)
  else if (range === '1mo') fromDate.setMonth(fromDate.getMonth() - 1)
  else if (range === '3mo') fromDate.setMonth(fromDate.getMonth() - 3)
  else if (range === '1y')  fromDate.setFullYear(fromDate.getFullYear() - 1)

  const fmtIST = (d: Date) => {
    const ist = new Date(d.getTime() + 330 * 60 * 1000)
    return ist.toISOString().split('T')[0]
  }
  return { from: fmtIST(fromDate), to: fmtIST(toDate) }
}