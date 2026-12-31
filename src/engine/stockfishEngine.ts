export interface EngineEval {
  fen: string
  cp: number | null
  mate: number | null
  depth: number
  winPercent: number
  bestMove: string | null
}

export interface EnginePvCandidate {
  uci: string
  cp: number | null
  mate: number | null
  multipv: number
}

type EvalCallback = (ev: EngineEval) => void

interface PendingJob {
  fen: string
  depth: number
  onUpdate?: EvalCallback
  resolve: (ev: EngineEval) => void
  latest: EngineEval | null
}

function cpToWinPercent(cp: number | null, mate: number | null): number {
  if (mate !== null) {
    return mate > 0 ? 100 : 0
  }
  if (cp === null) return 50
  const win = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1)
  return Math.max(0, Math.min(100, win))
}

function parseInfoLine(
  line: string,
  fen: string
): {
  multipv: number
  depth: number
  cp: number | null
  mate: number | null
  pvUci: string | null
} | null {
  if (!line.startsWith('info ') || !line.includes(' score ')) return null

  const depthMatch = line.match(/\bdepth (\d+)/)
  const multipvMatch = line.match(/\bmultipv (\d+)/)
  const cpMatch = line.match(/\bscore cp (-?\d+)/)
  const mateMatch = line.match(/\bscore mate (-?\d+)/)
  const pvMatch = line.match(/\bpv ([a-h][1-8][a-h][1-8][qrbn]?)/)

  const depth = depthMatch ? Number(depthMatch[1]) : 0
  const multipv = multipvMatch ? Number(multipvMatch[1]) : 1

  let cp: number | null = cpMatch ? Number(cpMatch[1]) : null
  const mate: number | null = mateMatch ? Number(mateMatch[1]) : null

  const turn = fen.split(' ')[1]
  const sign = turn === 'b' ? -1 : 1
  if (cp !== null) cp *= sign
  const normMate = mate !== null ? mate * sign : null

  return {
    multipv,
    depth,
    cp,
    mate: normMate,
    pvUci: pvMatch ? pvMatch[1] : null,
  }
}

export class StockfishEngine {
  private worker: Worker | null = null
  private ready = false
  private queue: Array<() => void> = []
  private currentJob: PendingJob | null = null
  private multiPvJob: {
    fen: string
    resolve: (list: EnginePvCandidate[]) => void
    candidates: Map<number, EnginePvCandidate>
  } | null = null
  private workerUrl: string

  constructor(workerUrl = '/stockfish/stockfish-19-lite-single.js') {
    this.workerUrl = workerUrl
    this.initWorker()
  }

  private initWorker() {
    if (typeof Worker === 'undefined') return
    try {
      const worker = new Worker(this.workerUrl)
      this.worker = worker

      worker.onmessage = (event: MessageEvent) => {
        const raw = typeof event.data === 'string' ? event.data : String(event.data ?? '')
        this.handleLine(raw.trim())
      }

      worker.onerror = () => {
        this.flushCurrentJobWithFallback()
        this.flushMultiPvWithFallback()
      }

      worker.postMessage('uci')
    } catch {
      this.worker = null
    }
  }

  private handleLine(line: string) {
    if (!line) return

    if (line === 'uciok') {
      this.worker?.postMessage('setoption name MultiPV value 1')
      this.worker?.postMessage('isready')
      return
    }

    if (line === 'readyok') {
      this.ready = true
      this.drainQueue()
      return
    }

    if (this.multiPvJob) {
      const parsed = parseInfoLine(line, this.multiPvJob.fen)
      if (parsed?.pvUci) {
        this.multiPvJob.candidates.set(parsed.multipv, {
          uci: parsed.pvUci,
          cp: parsed.cp,
          mate: parsed.mate,
          multipv: parsed.multipv,
        })
      }

      if (line.startsWith('bestmove ')) {
        const parts = line.split(/\s+/)
        const best: string | null = parts[1] && parts[1] !== '(none)' ? parts[1] : null
        const map = this.multiPvJob.candidates
        if (best && !map.has(1)) {
          map.set(1, { uci: best, cp: null, mate: null, multipv: 1 })
        }
        const sorted = Array.from(map.values()).sort((a, b) => a.multipv - b.multipv)
        const resolve = this.multiPvJob.resolve
        this.multiPvJob = null
        this.worker?.postMessage('setoption name MultiPV value 1')
        resolve(sorted)
        this.drainQueue()
      }
      return
    }

    const job = this.currentJob
    if (!job) return

    const parsed = parseInfoLine(line, job.fen)
    if (parsed && parsed.multipv === 1) {
      const ev: EngineEval = {
        fen: job.fen,
        cp: parsed.cp,
        mate: parsed.mate,
        depth: parsed.depth,
        winPercent: cpToWinPercent(parsed.cp, parsed.mate),
        bestMove: job.latest?.bestMove ?? null,
      }
      job.latest = ev
      job.onUpdate?.(ev)
    }

    if (line.startsWith('bestmove ')) {
      const parts = line.split(/\s+/)
      const bestMove: string | null = parts[1] && parts[1] !== '(none)' ? parts[1] : null
      const finalEval: EngineEval = job.latest
        ? { ...job.latest, bestMove }
        : {
            fen: job.fen,
            cp: null,
            mate: null,
            depth: 0,
            winPercent: 50,
            bestMove,
          }

      job.latest = finalEval
      job.onUpdate?.(finalEval)
      this.currentJob = null
      job.resolve(finalEval)
      this.drainQueue()
    }
  }

  private flushCurrentJobWithFallback() {
    if (!this.currentJob) return
    const job = this.currentJob
    this.currentJob = null
    job.resolve(
      job.latest ?? {
        fen: job.fen,
        cp: null,
        mate: null,
        depth: 0,
        winPercent: 50,
        bestMove: null,
      }
    )
  }

  private flushMultiPvWithFallback() {
    if (!this.multiPvJob) return
    const job = this.multiPvJob
    this.multiPvJob = null
    job.resolve(Array.from(job.candidates.values()))
  }

  private enqueue(task: () => void) {
    this.queue.push(task)
    if (this.ready) {
      this.drainQueue()
    }
  }

  private drainQueue() {
    if (!this.ready || !this.worker) return
    if (this.currentJob || this.multiPvJob) return
    const next = this.queue.shift()
    if (next) next()
  }

  evaluate(fen: string, depth: number, onUpdate?: EvalCallback): void {
    if (!this.worker) return

    if (this.currentJob) {
      this.worker.postMessage('stop')
      this.flushCurrentJobWithFallback()
    }

    this.enqueue(() => {
      if (!this.worker) return
      const job: PendingJob = {
        fen,
        depth,
        onUpdate,
        resolve: () => {},
        latest: null,
      }
      this.currentJob = job
      this.worker.postMessage('setoption name MultiPV value 1')
      this.worker.postMessage(`position fen ${fen}`)
      this.worker.postMessage(`go depth ${depth}`)
    })
  }

  evaluateOnce(fen: string, depth: number): Promise<EngineEval> {
    return new Promise((resolve) => {
      if (!this.worker) {
        resolve({ fen, cp: null, mate: null, depth: 0, winPercent: 50, bestMove: null })
        return
      }

      this.enqueue(() => {
        if (!this.worker) {
          resolve({ fen, cp: null, mate: null, depth: 0, winPercent: 50, bestMove: null })
          return
        }
        const job: PendingJob = {
          fen,
          depth,
          resolve,
          latest: null,
        }
        this.currentJob = job
        this.worker.postMessage('setoption name MultiPV value 1')
        this.worker.postMessage(`position fen ${fen}`)
        this.worker.postMessage(`go depth ${depth}`)
      })
    })
  }

  evaluateTopMoves(
    fen: string,
    depth: number,
    count = 2
  ): Promise<EnginePvCandidate[]> {
    return new Promise((resolve) => {
      if (!this.worker) {
        resolve([])
        return
      }

      const safeCount = Math.max(1, Math.min(4, count))
      this.enqueue(() => {
        if (!this.worker) {
          resolve([])
          return
        }
        this.multiPvJob = {
          fen,
          resolve,
          candidates: new Map(),
        }
        this.worker.postMessage(`setoption name MultiPV value ${safeCount}`)
        this.worker.postMessage(`position fen ${fen}`)
        this.worker.postMessage(`go depth ${depth}`)
      })
    })
  }

  terminate(): void {
    this.queue = []
    this.flushCurrentJobWithFallback()
    this.flushMultiPvWithFallback()
    if (this.worker) {
      this.worker.postMessage('stop')
      this.worker.terminate()
      this.worker = null
    }
    this.ready = false
  }
}
