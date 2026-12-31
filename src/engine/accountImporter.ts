export async function fetchLatestLichessPgn(username: string): Promise<string> {
  const clean = username.trim()
  if (!clean) throw new Error('Pseudo Lichess requis.')

  const res = await fetch(
    `https://lichess.org/api/games/user/${encodeURIComponent(clean)}?max=1&pgnInJson=false&clocks=false&evals=false`,
    {
      headers: { Accept: 'application/x-chess-pgn' },
    }
  )
  if (!res.ok) {
    throw new Error(`Lichess introuvable ou inaccessible (${res.status}).`)
  }
  const pgn = (await res.text()).trim()
  if (!pgn) throw new Error('Aucune partie trouvée sur ce compte Lichess.')
  return pgn
}

export async function fetchLatestChessComPgn(username: string): Promise<string> {
  const clean = username.trim().toLowerCase()
  if (!clean) throw new Error('Pseudo Chess.com requis.')

  const archivesRes = await fetch(
    `https://api.chess.com/pub/player/${encodeURIComponent(clean)}/games/archives`
  )
  if (!archivesRes.ok) {
    throw new Error(`Joueur Chess.com introuvable (${archivesRes.status}).`)
  }

  const archivesData = (await archivesRes.json()) as { archives?: string[] }
  const archives = archivesData.archives ?? []
  if (archives.length === 0) {
    throw new Error('Aucune archive de parties sur Chess.com.')
  }

  for (let i = archives.length - 1; i >= 0; i--) {
    const monthRes = await fetch(archives[i])
    if (!monthRes.ok) continue
    const monthData = (await monthRes.json()) as { games?: Array<{ pgn?: string }> }
    const games = monthData.games ?? []
    for (let g = games.length - 1; g >= 0; g--) {
      if (games[g]?.pgn) return games[g].pgn as string
    }
  }

  throw new Error('Aucune partie PGN trouvée dans les archives Chess.com.')
}
