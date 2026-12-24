import React, { useId } from 'react';
import { PieceIconKind } from '../../core/specs/paletteItems';

/** Paleta metálica de 5 tonos por familia: borde, sombra inferior, cuerpo, brillo y reflejo */
interface Tone {
  edge: string;
  dark: string;
  body: string;
  hi: string;
  light: string;
}

const STEEL: Tone = { edge: '#091f2e', dark: '#215473', body: '#4a98c4', hi: '#8dd2f5', light: '#dcf3ff' };
const ELBOW: Tone = { edge: '#052620', dark: '#186350', body: '#2ea888', hi: '#6ee7c4', light: '#d0faec' };
const TEE: Tone = { edge: '#332003', dark: '#8c5a0d', body: '#d69524', hi: '#f7ca65', light: '#fef1c7' };
const REDUCER: Tone = { edge: '#042730', dark: '#0f6a7a', body: '#22b2c7', hi: '#7be7f5', light: '#d6f9fe' };
const FLANGE: Tone = { edge: '#1f1038', dark: '#54348f', body: '#8b63d4', hi: '#c2a6f5', light: '#ece2ff' };
const VALVE: Tone = { edge: '#3b0b16', dark: '#8f1d35', body: '#dc3d5c', hi: '#ff8ca2', light: '#ffe0e7' };
const INSTRUMENT: Tone = { edge: '#062a2a', dark: '#12605f', body: '#1fa3a0', hi: '#74e0dc', light: '#d5f8f6' };
const CLOSE: Tone = { edge: '#131b24', dark: '#485566', body: '#8292a6', hi: '#bac7d6', light: '#eef3f8' };

const TONE: Record<PieceIconKind, Tone> = {
  pipe: STEEL,
  coupling: STEEL,
  elbow90: ELBOW,
  elbow45: ELBOW,
  elbowStreet: ELBOW,
  teeRun: TEE,
  teeBranch: TEE,
  teeReducing: TEE,
  olet: TEE,
  reducerConcentric: REDUCER,
  reducerEccentric: REDUCER,
  flangeWN: FLANGE,
  flangeSO: FLANGE,
  flangeBlind: CLOSE,
  flangePair: FLANGE,
  valveGate: VALVE,
  valveGlobe: VALVE,
  valveBall: VALVE,
  valveCheck: VALVE,
  valveButterfly: VALVE,
  valvePlug: VALVE,
  valve: VALVE,
  cap: CLOSE,
  gauge: INSTRUMENT,
  transmitter: INSTRUMENT,
  flowMeter: INSTRUMENT,
  instrument: INSTRUMENT
};

interface GradIds {
  v: string; // gradiente vertical (tubo horizontal)
  h: string; // gradiente horizontal (tubo vertical / brida)
  sv: string; // acero horizontal
  rad: string; // domo / esfera
}

/** Tubo sombreado con borde metálico, sombra inferior, cuerpo y brillo especular cilíndrico */
const Tube: React.FC<{ d: string; w?: number; t: Tone; cap?: 'butt' | 'round'; vertical?: boolean }> = ({
  d,
  w = 8,
  t,
  cap = 'butt',
  vertical = false
}) => (
  <>
    <path d={d} fill="none" stroke={t.edge} strokeWidth={w + 0.8} strokeLinecap={cap} strokeLinejoin="round" />
    <path d={d} fill="none" stroke={t.dark} strokeWidth={w - 1.2} strokeLinecap={cap} strokeLinejoin="round" />
    <path
      d={d}
      fill="none"
      stroke={t.body}
      strokeWidth={Math.max(2, w * 0.62)}
      strokeLinecap={cap}
      strokeLinejoin="round"
      transform={vertical ? `translate(-${(w * 0.08).toFixed(2)} 0)` : `translate(0 -${(w * 0.08).toFixed(2)})`}
    />
    <path
      d={d}
      fill="none"
      stroke={t.hi}
      strokeWidth={Math.max(1.4, w * 0.34)}
      strokeLinecap={cap}
      strokeLinejoin="round"
      opacity={0.9}
      transform={vertical ? `translate(-${(w * 0.16).toFixed(2)} 0)` : `translate(0 -${(w * 0.16).toFixed(2)})`}
    />
    <path
      d={d}
      fill="none"
      stroke={t.light}
      strokeWidth={Math.max(0.9, w * 0.14)}
      strokeLinecap={cap}
      strokeLinejoin="round"
      opacity={0.9}
      transform={vertical ? `translate(-${(w * 0.22).toFixed(2)} 0)` : `translate(0 -${(w * 0.22).toFixed(2)})`}
    />
  </>
);

/** Tramo de caño auxiliar en acero para extremos de válvulas, bridas y olets */
const SteelStub: React.FC<{ d: string; w?: number }> = ({ d, w = 6.5 }) => <Tube d={d} w={w} t={STEEL} />;

/** Pieza maciza con gradiente metálico, borde mecanizado y arista de brillo */
const Solid: React.FC<{ points: string; t: Tone; fill?: string; shine?: string }> = ({ points, t, fill, shine }) => (
  <>
    <polygon points={points} fill={fill ?? t.body} stroke={t.edge} strokeWidth={1} strokeLinejoin="round" />
    {shine && <polyline points={shine} fill="none" stroke={t.light} strokeWidth={1.3} strokeLinecap="round" opacity={0.82} />}
  </>
);

/** Disco de brida mecanizada de canto con resalto RF y marcas de bulones */
const Disc: React.FC<{ x: number; t: Tone; g: GradIds; w?: number; face?: -1 | 0 | 1; bolts?: boolean }> = ({
  x,
  t,
  g,
  w = 4.2,
  face = 1,
  bolts = true
}) => (
  <>
    {face !== 0 && (
      <rect
        x={face === 1 ? x + w - 0.2 : x - 1.5}
        y={6.2}
        width={1.7}
        height={11.6}
        rx={0.4}
        fill={t.hi}
        stroke={t.edge}
        strokeWidth={0.6}
      />
    )}
    <rect x={x} y={1.8} width={w} height={20.4} rx={0.9} fill={`url(#${g.v})`} stroke={t.edge} strokeWidth={1} />
    <line x1={x + 1.1} y1={3} x2={x + 1.1} y2={21} stroke={t.light} strokeWidth={0.9} opacity={0.8} />
    {bolts && (
      <>
        <circle cx={x + w / 2} cy={4.4} r={0.85} fill={t.edge} opacity={0.8} />
        <circle cx={x + w / 2} cy={19.6} r={0.85} fill={t.edge} opacity={0.8} />
      </>
    )}
  </>
);

/** Cuerpo de válvula bridada con gradiente fundido y caras mecanizadas */
const ValveBody: React.FC<{ t: Tone; g: GradIds; ends?: boolean }> = ({ t, g, ends = true }) => (
  <>
    <SteelStub d="M1 15 H5" w={6.2} />
    <SteelStub d="M27 15 H31" w={6.2} />
    <polygon points="6.2,9.2 16,15 6.2,20.8" fill={`url(#${g.v})`} stroke={t.edge} strokeWidth={1} strokeLinejoin="round" />
    <polygon points="25.8,9.2 16,15 25.8,20.8" fill={`url(#${g.v})`} stroke={t.edge} strokeWidth={1} strokeLinejoin="round" />
    <polyline points="7.5,11.6 12.6,14.2" fill="none" stroke={t.light} strokeWidth={1.15} strokeLinecap="round" opacity={0.85} />
    <polyline points="24.5,11.6 19.4,14.2" fill="none" stroke={t.light} strokeWidth={1.15} strokeLinecap="round" opacity={0.65} />
    {ends && (
      <>
        <rect x={4.3} y={7.6} width={2.3} height={14.8} rx={0.6} fill={`url(#${g.sv})`} stroke={t.edge} strokeWidth={0.8} />
        <rect x={25.4} y={7.6} width={2.3} height={14.8} rx={0.6} fill={`url(#${g.sv})`} stroke={t.edge} strokeWidth={0.8} />
        <circle cx={5.45} cy={9.6} r={0.6} fill={t.edge} />
        <circle cx={5.45} cy={20.4} r={0.6} fill={t.edge} />
        <circle cx={26.55} cy={9.6} r={0.6} fill={t.edge} />
        <circle cx={26.55} cy={20.4} r={0.6} fill={t.edge} />
      </>
    )}
  </>
);

/** Bonete, vástago cromado y volante industrial */
const Wheel: React.FC<{ t: Tone; g: GradIds }> = ({ t, g }) => (
  <>
    <rect x={14} y={8.8} width={4} height={4.4} rx={0.8} fill={`url(#${g.h})`} stroke={t.edge} strokeWidth={0.8} />
    <line x1={16} y1={9.2} x2={16} y2={4.4} stroke="#cbd5e1" strokeWidth={1.8} />
    <line x1={16} y1={9.2} x2={16} y2={4.4} stroke={t.edge} strokeWidth={0.6} />
    <rect x={9.2} y={2} width={13.6} height={2.8} rx={1.4} fill={t.light} stroke={t.edge} strokeWidth={0.9} />
    <line x1={11} y1={2.9} x2={21} y2={2.9} stroke="#fff" strokeWidth={0.8} opacity={0.8} />
  </>
);

/** Vástago y palanca de cuarto de vuelta con empuñadura */
const Lever: React.FC<{ t: Tone; g: GradIds }> = ({ t, g }) => (
  <>
    <rect x={14.2} y={9.5} width={3.6} height={3.6} rx={0.7} fill={`url(#${g.h})`} stroke={t.edge} strokeWidth={0.8} />
    <line x1={16} y1={10} x2={16} y2={5.5} stroke="#cbd5e1" strokeWidth={1.8} />
    <rect x={14.4} y={3.4} width={14.4} height={2.7} rx={1.35} fill={t.light} stroke={t.edge} strokeWidth={0.9} />
    <rect x={21.5} y={3.7} width={6.8} height={2.1} rx={1} fill={t.body} opacity={0.85} />
  </>
);

function draw(kind: PieceIconKind, t: Tone, g: GradIds): React.ReactNode {
  switch (kind) {
    case 'pipe':
      return (
        <>
          <Tube d="M2 12 H28.5" w={9.4} t={t} />
          <ellipse cx={28.6} cy={12} rx={2.1} ry={4.6} fill={t.dark} stroke={t.light} strokeWidth={0.85} />
          <ellipse cx={28.6} cy={12} rx={1.15} ry={3.1} fill={t.edge} />
        </>
      );
    case 'coupling':
      return (
        <>
          <Tube d="M1 12 H31" w={7} t={t} />
          <rect x={8.8} y={5.2} width={14.4} height={13.6} rx={1.6} fill={`url(#${g.v})`} stroke={t.edge} strokeWidth={1} />
          <line x1={10.2} y1={7.8} x2={21.8} y2={7.8} stroke={t.light} strokeWidth={1.3} strokeLinecap="round" opacity={0.85} />
          <line x1={16} y1={5.2} x2={16} y2={18.8} stroke={t.edge} strokeWidth={0.8} opacity={0.65} />
          <line x1={16.8} y1={5.8} x2={16.8} y2={18.2} stroke={t.light} strokeWidth={0.6} opacity={0.45} />
        </>
      );
    case 'elbow90':
      return (
        <>
          <Tube d="M3 19 H12 A10 10 0 0 0 22 9 V2.5" w={8.4} t={t} />
          <line x1={3.4} y1={14.8} x2={3.4} y2={23.2} stroke={t.light} strokeWidth={1} opacity={0.7} />
          <line x1={17.8} y1={2.8} x2={26.2} y2={2.8} stroke={t.light} strokeWidth={1} opacity={0.7} />
        </>
      );
    case 'elbow45':
      return (
        <>
          <Tube d="M2.2 18 H11 Q15.5 18 18.5 15 L27.8 5.7" w={8.4} t={t} />
          <line x1={2.6} y1={13.8} x2={2.6} y2={22.2} stroke={t.light} strokeWidth={1} opacity={0.7} />
        </>
      );
    case 'elbowStreet':
      return (
        <>
          <Tube d="M3 19 H12 A10 10 0 0 0 22 9 V2.5" w={7.4} t={t} />
          <rect x={16.3} y={1.4} width={11.4} height={5.2} rx={1.1} fill={`url(#${g.h})`} stroke={t.edge} strokeWidth={1} />
          <line x1={18} y1={3} x2={26} y2={3} stroke={t.light} strokeWidth={1} opacity={0.85} />
        </>
      );
    case 'teeRun':
      return (
        <>
          <Tube d="M16 15.5 V2" w={8.2} t={t} vertical />
          <Tube d="M2 16 H30" w={8.2} t={t} />
          <polyline points="23.5,12.8 27.8,16 23.5,19.2" fill="none" stroke="#fff" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
        </>
      );
    case 'teeBranch':
      return (
        <>
          <Tube d="M16 15.5 V2" w={8.2} t={t} vertical />
          <Tube d="M2 16 H30" w={8.2} t={t} />
          <polyline points="12.8,7.2 16,3 19.2,7.2" fill="none" stroke="#fff" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
        </>
      );
    case 'teeReducing':
      return (
        <>
          <Tube d="M16 15.5 V2" w={5.2} t={t} vertical />
          <Tube d="M2 16 H30" w={9.2} t={t} />
          <rect x={12.4} y={10.2} width={7.2} height={2.4} rx={0.6} fill={t.hi} stroke={t.edge} strokeWidth={0.7} />
        </>
      );
    case 'olet':
      return (
        <>
          <SteelStub d="M2 17 H30" w={9.2} />
          <Solid points="11,13.4 13.4,5.8 18.6,5.8 21,13.4" t={t} fill={`url(#${g.h})`} shine="13.5,11.6 14.6,7.4" />
          <rect x={12.8} y={2.8} width={6.4} height={3.2} rx={0.7} fill={`url(#${g.h})`} stroke={t.edge} strokeWidth={0.9} />
        </>
      );
    case 'reducerConcentric':
      return (
        <>
          <Solid points="3,3.2 12,3.2 21,7.8 29,7.8 29,16.2 21,16.2 12,20.8 3,20.8" t={t} fill={`url(#${g.v})`} shine="4.5,5.8 11.6,5.8 20.6,10 27.5,10" />
          <line x1={1} y1={12} x2={31} y2={12} stroke={t.edge} strokeWidth={0.75} strokeDasharray="2.5 1.8" opacity={0.75} />
        </>
      );
    case 'reducerEccentric':
      return (
        <>
          <Solid points="3,3.2 12,3.2 21,12.2 29,12.2 29,20.6 3,20.6" t={t} fill={`url(#${g.v})`} shine="4.5,5.8 11.2,5.8 20.2,14.8 27.5,14.8" />
          <line x1={2} y1={22.6} x2={30} y2={22.6} stroke={t.light} strokeWidth={1.4} strokeLinecap="round" />
        </>
      );
    case 'flangeWN':
      return (
        <>
          <SteelStub d="M1 12 H11" w={8.2} />
          <Solid points="10.4,7.8 18.4,4.8 18.4,19.2 10.4,16.2" t={t} fill={`url(#${g.v})`} shine="11.8,9.1 17.2,7.1" />
          <Disc x={18} t={t} g={g} />
        </>
      );
    case 'flangeSO':
      return (
        <>
          <SteelStub d="M1 12 H20" w={8.2} />
          <rect x={13.4} y={5.8} width={5.2} height={12.4} rx={0.9} fill={`url(#${g.v})`} stroke={t.edge} strokeWidth={1} />
          <Disc x={18} t={t} g={g} />
        </>
      );
    case 'flangeBlind':
      return (
        <>
          <Disc x={12.8} t={t} g={g} w={6.4} face={-1} bolts />
          <line x1={22.6} y1={4} x2={22.6} y2={20} stroke={t.light} strokeWidth={1.4} strokeLinecap="round" opacity={0.5} />
        </>
      );
    case 'flangePair':
      return (
        <>
          <SteelStub d="M1 12 H9" w={7.2} />
          <SteelStub d="M23 12 H31" w={7.2} />
          <Solid points="8,8.4 11.5,6.4 11.5,17.6 8,15.6" t={t} fill={`url(#${g.v})`} />
          <Solid points="24,8.4 20.5,6.4 20.5,17.6 24,15.6" t={t} fill={`url(#${g.v})`} />
          <Disc x={11} t={t} g={g} w={3.8} face={0} bolts={false} />
          <Disc x={17.2} t={t} g={g} w={3.8} face={0} bolts={false} />
          {/* Junta espirometálica dorada y espárragos */}
          <rect x={15.1} y={4.2} width={1.8} height={15.6} fill="#f59e0b" stroke={t.edge} strokeWidth={0.5} />
          <line x1={9.8} y1={4.6} x2={22.2} y2={4.6} stroke="#cbd5e1" strokeWidth={1.2} strokeLinecap="round" />
          <line x1={9.8} y1={19.4} x2={22.2} y2={19.4} stroke="#cbd5e1" strokeWidth={1.2} strokeLinecap="round" />
        </>
      );
    case 'gauge':
      return (
        <>
          <rect x={14} y={15} width={4} height={8} fill={`url(#${g.h})`} stroke={t.edge} strokeWidth={0.8} />
          <circle cx={16} cy={9} r={7.6} fill={`url(#${g.rad})`} stroke={t.edge} strokeWidth={1} />
          <circle cx={16} cy={9} r={5.4} fill="#f8fafc" />
          <line x1={16} y1={9} x2={19.2} y2={6} stroke="#dc2626" strokeWidth={1.3} strokeLinecap="round" />
        </>
      );
    case 'transmitter':
      return (
        <>
          <rect x={14.2} y={13} width={3.6} height={10} fill={`url(#${g.h})`} stroke={t.edge} strokeWidth={0.8} />
          <rect x={8} y={2.5} width={16} height={11} rx={3} fill={`url(#${g.v})`} stroke={t.edge} strokeWidth={1} />
          <rect x={11.5} y={5} width={9} height={5} rx={1} fill="#f8fafc" />
        </>
      );
    case 'flowMeter':
    case 'instrument':
      return (
        <>
          <SteelStub d="M1 16 H31" w={6.2} />
          <rect x={5} y={9} width={2.4} height={14} rx={0.6} fill={`url(#${g.sv})`} stroke={t.edge} strokeWidth={0.8} />
          <rect x={24.6} y={9} width={2.4} height={14} rx={0.6} fill={`url(#${g.sv})`} stroke={t.edge} strokeWidth={0.8} />
          <rect x={9.5} y={10.5} width={13} height={11} rx={2} fill={`url(#${g.v})`} stroke={t.edge} strokeWidth={1} />
          {kind === 'flowMeter' && <rect x={11.5} y={1.5} width={9} height={7} rx={1.6} fill={`url(#${g.v})`} stroke={t.edge} strokeWidth={1} />}
        </>
      );
    case 'valveGate':
      return (
        <>
          <Wheel t={t} g={g} />
          <ValveBody t={t} g={g} />
        </>
      );
    case 'valveGlobe':
      return (
        <>
          <Wheel t={t} g={g} />
          <ValveBody t={t} g={g} />
          <circle cx={16} cy={15} r={4} fill={`url(#${g.rad})`} stroke={t.edge} strokeWidth={1} />
        </>
      );
    case 'valveBall':
      return (
        <>
          <Lever t={t} g={g} />
          <ValveBody t={t} g={g} />
          <circle cx={16} cy={15} r={4} fill={`url(#${g.rad})`} stroke={t.edge} strokeWidth={1} />
          <circle cx={15} cy={13.8} r={1.2} fill="#fff" opacity={0.75} />
        </>
      );
    case 'valvePlug':
      return (
        <>
          <Lever t={t} g={g} />
          <ValveBody t={t} g={g} />
          <polygon points="13.1,11.2 18.9,11.2 17.6,18.8 14.4,18.8" fill={`url(#${g.h})`} stroke={t.edge} strokeWidth={1} strokeLinejoin="round" />
        </>
      );
    case 'valveCheck':
      return (
        <>
          <SteelStub d="M1 14 H5" w={6.2} />
          <SteelStub d="M27 14 H31" w={6.2} />
          <rect x={4.3} y={6.8} width={2.3} height={14.4} rx={0.6} fill={`url(#${g.sv})`} stroke={t.edge} strokeWidth={0.8} />
          <rect x={25.4} y={6.8} width={2.3} height={14.4} rx={0.6} fill={`url(#${g.sv})`} stroke={t.edge} strokeWidth={0.8} />
          <path d="M6.4 9.2 H25.6 V18.8 H6.4 Z M10.6 9.2 Q16 2.2 21.4 9.2" fill={`url(#${g.v})`} stroke={t.edge} strokeWidth={1} strokeLinejoin="round" />
          <line x1={12.8} y1={10.4} x2={19.4} y2={17.6} stroke={t.light} strokeWidth={1.8} strokeLinecap="round" />
          <line x1={8.4} y1={14} x2={12} y2={14} stroke="#fff" strokeWidth={1.2} strokeLinecap="round" />
          <line x1={20.4} y1={14} x2={23.6} y2={14} stroke="#fff" strokeWidth={1.2} strokeLinecap="round" />
          <polyline points="21.8,12.2 23.8,14 21.8,15.8" fill="none" stroke="#fff" strokeWidth={1.2} strokeLinecap="round" strokeLinejoin="round" />
        </>
      );
    case 'valveButterfly':
      return (
        <>
          <SteelStub d="M1 15 H11" w={6.2} />
          <SteelStub d="M21 15 H31" w={6.2} />
          <line x1={16} y1={15} x2={16} y2={5.5} stroke="#cbd5e1" strokeWidth={1.8} />
          <rect x={14.4} y={3.4} width={14.4} height={2.7} rx={1.35} fill={t.light} stroke={t.edge} strokeWidth={0.9} />
          <rect x={11} y={7.2} width={10} height={15.6} rx={1.6} fill={`url(#${g.v})`} stroke={t.edge} strokeWidth={1} />
          <line x1={12.8} y1={20} x2={19.2} y2={10} stroke={t.light} strokeWidth={2.1} strokeLinecap="round" />
          <circle cx={16} cy={15} r={1.4} fill={t.edge} stroke={t.light} strokeWidth={0.5} />
        </>
      );
    case 'valve':
      return (
        <>
          <line x1={16} y1={15} x2={16} y2={4.8} stroke="#cbd5e1" strokeWidth={1.8} />
          <line x1={10.5} y1={4.2} x2={21.5} y2={4.2} stroke={t.light} strokeWidth={2.4} strokeLinecap="round" />
          <ValveBody t={t} g={g} ends={false} />
        </>
      );
    case 'cap':
      return (
        <>
          <SteelStub d="M1 12 H13" w={9.2} />
          <path d="M12.8 6.8 H16 A8.2 5.6 0 0 1 16 17.2 H12.8 Z" fill={`url(#${g.rad})`} stroke={t.edge} strokeWidth={1} strokeLinejoin="round" />
          <path d="M14.2 8.5 H16 A6 3.8 0 0 1 20 10.2" fill="none" stroke={t.light} strokeWidth={1.2} strokeLinecap="round" opacity={0.85} />
        </>
      );
  }
}

/** Ícono metálico sombreado de una pieza de la paleta, con volumen cilíndrico y reflejos CAD */
export const PieceIcon: React.FC<{ kind: PieceIconKind; className?: string }> = ({ kind, className }) => {
  const uid = useId().replace(/:/g, '');
  const t = TONE[kind];
  const g: GradIds = { v: `${uid}v`, h: `${uid}h`, sv: `${uid}sv`, rad: `${uid}r` };
  return (
    <svg
      viewBox="0 0 32 24"
      className={className ? `${className} drop-shadow-[0_1px_1.5px_rgba(0,0,0,0.55)]` : 'drop-shadow-[0_1px_1.5px_rgba(0,0,0,0.55)]'}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={g.v} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={t.dark} />
          <stop offset="22%" stopColor={t.hi} />
          <stop offset="48%" stopColor={t.body} />
          <stop offset="82%" stopColor={t.dark} />
          <stop offset="100%" stopColor={t.edge} />
        </linearGradient>
        <linearGradient id={g.h} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor={t.dark} />
          <stop offset="24%" stopColor={t.hi} />
          <stop offset="52%" stopColor={t.body} />
          <stop offset="85%" stopColor={t.dark} />
          <stop offset="100%" stopColor={t.edge} />
        </linearGradient>
        <linearGradient id={g.sv} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={STEEL.dark} />
          <stop offset="24%" stopColor={STEEL.hi} />
          <stop offset="52%" stopColor={STEEL.body} />
          <stop offset="85%" stopColor={STEEL.dark} />
          <stop offset="100%" stopColor={STEEL.edge} />
        </linearGradient>
        <radialGradient id={g.rad} cx="35%" cy="30%" r="70%">
          <stop offset="0%" stopColor={t.light} />
          <stop offset="35%" stopColor={t.hi} />
          <stop offset="72%" stopColor={t.body} />
          <stop offset="100%" stopColor={t.dark} />
        </radialGradient>
      </defs>
      {draw(kind, t, g)}
    </svg>
  );
};
