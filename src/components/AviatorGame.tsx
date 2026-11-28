import { useEffect, useRef, useState } from 'react'
import AccountAccess, { type Account } from './AccountAccess'
import AdminPanel from './AdminPanel'
import { advanceFlightMultiplier, CURVE_TIME_MS } from '../flightMotion'

type Phase = 'ready' | 'flying' | 'settling' | 'cashed_out' | 'crashed'
type RoundBet = { stake: number; cashedOut: boolean; payout: number }
type GameRound = { id: string; stake: number; startedAt: number; crashPoint?: number; status: 'flying' | 'cashed_out' | 'crashed'; multiplier?: number; payout?: number; balance?: number }
type RoundHistory = { crashPoint: number; displayMultiplier: number; status: 'cashed_out' | 'crashed'; payout: number; cashedOutAt: number | null }

const MIN_STAKE = 100
const STAKE_STEP = 100
const QUICK_STAKES = [100, 250, 500, 1000]
const STATUS_STALE_MS = 2000

function confirmedMultiplier(value: number) {
  return Math.max(1, Math.min(20, Math.floor(value * 100) / 100))
}

function formatCredits(value: number) {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value)
}

export default function AviatorGame() {
  const [phase, setPhase] = useState<Phase>('ready')
  const [user, setUser] = useState<Account | null>(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [adminOpen, setAdminOpen] = useState(false)
  const [signInNotice, setSignInNotice] = useState('')
  const [serverError, setServerError] = useState('')
  const [cashOutNotice, setCashOutNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [stakeInput, setStakeInput] = useState(String(MIN_STAKE))
  const [multiplier, setMultiplier] = useState(1)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const [crashPoint, setCrashPoint] = useState<number | null>(null)
  const [currentBet, setCurrentBet] = useState<RoundBet | null>(null)
  const [history, setHistory] = useState<RoundHistory[]>([])
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const [ledgerOpen, setLedgerOpen] = useState(false)
  const [ledger, setLedger] = useState<Array<{ id: number; amount: number; balanceAfter: number; reason: string; actor: string | null; createdAt: number; roundNumber: number | null }>>([])
  const [round, setRound] = useState(1)
  const [currentRound, setCurrentRound] = useState<GameRound | null>(null)
  const [flightConnection, setFlightConnection] = useState<'checking' | 'live' | 'reconnecting'>('checking')
  const elapsedRef = useRef(0)
  const multiplierRef = useRef(1)
  const crashPointRef = useRef<number | null>(null)
  const betRef = useRef<RoundBet | null>(null)
  const settledRoundRef = useRef<string | null>(null)
  const cashOutInFlightRef = useRef(false)
  const requestedCashOutRef = useRef<number | null>(null)
  const accountMenuRef = useRef<HTMLDivElement | null>(null)
  const balance = user?.credits ?? 0

  const applyServerResult = (latest: GameRound, balanceAfter?: number, cashOutAttempted = false) => {
    if (latest.status === 'flying') return
    const won = latest.status === 'cashed_out'
    const landed = won ? latest.multiplier ?? 1 : latest.crashPoint ?? latest.multiplier ?? multiplierRef.current
    const payout = won ? latest.payout ?? 0 : 0
    settledRoundRef.current = latest.id
    multiplierRef.current = landed
    elapsedRef.current = Math.max(0, Math.log(landed) * CURVE_TIME_MS / 1000)
    setMultiplier(landed)
    setElapsedSeconds(elapsedRef.current)
    setCurrentRound(latest)
    setUser((previous) => previous ? { ...previous, credits: balanceAfter ?? latest.balance ?? previous.credits } : previous)
    if (won) {
      const bet = { stake: latest.stake, cashedOut: true, payout }
      betRef.current = bet
      setCurrentBet(bet)
      setCrashPoint(null)
    } else {
      crashPointRef.current = landed
      setCrashPoint(landed)
    }
    const entry: RoundHistory = { crashPoint: latest.crashPoint ?? landed, displayMultiplier: landed, status: won ? 'cashed_out' : 'crashed', payout, cashedOutAt: won ? landed : null }
    setHistory((previous) => [entry, ...previous].slice(0, 12))
    const requested = requestedCashOutRef.current
    setCashOutNotice(won && cashOutAttempted && requested !== null && landed < requested ? `Requested ${requested.toFixed(2)}×; the server confirmed ${landed.toFixed(2)}×.` : '')
    requestedCashOutRef.current = null
    setServerError(!won && cashOutAttempted ? 'Cash-out was not confirmed before the flight crashed.' : '')
    setPhase(won ? 'cashed_out' : 'crashed')
  }

  const loadAccountData = async (account: Account) => {
    setAccountMenuOpen(false)
    setLedgerOpen(false)
    setCashOutNotice('')
    requestedCashOutRef.current = null
    setUser(account)
    setServerError('')
    try {
      const [activeResponse, historyResponse] = await Promise.all([
        fetch('/api/game/active'),
        fetch('/api/game/history'),
      ])
      if (!activeResponse.ok || !historyResponse.ok) throw new Error('Could not load your saved game data.')
      const activeData = await activeResponse.json()
      const historyData = await historyResponse.json()
      const rounds = historyData.rounds as Array<{ crashPoint: number; displayMultiplier?: number; status: 'cashed_out' | 'crashed'; payout: number; cashedOutAt: number | null }>
      setHistory(rounds.map((entry) => ({ crashPoint: entry.crashPoint, displayMultiplier: entry.displayMultiplier ?? (entry.status === 'cashed_out' ? entry.cashedOutAt ?? entry.crashPoint : entry.crashPoint), status: entry.status, payout: entry.payout, cashedOutAt: entry.cashedOutAt })))
      setRound(rounds.length + 1)
      const active = activeData.round as GameRound | null
      if (active) {
        settledRoundRef.current = null
        setCurrentRound(active)
        if (active.status === 'cashed_out') {
          const landedMultiplier = active.multiplier ?? 1
          setCrashPoint(null)
          multiplierRef.current = landedMultiplier
          elapsedRef.current = Math.max(0, Math.log(landedMultiplier) * CURVE_TIME_MS / 1000)
          setMultiplier(landedMultiplier)
          setElapsedSeconds(elapsedRef.current)
          setCurrentBet({ stake: active.stake, cashedOut: true, payout: active.payout ?? 0 })
          betRef.current = { stake: active.stake, cashedOut: true, payout: active.payout ?? 0 }
          setPhase('cashed_out')
        } else if (active.status === 'crashed') {
          betRef.current = { stake: active.stake, cashedOut: false, payout: 0 }
          setCurrentBet(betRef.current)
          setCrashPoint(active.crashPoint ?? 1.01)
          setMultiplier(active.crashPoint ?? 1.01)
          setPhase('crashed')
        } else {
          betRef.current = { stake: active.stake, cashedOut: false, payout: 0 }
          setCurrentBet(betRef.current)
          multiplierRef.current = 1
          setMultiplier(1)
          setFlightConnection('checking')
          setPhase('flying')
        }
      } else {
        setCurrentRound(null)
        setCurrentBet(null)
        betRef.current = null
        setPhase('ready')
      }
    } catch (error) {
      setServerError(error instanceof Error ? error.message : 'Could not load your saved game data.')
    }
  }

  useEffect(() => {
    fetch('/api/auth/me')
      .then(async (response) => {
        if (!response.ok) return null
        const body = await response.json()
        return body.user as Account
      })
      .then((account) => account ? loadAccountData(account) : setUser(null))
      .catch(() => setUser(null))
      .finally(() => setAuthLoading(false))
  }, [])

  useEffect(() => {
    if (!accountMenuOpen) return
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !accountMenuRef.current?.contains(event.target)) setAccountMenuOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAccountMenuOpen(false)
    }
    document.addEventListener('pointerdown', closeOnOutsideClick)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [accountMenuOpen])

  useEffect(() => {
    if (!user?.id) return

    let cancelled = false
    let checkTimer = 0
    let activityTimer = 0
    let lastSent = 0
    let lastInteraction = 0
    let activityInFlight = false
    let remainingDeadline = 0

    const signOutExpired = () => {
      if (cancelled) return
      setAdminOpen(false)
      setAccountMenuOpen(false)
      setLedgerOpen(false)
      setCurrentBet(null)
      setCurrentRound(null)
      betRef.current = null
      settledRoundRef.current = null
      setPhase('ready')
      setServerError('')
      setSignInNotice('Your session expired. Please sign in again.')
      setUser(null)
    }

    const scheduleCheck = (remaining: number) => {
      if (cancelled) return
      remainingDeadline = Date.now() + remaining
      window.clearTimeout(checkTimer)
      checkTimer = window.setTimeout(() => void checkSession(), Math.max(100, remaining))
    }

    const checkSession = async () => {
      try {
        const response = await fetch('/api/auth/me', { cache: 'no-store' })
        if (cancelled) return
        if (response.status === 401) { signOutExpired(); return }
        if (!response.ok) throw new Error('Session check failed')
        const body = await response.json()
        if (!cancelled) scheduleCheck(Number(body.idleRemainingMs) || 0)
      } catch {
        if (!cancelled) checkTimer = window.setTimeout(() => void checkSession(), 5000)
      }
    }

    const sendActivity = async () => {
      if (cancelled || activityInFlight) return
      activityInFlight = true
      const sentInteraction = lastInteraction
      lastSent = Date.now()
      try {
        const response = await fetch('/api/auth/activity', { method: 'POST' })
        if (cancelled) return
        if (response.status === 401) { signOutExpired(); return }
        if (!response.ok) throw new Error('Activity update failed')
        const body = await response.json()
        if (!cancelled) scheduleCheck(Number(body.idleRemainingMs) || 0)
      } catch {
        if (!cancelled && Date.now() - lastInteraction < 300_000) activityTimer = window.setTimeout(() => void sendActivity(), 5000)
      } finally {
        activityInFlight = false
        if (!cancelled && lastInteraction > sentInteraction) {
          window.clearTimeout(activityTimer)
          activityTimer = window.setTimeout(() => void sendActivity(), 1000)
        }
      }
    }

    const onActivity = (event: Event) => {
      if (!event.isTrusted) return
      lastInteraction = Date.now()
      window.clearTimeout(activityTimer)
      if (!activityInFlight && (lastInteraction - lastSent >= 15_000 || remainingDeadline - lastInteraction < 15_000)) {
        void sendActivity()
      } else {
        activityTimer = window.setTimeout(() => void sendActivity(), 1000)
      }
    }
    const onVisible = () => { if (document.visibilityState === 'visible') void checkSession() }
    const events = ['pointerdown', 'pointermove', 'keydown', 'scroll', 'touchstart']
    for (const event of events) window.addEventListener(event, onActivity, { passive: true })
    document.addEventListener('visibilitychange', onVisible)
    void checkSession()
    return () => {
      cancelled = true
      window.clearTimeout(checkTimer)
      window.clearTimeout(activityTimer)
      for (const event of events) window.removeEventListener(event, onActivity)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [user?.id])

  const logout = async () => {
    setAccountMenuOpen(false)
    setLedgerOpen(false)
    setAdminOpen(false)
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined)
    setUser(null)
    setCurrentBet(null)
    setCurrentRound(null)
    betRef.current = null
    setPhase('ready')
  }

  const launchFlight = async () => {
    if (phase !== 'ready' || !user || !Number.isFinite(stake) || stake < MIN_STAKE || stake > balance) return
    setBusy(true)
    setServerError('')
    try {
      const response = await fetch('/api/game/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stake }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Could not start the flight.')
      const bet = { stake: body.round.stake as number, cashedOut: false, payout: 0 }
      const startedRound = body.round as GameRound
      setUser({ ...user, credits: body.balance as number })
      setCurrentRound(startedRound)
      setCurrentBet(bet)
      betRef.current = bet
      elapsedRef.current = 0
      multiplierRef.current = 1
      crashPointRef.current = null
      setCrashPoint(null)
      setMultiplier(1)
      setElapsedSeconds(0)
      setFlightConnection('checking')
      setPhase('flying')
    } catch (error) {
      setServerError(error instanceof Error ? error.message : 'Could not start the flight.')
      if (error instanceof Error && error.message.includes('Sign in')) setUser(null)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (phase !== 'flying' || !currentRound) return

    let checking = false
    let cancelled = false
    let lastConfirmed = performance.now()
    let lastFrame = 0
    let connectionHealthy = false
    let animationTarget = multiplierRef.current
    let animatedValue = multiplierRef.current
    let animationFrame = 0
    let activeController: AbortController | null = null
    const animate = (timestamp: number) => {
      if (cancelled || settledRoundRef.current === currentRound.id) return
      if (lastFrame && connectionHealthy && timestamp - lastConfirmed < STATUS_STALE_MS) animatedValue = advanceFlightMultiplier(animatedValue, animationTarget, timestamp - lastFrame)
      lastFrame = timestamp
      const displayed = confirmedMultiplier(animatedValue)
      if (displayed !== multiplierRef.current) {
        multiplierRef.current = displayed
        setMultiplier(displayed)
      }
      elapsedRef.current = Math.max(0, Math.log(animatedValue) * CURVE_TIME_MS / 1000)
      setElapsedSeconds(elapsedRef.current)
      animationFrame = window.requestAnimationFrame(animate)
    }
    animationFrame = window.requestAnimationFrame(animate)
    const timer = window.setInterval(() => {
      if (performance.now() - lastConfirmed >= STATUS_STALE_MS) setFlightConnection('reconnecting')
    }, 250)

    const checkStatus = async () => {
      if (checking) return
      checking = true
      const requestedAt = performance.now()
      const controller = new AbortController()
      activeController = controller
      const requestTimeout = window.setTimeout(() => controller.abort(), 5000)
      try {
        const response = await fetch(`/api/game/${currentRound.id}`, { cache: 'no-store', signal: controller.signal })
        const body = await response.json()
        if (cancelled || settledRoundRef.current === currentRound.id) return
        if (!response.ok) throw new Error(body.error || 'Could not check the flight.')
        const latest = body.round as GameRound
        if (latest.status !== 'flying') applyServerResult(latest)
        else if (typeof latest.multiplier === 'number' && Number.isFinite(latest.multiplier) && latest.multiplier >= 1) {
          const receivedAt = performance.now()
          animationTarget = Math.max(animationTarget, confirmedMultiplier(latest.multiplier))
          lastConfirmed = requestedAt
          connectionHealthy = receivedAt - requestedAt < STATUS_STALE_MS
          setFlightConnection(connectionHealthy ? 'live' : 'reconnecting')
          setServerError('')
        }
      } catch {
        if (!cancelled) { connectionHealthy = false; setFlightConnection('reconnecting') }
      } finally {
        window.clearTimeout(requestTimeout)
        if (activeController === controller) activeController = null
        checking = false
      }
    }
    void checkStatus()
    const statusTimer = window.setInterval(() => void checkStatus(), 50)

    return () => {
      cancelled = true
      activeController?.abort()
      window.cancelAnimationFrame(animationFrame)
      window.clearInterval(timer)
      window.clearInterval(statusTimer)
    }
  }, [phase, currentRound, busy])

  useEffect(() => {
    if (phase !== 'settling' || busy || !currentRound) return
    let cancelled = false
    let checking = false
    const checkResult = async () => {
      if (checking) return
      checking = true
      try {
        const response = await fetch(`/api/game/${currentRound.id}`, { cache: 'no-store' })
        const body = await response.json()
        if (cancelled) return
        if (!response.ok) throw new Error(body.error || 'Could not check the cash-out result.')
        const latest = body.round as GameRound
        if (latest.status !== 'flying') applyServerResult(latest, undefined, true)
      } catch (error) {
        if (!cancelled) setServerError(error instanceof Error ? error.message : 'Could not check the cash-out result.')
      } finally { checking = false }
    }
    void checkResult()
    const timer = window.setInterval(() => void checkResult(), 500)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [phase, busy, currentRound])

  const stake = Number(stakeInput)
  const canPlaceBet = phase === 'ready' && !currentBet && !busy && Number.isFinite(stake) && stake >= MIN_STAKE && stake <= balance

  const nextRound = () => {
    if ((phase !== 'crashed' && phase !== 'cashed_out') || currentRound?.status === 'flying') return
    betRef.current = null
    setCurrentBet(null)
    setCurrentRound(null)
    crashPointRef.current = null
    settledRoundRef.current = null
    requestedCashOutRef.current = null
    setCashOutNotice('')
    setMultiplier(1)
    setElapsedSeconds(0)
    setServerError('')
    setRound((previous) => previous + 1)
    setPhase('ready')
  }

  const cashOut = async () => {
    const bet = betRef.current
    if ((phase !== 'flying' && phase !== 'settling') || (phase === 'flying' && flightConnection !== 'live') || !bet || bet.cashedOut || !currentRound || busy || cashOutInFlightRef.current) return
    cashOutInFlightRef.current = true
    settledRoundRef.current = currentRound.id
    const pressedMultiplier = phase === 'flying' ? multiplier : multiplierRef.current
    if (phase === 'flying') requestedCashOutRef.current = pressedMultiplier
    multiplierRef.current = pressedMultiplier
    elapsedRef.current = Math.max(0, Math.log(pressedMultiplier) * CURVE_TIME_MS / 1000)
    setMultiplier(pressedMultiplier)
    setElapsedSeconds(elapsedRef.current)
    setBusy(true)
    setPhase('settling')
    setServerError('')
    setCashOutNotice('')
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 15000)
    try {
      const response = await fetch(`/api/game/${currentRound.id}/cashout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ multiplier: pressedMultiplier }),
        signal: controller.signal,
      })
      const body = await response.json()
      if (body.round?.status === 'crashed' || body.round?.status === 'cashed_out') {
        applyServerResult(body.round as GameRound, body.balance as number | undefined, true)
        return
      }
      throw new Error(body.error || 'Could not confirm cash-out. Checking the result; you can retry.')
    } catch (error) {
      setServerError(error instanceof Error && error.name !== 'AbortError' ? error.message : 'Could not confirm cash-out. Checking the result; you can retry.')
    } finally {
      window.clearTimeout(timeout)
      cashOutInFlightRef.current = false
      setBusy(false)
    }
  }

  const resetCredits = async () => {
    if (phase === 'flying' || busy) return
    setBusy(true)
    setServerError('')
    try {
      const response = await fetch('/api/credits/refill', { method: 'POST' })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Could not refill demo credits.')
      setUser((previous) => previous ? { ...previous, credits: body.credits as number } : previous)
    } catch (error) {
      setServerError(error instanceof Error ? error.message : 'Could not refill demo credits.')
    } finally {
      setBusy(false)
    }
  }

  const chartX = 46 + Math.min(elapsedSeconds / 14, 1) * 700
  const chartY = Math.max(54, 315 - Math.log(multiplier) * 62)
  const curve = `M 46 315 C ${Math.max(100, chartX * 0.42)} 315, ${Math.max(140, chartX * 0.68)} ${chartY + 45}, ${chartX} ${chartY}`
  if (authLoading) return <main className="account-page"><section className="account-card account-loading">Loading your saved game…</section></main>
  if (!user) return <AccountAccess notice={signInNotice} onAuthenticated={(account) => { setSignInNotice(''); void loadAccountData(account) }} />

  return (
    <main className="aviator-page">
      <header className="aviator-topbar">
        <a className="aviator-brand" href="#game" aria-label="Aviator home">
          <span className="brand-mark">✦</span> SKY<span>HIGH</span>
        </a>
        <nav className="aviator-nav" aria-label="Main navigation">
          <a className="nav-active" href="#game">Crash</a>
        </nav>
        <div className="aviator-account-actions">
          {user.role === 'admin' && <button className="admin-open-button" type="button" onClick={() => setAdminOpen(true)}>ADMIN</button>}
          <div className="credit-pill"><span className="credit-icon">◈</span> {formatCredits(balance)} <small>PLAY CREDITS</small></div>
          <div className="account-menu-wrap" ref={accountMenuRef}><button className="account-user-button" type="button" aria-expanded={accountMenuOpen} onClick={() => setAccountMenuOpen((open) => !open)}>{user.username} <span>⌄</span></button>{accountMenuOpen && <div className="account-menu"><button type="button" onClick={async () => { setAccountMenuOpen(false); setLedgerOpen(true); try { const response=await fetch('/api/account/ledger'); const body=await response.json(); if (response.ok) setLedger(body.entries) } catch { setLedger([]) } }}>Credit ledger</button><button type="button" onClick={() => void logout()}>Sign out</button></div>}</div>
        </div>
      </header>

      <section className="game-shell" id="game">
        <div className="game-heading">
          <div>
            <div className="eyebrow"><span className="live-dot" /> ARCADE MODE <span className="heading-separator">/</span> NO REAL MONEY</div>
            <h1>Take off. <span>Cash out.</span></h1>
            <p>A little timing game with pretend credits. See how high you can fly.</p>
          </div>
          <div className="round-chip">ROUND <b>#{String(round).padStart(3, '0')}</b></div>
        </div>
        {serverError && <div className="game-server-error" role="alert">{serverError}</div>}
        {cashOutNotice && <div className="admin-notice" role="status">{cashOutNotice}</div>}

        <div className="game-grid">
          <section className={`flight-card ${phase === 'crashed' ? 'flight-crashed' : ''}`} aria-label="Crash game round">
            <div className="flight-card-top">
              <div className="round-status"><span className={`status-dot ${phase}`} />{phase === 'ready' ? 'PLANE READY' : phase === 'flying' ? flightConnection === 'live' ? 'LIVE ESTIMATE' : flightConnection === 'checking' ? 'CHECKING FLIGHT' : 'RECONNECTING' : phase === 'settling' ? 'CHECKING CASH-OUT' : 'FLIGHT ENDED'}</div>
              <div className="recent-mini">LAST <b>{history.slice(0, 3).map((round) => `${round.displayMultiplier.toFixed(2)}×`).join('   ')}</b></div>
            </div>

            <div className="flight-chart">
              <svg className="chart-grid" viewBox="0 0 800 360" preserveAspectRatio="none" aria-hidden="true">
                <defs>
                  <pattern id="chart-grid-pattern" width="64" height="52" patternUnits="userSpaceOnUse">
                    <path d="M 64 0 L 0 0 0 52" fill="none" stroke="rgba(162,185,219,.09)" strokeWidth="1" />
                  </pattern>
                  <linearGradient id="flight-fill" x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor="#79f2bd" stopOpacity=".23" />
                    <stop offset="100%" stopColor="#79f2bd" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <rect width="800" height="360" fill="url(#chart-grid-pattern)" />
                {phase === 'ready' && <path className="ready-route" d="M 76 292 C 165 260 219 218 322 214" fill="none" stroke="#52718d" strokeWidth="2" strokeDasharray="5 9" />}
                {phase === 'ready' && <path d="M 48 316 L 250 316" fill="none" stroke="#52647c" strokeWidth="2" strokeDasharray="13 11" />}
                {phase === 'flying' && <path d={`${curve} L ${chartX} 360 L 46 360 Z`} fill="url(#flight-fill)" />}
                <path d={phase === 'flying' ? curve : phase === 'crashed' ? 'M 46 315 L 755 315' : 'M 46 315 L 250 315'} fill="none" stroke={phase === 'crashed' ? '#ff657a' : phase === 'flying' ? '#79f2bd' : '#58718f'} strokeWidth="3" strokeLinecap="round" />
                {phase === 'ready' && (
                  <g className="ready-plane" transform="translate(148 271) rotate(-5)">
                    <circle r="31" fill="#79f2bd" opacity=".07" />
                    <path d="M-48 5 L-22 0 L-7-22 Q-4-26 0-22 L-8-1 L20-4 L31-15 Q35-17 37-14 L31-2 L46 1 Q50 3 46 6 L30 8 L36 18 Q37 22 33 21 L19 12 L-8 12 L0 27 Q-2 31-6 28 L-24 12 L-47 10 Q-54 9-48 5Z" fill="#a2f5d2" stroke="#d7ffec" strokeWidth="1.5" strokeLinejoin="round" />
                    <circle cx="7" cy="4" r="2" fill="#164c40" />
                    <path className="plane-propeller" d="M49-5 L55 4 L49 13" fill="none" stroke="#78edbb" strokeWidth="2" strokeLinecap="round" />
                  </g>
                )}
                {phase === 'flying' && (
                  <g className="airborne-plane" transform={`translate(${chartX} ${chartY}) rotate(-17)`}>
                    <circle r="17" fill="#79f2bd" opacity=".14" />
                    <path d="M-38 4 L-18 0 L-6-18 Q-3-21 0-18 L-7-2 L14-4 L23-13 Q27-15 29-12 L25-2 L38 0 Q42 2 38 5 L25 7 L29 16 Q30 19 26 18 L14 10 L-7 10 L0 22 Q-1 25-5 22 L-19 10 L-37 8 Q-42 7-38 4Z" fill="#a2f5d2" stroke="#e1fff0" strokeWidth="1.5" strokeLinejoin="round" />
                    <circle cx="5" cy="3" r="1.7" fill="#164c40" />
                    <path className="plane-exhaust" d="M-43 5 L-55 2 L-46 7 L-57 10" fill="none" stroke="#79f2bd" strokeWidth="2" strokeLinecap="round" />
                  </g>
                )}
              </svg>

              <div className={`multiplier-display ${phase === 'crashed' ? 'multiplier-crashed' : ''} ${phase === 'flying' || phase === 'settling' ? 'multiplier-live' : ''} ${phase === 'cashed_out' ? 'multiplier-live' : ''}`} aria-live="polite">
                {phase === 'ready' ? <><small>YOUR PLANE IS READY</small><strong className="ready-display">✦</strong><span>Set your stake and launch when you’re ready</span></> : phase === 'settling' ? <><small>CHECKING CASH-OUT</small><strong>{multiplier.toFixed(2)}<i>×</i></strong><span>Requested value · awaiting server confirmation</span></> : phase === 'cashed_out' ? <><small>CASHED OUT AT</small><strong>{multiplier.toFixed(2)}<i>×</i></strong><span>{formatCredits(currentBet?.payout ?? 0)} credits returned</span></> : phase === 'crashed' ? <><small>CRASHED AT</small><strong>{(crashPoint ?? multiplier).toFixed(2)}<i>×</i></strong><span>{formatCredits(currentBet?.stake ?? 0)} credits used</span></> : <strong>{multiplier.toFixed(2)}<i>×</i></strong>}
              </div>
              {phase === 'ready' && <div className="chart-hint">The flight starts only when you place a stake</div>}
              {phase === 'flying' && <div className="chart-hint">Live estimate · Cash-out is confirmed by the server</div>}
              {(phase === 'crashed' || phase === 'cashed_out') && <div className="chart-hint">Review your result, then choose when to fly again</div>}
            </div>

            <div className="flight-footer">
              <span><span className="footer-icon">⌁</span> Multiplier rises until the plane flies away</span>
              <span className="round-count">{history.length} RECENT ROUNDS</span>
            </div>
          </section>

          <aside className="bet-card" aria-label="Play credits controls">
            <div className="bet-card-heading"><div><span className="section-kicker">YOUR FLIGHT</span><h2>Place a stake</h2></div><span className="demo-chip">DEMO</span></div>

            <label className="stake-label" htmlFor="stake-input">Stake <span>MIN 100 PLAY CREDITS</span></label>
            <div className="stake-input-wrap">
              <button type="button" className="step-button" aria-label="Decrease stake" onClick={() => setStakeInput(String(Math.max(MIN_STAKE, (Number(stakeInput) || MIN_STAKE) - STAKE_STEP)))} disabled={phase !== 'ready' || Boolean(currentBet) || busy || stake <= MIN_STAKE}>−</button>
              <input id="stake-input" aria-label="Stake (minimum 100 play credits)" type="number" min={MIN_STAKE} max={Math.max(MIN_STAKE, balance)} step="0.01" value={stakeInput} onChange={(event) => setStakeInput(event.target.value)} disabled={phase !== 'ready' || Boolean(currentBet) || busy} />
              <button type="button" className="step-button" aria-label="Increase stake" onClick={() => setStakeInput(String(Math.max(MIN_STAKE, Math.min(balance, (Number(stakeInput) || MIN_STAKE) + STAKE_STEP))))} disabled={phase !== 'ready' || Boolean(currentBet) || busy || balance <= MIN_STAKE || stake >= balance}>+</button>
            </div>
            <div className="quick-stakes" aria-label="Quick stake amounts">
              {QUICK_STAKES.map((amount) => <button type="button" key={amount} className={Number(stakeInput) === amount ? 'quick-selected' : ''} onClick={() => setStakeInput(String(amount))} disabled={phase !== 'ready' || Boolean(currentBet) || busy || amount > balance}>{amount}</button>)}
            </div>

            {phase === 'ready' && <button type="button" className="action-button bet-button" onClick={() => void launchFlight()} disabled={!canPlaceBet}>{busy ? 'STARTING FLIGHT…' : stake > balance || balance < MIN_STAKE ? 'NOT ENOUGH CREDITS' : stake < MIN_STAKE ? 'MINIMUM STAKE 100' : 'PLACE STAKE & TAKE OFF'} <span>↗</span></button>}
            {phase === 'flying' && currentBet && !currentBet.cashedOut && <button type="button" className="action-button cashout-button" onClick={() => void cashOut()} disabled={busy || flightConnection !== 'live'}>{busy ? 'CASHING OUT…' : flightConnection !== 'live' ? 'CHECKING FLIGHT…' : <>CASH OUT <span>≈ {formatCredits(currentBet.stake * multiplier)} credits</span></>}</button>}
            {phase === 'flying' && (!currentBet || currentBet.cashedOut) && <div className="flight-note">{currentBet?.cashedOut ? <><b>✓ CASHED OUT</b><small>{formatCredits(currentBet.payout)} credits returned</small></> : <>Plane is flying — you didn’t join this round.<small>Get ready for the next flight.</small></>}</div>}
            {phase === 'settling' && (busy ? <div className="flight-note"><b>SERVER VERIFYING</b><small>Waiting for the final round result.</small></div> : <button type="button" className="action-button cashout-button" onClick={() => void cashOut()}>RETRY CASH OUT <span>Checking server result</span></button>)}
            {phase === 'crashed' && <><div className="result-box result-loss"><b>FLIGHT MISSED</b><span>{formatCredits(currentBet?.stake ?? 0)} credits used · crashed at {formatCredits(crashPoint ?? multiplier)}×</span></div><button type="button" className="action-button bet-button next-round-button" onClick={nextRound} disabled={currentRound?.status === 'flying'}>{currentRound?.status === 'flying' ? 'CONFIRMING RESULT…' : <>SET UP NEXT FLIGHT <span>↗</span></>}</button></>}
            {phase === 'cashed_out' && <><div className="result-box result-win"><b>NICE LANDING!</b><span>{formatCredits(currentBet?.payout ?? 0)} credits returned · cashed out at {formatCredits(multiplier)}×</span></div><button type="button" className="action-button bet-button next-round-button" onClick={nextRound}>SET UP NEXT FLIGHT <span>↗</span></button></>}

            <div className="balance-row"><span>Available credits</span><b>◈ {formatCredits(balance)}</b></div>
            <button type="button" className="reset-button" onClick={() => void resetCredits()} disabled={phase === 'flying' || busy}>↻ Refill demo credits to 1,000</button>
            <p className="play-only-note">Credits are pretend and have no cash value.</p>
          </aside>
        </div>

        <section className="history-card" aria-label="Recent crash results">
          <div className="history-title"><div><span className="section-kicker">ROUND HISTORY</span><h2>Recent flights</h2></div><span className="history-count">{history.length} RESULTS</span></div>
          <div className="history-list">
            {history.map((round, index) => <span className={`history-multiplier ${round.status === 'crashed' ? 'history-low' : 'history-high'}`} key={`${round.crashPoint}-${index}`}><small>{round.status === 'cashed_out' ? 'WIN' : 'LOSS'}</small>{round.displayMultiplier.toFixed(2)}×</span>)}
          </div>
        </section>

        <section className="how-to-card" id="how-to-play">
          <div className="how-icon">✦</div>
          <div><h2>How to play</h2><p>Choose a pretend-credit stake before takeoff. The multiplier climbs during flight. Cash out before the plane disappears to receive your stake multiplied by the current value. If it crashes first, that round’s pretend stake is lost.</p></div>
          <div className="fairness-note"><b>JUST FOR FUN</b><span>Outcomes are generated on the server. This is not a real-money game.</span></div>
        </section>

        <footer className="aviator-footer">SKYHIGH ARCADE <span>·</span> PLAY RESPONSIBLY, EVEN WITH PRETEND CREDITS</footer>
      </section>
      {ledgerOpen && <div className="ledger-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setLedgerOpen(false) }}><section className="user-ledger-panel" role="dialog" aria-modal="true" aria-labelledby="ledger-title"><header className="ledger-panel-header"><div><span className="section-kicker">MY ACCOUNT</span><h2 id="ledger-title">Credit ledger</h2></div><button type="button" onClick={() => setLedgerOpen(false)} aria-label="Close ledger">×</button></header><div className="ledger-panel-list">{ledger.map((entry) => <div className="ledger-panel-row" key={entry.id}><div className="ledger-round"><b>{entry.roundNumber ? `Round #${entry.roundNumber}` : 'Round #—'}</b><small>{entry.reason}</small></div><time dateTime={new Date(entry.createdAt).toISOString()}>{new Date(entry.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true })} IST</time><span className={entry.amount >= 0 ? 'ledger-positive' : 'ledger-negative'}>{entry.amount > 0 ? '+' : ''}{formatCredits(entry.amount)}<small>Balance {formatCredits(entry.balanceAfter)}</small></span></div>)}{ledger.length === 0 && <div className="ledger-empty">No credit activity yet.</div>}</div></section></div>}
            {adminOpen && user.role === 'admin' && <AdminPanel onClose={() => setAdminOpen(false)} onAccountUpdated={(updated) => setUser((previous) => previous?.id === updated.id ? updated : previous)} onPasswordChanged={() => { setAdminOpen(false); setUser(null); setCurrentBet(null); setCurrentRound(null); betRef.current = null; setPhase('ready'); setSignInNotice('Password changed. Please sign in with your new password.') }} />}
    </main>
  )
}
