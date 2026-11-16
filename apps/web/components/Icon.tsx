/** Original line icons (24px grid, 1.75 stroke, currentColor). Decorative: always aria-hidden. */
const PATHS = {
  home: 'M4 11l8-6.5 8 6.5M6 9.5V20h12V9.5',
  list: 'M8.5 7h11M8.5 12h11M8.5 17h11M4.5 7h.01M4.5 12h.01M4.5 17h.01',
  wallet: 'M6 6.5l9-2.5 1 2.5M3.5 8.5a2 2 0 012-2h13a2 2 0 012 2v9a2 2 0 01-2 2h-13a2 2 0 01-2-2zM16 13h4.5',
  key: 'M10.5 12.5L19 4M16 7l2.5 2.5M14 9l2 2M11.5 15a3.5 3.5 0 11-7 0 3.5 3.5 0 017 0z',
  hook: 'M12 4v6M8 7l4-3 4 3M5 13v3a4 4 0 004 4h6a4 4 0 004-4v-3',
  gear: 'M12 15a3 3 0 100-6 3 3 0 000 6zM12 2.5v3M12 18.5v3M21.5 12h-3M5.5 12h-3M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1M18.7 18.7l-2.1-2.1M7.4 7.4L5.3 5.3',
  users:
    'M2.5 20a6.5 6.5 0 0113 0M12.5 8.5a3.5 3.5 0 11-7 0 3.5 3.5 0 017 0zM16 5.2a3.5 3.5 0 010 6.6M18 14a6.5 6.5 0 013.5 6',
  chart: 'M4 20V10M10 20V4M16 20v-7M21 20H3',
  user: 'M5 20a7 7 0 0114 0M15.5 8a3.5 3.5 0 11-7 0 3.5 3.5 0 017 0z',
  shield: 'M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3zM9 12l2 2 4-4',
  lock: 'M8.5 10.5V8a3.5 3.5 0 017 0v2.5M7.5 10.5h9a2.5 2.5 0 012.5 2.5v5a2.5 2.5 0 01-2.5 2.5h-9A2.5 2.5 0 015 18v-5a2.5 2.5 0 012.5-2.5z',
  clock: 'M12 7.5V12l3 2M20.5 12a8.5 8.5 0 11-17 0 8.5 8.5 0 0117 0z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  chevron: 'M9.5 6l6 6-6 6',
  bank: 'M3 10l9-6 9 6M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18',
  bolt: 'M13 3L5 14h6l-1 7 8-11h-6l1-7z',
  link: 'M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1',
  flask: 'M9.5 3.5h5M10 3.5v6L5 18.5a1.5 1.5 0 001.3 2h11.4a1.5 1.5 0 001.3-2L14 9.5v-6M7.5 15h9',
  refund: 'M4 9h11a5 5 0 010 10H9M7.5 5.5L4 9l3.5 3.5',
  inbox: 'M3.5 13.5h5l1.5 2.5h4l1.5-2.5h5M5.5 5h13l2 8.5V18a1.5 1.5 0 01-1.5 1.5h-14A1.5 1.5 0 013.5 18v-4.5z',
  alert: 'M12 9v4M12 16.5h.01M10.3 4.3L2.8 17.5A2 2 0 004.5 20.5h15a2 2 0 001.7-3L13.7 4.3a2 2 0 00-3.4 0z',
  admin: 'M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3zM12 8v4M12 15h.01',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 4l-3 16',
  logout: 'M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3M10 16l-4-4 4-4M6 12h10',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
