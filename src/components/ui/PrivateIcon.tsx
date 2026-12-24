/** 14 px filled padlock marking a private ticket. */
export function PrivateIcon({ className = '' }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      role="img"
      aria-label="Private"
      className={`inline-block shrink-0 text-gray-400 ${className}`}
    >
      <title>Private</title>
      <rect x="4" y="10" width="16" height="12" rx="3" fill="currentColor" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" stroke="currentColor" strokeWidth={2} />
    </svg>
  );
}
