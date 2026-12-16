export function MaistroLogo({ className = "size-6" }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="maistro-shaft" x1="10" y1="54" x2="46" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#4F46E5" />
          <stop offset="100%" stopColor="#818CF8" />
        </linearGradient>
        <linearGradient id="maistro-star" x1="38" y1="6" x2="58" y2="26" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FDE047" />
          <stop offset="100%" stopColor="#F59E0B" />
        </linearGradient>
      </defs>
      <path
        d="M13 24C18 14 29 9 40 11"
        stroke="#6366F1"
        strokeOpacity="0.48"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path
        d="M22 51C36 53 49 45 53 31"
        stroke="#6366F1"
        strokeOpacity="0.48"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path d="M10 54L19 45" stroke="#4338CA" strokeWidth="8" strokeLinecap="round" />
      <path d="M17.5 46.5L44.5 19.5" stroke="url(#maistro-shaft)" strokeWidth="4.5" strokeLinecap="round" />
      <path
        d="M47 5L50 13.5L58.5 16.5L50 19.5L47 28L44 19.5L35.5 16.5L44 13.5L47 5Z"
        fill="url(#maistro-star)"
      />
    </svg>
  );
}
