/**
 * Manual en PDF.
 *   node scripts/manual-pdf.cjs capturas   saca las capturas de la app (antes: npm run build && npx vite preview --port 4173)
 *   node scripts/manual-pdf.cjs            arma public/MANUAL_USUARIO_ACHERO_PLANT_3D.pdf desde docs/manual-pdf/manual.html
 * Necesita Playwright con Chromium; las láminas de ejemplo, también pdftoppm (poppler-utils).
 */
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'docs/manual-pdf');
const IMG = path.join(SRC, 'img');
const OUT = path.join(ROOT, 'public/MANUAL_USUARIO_ACHERO_PLANT_3D.pdf');
const APP = process.env.APP_URL || 'http://localhost:4173/';
const PCF = path.join(ROOT, 'test-fixtures/pcf/acido/L10.pcf');

async function pdf() {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto('file://' + path.join(SRC, 'manual.html'));
  await page.evaluate(() => document.fonts.ready);
  const broken = await page.evaluate(() => [...document.images].filter((i) => !i.naturalWidth).map((i) => i.src));
  if (broken.length) throw new Error('Faltan imágenes: ' + broken.join(', '));
  await page.pdf({
    path: OUT,
    format: 'A4',
    printBackground: true,
    preferCSSPageSize: true,
    outline: true,
    tagged: true,
    displayHeaderFooter: true,
    headerTemplate: '<span></span>',
    footerTemplate:
      '<div style="width:100%;padding:0 16mm;font:8px Inter,Arial,sans-serif;color:#5d6879;display:flex;justify-content:space-between"><span>Achero Plant 3D · Manual de usuario</span><span class="pageNumber"></span></div>'
  });
  await browser.close();
  console.log(OUT, Math.round(fs.statSync(OUT).size / 1024) + ' KB');
}

async function captures() {
  fs.mkdirSync(IMG, { recursive: true });
  const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] });
  const only = process.argv.slice(3);

  const open = async ({ pc = false, load = true, onImport } = {}) => {
    const context = await browser.newContext(
      pc
        ? { viewport: { width: 1440, height: 860 }, deviceScaleFactor: 1.5 }
        : { viewport: { width: 412, height: 860 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
    );
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(APP);
    await page.waitForTimeout(1500);
    if (!pc) await page.getByText('Saltar', { exact: true }).last().click();
    if (load) {
      await page.setInputFiles('input[type=file][accept*=".pcf"]', PCF);
      await page.getByRole('button', { name: 'Crear', exact: true }).waitFor();
      if (onImport) await onImport(page);
      await page.getByRole('button', { name: 'Crear', exact: true }).click();
      await page.waitForTimeout(2500);
    }
    await page.getByText('Lista para usar sin señal en obra').first().waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {});
    return page;
  };
  const shot = (page, name) => page.screenshot({ path: path.join(IMG, name + '.jpg'), type: 'jpeg', quality: 82 });
  const tap = async (page, name, wait = 700) => {
    await page.getByRole('button', { name }).first().click();
    await page.waitForTimeout(wait);
  };
  const file = async (page, name, wait = 1500) => {
    await tap(page, /^Archivo/, 400);
    await tap(page, name, wait);
  };
  /** Primera hoja del PDF que baja la app, como imagen */
  const sheet = async (page, button, name) => {
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 40000 }), button.click()]);
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'manual-')), 'hoja.pdf');
    await download.saveAs(tmp);
    execFileSync('pdftoppm', ['-r', '150', '-f', '1', '-l', '1', '-singlefile', '-png', tmp, path.join(IMG, name)]);
  };
  const longPipe = async (page) => {
    // Recorre la línea hasta un caño con largo editable de más de 200 mm
    for (let i = 0; i < 40; i++) {
      await page.getByRole('button', { name: 'Pieza siguiente del spool' }).click();
      await page.waitForTimeout(250);
      const field = page.locator('[data-tour="dock"] input').first();
      if ((await field.count()) && Number(await field.inputValue()) > 200) return field;
    }
    throw new Error('No encontré un caño largo');
  };

  const jobs = {
    trazar: async () => {
      const page = await open({ load: false });
      await shot(page, 'trazar');
      await tap(page, 'Poner pieza');
      await shot(page, 'poner-pieza');
    },
    linea: async () => {
      const page = await open({ onImport: (p) => shot(p, 'importar') });
      await shot(page, 'linea');
      await tap(page, /^Archivo/);
      await shot(page, 'archivo');
    },
    pieza: async () => {
      const page = await open();
      await longPipe(page);
      await page.waitForTimeout(700);
      await shot(page, 'cano');
    },
    campo: async () => {
      const page = await open();
      const field = await longPipe(page);
      await field.fill(String(Number(await field.inputValue()) + 100));
      await field.press('Enter');
      await page.waitForTimeout(600);
      await file(page, /^Informe de campo/);
      await shot(page, 'campo');
      await tap(page, /^Notas/);
      await shot(page, 'notas');
      await tap(page, /^Informe PDF/);
      await shot(page, 'informe');
    },
    soporte: async () => {
      const page = await open();
      await longPipe(page);
      await tap(page, 'Soporte', 900);
      await shot(page, 'soporte');
    },
    proyectos: async () => {
      const page = await open();
      await file(page, /^Proyectos/);
      await shot(page, 'proyectos');
    },
    planos: async () => {
      const page = await open();
      await file(page, /^Planos/, 2500);
      await sheet(page, page.getByRole('button', { name: /DESCARGAR PDF/ }).first(), 'lamina-2d');
      await page.getByText('Isométricos y Spools').first().click();
      await page.waitForTimeout(2500);
      await shot(page, 'isometricos');
      await sheet(page, page.getByRole('button', { name: /DESCARGAR PDF/ }).first(), 'lamina-iso');
      await page.getByText('Archivo .PCF').first().click();
      await page.waitForTimeout(500);
      await shot(page, 'pcf');
    },
    spools: async () => {
      const page = await open();
      await file(page, /^Spools/);
      await page.locator('button', { hasText: 'SP03' }).first().click();
      await page.waitForTimeout(500);
      await shot(page, 'spool');
      await tap(page, /^Soldaduras/);
      await shot(page, 'soldaduras');
    },
    piezas: async () => {
      const page = await open();
      await file(page, /^Piezas y cortes/);
      await tap(page, /^Cortes/);
      await shot(page, 'cortes');
      await tap(page, /^Plan de corte/);
      await shot(page, 'plan-corte');
    },
    pc: async () => shot(await open({ pc: true }), 'pc')
  };

  const names = only.length ? only : Object.keys(jobs);
  let failed = 0;
  for (let i = 0; i < names.length; i += 4) {
    await Promise.all(
      names.slice(i, i + 4).map((n) =>
        jobs[n]().catch((e) => {
          failed++;
          console.error(`Falló «${n}»: ${e.message.split('\n')[0]}`);
        })
      )
    );
  }
  await browser.close();
  if (failed) process.exit(1);
}

(process.argv[2] === 'capturas' ? captures() : pdf()).catch((e) => {
  console.error(e.message);
  process.exit(1);
});
