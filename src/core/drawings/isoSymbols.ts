import { instrumentTag } from '../specs/instrumentKind';
import * as THREE from 'three';
import { reducerShape } from './reducerShape';
import type { PipingGraph } from '../graph/PipingGraph';
import { isFaceEnd } from '../graph/PipingGraph';
import { supportFrame } from '../graph/supportFrame';
import { PcfImporter } from '../importers/PcfImporter';
import { valveKindFrom } from '../specs/valveKind';
import { Component, Port, SupportMark } from '../../types/piping';
import { add, clamp, len, mul, norm, obb, perp, sub } from './paperGeometry';
import { Layer, Pt } from './sheet';
import { SheetBuilder } from './sheetBuilder';

/** Símbolos isométricos de caños, accesorios, válvulas y soportes, al estilo Plant 3D / Isogen */

/** Punto medio de una pieza para el callout */
export function midPoint(c: Component): THREE.Vector3 | null {
  if (c.type === 'ELBOW' && c.ports.length >= 2) return PcfImporter.elbowVertex(c.ports[0], c.ports[1]);
  if ((c.type === 'TEE' || c.type === 'CROSS') && c.centerline[1]) return c.centerline[1];
  if (c.type === 'OLET' && c.centerline.length >= 2) return c.centerline[0].clone().lerp(c.centerline[1], 0.5);
  if (c.ports.length >= 2) return c.ports[0].position.clone().lerp(c.ports[1].position, 0.5);
  if (c.centerline.length >= 2) return c.centerline[0].clone().lerp(c.centerline[c.centerline.length - 1], 0.5);
  return c.ports[0]?.position ?? null;
}

/** Tamaño de símbolo en papel según el diámetro */
export const symSize = (nd: number) => Math.min(4.6, Math.max(1.9, 1.5 + 0.44 * nd));

/** Círculo de un instrumento en papel: sobre el caño si va en línea, en la punta si tiene una sola boca */
export function instrumentBubble(c: Component, P: (v: THREE.Vector3) => Pt): { at: Pt; r: number } {
  const s = symSize(c.parameters.nominalDiameter);
  const r = s * 1.15;
  const [a, e] = c.ports.map((p) => P(p.position));
  if (e) return { at: mul(add(a, e), 0.5), r };
  const tip = c.centerline[1] ? P(c.centerline[1]) : add(a, [0, s * 2]);
  const along = sub(tip, a);
  return { at: add(a, mul(norm(along), Math.max(len(along), r * 1.6))), r };
}

/** Dibuja una punta de flecha cerrada rellena apuntando hacia `tip` desde dirección `dir` */
export function filledArrow(b: SheetBuilder, tip: Pt, dir: Pt, length: number, halfWidth: number, layer: Layer) {
  const d = norm(dir);
  const n = perp(d);
  const base = sub(tip, mul(d, length));
  b.poly([tip, add(base, mul(n, halfWidth)), add(base, mul(n, -halfWidth))], true, 0.12, layer, true);
}

/** Pequeño tick de soldadura/conexión en una boca de accesorio BW o roscada */
function weldTick(b: SheetBuilder, p: Pt, dir: Pt, halfLen: number, layer: Layer) {
  const n = perp(norm(dir));
  b.line(add(p, mul(n, halfLen)), add(p, mul(n, -halfLen)), 0.3, layer);
}

/** Copa / corchete en U de Socket Weld (SW) estilo AutoCAD Plant 3D abriendo hacia el caño entrante */
function drawSocketCup(b: SheetBuilder, p: Pt, dirToPipe: Pt, size: number, layer: Layer) {
  const d = norm(dirToPipe);
  const n = perp(d);
  const h = clamp(size * 0.62, 1.35, 2.05);
  const leg = h * 0.9;
  const p1 = add(add(p, mul(n, h)), mul(d, leg));
  const p2 = add(p, mul(n, h));
  const p3 = add(p, mul(n, -h));
  const p4 = add(add(p, mul(n, -h)), mul(d, leg));
  b.poly([p1, p2, p3, p4], false, layer === 'FADED' ? 0.2 : 0.36, layer);
}

/** Doble triángulo relleno de soldadura de filete (dorso de brida Slip-On apuntando al caño) */
export function drawFilletPair(b: SheetBuilder, p: Pt, dirToPipe: Pt, size: number, layer: Layer) {
  const d = norm(dirToPipe);
  const n = perp(d);
  const h = clamp(size * 0.44, 0.85, 1.3);
  const l = h * 1.15;
  const lw = layer === 'FADED' ? 0.14 : 0.18;
  b.poly([p, add(p, mul(n, h)), add(p, mul(d, l))], true, lw, layer, true);
  b.poly([p, add(p, mul(n, -h)), add(p, mul(d, l))], true, lw, layer, true);
}

/** Tipo de extremo de una boca según junta, catálogo, SKEY o descripción */
function portEndKind(c: Component, port: Port, graph: PipingGraph): 'SW' | 'SO' | 'THD' | 'BW' | 'FL' {
  if (isFaceEnd(port)) return 'FL';
  const j = port.connectedJointId ? graph.joints.get(port.connectedJointId) : undefined;
  if (j?.type === 'SOCKETWELD') return 'SW';
  if (j?.type === 'SLIPON') return 'SO';
  if (j?.type === 'THREADED') return 'THD';
  if (port.plantEndType === 'SO') return 'SO';
  if (port.plantEndType === 'SW' || port.endType === 'SW') return 'SW';
  if (port.plantEndType === 'THD' || port.endType === 'THD') return 'THD';
  const sk = (c.parameters.skey ?? '').toUpperCase();
  if (sk.endsWith('SO')) return 'SO';
  if (sk.endsWith('SW') || sk.endsWith('SI')) return 'SW';
  if (sk.endsWith('SC') || sk.endsWith('TH')) return 'THD';
  if (c.type !== 'PIPE') {
    const desc = `${c.parameters.familyDescription ?? ''} ${c.parameters.description ?? ''}`;
    if (/\bSW\b|SOCKET/i.test(desc)) return 'SW';
    if (/\bSO\b|SLIP[\s-]?ON/i.test(desc)) return 'SO';
    if (/\bTHD\b|\bNPT\b|ROSC/i.test(desc)) return 'THD';
  }
  return 'BW';
}

/** Clasifica una brida para su símbolo isométrico estilo AutoCAD Plant 3D */
function flangeKindOf(c: Component, graph: PipingGraph): 'BLIND' | 'SO' | 'SW' | 'THD' | 'WN' {
  const sk = (c.parameters.skey ?? '').toUpperCase();
  const desc = `${c.parameters.familyDescription ?? ''} ${c.parameters.description ?? ''}`;
  if (c.ports.length <= 1 || sk === 'FLBL' || /CIEGA|BLIND/i.test(desc)) return 'BLIND';
  const other = c.ports.find((p) => !isFaceEnd(p)) ?? c.ports[0];
  const ek = other ? portEndKind(c, other, graph) : 'BW';
  if (sk === 'FLSO' || ek === 'SO' || /\bSO\b|SLIP[\s-]?ON/i.test(desc)) return 'SO';
  if (sk === 'FLSW' || sk === 'FLSI' || ek === 'SW' || /\bSW\b|SOCKET/i.test(desc)) return 'SW';
  if (sk === 'FLSC' || ek === 'THD' || /\bTHD\b|\bNPT\b|ROSC/i.test(desc)) return 'THD';
  return 'WN';
}

/** Marca de extremo de accesorio: copa SW estilo Plant 3D, tick roscado o tick BW */
function drawFittingEnd(
  b: SheetBuilder,
  graph: PipingGraph,
  c: Component,
  port: Port,
  p: Pt,
  dirToPipe: Pt,
  size: number,
  symLayer: Layer,
  isFaded: boolean
) {
  const ek = portEndKind(c, port, graph);
  if (ek === 'SW') {
    drawSocketCup(b, p, dirToPipe, size, isFaded ? 'FADED' : 'WELD');
  } else if (ek === 'THD') {
    weldTick(b, p, dirToPipe, 1.05, symLayer);
  } else if (ek === 'BW') {
    weldTick(b, p, dirToPipe, 0.75, symLayer);
  }
}

export interface SkewLegLabel {
  at: Pt;
  text: string;
}

/**
 * Prisma/triángulos rayados de desvío (Rolling Offset / Skew 3D) estilo AutoCAD Plant 3D / Isogen.
 * Recibe las coordenadas reales (`a3`, `b3`) para calcular `dE`/`dN`/`dEL` y las coordenadas
 * deformadas (`layoutA`, `layoutB`) para que los vértices del prisma coincidan exacto con el caño.
 */
export function drawSkewBox(
  b: SheetBuilder,
  a3: THREE.Vector3,
  b3: THREE.Vector3,
  layoutA: THREE.Vector3,
  layoutB: THREE.Vector3,
  PLayout: (v: THREE.Vector3) => Pt
): SkewLegLabel[] {
  const dx = b3.x - a3.x;
  const dy = b3.y - a3.y;
  const dz = b3.z - a3.z;
  const axes = [Math.abs(dx) > 5, Math.abs(dy) > 5, Math.abs(dz) > 5].filter(Boolean).length;
  if (axes < 2) return [];

  const pA = PLayout(layoutA);
  const pB = PLayout(layoutB);
  const paperLen = len(sub(pB, pA));
  if (paperLen < 6) return [];

  const mid = (u: Pt, v: Pt): Pt => [(u[0] + v[0]) / 2, (u[1] + v[1]) / 2];

  const drawHorizTriangle = (u3: THREE.Vector3, corner3: THREE.Vector3, v3: THREE.Vector3) => {
    const u = PLayout(u3);
    const c = PLayout(corner3);
    const v = PLayout(v3);
    if (len(sub(c, u)) < 2.5 || len(sub(v, c)) < 2.5) return;
    b.line(u, c, 0.16, 'HATCH', true);
    b.line(c, v, 0.16, 'HATCH', true);
    b.line(u, v, 0.15, 'HATCH', true);
    const steps = Math.max(3, Math.min(16, Math.floor(len(sub(c, u)) / 3)));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const p1: Pt = [u[0] + (c[0] - u[0]) * t, u[1] + (c[1] - u[1]) * t];
      const p2: Pt = [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t];
      b.line(p1, p2, 0.11, 'HATCH');
    }
  };

  const drawVertTriangle = (u3: THREE.Vector3, corner3: THREE.Vector3, v3: THREE.Vector3) => {
    const u = PLayout(u3);
    const c = PLayout(corner3);
    const v = PLayout(v3);
    if (len(sub(c, u)) < 2.5 || len(sub(v, c)) < 2.5) return;
    b.line(u, c, 0.16, 'HATCH', true);
    b.line(c, v, 0.18, 'HATCH', true);
    // Rayado vertical a plomo entre la hipotenusa de planta/horizontal y el caño inclinado
    const steps = Math.max(3, Math.min(16, Math.floor(len(sub(c, u)) / 3)));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const p1: Pt = [u[0] + (c[0] - u[0]) * t, u[1] + (c[1] - u[1]) * t];
      const p2: Pt = [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t];
      b.line(p1, p2, 0.12, 'HATCH');
    }
  };

  const labels: SkewLegLabel[] = [];
  const wantLabels = paperLen >= 14;

  if (Math.abs(dx) > 5 && Math.abs(dy) > 5 && Math.abs(dz) > 5) {
    // Desvío 3D: prisma de referencia + triángulo horizontal de planta + triángulo vertical de elevación
    const pX3 = new THREE.Vector3(layoutB.x, layoutA.y, layoutA.z);
    const pY3 = new THREE.Vector3(layoutA.x, layoutB.y, layoutA.z);
    const pXY3 = new THREE.Vector3(layoutB.x, layoutB.y, layoutA.z);

    // Aristas traseras del prisma 3D en línea punteada suave
    b.line(PLayout(layoutA), PLayout(pY3), 0.12, 'HATCH', true);
    b.line(PLayout(pY3), PLayout(pXY3), 0.12, 'HATCH', true);

    drawHorizTriangle(layoutA, pX3, pXY3);
    drawVertTriangle(layoutA, pXY3, layoutB);

    if (wantLabels) {
      labels.push(
        { at: mid(PLayout(layoutA), PLayout(pX3)), text: `dE ${Math.round(Math.abs(dx))}` },
        { at: mid(PLayout(pX3), PLayout(pXY3)), text: `dN ${Math.round(Math.abs(dy))}` },
        { at: mid(PLayout(pXY3), PLayout(layoutB)), text: `dEL ${dz >= 0 ? '+' : ''}${Math.round(dz)}` }
      );
    }
  } else if (Math.abs(dx) > 5 && Math.abs(dy) > 5) {
    const corner3 = new THREE.Vector3(layoutB.x, layoutA.y, layoutA.z);
    drawHorizTriangle(layoutA, corner3, layoutB);
    if (wantLabels) {
      labels.push(
        { at: mid(PLayout(layoutA), PLayout(corner3)), text: `dE ${Math.round(Math.abs(dx))}` },
        { at: mid(PLayout(corner3), PLayout(layoutB)), text: `dN ${Math.round(Math.abs(dy))}` }
      );
    }
  } else if (Math.abs(dx) > 5 && Math.abs(dz) > 5) {
    const corner3 = new THREE.Vector3(layoutB.x, layoutA.y, layoutA.z);
    drawVertTriangle(layoutA, corner3, layoutB);
    if (wantLabels) {
      labels.push(
        { at: mid(PLayout(layoutA), PLayout(corner3)), text: `dE ${Math.round(Math.abs(dx))}` },
        { at: mid(PLayout(corner3), PLayout(layoutB)), text: `dEL ${dz >= 0 ? '+' : ''}${Math.round(dz)}` }
      );
    }
  } else {
    const corner3 = new THREE.Vector3(layoutA.x, layoutB.y, layoutA.z);
    drawVertTriangle(layoutA, corner3, layoutB);
    if (wantLabels) {
      labels.push(
        { at: mid(PLayout(layoutA), PLayout(corner3)), text: `dN ${Math.round(Math.abs(dy))}` },
        { at: mid(PLayout(corner3), PLayout(layoutB)), text: `dEL ${dz >= 0 ? '+' : ''}${Math.round(dz)}` }
      );
    }
  }

  return labels;
}

/** Triángulo rayado de desvío (compatibilidad directa usando coordenadas proyectadas) */
export function drawRollingOffset(b: SheetBuilder, a3: THREE.Vector3, b3: THREE.Vector3, P: (v: THREE.Vector3) => Pt) {
  drawSkewBox(b, a3, b3, a3, b3, P);
}

export function drawComponent(b: SheetBuilder, graph: PipingGraph, c: Component, P: (v: THREE.Vector3) => Pt, layer: 'PIPE' | 'FADED', iso?: (v: THREE.Vector3) => Pt) {
  const isFaded = layer === 'FADED';
  const pipeW = isFaded ? 0.26 : 0.75;
  const symW = isFaded ? 0.2 : 0.38;
  const symLayer: Layer = isFaded ? 'FADED' : 'SYMBOL';
  const weldLayer: Layer = isFaded ? 'FADED' : 'WELD';
  const s = symSize(c.parameters.nominalDiameter);
  const ports = c.ports.map((p) => P(p.position));

  switch (c.type) {
    case 'PIPE':
      if (ports.length >= 2) b.line(ports[0], ports[1], pipeW, layer);
      return;
    case 'ELBOW': {
      if (c.ports.length < 2) return;
      const v = P(PcfImporter.elbowVertex(c.ports[0], c.ports[1]));
      b.poly([ports[0], v, ports[1]], false, pipeW, layer);
      // Extremos de codo: copa SW estilo Plant 3D o tick BW
      drawFittingEnd(b, graph, c, c.ports[0], ports[0], sub(ports[0], v), s, symLayer, isFaded);
      drawFittingEnd(b, graph, c, c.ports[1], ports[1], sub(ports[1], v), s, symLayer, isFaded);
      return;
    }
    case 'TEE':
    case 'CROSS': {
      const ctr = c.centerline[1] ? P(c.centerline[1]) : ports[0];
      ports.forEach((p, idx) => {
        b.line(ctr, p, pipeW, layer);
        drawFittingEnd(b, graph, c, c.ports[idx], p, sub(p, ctr), s, symLayer, isFaded);
      });
      b.circle(ctr, 0.7, symW, symLayer, true);
      return;
    }
    case 'OLET': {
      const a = P(c.centerline[0] ?? c.ports[0].position);
      const e = ports[0];
      b.line(a, e, pipeW, layer);
      const d = norm(sub(e, a));
      const n = perp(d);
      const base = add(a, mul(d, Math.min(len(sub(e, a)) * 0.55, s)));
      b.poly(
        [add(a, mul(n, s * 0.75)), add(base, mul(n, s * 0.35)), add(base, mul(n, -s * 0.35)), add(a, mul(n, -s * 0.75))],
        true,
        symW,
        symLayer
      );
      if (portEndKind(c, c.ports[0], graph) === 'SW') {
        drawSocketCup(b, e, d, s, weldLayer);
      }
      return;
    }
    case 'REDUCER': {
      if (ports.length < 2) return;
      const shape = reducerShape(graph, c);
      const d = norm(sub(ports[1], ports[0]));
      let n = perp(d);
      if (shape?.flat && iso) {
        // El lado recto va del lado que le toca en el modelo
        const f = iso(shape.flat);
        if (f[0] * n[0] + f[1] * n[1] < 0) n = mul(n, -1);
      }
      // La diferencia se exagera: el símbolo tiene que leerse como cono aunque sea de 3" a 2"
      const s1 = s * 0.95;
      const small = c.parameters.reducedNominalDiameter ?? c.parameters.nominalDiameter;
      const ratio = Math.min(small, c.parameters.nominalDiameter) / Math.max(small, c.parameters.nominalDiameter);
      const ecc = !!shape?.flat;
      // En la excéntrica la boca chica tiene que seguir abarcando el eje, donde llega el caño
      const s2 = s1 * (ecc ? 0.62 : clamp(ratio * 0.75, 0.3, 0.6));
      const [big, little] = shape?.smallLast === false ? [ports[1], ports[0]] : [ports[0], ports[1]];
      const top = ecc ? s1 : s2;
      b.poly([add(big, mul(n, s1)), add(little, mul(n, top)), add(little, mul(n, top - 2 * s2)), add(big, mul(n, -s1))], true, symW, symLayer);
      if (ecc) b.line(add(big, mul(n, s1)), add(little, mul(n, s1)), symW * 2, symLayer);
      if (portEndKind(c, c.ports[0], graph) === 'SW') drawSocketCup(b, ports[0], mul(d, -1), s, weldLayer);
      if (portEndKind(c, c.ports[1], graph) === 'SW') drawSocketCup(b, ports[1], d, s, weldLayer);
      return;
    }
    case 'FLANGE': {
      const kind = flangeKindOf(c, graph);
      if (kind === 'BLIND' || c.ports.length === 1) {
        // Brida ciega: barra de cara + placa ciega cerrada
        const f = ports[0];
        const ref = c.centerline[1] ? P(c.centerline[1]) : add(f, [s, 0]);
        const d = norm(sub(ref, f));
        const n = perp(d);
        const back = add(f, mul(d, Math.max(1.4, s * 0.52)));
        const h = s * 1.35;
        b.line(add(f, mul(n, h)), add(f, mul(n, -h)), symW * 2.0, symLayer);
        b.poly([add(f, mul(n, h)), add(back, mul(n, h)), add(back, mul(n, -h)), add(f, mul(n, -h))], true, symW * 1.1, symLayer);
        b.line(add(f, mul(n, h * 0.65)), add(back, mul(n, -h * 0.65)), symW * 0.7, symLayer);
        return;
      }
      const face = c.ports.find((p) => isFaceEnd(p)) ?? c.ports[c.ports.length - 1];
      const other = c.ports.find((p) => p !== face);
      const f = P(face.position);
      const o = other ? P(other.position) : add(f, [s, 0]);
      b.line(o, f, pipeW, layer);
      const dToFace = norm(sub(f, o));
      const dToPipe = mul(dToFace, -1);
      const n = perp(dToFace);
      const segLen = len(sub(f, o));

      // Cara de brida (barra perpendicular gruesa común a todas las bridas)
      b.line(add(f, mul(n, s * 1.35)), add(f, mul(n, -s * 1.35)), symW * 1.9, symLayer);

      if (kind === 'SO') {
        // Brida Slip-On (FLSO): cuerpo/collarín rectangular compacto detrás de la cara (sin cuello cónico)
        // El caño se desliza dentro y lleva doble filete (el lazo de soldaduras dibuja los filetes)
        const back = segLen >= 1.8 ? o : add(f, mul(dToPipe, 1.8));
        const hubH = s * 0.62;
        b.line(add(f, mul(n, hubH)), add(back, mul(n, hubH)), symW * 0.95, symLayer);
        b.line(add(f, mul(n, -hubH)), add(back, mul(n, -hubH)), symW * 0.95, symLayer);
        b.line(add(back, mul(n, s * 0.9)), add(back, mul(n, -s * 0.9)), symW * 1.15, symLayer);
      } else if (kind === 'SW') {
        // Brida Socket Weld (FLSW): cuerpo compacto + copa en U estilo Plant 3D abriendo hacia el caño
        const back = segLen >= 1.8 ? o : add(f, mul(dToPipe, 1.8));
        drawSocketCup(b, back, dToPipe, s, weldLayer);
      } else if (kind === 'THD') {
        // Brida roscada (FLSC): cuerpo compacto + tick de rosca
        const back = segLen >= 1.8 ? o : add(f, mul(dToPipe, 1.8));
        weldTick(b, back, dToPipe, 1.05, symLayer);
      } else {
        // Brida Weld Neck (FLWN): barra de cara + cuello cónico ahusado hacia la soldadura BW en `o`
        const coneLen = Math.min(segLen, Math.max(2.4, s * 1.55));
        const neckEnd = add(f, mul(dToPipe, coneLen));
        b.line(add(f, mul(n, s * 0.56)), add(neckEnd, mul(n, s * 0.14)), symW * 0.95, symLayer);
        b.line(add(f, mul(n, -s * 0.56)), add(neckEnd, mul(n, -s * 0.14)), symW * 0.95, symLayer);
      }
      return;
    }
    case 'VALVE': {
      if (ports.length < 2) return;
      let [a, e] = ports;
      const m = mul(add(a, e), 0.5);
      const d = norm(sub(e, a));
      const n = perp(d);
      // Cuerpo con proporciones de válvula aunque el tramo dibujado sea largo; el resto va como caño
      const seg = len(sub(e, a)) / 2;
      const half = clamp(seg, s * 1.25, s * 2.2);
      if (seg > half + 0.2) {
        b.line(a, add(m, mul(d, -half)), pipeW, layer);
        b.line(add(m, mul(d, half)), e, pipeW, layer);
      }
      const faces: Pt[] = [a, e];
      a = add(m, mul(d, -half));
      e = add(m, mul(d, half));
      const up = n[1] >= 0 ? n : mul(n, -1);
      const kind =
        c.parameters.visual?.valveKind ?? valveKindFrom(c.parameters.familyDescription || c.parameters.description, undefined, c.parameters.skey);
      const isFlanged = c.ports.some((p) => isFaceEnd(p));

      if (kind === 'butterfly') {
        // Mariposa: barras laterales + disco inclinado con centro + palanca
        b.line(add(a, mul(n, s)), add(a, mul(n, -s)), symW * 1.4, symLayer);
        b.line(add(e, mul(n, s)), add(e, mul(n, -s)), symW * 1.4, symLayer);
        b.line(add(a, mul(n, -s * 0.85)), add(e, mul(n, s * 0.85)), symW * 1.3, symLayer);
        b.circle(m, s * 0.28, symW, symLayer, true);
        const top = add(m, mul(up, s * 1.7));
        b.line(m, top, symW, symLayer);
        b.line(top, add(top, mul(d, s * 1.15)), symW * 1.4, symLayer);
      } else if (kind === 'check') {
        // Retención: cuerpo con diagonal interna + flecha de flujo (sin volante)
        b.poly([add(a, mul(n, s)), add(a, mul(n, -s)), add(e, mul(n, -s)), add(e, mul(n, s))], true, symW, symLayer);
        b.line(add(a, mul(n, s)), add(e, mul(n, -s)), symW * 1.2, symLayer);
        filledArrow(b, add(m, mul(d, s * 0.9)), d, s * 0.75, s * 0.35, symLayer);
      } else {
        // Moño estándar (compuerta, globo, esfera, macho)
        b.poly([add(a, mul(n, s)), add(a, mul(n, -s)), m], true, symW, symLayer);
        b.poly([add(e, mul(n, s)), add(e, mul(n, -s)), m], true, symW, symLayer);
        if (kind === 'globe') {
          b.circle(m, s * 0.42, symW, symLayer, true);
        } else if (kind === 'ball') {
          b.circle(m, s * 0.48, symW * 1.1, symLayer, false);
        } else if (kind === 'plug') {
          const r = s * 0.45;
          b.poly([add(m, mul(d, r)), add(m, mul(n, r)), add(m, mul(d, -r)), add(m, mul(n, -r))], true, symW, symLayer);
        }
        const text = `${c.parameters.familyDescription ?? ''} ${c.parameters.description ?? ''}`;
        const top = add(m, mul(up, s * 1.8));
        b.line(m, top, symW, symLayer);
        if (/DIAFRAG|DIAPHRAGM/i.test(text)) {
          // Diafragma: arco sobre el cuerpo
          const arc = Array.from({ length: 9 }, (_, i): Pt => {
            const t = (i / 8) * Math.PI;
            return add(m, add(mul(d, Math.cos(t) * s * 0.95), mul(up, s * 0.35 + Math.sin(t) * s * 0.75)));
          });
          b.poly(arc, false, symW, symLayer);
        }
        if (/\bACT(\.|UAD)|NEUM[AÁ]?T?|ACTUATOR|MOTORI[ZS]/i.test(text)) {
          // Actuada: cabezal en vez de volante o palanca
          b.circle(add(top, mul(up, s * 0.5)), s * 0.6, symW * 1.2, symLayer);
        } else if (kind === 'ball' || kind === 'plug') {
          // Palanca en L
          b.line(top, add(top, mul(d, s * 1.25)), symW * 1.5, symLayer);
        } else {
          // Volante en T
          b.line(add(top, mul(d, -s * 0.85)), add(top, mul(d, s * 0.85)), symW * 1.4, symLayer);
        }
      }
      if (isFlanged) {
        for (const [i, f] of (seg > half ? faces : [a, e]).entries()) {
          if (!isFaceEnd(c.ports[i])) continue;
          b.line(add(f, mul(n, s * 1.3)), add(f, mul(n, -s * 1.3)), symW * 1.7, symLayer);
        }
      } else {
        if (portEndKind(c, c.ports[0], graph) === 'SW') drawSocketCup(b, ports[0], mul(d, -1), s, weldLayer);
        if (portEndKind(c, c.ports[1], graph) === 'SW') drawSocketCup(b, ports[1], d, s, weldLayer);
      }
      return;
    }
    case 'INSTRUMENT': {
      if (!ports.length) return;
      // Círculo con las letras ISA; el caño llega hasta el borde
      const { at, r } = instrumentBubble(c, P);
      for (const p of ports) {
        const d = sub(p, at);
        if (len(d) > r) b.line(p, add(at, mul(norm(d), r)), pipeW, layer);
      }
      b.circle(at, r, symW * 1.1, symLayer);
      const tag = instrumentTag(c.parameters.description);
      if (tag) b.text([at[0], at[1] - r * 0.36], tag, r * 0.95, symLayer, { align: 'c', bold: true });
      else b.line([at[0] - r, at[1]], [at[0] + r, at[1]], symW * 0.7, symLayer);
      return;
    }
    case 'CAP': {
      const a = ports[0];
      const e = c.centerline[1] ? P(c.centerline[1]) : add(a, [s, 0]);
      const d = norm(sub(e, a));
      const n = perp(d);
      const end = add(a, mul(d, Math.max(len(sub(e, a)), s * 0.85)));
      b.line(a, end, pipeW, layer);
      b.line(add(end, mul(n, s * 0.85)), add(end, mul(n, -s * 0.85)), symW * 2, symLayer);
      if (portEndKind(c, c.ports[0], graph) === 'SW') {
        drawSocketCup(b, a, mul(d, -1), s, weldLayer);
      }
      return;
    }
    case 'COUPLING': {
      if (ports.length < 2) return;
      const d = norm(sub(ports[1], ports[0]));
      const n = perp(d);
      const isSw = portEndKind(c, c.ports[0], graph) === 'SW' || portEndKind(c, c.ports[1], graph) === 'SW';
      if (isSw) {
        b.line(ports[0], ports[1], pipeW, layer);
        drawSocketCup(b, ports[0], mul(d, -1), s, weldLayer);
        drawSocketCup(b, ports[1], d, s, weldLayer);
      } else {
        const k = s * 0.7;
        b.poly([add(ports[0], mul(n, k)), add(ports[1], mul(n, k)), add(ports[1], mul(n, -k)), add(ports[0], mul(n, -k))], true, symW, symLayer);
      }
      return;
    }
    default:
      if (ports.length >= 2) b.line(ports[0], ports[1], pipeW, layer);
      else if (c.centerline.length >= 2) b.line(P(c.centerline[0]), P(c.centerline[1]), pipeW, layer);
  }
}

/** Símbolo de soporte Plant 3D sobre la cañería; devuelve la punta, donde va su etiqueta */
export function drawSupport(
  b: SheetBuilder,
  mark: SupportMark,
  host: Component,
  P: (v: THREE.Vector3) => Pt,
  iso: (v: THREE.Vector3) => Pt
): Pt {
  const p = P(mark.position);
  const frame = supportFrame(mark, host);
  const away2 = norm(iso(frame.away));
  const axis2 = norm(iso(frame.axis));
  const side = perp(away2);
  const tip = add(p, mul(away2, 5.2));

  if (mark.kind === 'ANCLAJE') {
    // Símbolo de anclaje / punto fijo estilo Plant 3D (doble cruz / asterisco grueso)
    const r = 2.2;
    b.line([p[0] - r, p[1] - r], [p[0] + r, p[1] + r], 0.35, 'SUPPORT');
    b.line([p[0] - r, p[1] + r], [p[0] + r, p[1] - r], 0.35, 'SUPPORT');
    b.line(add(p, mul(side, r * 1.1)), add(p, mul(side, -r * 1.1)), 0.35, 'SUPPORT');
    // No tiene pie dibujado: los rótulos señalan el borde del símbolo, no un punto suelto
    return add(p, mul(away2, r));
  } else if (mark.kind === 'GUIA') {
    // Guía: doble barra paralela al caño + pie
    b.line(p, tip, 0.3, 'SUPPORT');
    const g1 = add(p, mul(away2, 2.2));
    b.line(add(g1, mul(axis2, -2)), add(g1, mul(axis2, 2)), 0.35, 'SUPPORT');
    b.line(add(tip, mul(side, -2)), add(tip, mul(side, 2)), 0.35, 'SUPPORT');
  } else if (mark.kind === 'COLGANTE') {
    // Colgante: varilla hacia la estructura (arriba, o de costado en un caño vertical) + barra
    b.line(p, tip, 0.3, 'SUPPORT');
    b.line(add(tip, mul(side, -2.2)), add(tip, mul(side, 2.2)), 0.4, 'SUPPORT');
  } else {
    // Apoyo clásico: flecha tocando el caño + base zapata
    b.line(p, tip, 0.3, 'SUPPORT');
    filledArrow(b, p, mul(away2, -1), 1.8, 0.7, 'SUPPORT');
    b.line(add(tip, mul(side, -2.2)), add(tip, mul(side, 2.2)), 0.4, 'SUPPORT');
  }

  return tip;
}

/** Rosa de los vientos estilo AutoCAD Plant 3D (círculo grueso + N + flecha isométrica sólida) */
export function drawNorth(b: SheetBuilder, at: Pt, iso: (v: THREE.Vector3) => Pt) {
  const [nx, ny] = iso(new THREE.Vector3(0, 1, 0));
  const d = norm([nx, ny]);
  const n = perp(d);
  const r = 6.2;
  b.reserve(obb(at, r + 4, r + 4));
  b.circle(at, r, 0.45, 'TEXT');
  b.circle(at, r - 0.7, 0.16, 'TEXT');
  const tip = add(at, mul(d, r + 4.2));
  const base = add(at, mul(d, r - 0.4));
  b.poly([tip, add(base, mul(n, 1.8)), add(base, mul(n, -1.8))], true, 0.2, 'TEXT', true);
  b.text([at[0], at[1] - 2.1], 'N', 5.8, 'TEXT', { align: 'c', bold: true });
}
