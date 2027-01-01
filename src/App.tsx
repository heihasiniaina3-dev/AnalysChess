import React, { useEffect, useMemo, useState } from 'react'
import { Chess, type Move, type Square } from 'chess.js'
import { Chessboard } from 'react-chessboard'
import { StockfishEngine, type EngineEval } from './engine/stockfishEngine'
import {
  buildAnnotatedPgn,
  computeAccuracy,
  GRADE_META,
  type AnalyzedMove,
  type MoveGrade,
} from './engine/gameAnalyzer'
import {
  buildCoachBubble,
  COACHES,
  formatUciHint,
  type CoachId,
  type CoachMood,
} from './engine/coachCommentary'
import { explainMove, ideas } from './engine/moveExplainer'
import { openingName, toSpeech, type OpeningBook } from './engine/openings'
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

type AppView = 'home' | 'analyze' | 'learn' | 'connect' | 'donate'
type SideFilter = 'all' | 'w' | 'b'
type AnalysisPhase = 'idle' | 'running' | 'done'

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

const PIECE_NAME_FR: Record<string, string> = {
  p: 'pion',
  n: 'cavalier',
  b: 'fou',
  r: 'tour',
  q: 'dame',
  k: 'roi',
}

const CENTER_SQUARES = new Set<Square>(['d4', 'e4', 'd5', 'e5', 'c4', 'f4', 'c5', 'f5'])

type DialogueMood = 'happy' | 'thinking' | 'warning' | 'alert'

interface GradeBadge {
  icon: string
  label: string
  className: string
}

function getGradeBadge(grade: string, ply = 99, winLoss = 0): GradeBadge {
  if (grade === 'book' || (ply > 0 && ply <= 8 && winLoss <= 5.5)) {
    return {
      icon: '📖',
      label: 'Théorie',
      className: 'bg-amber-500/25 text-amber-100 border-amber-300/60',
    }
  }
  switch (grade) {
    case 'brilliant':
      return {
        icon: '!!',
        label: 'Brillant',
        className: 'bg-sky-500/25 text-sky-200 border-sky-400/50',
      }
    case 'great':
    case 'best':
    case 'excellent':
      return {
        icon: '★',
        label: 'Excellent',
        className: 'bg-amber-400/20 text-amber-200 border-amber-300/50',
      }
    case 'blunder':
      return {
        icon: '??',
        label: 'Blunder',
        className: 'bg-[#C94A38]/30 text-[#FCA5A5] border-[#C94A38]/70',
      }
    case 'mistake':
      return {
        icon: '?',
        label: 'Erreur',
        className: 'bg-orange-500/25 text-orange-200 border-orange-400/50',
      }
    case 'inaccuracy':
      return {
        icon: '?!',
        label: 'Imprécision',
        className: 'bg-[#D9822B]/25 text-amber-200 border-[#D9822B]/50',
      }
    default:
      return {
        icon: '✓',
        label: 'Bon coup',
        className: 'bg-[#2D8A56]/25 text-[#6EE7B7] border-[#2D8A56]/60',
      }
  }
}

function squareToPercent(
  square: Square,
  orientation: 'white' | 'black'
): { leftPct: number; topPct: number } {
  const fileIdx = square.charCodeAt(0) - 97
  const rankNum = Number(square[1])
  const rankIdx = 8 - rankNum

  const col = orientation === 'white' ? fileIdx : 7 - fileIdx
  const row = orientation === 'white' ? rankIdx : 7 - rankIdx

  return {
    leftPct: (col + 0.5) * 12.5,
    topPct: row * 12.5,
  }
}

interface BoardMoveBadgeProps {
  square: Square
  orientation: 'white' | 'black'
  badge: GradeBadge
}

function BoardMoveBadge({ square, orientation, badge }: BoardMoveBadgeProps) {
  const { leftPct, topPct } = squareToPercent(square, orientation)
  return (
    <div
      style={{
        left: `${leftPct}%`,
        top: `${topPct}%`,
      }}
      className={`pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded-full border text-[11px] font-mono font-extrabold shadow-lg backdrop-blur-sm ${badge.className}`}
      title={`${badge.label} (${square})`}
    >
      {badge.icon}
    </div>
  )
}

interface MoveSuggestion {
  uci: string
  san: string
  scoreLabel: string
  isEnginePv: boolean
}

interface CoachLogEntry {
  key: string
  ply: number
  moveLabel: string
  mood: DialogueMood
  tag: string
  message: string
  fixSan: string | null
  fixUci: string | null
  spokenText: string
}

interface SideRecapStats {
  accuracy: number
  brilliant: number
  great: number
  good: number
  inaccuracy: number
  mistake: number
  blunder: number
  estimatedElo: number
}

interface GameRecapSummary {
  white: SideRecapStats
  black: SideRecapStats
  moves: AnalyzedMove[]
}

interface MistakeDrill {
  id: string
  ply: number
  side: 'w' | 'b'
  fenBefore: string
  playedSan: string
  playedUci: string
  bestUci: string | null
  bestSan: string | null
  winLoss: number
  grade: string
}

function toCoachMood(mood: DialogueMood, fallback: CoachMood): CoachMood {
  if (mood === 'alert') return 'alert' as CoachMood
  if (mood === 'happy') return 'happy' as CoachMood
  return fallback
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

const hangCache = new Map<string, boolean>()

function isMoveHanging(fenBefore: string, move: Move): boolean {
  const key = `${fenBefore}|${move.from}${move.to}${move.promotion ?? ''}`
  const cached = hangCache.get(key)
  if (cached !== undefined) return cached

  const after = new Chess(fenBefore)
  try {
    after.move(move)
  } catch {
    hangCache.set(key, true)
    return true
  }

  const enemyTurn = move.color === 'w' ? 'b' : 'w'
  const parts = after.fen().split(' ')
  if (parts.length < 4) {
    hangCache.set(key, false)
    return false
  }
  parts[1] = enemyTurn
  parts[3] = '-'

  try {
    const enemyGame = new Chess(parts.join(' '))
    const replies = enemyGame.moves({ verbose: true })
    const recapture = replies.find((m) => m.to === move.to)
    if (!recapture) {
      hangCache.set(key, false)
      return false
    }

    const moverVal = PIECE_VAL[move.piece] ?? 100
    const capVal = move.captured ? (PIECE_VAL[move.captured] ?? 100) : 0
    const res = moverVal > capVal + 50
    hangCache.set(key, res)
    return res
  } catch {
    hangCache.set(key, false)
    return false
  }
}

function evalToWhiteWinPercent(ev: EngineEval, fen: string): number {
  try {
    const end = new Chess(fen)
    if (end.isCheckmate()) return end.turn() === 'w' ? 0.5 : 99.5
    if (end.isDraw()) return 50
  } catch {
    // FEN illisible : on garde l'évaluation du moteur
  }
  if (typeof ev.mate === 'number') {
    const whiteWins = ev.mate > 0 // déjà du point de vue des Blancs
    return whiteWins ? 99.5 : 0.5
  }
  if (typeof ev.cp === 'number' && Number.isFinite(ev.cp)) {
    const signedCp = ev.cp // déjà du point de vue des Blancs
    const winPct = 50 + 50 * (2 / (1 + Math.exp(-0.00368 * signedCp)) - 1)
    return Math.max(0.5, Math.min(99.5, winPct))
  }
  if (typeof ev.winPercent === 'number' && Number.isFinite(ev.winPercent)) {
    return Math.max(0.5, Math.min(99.5, ev.winPercent))
  }
  return 50
}

function classifyStrictMove(params: {
  winLoss: number
  isEngineBest: boolean
  move: Move
  fenBefore: string
  ply: number
}): MoveGrade {
  const { winLoss, isEngineBest, move, fenBefore, ply } = params
  const hung = isMoveHanging(fenBefore, move)

  if (winLoss > 22 || (hung && winLoss > 14)) return 'blunder' as MoveGrade
  if (winLoss > 12) return 'mistake' as MoveGrade
  if (winLoss > 5.5) return 'inaccuracy' as MoveGrade

  const isSacrificeOrSharp =
    Boolean(move.captured) &&
    (PIECE_VAL[move.piece] ?? 100) > (PIECE_VAL[move.captured!] ?? 100) + 120
  if (ply > 10 && isEngineBest && isSacrificeOrSharp && winLoss <= 2.0) {
    return 'brilliant' as MoveGrade
  }

  if (ply <= 8 && winLoss <= 3.5) return 'book' as MoveGrade
  if (winLoss <= 2.2 || (isEngineBest && winLoss <= 3.5)) return 'great' as MoveGrade
  return 'good' as MoveGrade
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

const suggestionsCache = new Map<string, MoveSuggestion[]>()

function buildTopTwoSuggestions(
  fen: string,
  bestMoveUci: string | null,
  engineEval: EngineEval | null,
  extraPvUcis: string[] = []
): MoveSuggestion[] {
  const baseLabel = formatScore(engineEval)
  const cacheKey = `${fen}|${bestMoveUci ?? ''}|${baseLabel}|${extraPvUcis.join(',')}`
  const cached = suggestionsCache.get(cacheKey)
  if (cached) return cached

  const result: MoveSuggestion[] = []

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
      const sliced = result.slice(0, 2)
      suggestionsCache.set(cacheKey, sliced)
      return sliced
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

  const sliced = result.slice(0, 2)
  suggestionsCache.set(cacheKey, sliced)
  return sliced
}

function buildMoveEntry(params: {
  key: string
  ply: number
  fenBefore: string
  move: Move
  analyzed: AnalyzedMove | null
  bestMoveUci: string | null
  proposals: MoveSuggestion[]
}): CoachLogEntry {
  const { key, ply, fenBefore, move, analyzed, bestMoveUci, proposals } = params
  const moveNum = `${Math.floor((ply - 1) / 2) + 1}.${ply % 2 === 1 ? '' : '..'} ${move.san}`

  const topFix = proposals[0] ?? null
  const fixUci = analyzed?.bestMoveUci ?? bestMoveUci ?? topFix?.uci ?? null
  const fixSan =
    fixUci && fixUci !== `${move.from}${move.to}${move.promotion ?? ''}`
      ? uciToSan(fenBefore, fixUci)
      : null

  const pieceLabel = PIECE_NAME_FR[move.piece] ?? 'pièce'
  const hung = isMoveHanging(fenBefore, move)

  if (analyzed) {
    const gradeKey = String(analyzed.grade)
    const badge = getGradeBadge(gradeKey, ply, analyzed.winLoss)

    if (gradeKey === 'blunder') {
      const msg = fixSan
        ? `Gaffe sévère (-${analyzed.winLoss.toFixed(0)}%). ${fixSan} s'imposait, ${pieceLabel} en prise.`
        : `Gaffe sévère (-${analyzed.winLoss.toFixed(0)}%) sur ${move.san}.`
      return {
        key,
        ply,
        moveLabel: moveNum,
        mood: 'alert',
        tag: badge.label.toUpperCase(),
        message: msg,
        fixSan,
        fixUci,
        spokenText: `${move.san} : ${msg}`,
      }
    }

    if (gradeKey === 'mistake' || analyzed.winLoss > 12) {
      const msg = fixSan
        ? `Erreur (-${analyzed.winLoss.toFixed(0)}%). ${fixSan} était nettement plus juste.`
        : `Erreur sur ${move.san} (-${analyzed.winLoss.toFixed(0)}%).`
      return {
        key,
        ply,
        moveLabel: moveNum,
        mood: 'warning',
        tag: 'ERREUR',
        message: msg,
        fixSan,
        fixUci,
        spokenText: `${move.san} : ${msg}`,
      }
    }

    if (gradeKey === 'inaccuracy' || analyzed.winLoss > 5.5) {
      const msg = fixSan
        ? `Imprécision (-${analyzed.winLoss.toFixed(1)}%). Variante conseillée : ${fixSan}.`
        : `Imprécision avec ${move.san}.`
      return {
        key,
        ply,
        moveLabel: moveNum,
        mood: 'thinking',
        tag: 'IMPRÉCISION',
        message: msg,
        fixSan,
        fixUci,
        spokenText: `${move.san} : ${msg}`,
      }
    }

    const msg =
      badge.icon === '📖'
        ? 'Coup théorique d’ouverture.'
        : gradeKey === 'brilliant'
          ? 'Coup brillant ! Sacrifice/initiative juste et confirmée.'
          : gradeKey === 'great' || gradeKey === 'best' || gradeKey === 'excellent'
            ? 'Excellent coup, très proche du moteur.'
            : 'Bon coup, solide.'
    return {
      key,
      ply,
      moveLabel: moveNum,
      mood: 'happy',
      tag: (GRADE_META[analyzed.grade]?.label ?? badge.label).toUpperCase(),
      message: msg,
      fixSan,
      fixUci,
      spokenText: `${move.san} : ${msg}`,
    }
  }

  if (hung) {
    const msg = fixSan
      ? `Attention, ${fixSan} était bien meilleur — ${pieceLabel} en prise.`
      : `Gaffe potentielle : ${pieceLabel} en prise.`
    return {
      key,
      ply,
      moveLabel: moveNum,
      mood: 'alert',
      tag: 'ALERTE',
      message: msg,
      fixSan,
      fixUci,
      spokenText: `${move.san} : ${msg}`,
    }
  }

  if (ply <= 8) {
    return {
      key,
      ply,
      moveLabel: moveNum,
      mood: 'happy',
      tag: 'THÉORIE',
      message: 'Coup théorique d’ouverture.',
      fixSan,
      fixUci,
      spokenText: `${move.san} : coup théorique.`,
    }
  }

  if (fixSan && bestMoveUci && bestMoveUci !== `${move.from}${move.to}${move.promotion ?? ''}`) {
    const msg = `À vérifier : ${fixSan} était plus précis que ${move.san}.`
    return {
      key,
      ply,
      moveLabel: moveNum,
      mood: 'thinking',
      tag: 'COACH',
      message: msg,
      fixSan,
      fixUci,
      spokenText: `${move.san} : ${msg}`,
    }
  }

  return {
    key,
    ply,
    moveLabel: moveNum,
    mood: 'happy',
    tag: 'BON COUP',
    message: 'Coup cohérent.',
    fixSan: null,
    fixUci: null,
    spokenText: `${move.san} : coup cohérent.`,
  }
}

function parsePgnSafely(pgn: string): { positions: string[]; moves: Move[] } {
  const fallback = { positions: [new Chess().fen()], moves: [] as Move[] }
  if (!pgn || !pgn.trim()) return fallback

  const game = new Chess()
  const tryLoad = (input: string) => {
    game.reset()
    game.loadPgn(input, { strict: false })
    const verboseMoves = game.history({ verbose: true })
    const replay = new Chess()
    const pos = [replay.fen()]
    for (const m of verboseMoves) {
      replay.move(m)
      pos.push(replay.fen())
    }
    return { positions: pos, moves: verboseMoves }
  }

  try {
    return tryLoad(pgn)
  } catch {
    try {
      const stripped = pgn
        .replace(/\{[^}]*\}/g, ' ')
        .replace(/\([^)]*\)/g, ' ')
        .replace(/;[^\n]*/g, ' ')
      return tryLoad(stripped)
    } catch {
      return fallback
    }
  }
}

function extractPgnElo(pgn: string, side: 'White' | 'Black'): number | null {
  const match = pgn.match(new RegExp(`\\[${side}Elo\\s+"(\\d{3,4})"\\]`, 'i'))
  if (!match) return null
  const val = Number(match[1])
  return Number.isFinite(val) ? val : null
}

function computeStrictAccuracy(analyzedMoves: AnalyzedMove[], side: 'w' | 'b'): number {
  const sideMoves = analyzedMoves.filter((_, idx) => (side === 'w' ? idx % 2 === 0 : idx % 2 === 1))
  if (sideMoves.length === 0) return computeAccuracy(analyzedMoves, side) ?? 70

  const rmsLoss = Math.sqrt(
    sideMoves.reduce((acc, m) => acc + m.winLoss * m.winLoss, 0) / sideMoves.length
  )
  const raw = 103.1668 * Math.exp(-0.04354 * rmsLoss) - 3.1669
  return Math.max(12, Math.min(98.5, raw))
}

function computeSideRecap(
  analyzedMoves: AnalyzedMove[],
  side: 'w' | 'b',
  baseElo: number | null,
  opponentBaseElo: number | null
): SideRecapStats {
  const sideMoves = analyzedMoves.filter((_, idx) => (side === 'w' ? idx % 2 === 0 : idx % 2 === 1))
  let brilliant = 0
  let great = 0
  let good = 0
  let inaccuracy = 0
  let mistake = 0
  let blunder = 0

  for (const m of sideMoves) {
    const g = String(m.grade)
    if (g === 'brilliant') brilliant++
    else if (g === 'great' || g === 'best' || g === 'excellent') great++
    else if (g === 'inaccuracy') inaccuracy++
    else if (g === 'mistake') mistake++
    else if (g === 'blunder') blunder++
    else good++
  }

  const accuracy = computeStrictAccuracy(analyzedMoves, side)
  const anchorElo = baseElo ?? opponentBaseElo ?? 1200

  const perfDelta =
    (accuracy - 72) * 9.5 +
    brilliant * 18 -
    inaccuracy * 8 -
    mistake * 22 -
    blunder * 42

  const clampedDelta = Math.max(-350, Math.min(350, perfDelta))
  const estimatedElo = Math.round(
    baseElo !== null
      ? anchorElo + clampedDelta * 0.65
      : Math.max(500, Math.min(2800, 1150 + clampedDelta))
  )

  return {
    accuracy,
    brilliant,
    great,
    good,
    inaccuracy,
    mistake,
    blunder,
    estimatedElo,
  }
}

function normalizeEvalForWhite(
  ev: EngineEval | null,
  _turn: 'w' | 'b'
): { whiteShare: number; label: string } {
  if (!ev) {
    return { whiteShare: 0.5, label: '—' }
  }

  if (typeof ev.mate === 'number') {
    const whiteWins = ev.mate > 0 // déjà du point de vue des Blancs
    return {
      whiteShare: whiteWins ? 0.98 : 0.02,
      label: `M${Math.abs(ev.mate)}`,
    }
  }

  if (typeof ev.cp === 'number' && Number.isFinite(ev.cp)) {
    const signedCp = ev.cp // déjà du point de vue des Blancs
    const winPct = 50 + 50 * (2 / (1 + Math.exp(-0.00368 * signedCp)) - 1)
    const pawns = signedCp / 100
    return {
      whiteShare: Math.max(0.03, Math.min(0.97, winPct / 100)),
      label: `${pawns >= 0 ? '+' : ''}${pawns.toFixed(1)}`,
    }
  }

  if (typeof ev.winPercent === 'number' && Number.isFinite(ev.winPercent)) {
    const pct = Math.max(3, Math.min(97, ev.winPercent))
    return {
      whiteShare: pct / 100,
      label: `${pct.toFixed(0)}%`,
    }
  }

  return { whiteShare: 0.5, label: '—' }
}

interface EvalBarProps {
  heightPx: number
  whiteShare: number
  label: string
}

function EvalBar({ heightPx, whiteShare, label }: EvalBarProps) {
  const clamped = Math.max(0.03, Math.min(0.97, whiteShare))
  const whitePct = clamped * 100
  const blackPct = 100 - whitePct
  const h = Math.max(280, heightPx)

  return (
    <div
      data-testid="eval-bar"
      style={{ height: `${h}px` }}
      className="relative w-8 shrink-0 rounded-lg overflow-hidden border border-amber-700/50 bg-[#14110E] flex flex-col select-none"
      title={`Évaluation : ${label} (Blanc ${whitePct.toFixed(0)}%)`}
    >
      <div
        style={{ height: `${blackPct}%` }}
        className="w-full bg-[#14110E] transition-[height] duration-150"
      />
      <div
        style={{ height: `${whitePct}%` }}
        className="w-full bg-[#F4EFE6] transition-[height] duration-150"
      />
      <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 border-t border-dashed border-[#D9822B]/70" />
      <span
        className={`pointer-events-none absolute inset-x-0 top-1.5 text-center text-[10px] font-mono font-bold ${
          clamped > 0.65 ? 'text-[#14110E]' : 'text-[#F4EFE6]'
        }`}
      >
        {label}
      </span>
    </div>
  )
}

const evalCache = new Map<string, { eval: EngineEval; bestMove: string | null }>()
const pvCache = new Map<string, string[]>()

export default function App() {
  const [view, setView] = useState<AppView>('home')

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

  const [recapByGameId, setRecapByGameId] = useState<Record<string, GameRecapSummary>>({})
  const [summarizingGameId, setSummarizingGameId] = useState<string | null>(null)

  const [donationAmount, setDonationAmount] = useState<number>(5)
  const [copiedInfo, setCopiedInfo] = useState(false)

  const [pgn, setPgn] = useState(SAMPLE_PGN)
  const [sourceGameLabel, setSourceGameLabel] = useState<string>('Partie locale')
  const [ply, setPly] = useState(0)
  const [boardOrientation, setBoardOrientation] = useState<'white' | 'black'>('white')
  const [sandboxFen, setSandboxFen] = useState<string | null>(null)
  const [sandboxHistory, setSandboxHistory] = useState<string[]>([])
  const [coachId, setCoachId] = useState<CoachId>('soavina')
  const [voiceEnabled, setVoiceEnabled] = useState(true)
  const [book, setBook] = useState<OpeningBook>({})
  useEffect(() => {
    fetch('/openings.json')
      .then((r) => (r.ok ? r.json() : {}))
      .then(setBook)
      .catch(() => {})
  }, [])
  const [showThreats, setShowThreats] = useState(true)
  const [showPieceColors, setShowPieceColors] = useState(true)
  const [showProposals, setShowProposals] = useState(true)
  const [depth, setDepth] = useState<(typeof DEPTHS)[number]>(14)
  const [engineEval, setEngineEval] = useState<EngineEval | null>(null)
  const [bestMove, setBestMove] = useState<string | null>(null)
  const [pvCandidates, setPvCandidates] = useState<string[]>([])

  const [coachFeed, setCoachFeed] = useState<CoachLogEntry[]>([])

  const [analysis, setAnalysis] = useState<AnalyzedMove[]>([])
  const [analyzing, setAnalyzing] = useState(false)
  const [analysisPhase, setAnalysisPhase] = useState<AnalysisPhase>('idle')
  const [progress, setProgress] = useState({ current: 0, total: 0 })

  const [mistakeSideFilter, setMistakeSideFilter] = useState<SideFilter>('all')
  const [hideMasteredDrills, setHideMasteredDrills] = useState(true)
  const [masteredDrillIds, setMasteredDrillIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('analizygasy_mastered_drills')
      return raw ? (JSON.parse(raw) as string[]) : []
    } catch {
      return []
    }
  })
  const [activeDrillId, setActiveDrillId] = useState<string | null>(null)
  const [drillFen, setDrillFen] = useState<string | null>(null)
  const [drillFeedback, setDrillFeedback] = useState<string | null>(null)
  const [drillSolvedBadge, setDrillSolvedBadge] = useState<{
    square: Square
    badge: GradeBadge
  } | null>(null)

  const cancelBox = React.useRef<{ cancelled: boolean }>({ cancelled: false })
  const engineBox = React.useRef<{ engine: StockfishEngine | null }>({ engine: null })
  const reqBox = React.useRef<{ id: number }>({ id: 0 })
  const boardBox = React.useRef<HTMLDivElement | null>(null)
  const lastSpokenBox = React.useRef<{ text: string }>({ text: '' })

  const [boardHeight, setBoardHeight] = useState<number>(460)

  const { positions, moves } = useMemo(() => parsePgnSafely(pgn), [pgn])

  const safePly = Math.min(ply, Math.max(0, positions.length - 1))
  const rawBaseFen = positions[safePly] ?? new Chess().fen()
  const baseFen = useMemo(() => {
    try {
      new Chess(rawBaseFen)
      return rawBaseFen
    } catch {
      return new Chess().fen()
    }
  }, [rawBaseFen])

  const currentFen = sandboxFen ?? baseFen
  const currentTurn: 'w' | 'b' = currentFen.split(' ')[1] === 'b' ? 'b' : 'w'
  const isExploring = sandboxFen !== null

  const mistakeDrills = useMemo<MistakeDrill[]>(() => {
    const list: MistakeDrill[] = []
    for (let i = 0; i < analysis.length; i++) {
      const item = analysis[i]
      const g = String(item.grade)
      const isBlunderOrMistake =
        g === 'blunder' || g === 'mistake' || item.winLoss >= 12
      if (!isBlunderOrMistake) continue
      const side: 'w' | 'b' = i % 2 === 0 ? 'w' : 'b'
      if (mistakeSideFilter !== 'all' && side !== mistakeSideFilter) continue
      list.push({
        id: `${sourceGameLabel}-ply-${item.ply}-${item.uci}`,
        ply: item.ply,
        side,
        fenBefore: item.fenBefore,
        playedSan: item.san,
        playedUci: item.uci,
        bestUci: item.bestMoveUci,
        bestSan: item.bestMoveUci ? uciToSan(item.fenBefore, item.bestMoveUci) : null,
        winLoss: item.winLoss,
        grade: g,
      })
    }
    return list
  }, [analysis, mistakeSideFilter, sourceGameLabel])

  const visibleDrills = useMemo(() => {
    if (!hideMasteredDrills) return mistakeDrills
    return mistakeDrills.filter((d) => !masteredDrillIds.includes(d.id))
  }, [mistakeDrills, hideMasteredDrills, masteredDrillIds])

  const activeDrill = useMemo(
    () =>
      visibleDrills.find((d) => d.id === activeDrillId) ??
      mistakeDrills.find((d) => d.id === activeDrillId) ??
      visibleDrills[0] ??
      null,
    [visibleDrills, mistakeDrills, activeDrillId]
  )

  useEffect(() => {
    if (view !== 'learn') return
    if (!activeDrill) {
      setDrillFen(null)
      setDrillFeedback(null)
      setDrillSolvedBadge(null)
      return
    }
    setDrillFen(activeDrill.fenBefore)
    setBoardOrientation(activeDrill.side === 'w' ? 'white' : 'black')
    setDrillFeedback(null)
    setDrillSolvedBadge(null)
  }, [view, activeDrill?.id])

  const markDrillMastered = (drillId: string) => {
    setMasteredDrillIds((prev) => {
      if (prev.includes(drillId)) return prev
      const next = [...prev, drillId]
      localStorage.setItem('analizygasy_mastered_drills', JSON.stringify(next))
      return next
    })
  }

  useEffect(() => {
    if (view !== 'analyze') return
    const el = boardBox.current
    if (!el) return

    const measure = () => {
      const rect = el.getBoundingClientRect()
      if (rect.height > 100) {
        const rounded = Math.round(rect.height)
        setBoardHeight((prev) => (Math.abs(prev - rounded) > 2 ? rounded : prev))
      }
    }

    const raf = window.requestAnimationFrame(measure)
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    observer?.observe(el)

    return () => {
      window.cancelAnimationFrame(raf)
      observer?.disconnect()
    }
  }, [view])

  const appendMoveFeed = (targetPly: number) => {
    if (targetPly <= 0 || targetPly > moves.length) return
    const move = moves[targetPly - 1]
    const fenBefore = positions[targetPly - 1]
    const analyzed = analysis[targetPly - 1] ?? null
    const entry = buildMoveEntry({
      key: `ply-${targetPly}-${move.san}`,
      ply: targetPly,
      fenBefore,
      move,
      analyzed,
      bestMoveUci: bestMove,
      proposals: [],
    })
    setCoachFeed((prev) => {
      const idx = prev.findIndex((e) => e.ply === targetPly)
      if (idx === -1) return [entry, ...prev].slice(0, 60)
      const next = [...prev]
      next[idx] = entry
      return next
    })
  }

  const goToPly = (nextPly: number) => {
    const clamped = Math.max(0, Math.min(moves.length, nextPly))
    setSandboxFen(null)
    setSandboxHistory([])
    setPly(clamped)
    appendMoveFeed(clamped)
  }

  const flipBoard = () => {
    setBoardOrientation((prev) => (prev === 'white' ? 'black' : 'white'))
  }

  const navBox = React.useRef({
    view,
    analyzing,
    safePly,
    movesLength: moves.length,
    goToPly,
  })
  navBox.current = {
    view,
    analyzing,
    safePly,
    movesLength: moves.length,
    goToPly,
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      const nav = navBox.current
      if (nav.view !== 'analyze' || nav.analyzing) return
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault()
        nav.goToPly(nav.safePly - 1)
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault()
        nav.goToPly(nav.safePly + 1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const handlePieceDrop = ({
    sourceSquare,
    targetSquare,
  }: {
    sourceSquare: string
    targetSquare: string | null
  }) => {
    if (!targetSquare || analyzing) return false
    const fenBefore = currentFen
    const game = new Chess(fenBefore)
    const move = game.move({ from: sourceSquare, to: targetSquare, promotion: 'q' })
    if (!move) return false

    const nextHistory = [...sandboxHistory, move.san]
    setSandboxFen(game.fen())
    setSandboxHistory(nextHistory)

    const entry = buildMoveEntry({
      key: `sandbox-${safePly}-${nextHistory.length}-${move.san}`,
      ply: safePly + nextHistory.length,
      fenBefore,
      move,
      analyzed: null,
      bestMoveUci: bestMove,
      proposals: [],
    })
    setCoachFeed((prev) => [entry, ...prev].slice(0, 60))
    return true
  }

  const handleDrillPieceDrop = ({
    sourceSquare,
    targetSquare,
  }: {
    sourceSquare: string
    targetSquare: string | null
  }) => {
    if (!targetSquare || !activeDrill || !drillFen) return false
    const game = new Chess(drillFen)
    const move = game.move({ from: sourceSquare, to: targetSquare, promotion: 'q' })
    if (!move) return false

    const playedUci = `${move.from}${move.to}${move.promotion ?? ''}`
    const isBest =
      (activeDrill.bestUci && playedUci.startsWith(activeDrill.bestUci.slice(0, 4))) ||
      (!activeDrill.bestUci && playedUci !== activeDrill.playedUci.slice(0, 4))

    setDrillFen(game.fen())
    if (isBest) {
      markDrillMastered(activeDrill.id)
      setDrillSolvedBadge({
        square: move.to,
        badge: getGradeBadge('great'),
      })
      setDrillFeedback(
        `Bravo ! ${move.san} corrige la gaffe ${activeDrill.playedSan} (coup ${Math.ceil(activeDrill.ply / 2)}).`
      )
    } else {
      setDrillSolvedBadge({
        square: move.to,
        badge: getGradeBadge('inaccuracy'),
      })
      setDrillFeedback(
        `${move.san} n'est pas la correction optimale${activeDrill.bestSan ? ` (vise ${activeDrill.bestSan})` : ''}. Clique sur « Réessayer ».`
      )
    }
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
    engineBox.current.engine = engine
    return () => {
      engine.terminate()
      engineBox.current.engine = null
    }
  }, [])

  useEffect(() => {
    if (view !== 'analyze' || analyzing) return
    const reqId = ++reqBox.current.id
    const cacheKey = `${currentFen}|${depth}`
    const cached = evalCache.get(cacheKey)
    const cachedPv = pvCache.get(cacheKey)

    if (cached) {
      setEngineEval(cached.eval)
      setBestMove(cached.bestMove)
    }
    if (cachedPv) {
      setPvCandidates(cachedPv)
    }

    const targetKey = currentFen.split(' ').slice(0, 2).join(' ')
    const delay = cached ? 40 : 180
    let pvTimer: number | null = null

    const timer = window.setTimeout(() => {
      if (reqBox.current.id !== reqId) return
      let latestEval: EngineEval | null = cached?.eval ?? null
      let latestBest: string | null = cached?.bestMove ?? null

      engineBox.current.engine?.evaluate(currentFen, depth, (ev) => {
        if (reqBox.current.id !== reqId) return
        if (ev.fen) {
          const evKey = ev.fen.split(' ').slice(0, 2).join(' ')
          if (evKey !== targetKey) return
        }
        if (ev.bestMove !== undefined) {
          latestBest = ev.bestMove ?? null
          setBestMove(latestBest)
        }
        if (
          ev.cp !== undefined ||
          ev.mate !== undefined ||
          ev.winPercent !== undefined
        ) {
          latestEval = ev
          setEngineEval(ev)
        }
        if (latestEval) {
          evalCache.set(cacheKey, { eval: latestEval, bestMove: latestBest })
        }
      })

      if (!cachedPv && showProposals) {
        pvTimer = window.setTimeout(() => {
          if (reqBox.current.id !== reqId) return
          engineBox.current.engine
            ?.evaluateTopMoves(currentFen, Math.min(depth, 12), 2)
            .then((list) => {
              if (reqBox.current.id !== reqId) return
              const ucis = list.length >= 2 ? list.map((x) => x.uci).filter(Boolean) : []
              pvCache.set(cacheKey, ucis)
              setPvCandidates(ucis)
            })
            .catch(() => {
              if (reqBox.current.id === reqId) setPvCandidates([])
            })
        }, 380)
      }
    }, delay)

    return () => {
      window.clearTimeout(timer)
      if (pvTimer !== null) window.clearTimeout(pvTimer)
    }
  }, [currentFen, depth, analyzing, view, showProposals])

  const runAnalysisOnPgn = async (
    targetPgn: string,
    options?: {
      jumpToFirstMistake?: boolean
      openLearnAfter?: boolean
      sideFilter?: SideFilter
    }
  ) => {
    const engine = engineBox.current.engine
    const { positions: gPos, moves: gMoves } = parsePgnSafely(targetPgn)
    if (!engine || gMoves.length === 0) return

    const activeFilter = options?.sideFilter ?? mistakeSideFilter
    cancelBox.current.cancelled = false
    setAnalyzing(true)
    setAnalysisPhase('running')
    setAnalysis([])
    setProgress({ current: 0, total: gMoves.length })

    const evalDepth = Math.max(12, Math.min(depth, 16))
    const results: AnalyzedMove[] = []
    const feed: CoachLogEntry[] = []
    const prevRaw = await engine.evaluateOnce(gPos[0], evalDepth)
    let prevWin = evalToWhiteWinPercent(prevRaw, gPos[0])
    let prevBest = prevRaw.bestMove ?? null
    let firstMistakePly: number | null = null

    for (let i = 0; i < gMoves.length; i++) {
      if (cancelBox.current.cancelled) break
      const move = gMoves[i]
      const fenBefore = gPos[i]
      const fenAfter = gPos[i + 1]
      const uci = `${move.from}${move.to}${move.promotion ?? ''}`

      const nextRaw = await engine.evaluateOnce(fenAfter, evalDepth)
      const nextWin = evalToWhiteWinPercent(nextRaw, fenAfter)
      const isWhite = i % 2 === 0
      const winLoss = Math.max(0, isWhite ? prevWin - nextWin : nextWin - prevWin)

      const grade = classifyStrictMove({
        winLoss,
        isEngineBest: prevBest === uci,
        move,
        fenBefore,
        ply: i + 1,
      })

      const side: 'w' | 'b' = isWhite ? 'w' : 'b'
      const isTargetMistake =
        (String(grade) === 'blunder' || String(grade) === 'mistake' || winLoss >= 12) &&
        (activeFilter === 'all' || activeFilter === side)
      if (firstMistakePly === null && isTargetMistake) {
        firstMistakePly = i + 1
      }

      const analyzedMove: AnalyzedMove = {
        ply: i + 1,
        san: move.san,
        uci,
        fenBefore,
        fenAfter,
        winBefore: prevWin,
        winAfter: nextWin,
        winLoss,
        grade,
        bestMoveUci: prevBest,
        cpAfter: nextRaw.cp,
        mateAfter: nextRaw.mate,
      }
      results.push(analyzedMove)
      feed.unshift(
        buildMoveEntry({
          key: `ply-${i + 1}-${move.san}`,
          ply: i + 1,
          fenBefore,
          move,
          analyzed: analyzedMove,
          bestMoveUci: prevBest,
          proposals: [],
        })
      )

      prevWin = nextWin
      prevBest = nextRaw.bestMove ?? null
      if ((i + 1) % 3 === 0 || i === gMoves.length - 1) {
        setAnalysis([...results])
        setCoachFeed(feed.slice(0, 60))
        setProgress({ current: i + 1, total: gMoves.length })
      }
    }

    setAnalyzing(false)
    setAnalysisPhase('done')

    if (options?.openLearnAfter) {
      setView('learn')
      return
    }
    if (options?.jumpToFirstMistake && firstMistakePly !== null) {
      setPly(firstMistakePly)
    }
  }

  const summarizeImportedGame = async (game: ImportedGameItem) => {
    if (recapByGameId[game.id] || summarizingGameId) return
    const engine = engineBox.current.engine
    const gamePgn = game.pgn || SAMPLE_PGN
    const { positions: gPos, moves: gMoves } = parsePgnSafely(gamePgn)
    if (!engine || gMoves.length === 0) return

    setSummarizingGameId(game.id)
    try {
      const sampleLimit = Math.min(gMoves.length, 60)
      const strictDepth = 11
      const results: AnalyzedMove[] = []
      const prevRaw = await engine.evaluateOnce(gPos[0], strictDepth)
      let prevWin = evalToWhiteWinPercent(prevRaw, gPos[0])
      let prevBest = prevRaw.bestMove ?? null

      for (let i = 0; i < sampleLimit; i++) {
        const move = gMoves[i]
        const fenBefore = gPos[i]
        const fenAfter = gPos[i + 1]
        const uci = `${move.from}${move.to}${move.promotion ?? ''}`
        const nextRaw = await engine.evaluateOnce(fenAfter, strictDepth)
        const nextWin = evalToWhiteWinPercent(nextRaw, fenAfter)
        const isWhite = i % 2 === 0
        const winLoss = Math.max(0, isWhite ? prevWin - nextWin : nextWin - prevWin)

        const grade = classifyStrictMove({
          winLoss,
          isEngineBest: prevBest === uci,
          move,
          fenBefore,
          ply: i + 1,
        })

        results.push({
          ply: i + 1,
          san: move.san,
          uci,
          fenBefore,
          fenAfter,
          winBefore: prevWin,
          winAfter: nextWin,
          winLoss,
          grade,
          bestMoveUci: prevBest,
          cpAfter: nextRaw.cp,
          mateAfter: nextRaw.mate,
        })
        prevWin = nextWin
        prevBest = nextRaw.bestMove ?? null
      }

      const whiteElo = extractPgnElo(gamePgn, 'White')
      const blackElo = extractPgnElo(gamePgn, 'Black')
      const white = computeSideRecap(results, 'w', whiteElo, blackElo)
      const black = computeSideRecap(results, 'b', blackElo, whiteElo)

      setRecapByGameId((prev) => ({
        ...prev,
        [game.id]: { white, black, moves: results },
      }))
    } finally {
      setSummarizingGameId(null)
    }
  }

  const loadFile = (file: File) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        cancelBox.current.cancelled = true
        evalCache.clear()
        pvCache.clear()
        hangCache.clear()
        suggestionsCache.clear()
        setAnalyzing(false)
        setAnalysisPhase('idle')
        setSourceGameLabel(file.name)
        setPgn(reader.result)
        setPly(0)
        setEngineEval(null)
        setAnalysis([])
        setCoachFeed([])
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

  const handleSelectGameForAnalysis = (
    game: ImportedGameItem,
    options?: { autoAnalyzeMistakes?: boolean; openLearnAfter?: boolean }
  ) => {
    cancelBox.current.cancelled = true
    evalCache.clear()
    pvCache.clear()
    hangCache.clear()
    suggestionsCache.clear()
    setAnalyzing(false)
    setAnalysisPhase('idle')
    const nextPgn = game.pgn || SAMPLE_PGN
    setSourceGameLabel(`${game.white} vs ${game.black} (${game.dateLabel})`)
    setPgn(nextPgn)
    setPly(0)
    const cachedRecap = recapByGameId[game.id]
    setAnalysis(cachedRecap ? cachedRecap.moves : [])
    setCoachFeed([])
    setEngineEval(null)
    setBestMove(null)
    setPvCandidates([])
    setSandboxFen(null)
    setSandboxHistory([])
    setView('analyze')

    if (options?.autoAnalyzeMistakes) {
      window.setTimeout(() => {
        runAnalysisOnPgn(nextPgn, {
          jumpToFirstMistake: true,
          openLearnAfter: options.openLearnAfter,
        })
      }, 100)
    }
  }

  const whiteAcc = analysis.length > 0 ? computeStrictAccuracy(analysis, 'w') : null
  const blackAcc = analysis.length > 0 ? computeStrictAccuracy(analysis, 'b') : null

  const exportAnnotatedPgn = () => {
    if (moves.length === 0) return
    const content = buildAnnotatedPgn(
      pgn,
      moves.map((m) => m.san),
      analysis,
      whiteAcc ?? 0,
      blackAcc ?? 0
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

  const activeBoardBadge = useMemo<GradeBadge | null>(() => {
    if (!currentMoveObj || safePly === 0 || isExploring) return null
    if (currentAnalyzed) {
      return getGradeBadge(String(currentAnalyzed.grade), safePly, currentAnalyzed.winLoss)
    }
    if (safePly <= 8) {
      return getGradeBadge('book', safePly, 0)
    }
    return null
  }, [currentMoveObj, safePly, isExploring, currentAnalyzed])

  const { whiteShare: evalWhiteShare, label: evalLabel } = useMemo(() => {
    if (currentAnalyzed) {
      const share = Number.isFinite(currentAnalyzed.winAfter)
        ? Math.max(0.03, Math.min(0.97, currentAnalyzed.winAfter / 100))
        : 0.5
      if (currentAnalyzed.mateAfter !== null) {
        return { whiteShare: share, label: `M${Math.abs(currentAnalyzed.mateAfter)}` }
      }
      if (currentAnalyzed.cpAfter !== null) {
        const p = currentAnalyzed.cpAfter / 100
        return { whiteShare: share, label: `${p >= 0 ? '+' : ''}${p.toFixed(1)}` }
      }
    }
    return normalizeEvalForWhite(engineEval, currentTurn)
  }, [currentAnalyzed, engineEval, currentTurn])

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
  const baseCoachBubble = useMemo(
    () =>
      buildCoachBubble({
        coachId,
        move: currentAnalyzed,
        currentFen,
        fenBeforeMove,
        playedSan,
        playedUci,
        engineBestUci: bestMove,
        isExploring,
        sandboxHistory,
      }),
    [
      coachId,
      currentAnalyzed,
      currentFen,
      fenBeforeMove,
      playedSan,
      playedUci,
      bestMove,
      isExploring,
      sandboxHistory,
    ]
  )

  const currentEntry = useMemo<CoachLogEntry | null>(() => {
    if (!currentMoveObj || safePly === 0) return null
    const entry = buildMoveEntry({
      key: `ply-${safePly}-${currentMoveObj.san}`,
      ply: safePly,
      fenBefore: fenBeforeMove,
      move: currentMoveObj,
      analyzed: currentAnalyzed,
      bestMoveUci: bestMove,
      proposals: topTwoProposals,
    })
    const name = openingName(book, positions[safePly])
    const intro = name ? `C’est ${name}. ` : ''
    let text: string
    if (currentAnalyzed) {
      const bad = ['inaccuracy', 'mistake', 'blunder'].includes(String(currentAnalyzed.grade))
      const detail = explainMove(currentAnalyzed, analysis[safePly]?.bestMoveUci ?? null)
      text = name && !bad ? `${currentMoveObj.san} : ${intro}` : intro + detail
    } else {
      const uci = `${currentMoveObj.from}${currentMoveObj.to}${currentMoveObj.promotion ?? ''}`
      const what = ideas(fenBeforeMove, uci, safePly)
      text = `${currentMoveObj.san}. ${intro}${what.length ? `Ce coup ${what.join(' et ')}.` : name ? '' : entry.message}`
    }
    return { ...entry, message: text, spokenText: text }
  }, [safePly, currentMoveObj, fenBeforeMove, currentAnalyzed, analysis, bestMove, topTwoProposals, book, positions])

  const avatarMood = useMemo(
    () => toCoachMood(currentEntry?.mood ?? 'thinking', baseCoachBubble.mood),
    [currentEntry?.mood, baseCoachBubble.mood]
  )

  const speakDialogue = (text: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
    window.speechSynthesis.cancel()
    const utter = new SpeechSynthesisUtterance(toSpeech(text))
    utter.lang = 'fr-FR'
    utter.rate = 1.05
    window.speechSynthesis.speak(utter)
  }

  useEffect(() => {
    if (!voiceEnabled || view !== 'analyze' || analyzing) return
    const text = currentEntry?.spokenText ?? ''
    if (!text || lastSpokenBox.current.text === text) return

    const timer = window.setTimeout(() => {
      if (lastSpokenBox.current.text === text) return
      lastSpokenBox.current.text = text
      speakDialogue(text)
    }, 350)

    return () => window.clearTimeout(timer)
  }, [voiceEnabled, view, analyzing, currentEntry?.spokenText])

  const graphPoints = useMemo(() => {
    if (analysis.length === 0) return ''
    const series = [analysis[0].winBefore, ...analysis.map((m) => m.winAfter)]
    const step = 300 / Math.max(1, series.length - 1)
    return series
      .map((w, idx) => `${(idx * step).toFixed(1)},${(100 - w).toFixed(1)}`)
      .join(' ')
  }, [analysis])

  const copyDonationInfo = async () => {
    const info = `AnalizyGasy — Don ${donationAmount} € (Lichess: ${lichessUser || '—'}, Chess.com: ${chessComUser || '—'})`
    try {
      await navigator.clipboard.writeText(info)
      setCopiedInfo(true)
      window.setTimeout(() => setCopiedInfo(false), 2000)
    } catch {
      setCopiedInfo(false)
    }
  }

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
            onClick={() => setView('learn')}
            className={`px-3 py-1.5 rounded-lg text-xs border transition ${
              view === 'learn'
                ? 'bg-amber-400 border-amber-400 text-[#14110E] font-semibold'
                : 'bg-[#1D1814] border-amber-700/45 text-[#F4EFE6]/85 hover:border-amber-400'
            }`}
          >
            Apprendre de ses erreurs ({mistakeDrills.length})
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
                  Analyse locale Stockfish 19 WASM, ciblage des gaffes pendant la partie Lichess/Chess.com, puis atelier « Apprendre de ses erreurs ».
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
              onClick={() => setView('connect')}
              className="bg-[#1D1814] border border-sky-500/50 hover:border-sky-300 rounded-2xl p-6 text-left flex flex-col justify-between gap-4 transition"
            >
              <div className="flex flex-col gap-2">
                <span className="text-xs font-mono px-2.5 py-0.5 rounded bg-sky-500/20 text-sky-200 w-fit">
                  01 • RELIER LE COMPTE
                </span>
                <h3 className="text-xl font-bold">Lichess &amp; Chess.com</h3>
                <p className="text-xs text-[#F4EFE6]/75 leading-relaxed">
                  Importe tes parties et lance l’analyse des gaffes en direct.
                </p>
              </div>
              <span className="text-sm font-semibold text-sky-300">Importer une partie →</span>
            </button>

            <button
              type="button"
              onClick={() => setView('analyze')}
              className="bg-[#1D1814] border border-[#2D8A56]/60 hover:border-[#6EE7B7] rounded-2xl p-6 text-left flex flex-col justify-between gap-4 transition"
            >
              <div className="flex flex-col gap-2">
                <span className="text-xs font-mono px-2.5 py-0.5 rounded bg-[#2D8A56]/25 text-[#6EE7B7] w-fit">
                  02 • ANALYSER
                </span>
                <h3 className="text-xl font-bold">Pendant l’analyse</h3>
                <p className="text-xs text-[#F4EFE6]/75 leading-relaxed">
                  Suis la progression coup par coup, les gaffes détectées et les propositions du coach.
                </p>
              </div>
              <span className="text-sm font-semibold text-[#6EE7B7]">Ouvrir l’analyseur →</span>
            </button>

            <button
              type="button"
              onClick={() => setView('learn')}
              className="bg-[#1D1814] border border-amber-400/60 hover:border-amber-200 rounded-2xl p-6 text-left flex flex-col justify-between gap-4 transition"
            >
              <div className="flex flex-col gap-2">
                <span className="text-xs font-mono px-2.5 py-0.5 rounded bg-amber-400/20 text-amber-200 w-fit">
                  03 • APRÈS L’ANALYSE
                </span>
                <h3 className="text-xl font-bold">Apprendre de ses erreurs</h3>
                <p className="text-xs text-[#F4EFE6]/75 leading-relaxed">
                  Rejoue les positions avant gaffe et valide la correction sur l’échiquier.
                </p>
              </div>
              <span className="text-sm font-semibold text-amber-200">Lancer l’atelier →</span>
            </button>
          </div>
        </section>
      )}

      {view === 'learn' && (
        <section className="w-full max-w-[1000px] bg-[#1D1814] border border-amber-700/45 rounded-2xl p-6 flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-700/35 pb-4">
            <div>
              <h2 className="text-xl font-bold text-amber-200">Apprendre de ses erreurs</h2>
              <p className="text-xs text-[#F4EFE6]/70">
                Partie : <strong className="text-[#F4EFE6]">{sourceGameLabel}</strong> • Maîtrisées :{' '}
                <strong className="text-[#6EE7B7]">{masteredDrillIds.length}</strong>
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap text-xs">
              {(['all', 'w', 'b'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setMistakeSideFilter(s)}
                  className={`px-2.5 py-1.5 rounded-lg border transition ${
                    mistakeSideFilter === s
                      ? 'bg-[#D9822B] border-[#D9822B] text-[#14110E] font-semibold'
                      : 'bg-[#14110E] border-amber-700/45 text-[#F4EFE6]/80'
                  }`}
                >
                  {s === 'all' ? 'Tous' : s === 'w' ? 'Blancs' : 'Noirs'}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setHideMasteredDrills((v) => !v)}
                className={`px-2.5 py-1.5 rounded-lg border transition ${
                  hideMasteredDrills
                    ? 'bg-[#2D8A56]/25 border-[#2D8A56] text-[#6EE7B7]'
                    : 'bg-[#14110E] border-amber-700/45 text-[#F4EFE6]/70'
                }`}
              >
                {hideMasteredDrills ? 'Masquer maîtrisées' : 'Tout afficher'}
              </button>
              <button
                type="button"
                onClick={() => setView('analyze')}
                className="px-3 py-1.5 rounded-lg bg-[#14110E] border border-amber-700/45 hover:border-amber-400 text-amber-200"
              >
                ← Retour analyse
              </button>
            </div>
          </div>

          {!activeDrill ? (
            <div className="bg-[#14110E] border border-amber-700/35 rounded-xl p-6 text-center flex flex-col items-center gap-3">
              <p className="text-sm text-[#F4EFE6]/80">
                Aucune gaffe non maîtrisée pour cette partie. Choisis une partie Lichess/Chess.com et lance « Analyser gaffes ».
              </p>
              <button
                type="button"
                onClick={() => setView('connect')}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white"
              >
                Choisir une partie Lichess / Chess.com
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-6 items-start">
              <div className="flex flex-col items-center gap-3">
                <div className="relative w-full max-w-[480px] rounded-xl overflow-hidden shadow-2xl border-2 border-amber-700/45">
                  {drillSolvedBadge && (
                    <BoardMoveBadge
                      square={drillSolvedBadge.square}
                      orientation={boardOrientation}
                      badge={drillSolvedBadge.badge}
                    />
                  )}
                  <Chessboard
                    options={{
                      position: drillFen ?? activeDrill.fenBefore,
                      boardOrientation,
                      allowDragging: true,
                      onPieceDrop: handleDrillPieceDrop,
                    }}
                  />
                </div>

                {drillFeedback && (
                  <div className="w-full max-w-[480px] bg-[#14110E] border border-amber-500/50 rounded-xl p-3 text-xs text-amber-100">
                    {drillFeedback}
                  </div>
                )}

                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => {
                      setDrillFen(activeDrill.fenBefore)
                      setDrillFeedback(null)
                      setDrillSolvedBadge(null)
                    }}
                    className="px-3 py-1.5 rounded-lg bg-[#14110E] border border-amber-700/45 text-xs hover:border-amber-400"
                  >
                    Réessayer
                  </button>
                  {activeDrill.bestUci && (
                    <button
                      type="button"
                      onClick={() => {
                        const g = new Chess(activeDrill.fenBefore)
                        const m = g.move({
                          from: activeDrill.bestUci!.slice(0, 2),
                          to: activeDrill.bestUci!.slice(2, 4),
                          promotion: 'q',
                        })
                        if (m) {
                          setDrillFen(g.fen())
                          setDrillSolvedBadge({
                            square: m.to,
                            badge: getGradeBadge('great'),
                          })
                          setDrillFeedback(`Correction : ${m.san}`)
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg bg-[#2D8A56] hover:bg-[#237045] text-white text-xs font-semibold"
                    >
                      Voir la correction
                    </button>
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-2 max-h-[460px] overflow-y-auto pr-1">
                {visibleDrills.map((d) => {
                  const isSelected = d.id === activeDrill.id
                  const isMastered = masteredDrillIds.includes(d.id)
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => setActiveDrillId(d.id)}
                      className={`text-left rounded-xl p-3 border text-xs flex flex-col gap-1 transition ${
                        isSelected
                          ? 'bg-[#222B24] border-[#2D8A56]'
                          : 'bg-[#14110E] border-amber-700/30 hover:border-amber-500'
                      }`}
                    >
                      <div className="flex items-center justify-between font-mono">
                        <span className="font-bold text-amber-200">
                          Coup {Math.ceil(d.ply / 2)} ({d.side === 'w' ? 'Blancs' : 'Noirs'}) •{' '}
                          {d.playedSan}
                        </span>
                        <span className="text-[10px] text-[#FCA5A5]">
                          -{d.winLoss.toFixed(0)}%
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[#F4EFE6]/70">
                        <span>{d.bestSan ? `Meilleur : ${d.bestSan}` : 'À corriger'}</span>
                        {isMastered && <span className="text-[#6EE7B7]">Maîtrisée</span>}
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {view === 'connect' && (
        <section className="w-full max-w-[820px] bg-[#1D1814] border border-amber-700/45 rounded-2xl p-6 flex flex-col gap-5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h2 className="text-xl font-bold">Relier le compte</h2>
              <p className="text-xs text-[#F4EFE6]/70">
                Choisis une partie Lichess ou Chess.com, lance l’analyse des gaffes, puis passe à « Apprendre de ses erreurs ».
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
            <div className="flex flex-col gap-3 pt-2 border-t border-amber-700/35">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-amber-200">
                  Parties trouvées ({importedGames.length}) —{' '}
                  {activePlatformTab === 'lichess' ? 'Lichess' : 'Chess.com'}
                </span>
                <span className="text-[#F4EFE6]/60">Récapitulatif strict (prof. 11, 60 demi-coups)</span>
              </div>

              <div className="max-h-[520px] overflow-y-auto flex flex-col gap-2.5 pr-1">
                {importedGames.map((game) => {
                  const recap = recapByGameId[game.id]
                  const isSummarizing = summarizingGameId === game.id
                  return (
                    <div
                      key={game.id}
                      className="w-full bg-[#14110E] border border-amber-700/35 rounded-xl p-3.5 flex flex-col gap-2.5"
                    >
                      <div className="flex items-center justify-between gap-3 flex-wrap">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#F4EFE6] truncate">
                            {game.white} <span className="text-amber-300/80">vs</span> {game.black}
                          </div>
                          <div className="text-[11px] text-[#F4EFE6]/60 font-mono">
                            {game.dateLabel} • {game.timeControl} • {game.resultLabel}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 flex-wrap">
                          <button
                            type="button"
                            disabled={Boolean(summarizingGameId)}
                            onClick={() => summarizeImportedGame(game)}
                            className="px-2.5 py-1 rounded-lg bg-[#1D1814] border border-amber-600/50 hover:border-amber-300 text-[11px] font-semibold text-amber-200 disabled:opacity-40 transition"
                          >
                            {recap
                              ? 'Récap prêt'
                              : isSummarizing
                                ? 'Résumé...'
                                : 'Récap Stockfish'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              handleSelectGameForAnalysis(game, {
                                autoAnalyzeMistakes: true,
                                openLearnAfter: true,
                              })
                            }
                            className="px-2.5 py-1 rounded-lg bg-[#C94A38] hover:bg-[#a93b2c] text-[11px] font-semibold text-white transition"
                          >
                            Analyser gaffes → Atelier
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              handleSelectGameForAnalysis(game, {
                                autoAnalyzeMistakes: true,
                              })
                            }
                            className="px-2.5 py-1 rounded-lg bg-[#2D8A56] hover:bg-[#237045] text-[11px] font-semibold text-white transition"
                          >
                            Analyser →
                          </button>
                        </div>
                      </div>

                      {recap && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-amber-700/25 text-[11px]">
                          {(
                            [
                              { label: 'Blancs', name: game.white, stats: recap.white },
                              { label: 'Noirs', name: game.black, stats: recap.black },
                            ] as const
                          ).map(({ label, name, stats }) => (
                            <div
                              key={label}
                              className="bg-[#1D1814] border border-amber-700/30 rounded-lg p-2.5 flex flex-col gap-1.5"
                            >
                              <div className="flex items-center justify-between font-semibold">
                                <span className="text-amber-200 truncate">
                                  {label} ({name})
                                </span>
                                <span className="font-mono text-[#6EE7B7]">
                                  {stats.accuracy.toFixed(1)}%
                                </span>
                              </div>
                              <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
                                <span className="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-200">
                                  Brillant {stats.brilliant}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-amber-400/20 text-amber-200">
                                  Excellent {stats.great}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-[#2D8A56]/25 text-[#6EE7B7]">
                                  Bon {stats.good}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-[#D9822B]/25 text-amber-200">
                                  Impréc. {stats.inaccuracy}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-orange-600/25 text-orange-200">
                                  Erreur {stats.mistake}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-[#C94A38]/25 text-[#FCA5A5]">
                                  Blunder {stats.blunder}
                                </span>
                              </div>
                              <div className="text-[10px] font-mono text-[#F4EFE6]/75">
                                Elo estimé Stockfish (après match) :{' '}
                                <strong className="text-amber-200">{stats.estimatedElo}</strong>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })}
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
                onClick={copyDonationInfo}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#C94A38] hover:bg-[#a93b2c] text-white transition"
              >
                {copiedInfo ? 'Référence copiée' : 'Copier la référence de don'}
              </button>
            </div>
          </div>
        </section>
      )}

      {view === 'analyze' && (
        <section className="w-full max-w-[1000px] flex flex-col gap-5">
          {analysisPhase === 'running' && (
            <div className="bg-[#1D1814] border border-amber-400/60 rounded-2xl p-4 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3 text-xs flex-wrap">
                <span className="font-semibold text-amber-200">
                  Analyse en cours — {sourceGameLabel} ({progress.current}/{progress.total} demi-coups)
                </span>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[#FCA5A5]">
                    Gaffes détectées : {mistakeDrills.length}
                  </span>
                  {mistakeDrills.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setView('learn')}
                      className="px-2.5 py-1 rounded-lg bg-amber-400 text-[#14110E] font-semibold"
                    >
                      Apprendre de ses erreurs
                    </button>
                  )}
                </div>
              </div>
              <div className="w-full h-2 rounded-full bg-[#14110E] overflow-hidden border border-amber-700/35">
                <div
                  style={{
                    width: `${progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0}%`,
                  }}
                  className="h-full bg-[#2D8A56] transition-all duration-150"
                />
              </div>
            </div>
          )}

          {analysisPhase === 'done' && (
            <div className="bg-[#1D1814] border border-[#2D8A56]/70 rounded-2xl p-4 flex items-center justify-between gap-3 flex-wrap">
              <div className="text-xs">
                <div className="font-bold text-[#6EE7B7]">Analyse terminée — {sourceGameLabel}</div>
                <div className="text-[#F4EFE6]/75">
                  {mistakeDrills.length} gaffe(s)/erreur(s) ciblée(s) prêtes pour l’entraînement.
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (mistakeDrills[0]) setActiveDrillId(mistakeDrills[0].id)
                  setView('learn')
                }}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-[#14110E] transition"
              >
                Apprendre de ses erreurs ({mistakeDrills.length}) →
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 bg-[#1D1814] border border-amber-700/45 rounded-2xl p-4">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => runAnalysisOnPgn(pgn)}
                disabled={analyzing || moves.length === 0}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-[#2D8A56] hover:bg-[#237045] disabled:opacity-40 transition"
              >
                {analyzing
                  ? `Analyse ${progress.current}/${progress.total}...`
                  : 'Analyser toute la partie'}
              </button>
              <button
                type="button"
                onClick={() => runAnalysisOnPgn(pgn, { jumpToFirstMistake: true })}
                disabled={analyzing || moves.length === 0}
                className="px-3 py-2 rounded-xl text-xs font-semibold bg-[#C94A38] hover:bg-[#a93b2c] disabled:opacity-40 transition"
              >
                Cibler les gaffes
              </button>
              <div className="flex items-center gap-1 bg-[#14110E] border border-amber-700/45 rounded-xl p-1 text-[11px]">
                {(['all', 'w', 'b'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setMistakeSideFilter(s)}
                    className={`px-2 py-1 rounded-lg transition ${
                      mistakeSideFilter === s
                        ? 'bg-[#D9822B] text-[#14110E] font-semibold'
                        : 'text-[#F4EFE6]/75'
                    }`}
                  >
                    {s === 'all' ? 'Tous' : s === 'w' ? 'Blancs' : 'Noirs'}
                  </button>
                ))}
              </div>
              {analyzing && (
                <button
                  type="button"
                  onClick={() => {
                    cancelBox.current.cancelled = true
                  }}
                  className="px-3 py-2 rounded-xl text-xs font-semibold bg-[#14110E] border border-[#C94A38] text-[#FCA5A5] transition"
                >
                  Stop
                </button>
              )}
              <button
                type="button"
                onClick={exportAnnotatedPgn}
                disabled={moves.length === 0}
                className="px-3 py-2 rounded-xl text-xs font-semibold bg-[#14110E] border border-amber-700/45 hover:border-amber-400 disabled:opacity-40 transition"
              >
                Exporter PGN annoté
              </button>
            </div>

            <div className="flex items-center gap-2 flex-wrap text-xs">
              <button
                type="button"
                onClick={flipBoard}
                className="px-2.5 py-1.5 rounded-lg border bg-[#14110E] border-amber-700/45 hover:border-amber-400 text-amber-200 transition"
              >
                Inverser ({boardOrientation === 'white' ? 'Blancs' : 'Noirs'})
              </button>
              <button
                type="button"
                onClick={() => setShowProposals((v) => !v)}
                className={`px-2.5 py-1.5 rounded-lg border transition ${
                  showProposals
                    ? 'bg-[#2D8A56]/25 border-[#2D8A56] text-[#6EE7B7]'
                    : 'bg-[#14110E] border-amber-700/45 text-[#F4EFE6]/65'
                }`}
              >
                Flèches
              </button>
              <button
                type="button"
                onClick={() => setShowThreats((v) => !v)}
                className={`px-2.5 py-1.5 rounded-lg border transition ${
                  showThreats
                    ? 'bg-[#C94A38]/25 border-[#C94A38] text-[#FCA5A5]'
                    : 'bg-[#14110E] border-amber-700/45 text-[#F4EFE6]/65'
                }`}
              >
                Menaces
              </button>
              <button
                type="button"
                onClick={() => setShowPieceColors((v) => !v)}
                className={`px-2.5 py-1.5 rounded-lg border transition ${
                  showPieceColors
                    ? 'bg-sky-500/20 border-sky-400 text-sky-200'
                    : 'bg-[#14110E] border-amber-700/45 text-[#F4EFE6]/65'
                }`}
              >
                État pièces
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-6 items-start">
            <div className="flex flex-col items-center gap-3">
              <label className="w-full max-w-[500px] flex items-center justify-between gap-2 text-xs bg-[#1D1814] border border-amber-700/45 rounded-xl px-3.5 py-2 cursor-pointer hover:border-amber-400 transition">
                <span className="text-[#F4EFE6]/80">Importer un fichier .pgn</span>
                <input
                  type="file"
                  accept=".pgn,text/plain"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) loadFile(f)
                  }}
                />
                <span className="font-semibold text-amber-300">Choisir</span>
              </label>

              <div className="flex items-start gap-3 w-full max-w-[500px]">
                <EvalBar
                  heightPx={boardHeight}
                  whiteShare={evalWhiteShare}
                  label={evalLabel}
                />

                <div
                  ref={boardBox}
                  className="relative flex-1 rounded-xl overflow-hidden shadow-2xl border-2 border-amber-700/45"
                >
                  {currentMoveObj && activeBoardBadge && (
                    <BoardMoveBadge
                      square={currentMoveObj.to}
                      orientation={boardOrientation}
                      badge={activeBoardBadge}
                    />
                  )}
                  <Chessboard
                    options={{
                      position: currentFen,
                      boardOrientation,
                      allowDragging: !analyzing,
                      onPieceDrop: handlePieceDrop,
                      arrows: combinedArrows,
                      squareStyles: boardMarkers.squareStyles,
                    }}
                  />
                </div>
              </div>

              {isExploring && (
                <div className="w-full max-w-[500px] flex items-center justify-between gap-2 bg-[#1D1814] border border-sky-400/50 rounded-xl px-3.5 py-2 text-xs">
                  <span className="text-sky-200 truncate">
                    Exploration : {sandboxHistory.join(' ') || 'Position modifiée'}
                  </span>
                  <button
                    type="button"
                    onClick={() => goToPly(safePly)}
                    className="px-2.5 py-1 rounded-lg bg-[#C94A38] hover:bg-[#a93b2c] text-white transition shrink-0"
                  >
                    Revenir à la partie
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-center gap-4 text-xs font-mono bg-[#1D1814] border border-amber-700/45 px-4 py-2 rounded-xl">
                <span>
                  Eval : <strong>{evalLabel}</strong>
                </span>
                <span>
                  Prof. : <strong>{engineEval?.depth ?? 0}/{depth}</strong>
                </span>
              </div>

              <div className="flex items-center gap-2 flex-wrap justify-center">
                <button
                  type="button"
                  onClick={() => goToPly(0)}
                  className="px-3 py-1.5 rounded-lg bg-[#1D1814] border border-amber-700/45 hover:border-[#C94A38] text-xs transition"
                >
                  Début
                </button>
                <button
                  type="button"
                  onClick={() => goToPly(safePly - 1)}
                  className="px-3 py-1.5 rounded-lg bg-[#1D1814] border border-amber-700/45 hover:border-[#C94A38] text-xs transition"
                >
                  ← Préc.
                </button>
                <span className="px-3 py-1.5 text-xs font-mono text-amber-200">
                  {safePly} / {moves.length}
                </span>
                <button
                  type="button"
                  onClick={() => goToPly(safePly + 1)}
                  className="px-3 py-1.5 rounded-lg bg-[#1D1814] border border-amber-700/45 hover:border-[#C94A38] text-xs transition"
                >
                  Suiv. →
                </button>
                <button
                  type="button"
                  onClick={() => goToPly(moves.length)}
                  className="px-3 py-1.5 rounded-lg bg-[#1D1814] border border-amber-700/45 hover:border-[#C94A38] text-xs transition"
                >
                  Fin
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-4">
              <div className="bg-[#1D1814] border border-amber-700/45 rounded-2xl p-4 flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <CoachAvatar coachId={coachId} mood={avatarMood} />
                    <div>
                      <div className="text-sm font-bold text-amber-200">{activeCoach.name}</div>
                      <div className="text-[11px] text-[#F4EFE6]/60">{activeCoach.role}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        speakDialogue(currentEntry?.spokenText ?? baseCoachBubble.headline)
                      }
                      className="px-2 py-1 rounded-lg bg-[#14110E] border border-amber-700/45 hover:border-amber-400 text-[11px]"
                    >
                      Voix
                    </button>
                    <button
                      type="button"
                      onClick={() => setVoiceEnabled((v) => !v)}
                      className={`px-2 py-1 rounded-lg border text-[11px] font-mono ${
                        voiceEnabled
                          ? 'bg-[#2D8A56]/30 border-[#2D8A56] text-[#6EE7B7]'
                          : 'bg-[#14110E] border-amber-700/45 text-[#F4EFE6]/65'
                      }`}
                    >
                      {voiceEnabled ? 'Auto' : 'Muet'}
                    </button>
                    <select
                      value={coachId}
                      onChange={(e) => setCoachId(e.target.value as CoachId)}
                      className="bg-[#14110E] border border-amber-700/45 rounded-lg px-2 py-1 text-xs"
                    >
                      {COACHES.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {!isExploring && currentEntry && (
                  <div aria-live="polite" className="rounded-xl border border-amber-500/60 bg-[#14110E] p-3 flex flex-col gap-2">
                    <div className="text-xs font-bold text-amber-200">
                      {currentEntry.moveLabel} : {currentEntry.tag}
                    </div>
                    <p className="text-sm leading-relaxed">{currentEntry.message}</p>
                    {currentEntry.fixUci && currentEntry.fixSan && (
                      <button
                        type="button"
                        onClick={() => previewProposalOnBoard(currentEntry.fixUci!)}
                        className="w-fit px-2 py-1 rounded bg-[#2D8A56] hover:bg-[#237045] text-white text-xs font-semibold"
                      >
                        Voir {currentEntry.fixSan}
                      </button>
                    )}
                  </div>
                )}

                <div className="max-h-[240px] overflow-y-auto flex flex-col gap-2 pr-1">
                  {coachFeed.length === 0 ? (
                    <div className="text-xs text-[#F4EFE6]/75 bg-[#14110E] border border-amber-700/35 rounded-xl p-3">
                      {baseCoachBubble.headline}
                    </div>
                  ) : (
                    coachFeed.map((entry) => {
                      const isCurrent = !isExploring && entry.ply === safePly
                      return (
                        <div
                          key={entry.key}
                          onClick={() => {
                            if (entry.ply <= moves.length) goToPly(entry.ply)
                          }}
                          className={`cursor-pointer text-xs rounded-xl p-2.5 border flex flex-col gap-1 transition ${
                            entry.mood === 'alert'
                              ? 'bg-[#3A1614] border-[#C94A38] text-[#FEE2E2]'
                              : entry.mood === 'warning'
                                ? 'bg-[#332312] border-[#D9822B] text-[#FEF3C7]'
                                : isCurrent
                                  ? 'bg-[#222B24] border-[#2D8A56] text-[#F4EFE6]'
                                  : 'bg-[#14110E] border-amber-700/30 text-[#F4EFE6]/85 hover:border-amber-500'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-bold text-amber-200">
                              {entry.moveLabel}
                            </span>
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/35 border border-white/15">
                              {entry.tag}
                            </span>
                          </div>
                          <p className="leading-snug text-[#F4EFE6]/90">{entry.message}</p>
                          {entry.fixUci && entry.fixSan && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                previewProposalOnBoard(entry.fixUci!)
                              }}
                              className="mt-0.5 w-fit px-2 py-0.5 rounded bg-[#2D8A56] hover:bg-[#237045] text-white text-[10px] font-semibold"
                            >
                              Voir {entry.fixSan}
                            </button>
                          )}
                        </div>
                      )
                    })
                  )}
                </div>

                {mistakeDrills.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveDrillId(mistakeDrills[0].id)
                      setView('learn')
                    }}
                    className="w-full py-2 rounded-xl bg-amber-400/20 border border-amber-300/60 text-amber-200 text-xs font-semibold hover:bg-amber-400/30 transition"
                  >
                    Apprendre de ses erreurs ({mistakeDrills.length}) →
                  </button>
                )}

                {bestMove && (
                  <div className="text-[11px] font-mono text-[#6EE7B7]">
                    Meilleur coup : {uciToSan(currentFen, bestMove)} ({formatUciHint(bestMove)})
                  </div>
                )}
              </div>

              <div className="bg-[#1D1814] border border-amber-700/45 rounded-2xl p-4 flex flex-col gap-2">
                <div className="text-xs font-semibold text-amber-200">Propositions</div>
                {topTwoProposals.length === 0 ? (
                  <div className="text-xs text-[#F4EFE6]/55">Calcul en cours...</div>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {topTwoProposals.map((item, idx) => (
                      <button
                        key={item.uci + idx}
                        type="button"
                        onClick={() => previewProposalOnBoard(item.uci)}
                        className="flex items-center justify-between px-3 py-2 rounded-xl bg-[#14110E] border border-amber-700/35 hover:border-[#2D8A56] text-xs transition"
                      >
                        <span className="font-semibold text-[#F4EFE6]">{item.san}</span>
                        <span className="font-mono text-amber-200">{item.scoreLabel}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-[#1D1814] border border-amber-700/45 rounded-2xl p-4 flex flex-col gap-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-amber-200">Précision</span>
                  <span className="font-mono text-[#F4EFE6]/80">
                    Blanc {(whiteAcc ?? 0).toFixed(1)}% • Noir {(blackAcc ?? 0).toFixed(1)}%
                  </span>
                </div>

                {graphPoints && (
                  <svg viewBox="0 0 300 100" className="w-full h-20 bg-[#14110E] rounded-lg border border-amber-700/35">
                    <line x1="0" y1="50" x2="300" y2="50" stroke="rgba(244,239,230,0.2)" strokeDasharray="4 4" />
                    <polyline
                      fill="none"
                      stroke="#6EE7B7"
                      strokeWidth="2.5"
                      points={graphPoints}
                    />
                  </svg>
                )}

                <div className="max-h-[240px] overflow-y-auto flex flex-col gap-1 pr-1">
                  {moves.map((m, idx) => {
                    const item = analysis[idx]
                    const badge = item
                      ? getGradeBadge(String(item.grade), idx + 1, item.winLoss)
                      : idx + 1 <= 8
                        ? getGradeBadge('book', idx + 1, 0)
                        : null
                    const active = safePly === idx + 1
                    return (
                      <button
                        key={`${idx}-${m.san}`}
                        type="button"
                        onClick={() => goToPly(idx + 1)}
                        className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs border transition ${
                          active
                            ? 'bg-[#2D8A56]/25 border-[#2D8A56] text-white'
                            : 'bg-[#14110E] border-amber-700/25 text-[#F4EFE6]/85 hover:border-amber-500'
                        }`}
                      >
                        <span className="font-mono">
                          {Math.floor(idx / 2) + 1}.{idx % 2 === 0 ? '' : '..'} <strong>{m.san}</strong>
                        </span>
                        {badge && (
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded border ${badge.className}`}
                          >
                            {item ? (GRADE_META[item.grade]?.label ?? badge.label) : badge.label}
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="bg-[#1D1814] border border-amber-700/45 rounded-2xl p-4 flex flex-col gap-2">
                <label htmlFor="pgn-textarea" className="text-xs font-semibold text-amber-200">
                  PGN
                </label>
                <textarea
                  id="pgn-textarea"
                  value={pgn}
                  onChange={(e) => {
                    evalCache.clear()
                    pvCache.clear()
                    hangCache.clear()
                    suggestionsCache.clear()
                    setPgn(e.target.value)
                    setPly(0)
                    setAnalysis([])
                    setAnalysisPhase('idle')
                    setCoachFeed([])
                  }}
                  rows={5}
                  className="w-full rounded-xl bg-[#14110E] border border-amber-700/45 p-2.5 text-[11px] font-mono text-[#F4EFE6]/90 focus:outline-none focus:border-[#2D8A56]"
                />
              </div>
            </div>
          </div>
        </section>
      )}
    </main>
  )
}
