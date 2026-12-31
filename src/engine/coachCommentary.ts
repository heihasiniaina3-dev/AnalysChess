import type { AnalyzedMove } from './gameAnalyzer'

export type CoachId = 'soavina' | 'rakoto' | 'fara'

export interface CoachProfile {
  id: CoachId
  name: string
  role: string
  badge: string
  tone: 'encouraging' | 'strict' | 'tactical'
  accent: string
}

export const COACHES: CoachProfile[] = [
  {
    id: 'soavina',
    name: 'Coach Soavina',
    role: 'Pédagogue',
    badge: 'SG',
    tone: 'encouraging',
    accent: '#2D8A56',
  },
  {
    id: 'rakoto',
    name: 'Maître Rakoto',
    role: 'Exigeant',
    badge: 'MR',
    tone: 'strict',
    accent: '#D64545',
  },
  {
    id: 'fara',
    name: 'Fara Tactique',
    role: 'Calcul',
    badge: 'FT',
    tone: 'tactical',
    accent: '#EAB308',
  },
]

export function formatUciHint(uci: string | null | undefined): string {
  if (!uci || uci.length < 4) return ''
  const promo = uci.length > 4 ? `=${uci[4].toUpperCase()}` : ''
  return `${uci.slice(0, 2)}→${uci.slice(2, 4)}${promo}`
}

export type CoachMood = 'happy' | 'neutral' | 'alert'

export function buildCoachComment(
  coachId: CoachId,
  move: AnalyzedMove | null,
  isExploring: boolean,
  sandboxHistory: string[],
  candidateUcis: string[]
): {
  headline: string
  detail: string
  suggestions: string[]
  mood: CoachMood
} {
  const coach = COACHES.find((c) => c.id === coachId) ?? COACHES[0]
  const suggestions = candidateUcis
    .map(formatUciHint)
    .filter(Boolean)
    .slice(0, 2)

  if (isExploring) {
    const lastMove = sandboxHistory[sandboxHistory.length - 1] ?? 'ce coup'
    return {
      headline: `${coach.name} teste la variante`,
      detail: `Après ${lastMove}, Stockfish propose deux suites locales. Reviens à la partie dès que tu veux comparer.`,
      suggestions,
      mood: 'neutral',
    }
  }

  if (!move) {
    return {
      headline: `${coach.name} observe la position`,
      detail: 'Clique sur « Analyser tout » ou navigue coup par coup pour voir les réactions et 2 idées.',
      suggestions,
      mood: 'neutral',
    }
  }

  const lossText = `${move.winLoss.toFixed(1)}%`
  const evalText =
    move.mateAfter !== null
      ? `mat en ${Math.abs(move.mateAfter)}`
      : move.cpAfter !== null
        ? `${move.cpAfter >= 0 ? '+' : ''}${(move.cpAfter / 100).toFixed(1)}`
        : '0.0'

  switch (move.grade) {
    case 'best': {
      const headline =
        coach.tone === 'strict'
          ? `${move.san} : ligne exacte.`
          : coach.tone === 'tactical'
            ? `${move.san} : coup tranchant !`
            : `${move.san} : excellent choix !`
      return {
        headline,
        detail: `Zéro perte notable (${lossText} de Win%). Éval : ${evalText}.`,
        suggestions,
        mood: 'happy',
      }
    }
    case 'inaccuracy': {
      return {
        headline: `${move.san} : imprécision`,
        detail: `Tu perds ${lossText} de Win% (${evalText}). Regarde les 2 alternatives ci-dessous.`,
        suggestions,
        mood: 'neutral',
      }
    }
    case 'mistake': {
      return {
        headline: `${move.san} : erreur`,
        detail:
          coach.tone === 'strict'
            ? `-${lossText} de Win% : trop lent. Il fallait réagir plus vite.`
            : `Erreur (-${lossText} de Win%). Vérifie la contre-attaque adverse.`,
        suggestions,
        mood: 'alert',
      }
    }
    case 'blunder': {
      return {
        headline: `${move.san} : gaffe !`,
        detail: `Chute de ${lossText} de Win% (${evalText}). Rejoue la position en variante.`,
        suggestions,
        mood: 'alert',
      }
    }
    default: {
      return {
        headline: `${move.san} : bon coup`,
        detail: `Coup solide (écart ${lossText}). Éval : ${evalText}.`,
        suggestions,
        mood: 'happy',
      }
    }
  }
}
