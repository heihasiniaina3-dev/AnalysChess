import { useEffect, useMemo, useRef, useState } from 'react'
import { Chess, type Move, type Square } from 'chess.js'
import { Chessboard } from 'react-chessboard'
import { StockfishEngine, type EngineEval } from './engine/stockfishEngine'
import {
  buildAnnotatedPgn,
  classifyMove,
  computeAccuracy,
  GRADE_META,
  type AnalyzedMove,
} from './engine/gameAnalyzer'
import {
  buildCoachBubble,
  COACHES,
  formatUciHint,
  type CoachId,
} from './engine/coachCommentary'
import { computeBoardMarkers } from './engine/boardMarkers'
import { CoachAvatar } from './components/CoachAvatar'
import {
  fetchChessComGames,
  fetchLichessGames,
  type ChessPlatform,
  type ImportedGameItem,
} from './engine/accountImporter'
import {
  BaobabHeroBackdrop,
  LambaStripe,
  LemurBadge,
} from './components/MalagasyDecor'

type AppView = 'home' | 'analyze' | 'connect' | 'donate'

const SAMPLE_PGN = `[Event "Partie test"]
[White "Joueur A"]
[Black "Joueur B"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O *`

const DEPTHS = [12, 14, 16, 18] as const

const PIECE_VAL: Record<string, number> = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 20000,
}

const CENTER_SQUARES = new Set<Square>(['d4', 'e4', 'd5', 'e5', 'c4', 'f4', 'c5', 'f5'])

interface MoveSuggestion {
  uci: string
  san: string
  scoreLabel: string
  isEnginePv: boolean
}

function formatScore(ev: EngineEval | null): string {
  if (!ev) return '—'
  if (ev.mate !== null) return `M${Math.abs(ev.mate)}`
  if (ev.cp === null) return '0.0'
  const pawns = ev.cp / 100
  return `${pawns >= 0 ? '+' : ''}${pawns.toFixed(1)}`
}

function uciToSan(fen: string, uci: string): string {
  if (uci.length < 4) return uci
  try {
    const g = new Chess(fen)
    const m = g.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? (uci[4] as 'q' | 'r' | 'b' | 'n') : undefined,
    })
    return m?.san ?? uci
  } catch {
    return uci
  }
}

function isMoveHanging(fenBefore: string, move: Move): boolean {
  const after = new Chess(fenBefore)
  try {
    after.move(move)
  } catch {
    return true
  }

  const enemyTurn = move.color === 'w' ? 'b' : 'w'
  const parts = after.fen().split(' ')
  if (parts.length < 4) return false
  parts[1] = enemyTurn
  parts[3] = '-'

  try {
    const enemyGame = new Chess(parts.join(' '))
    const replies = enemyGame.moves({ verbose: true })
    const recapture = replies.find((m) => m.to === move.to)
    if (!recapture) return false

    const moverVal = PIECE_VAL[move.piece] ?? 100
    const capVal = move.captured ? (PIECE_VAL[move.captured] ?? 100) : 0
    return moverVal > capVal + 60
  } catch {
    return false
  }
}

function scoreHeuristicMove(fenBefore: string, move: Move): number {
  let score = 0
  const moverVal = PIECE_VAL[move.piece] ?? 100

  if (move.captured) {
    const capVal = PIECE_VAL[move.captured] ?? 100
    score += capVal * 3 - moverVal
  }
  if (move.san.includes('#')) return 100000
  if (move.san.includes('+')) score += 120
  if (move.san === 'O-O' || move.san === 'O-O-O') score += 180
  if (CENTER_SQUARES.has(move.to)) score += 70
  if ((move.piece === 'n' || move.piece === 'b') && (move.from[1] === '1' || move.from[1] === '8')) {
    score += 90
  }

  if (isMoveHanging(fenBefore, move)) {
    score -= moverVal * 4
  }

  return score
}

function buildTopTwoSuggestions(
  fen: string,
  bestMoveUci: string | null,
  engineEval: EngineEval | null,
  extraPvUcis: string[] = []
): MoveSuggestion[] {
  const result: MoveSuggestion[] = []
  const baseLabel = formatScore(engineEval)

  if (bestMoveUci && bestMoveUci.length >= 4) {
    result.push({
      uci: bestMoveUci,
      san: uciToSan(fen, bestMoveUci),
      scoreLabel: baseLabel,
      isEnginePv: true,
    })
  }

  const legalMoves: Move[] = (() => {
    try {
      return new Chess(fen).moves({ verbose: true })
    } catch {
      return []
    }
  })()

  const legalUciSet = new Set(legalMoves.map((m) => `${m.from}${m.to}${m.promotion ?? ''}`))

  for (const pv of extraPvUcis) {
    if (pv !== bestMoveUci && legalUciSet.has(pv)) {
      result.push({
        uci: pv,
        san: uciToSan(fen, pv),
        scoreLabel: 'PV2',
        isEnginePv: true,
      })
      return result.slice(0, 2)
    }
  }

  const ranked = legalMoves
    .map((m) => ({
      move: m,
      uci: `${m.from}${m.to}${m.promotion ?? ''}`,
      score: scoreHeuristicMove(fen, m),
      hanging: isMoveHanging(fen, m),
    }))
    .filter((item) => item.uci !== bestMoveUci && !item.hanging)
    .sort((a, b) => b.score - a.score)

  const bestSafe = ranked[0]
  if (bestSafe && bestSafe.score >= 0) {
    result.push({
      uci: bestSafe.uci,
      san: bestSafe.move.san,
      scoreLabel: 'Solide',
      isEnginePv: false,
    })
  }

  return result.slice(0, 2)
}

export default function App() {
  const [view, setView] = useState<AppView>('home')

  // Comptes Lichess / Chess.com
  const [lichessUser, setLichessUser] = useState(
    () => localStorage.getItem('analizygasy_lichess') ?? ''
  )
  const [chessComUser, setChessComUser] = useState(
    () => localStorage.getItem('analizygasy_chesscom') ?? ''
  )
  const [accountStatus, setAccountStatus] = useState<string | null>(null)
  const [accountError, setAccountError] = useState<string | null>(null)
  const [importingAccount, setImportingAccount] = useState(false)
  const [loadingPlatform, setLoadingPlatform] = useState<ChessPlatform | null>(null)
  const [activePlatformTab, setActivePlatformTab] = useState<ChessPlatform>('lichess')
  const [importedGames, setImportedGames] = useState<ImportedGameItem[]>([])

  // Donation
  const [donationAmount, setDonationAmount] = useState<number>(5)
  const [copiedInfo, setCopiedInfo] = useState(false)

  // Analyseur
  const [pgn, setPgn] = useState(SAMPLE_PGN)
  const [ply, setPly] = useState(0)
  const [sandboxFen, setSandboxFen] = useState<string | null>(null)
  const [sandboxHistory, setSandboxHistory] = useState<string[]>([])
  const [coachId, setCoachId] = useState<CoachId>('soavina')
  const [showThreats, setShowThreats] = useState(false)
  const [showPieceColors, setShowPieceColors] = useState(false)
  const [showProposals, setShowProposals] = useState(false)
  const [depth, setDepth] = useState<(typeof DEPTHS)[number]>(14)
  const [engineEval, setEngineEval] = useState<EngineEval | null>(null)
  const [bestMove, setBestMove] = useState<string | null>(null)
  const [pvCandidates, setPvCandidates] = useState<string[]>([])
  const [loadingPv2, setLoadingPv2] = useState(false)

  const [analysis, setAnalysis] = useState<AnalyzedMove[]>([])
  const [analyzing, setAnalyzing] = useState(false)
  const [progress, setProgress] = useState({ current: 0, total: 0 })
  const cancelRef = useRef(false)
  const engineRef = useRef<StockfishEngine | null>(null)

  const { positions, moves } = useMemo(() => {
    const game = new Chess()
    try {
      game.loadPgn(pgn)
    } catch {
      return { positions: [new Chess().fen()], moves: [] }
    }
    const verboseMoves = game.history({ verbose: true })
    const replay = new Chess()
    const pos = [replay.fen()]
    for (const m of verboseMoves) {
      replay.move(m)
      pos.push(replay.fen())
    }
    return { positions: pos, moves: verboseMoves }
  }, [pgn])

  const safePly = Math.min(ply, Math.max(0, positions.length - 1))
  const baseFen = positions[safePly] ?? new Chess().fen()
  const currentFen = sandboxFen ?? baseFen
  const isExploring = sandboxFen !== null

  const goToPly = (nextPly: number) => {
    setSandboxFen(null)
    setSandboxHistory([])
    setPly(Math.max(0, Math.min(moves.length, nextPly)))
  }

  const navRef = useRef({ safePly: 0, totalMoves: 0 })
  navRef.current = { safePly, totalMoves: moves.length }

  useEffect(() => {
    if (view !== 'analyze') return

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }

      const { safePly: p, totalMoves } = navRef.current
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        goToPly(p - 1)
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        goToPly(p + 1)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        goToPly(0)
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        goToPly(totalMoves)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [view])

  const handlePieceDrop = ({
    sourceSquare,
    targetSquare,
  }: {
    sourceSquare: string
    targetSquare: string | null
  }) => {
    if (!targetSquare || analyzing) return false
    const game = new Chess(currentFen)
    const move = game.move({ from: sourceSquare, to: targetSquare, promotion: 'q' })
    if (!move) return false
    setSandboxFen(game.fen())
    setSandboxHistory((prev) => [...prev, move.san])
    return true
  }

  const previewProposalOnBoard = (uci: string) => {
    if (uci.length < 4 || analyzing) return
    const game = new Chess(currentFen)
    const move = game.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? (uci[4] as 'q' | 'r' | 'b' | 'n') : 'q',
    })
    if (!move) return
    setSandboxFen(game.fen())
    setSandboxHistory((prev) => [...prev, move.san])
  }

  useEffect(() => {
    const engine = new StockfishEngine('/stockfish/stockfish-19-lite-single.js')
    engineRef.current = engine
    return () => {
      engine.terminate()
      engineRef.current = null
    }
  }, [])

  // Évaluation live unique avec debounce pour garder les flèches clavier fluides
  useEffect(() => {
    if (view !== 'analyze' || analyzing) return
    setBestMove(null)
    setPvCandidates([])

    const timer = window.setTimeout(() => {
      engineRef.current?.evaluate(currentFen, Math.min(depth, 14), (ev) => {
        if (ev.fen !== currentFen) return
        if (ev.bestMove !== undefined) {
          setBestMove(ev.bestMove ?? null)
          return
        }
        setEngineEval(ev)
      })
    }, 350)

    return () => window.clearTimeout(timer)
  }, [currentFen, depth, analyzing, view])

  const fetchSecondEngineLine = async () => {
    if (!engineRef.current || analyzing || loadingPv2) return
    setLoadingPv2(true)
    try {
      const list = await engineRef.current.evaluateTopMoves(currentFen, 12, 2)
      if (list.length >= 2) {
        setPvCandidates(list.map((x) => x.uci).filter(Boolean))
      }
    } catch {
      // Ignore si moteur occupé
    } finally {
      setLoadingPv2(false)
    }
  }

  const runFullAnalysis = async () => {
    if (!engineRef.current || moves.length === 0) return
    cancelRef.current = false
    setAnalyzing(true)
    setAnalysis([])
    setProgress({ current: 0, total: moves.length })

    const results: AnalyzedMove[] = []
    let prevEval = await engineRef.current.evaluateOnce(positions[0], Math.min(depth, 14))

    for (let i = 0; i < moves.length; i++) {
      if (cancelRef.current) break
      const move = moves[i]
      const fenBefore = positions[i]
      const fenAfter = positions[i + 1]
      const uci = `${move.from}${move.to}${move.promotion ?? ''}`

      const nextEval = await engineRef.current.evaluateOnce(fenAfter, Math.min(depth, 14))
      const isWhite = i % 2 === 0
      const winLoss = Math.max(
        0,
        isWhite
          ? prevEval.winPercent - nextEval.winPercent
          : nextEval.winPercent - prevEval.winPercent
      )
      const grade = classifyMove(winLoss, (prevEval.bestMove ?? null) === uci)

      results.push({
        ply: i + 1,
        san: move.san,
        uci,
        fenBefore,
        fenAfter,
        winBefore: prevEval.winPercent,
        winAfter: nextEval.winPercent,
        winLoss,
        grade,
        bestMoveUci: prevEval.bestMove ?? null,
        cpAfter: nextEval.cp,
        mateAfter: nextEval.mate,
      })

      prevEval = nextEval
      setAnalysis([...results])
      setProgress({ current: i + 1, total: moves.length })
      await new Promise((r) => window.setTimeout(r, 0))
    }

    setAnalyzing(false)
  }

  const loadFile = (file: File) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        cancelRef.current = true
        setAnalyzing(false)
        setPgn(reader.result)
        setPly(0)
        setEngineEval(null)
        setAnalysis([])
        setSandboxFen(null)
        setSandboxHistory([])
      }
    }
    reader.readAsText(file)
  }

  const saveAccounts = () => {
    localStorage.setItem('analizygasy_lichess', lichessUser.trim())
    localStorage.setItem('analizygasy_chesscom', chessComUser.trim())
    setAccountError(null)
    setAccountStatus('Comptes enregistrés localement.')
  }

  const handleLoadAccountGames = async (platform: ChessPlatform) => {
    setAccountError(null)
    setAccountStatus(null)
    setActivePlatformTab(platform)
    setLoadingPlatform(platform)
    setImportingAccount(true)

    try {
      const list =
        platform === 'lichess'
          ? await fetchLichessGames(lichessUser, 30)
          : await fetchChessComGames(chessComUser, 3, 40)

      saveAccounts()
      setImportedGames(list)
      setAccountStatus(
        `${list.length} parties chargées depuis ${platform === 'lichess' ? 'Lichess' : 'Chess.com'}.`
      )
    } catch (err) {
      setImportedGames([])
      setAccountError(err instanceof Error ? err.message : 'Erreur de chargement des parties.')
    } finally {
      setImportingAccount(false)
      setLoadingPlatform(null)
    }
  }

  const handleSelectGameForAnalysis = (game: ImportedGameItem) => {
    cancelRef.current = true
    setAnalyzing(false)
    setPgn(game.pgn)
    setPly(0)
    setAnalysis([])
    setEngineEval(null)
    setSandboxFen(null)
    setSandboxHistory([])
    setView('analyze')
  }

  const whiteAcc = computeAccuracy(analysis, 'w')
  const blackAcc = computeAccuracy(analysis, 'b')

  const exportAnnotatedPgn = () => {
    if (moves.length === 0) return
    const content = buildAnnotatedPgn(
      pgn,
      moves.map((m) => m.san),
      analysis,
      whiteAcc,
      blackAcc
    )
    const blob = new Blob([content], { type: 'application/x-chess-pgn;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'analizygasy-annote.pgn'
    link.click()
    URL.revokeObjectURL(url)
  }

  const currentAnalyzed = safePly > 0 ? analysis[safePly - 1] : null
  const currentMoveObj = safePly > 0 ? moves[safePly - 1] : null
  const playedSan = currentMoveObj?.san ?? null
  const playedUci = currentMoveObj
    ? `${currentMoveObj.from}${currentMoveObj.to}${currentMoveObj.promotion ?? ''}`
    : null
  const fenBeforeMove = safePly > 0 ? positions[safePly - 1] : currentFen

  const whiteBarPercent = currentAnalyzed
    ? currentAnalyzed.winAfter
    : engineEval
      ? engineEval.winPercent
      : 50

  const topTwoProposals = useMemo(
    () => buildTopTwoSuggestions(currentFen, bestMove ?? null, engineEval, pvCandidates),
    [currentFen, bestMove, engineEval, pvCandidates]
  )

  const proposalArrows = useMemo(() => {
    if (!showProposals) return []
    const colors = ['rgba(45, 138, 86, 0.9)', 'rgba(56, 189, 248, 0.78)']
    return topTwoProposals.slice(0, 2).map((item, idx) => ({
      startSquare: item.uci.slice(0, 2),
      endSquare: item.uci.slice(2, 4),
      color: colors[idx],
    }))
  }, [topTwoProposals, showProposals])

  const boardMarkers = useMemo(
    () => computeBoardMarkers(currentFen, { showThreats, showPieceColors }),
    [currentFen, showThreats, showPieceColors]
  )

  const combinedArrows = useMemo(
    () => [...proposalArrows, ...boardMarkers.threatArrows],
    [proposalArrows, boardMarkers.threatArrows]
  )

  const activeCoach = COACHES.find((c) => c.id === coachId) ?? COACHES[0]
  const coachBubble = buildCoachBubble({
    coachId,
    move: currentAnalyzed,
    currentFen,
    fenBeforeMove,
    playedSan,
    playedUci,
    engineBestUci: bestMove,
    isExploring,
    sandboxHistory,
  })

  const graphPoints = useMemo(() => {
    if (analysis.length === 0) return ''
    const series = [analysis[0].winBefore, ...analysis.map((m) => m.winAfter)]
    const step = 300 / Math.max(1, series.length - 1)
    return series
      .map((w, idx) => `${(idx * step).toFixed(1)},${(100 - w).toFixed(1)}`)
      .join(' ')
  }, [analysis])

  return (
    <main className="min-h-screen bg-[#14110E] text-[#F4EFE6] p-6 flex flex-col items-center gap-6">
      <header className="w-full max-w-[1000px] flex flex-col sm:flex-row items-center justify-between gap-3 border-b border-amber-700/40 pb-4">
        <button
          type="button"
          onClick={() => setView('home')}
          className="flex items-center gap-3 text-left group"
        >
          <div className="flex h-9 w-9 overflow-hidden rounded-lg border border-[#F4EFE6]/25 shadow">
            <div className="w-1/3 bg-[#F4EFE6]" />
            <div className="w-2/3 flex flex-col">
              <div className="h-1/2 bg-[#C94A38]" />
              <div className="h-1/2 bg-[#2D8A56]" />
            </div>
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight group-hover:text-amber-300 transition">
              Analizy<span className="text-[#D9822B]">Gasy</span>
            </h1>
            <p className="text-xs text-[#F4EFE6]/65">
              Analyse d’échecs locale • Stockfish WASM • 0 € serveur
            </p>
          </div>
        </button>

        <nav className="flex items-center gap-2 flex-wrap justify-center">
          <button
            type="button"
            onClick={() => setView('home')}
            className={`px-3 py-1.5 rounded-lg text-xs border transition ${
              view === 'home'
                ? 'bg-[#D9822B] border-[#D9822B] text-[#14110E] font-semibold'
                : 'bg-[#1D1814] border-amber-700/45 text-[#F4EFE6]/85 hover:border-amber-400'
            }`}
          >
            Accueil
          </button>
          <button
            type="button"
            onClick={() => setView('analyze')}
            className={`px-3 py-1.5 rounded-lg text-xs border transition ${
              view === 'analyze'
                ? 'bg-[#2D8A56] border-[#2D8A56] text-white font-semibold'
                : 'bg-[#1D1814] border-amber-700/45 text-[#F4EFE6]/85 hover:border-[#2D8A56]'
            }`}
          >
            Analyser
          </button>
          <button
            type="button"
            onClick={() => setView('connect')}
            className={`px-3 py-1.5 rounded-lg text-xs border transition ${
              view === 'connect'
                ? 'bg-[#2D8A56] border-[#2D8A56] text-white font-semibold'
                : 'bg-[#1D1814] border-amber-700/45 text-[#F4EFE6]/85 hover:border-sky-400'
            }`}
          >
            Relier le compte
          </button>
          <button
            type="button"
            onClick={() => setView('donate')}
            className={`px-3 py-1.5 rounded-lg text-xs border transition ${
              view === 'donate'
                ? 'bg-[#C94A38] border-[#C94A38] text-white font-semibold'
                : 'bg-[#1D1814] border-amber-700/45 text-[#F4EFE6]/85 hover:border-[#C94A38]'
            }`}
          >
            Donation
          </button>

          {view === 'analyze' && (
            <div className="flex items-center gap-1 ml-2 pl-2 border-l border-amber-700/45">
              {DEPTHS.map((d) => (
                <button
                  key={d}
                  onClick={() => setDepth(d)}
                  className={`px-2 py-1 rounded-lg text-xs font-mono border transition ${
                    depth === d
                      ? 'bg-[#C94A38] border-[#C94A38] text-white'
                      : 'bg-[#1D1814] border-amber-700/45 text-[#F4EFE6]/80 hover:border-amber-400'
                  }`}
                >
                  {d}
                </button>
              ))}
            </div>
          )}
        </nav>
      </header>

      <div className="w-full max-w-[1000px] -mt-3">
        <LambaStripe />
      </div>

      {view === 'home' && (
        <section className="w-full max-w-[1000px] flex flex-col gap-6 py-2">
          <div className="relative overflow-hidden rounded-2xl border border-amber-700/45 bg-[#1D1814]">
            <BaobabHeroBackdrop />
            <div className="p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-mono uppercase tracking-wider text-amber-300">
                  Allée des Baobabs • AnalizyGasy
                </span>
                <h2 className="text-2xl sm:text-3xl font-bold text-[#F4EFE6]">
                  Comprends tes parties d’échecs avec un coach malgache
                </h2>
                <p className="text-sm text-[#F4EFE6]/75 max-w-2xl">
                  Analyse locale Stockfish 19 WASM, import Lichess &amp; Chess.com, et soutien direct au projet.
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0 bg-[#14110E]/85 border border-amber-600/40 rounded-2xl px-4 py-2">
                <LemurBadge className="w-14 h-14" />
                <div className="text-xs">
                  <div className="font-semibold text-amber-200">Maky Tactique</div>
                  <div className="text-[#F4EFE6]/65">Prêt pour la partie</div>
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            <button
              type="button"
              onClick={() => setView('analyze')}
              className="bg-[#1D1814] border border-[#2D8A56]/60 hover:border-[#6EE7B7] rounded-2xl p-6 text-left flex flex-col justify-between gap-4 transition"
            >
              <div className="flex flex-col gap-2">
                <span className="text-xs font-mono px-2.5 py-0.5 rounded bg-[#2D8A56]/25 text-[#6EE7B7] w-fit">
                  01 • ANALYSER
                </span>
                <h3 className="text-xl font-bold">Analyser une partie</h3>
                <p className="text-xs text-[#F4EFE6]/75 leading-relaxed">
                  Importe un fichier PGN, inspecte les gaffes, erreurs et meilleurs coups avec Stockfish 19 WASM, les flèches de propositions et la bulle du coach.
                </p>
              </div>
              <span className="text-sm font-semibold text-[#6EE7B7]">Ouvrir l’analyseur →</span>
            </button>

            <button
              type="button"
              onClick={() => setView('connect')}
              className="bg-[#1D1814] border border-sky-500/50 hover:border-sky-300 rounded-2xl p-6 text-left flex flex-col justify-between gap-4 transition"
            >
              <div className="flex flex-col gap-2">
                <span className="text-xs font-mono px-2.5 py-0.5 rounded bg-sky-500/20 text-sky-200 w-fit">
                  02 • RELIER LE COMPTE
                </span>
                <h3 className="text-xl font-bold">Lichess &amp; Chess.com</h3>
                <p className="text-xs text-[#F4EFE6]/75 leading-relaxed">
                  Associe tes pseudos Lichess et Chess.com pour lister toutes tes parties et choisir celle à analyser.
                </p>
              </div>
              <span className="text-sm font-semibold text-sky-300">Configurer mes comptes →</span>
            </button>

            <button
              type="button"
              onClick={() => setView('donate')}
              className="bg-[#1D1814] border border-[#C94A38]/60 hover:border-[#FCA5A5] rounded-2xl p-6 text-left flex flex-col justify-between gap-4 transition"
            >
              <div className="flex flex-col gap-2">
                <span className="text-xs font-mono px-2.5 py-0.5 rounded bg-[#C94A38]/25 text-[#FCA5A5] w-fit">
                  03 • DONATION
                </span>
                <h3 className="text-xl font-bold">Soutenir AnalizyGasy</h3>
                <p className="text-xs text-[#F4EFE6]/75 leading-relaxed">
                  Aide à financer l’hébergement statique, les mises à jour du moteur et les futurs outils pédagogiques.
                </p>
              </div>
              <span className="text-sm font-semibold text-[#FCA5A5]">Faire un don →</span>
            </button>
          </div>
        </section>
      )}

      {view === 'connect' && (
        <section className="w-full max-w-[820px] bg-[#1D1814] border border-amber-700/45 rounded-2xl p-6 flex flex-col gap-5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h2 className="text-xl font-bold">Relier le compte</h2>
              <p className="text-xs text-[#F4EFE6]/70">
                Entre ton pseudo Lichess ou Chess.com pour charger la liste de tes parties et lancer l’analyse.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setView('home')}
              className="px-3 py-1.5 rounded-lg text-xs bg-[#14110E] border border-amber-700/45 hover:border-amber-400"
            >
              ← Retour accueil
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="bg-[#14110E] border border-amber-700/45 rounded-xl p-4 flex flex-col gap-3">
              <label htmlFor="lichess-input" className="text-sm font-semibold text-[#F4EFE6]">
                Compte Lichess
              </label>
              <input
                id="lichess-input"
                type="text"
                value={lichessUser}
                onChange={(e) => setLichessUser(e.target.value)}
                placeholder="ex: DrNykterstein"
                className="px-3 py-2 rounded-lg bg-[#1D1814] border border-amber-700/45 text-sm text-[#F4EFE6] focus:outline-none focus:border-[#2D8A56]"
              />
              <button
                type="button"
                disabled={importingAccount}
                onClick={() => handleLoadAccountGames('lichess')}
                className="px-3 py-2 rounded-lg text-xs font-semibold bg-[#2D8A56] hover:bg-[#237045] disabled:opacity-40 transition"
              >
                {loadingPlatform === 'lichess' ? 'Chargement...' : 'Lister les parties Lichess'}
              </button>
            </div>

            <div className="bg-[#14110E] border border-amber-700/45 rounded-xl p-4 flex flex-col gap-3">
              <label htmlFor="chesscom-input" className="text-sm font-semibold text-[#F4EFE6]">
                Compte Chess.com
              </label>
              <input
                id="chesscom-input"
                type="text"
                value={chessComUser}
                onChange={(e) => setChessComUser(e.target.value)}
                placeholder="ex: hikaru"
                className="px-3 py-2 rounded-lg bg-[#1D1814] border border-amber-700/45 text-sm text-[#F4EFE6] focus:outline-none focus:border-sky-400"
              />
              <button
                type="button"
                disabled={importingAccount}
                onClick={() => handleLoadAccountGames('chesscom')}
                className="px-3 py-2 rounded-lg text-xs font-semibold bg-sky-600 hover:bg-sky-500 disabled:opacity-40 transition"
              >
                {loadingPlatform === 'chesscom' ? 'Chargement...' : 'Lister les parties Chess.com'}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap pt-2 border-t border-amber-700/35">
            <button
              type="button"
              onClick={saveAccounts}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#14110E] border border-amber-700/45 hover:border-amber-400 transition"
            >
              Enregistrer les pseudos
            </button>
            {accountStatus && <span className="text-xs text-[#6EE7B7]">{accountStatus}</span>}
            {accountError && <span className="text-xs text-[#FCA5A5]">{accountError}</span>}
          </div>

          {importedGames.length > 0 && (
            <div className="flex flex-col gap-2.5 pt-2 border-t border-amber-700/35">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-amber-200">
                  Parties trouvées ({importedGames.length}) —{' '}
                  {activePlatformTab === 'lichess' ? 'Lichess' : 'Chess.com'}
                </span>
                <span className="text-[#F4EFE6]/60">Clique sur une partie pour l’analyser</span>
              </div>

              <div className="max-h-[360px] overflow-y-auto flex flex-col gap-1.5 pr-1">
                {importedGames.map((game) => (
                  <button
                    key={game.id}
                    type="button"
                    onClick={() => handleSelectGameForAnalysis(game)}
                    className="w-full bg-[#14110E] hover:bg-[#261F19] border border-amber-700/35 hover:border-[#2D8A56] rounded-xl px-3.5 py-2.5 text-left transition flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#F4EFE6] truncate">
                        {game.white} <span className="text-amber-300/80">vs</span> {game.black}
                      </div>
                      <div className="text-[11px] text-[#F4EFE6]/60 font-mono">
                        {game.dateLabel} • {game.timeControl}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="px-2 py-0.5 rounded bg-[#1D1814] border border-amber-700/40 font-mono text-xs text-amber-200">
                        {game.resultLabel}
                      </span>
                      <span className="text-xs font-semibold text-[#6EE7B7]">Analyser →</span>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {view === 'donate' && (
        <section className="w-full max-w-[640px] bg-[#1D1814] border border-amber-700/45 rounded-2xl p-6 flex flex-col gap-5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h2 className="text-xl font-bold">Donation</h2>
              <p className="text-xs text-[#F4EFE6]/70">
                Soutiens le développement d’AnalizyGasy et de ses coachs locaux.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setView('home')}
              className="px-3 py-1.5 rounded-lg text-xs bg-[#14110E] border border-amber-700/45 hover:border-amber-400"
            >
              ← Retour accueil
            </button>
          </div>

          <div className="grid grid-cols-4 gap-2">
            {[2, 5, 10, 25].map((amount) => (
              <button
                key={amount}
                type="button"
                onClick={() => setDonationAmount(amount)}
                className={`py-2.5 rounded-xl font-mono text-sm font-bold border transition ${
                  donationAmount === amount
                    ? 'bg-[#C94A38] border-[#C94A38] text-white'
                    : 'bg-[#14110E] border-amber-700/45 text-[#F4EFE6]/85 hover:border-[#C94A38]'
                }`}
              >
                {amount} €
              </button>
            ))}
          </div>

          <div className="bg-[#14110E] border border-amber-700/45 rounded-xl p-4 flex flex-col gap-3">
            <div className="text-xs text-[#F4EFE6]/70">
              Montant sélectionné : <strong className="text-[#F4EFE6]">{donationAmount} €</strong>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText('https://github.com/sponsors/heihasiniaina3-dev')
                  setCopiedInfo(true)
                  setTimeout(() => setCopiedInfo(false), 2000)
                }}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#2D8A56] hover:bg-[#237045] transition"
              >
                {copiedInfo ? 'Lien copié !' : 'Copier le lien de soutien'}
              </button>
              <button
                type="button"
                onClick={() => setView('analyze')}
                className="px-4 py-2 rounded-lg text-xs bg-[#1D1814] border border-amber-700/45 hover:border-amber-400 transition"
              >
                Retourner analyser une partie
              </button>
            </div>
          </div>
        </section>
      )}

      {view === 'analyze' && (
        <div className="w-full max-w-[1000px] grid grid-cols-1 lg:grid-cols-[1fr_350px] gap-6 items-start">
          <section className="flex flex-col items-center gap-4">
            <label
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                const file = e.dataTransfer.files?.[0]
                if (file) loadFile(file)
              }}
              className="w-full max-w-[500px] border-2 border-dashed border-amber-600/50 bg-[#1D1814] rounded-xl p-3 text-center cursor-pointer hover:border-[#D9822B] transition text-sm"
            >
              Glisse un fichier <strong className="text-[#F4EFE6]">.pgn</strong> ici ou clique pour choisir
              <input
                type="file"
                accept=".pgn,text/plain"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) loadFile(file)
                }}
              />
            </label>

            <div className="flex items-stretch gap-3 w-full max-w-[500px]">
              <div className="w-7 rounded-lg overflow-hidden border border-amber-700/45 flex flex-col bg-[#1D1814]">
                <div
                  className="bg-[#14110E] transition-all duration-300"
                  style={{ height: `${100 - whiteBarPercent}%` }}
                />
                <div
                  className="bg-[#F4EFE6] transition-all duration-300"
                  style={{ height: `${whiteBarPercent}%` }}
                />
              </div>

              <div className="flex-1 rounded-xl overflow-hidden shadow-2xl border-2 border-amber-700/45">
                <Chessboard
                  options={{
                    position: currentFen,
                    allowDragging: !analyzing,
                    onPieceDrop: handlePieceDrop,
                    arrows: combinedArrows,
                    squareStyles: boardMarkers.squareStyles,
                    lightSquareStyle: { backgroundColor: '#EFE7D6' },
                    darkSquareStyle: { backgroundColor: '#3B6E52' },
                  }}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2 text-xs bg-[#1D1814] border border-amber-700/45 px-3 py-2 rounded-xl">
              <button
                type="button"
                onClick={() => setShowProposals((v) => !v)}
                className={`px-2.5 py-1 rounded-lg border transition ${
                  showProposals
                    ? 'bg-[#2D8A56]/25 border-[#2D8A56] text-[#6EE7B7]'
                    : 'bg-[#14110E] border-amber-700/45 text-[#F4EFE6]/65'
                }`}
              >
                2 propositions
              </button>
              <button
                type="button"
                onClick={() => setShowThreats((v) => !v)}
                className={`px-2.5 py-1 rounded-lg border transition ${
                  showThreats
                    ? 'bg-[#C94A38]/25 border-[#C94A38] text-[#FCA5A5]'
                    : 'bg-[#14110E] border-amber-700/45 text-[#F4EFE6]/65'
                }`}
              >
                Menaces ({boardMarkers.summary.threatCount})
              </button>
              <button
                type="button"
                onClick={() => setShowPieceColors((v) => !v)}
                className={`px-2.5 py-1 rounded-lg border transition ${
                  showPieceColors
                    ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                    : 'bg-[#14110E] border-amber-700/45 text-[#F4EFE6]/65'
                }`}
              >
                État pièces ({boardMarkers.summary.hangingCount} en prise)
              </button>
              <button
                type="button"
                onClick={fetchSecondEngineLine}
                disabled={analyzing || loadingPv2}
                className="px-2.5 py-1 rounded-lg border bg-sky-500/15 border-sky-400/50 text-sky-200 hover:bg-sky-500/25 disabled:opacity-40 transition"
              >
                {loadingPv2 ? 'PV2...' : '2e ligne moteur'}
              </button>
            </div>

            {isExploring && (
              <div className="flex flex-wrap items-center justify-center gap-2 text-xs bg-[#1D1814] border border-[#C94A38]/60 px-3 py-2 rounded-xl">
                <span className="text-[#F4EFE6]/80">
                  Variante : <strong>{sandboxHistory.join(' ')}</strong>
                </span>
                <button
                  onClick={() => goToPly(safePly)}
                  className="px-2.5 py-1 rounded-lg bg-[#C94A38] hover:bg-[#a93b2c] text-white transition"
                >
                  Revenir à la partie
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-center gap-4 text-xs font-mono bg-[#1D1814] border border-amber-700/45 px-4 py-2 rounded-xl">
              <span>Eval : <strong>{formatScore(engineEval)}</strong></span>
              <span>Win% : <strong>{whiteBarPercent.toFixed(1)}%</strong></span>
              <span>Prof. : <strong>{engineEval?.depth ?? 0}/{depth}</strong></span>
            </div>

            <div className="flex items-center gap-3">
              <button
                onClick={() => goToPly(0)}
                className="px-3 py-1.5 rounded-lg bg-[#1D1814] border border-amber-700/45 hover:border-[#C94A38] transition"
              >
                Début
              </button>
              <button
                onClick={() => goToPly(safePly - 1)}
                className="px-3 py-1.5 rounded-lg bg-[#1D1814] border border-amber-700/45 hover:border-[#2D8A56] transition"
              >
                Précédent
              </button>
              <span className="text-sm text-[#F4EFE6]/80 font-mono">
                {safePly} / {moves.length}
              </span>
              <button
                onClick={() => goToPly(safePly + 1)}
                className="px-3 py-1.5 rounded-lg bg-[#2D8A56] hover:bg-[#237045] font-medium transition"
              >
                Suivant
              </button>
            </div>
            <p className="text-[11px] text-[#F4EFE6]/55 font-mono">
              Raccourcis : ← Précédent • → Suivant • ↑ Début • ↓ Fin
            </p>
          </section>

          <aside className="bg-[#1D1814] border border-amber-700/45 rounded-xl p-4 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h2 className="font-semibold text-sm">Analyse de partie</h2>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={exportAnnotatedPgn}
                  disabled={moves.length === 0}
                  className="px-2.5 py-1 rounded-lg text-xs bg-[#14110E] border border-amber-700/45 hover:border-[#2D8A56] disabled:opacity-40 transition"
                >
                  Exporter PGN
                </button>
                {analyzing ? (
                  <button
                    onClick={() => { cancelRef.current = true }}
                    className="px-3 py-1 rounded-lg text-xs bg-[#C94A38] hover:bg-[#a93b2c] transition"
                  >
                    Arrêter ({progress.current}/{progress.total})
                  </button>
                ) : (
                  <button
                    onClick={runFullAnalysis}
                    disabled={moves.length === 0}
                    className="px-3 py-1 rounded-lg text-xs bg-[#2D8A56] hover:bg-[#237045] disabled:opacity-40 transition"
                  >
                    Analyser tout
                  </button>
                )}
              </div>
            </div>

            {(whiteAcc !== null || blackAcc !== null) && (
              <div className="grid grid-cols-2 gap-2 text-center font-mono text-xs">
                <div className="bg-[#14110E] border border-amber-700/45 rounded-lg p-2">
                  <div className="text-[#F4EFE6]/60">Blancs</div>
                  <div className="text-base font-bold text-[#F4EFE6]">{whiteAcc ?? '—'}%</div>
                </div>
                <div className="bg-[#14110E] border border-amber-700/45 rounded-lg p-2">
                  <div className="text-[#F4EFE6]/60">Noirs</div>
                  <div className="text-base font-bold text-[#F4EFE6]">{blackAcc ?? '—'}%</div>
                </div>
              </div>
            )}

            {graphPoints && (
              <div className="bg-[#14110E] border border-amber-700/45 rounded-lg p-2">
                <svg viewBox="0 0 300 100" className="w-full h-24 overflow-visible">
                  <line x1="0" y1="50" x2="300" y2="50" stroke="#D9822B" strokeOpacity="0.4" strokeDasharray="3 3" />
                  <polyline fill="none" stroke="#F4EFE6" strokeWidth="2" points={graphPoints} />
                </svg>
              </div>
            )}

            <div className="bg-[#14110E] border border-amber-700/45 rounded-lg p-3 flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2.5">
                  <CoachAvatar coachId={activeCoach.id} mood={coachBubble.mood} />
                  <div>
                    <div className="text-xs font-semibold">{activeCoach.name}</div>
                    <span
                      className={`inline-block mt-0.5 px-2 py-0.5 rounded text-[10px] font-mono border ${coachBubble.verdictColor}`}
                    >
                      {coachBubble.verdictLabel}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  {COACHES.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setCoachId(c.id)}
                      className={`px-2 py-0.5 rounded text-[10px] border transition ${
                        coachId === c.id
                          ? 'bg-[#2D8A56] border-[#2D8A56] text-white'
                          : 'bg-[#1D1814] border-amber-700/45 text-[#F4EFE6]/70'
                      }`}
                    >
                      {c.badge}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-xl bg-[#1D1814] border border-amber-700/40 p-2.5 flex flex-col gap-1">
                <div className="text-xs font-semibold text-[#F4EFE6]">{coachBubble.headline}</div>
                <p className="text-xs text-[#F4EFE6]/80 leading-relaxed">{coachBubble.explanation}</p>
                {coachBubble.bestMoveSan && (
                  <div className="text-[11px] font-mono text-[#6EE7B7] pt-1">
                    Meilleur coup : <strong>{coachBubble.bestMoveSan}</strong>
                  </div>
                )}
              </div>

              {topTwoProposals.length > 0 && (
                <div className="flex flex-col gap-1.5 pt-1 border-t border-amber-700/35">
                  <span className="text-[10px] uppercase tracking-wider text-[#F4EFE6]/50">
                    Propositions pour la suite
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {topTwoProposals.map((prop, idx) => (
                      <button
                        key={prop.uci}
                        type="button"
                        onClick={() => previewProposalOnBoard(prop.uci)}
                        className={`px-2 py-1.5 rounded-lg border text-left font-mono text-[11px] transition flex items-center justify-between ${
                          idx === 0
                            ? 'bg-[#2D8A56]/20 border-[#2D8A56]/70 text-[#A7F3D0] hover:bg-[#2D8A56]/35'
                            : 'bg-sky-500/15 border-sky-400/50 text-sky-200 hover:bg-sky-500/25'
                        }`}
                        title={`Tester ${formatUciHint(prop.uci)} en variante`}
                      >
                        <span>
                          #{idx + 1} <strong>{prop.san}</strong>
                        </span>
                        <span className="text-[10px] opacity-80">{prop.scoreLabel}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="max-h-[340px] overflow-y-auto grid grid-cols-2 gap-1 font-mono text-xs">
              {moves.map((m, idx) => {
                const p = idx + 1
                const info = analysis[idx]
                const meta = info ? GRADE_META[info.grade] : null
                const active = safePly === p && !isExploring
                return (
                  <button
                    key={p}
                    onClick={() => goToPly(p)}
                    className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg border text-left transition ${
                      active
                        ? 'bg-[#2D8A56]/30 border-[#2D8A56] text-white'
                        : 'bg-[#14110E]/60 border-transparent hover:border-amber-700/45 text-[#F4EFE6]/85'
                    }`}
                  >
                    <span>
                      <span className="text-[#F4EFE6]/40 mr-1">
                        {idx % 2 === 0 ? `${Math.floor(idx / 2) + 1}.` : ''}
                      </span>
                      {m.san}
                    </span>
                    {meta && (
                      <span className={`font-bold ${meta.color}`} title={`${meta.label} (-${info.winLoss.toFixed(1)}%)`}>
                        {meta.badge}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </aside>
        </div>
      )}
    </main>
  )
}
