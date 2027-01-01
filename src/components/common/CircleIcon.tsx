import type { FC } from 'react';

const lines = {
  home: 'M3 10 12 3l9 7v11h-6v-7H9v7H3z',
  chat: 'M21 12a9 9 0 0 1-13 8l-5 1 1-5A9 9 0 1 1 21 12Z',
  groups: 'M15 20a7 6 0 0 0-13 0 M12 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M16 4q6 4 0 8m1 3q5 0 5 5',
  memories: 'M7 3h14v14H7zM3 7v14h14M7 15l5-5 3 3 2-2 4 4M16 7h.3',
  more: 'M5 12h.2M12 12h.2M19 12h.2',
  admin: 'M12 2 3.5 5v6q0 7 8.5 11Q20.5 18 20.5 11V5zM8.5 12l2 2 5-5',
  compose: 'M12 4H4v16h16v-8M17 3l4 4-10 10H7v-4z',
  bell: 'M4 17h16q-2-3-2-7a6 6 0 0 0-12 0q0 4-2 7M10 20q2 3 4 0M12 3V2',
  arrow: 'm9 6 6 6-6 6', back: 'M21 12H3l7-7M3 12l7 7',
  interests: 'M3 7h5m4 0h9M3 17h10m4 0h4M8 5h4v4H8zM13 15h4v4h-4z',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  video: 'M3 6h12v12H3zM15 10l6-3v10l-6-3',
  calls: 'M4 3h5l1 5-2 2q1 3 6 6l2-2 5 1v5q-1 2-5 1C9 19 5 15 3 8Q2 4 4 3z',
  location: 'M12 22Q4 14 4 10a8 8 0 1 1 16 0q0 4-8 12M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  attach: 'M12 7v10M7 12h10M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0',
  mic: 'M9 5a3 3 0 1 1 6 0v6a3 3 0 1 1-6 0zM5 10v1a7 7 0 1 0 14 0v-1M12 18v4M9 22h6',
  send: 'M21 3 3 10l8 3 3 8zM11 13 21 3',
  relationship: 'M12 21 4 13C-3 5 7 0 12 7 17 0 27 5 20 13Z',
  calendar: 'M3 5h18v16H3zM3 10h18M8 3v4m8-4v4',
  settings: 'M5 5h14v14H5zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m14 0h3M2 15h3m14 0h3',
  privacy: 'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3',
  external: 'M6 18 18 6H7M18 6v11',
};
export type IconName = keyof typeof lines;
export const CircleIcon: FC<{ name: IconName; size?: number }> = ({ name, size = 20 }) => (
  <svg width={size} height={size} aria-hidden="true" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth={name === 'more' ? 3.6 : 1.8}
    strokeLinecap="round" strokeLinejoin="round"><path d={lines[name]} /></svg>
);
