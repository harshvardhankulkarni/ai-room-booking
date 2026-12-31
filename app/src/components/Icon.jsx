import React from 'react';

// Small line icons for the navigation (24×24, drawn with the current text colour).
const PATHS = {
  today: 'M4 6h16v14H4zM4 10h16M9 3v4M15 3v4M8 14h3v3H8z',
  schedule: 'M3 5h18v15H3zM3 10h18M9 10v10M15 10v10',
  meetings: 'M8 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M3 20c0-3.3 3.6-5.5 8-5.5s8 2.2 8 5.5M17 4.5a3 3 0 0 1 0 5.6M19.5 14.6c1.6.8 2.5 2 2.5 3.4',
  reports: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  admin: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 1 0 0-7M19.4 13.5l1.6 1.2-2 3.4-1.9-.7a7 7 0 0 1-2 1.2L14.8 21h-4l-.3-2.4a7 7 0 0 1-2-1.2l-1.9.7-2-3.4 1.6-1.2a7 7 0 0 1 0-2.6L4.6 9.5l2-3.4 1.9.7a7 7 0 0 1 2-1.2L10.8 3h4l.3 2.4a7 7 0 0 1 2 1.2l1.9-.7 2 3.4-1.6 1.2a7 7 0 0 1 0 2.6',
  help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M9.5 9.3a2.6 2.6 0 0 1 5 .9c0 1.7-2.5 2.3-2.5 3.8M12 17.2v.1',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  signout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h11',
  plus: 'M12 5v14M5 12h14',
};

export default function Icon({ name, size = 22 }) {
  return (
    <svg className="icon-svg" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
