import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { PipingGraph } from '../../graph/PipingGraph';
import { PcfImporter } from '../../importers/PcfImporter';
import { computeSpools } from '../../spools/spoolEngine';
import { loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { applyWeldPatch, matchWelds, weldLogSheet, weldProgress, weldStatus } from '../weldLog';

async function line() {
  const spec = await loadSpec('AES-CS150-A53');
  return PcfImporter.importFromPcf(readFixtureText('pcf/acido', 'L01.pcf'), spec).graph;
}

describe('Registro de soldaduras', () => {
  it('el estado sale de los datos cargados', () => {
    expect(weldStatus(null)).toBe('PENDIENTE');
    expect(weldStatus({ wps: 'W1' })).toBe('PENDIENTE');
    expect(weldStatus({ welder: 'A' })).toBe('SOLDADA');
    expect(weldStatus({ welder: 'A', visual: 'OK' })).toBe('APROBADA');
    expect(weldStatus({ welder: 'A', visual: 'OK', ndtMethod: 'RT' })).toBe('SOLDADA');
    expect(weldStatus({ welder: 'A', visual: 'OK', ndtMethod: 'RT', ndtResult: 'NO' })).toBe('REPARAR');
    expect(weldStatus({ welder: 'A', visual: 'OK', ndtMethod: 'RT', ndtResult: 'OK' })).toBe('APROBADA');
  });

  it('carga varias juntas a la vez, borra con vacío y cuenta el avance', async () => {
    const res = computeSpools(await line());
    let m = matchWelds(res, []);
    let log = applyWeldPatch([], m.rows.slice(0, 3), { welder: ' W-07 ', wps: 'WPS-1', visual: 'OK' }, 1);
    m = matchWelds(res, log);
    expect(m.rows.filter((r) => r.data?.welder === 'W-07')).toHaveLength(3);
    const p = weldProgress(m.rows);
    expect([p.welded, p.approved, p.total]).toEqual([3, 3, res.welds.length]);
    log = applyWeldPatch(log, [m.rows[0]], { welder: '' }, 2);
    expect(log).toHaveLength(3);
    expect(log[0].welder).toBeUndefined();
    expect(log[0].wps).toBe('WPS-1');
    expect(weldLogSheet(matchWelds(res, log).rows)[0].rows).toHaveLength(res.welds.length);
  });

  it('si cambian los identificadores de las juntas, el dato sigue en la misma soldadura', async () => {
    const res = computeSpools(await line());
    const target = matchWelds(res, []).rows[4];
    const log = applyWeldPatch([], [target], { welder: 'W-01' }).map((r) => ({ ...r, key: 'otra-junta' }));
    const { rows, orphans } = matchWelds(res, log);
    expect(orphans).toHaveLength(0);
    expect(rows.filter((r) => r.data).map((r) => r.weld.number)).toEqual([target.weld.number]);
  });

  it('borrar piezas renumera las soldaduras pero no corre los datos; lo que se queda sin junta no se pierde', async () => {
    const g = await line();
    const before = matchWelds(computeSpools(g), []).rows;
    let log = applyWeldPatch([], [before[0]], { welder: 'PRIMERA' });
    log = applyWeldPatch(log, [before[before.length - 1]], { welder: 'ULTIMA' });
    const last = before[before.length - 1].weld;
    g.removeComponent(before[0].weld.componentIds.find((id) => g.components.get(id)?.type === 'PIPE')!);
    const { rows, orphans } = matchWelds(computeSpools(g), log);
    expect(orphans.map((o) => o.welder)).toEqual(['PRIMERA']);
    const kept = rows.find((r) => r.data)!;
    expect(kept.data!.welder).toBe('ULTIMA');
    expect(kept.weld.position.distanceTo(last.position)).toBeLessThan(1e-6);
    expect(kept.weld.number).not.toBe(last.number);
  });

  it('los injertos, que no tienen junta, también se registran', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const g = new PipingGraph('AES-CS150-A53', 3);
    const pipe = g.addPipe(new THREE.Vector3(0, 0, 0), new THREE.Vector3(2000, 0, 0), spec.findPipe(3)!);
    g.addBranchOnPipe(pipe.id, 500, new THREE.Vector3(0, 0, 1), spec.findPipe(1)!, null);
    const res = computeSpools(g);
    const olet = matchWelds(res, []).rows.find((r) => r.weld.type === 'OLET')!;
    const log = applyWeldPatch([], [olet], { welder: 'W-01' });
    expect(matchWelds(res, log).rows.find((r) => r.weld.type === 'OLET')!.data?.welder).toBe('W-01');
  });
});
