import { decodeText, readZip } from '../core/specs/zip';
import type { IncomingFile } from '../pwa/pwa';

/** Archivo elegido, compartido o abierto con la app, todavía sin leer */
export interface RawFile {
  name: string;
  arrayBuffer: () => Promise<ArrayBuffer>;
}

/** Un ZIP se reconoce por cómo empieza: al compartirlo, el teléfono a veces le cambia el nombre */
const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b && ((b[2] === 3 && b[3] === 4) || (b[2] === 5 && b[3] === 6));

/** Lee los archivos y saca los PCF de los ZIP, como el que baja la maqueta 3D. Lo que no se pudo leer va en `problems` */
export async function readIncoming(raw: RawFile[]): Promise<{ files: IncomingFile[]; problems: string[] }> {
  const files: IncomingFile[] = [];
  const problems: string[] = [];
  for (const f of raw) {
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      if (!isZip(bytes)) {
        // Un ZIP cortado al principio o de otro tipo no es texto: se avisa en vez de pasarlo como PCF
        if (/\.zip$/i.test(f.name)) throw new Error('está dañado o no es un ZIP. Bajalo de nuevo');
        files.push({ name: f.name, text: decodeText(bytes) });
        continue;
      }
      const inside = [...(await readZip(bytes, true).catch(() => Promise.reject(new Error('está dañado o incompleto. Bajalo de nuevo'))))]
        // Las copias "._" que agrega macOS no son PCF
        .filter(([path]) => /\.pcf$/i.test(path) && !/(^|\/)(__MACOSX\/|\._)/.test(path))
        .map(([path, data]) => ({ path, name: path.split('/').pop()!, text: decodeText(data) }));
      if (!inside.length) throw new Error('no trae ningún PCF');
      const repeated = (name: string) => inside.filter((x) => x.name.toLowerCase() === name.toLowerCase()).length > 1;
      for (const x of inside) files.push({ name: repeated(x.name) ? x.path.replace(/\//g, '_') : x.name, text: x.text });
    } catch (err) {
      problems.push(`No se pudo abrir "${f.name}": ${(err as Error).message}.`);
    }
  }
  return { files, problems };
}
