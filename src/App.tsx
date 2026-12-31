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
  buildCoachComment,
  COACHES,
  formatUciHint,
  type CoachId,
} from './engine/coachCommentary'
import { computeBoardMarkers } from './engine/boardMarkers'
import { CoachAvatar } from './components/CoachAvatar'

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
  const [pgn, setPgn] = useState(SAMPLE_PGN)
  const [ply, setPly] = useState(0)
  const [sandboxFen, setSandboxFen] = useState<string | null>(null)
  const [sandboxHistory, setSandboxHistory] = useState<string[]>([])
  const [coachId, setCoachId] = useState<CoachId>('soavina')
  const [showThreats, setShowThreats] = useState(true)
  const [showPieceColors, setShowPieceColors] = useState(true)
  const [showProposals, setShowProposals] = useState(true)
  const [depth, setDepth] = useState<(typeof DEPTHS)[number]>(14)
  const [engineEval, setEngineEval] = useState<EngineEval | null>(null)
  const [bestMove, setBestMove] = useState<string | null>(null)
  const [pvCandidates, setPvCandidates] = useState<string[]>([])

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

  useEffect(() => {
    if (analyzing) return
    setBestMove(null)
    setPvCandidates([])

    engineRef.current?.evaluate(currentFen, depth, (ev) => {
      if (ev.fen !== currentFen) return
      if (ev.bestMove !== undefined) {
        setBestMove(ev.bestMove ?? null)
        return
      }
      setEngineEval(ev)
    })

    engineRef.current
      ?.evaluateTopMoves(currentFen, Math.min(depth, 14), 2)
      .then((list) => {
        if (list.length >= 2) {
          setPvCandidates(list.map((x) => x.uci).filter(Boolean))
        } else {
          setPvCandidates([])
        }
      })
      .catch(() => setPvCandidates([]))
  }, [currentFen, depth, analyzing])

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
  const coachComment = buildCoachComment(
    coachId,
    currentAnalyzed,
    isExploring,
    sandboxHistory,
    topTwoProposals.map((p) => p.uci)
  )

  const graphPoints = useMemo(() => {
    if (analysis.length === 0) return ''
    const series = [analysis[0].winBefore, ...analysis.map((m) => m.winAfter)]
    const step = 300 / Math.max(1, series.length - 1)
    return series
      .map((w, idx) => `${(idx * step).toFixed(1)},${(100 - w).toFixed(1)}`)
      .join(' ')
  }, [analysis])

  return (
    <main className="min-h-screen bg-[#121614] text-[#F5F3EE] p-6 flex flex-col items-center gap-6">
      <header className="w-full max-w-[1000px] flex flex-col sm:flex-row items-center justify-between gap-3 border-b border-emerald-900/60 pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 overflow-hidden rounded-lg border border-[#F5F3EE]/20 shadow">
            <div className="w-1/3 bg-[#F5F3EE]" />
            <div className="w-2/3 flex flex-col">
              <div className="h-1/2 bg-[#D64545]" />
              <div className="h-1/2 bg-[#2D8A56]" />
            </div>
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">
              Analizy<span className="text-[#2D8A56]">Gasy</span>
            </h1>
            <p className="text-xs text-[#F5F3EE]/60">
              Analyse d’échecs locale • Stockfish WASM • 0 € serveur
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap justify-center">
          <span className="text-xs text-[#F5F3EE]/70">Profondeur :</span>
          {DEPTHS.map((d) => (
            <button
              key={d}
              onClick={() => setDepth(d)}
              className={`px-2.5 py-1 rounded-lg text-xs font-mono border transition ${
                depth === d
                  ? 'bg-[#D64545] border-[#D64545] text-white'
                  : 'bg-[#1A201D] border-emerald-900 text-[#F5F3EE]/80 hover:border-[#2D8A56]'
              }`}
            >
              {d}
            </button>
          ))}
        </div>
      </header>

      <div className="w-full max-w-[1000px] grid grid-cols-1 lg:grid-cols-[1fr_350px] gap-6 items-start">
        <section className="flex flex-col items-center gap-4">
          <label
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              const file = e.dataTransfer.files?.[0]
              if (file) loadFile(file)
            }}
            className="w-full max-w-[500px] border-2 border-dashed border-[#2D8A56]/50 bg-[#1A201D] rounded-xl p-3 text-center cursor-pointer hover:border-[#D64545] transition text-sm"
          >
            Glisse un fichier <strong className="text-[#F5F3EE]">.pgn</strong> ici ou clique pour choisir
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
            <div className="w-7 rounded-lg overflow-hidden border border-[#2D8A56]/40 flex flex-col bg-[#1A201D]">
              <div
                className="bg-[#121614] transition-all duration-300"
                style={{ height: `${100 - whiteBarPercent}%` }}
              />
              <div
                className="bg-[#F5F3EE] transition-all duration-300"
                style={{ height: `${whiteBarPercent}%` }}
              />
            </div>

            <div className="flex-1 rounded-xl overflow-hidden shadow-2xl border-2 border-[#2D8A56]/40">
              <Chessboard
                options={{
                  position: currentFen,
                  allowDragging: !analyzing,
                  onPieceDrop: handlePieceDrop,
                  arrows: combinedArrows,
                  squareStyles: boardMarkers.squareStyles,
                  lightSquareStyle: { backgroundColor: '#EFECE4' },
                  darkSquareStyle: { backgroundColor: '#2D6A4F' },
                }}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2 text-xs bg-[#1A201D] border border-emerald-900/60 px-3 py-2 rounded-xl">
            <button
              type="button"
              onClick={() => setShowProposals((v) => !v)}
              className={`px-2.5 py-1 rounded-lg border transition ${
                showProposals
                  ? 'bg-[#2D8A56]/25 border-[#2D8A56] text-[#6EE7B7]'
                  : 'bg-[#121614] border-emerald-900 text-[#F5F3EE]/65'
              }`}
            >
              2 propositions
            </button>
            <button
              type="button"
              onClick={() => setShowThreats((v) => !v)}
              className={`px-2.5 py-1 rounded-lg border transition ${
                showThreats
                  ? 'bg-[#D64545]/25 border-[#D64545] text-[#FCA5A5]'
                  : 'bg-[#121614] border-emerald-900 text-[#F5F3EE]/65'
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
                  : 'bg-[#121614] border-emerald-900 text-[#F5F3EE]/65'
              }`}
            >
              État pièces ({boardMarkers.summary.hangingCount} en prise)
            </button>
          </div>

          {isExploring && (
            <div className="flex flex-wrap items-center justify-center gap-2 text-xs bg-[#1A201D] border border-[#D64545]/60 px-3 py-2 rounded-xl">
              <span className="text-[#F5F3EE]/80">
                Variante : <strong>{sandboxHistory.join(' ')}</strong>
              </span>
              <button
                onClick={() => goToPly(safePly)}
                className="px-2.5 py-1 rounded-lg bg-[#D64545] hover:bg-[#b83737] text-white transition"
              >
                Revenir à la partie
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-center gap-4 text-xs font-mono bg-[#1A201D] border border-emerald-900/60 px-4 py-2 rounded-xl">
            <span>Eval : <strong>{formatScore(engineEval)}</strong></span>
            <span>Win% : <strong>{whiteBarPercent.toFixed(1)}%</strong></span>
            <span>Prof. : <strong>{engineEval?.depth ?? 0}/{depth}</strong></span>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={() => goToPly(0)}
              className="px-3 py-1.5 rounded-lg bg-[#1A201D] border border-emerald-900 hover:border-[#D64545] transition"
            >
              Début
            </button>
            <button
              onClick={() => goToPly(safePly - 1)}
              className="px-3 py-1.5 rounded-lg bg-[#1A201D] border border-emerald-900 hover:border-[#2D8A56] transition"
            >
              Précédent
            </button>
            <span className="text-sm text-[#F5F3EE]/80 font-mono">
              {safePly} / {moves.length}
            </span>
            <button
              onClick={() => goToPly(safePly + 1)}
              className="px-3 py-1.5 rounded-lg bg-[#2D8A56] hover:bg-[#237045] font-medium transition"
            >
              Suivant
            </button>
          </div>
        </section>

        <aside className="bg-[#1A201D] border border-emerald-900/60 rounded-xl p-4 flex flex-col gap-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="font-semibold text-sm">Analyse de partie</h2>
            <div className="flex items-center gap-1.5">
              <button
                onClick={exportAnnotatedPgn}
                disabled={moves.length === 0}
                className="px-2.5 py-1 rounded-lg text-xs bg-[#121614] border border-emerald-900 hover:border-[#2D8A56] disabled:opacity-40 transition"
              >
                Exporter PGN
              </button>
              {analyzing ? (
                <button
                  onClick={() => { cancelRef.current = true }}
                  className="px-3 py-1 rounded-lg text-xs bg-[#D64545] hover:bg-[#b83737] transition"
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
              <div className="bg-[#121614] border border-emerald-900/60 rounded-lg p-2">
                <div className="text-[#F5F3EE]/60">Blancs</div>
                <div className="text-base font-bold text-[#F5F3EE]">{whiteAcc ?? '—'}%</div>
              </div>
              <div className="bg-[#121614] border border-emerald-900/60 rounded-lg p-2">
                <div className="text-[#F5F3EE]/60">Noirs</div>
                <div className="text-base font-bold text-[#F5F3EE]">{blackAcc ?? '—'}%</div>
              </div>
            </div>
          )}

          {graphPoints && (
            <div className="bg-[#121614] border border-emerald-900/60 rounded-lg p-2">
              <svg viewBox="0 0 300 100" className="w-full h-24 overflow-visible">
                <line x1="0" y1="50" x2="300" y2="50" stroke="#2D8A56" strokeOpacity="0.4" strokeDasharray="3 3" />
                <polyline fill="none" stroke="#F5F3EE" strokeWidth="2" points={graphPoints} />
              </svg>
            </div>
          )}

          <div className="bg-[#121614] border border-emerald-900/60 rounded-lg p-3 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2.5">
                <CoachAvatar coachId={activeCoach.id} mood={coachComment.mood} />
                <div>
                  <div className="text-xs font-semibold">{activeCoach.name}</div>
                  <div className="text-[10px] text-[#F5F3EE]/55">{activeCoach.role}</div>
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
                        : 'bg-[#1A201D] border-emerald-900/60 text-[#F5F3EE]/70'
                    }`}
                  >
                    {c.badge}
                  </button>
                ))}
              </div>
            </div>

            <div className="text-xs font-semibold text-[#F5F3EE]">{coachComment.headline}</div>
            <p className="text-xs text-[#F5F3EE]/75 leading-relaxed">{coachComment.detail}</p>

            {topTwoProposals.length > 0 && (
              <div className="flex flex-col gap-1.5 pt-1 border-t border-emerald-900/40">
                <span className="text-[10px] uppercase tracking-wider text-[#F5F3EE]/50">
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
                      : 'bg-[#121614]/60 border-transparent hover:border-emerald-900 text-[#F5F3EE]/85'
                  }`}
                >
                  <span>
                    <span className="text-[#F5F3EE]/40 mr-1">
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
    </main>
  )
}
