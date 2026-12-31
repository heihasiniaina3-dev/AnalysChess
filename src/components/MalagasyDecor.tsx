export function LambaStripe({ className = '' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 240 12"
      className={`w-full h-3 overflow-hidden ${className}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <rect width="240" height="12" fill="#1D1814" />
      <path
        d="M0 6 L12 0 L24 6 L36 0 L48 6 L60 0 L72 6 L84 0 L96 6 L108 0 L120 6 L132 0 L144 6 L156 0 L168 6 L180 0 L192 6 L204 0 L216 6 L228 0 L240 6"
        fill="none"
        stroke="#D9822B"
        strokeWidth="2"
      />
      <path
        d="M0 10 L12 4 L24 10 L36 4 L48 10 L60 4 L72 10 L84 4 L96 10 L108 4 L120 10 L132 4 L144 10 L156 4 L168 10 L180 4 L192 10 L204 4 L216 10 L228 4 L240 10"
        fill="none"
        stroke="#2D8A56"
        strokeWidth="1.5"
        opacity="0.85"
      />
    </svg>
  )
}

export function BaobabHeroBackdrop() {
  return (
    <svg
      viewBox="0 0 900 180"
      className="w-full h-36 sm:h-44 rounded-2xl border border-amber-700/40 bg-gradient-to-b from-[#2A1B12] via-[#1F1712] to-[#14110E]"
      preserveAspectRatio="xMidYMax slice"
      aria-hidden="true"
    >
      {/* Soleil ocre */}
      <circle cx="710" cy="56" r="34" fill="#D9822B" opacity="0.28" />
      <circle cx="710" cy="56" r="22" fill="#E59A3C" opacity="0.45" />

      {/* Dunes latérite */}
      <path
        d="M0 152 Q220 124 450 148 T900 138 L900 180 L0 180 Z"
        fill="#3B2316"
        opacity="0.75"
      />

      {/* Baobab gauche */}
      <path
        d="M95 162 C98 128 92 98 78 72 L92 70 C102 90 106 106 112 106 C118 106 124 88 134 68 L148 72 C134 98 128 128 132 162 Z"
        fill="#5A3321"
      />
      <ellipse cx="113" cy="64" rx="52" ry="18" fill="#2D6A4F" opacity="0.85" />

      {/* Baobab central (plus grand) */}
      <path
        d="M365 165 C372 118 364 82 342 46 L362 42 C376 70 384 92 394 92 C404 92 414 68 428 40 L448 46 C426 82 420 118 428 165 Z"
        fill="#6D3E26"
      />
      <ellipse cx="395" cy="36" rx="74" ry="22" fill="#2D8A56" opacity="0.9" />

      {/* Baobab droite */}
      <path
        d="M615 163 C618 132 612 106 598 84 L610 81 C620 98 625 112 632 112 C639 112 645 96 654 80 L666 84 C653 106 648 132 652 163 Z"
        fill="#5A3321"
      />
      <ellipse cx="633" cy="75" rx="46" ry="15" fill="#2D6A4F" opacity="0.8" />
    </svg>
  )
}

export function LemurBadge({ className = 'w-14 h-14' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 80 80"
      className={className}
      role="img"
      aria-label="Lémurien Maky"
    >
      {/* Queue annelée */}
      <path
        d="M52 56 C70 54 74 34 62 24"
        fill="none"
        stroke="#F4EFE6"
        strokeWidth="7"
        strokeLinecap="round"
      />
      <path
        d="M63 51 C70 47 72 39 69 33"
        fill="none"
        stroke="#14110E"
        strokeWidth="6.5"
        strokeLinecap="round"
      />
      {/* Corps */}
      <ellipse cx="40" cy="52" rx="14" ry="17" fill="#9E9589" />
      <ellipse cx="40" cy="55" rx="8" ry="11" fill="#F4EFE6" opacity="0.85" />
      {/* Tête */}
      <ellipse cx="34" cy="30" rx="13" ry="11" fill="#F4EFE6" />
      {/* Oreilles */}
      <circle cx="24" cy="22" r="5" fill="#14110E" />
      <circle cx="44" cy="22" r="5" fill="#14110E" />
      {/* Museau et yeux */}
      <ellipse cx="34" cy="33" rx="6" ry="4" fill="#14110E" />
      <circle cx="29" cy="29" r="3" fill="#14110E" />
      <circle cx="39" cy="29" r="3" fill="#14110E" />
      <circle cx="29.8" cy="28.2" r="1.1" fill="#F4EFE6" />
      <circle cx="39.8" cy="28.2" r="1.1" fill="#F4EFE6" />
    </svg>
  )
}
