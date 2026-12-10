// Значки «Учить слова» — контуры холста (design/night-studio/screens/wl.js, icons.js) в той же сетке 24 × 24 и толщине,
// что components/icons.tsx.
import type { ReactNode } from 'react';

function Glyph({ children }: { children: ReactNode }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;
}

export const HintIcon = () => <Glyph><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.4 1 1.1 1 1.9V16h5v-.2c0-.8.4-1.5 1-1.9A6 6 0 0 0 12 3z" /></Glyph>;
export const MeetIcon = () => <Glyph><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M7 10h10M7 14h6" /></Glyph>;
export const RecognizeIcon = () => <Glyph><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" /></Glyph>;
export const BuildIcon = () => <Glyph><rect x="3" y="7" width="7" height="10" rx="2" /><rect x="14" y="7" width="7" height="10" rx="2" /></Glyph>;
export const WriteIcon = () => <Glyph><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z" /><path d="M13.5 6.5l4 4" /></Glyph>;
export const TranslateIcon = () => <Glyph><path d="M4 5h9M8.5 3v2M6 5c.5 3 2.5 5.5 5 7M11 5c-.8 3.5-3.3 6.5-7 8" /><path d="M12.5 21l4-9 4 9M14 18h5" /></Glyph>;
export const EraseIcon = () => <Glyph><path d="M21 5H8l-6 7 6 7h13a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1z" /><path d="M17 9l-6 6M11 9l6 6" /></Glyph>;
export const MicIcon = () => <Glyph><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" /></Glyph>;
export const MicOffIcon = () => <Glyph><path d="M15 10V6a3 3 0 0 0-5.6-1.5M9 9v2a3 3 0 0 0 4.8 2.4M5.5 11a6.5 6.5 0 0 0 10.6 5M18.5 11a6.5 6.5 0 0 1-.5 2.5M12 17.5V21M8.5 21h7M3 3l18 18" /></Glyph>;
