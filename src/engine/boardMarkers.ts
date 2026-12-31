import { Chess, type Color, type Square } from 'chess.js'
import type { CSSProperties } from 'react'

export type PieceHealthStatus = 'hanging' | 'pressured' | 'healthy'

export interface ThreatArrow {
  startSquare: string
  endSquare: string
  color: string
}

export interface BoardMarkersResult {
  threatArrows: ThreatArrow[]
  squareStyles: Record<string, CSSProperties>
  summary: {
    hangingCount: number
    pressuredCount: number
    threatCount: number
  }
}

const PIECE_VALUES: Record<string, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 100,
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const
const RANKS = ['1', '2', '3', '4', '5', '6', '7', '8'] as const

function oppositeColor(color: Color): Color {
  return color === 'w' ? 'b' : 'w'
}

function getAttackersToSquare(fen: string, target: Square, attackerColor: Color): Square[] {
  const parts = fen.split(' ')
  if (parts.length < 4) return []
  const modified = [...parts]
  modified[1] = attackerColor
  modified[3] = '-'

  let game: Chess
  try {
    game = new Chess(modified.join(' '))
  } catch {
    return []
  }

  const moves = game.moves({ verbose: true })
  const attackers: Square[] = []
  for (const m of moves) {
    if (m.to === target && (m.captured || m.flags.includes('c') || m.flags.includes('e'))) {
      attackers.push(m.from)
    }
  }
  return Array.from(new Set(attackers))
}

export function computeBoardMarkers(
  fen: string,
  options: {
    showThreats: boolean
    showPieceColors: boolean
  }
): BoardMarkersResult {
  const squareStyles: Record<string, CSSProperties> = {}
  const threatArrows: ThreatArrow[] = []

  let hangingCount = 0
  let pressuredCount = 0
  let threatCount = 0

  if (!options.showThreats && !options.showPieceColors) {
    return {
      threatArrows,
      squareStyles,
      summary: { hangingCount: 0, pressuredCount: 0, threatCount: 0 },
    }
  }

  let chess: Chess
  try {
    chess = new Chess(fen)
  } catch {
    return {
      threatArrows,
      squareStyles,
      summary: { hangingCount: 0, pressuredCount: 0, threatCount: 0 },
    }
  }

  const turn = chess.turn()
  const enemy = oppositeColor(turn)

  for (const rank of RANKS) {
    for (const file of FILES) {
      const sq = `${file}${rank}` as Square
      const piece = chess.get(sq)
      if (!piece) continue

      const isSideToMove = piece.color === turn
      const attackers = getAttackersToSquare(fen, sq, piece.color === 'w' ? 'b' : 'w')
      const defenders = getAttackersToSquare(fen, sq, piece.color)

      let status: PieceHealthStatus = 'healthy'
      if (attackers.length > 0) {
        const minAttackerValue = Math.min(
          ...attackers.map((from) => PIECE_VALUES[chess.get(from)?.type ?? 'p'] ?? 1)
        )
        const pieceVal = PIECE_VALUES[piece.type] ?? 1

        if (defenders.length === 0 || minAttackerValue < pieceVal) {
          status = 'hanging'
        } else {
          status = 'pressured'
        }
      }

      if (isSideToMove) {
        if (status === 'hanging') hangingCount += 1
        if (status === 'pressured') pressuredCount += 1
      }

      if (options.showPieceColors) {
        if (status === 'hanging') {
          squareStyles[sq] = {
            backgroundColor: 'rgba(214, 69, 69, 0.42)',
            boxShadow: 'inset 0 0 0 2px rgba(214, 69, 69, 0.95)',
          }
        } else if (status === 'pressured') {
          squareStyles[sq] = {
            backgroundColor: 'rgba(245, 158, 11, 0.34)',
            boxShadow: 'inset 0 0 0 2px rgba(245, 158, 11, 0.85)',
          }
        } else if (isSideToMove && defenders.length > 0) {
          squareStyles[sq] = {
            boxShadow: 'inset 0 0 0 2px rgba(45, 138, 86, 0.55)',
          }
        }
      }

      if (options.showThreats && piece.color === turn && attackers.length > 0) {
        for (const from of attackers.slice(0, 2)) {
          threatArrows.push({
            startSquare: from,
            endSquare: sq,
            color: 'rgba(214, 69, 69, 0.82)',
          })
          threatCount += 1
        }
      }
    }
  }

  // Ajoute aussi les menaces directes du trait adverse si l'échiquier est au tour de l'autre camp
  if (options.showThreats && threatArrows.length === 0) {
    const enemyMoves = chess.moves({ verbose: true })
    for (const m of enemyMoves) {
      if (m.captured && m.to) {
        threatArrows.push({
          startSquare: m.from,
          endSquare: m.to,
          color: 'rgba(214, 69, 69, 0.72)',
        })
        threatCount += 1
        if (threatCount >= 3) break
      }
    }
  }

  return {
    threatArrows,
    squareStyles,
    summary: {
      hangingCount,
      pressuredCount,
      threatCount: enemy === 'w' ? threatCount : threatCount,
    },
  }
}
