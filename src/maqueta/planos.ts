import { PcfImporter } from '../core/importers/PcfImporter';
import { PipingGraph } from '../core/graph/PipingGraph';

/**
 * Motor de planos ortogonales para la maqueta 3D: el mismo dibujo, DXF y PDF de esta app, sin su pantalla.
 * `npm run motor-planos` lo empaqueta en un solo archivo, que se copia a la maqueta (vendor/planos-motor.js).
 * Usa el THREE de la maqueta (window.THREE).
 */

/**
 * Las piezas importadas llevan un nombre al azar. Acá se nombran por línea, tipo y lugar: así una cota guardada
 * vuelve a encontrar su pieza al abrir la maqueta otro día y, si la pieza se movió, avisa en vez de medir otra.
 */
function nombresFijos(graph: PipingGraph): PipingGraph {
  const nombres = new Map<string, string>();
  const usados = new Set<string>();
  for (const c of graph.components.values()) {
    const p = c.ports[0]?.position ?? c.centerline[0] ?? { x: 0, y: 0, z: 0 };
    const base = `${c.parameters.lineNumber ?? ''}|${c.type}|${[p.x, p.y, p.z].map(Math.round).join('|')}`.replace(/[":\\]/g, '_');
    let n = base;
    for (let k = 2; usados.has(n); k++) n = `${base}|${k}`;
    usados.add(n);
    nombres.set(c.id, n);
  }
  const boca = /_p\d+$/;
  const json = JSON.stringify(graph.serialize()).replace(/"((?:[^"\\]|\\.)*)"/g, (todo, id: string) => {
    const n = nombres.get(id);
    if (n) return `"${n}"`;
    const b = nombres.get(id.replace(boca, ''));
    return b ? `"${b}${id.match(boca)![0]}"` : todo;
  });
  const out = new PipingGraph();
  out.deserialize(JSON.parse(json));
  return out;
}

/** Cañería de los planos, leída de los PCF en coordenadas de planta */
export function leerCaneria(pcfs: { name: string; content: string }[]): { graph: PipingGraph; avisos: string[] } {
  const r = PcfImporter.importBatch(pcfs);
  return { graph: nombresFijos(r.graph), avisos: r.warnings };
}

export { PipingGraph } from '../core/graph/PipingGraph';
export { buildOrthoSheets } from '../core/drawings/orthoSheet';
export { addDims, axisBetween, dimId, hitDim, lineDims, toggleDim } from '../core/drawings/orthoDims';
export { sheetToSvg } from '../core/drawings/svgWriter';
export { sheetsToDxfBytes } from '../core/drawings/dxfWriter';
export { sheetsToPdf } from '../core/drawings/pdfWriter';
export { PAPER } from '../core/drawings/sheet';
