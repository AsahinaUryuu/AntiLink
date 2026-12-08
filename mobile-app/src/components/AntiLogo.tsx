import React from 'react';

export const AntiLogo: React.FC<{ size?: number }> = ({ size = 28 }) => {
  const uid = React.useId().replace(/:/g, '');
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-label="Antigravity">
      <defs>
        <linearGradient id={`ag-main-${uid}`} x1="6" y1="42" x2="42" y2="10" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3B82F6" />
          <stop offset="28%" stopColor="#14B8A6" />
          <stop offset="52%" stopColor="#FACC15" />
          <stop offset="76%" stopColor="#F97316" />
          <stop offset="100%" stopColor="#6366F1" />
        </linearGradient>
        <linearGradient id={`ag-inner-${uid}`} x1="12" y1="36" x2="38" y2="36" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38BDF8" />
          <stop offset="50%" stopColor="#F59E0B" />
          <stop offset="100%" stopColor="#3B82F6" />
        </linearGradient>
      </defs>
      <path
        d="M8.5 40.5C13.5 31 19 10 24 8.5C29 10 34.5 31 39.5 40.5C36.5 42 32.5 38 29.2 33.4C27.2 30.6 25.5 28.8 24 28.8C22.5 28.8 20.8 30.6 18.8 33.4C15.5 38 11.5 42 8.5 40.5Z"
        fill={`url(#ag-main-${uid})`}
      />
      <path
        d="M17.2 33.2C19.6 28.5 22 25.4 24 25.4C26 25.4 28.4 28.5 30.8 33.2C28.4 30.4 26.2 29 24 29C21.8 29 19.6 30.4 17.2 33.2Z"
        fill={`url(#ag-inner-${uid})`}
        opacity="0.88"
      />
    </svg>
  );
};

export const BotMascotSvg: React.FC<{ size?: number }> = ({ size = 44 }) => {
  const uid = React.useId().replace(/:/g, '');
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={`bot-head-${uid}`} x1="12" y1="12" x2="52" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="70%" stopColor="#E6E9F4" />
          <stop offset="100%" stopColor="#C9D0E5" />
        </linearGradient>
        <linearGradient id={`bot-visor-${uid}`} x1="16" y1="24" x2="48" y2="42" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#262C3E" />
          <stop offset="100%" stopColor="#141824" />
        </linearGradient>
      </defs>
      {/* Antenna */}
      <rect x="30" y="6" width="4" height="9" rx="2" fill="#B5BED9" />
      <circle cx="32" cy="6" r="4" fill="#635EE8" />
      {/* Side ears */}
      <rect x="6" y="26" width="6" height="14" rx="3" fill="#B9C2DD" />
      <rect x="52" y="26" width="6" height="14" rx="3" fill="#B9C2DD" />
      {/* Head body */}
      <rect x="11" y="14" width="42" height="36" rx="13" fill={`url(#bot-head-${uid})`} stroke="#FFFFFF" strokeWidth="1.5" />
      {/* Visor screen */}
      <rect x="17" y="22" width="30" height="18" rx="7" fill={`url(#bot-visor-${uid})`} />
      {/* Glowing eyes */}
      <rect x="23" y="28" width="5" height="7" rx="2.5" fill="#5CE7B6" />
      <rect x="36" y="28" width="5" height="7" rx="2.5" fill="#5CE7B6" />
      {/* Smile highlight */}
      <path d="M27 44.5C29.5 46.2 34.5 46.2 37 44.5" stroke="#8C95B5" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
};
