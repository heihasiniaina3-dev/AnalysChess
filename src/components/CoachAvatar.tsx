import type { CoachId, CoachMood } from '../engine/coachCommentary'

interface CoachAvatarProps {
  coachId: CoachId
  mood: CoachMood
}

export function CoachAvatar({ coachId, mood }: CoachAvatarProps) {
  const hairColor =
    coachId === 'soavina' ? '#1E293B' : coachId === 'rakoto' ? '#451A03' : '#7C2D12'
  const shirtColor =
    coachId === 'soavina' ? '#2D8A56' : coachId === 'rakoto' ? '#D64545' : '#CA8A04'
  const ringColor =
    mood === 'alert' ? '#D64545' : mood === 'happy' ? '#2D8A56' : '#64748B'

  return (
    <svg
      viewBox="0 0 64 64"
      className="h-11 w-11 shrink-0 rounded-full bg-[#1A201D]"
      style={{ boxShadow: `0 0 0 2px ${ringColor}` }}
      aria-hidden="true"
    >
      <path d="M10 62c2-13 11-20 22-20s20 7 22 20" fill={shirtColor} />
      <circle cx="32" cy="27" r="14" fill="#E8B896" />
      {coachId === 'soavina' && (
        <path d="M18 25c0-10 6-15 14-15s14 5 14 15c-4-4-9-6-14-6s-10 2-14 6Z" fill={hairColor} />
      )}
      {coachId === 'rakoto' && (
        <path d="M19 21c2-8 24-8 26 0v3H19v-3Z" fill={hairColor} />
      )}
      {coachId === 'fara' && (
        <path d="M17 27c0-12 7-17 15-17 9 0 15 6 15 17-3-7-7-10-15-10-7 0-12 3-15 10Z" fill={hairColor} />
      )}
      <circle cx="27" cy="27" r="2" fill="#121614" />
      <circle cx="37" cy="27" r="2" fill="#121614" />
      {mood === 'happy' && (
        <path
          d="M26 33c2 4 10 4 12 0"
          fill="none"
          stroke="#121614"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
      )}
      {mood === 'neutral' && (
        <line x1="27" y1="35" x2="37" y2="35" stroke="#121614" strokeWidth="2.2" strokeLinecap="round" />
      )}
      {mood === 'alert' && (
        <>
          <path
            d="M26 36c2-3 10-3 12 0"
            fill="none"
            stroke="#121614"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <circle cx="51" cy="15" r="7" fill="#D64545" />
          <text x="51" y="18.5" textAnchor="middle" fill="#FFF" fontSize="10" fontWeight="bold">
            !
          </text>
        </>
      )}
    </svg>
  )
}
