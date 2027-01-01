export type MoveGrade =
  | 'best'
  | 'brilliant'
  | 'great'
  | 'good'
  | 'book'
  | 'excellent'
  | 'inaccuracy'
  | 'mistake'
  | 'blunder'

export type AnalyzedMove = {
  ply: number
  san: string
  uci: string
  fenBefore: string
  fenAfter: string
  winBefore: number
  winAfter: number
  winLoss: number
  grade: MoveGrade
  bestMoveUci: string | null
  cpAfter: number | null
  mateAfter: number | null
}

export const GRADE_META: Record<
  MoveGrade,
  { label: string; badge: string; color: string }
> = {
  best: { label: 'Meilleur', badge: '★', color: 'text-[#6EE7B7]' },
  brilliant: { label: 'Brillant', badge: '!!', color: 'text-cyan-300' },
  great: { label: 'Très bon', badge: '!', color: 'text-[#6EE7B7]' },
  good: { label: 'Bon', badge: '•', color: 'text-[#F5F3EE]/80' },
  book: { label: 'Théorie', badge: '📖', color: 'text-amber-200' },
  excellent: { label: 'Bon', badge: '•', color: 'text-[#F5F3EE]/80' },
  inaccuracy: { label: 'Imprécision', badge: '?!', color: 'text-amber-400' },
  mistake: { label: 'Erreur', badge: '?', color: 'text-orange-400' },
  blunder: { label: 'Gaffe', badge: '??', color: 'text-[#D64545]' },
}

export function classifyMove(winLoss: number, isEngineBest: boolean): MoveGrade {
  if (isEngineBest || winLoss <= 0.5) return 'best'
  if (winLoss < 5) return 'excellent'
  if (winLoss < 10) return 'inaccuracy'
  if (winLoss < 20) return 'mistake'
  return 'blunder'
}

export function computeAccuracy(moves: AnalyzedMove[], side: 'w' | 'b'): number | null {
  const filtered = moves.filter((m) => (side === 'w' ? m.ply % 2 === 1 : m.ply % 2 === 0))
  if (filtered.length === 0) return null
  const total = filtered.reduce((acc, m) => {
    const score = 103.1668 * Math.exp(-0.04354 * Math.max(0, m.winLoss)) - 3.1669
    return acc + Math.max(0, Math.min(100, score))
  }, 0)
  return Number((total / filtered.length).toFixed(1))
}
export function buildAnnotatedPgn(
  originalPgn: string,
  movesSan: string[],
  analysis: AnalyzedMove[],
  whiteAcc: number | null,
  blackAcc: number | null
): string {
  const headers = originalPgn
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('[') && line.endsWith(']'))

  const hasDate = headers.some((h) => h.startsWith('[Date '))
  const baseHeaders = [
    ...headers,
    ...(hasDate ? [] : ['[Date "????.??.??"]']),
    '[Annotator "AnalisyGasy (Stockfish 19 WASM)"]',
    ...(whiteAcc !== null ? [`[WhiteAccuracy "${whiteAcc}%"]`] : []),
    ...(blackAcc !== null ? [`[BlackAccuracy "${blackAcc}%"]`] : []),
  ]

  const parts: string[] = []
  for (let i = 0; i < movesSan.length; i++) {
    const moveNum = Math.floor(i / 2) + 1
    const isWhite = i % 2 === 0
    const prefix = isWhite ? `${moveNum}. ` : i === 0 ? `${moveNum}... ` : ''
    const info = analysis[i]

    let comment = ''
    if (info) {
      const meta = GRADE_META[info.grade]
      const evalStr =
        info.mateAfter !== null
          ? `#${info.mateAfter}`
          : info.cpAfter !== null
            ? `${info.cpAfter >= 0 ? '+' : ''}${(info.cpAfter / 100).toFixed(1)}`
            : '0.0'
      const bestPart = info.bestMoveUci ? `, best: ${info.bestMoveUci}` : ''
      comment = ` { ${meta.badge} ${meta.label}, -${info.winLoss.toFixed(1)}% Win, eval ${evalStr}${bestPart} }`
    }

    parts.push(`${prefix}${movesSan[i]}${comment}`)
  }

  return `${baseHeaders.join('\n')}\n\n${parts.join(' ')}\n`
}
