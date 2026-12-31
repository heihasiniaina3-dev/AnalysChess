import { Chess } from 'chess.js'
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
  { id: 'soavina', name: 'Coach Soavina', role: 'Pédagogue', badge: 'SG', tone: 'encouraging' },
  { id: 'rakoto', name: 'Maître Rakoto', role: 'Exigeant', badge: 'MR', tone: 'strict' },
  { id: 'fara', name: 'Fara Tactique', role: 'Calcul', badge: 'FT', tone: 'tactical' },
]

export type CoachMood = 'happy' | 'neutral' | 'alert'

export interface CoachBubbleData {
  verdictLabel: string
  verdictColor: string
  headline: string
  explanation: string
  bestMoveSan: string | null
  mood: CoachMood
}

export function formatUciHint(uci: string | null | undefined): string {
  if (!uci || uci.length < 4) return ''
  const promo = uci.length > 4 ? `=${uci[4].toUpperCase()}` : ''
  return `${uci.slice(0, 2)}→${uci.slice(2, 4)}${promo}`
}

export function uciToReadableSan(fen: string, uci: string | null | undefined): string | null {
  if (!uci || uci.length < 4) return null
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

export function buildCoachBubble(params: {
  coachId: CoachId
  move: AnalyzedMove | null
  currentFen: string
  fenBeforeMove: string
  playedSan: string | null
  playedUci: string | null
  engineBestUci: string | null
  isExploring: boolean
  sandboxHistory: string[]
}): CoachBubbleData {
  const {
    coachId,
    move,
    currentFen,
    fenBeforeMove,
    playedSan,
    playedUci,
    engineBestUci,
    isExploring,
    sandboxHistory,
  } = params

  const coach = COACHES.find((c) => c.id === coachId) ?? COACHES[0]

  if (isExploring) {
    const last = sandboxHistory[sandboxHistory.length - 1] ?? 'ce coup'
    const bestSan = uciToReadableSan(currentFen, engineBestUci)
    return {
      verdictLabel: 'VARIANTE',
      verdictColor: 'bg-sky-500/20 text-sky-200 border-sky-400/50',
      headline: `${coach.name} : tu testes ${last}`,
      explanation: bestSan
        ? `Dans cette variante, la suite la plus forte est ${bestSan}. Reviens à la partie pour comparer.`
        : 'Analyse locale en cours sur ta variante.',
      bestMoveSan: bestSan,
      mood: 'neutral',
    }
  }

  if (move) {
    const bestSan = uciToReadableSan(move.fenBefore, move.bestMoveUci ?? engineBestUci)
    const loss = move.winLoss.toFixed(1)
    const grade = move.grade as string

    if (grade === 'blunder') {
      return {
        verdictLabel: 'GAFFE (BLUNDER)',
        verdictColor: 'bg-[#D64545]/25 text-[#FCA5A5] border-[#D64545]',
        headline: `${move.san} est une gaffe (-${loss}% Win)`,
        explanation: bestSan
          ? `Tu perds un avantage majeur. Le meilleur coup était ${bestSan} : il gardait la coordination et évitait la contre-attaque.`
          : `Tu perds un avantage majeur (${loss}%). Vérifie les cases attaquées autour de ton roi et de tes pièces.`,
        bestMoveSan: bestSan,
        mood: 'alert',
      }
    }

    if (grade === 'mistake') {
      return {
        verdictLabel: 'ERREUR',
        verdictColor: 'bg-orange-500/25 text-orange-200 border-orange-400',
        headline: `${move.san} est une erreur (-${loss}% Win)`,
        explanation: bestSan
          ? `Coup trop permissif. ${bestSan} était plus précis pour défendre ou mettre la pression.`
          : `Coup trop permissif (-${loss}%). Tu laisses l'initiative à l'adversaire.`,
        bestMoveSan: bestSan,
        mood: 'alert',
      }
    }

    if (grade === 'inaccuracy') {
      return {
        verdictLabel: 'IMPRÉCISION',
        verdictColor: 'bg-amber-500/20 text-amber-200 border-amber-400',
        headline: `${move.san} : légère imprécision (-${loss}% Win)`,
        explanation: bestSan
          ? `Pas catastrophique, mais ${bestSan} donnait une position plus nette.`
          : `Petite perte de précision (${loss}%).`,
        bestMoveSan: bestSan,
        mood: 'neutral',
      }
    }

    if (grade === 'best' || grade === 'great' || grade === 'brilliant') {
      return {
        verdictLabel: grade === 'brilliant' ? 'COUP DE GÉNIE' : 'MEILLEUR COUP',
        verdictColor: 'bg-[#2D8A56]/25 text-[#6EE7B7] border-[#2D8A56]',
        headline: `${move.san} : ${coach.tone === 'strict' ? 'exact.' : 'super coup !'}`,
        explanation: `Tu gardes le contrôle de la position (${loss}% d'écart). Continue sur ce rythme.`,
        bestMoveSan: move.san,
        mood: 'happy',
      }
    }

    return {
      verdictLabel: 'BON COUP',
      verdictColor: 'bg-emerald-500/15 text-emerald-200 border-emerald-500/50',
      headline: `${move.san} : bon coup`,
      explanation:
        bestSan && bestSan !== move.san
          ? `Coup jouable. ${bestSan} restait légèrement plus précis.`
          : 'Coup solide qui conserve la structure.',
      bestMoveSan: bestSan,
      mood: 'happy',
    }
  }

  if (playedSan) {
    const bestFromBefore = uciToReadableSan(fenBeforeMove, engineBestUci)
    const matchesEngine = Boolean(playedUci && engineBestUci && playedUci === engineBestUci)
    return {
      verdictLabel: matchesEngine ? 'ALIGNÉ MOTEUR' : 'À VÉRIFIER',
      verdictColor: matchesEngine
        ? 'bg-[#2D8A56]/25 text-[#6EE7B7] border-[#2D8A56]'
        : 'bg-amber-500/20 text-amber-200 border-amber-400',
      headline: `${coach.name} regarde ${playedSan}`,
      explanation: matchesEngine
        ? `${playedSan} correspond au premier choix du moteur sur la position courante.`
        : `Lance « Analyser tout » pour savoir si ${playedSan} est une gaffe ou un bon coup. Meilleur coup repéré : ${bestFromBefore ?? 'en calcul'}.`,
      bestMoveSan: bestFromBefore,
      mood: matchesEngine ? 'happy' : 'neutral',
    }
  }

  return {
    verdictLabel: 'DÉPART',
    verdictColor: 'bg-slate-500/20 text-slate-200 border-slate-400/50',
    headline: `${coach.name} est prêt`,
    explanation:
      'Avance coup par coup ou clique sur « Analyser tout » pour le verdict complet (gaffe, erreur, meilleur coup).',
    bestMoveSan: uciToReadableSan(currentFen, engineBestUci),
    mood: 'neutral',
  }
}
