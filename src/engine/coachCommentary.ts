import type { AnalyzedMove } from './gameAnalyzer'

export type CoachId = 'soavina' | 'rakoto' | 'fara'

export interface CoachProfile {
  id: CoachId
  name: string
  role: string
  badge: string
  tone: 'encouraging' | 'strict' | 'tactical'
}

export const COACHES: CoachProfile[] = [
  {
    id: 'soavina',
    name: 'Coach Soavina',
    role: 'Pédagogue',
    badge: 'SG',
    tone: 'encouraging',
  },
  {
    id: 'rakoto',
    name: 'Maître Rakoto',
    role: 'Exigeant',
    badge: 'MR',
    tone: 'strict',
  },
  {
    id: 'fara',
    name: 'Fara Tactique',
    role: 'Calcul',
    badge: 'FT',
    tone: 'tactical',
  },
]

function formatBestMoveHint(uci: string | null | undefined): string {
  if (!uci || uci.length < 4) return ''
  const promo = uci.length > 4 ? `=${uci[4].toUpperCase()}` : ''
  return `${uci.slice(0, 2)} → ${uci.slice(2, 4)}${promo}`
}

export function buildCoachComment(
  coachId: CoachId,
  move: AnalyzedMove | null,
  isExploring: boolean,
  sandboxHistory: string[],
  bestMoveUci: string | null
): { headline: string; detail: string; suggestion: string | null } {
  const coach = COACHES.find((c) => c.id === coachId) ?? COACHES[0]
  const bestHint = formatBestMoveHint(move?.bestMoveUci ?? bestMoveUci)

  if (isExploring) {
    const lastMove = sandboxHistory[sandboxHistory.length - 1] ?? 'ce coup'
    return {
      headline: `${coach.name} explore la variante`,
      detail: `Après ${lastMove}, l’évaluation locale est recalculée sur place. Reviens à la partie dès que tu veux comparer.`,
      suggestion: bestHint ? `Meilleure suite : ${bestHint}` : null,
    }
  }

  if (!move) {
    return {
      headline: `${coach.name} est prêt`,
      detail: 'Lance « Analyser tout » ou clique sur un coup pour obtenir un commentaire détaillé.',
      suggestion: bestHint ? `Coup candidat : ${bestHint}` : null,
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
    case 'best':
    case 'great':
    case 'brilliant': {
      const headline =
        coach.tone === 'strict'
          ? `${move.san} : conforme à la ligne.`
          : coach.tone === 'tactical'
            ? `${move.san} : frappe propre !`
            : `${move.san} : excellent coup !`
      return {
        headline,
        detail: `Aucune perte notable (${lossText} de Win%). Position à ${evalText}.`,
        suggestion: null,
      }
    }
    case 'good':
    case 'book': {
      return {
        headline: `${move.san} : bon coup`,
        detail: `Coup solide (écart de ${lossText}). L’équilibre reste lisible à ${evalText}.`,
        suggestion: bestHint && move.bestMoveUci !== move.uci ? `Encore plus précis : ${bestHint}` : null,
      }
    }
    case 'inaccuracy': {
      return {
        headline: `${move.san} : petite imprécision`,
        detail: `Tu laisses filer ${lossText} de Win% (${evalText}).`,
        suggestion: bestHint ? `Meilleur coup : ${bestHint}` : null,
      }
    }
    case 'mistake': {
      return {
        headline: `${move.san} : erreur`,
        detail:
          coach.tone === 'strict'
            ? `Trop permissif : -${lossText} de Win%. Il fallait punir ou défendre plus vite.`
            : `Erreur notable (-${lossText} de Win%). Vérifie la réplique adverse.`,
        suggestion: bestHint ? `À jouer plutôt : ${bestHint}` : null,
      }
    }
    case 'blunder':
    default: {
      return {
        headline: `${move.san} : grosse gaffe`,
        detail: `Chute de ${lossText} de Win% (${evalText}). C’est le tournant à revoir en variante.`,
        suggestion: bestHint ? `Meilleur coup : ${bestHint}` : null,
      }
    }
  }
}
