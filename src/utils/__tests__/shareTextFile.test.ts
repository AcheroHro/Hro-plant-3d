import { afterEach, describe, expect, it, vi } from 'vitest';
import { shareTextFile } from '../fileDownloader';

const failing = (name: string) => () => Promise.reject(Object.assign(new Error(name), { name }));
const run = (nav: object) => {
  vi.stubGlobal('navigator', nav);
  return shareTextFile('Skid.achero.txt', '{}', 'Skid');
};

describe('Compartir el proyecto', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('manda un archivo de texto con su nombre', async () => {
    const share = vi.fn(async (_: ShareData) => undefined);
    expect(await run({ canShare: () => true, share })).toBe('shared');
    const [file] = share.mock.calls[0][0].files!;
    expect([file.name, file.type, await file.text()]).toEqual(['Skid.achero.txt', 'text/plain', '{}']);
  });

  it('cancelar no es lo mismo que no poder compartir', async () => {
    expect(await run({ canShare: () => true, share: failing('AbortError') })).toBe('cancelled');
    expect(await run({ canShare: () => true, share: failing('NotAllowedError') })).toBe('unsupported');
    expect(await run({})).toBe('unsupported');
  });
});
