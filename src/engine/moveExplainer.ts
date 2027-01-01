import { Chess, type Move, type Square } from 'chess.js'
import type { AnalyzedMove } from './gameAnalyzer'

const NAME: Record<string, string> = { p: 'le pion', n: 'le cavalier', b: 'le fou', r: 'la tour', q: 'la dame', k: 'le roi' }
const VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 }

function play(fen: string, uci: string | null | undefined): { game: Chess; move: Move } | null {
  if (!uci) return null
  try {
    const game = new Chess(fen)
    const move = game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] })
    return { game, move }
  } catch {
    return null
  }
}

// Pièces de valeur attaquées par la pièce qui vient de jouer (fourchette)
function forkTargets(fen: string, from: Square): string[] {
  const parts = fen.split(' ')
  parts[1] = parts[1] === 'w' ? 'b' : 'w'
  parts[3] = '-'
  try {
    const game = new Chess(parts.join(' '))
    const piece = game.get(from)
    if (!piece) return []
    return game
      .moves({ square: from, verbose: true })
      .filter((m) => m.captured && VALUE[m.captured] > VALUE[piece.type])
      .map((m) => NAME[m.captured!])
  } catch {
    return []
  }
}

// Ce qu'un coup accomplit concrètement
export function ideas(fen: string, uci: string | null | undefined, ply: number): string[] {
  const r = play(fen, uci)
  if (!r) return []
  const { game, move } = r
  if (game.isCheckmate()) return ['donne échec et mat']
  const out: string[] = []
  if (move.captured) out.push(`prend ${NAME[move.captured]}`)
  if (game.isCheck()) out.push('donne échec')
  const targets = forkTargets(game.fen(), move.to)
  if (targets.length >= 2) out.push(`attaque à la fois ${targets.slice(0, 2).join(' et ')}`)
  if (move.flags.includes('k') || move.flags.includes('q')) out.push('met le roi à l’abri')
  if (ply <= 20 && 'nb'.includes(move.piece) && '18'.includes(move.from[1])) out.push('développe une pièce')
  if (move.piece === 'p' && ['d4', 'e4', 'd5', 'e5'].includes(move.to)) out.push('occupe le centre')
  if (move.promotion) out.push('fait une promotion')
  return out
}

// La meilleure réponse adverse montre pourquoi un coup est mauvais
function punishment(fenAfter: string, replyUci: string | null): string {
  const r = play(fenAfter, replyUci)
  if (!r) return ''
  const what = ideas(fenAfter, replyUci, 99)
  return ` L’adversaire peut répondre ${r.move.san}${what.length ? `, qui ${what.join(' et ')}` : ''}.`
}

export function explainMove(m: AnalyzedMove, replyUci: string | null): string {
  const grade = String(m.grade)
  const mine = ideas(m.fenBefore, m.uci, m.ply)
  const idea = mine.length ? ` Ton coup ${mine.join(' et ')}.` : ''
  if (mine.includes('donne échec et mat')) return `${m.san} : échec et mat, bravo !`

  const best = m.bestMoveUci !== m.uci ? play(m.fenBefore, m.bestMoveUci) : null
  const bestIdeas = best ? ideas(m.fenBefore, m.bestMoveUci, m.ply) : []
  const alternative = best
    ? ` Je propose ${best.move.san}${bestIdeas.length ? `, qui ${bestIdeas.join(' et ')}` : ''}.`
    : ''
  const loss = `${m.winLoss.toFixed(0)} points de chances de gain`

  if (grade === 'blunder' || grade === 'mistake') {
    const verdict = grade === 'blunder' ? 'une gaffe' : 'une erreur'
    return `${m.san} est ${verdict} : tu perds environ ${loss}.${punishment(m.fenAfter, replyUci)}${alternative}`
  }
  if (grade === 'inaccuracy') {
    return `${m.san} est imprécis (environ ${loss} perdus).${idea}${punishment(m.fenAfter, replyUci)}${alternative}`
  }
  if (grade === 'brilliant') return `${m.san} est brillant : un sacrifice que le moteur confirme.${idea}`
  if (grade === 'book') return `${m.san} est un coup d’ouverture correct.${idea}`
  const verdict = !best ? 'le meilleur coup' : grade === 'great' ? 'un très bon coup' : 'un bon coup'
  return `${m.san} est ${verdict}.${idea}${best ? ` Autre possibilité : ${best.move.san}.` : ''}`
}
