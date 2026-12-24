/** Clase de instrumento según su descripción en la spec o en el PCF */
export type InstrumentKind = 'pressure' | 'temperature' | 'flow' | 'orifice' | 'strainer' | 'other';

export function instrumentKindOf(description: string | undefined): InstrumentKind {
  const d = (description ?? '').toUpperCase();
  if (/ORIFICE|PLACA ORIFICIO/.test(d)) return 'orifice';
  if (/STRAINER|FILTRO/.test(d)) return 'strainer';
  if (/FLOW ?METER|CAUDAL/.test(d)) return 'flow';
  if (/PRESSURE (GAUGE|TRANSM|INDIC)|MAN[OÓ]METRO/.test(d)) return 'pressure';
  if (/TEMPERATURE|TERMO(METRO|CUPLA)|TERMÓMETRO/.test(d)) return 'temperature';
  return 'other';
}

export const INSTRUMENT_LABEL: Record<InstrumentKind, string> = {
  pressure: 'Manómetro',
  temperature: 'Transm. temp.',
  flow: 'Caudalímetro',
  orifice: 'Placa orificio',
  strainer: 'Filtro',
  other: 'Instrumento'
};

/** Letras ISA para el círculo del isométrico */
export function instrumentTag(description: string | undefined): string {
  return { pressure: 'PI', temperature: 'TT', flow: 'FE', orifice: 'FE', strainer: '', other: '' }[instrumentKindOf(description)];
}
