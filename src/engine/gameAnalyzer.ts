export type MoveGrade =
  | 'best'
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
