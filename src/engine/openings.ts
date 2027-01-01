export type OpeningBook = Record<string, string>

const FR: Record<string, string> = {
  'Sicilian Defense': 'la défense sicilienne', 'French Defense': 'la défense française',
  'Caro-Kann Defense': 'la défense Caro-Kann', 'Italian Game': 'la partie italienne',
  'Ruy Lopez': 'la partie espagnole', "Queen's Gambit": 'le gambit dame',
  "Queen's Gambit Declined": 'le gambit dame refusé', "Queen's Gambit Accepted": 'le gambit dame accepté',
  "King's Gambit": 'le gambit du roi', "King's Indian Defense": 'la défense est-indienne',
  'Scandinavian Defense': 'la défense scandinave', 'English Opening': 'l’ouverture anglaise',
  'Slav Defense': 'la défense slave', 'Scotch Game': 'la partie écossaise',
  'Nimzo-Indian Defense': 'la défense nimzo-indienne', 'London System': 'le système de Londres',
  "King's Pawn Game": 'l’ouverture du pion roi', "Queen's Pawn Game": 'l’ouverture du pion dame',
}

const key = (fen: string) => fen.split(' ').slice(0, 4).join(' ')

// Nom de l'ouverture seulement si la position actuelle est connue de la théorie
export function openingName(book: OpeningBook, fen: string): string | null {
  const name = book[key(fen)]
  if (!name) return null
  const [family, ...rest] = name.split(': ')
  const french = FR[family] ?? family
  return rest.length ? `${french}, variante ${rest.join(', ')}` : french
}

const PIECES: Record<string, string> = { K: 'roi', Q: 'dame', R: 'tour', B: 'fou', N: 'cavalier' }

// Rend la notation lisible à voix haute : "Nxf3+" devient "cavalier prend f3 échec"
export function toSpeech(text: string): string {
  return text
    .replace(/O-O-O/g, 'grand roque')
    .replace(/O-O/g, 'petit roque')
    .replace(
      /\b([KQRBN])([a-h]?[1-8]?)(x?)([a-h][1-8])/g,
      (_, p, from, x, to) => `${PIECES[p]} ${from} ${x ? 'prend ' : ''}${to}`
    )
    .replace(/\b([a-h])x([a-h][1-8])/g, '$1 prend $2')
    .replace(/#/g, ' mat')
    .replace(/\+(?!\d)/g, ' échec')
}
