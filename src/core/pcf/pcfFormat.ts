import { ComponentType, EndType } from '../../types/piping';
import { dnToInch, inchToDn } from '../specs/units';

/**
 * Lectura y escritura de bajo nivel de PCF (Piping Component File).
 *
 * El lector conserva cada línea tal cual venía para que la reexportación de una pieza
 * que no se tocó salga idéntica. Formato probado con PCF to Pipe de Plant 3D 2027:
 * CRLF, ASCII, PIPING-SPEC en cada pieza, ANGLE en centésimas (9000), olet con
 * CENTRE-POINT sin diámetro, sin bloques WELD / GASKET / BOLT.
 */

export const PCF_EOL = '\r\n';

export interface PcfLine {
  raw: string;
  key: string;
  /** Resto de la línea sin la palabra clave, recortado */
  value: string;
  tokens: string[];
}

export interface PcfBlock {
  type: string;
  lines: PcfLine[];
  /** Línea (PIPELINE-REFERENCE) a la que pertenece: índice en `PcfDocument.sections` */
  section: number;
}

/** Tramo del archivo que corresponde a un PIPELINE-REFERENCE, con su propia cabecera */
export interface PcfSection {
  header: string[];
  boreUnits: 'INCH' | 'MM';
  coordUnits: 'MM' | 'INCH';
  pipelineReference?: string;
  headerSpec?: string;
}

export interface PcfDocument {
  /** Una por línea: un mismo PCF puede traer varias */
  sections: PcfSection[];
  blocks: PcfBlock[];
  materials: Map<string, string>;
}

/** Palabras sin sangría que pertenecen a la cabecera y no abren un bloque */
const HEADER_KEYS = /^(ISOGEN-FILES|UNITS-[A-Z-]+|PIPELINE-REFERENCE|PROJECT-IDENTIFIER|DATE-DMY|REVISION|AREA|ATTRIBUTE\d+)$/;

function toLine(raw: string): PcfLine {
  const trimmed = raw.trim();
  const tokens = trimmed.split(/\s+/);
  const key = tokens[0].toUpperCase();
  return { raw: raw.replace(/\s+$/, ''), key, value: trimmed.slice(tokens[0].length).trim(), tokens };
}

/** Cabecera de archivo: abre una línea nueva aunque venga después de las piezas o de MATERIALS */
const OPENS_SECTION = /^(ISOGEN-FILES|UNITS-[A-Z-]+|PIPELINE-REFERENCE)$/;

export function parsePcf(text: string): PcfDocument {
  let section: PcfSection = { header: [], boreUnits: 'INCH', coordUnits: 'MM' };
  const doc: PcfDocument = { sections: [section], blocks: [], materials: new Map() };
  let cur: PcfBlock | null = null;
  let inHeader = true;
  let inMaterials = false;
  let materialCode: string | null = null;

  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    const line = toLine(rawLine);
    const indented = /^\s/.test(rawLine);

    // Varias líneas en un archivo: cada PIPELINE-REFERENCE (o cabecera pegada) empieza otra
    if (!indented && !inHeader && OPENS_SECTION.test(line.key)) {
      // Si no repite las unidades, valen las de la línea anterior
      const units = section.header.filter((h) => /^(ISOGEN-FILES|UNITS-)/i.test(h));
      section = {
        header: line.key === 'PIPELINE-REFERENCE' ? units : [],
        boreUnits: section.boreUnits,
        coordUnits: section.coordUnits
      };
      doc.sections.push(section);
      inHeader = true;
      inMaterials = false;
      materialCode = null;
      cur = null;
    }

    if (inMaterials) {
      if (!indented && line.key === 'ITEM-CODE') materialCode = line.value;
      else if (indented && line.key === 'DESCRIPTION' && materialCode) doc.materials.set(materialCode, line.value);
      continue;
    }

    if (!indented) {
      if (line.key === 'MATERIALS') {
        inMaterials = true;
        inHeader = false;
        cur = null;
        continue;
      }
      if (inHeader && HEADER_KEYS.test(line.key)) {
        section.header.push(line.raw);
        if (line.key === 'UNITS-BORE') section.boreUnits = line.value.toUpperCase().startsWith('M') ? 'MM' : 'INCH';
        if (line.key === 'UNITS-CO-ORDS') section.coordUnits = line.value.toUpperCase().startsWith('I') ? 'INCH' : 'MM';
        if (line.key === 'PIPELINE-REFERENCE') section.pipelineReference = line.value;
        continue;
      }
      inHeader = false;
      cur = { type: line.key, lines: [], section: doc.sections.length - 1 };
      doc.blocks.push(cur);
      continue;
    }

    if (inHeader || !cur) {
      section.header.push(line.raw);
      if (line.key === 'PIPING-SPEC' && line.value) section.headerSpec = line.tokens[1];
      continue;
    }
    cur.lines.push(line);
  }
  doc.blocks.forEach((b) => doc.sections[b.section].coordUnits === 'INCH' && b.lines.forEach(coordsToMm));
  for (const s of doc.sections) {
    if (s.coordUnits === 'INCH') s.header = s.header.map((h) => (/^\s*UNITS-CO-ORDS\b/i.test(h) ? 'UNITS-CO-ORDS MM' : h));
  }
  return doc;
}

/** Líneas que llevan un punto: END-POINT, CENTRE-POINT, BRANCH1-POINT, CO-ORDS... */
const POINT_KEY = /^(CO-ORDS|[A-Z0-9-]*-POINT)$/;

/** Pasa el punto de una línea de pulgadas a mm: la app trabaja y exporta en mm */
function coordsToMm(line: PcfLine): void {
  if (!POINT_KEY.test(line.key)) return;
  const xyz = line.tokens.slice(1, 4).map(parseFloat);
  if (xyz.length < 3 || !xyz.every(Number.isFinite)) return;
  xyz.forEach((v, i) => (line.tokens[i + 1] = formatCoord(v * 25.4)));
  line.value = line.tokens.slice(1).join(' ');
  line.raw = `${line.raw.match(/^\s*/)![0]}${line.tokens.join(' ')}`;
}

/** Tipo de pieza de la app para cada bloque PCF; null = no es una pieza (WELD, SUPPORT...) */
export function componentTypeForBlock(type: string, hasEndPoints: boolean): ComponentType | null {
  if (type === 'PIPE' || type === 'PIPE-FIXED') return 'PIPE';
  if (type === 'ELBOW' || type === 'BEND') return 'ELBOW';
  if (type.startsWith('TEE')) return 'TEE';
  if (type === 'CROSS') return 'CROSS';
  if (type.startsWith('FLANGE')) return 'FLANGE';
  if (type.startsWith('VALVE')) return 'VALVE';
  if (type.startsWith('INSTRUMENT')) return 'INSTRUMENT';
  if (type.startsWith('REDUCER')) return 'REDUCER';
  if (type === 'CAP') return 'CAP';
  if (type === 'OLET' || type === 'ELBOLET') return 'OLET';
  if (type === 'COUPLING' || type === 'UNION') return 'COUPLING';
  if (/^(WELD|GASKET|BOLT|SUPPORT|END-POSITION|END-CONNECTION|MESSAGE|TEXT|COMPONENT-|ISOGEN|LOCATION)/.test(type)) return null;
  return hasEndPoints ? 'MISC' : null;
}

/** Bloque PCF para una pieza creada en la app */
export function blockTypeForComponent(type: ComponentType, eccentric: boolean): string {
  switch (type) {
    case 'REDUCER':
      return eccentric ? 'REDUCER-ECCENTRIC' : 'REDUCER-CONCENTRIC';
    case 'BOLT_SET':
      return 'BOLT';
    case 'MISC':
      return 'MISC-COMPONENT';
    default:
      return type;
  }
}

/** Diámetro nominal en pulgadas a partir del valor del PCF */
export function boreToInch(raw: number, units: 'INCH' | 'MM'): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return units === 'MM' ? dnToInch(raw) : raw;
}

/**
 * El diámetro de un bloque original, en las unidades de la cabecera con la que se va a escribir:
 * una pieza que pasó a otra línea puede venir de un PCF en mm y salir en uno en pulgadas.
 * `sizes` son los diámetros de la pieza, en pulgadas: dicen en qué unidad estaba el número.
 */
export function boreInUnits(raw: string, sizes: number[], units: 'INCH' | 'MM'): string {
  const value = parseFloat(raw);
  const is = (u: 'INCH' | 'MM') => sizes.some((nd) => Math.abs(boreToInch(value, u) - nd) < 0.01);
  const other = units === 'MM' ? 'INCH' : 'MM';
  return !Number.isFinite(value) || is(units) || !is(other) ? raw : formatBore(boreToInch(value, other), units);
}

export function formatBore(ndInch: number, units: 'INCH' | 'MM'): string {
  if (units === 'MM') return inchToDn(ndInch).toFixed(4);
  return String(Number(ndInch.toFixed(4)));
}

export function formatCoord(v: number): string {
  const s = v.toFixed(4);
  return s === '-0.0000' ? '0.0000' : s;
}

/**
 * Extremos que indica el SKEY (últimas dos letras): FL, BW, SW, SC/TH roscado, WF wafer, PL liso.
 * Para bridas la primera letra del par es la cara y el resto el lado caño (FLSO → cara + SO).
 */
export function endsFromSkey(skey: string | undefined, type: ComponentType): { face?: string; body?: string } {
  const k = (skey || '').toUpperCase();
  const tail = k.slice(-2);
  const map: Record<string, string> = { FL: 'FL', BW: 'BV', SW: 'SW', SC: 'THDF', TH: 'THDF', WF: 'WF', LG: 'LUG', PL: 'PL', SO: 'SO', CP: 'PL' };
  if (type === 'FLANGE') {
    if (k.startsWith('FL') || k.startsWith('FB')) {
      const body = k === 'FLWN' ? 'BV' : map[tail];
      return { face: 'FL', body: k.startsWith('FLBL') || k.startsWith('FB') ? undefined : body };
    }
    return { face: 'FL' };
  }
  if (type === 'OLET') {
    // En los olets el tipo va adelante: SOLO / SKSW sockolet, THOL / THSC thredolet, WOLO / WTBW weldolet
    if (/^(SO|SK)/.test(k)) return { body: 'SW' };
    if (/^TH/.test(k)) return { body: 'THDF' };
  }
  return { body: map[tail] };
}

/** SKEY por defecto para piezas sin dato de spec (mismas claves que Isogen) */
export function defaultSkey(type: ComponentType, endType: EndType, description = ''): string {
  const e = endType === 'FLANG' ? 'FL' : endType === 'SW' ? 'SW' : endType === 'THD' ? 'SC' : 'BW';
  const d = description.toUpperCase();
  switch (type) {
    case 'ELBOW':
      return `EL${e}`;
    case 'TEE':
      return `TE${e}`;
    case 'CROSS':
      return `CR${e}`;
    case 'REDUCER':
      return `RC${e}`;
    case 'CAP':
      return `CP${e}`;
    case 'OLET':
      return endType === 'SW' ? 'SKSW' : endType === 'THD' ? 'THSC' : 'WOLO';
    case 'COUPLING':
      return `CP${e}`;
    case 'FLANGE':
      return /BLIND|CIEGA/.test(d) ? 'FLBL' : /SLIP|\bSO\b/.test(d) ? 'FLSO' : endType === 'SW' ? 'FLSW' : 'FLWN';
    case 'VALVE': {
      const kind = /GLOBE|GLOBO/.test(d)
        ? 'VV'
        : /CHECK|RETENCION/.test(d)
        ? 'VC'
        : /BALL|ESFERICA/.test(d)
        ? 'VB'
        : /BUTTERFLY|MARIPOSA/.test(d)
        ? 'VF'
        : /PLUG|MACHO/.test(d)
        ? 'VP'
        : /DIAPHRAGM|DIAFRAGMA/.test(d)
        ? 'VD'
        : 'VT';
      return `${kind}${e}`;
    }
    case 'INSTRUMENT':
      return `IN${e}`;
    default:
      return '';
  }
}

/** Dirección PCF (UP, DOWN, EAST, WEST, NORTH, SOUTH) del eje dominante; Z arriba, Y norte */
export function directionName(x: number, y: number, z: number): string {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  if (az >= ax && az >= ay) return z >= 0 ? 'UP' : 'DOWN';
  if (ax >= ay) return x >= 0 ? 'EAST' : 'WEST';
  return y >= 0 ? 'NORTH' : 'SOUTH';
}

export function directionVector(name: string): [number, number, number] | null {
  switch (name.toUpperCase()) {
    case 'UP':
      return [0, 0, 1];
    case 'DOWN':
      return [0, 0, -1];
    case 'EAST':
      return [1, 0, 0];
    case 'WEST':
      return [-1, 0, 0];
    case 'NORTH':
      return [0, 1, 0];
    case 'SOUTH':
      return [0, -1, 0];
    default:
      return null;
  }
}
