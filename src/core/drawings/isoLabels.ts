import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import { Spool } from '../spools/spoolEngine';
import { Component, NozzleConnectionInfo } from '../../types/piping';
import { fmtNd } from './isoTables';
import { filledArrow } from './isoSymbols';
import { Obb, add, len, mul, norm, obb, perp, sub } from './paperGeometry';
import { Layer, Pt, textWidth } from './sheet';
import { SheetBuilder } from './sheetBuilder';

/** Etiquetas del isométrico: línea, soldaduras, ítems, cortes, extremos libres y continuaciones */

/** Etiqueta de línea y flecha de flujo sobre el tramo recto más largo */
export function drawLineTagAndFlow(
  b: SheetBuilder,
  graph: PipingGraph,
  comps: Component[],
  spool: Spool | null,
  P: (v: THREE.Vector3) => Pt
) {
  let best: { c: Component; a: Pt; e: Pt; paperLen: number } | null = null;
  for (const c of comps) {
    if (c.type !== 'PIPE' || c.ports.length < 2) continue;
    const a = P(c.ports[0].position);
    const e = P(c.ports[1].position);
    const l = len(sub(e, a));
    if (!best || l > best.paperLen) best = { c, a, e, paperLen: l };
  }
  if (!best || best.paperLen < 18) return;

  const d = norm(sub(best.e, best.a));
  const n = perp(d);
  const mid = mul(add(best.a, best.e), 0.5);
  // Flecha de sentido de flujo estilo Plant 3D sobre el caño
  const arrowPos = add(mid, mul(d, Math.min(8, best.paperLen * 0.22)));
  filledArrow(b, arrowPos, d, 3.0, 1.05, 'TEXT');

  const lineNo = best.c.parameters.lineNumber || spool?.lineNumber || graph.activeLineNumber;
  const spec = best.c.specCode || graph.activeSpec;
  const nd = fmtNd(best.c.parameters.nominalDiameter);
  const tag = `${lineNo} · ${nd} · ${spec}`;
  const size = 2.15;
  const w = textWidth(tag, size, true);
  let ang = (Math.atan2(d[1], d[0]) * 180) / Math.PI;
  if (ang > 90) ang -= 180;
  if (ang <= -90) ang += 180;
  const up = n[1] >= 0 ? n : mul(n, -1);
  const rad = (ang * Math.PI) / 180;
  let spot: { box: Obb; cost: number } | null = null;
  for (const off of [4.5, -4.5, 7, -7, 10, -10, 14, -14, 19, -19, 25, -25, 32, -32]) {
    for (const slide of [0, 0.18, -0.18, 0.34, -0.34]) {
      const box = obb(add(add(mid, mul(up, off)), mul(d, slide * best.paperLen)), w / 2 + 0.8, size / 2 + 0.5, rad);
      const cost = b.textCost(box) + Math.abs(off) + Math.abs(slide) * 5;
      if (!spot || cost < spot.cost) spot = { box, cost };
    }
  }
  if (!spot || !Number.isFinite(spot.cost)) return;
  b.reserve(spot.box);
  const down = size * 0.36;
  b.text([spot.box.c[0] + Math.sin(rad) * down, spot.box.c[1] - Math.cos(rad) * down], tag, size, 'TEXT', { align: 'c', angle: ang, bold: true });
}

/** Bloque de varios renglones con guía quebrada, para extremos libres y continuaciones */
function drawBlockCallout(b: SheetBuilder, p: Pt, lines: string[]) {
  const size = 1.85;
  const lh = 2.45;
  const w = Math.max(...lines.map((l, i) => textWidth(l, size, i === 0))) + 1.5;
  const h = lines.length * lh + 0.6;
  const { c } = b.place(p, w / 2, h / 2, { gaps: [6, 9, 13, 18, 24, 32, 42], leaderFrom: 0, prefer: [45, 135, -45, -135] });
  const x = c[0] - w / 2;
  const y = c[1] - h / 2;
  // Subrayado debajo del título; la guía llega a la punta más cercana
  const kneeY = y + (lines.length - 1) * lh + 0.1;
  const kneeX = Math.abs(p[0] - x) < Math.abs(p[0] - x - w) ? x : x + w;
  // Si la pieza queda arriba o abajo, la guía entra por la esquina y sube por el costado sin tapar los renglones
  const entryY = p[1] < y ? y : p[1] > y + h ? y + h : kneeY;
  b.line(p, [kneeX, entryY], 0.16, 'TEXT');
  if (entryY !== kneeY) b.line([kneeX, entryY], [kneeX, kneeY], 0.16, 'TEXT');
  b.line([x, kneeY], [x + w, kneeY], 0.16, 'TEXT');
  b.circle(p, 0.55, 0.15, 'TEXT', true);
  lines.forEach((l, i) => b.text([x + 0.6, y + (lines.length - 1 - i) * lh + (i === 0 ? 0.75 : 0.45)], l, size, 'TEXT', { bold: i === 0 }));
}

const coords = (v: THREE.Vector3) => [`E ${Math.round(v.x)}`, `N ${Math.round(v.y)}`, `EL ${v.z >= 0 ? '+' : ''}${Math.round(v.z)}`];

/** Bloque estilo Plant 3D para extremos libres (E / N / EL) */
export function drawOpenEndCallout(b: SheetBuilder, p: Pt, v: THREE.Vector3) {
  drawBlockCallout(b, p, ['EXTREMO LIBRE', ...coords(v)]);
}

/** La línea sigue en otra hoja */
export function drawContinuation(b: SheetBuilder, p: Pt, v: THREE.Vector3, sheetName: string) {
  drawBlockCallout(b, p, [`CONTINÚA EN ${sheetName.toUpperCase()}`, ...coords(v)]);
}

/** Derivación (olet) entre dos líneas: no hay unión entre bocas, así que se avisa en los dos planos */
export function drawBranchCallout(b: SheetBuilder, p: Pt, v: THREE.Vector3, title: string) {
  drawBlockCallout(b, p, [title.toUpperCase(), ...coords(v)]);
}

/** La línea conecta a la boquilla de un equipo de proceso */
export function drawEquipmentContinuation(b: SheetBuilder, p: Pt, v: THREE.Vector3, nc: NozzleConnectionInfo) {
  drawBlockCallout(b, p, [
    `CONT. EN ${nc.equipmentTag} · ${nc.nozzleTag}`,
    ...(nc.pressureClass ? [`BRIDA ${nc.pressureClass}#`] : []),
    ...coords(v)
  ]);
}

/** Etiqueta suelta cerca de un punto (número de soldadura, tag de soporte) */
export function placeLabel(b: SheetBuilder, p: Pt, s: string, size: number, layer: Layer, bold: boolean, dist = 3) {
  const w = textWidth(s, size, bold);
  const hh = size / 2;
  const { c, edge, leader } = b.place(p, w / 2, hh, {
    gaps: [dist * 0.55, dist, dist * 1.6, dist * 2.4, dist * 3.4, dist * 4.6, dist * 6, dist * 8, dist * 11, dist * 14],
    leaderFrom: dist * 1.2,
    prefer: [60, 120, -60, -120]
  });
  if (leader) b.line(p, edge, 0.13, layer);
  b.text([c[0] - w / 2, c[1] - size * 0.36], s, size, layer, { bold });
}

/** Recuadro cuadrado estilo Plant 3D [2] con guía a la pieza; `note` va debajo del número y `clear` es el radio de un símbolo con letras que la guía no pisa */
export function itemBoxCallout(b: SheetBuilder, p: Pt, label: string, layer: Layer = 'TEXT', note = '', clear = 0) {
  const hw = Math.max(2.1, textWidth(label, 2.2, true) / 2 + 1.0);
  const hh = 2.1;
  const noteH = note ? 2.6 : 0;
  const placed = b.place(p, Math.max(hw, textWidth(note, 1.75, true) / 2), hh + noteH / 2, { gaps: [5, 7.5, 10.5, 14, 18, 23, 29, 36], leaderFrom: 0, prefer: [55, 125, -55, -125] });
  // Centro del recuadro: la nota ocupa la parte de abajo del lugar reservado
  const c: Pt = [placed.c[0], placed.c[1] + noteH / 2];
  // Si la pieza queda abajo, la guía llega a la nota; si no, al recuadro
  const below = note !== '' && p[1] < placed.c[1] - hh - noteH / 2;
  const edge: Pt = below ? placed.edge : [Math.max(c[0] - hw, Math.min(c[0] + hw, p[0])), Math.max(c[1] - hh, Math.min(c[1] + hh, p[1]))];
  if (note) b.text([c[0], c[1] - hh - 1.9], note, 1.75, layer, { align: 'c', bold: true });
  const to = clear ? add(p, mul(norm(sub(edge, p)), clear)) : p;
  b.line(edge, to, 0.16, layer);
  b.circle(to, 0.45, 0.12, layer, true);
  b.rect(c[0] - hw, c[1] - hh, hw * 2, hh * 2, 0.28, layer);
  b.text([c[0], c[1] - 0.8], label, 2.2, layer, { align: 'c', bold: true });
}

/** Hexágono alargado estilo Isogen <N-01> para identificar cortes de caño */
export function cutDiamond(b: SheetBuilder, ends: [Pt, Pt], label: string) {
  const along = (t: number): Pt => add(ends[0], mul(sub(ends[1], ends[0]), t));
  const size = 1.9;
  const hw = textWidth(label, size, true) / 2 + 1.1;
  const tip = 1.6;
  const hh = 1.75;
  const { c, edge, leader, from } = b.place(along(0.5), hw + tip, hh, {
    gaps: [1.8, 3.5, 6, 9, 13, 18, 24, 31, 40, 50],
    anchors: [0.35, 0.65, 0.2, 0.8].map(along),
    leaderFrom: 5, prefer: [-60, 120, 60, -120] });
  if (leader) b.line(edge, from, 0.13, 'TEXT');
  b.poly(
    [
      [c[0] - hw - tip, c[1]],
      [c[0] - hw, c[1] + hh],
      [c[0] + hw, c[1] + hh],
      [c[0] + hw + tip, c[1]],
      [c[0] + hw, c[1] - hh],
      [c[0] - hw, c[1] - hh]
    ],
    true,
    0.22,
    'TEXT'
  );
  b.text([c[0], c[1] - 0.7], label, size, 'TEXT', { align: 'c', bold: true });
}
