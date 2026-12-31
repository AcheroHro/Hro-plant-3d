import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { useProjectStore } from '../../store/useProjectStore';
import { usePipingStore } from '../../store/usePipingStore';
import { readIncoming } from '../incomingFiles';

/** ZIP armado por la maqueta 3D: SKS-L03, SKS-L12 y control.txt */
const zip = new Uint8Array(fs.readFileSync(path.resolve(process.cwd(), 'test-fixtures/maqueta/dos-lineas.zip')));
const raw = (name: string, data: Uint8Array | string) => {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return { name, arrayBuffer: async () => bytes.slice().buffer as ArrayBuffer };
};

describe('Archivos que se abren con la app', () => {
  beforeEach(() => useProjectStore.setState({ pendingPcfImport: null, isProjectsOpen: false, backupMessage: null }));

  it('saca los PCF del ZIP de la maqueta y deja afuera el control', async () => {
    const { files, problems } = await readIncoming([raw('PCF_2_lineas.zip', zip)]);
    expect(problems).toEqual([]);
    expect(files.map((f) => f.name.split('_')[0])).toEqual(['SKS-L03', 'SKS-L12']);
    expect(files.every((f) => /^PIPELINE-REFERENCE/m.test(f.text))).toBe(true);
  });

  it('lo reconoce aunque el teléfono le cambie el nombre, y se mezcla con PCF sueltos', async () => {
    const { files } = await readIncoming([raw('compartido.pcf', zip), raw('suelto.pcf', 'PIPELINE-REFERENCE X-1\n')]);
    expect(files).toHaveLength(3);
    expect(files[2]).toEqual({ name: 'suelto.pcf', text: 'PIPELINE-REFERENCE X-1\n' });
  });

  it('abre la misma confirmación que al elegir los PCF sueltos', async () => {
    await useProjectStore.getState().openFiles([raw('PCF_2_lineas.zip', zip)]);
    expect(useProjectStore.getState().pendingPcfImport?.lines.map((l) => l.lineRef)).toEqual(['SKS-L03', 'SKS-L12']);
  });

  it('avisa si el ZIP está cortado, dañado por dentro o no trae PCF', async () => {
    const inner = zip.slice();
    // Rompe el encabezado del segundo archivo: el índice sigue diciendo que está
    const second = [...inner.keys()].slice(4).find((i) => inner[i] === 0x50 && inner[i + 1] === 0x4b && inner[i + 2] === 3 && inner[i + 3] === 4)!;
    inner[second] = 0;
    const empty = new Uint8Array([0x50, 0x4b, 5, 6, ...new Array(18).fill(0)]);
    for (const [data, why] of [[zip.slice(0, zip.length - 200), /incompleto/], [inner, /incompleto/], [empty, /ningún PCF/], [new Uint8Array(50), /no es un ZIP/]] as const) {
      const { files, problems } = await readIncoming([raw('x.zip', data)]);
      expect(files).toEqual([]);
      expect(problems[0]).toMatch(why);
    }
    useProjectStore.setState({ isProjectsOpen: true });
    await useProjectStore.getState().openFiles([raw('x.zip', empty)]);
    expect(useProjectStore.getState().pendingPcfImport).toBeNull();
    expect(usePipingStore.getState().statusMessage).toMatch(/"x\.zip".*ningún PCF/);
    expect(useProjectStore.getState().backupMessage?.error).toBe(true);
  });
});
