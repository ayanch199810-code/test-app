// Tiny proxy: injects ODDSPAPI_API_KEY server-side so it never reaches the browser.
import express from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync, existsSync } from 'node:fs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
if (existsSync(path.join(root, '.env'))) {
  for (const line of readFileSync(path.join(root, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/)
    if (m && !line.trim().startsWith('#') && !(m[1] in process.env)) process.env[m[1]] = m[2]
  }
}

const BASE = process.env.ODDSPAPI_BASE_URL || 'https://api.oddspapi.io/v4'
const PORT = Number(process.env.PORT || 3000)
const app = express()

async function upstream(p, params = {}) {
  const key = process.env.ODDSPAPI_API_KEY
  if (!key || key.startsWith('your-')) throw new Error('ODDSPAPI_API_KEY is not set')
  const url = new URL(BASE + p)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v))
  url.searchParams.set('apiKey', key)
  const r = await fetch(url, { signal: AbortSignal.timeout(10000) })
  if (!r.ok) throw new Error(`OddsPapi responded ${r.status}`)
  return r.json()
}

let cached
async function findFixture() {
  if (process.env.ODDSPAPI_FIXTURE_ID) return { fixtureId: process.env.ODDSPAPI_FIXTURE_ID }
  if (cached && Date.now() - cached.at < 10 * 60000) return cached.f
  const sports = await upstream('/sports')
  const list = Array.isArray(sports) ? sports : sports.data || []
  const cricket = list.find((s) => /cricket/i.test(s.sportName || s.name || ''))
  if (!cricket) throw new Error('Cricket sport not found')
  const fx = await upstream('/fixtures', { sportId: cricket.sportId ?? cricket.id })
  const fl = Array.isArray(fx) ? fx : fx.data || []
  if (!fl.length) throw new Error('No cricket fixtures')
  cached = { at: Date.now(), f: fl[0] }
  return cached.f
}

// Collect first market that has exactly two/three outcomes with numeric prices.
function extractPrices(odds) {
  const out = []
  const walk = (n) => {
    if (!n || typeof n !== 'object' || out.length >= 3) return
    if (n.outcomes && typeof n.outcomes === 'object') {
      const prices = Object.values(n.outcomes)
        .map((o) => Number(o?.players?.['0']?.price ?? o?.price))
        .filter((p) => p > 1)
      if (prices.length >= 2 && !out.length) { out.push(...prices); return }
    }
    Object.values(n).forEach(walk)
  }
  walk(odds?.bookmakerOdds ?? odds)
  return out
}

app.get('/api/odds', async (_req, res) => {
  try {
    const f = await findFixture()
    const id = f.fixtureId ?? f.id
    const odds = await upstream('/odds', { fixtureId: id })
    const prices = extractPrices(odds)
    if (prices.length < 2) throw new Error('No usable odds in response')
    res.json({
      fixtureId: id,
      team1: f.participant1Name || f.homeTeam || 'Team 1',
      team2: f.participant2Name || f.awayTeam || 'Team 2',
      startTime: f.startTime || f.trueStartTime || null,
      prices: prices.slice(0, 2),
    })
  } catch (e) {
    res.status(502).json({ error: e.message })
  }
})

if (process.env.NODE_ENV === 'production') {
  app.use(express.static(path.join(root, 'dist')))
  app.use((_req, res) => res.sendFile(path.join(root, 'dist', 'index.html')))
} else {
  const { createServer } = await import('vite')
  const vite = await createServer({ root, server: { middlewareMode: true }, appType: 'spa' })
  app.use(vite.middlewares)
}
app.listen(PORT, () => console.log(`http://localhost:${PORT}`))
