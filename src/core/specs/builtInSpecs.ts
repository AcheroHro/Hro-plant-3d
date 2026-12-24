/** De acá salen los instrumentos, con cualquier spec de cañería activa */
export const INSTRUMENT_SPECS = ['Instrumentation_Imperial', 'Instrumentation_Metric'];

/** Specs que vienen con la app (se eligen en Archivo sin cargar archivos), como se agrupan en el selector */
export const BUILT_IN_SPEC_GROUPS: { label: string; specs: string[] }[] = [
  {
    label: 'Specs de cañería',
    specs: ['CS150', 'SS150', 'AES-CS150-A53', 'AES-CS150-HRL', 'AES-THD3000', 'AES-CPVC80', 'Grooved_Class_150']
  },
  {
    label: 'Genéricas de Plant 3D',
    specs: ['CustomParts_Imperial', 'CustomParts_Metric', 'PlaceHolder_Imperial', 'PlaceHolder_Metric']
  },
  { label: 'Solo instrumentos (sin caños)', specs: INSTRUMENT_SPECS }
];

export const BUILT_IN_SPECS = BUILT_IN_SPEC_GROUPS.flatMap((g) => g.specs);

/** La que se abre la primera vez */
export const DEFAULT_SPEC = 'CS150';

/** Spec de soportes de Plant 3D: no se rutea con ella, da los nombres para el editor de soportes */
export const SUPPORTS_SPEC = 'PipeSupportsSpec';

/** Specs que la app conoce: las integradas, más las que se cargaron (la activa, la del modelo) */
export function knownSpecCodes(...loaded: (string | undefined | null)[]): string[] {
  const out = new Set([...BUILT_IN_SPECS, SUPPORTS_SPEC].map((s) => s.toUpperCase()));
  for (const s of loaded) if (s) out.add(s.toUpperCase());
  return [...out];
}
