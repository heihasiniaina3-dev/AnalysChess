export type EngineEval = {
  fen: string
  depth: number
  cp: number | null // centipions (positif = avantage Blancs)
  mate: number | null // coups jusqu'au mat (positif = Blancs, négatif = Noirs)
  winPercent: number // 0..100 du point de vue des Blancs
  bestMove: string | null
}

function cpToWinPercent(cp: number): number {
  const clamped = Math.max(-1500, Math.min(1500, cp))
  const win = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1)
  return Number(win.toFixed(1))
}

export class StockfishEngine {
  private worker: Worker | null = null
  private ready = false
  private pendingFen: string | null = null
  private pendingDepth = 14
  private currentFen: string | null = null
  private currentDepth = 14
  private onEval: ((ev: EngineEval) => void) | null = null

  constructor(workerUrl: string) {
    this.worker = new Worker(workerUrl)
    this.worker.onmessage = (event: MessageEvent<string>) => {
      const line = typeof event.data === 'string' ? event.data : ''
      this.handleLine(line)
    }
    this.post('uci')
  }

  private post(cmd: string) {
    this.worker?.postMessage(cmd)
  }

  private handleLine(line: string) {
    if (line === 'uciok') {
      this.post('setoption name MultiPV value 1')
      this.post('isready')
      return
    }
    if (line === 'readyok') {
      this.ready = true
      if (this.pendingFen) {
        const fen = this.pendingFen
        const depth = this.pendingDepth
        this.pendingFen = null
        this.startSearch(fen, depth)
      }
      return
    }

    if (!this.currentFen || !this.onEval) return

    const turn = this.currentFen.split(' ')[1] ?? 'w'
    const sign = turn === 'w' ? 1 : -1

    if (line.startsWith('info ') && line.includes(' score ')) {
      const depthMatch = line.match(/\bdepth (\d+)/)
      const depth = depthMatch ? Number(depthMatch[1]) : 0

      const mateMatch = line.match(/\bscore mate (-?\d+)/)
      const cpMatch = line.match(/\bscore cp (-?\d+)/)

      if (mateMatch) {
        const mate = Number(mateMatch[1]) * sign
        const winPercent = mate > 0 ? 100 : 0
        this.onEval({
          fen: this.currentFen,
          depth,
          cp: null,
          mate,
          winPercent,
          bestMove: null,
        })
      } else if (cpMatch) {
        const cp = Number(cpMatch[1]) * sign
        this.onEval({
          fen: this.currentFen,
          depth,
          cp,
          mate: null,
          winPercent: cpToWinPercent(cp),
          bestMove: null,
        })
      }
    } else if (line.startsWith('bestmove ')) {
      const bestMove = line.split(' ')[1] ?? null
      this.onEval({
        fen: this.currentFen,
        depth: this.currentDepth,
        cp: null,
        mate: null,
        winPercent: 50,
        bestMove,
      })
    }
  }

  evaluate(fen: string, depth: number, onEval: (ev: EngineEval) => void) {
    this.onEval = onEval
    this.pendingFen = fen
    this.pendingDepth = depth

    if (!this.ready) return

    this.post('stop')
    this.startSearch(fen, depth)
  }

  private startSearch(fen: string, depth: number) {
    this.currentFen = fen
    this.currentDepth = depth
    this.post(`position fen ${fen}`)
    this.post(`go depth ${depth}`)
  }
  evaluateOnce(fen: string, depth: number): Promise<EngineEval> {
    return new Promise((resolve) => {
      let lastEval: EngineEval = {
        fen,
        depth: 0,
        cp: null,
        mate: null,
        winPercent: 50,
        bestMove: null,
      }

      this.evaluate(fen, depth, (ev) => {
        if (ev.fen !== fen) return
        if (ev.bestMove) {
          resolve({ ...lastEval, bestMove: ev.bestMove })
        } else {
          lastEval = ev
        }
      })
    })
  }

  terminate() {
    this.post('stop')
    this.worker?.terminate()
    this.worker = null
  }
}
