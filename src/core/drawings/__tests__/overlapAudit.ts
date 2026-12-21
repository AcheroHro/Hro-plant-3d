import { Obb, add, obb, obbOverlap, segmentInObb } from '../paperGeometry';
import { Prim, Pt, Sheet, textWidth } from '../sheet';

type Text = Extract<Prim, { k: 'text' }>;

/** Caja que ocupa la tinta de un texto */
function inkBox(t: Text): Obb {
  const w = textWidth(t.s, t.size, t.bold);
  const ang = ((t.angle ?? 0) * Math.PI) / 180;
  const dx = t.align === 'c' ? 0 : t.align === 'r' ? -w / 2 : w / 2;
  const dy = t.size * 0.36;
  const c: Pt = add(t.p, [dx * Math.cos(ang) - dy * Math.sin(ang), dx * Math.sin(ang) + dy * Math.cos(ang)]);
  return obb(c, w / 2, t.size * 0.36, ang);
}

const segments = (s: Sheet, layers: string[]): [Pt, Pt][] =>
  s.prims.flatMap((p): [Pt, Pt][] => {
    if (!layers.includes(p.layer)) return [];
    if (p.k === 'line') return [[p.a, p.b]];
    if (p.k === 'poly') return p.pts.slice(1).map((q, i) => [p.pts[i], q]);
    return [];
  });

/** Encimados del área de dibujo (la columna de tablas no cuenta) */
export function countOverlaps(s: Sheet, columnW: number) {
  const right = s.width - 9 - columnW;
  const texts = s.prims.filter((p): p is Text => p.k === 'text' && p.p[0] < right && p.s !== 'N').map((t) => ({ t, box: inkBox(t) }));
  const pipe = segments(s, ['PIPE', 'SYMBOL']);
  const dims = segments(s, ['DIM']);
  const out = { texts: texts.length, onText: 0, onPipe: 0, onDim: 0 };
  texts.forEach(({ box }, i) => {
    if (texts.slice(i + 1).some((o) => obbOverlap(box, o.box))) out.onText++;
    if (pipe.some(([a, b]) => segmentInObb(a, b, box) > 0)) out.onPipe++;
    if (dims.some(([a, b]) => segmentInObb(a, b, box) > 0)) out.onDim++;
  });
  return out;
}
