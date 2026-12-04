type P = { size?: number };
const svg = (size: number, d: React.ReactNode) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">{d}</svg>
);
export const Logo = ({ size = 32 }: P) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 32 32">
    <rect width="32" height="32" rx="9" fill="var(--accent)" />
    <path d="M9 12.5a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2a5 5 0 0 1-5 5h-3l-4 3.5V19A5 5 0 0 1 9 14.5z" fill="var(--bg-0)" />
  </svg>
);
export const Hash = ({ size = 18 }: P) => svg(size, <><path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16" /></>);
export const Speaker = ({ size = 18 }: P) => svg(size, <><path d="M11 5 6 9H3v6h3l5 4z" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /></>);
export const Phone = ({ size = 18 }: P) => svg(size, <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />);
export const Mic = ({ size = 18, off = false }: P & { off?: boolean }) => svg(size, <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" />{off && <path d="M3 3l18 18" />}</>);
export const Gear = ({ size = 18 }: P) => svg(size, <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>);
export const Keypad = ({ size = 18 }: P) => svg(size, <>{[6, 12, 18].flatMap((y) => [6, 12, 18].map((x) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.2" />))}</>);
export const Chevron = ({ size = 18 }: P) => svg(size, <path d="m6 9 6 6 6-6" />);
export const Headphones = ({ size = 18, off = false }: P & { off?: boolean }) => svg(size, <><path d="M4 15v-3a8 8 0 0 1 16 0v3" /><rect x="3" y="14" width="4" height="6" rx="1.5" /><rect x="17" y="14" width="4" height="6" rx="1.5" />{off && <path d="M3 3l18 18" />}</>);
export const Plus = ({ size = 18 }: P) => svg(size, <path d="M12 5v14M5 12h14" />);
export const HangUp = ({ size = 20 }: P) => svg(size, <path d="M3 15c5-5 13-5 18 0l-2.5 2.5-3.5-1.5v-3a10 10 0 0 0-6 0v3L5.5 17.5z" />);
export const Shield = ({ size = 18 }: P) => svg(size, <><path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z" /><path d="m9 12 2 2 4-4" /></>);
export const Smile = ({ size = 18 }: P) => svg(size, <><circle cx="12" cy="12" r="9" /><path d="M8.5 14a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01" /></>);
export const Reply = ({ size = 18 }: P) => svg(size, <path d="M10 8 5 12l5 4M5 12h9a5 5 0 0 1 5 5v1" />);
export const Forward = ({ size = 18 }: P) => svg(size, <path d="m14 8 5 4-5 4M19 12h-9a5 5 0 0 0-5 5v1" />);
export const More = ({ size = 18 }: P) => svg(size, <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>);
export const Pin = ({ size = 18 }: P) => svg(size, <path d="M9 4h6l-1 6 3 3H7l3-3zM12 13v8" />);
export const Bell = ({ size = 18 }: P) => svg(size, <path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4" />);
export const Users = ({ size = 18 }: P) => svg(size, <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6.5 6.5 0 0 1 3.5 6" /></>);
export const Bookmark = ({ size = 18 }: P) => svg(size, <path d="M6 3h12v18l-6-4-6 4z" />);
export const Close = ({ size = 18 }: P) => svg(size, <path d="M6 6l12 12M18 6 6 18" />);
export const Wave = ({ size = 18 }: P) => svg(size, <path d="M7 11V6a1.5 1.5 0 0 1 3 0v4M10 10V4.5a1.5 1.5 0 0 1 3 0V10M13 10V5.5a1.5 1.5 0 0 1 3 0V12M16 9a1.5 1.5 0 0 1 3 0v5a7 7 0 0 1-12.5 4.3L4 14.5a1.5 1.5 0 0 1 2.4-1.8L7 13.5" />);
