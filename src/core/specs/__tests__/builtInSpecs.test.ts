import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { ROOT } from '../../../__tests__/fixtures';
import { loadBundledSpec, loadSupportNames } from '../specLoader';
import { BUILT_IN_SPECS, BUILT_IN_SPEC_GROUPS, DEFAULT_SPEC } from '../builtInSpecs';
import { usePipingStore } from '../../../store/usePipingStore';

/** Los archivos de public/, como los sirve la app */
const serve = (url: string) => {
  const f = path.join(ROOT, 'public', url);
  return Promise.resolve(fs.existsSync(f) ? new Response(new Uint8Array(fs.readFileSync(f))) : new Response('', { status: 404 }));
};
afterEach(() => vi.unstubAllGlobals());

const INSTRUMENTS = BUILT_IN_SPEC_GROUPS.find((g) => g.label.includes('sin caños'))!.specs;

describe('Specs integradas', () => {
  it.each(BUILT_IN_SPECS)('%s abre, se llama como en el selector y sirve para lo que dice su grupo', async (name) => {
    vi.stubGlobal('fetch', serve);
    const { reader: spec } = await loadBundledSpec(name);
    expect(spec.specName).toBe(name);
    const nds = spec.getAvailableNominalDiameters();
    expect(nds.length).toBeGreaterThan(5);
    const hasPipe = spec.catalog.data.parts.some((p) => p.category === 'PIPE');
    expect(hasPipe).toBe(!INSTRUMENTS.includes(name));
    if (hasPipe) {
      expect(spec.findPipe(2)).toBeTruthy();
      expect(spec.findElbow(4, 90)).toBeTruthy();
    }
  });

  it('abre la primera vez con CS150, que está en el selector', () => {
    expect(DEFAULT_SPEC).toBe('CS150');
    expect(BUILT_IN_SPECS).toContain(DEFAULT_SPEC);
  });

  it('la spec de soportes da los nombres de Plant', async () => {
    vi.stubGlobal('fetch', serve);
    const names = await loadSupportNames();
    expect(names.length).toBeGreaterThan(40);
    expect(names).toEqual(expect.arrayContaining(['Dummy Legs', 'Beam Clamp Hanger', 'Pipe guide']));
  });
});

describe('Activar una spec integrada', () => {
  it('si no se puede abrir sigue la anterior, sin un catálogo demo con su nombre', async () => {
    const before = { reader: usePipingStore.getState().specReader, code: usePipingStore.getState().specCode };
    vi.stubGlobal('fetch', () => Promise.reject(new Error('sin señal')));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await usePipingStore.getState().loadBuiltInSpec('AES-CPVC80');
    const s = usePipingStore.getState();
    expect(s.specCode).toBe(before.code);
    expect(s.specReader).toBe(before.reader);
    expect(s.statusMessage).toContain('No se pudo abrir AES-CPVC80');
  });
});
