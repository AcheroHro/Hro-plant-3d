import React from 'react';
import type { SupportShape } from '../../types/piping';

/** Dibujo de cada soporte visto de frente: el círculo es el caño; lo de abajo o arriba, la estructura */
const PIPE = <circle cx="16" cy="13" r="6" strokeOpacity={0.55} />;
const HUNG = <circle cx="16" cy="22" r="6" strokeOpacity={0.55} />;
const FLOOR = <path d="M4 30h24" strokeWidth={2.6} />;
const BEAM = <path d="M5 3h22" strokeWidth={2.6} />;

const DRAWING: Record<SupportShape, React.ReactNode> = {
  BASE: <>{PIPE}<path d="M9 16.5a7.8 7.8 0 0 0 14 0" /><path d="M13.5 21v8M18.5 21v8" />{FLOOR}</>,
  SHOE: <>{PIPE}<path d="M16 19v9" strokeWidth={2.6} /><path d="M8 29h16" strokeWidth={2.6} /></>,
  DUMMY_LEG: <>{PIPE}<path d="M12.5 18v11M19.5 18v11" />{FLOOR}</>,
  STANCHION: <>{PIPE}<path d="M9 16.5a7.8 7.8 0 0 0 14 0" /><path d="M16 21v2" /><path d="M11 23.5h10" strokeWidth={2.4} /><path d="M13 25v4M19 25v4" />{FLOOR}</>,
  GUIDE: <>{PIPE}<path d="M8 11v9H4M24 11v9h4" strokeWidth={2.4} /><path d="M3 21h26" /></>,
  U_BOLT: <><circle cx="16" cy="15" r="6" strokeOpacity={0.55} /><path d="M8 26V15a8 8 0 0 1 16 0v11" strokeWidth={2.4} /><path d="M4 22h24" strokeWidth={2.6} /></>,
  CLAMP: <>{PIPE}<circle cx="16" cy="13" r="8.2" strokeWidth={2.2} /><path d="M3 11.5h4.5M3 14.5h4.5M24.5 11.5H29M24.5 14.5H29" /><path d="M16 21v8" />{FLOOR}</>,
  ANCHOR: <>{PIPE}<path d="m11 17-4 12M21 17l4 12M16 19v10" strokeWidth={2.2} />{FLOOR}<path d="m12 9 8 8M20 9l-8 8" /></>,
  ROD_HANGER: <>{BEAM}{HUNG}<path d="M16 3v12" /><circle cx="16" cy="22" r="8" /></>,
  SPRING_HANGER: <>{BEAM}{HUNG}<circle cx="16" cy="22" r="8" /><path d="M16 3v2l3.5 1-7 2 7 2-7 2 3.5 1v1" strokeWidth={2} /></>
};

export const SupportIcon: React.FC<{ shape: SupportShape; className?: string }> = ({ shape, className = 'w-8 h-8' }) => (
  <svg viewBox="0 0 32 32" className={className} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {DRAWING[shape]}
  </svg>
);
