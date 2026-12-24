import type { Port } from '../../types/piping';
import { isFaceEnd } from '../graph/PipingGraph';
import type { CatalogPart } from './catalogTypes';
import { ConnectionRule, resolveConnection } from './connectionRules';
import { InstrumentKind, instrumentKindOf } from './instrumentKind';
import type { SpecDatabaseReader } from './SpecDatabaseReader';

/** Una pieza de instrumento que se puede montar en la boca, y de qué spec sale */
export interface InstrumentOption {
  reader: SpecDatabaseReader;
  part: CatalogPart;
  kind: InstrumentKind;
  /** Dos bocas: va en línea. Una: va en la punta de un ramal */
  inline: boolean;
}

type MountPort = Pick<Port, 'plantEndType' | 'pressureClass'> & Partial<Pick<Port, 'endType'>>;

const same = (a: number, b: number) => Math.abs(a - b) < 0.001;
const endOf = (part: CatalogPart, i: number) => (part.ports[i]?.endType ?? '').toUpperCase();
const classOf = (part: CatalogPart) => part.pressureClass ?? part.ports[0]?.pressureClass;
const isFacePart = (part: CatalogPart) => isFaceEnd({ plantEndType: endOf(part, 0), endType: 'BW' });

/**
 * Por qué no se puede montar un instrumento en la boca; null si se puede. Las specs de instrumentos
 * no traen bridas ni juntas: la contrabrida sale de la spec de cañería activa y tiene que ser de la
 * misma clase.
 */
export function instrumentProblem(part: CatalogPart, piping: SpecDatabaseReader, nd: number, port?: MountPort | null, rules?: ConnectionRule[]): string | null {
  const onFace = !!port && isFaceEnd(port as Pick<Port, 'plantEndType' | 'endType'>);
  const cls = classOf(part);
  if (isFacePart(part)) {
    if (onFace && port?.plantEndType) {
      const r = resolveConnection({ endType: port.plantEndType, pressureClass: port.pressureClass }, { endType: endOf(part, 0), pressureClass: cls }, rules);
      if (!r.compatible) return r.problems[0] ?? 'No se une a esa brida.';
    }
    if (!onFace || part.ports.length > 1) {
      const flange = piping.findFlange(nd, undefined, { connectToEndType: 'PL', pressureClass: cls });
      if (!flange) return `${piping.specName} no tiene brida para montarlo.`;
      if (cls && flange.pressureClass && flange.pressureClass !== cls) return `${piping.specName} no tiene brida clase ${cls}.`;
    }
    return null;
  }
  if (!port?.plantEndType) return null;
  const fits = (end: string) => resolveConnection({ endType: end }, { endType: endOf(part, 0) }, rules).compatible;
  if (!onFace && fits(port.plantEndType)) return null;
  // La rosca macho necesita una boca hembra; en la hembra entra un niple de la spec
  if (piping.findPipe(nd)?.plantEndTypes?.some(fits)) return null;
  return endOf(part, 0) === 'THDM' ? 'Necesita una boca con rosca hembra.' : 'No se une a esa boca.';
}

/** Specs de donde salen los instrumentos: la activa y las de instrumentos que vienen con la app */
export function instrumentSources(piping: SpecDatabaseReader, extra: readonly SpecDatabaseReader[]): SpecDatabaseReader[] {
  return [piping, ...extra.filter((r) => r.specName !== piping.specName)];
}

/** Instrumentos que se pueden montar en una boca de ese diámetro, uno por familia y spec */
export function mountableInstruments(
  piping: SpecDatabaseReader,
  extra: readonly SpecDatabaseReader[],
  nd: number,
  port?: MountPort | null,
  rules?: ConnectionRule[]
): InstrumentOption[] {
  const out: InstrumentOption[] = [];
  for (const reader of instrumentSources(piping, extra)) {
    const seen = new Set<string>();
    for (const part of reader.catalog.partsOf('INSTRUMENT')) {
      if (!part.ports.length || part.ports.length > 2 || part.ports.some((p) => !same(p.nominalDiameter, nd))) continue;
      const key = part.familyId || part.familyDesc;
      if (seen.has(key) || instrumentProblem(part, piping, nd, port, rules)) continue;
      seen.add(key);
      out.push({ reader, part, kind: instrumentKindOf(part.familyDesc), inline: part.ports.length === 2 });
    }
  }
  return out;
}
