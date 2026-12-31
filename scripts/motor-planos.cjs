/* Empaqueta src/maqueta/planos.ts en un solo archivo para la maqueta 3D, sin conexión y con su propio THREE.
 *   npm run motor-planos [carpeta de la maqueta]   (sin carpeta queda en dist-maqueta/) */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const target = process.argv[2] ? path.resolve(process.argv[2], 'vendor') : path.join(root, 'dist-maqueta');
const three = { name: 'three-global', setup(b) {
  b.onResolve({ filter: /^three$/ }, () => ({ path: 'three', namespace: 'three-global' }));
  b.onLoad({ filter: /.*/, namespace: 'three-global' }, () => ({ contents: 'module.exports = window.THREE;', loader: 'js' }));
} };

esbuild.build({
  entryPoints: [path.join(root, 'src/maqueta/planos.ts')],
  bundle: true, minify: true, format: 'iife', globalName: 'MaquetaPlanosMotor', target: 'es2020', charset: 'utf8',
  legalComments: 'none', write: false, plugins: [three], metafile: true
}).then((r) => {
  const sha = execFileSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  const code = r.outputFiles[0].text;
  if (/<\/script/i.test(code)) throw new Error('El motor trae </script>: rompería la página de la maqueta.');
  fs.mkdirSync(target, { recursive: true });
  const file = path.join(target, 'planos-motor.js');
  fs.writeFileSync(file, `/* Motor de planos ortogonales. No editar acá: sale de Hro-plant-3d (${sha}) con «npm run motor-planos». */\n${code}`);
  console.log(`${path.relative(process.cwd(), file)}: ${(code.length / 1024).toFixed(0)} KB`);
  if (process.argv.includes('--detalle')) {
    const out = Object.values(r.metafile.outputs)[0].inputs;
    for (const [f, x] of Object.entries(out).sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput).slice(0, 25)) console.log(String(x.bytesInOutput).padStart(8), f);
  }
}).catch((e) => { console.error(e.message); process.exit(1); });
