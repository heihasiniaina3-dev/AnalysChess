import { useEffect, useMemo, useRef, useState } from 'react'
import { Chess } from 'chess.js'
import { Chessboard } from 'react-chessboard'
import { StockfishEngine, type EngineEval } from './engine/stockfishEngine'

const SAMPLE_PGN = `[Event "Partie test"]
[White "Joueur A"]
[Black "Joueur B"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O *`

const DEPTHS = [12, 14, 16, 18] as const

function formatScore(ev: EngineEval | null): string {
  if (!ev) return '—'
  if (ev.mate !== null) return `M${Math.abs(ev.mate)}`
  if (ev.cp === null) return '0.0'
  const pawns = ev.cp / 100
  return `${pawns >= 0 ? '+' : ''}${pawns.toFixed(1)}`
}
function parseUciArrow(uci: string | null | undefined) {
  if (!uci || uci.length < 4) return []
  return [
    {
      startSquare: uci.slice(0, 2),
      endSquare: uci.slice(2, 4),
      color: 'rgba(45, 138, 86, 0.85)', // vert malgache AnalisyGasy
    },
  ]
}


export default function App() {
  const [pgn, setPgn] = useState(SAMPLE_PGN)
  const [ply, setPly] = useState(0)
  const [depth, setDepth] = useState<(typeof DEPTHS)[number]>(14)
  const [engineEval, setEngineEval] = useState<EngineEval | null>(null)
  const [bestMove, setBestMove] = useState<string | null>(null)

  const engineRef = useRef<StockfishEngine | null>(null)

  const history = useMemo(() => {
    const game = new Chess()
    try {
      game.loadPgn(pgn)
    } catch {
      return []
    }
    const moves = game.history({ verbose: true })
    const replay = new Chess()
    const positions = [replay.fen()]
    for (const move of moves) {
      replay.move(move)
      positions.push(replay.fen())
    }
    return positions
  }, [pgn])

  const safePly = Math.min(ply, Math.max(0, history.length - 1))
  const currentFen = history[safePly] ?? new Chess().fen()

  useEffect(() => {
    const engine = new StockfishEngine('/stockfish/stockfish-19-lite-single.js')
    engineRef.current = engine
    return () => {
      engine.terminate()
      engineRef.current = null
    }
  }, [])

  useEffect(() => {
    setBestMove(null)
    engineRef.current?.evaluate(currentFen, depth, (ev) => {
      if (ev.fen !== currentFen) return
      if (ev.bestMove) {
        setBestMove(ev.bestMove)
        return
      }
      setEngineEval(ev)
    })
  }, [currentFen, depth])

  const loadFile = (file: File) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setPgn(reader.result)
        setPly(0)
        setEngineEval(null)
      }
    }
    reader.readAsText(file)
  }

  const whiteBarPercent = engineEval ? engineEval.winPercent : 50
const activeBestMove = bestMove
const arrows = useMemo(() => parseUciArrow(activeBestMove), [activeBestMove])


  return (
    <main className="min-h-screen bg-[#121614] text-[#F5F3EE] p-6 flex flex-col items-center gap-6">
      <header className="w-full max-w-[900px] flex flex-col sm:flex-row items-center justify-between gap-3 border-b border-emerald-900/60 pb-4">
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
              Analisy<span className="text-[#2D8A56]">Gasy</span>
            </h1>
            <p className="text-xs text-[#F5F3EE]/60">
              Analyse d’échecs locale • Stockfish WASM • 0 € serveur
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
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

      <label
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          const file = e.dataTransfer.files?.[0]
          if (file) loadFile(file)
        }}
        className="w-full max-w-md border-2 border-dashed border-[#2D8A56]/50 bg-[#1A201D] rounded-xl p-3 text-center cursor-pointer hover:border-[#D64545] transition text-sm"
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
    allowDragging: false,
    arrows,
    lightSquareStyle: { backgroundColor: '#EFECE4' },
    darkSquareStyle: { backgroundColor: '#2D6A4F' },
  }}
/>

        </div>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-4 text-xs font-mono bg-[#1A201D] border border-emerald-900/60 px-4 py-2 rounded-xl">
        <span>Eval : <strong>{formatScore(engineEval)}</strong></span>
        <span>Win% Blancs : <strong>{whiteBarPercent.toFixed(1)}%</strong></span>
        <span>Prof. atteinte : <strong>{engineEval?.depth ?? 0}/{depth}</strong></span>
        <span>Meilleur coup : <strong>{bestMove ?? '…'}</strong></span>
      </div>

      <div className="flex items-center gap-3">
        <button
          onClick={() => setPly(0)}
          className="px-3 py-1.5 rounded-lg bg-[#1A201D] border border-emerald-900 hover:border-[#D64545] transition"
        >
          Début
        </button>
        <button
          onClick={() => setPly((p) => Math.max(0, p - 1))}
          className="px-3 py-1.5 rounded-lg bg-[#1A201D] border border-emerald-900 hover:border-[#2D8A56] transition"
        >
          Précédent
        </button>
        <span className="text-sm text-[#F5F3EE]/80 font-mono">
          Coup {safePly} / {Math.max(0, history.length - 1)}
        </span>
        <button
          onClick={() => setPly((p) => Math.min(history.length - 1, p + 1))}
          className="px-3 py-1.5 rounded-lg bg-[#2D8A56] hover:bg-[#237045] font-medium transition"
        >
          Suivant
        </button>
      </div>
    </main>
  )
}
 