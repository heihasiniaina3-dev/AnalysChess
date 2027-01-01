export type ChessPlatform = 'lichess' | 'chesscom'

export interface ImportedGameItem {
  id: string
  platform: ChessPlatform
  white: string
  black: string
  resultLabel: string
  timeControl: string
  dateLabel: string
  pgn: string
}

function formatDate(timestampSecOrMs: number | undefined): string {
  if (!timestampSecOrMs) return 'Date inconnue'
  const ms = timestampSecOrMs > 1e12 ? timestampSecOrMs : timestampSecOrMs * 1000
  return new Date(ms).toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
}

function parsePgnHeader(pgn: string, header: string): string | null {
  const match = pgn.match(new RegExp(`\\[${header}\\s+"([^"]+)"\\]`))
  return match ? match[1] : null
}

function normalizeResultFromPgn(pgn: string, winner?: string): string {
  if (winner === 'white') return '1-0'
  if (winner === 'black') return '0-1'
  const res = parsePgnHeader(pgn, 'Result')
  return res ?? '½-½'
}

export async function fetchLichessGames(
  username: string,
  maxGames = 30
): Promise<ImportedGameItem[]> {
  const clean = username.trim()
  if (!clean) throw new Error('Pseudo Lichess requis.')

  const url = `https://lichess.org/api/games/user/${encodeURIComponent(
    clean
  )}?max=${maxGames}&pgnInJson=true&clocks=false&evals=false`

  const res = await fetch(url, {
    headers: { Accept: 'application/x-ndjson' },
  })

  if (res.status === 404) {
    throw new Error(`Joueur Lichess "${clean}" introuvable.`)
  }
  if (!res.ok) {
    throw new Error(`Erreur Lichess (${res.status}). Réessaie dans un instant.`)
  }

  const rawText = await res.text()
  const lines = rawText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

  const games: ImportedGameItem[] = []

  for (const line of lines) {
    try {
      const obj = JSON.parse(line) as {
        id?: string
        pgn?: string
        speed?: string
        createdAt?: number
        winner?: 'white' | 'black'
        players?: {
          white?: { user?: { name?: string }; aiLevel?: number }
          black?: { user?: { name?: string }; aiLevel?: number }
        }
      }
      if (!obj.pgn) continue

      const white =
        obj.players?.white?.user?.name ??
        (obj.players?.white?.aiLevel ? `Stockfish Niv.${obj.players.white.aiLevel}` : 'Blancs')
      const black =
        obj.players?.black?.user?.name ??
        (obj.players?.black?.aiLevel ? `Stockfish Niv.${obj.players.black.aiLevel}` : 'Noirs')

      games.push({
        id: obj.id ?? `${white}-${black}-${obj.createdAt ?? Math.random()}`,
        platform: 'lichess',
        white,
        black,
        resultLabel: normalizeResultFromPgn(obj.pgn, obj.winner),
        timeControl: obj.speed ?? 'partie',
        dateLabel: formatDate(obj.createdAt),
        pgn: obj.pgn.trim(),
      })
    } catch {
      // Ignore une ligne NDJSON malformée
    }
  }

  if (games.length === 0) {
    throw new Error(`Aucune partie PGN trouvée pour "${clean}" sur Lichess.`)
  }

  return games
}

export async function fetchChessComGames(
  username: string,
  maxMonths = 3,
  maxGames = 40
): Promise<ImportedGameItem[]> {
  const clean = username.trim().toLowerCase()
  if (!clean) throw new Error('Pseudo Chess.com requis.')

  const archivesRes = await fetch(
    `https://api.chess.com/pub/player/${encodeURIComponent(clean)}/games/archives`,
    { headers: { Accept: 'application/json' } }
  )

  if (archivesRes.status === 404) {
    throw new Error(`Joueur Chess.com "${clean}" introuvable.`)
  }
  if (!archivesRes.ok) {
    throw new Error(`Erreur archives Chess.com (${archivesRes.status}).`)
  }

  const archivesData = (await archivesRes.json()) as { archives?: string[] }
  const archives = archivesData.archives ?? []
  if (archives.length === 0) {
    throw new Error(`Aucune archive de parties pour "${clean}" sur Chess.com.`)
  }

  const targetArchives = archives.slice(-maxMonths).reverse()
  const games: ImportedGameItem[] = []

  for (const archiveUrl of targetArchives) {
    if (games.length >= maxGames) break
    const monthRes = await fetch(archiveUrl, { headers: { Accept: 'application/json' } })
    if (!monthRes.ok) continue

    const monthData = (await monthRes.json()) as {
      games?: Array<{
        url?: string
        pgn?: string
        end_time?: number
        time_class?: string
        white?: { username?: string; result?: string }
        black?: { username?: string; result?: string }
      }>
    }

    const monthGames = [...(monthData.games ?? [])].reverse()
    for (const g of monthGames) {
      if (!g.pgn) continue
      const white = g.white?.username ?? 'Blancs'
      const black = g.black?.username ?? 'Noirs'

      let resultLabel = parsePgnHeader(g.pgn, 'Result') ?? '*'
      if (g.white?.result === 'win') resultLabel = '1-0'
      else if (g.black?.result === 'win') resultLabel = '0-1'
      else if (resultLabel === '*') resultLabel = '½-½'

      games.push({
        id: g.url ?? `${white}-${black}-${g.end_time ?? games.length}`,
        platform: 'chesscom',
        white,
        black,
        resultLabel,
        timeControl: g.time_class ?? 'partie',
        dateLabel: formatDate(g.end_time),
        pgn: g.pgn.trim(),
      })

      if (games.length >= maxGames) break
    }
  }

  if (games.length === 0) {
    throw new Error(`Aucune partie PGN trouvée pour "${clean}" sur Chess.com.`)
  }

  return games
}
