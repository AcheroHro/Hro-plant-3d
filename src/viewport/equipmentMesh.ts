import * as THREE from 'three';
import {
  EquipmentRecord,
  equipmentLocalBounds,
  nozzleWorldPose
} from '../core/equipment/equipmentCatalog';
import { VisualStyle } from '../store/useUiConfigStore';

const Y_UP = new THREE.Vector3(0, 1, 0);

/** Diámetro exterior aproximado en mm a partir de diámetro nominal en pulgadas (para dibujar la boquilla) */
function approxOdMm(nd: number): number {
  const table: Record<number, number> = {
    0.5: 21.3,
    0.75: 26.7,
    1: 33.4,
    1.5: 48.3,
    2: 60.3,
    3: 88.9,
    4: 114.3,
    6: 168.3,
    8: 219.1,
    10: 273.1,
    12: 323.9,
    14: 355.6,
    16: 406.4
  };
  return table[nd] ?? Math.max(25, nd * 27);
}

/**
 * Construye el grupo 3D de un equipo de proceso o pipe rack con sus boquillas
 * bridadas interactivas (`userData.nozzleRef`) y referencia seleccionable (`userData.equipmentId`).
 */
export function buildEquipmentGroup(
  eq: EquipmentRecord,
  visualStyle: VisualStyle = 'shaded',
  selected = false
): THREE.Group {
  const root = new THREE.Group();
  root.name = `equipment-${eq.tag}`;
  root.visible = eq.visible;
  root.position.set(eq.position[0], eq.position[1], eq.position[2]);
  root.rotation.z = THREE.MathUtils.degToRad(eq.rotationDeg || 0);

  const xray = visualStyle === 'xray';
  const wireframe = visualStyle === 'wireframe';

  const bodyColor =
    eq.kind === 'centrifugal_pump'
      ? 0x2b6cb0
      : eq.kind === 'heat_exchanger'
        ? 0x4b6b7a
        : eq.kind === 'process_column'
          ? 0x708090
          : eq.kind === 'air_cooler'
            ? 0x556b7f
            : eq.kind === 'filter_strainer'
              ? 0x3b7a57
              : 0x64748b;

  const bodyMat = new THREE.MeshStandardMaterial({
    color: bodyColor,
    metalness: 0.45,
    roughness: 0.52,
    transparent: xray,
    opacity: xray ? 0.34 : 1,
    depthWrite: !xray,
    wireframe
  });
  const baseMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    metalness: 0.35,
    roughness: 0.72,
    transparent: xray,
    opacity: xray ? 0.34 : 1,
    depthWrite: !xray,
    wireframe
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: 0x475569,
    metalness: 0.55,
    roughness: 0.48,
    transparent: xray,
    opacity: xray ? 0.34 : 1,
    depthWrite: !xray,
    wireframe
  });
  const nozzleMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    metalness: 0.4,
    roughness: 0.4,
    transparent: xray,
    opacity: xray ? 0.65 : 1,
    depthWrite: !xray,
    wireframe
  });

  const addBodyMesh = (mesh: THREE.Mesh) => {
    mesh.userData.equipmentId = eq.id;
    root.add(mesh);
  };

  const r = eq.diameterMm / 2;

  if (eq.kind === 'vertical_tank') {
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r, r, eq.lengthMm, 28), bodyMat);
    cyl.rotation.x = Math.PI / 2;
    cyl.position.z = eq.elevationMm + eq.lengthMm / 2;
    addBodyMesh(cyl);

    const topCap = new THREE.Mesh(new THREE.SphereGeometry(r, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), bodyMat);
    topCap.rotation.x = Math.PI / 2;
    topCap.scale.set(1, 0.35, 1);
    topCap.position.z = eq.elevationMm + eq.lengthMm;
    addBodyMesh(topCap);

    const botCap = new THREE.Mesh(new THREE.SphereGeometry(r, 24, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), bodyMat);
    botCap.rotation.x = Math.PI / 2;
    botCap.scale.set(1, 0.35, 1);
    botCap.position.z = eq.elevationMm;
    addBodyMesh(botCap);

    if (eq.elevationMm > 20) {
      const skirt = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.88, r * 0.94, eq.elevationMm, 24, 1, true), baseMat);
      skirt.rotation.x = Math.PI / 2;
      skirt.position.z = eq.elevationMm / 2;
      addBodyMesh(skirt);
    }
  } else if (eq.kind === 'process_column') {
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r, r, eq.lengthMm, 30), bodyMat);
    cyl.rotation.x = Math.PI / 2;
    cyl.position.z = eq.elevationMm + eq.lengthMm / 2;
    addBodyMesh(cyl);

    const topCap = new THREE.Mesh(new THREE.SphereGeometry(r, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), bodyMat);
    topCap.rotation.x = Math.PI / 2;
    topCap.scale.set(1, 0.35, 1);
    topCap.position.z = eq.elevationMm + eq.lengthMm;
    addBodyMesh(topCap);

    const botCap = new THREE.Mesh(new THREE.SphereGeometry(r, 24, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), bodyMat);
    botCap.rotation.x = Math.PI / 2;
    botCap.scale.set(1, 0.35, 1);
    botCap.position.z = eq.elevationMm;
    addBodyMesh(botCap);

    // Anillos rigidizadores / plataformas circulares cada ~2000 mm
    for (let zOff = 2000; zOff < eq.lengthMm - 400; zOff += 2000) {
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(r + 120, r + 120, 70, 28), accentMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.z = eq.elevationMm + zOff;
      addBodyMesh(ring);
    }

    if (eq.elevationMm > 20) {
      const skirt = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.9, r * 0.96, eq.elevationMm, 26), baseMat);
      skirt.rotation.x = Math.PI / 2;
      skirt.position.z = eq.elevationMm / 2;
      addBodyMesh(skirt);

      const baseRing = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.04, r * 1.04, 40, 26), accentMat);
      baseRing.rotation.x = Math.PI / 2;
      baseRing.position.z = 20;
      addBodyMesh(baseRing);
    }
  } else if (eq.kind === 'filter_strainer') {
    const baseH = Math.min(120, eq.elevationMm * 0.5 || 80);
    const base = new THREE.Mesh(new THREE.BoxGeometry(eq.diameterMm * 1.25, eq.diameterMm * 1.25, baseH), baseMat);
    base.position.z = baseH / 2;
    addBodyMesh(base);

    const legH = Math.max(0, eq.elevationMm - baseH);
    if (legH > 10) {
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(55, 55, legH), baseMat);
          leg.position.set(sx * r * 0.65, sy * r * 0.65, baseH + legH / 2);
          addBodyMesh(leg);
        }
      }
    }

    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r, r, eq.lengthMm, 24), bodyMat);
    cyl.rotation.x = Math.PI / 2;
    cyl.position.z = eq.elevationMm + eq.lengthMm / 2;
    addBodyMesh(cyl);

    const botCap = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), bodyMat);
    botCap.rotation.x = Math.PI / 2;
    botCap.scale.set(1, 0.35, 1);
    botCap.position.z = eq.elevationMm;
    addBodyMesh(botCap);

    // Brida de tapa abulonada superior
    const coverFlange = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.15, r * 1.15, 75, 24), accentMat);
    coverFlange.rotation.x = Math.PI / 2;
    coverFlange.position.z = eq.elevationMm + eq.lengthMm - 20;
    addBodyMesh(coverFlange);

    const topCap = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), bodyMat);
    topCap.rotation.x = Math.PI / 2;
    topCap.scale.set(1, 0.35, 1);
    topCap.position.z = eq.elevationMm + eq.lengthMm;
    addBodyMesh(topCap);
  } else if (eq.kind === 'horizontal_vessel') {
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r, r, eq.lengthMm, 28), bodyMat);
    cyl.rotation.z = Math.PI / 2;
    cyl.position.z = eq.elevationMm;
    addBodyMesh(cyl);

    for (const sign of [-1, 1]) {
      const cap = new THREE.Mesh(new THREE.SphereGeometry(r, 24, 12), bodyMat);
      cap.scale.set(0.35, 1, 1);
      cap.position.set(sign * (eq.lengthMm / 2), 0, eq.elevationMm);
      addBodyMesh(cap);

      const saddleH = Math.max(80, eq.elevationMm - r * 0.45);
      const saddle = new THREE.Mesh(new THREE.BoxGeometry(180, r * 1.65, saddleH), baseMat);
      saddle.position.set(sign * (eq.lengthMm * 0.32), 0, saddleH / 2);
      addBodyMesh(saddle);
    }
  } else if (eq.kind === 'heat_exchanger') {
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r, r, eq.lengthMm, 28), bodyMat);
    cyl.rotation.z = Math.PI / 2;
    cyl.position.z = eq.elevationMm;
    addBodyMesh(cyl);

    // Cabezal trasero elíptico
    const rearCap = new THREE.Mesh(new THREE.SphereGeometry(r, 24, 12), bodyMat);
    rearCap.scale.set(0.35, 1, 1);
    rearCap.position.set(-eq.lengthMm / 2, 0, eq.elevationMm);
    addBodyMesh(rearCap);

    // Bridas del casco y cabezal estacionario (bonete +X)
    const bodyFlange = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.15, r * 1.15, 70, 26), accentMat);
    bodyFlange.rotation.z = Math.PI / 2;
    bodyFlange.position.set(eq.lengthMm / 2, 0, eq.elevationMm);
    addBodyMesh(bodyFlange);

    const channel = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.02, r * 1.02, 380, 26), bodyMat);
    channel.rotation.z = Math.PI / 2;
    channel.position.set(eq.lengthMm / 2 + 210, 0, eq.elevationMm);
    addBodyMesh(channel);

    const endFlange = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.16, r * 1.16, 65, 26), accentMat);
    endFlange.rotation.z = Math.PI / 2;
    endFlange.position.set(eq.lengthMm / 2 + 390, 0, eq.elevationMm);
    addBodyMesh(endFlange);

    for (const sign of [-1, 1]) {
      const saddleH = Math.max(80, eq.elevationMm - r * 0.45);
      const saddle = new THREE.Mesh(new THREE.BoxGeometry(190, r * 1.65, saddleH), baseMat);
      saddle.position.set(sign * (eq.lengthMm * 0.3), 0, saddleH / 2);
      addBodyMesh(saddle);
    }
  } else if (eq.kind === 'air_cooler') {
    const halfL = eq.lengthMm / 2;
    const halfW = r;
    const colH = eq.elevationMm;
    const colSec = 150;

    // 4 columnas soporte
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const col = new THREE.Mesh(new THREE.BoxGeometry(colSec, colSec, colH), accentMat);
        col.position.set(sx * (halfL - 180), sy * (halfW - 140), colH / 2);
        addBodyMesh(col);

        const plate = new THREE.Mesh(new THREE.BoxGeometry(colSec * 1.6, colSec * 1.6, 28), baseMat);
        plate.position.set(sx * (halfL - 180), sy * (halfW - 140), 14);
        addBodyMesh(plate);
      }
    }

    // Cajón de haz aletado
    const bundle = new THREE.Mesh(new THREE.BoxGeometry(eq.lengthMm - 280, eq.diameterMm, 360), bodyMat);
    bundle.position.set(0, 0, colH + 180);
    addBodyMesh(bundle);

    // Colectores en los extremos ±X
    for (const sx of [-1, 1]) {
      const header = new THREE.Mesh(new THREE.BoxGeometry(200, eq.diameterMm * 0.96, 380), accentMat);
      header.position.set(sx * (halfL - 60), 0, colH + 220);
      addBodyMesh(header);
    }

    // Anillos de ventiladores superiores
    const fanCount = eq.lengthMm >= 3000 ? 2 : 1;
    const fanR = Math.min(eq.diameterMm * 0.4, (eq.lengthMm - 600) / (fanCount * 2.2));
    for (let i = 0; i < fanCount; i++) {
      const fx = fanCount === 1 ? 0 : (i === 0 ? -1 : 1) * (eq.lengthMm * 0.22);
      const shroud = new THREE.Mesh(new THREE.CylinderGeometry(fanR, fanR * 1.06, 240, 24, 1, true), baseMat);
      shroud.rotation.x = Math.PI / 2;
      shroud.position.set(fx, 0, colH + 480);
      addBodyMesh(shroud);

      const hub = new THREE.Mesh(new THREE.CylinderGeometry(fanR * 0.22, fanR * 0.22, 160, 16), accentMat);
      hub.rotation.x = Math.PI / 2;
      hub.position.set(fx, 0, colH + 480);
      addBodyMesh(hub);
    }
  } else if (eq.kind === 'rectangular_tank') {
    const H = Math.max(200, eq.heightMm ?? 1500);
    if (eq.elevationMm > 10) {
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(eq.lengthMm + 120, eq.diameterMm + 120, eq.elevationMm), baseMat);
      plinth.position.set(0, 0, eq.elevationMm / 2);
      addBodyMesh(plinth);
    }
    const tankBody = new THREE.Mesh(new THREE.BoxGeometry(eq.lengthMm, eq.diameterMm, H), bodyMat);
    tankBody.position.set(0, 0, eq.elevationMm + H / 2);
    addBodyMesh(tankBody);

    const rim = new THREE.Mesh(new THREE.BoxGeometry(eq.lengthMm + 80, eq.diameterMm + 80, 60), accentMat);
    rim.position.set(0, 0, eq.elevationMm + H - 20);
    addBodyMesh(rim);
  } else if (eq.kind === 'pipe_rack') {
    // Pipe Rack metálico estructural: 3 pórticos (2 vanos) con vigas en cada nivel BOP
    const width = eq.diameterMm;
    const halfW = width / 2;
    const halfL = eq.lengthMm / 2;
    const colH = eq.elevationMm;
    const colSec = 160;
    const beamH = 180;
    const beamW = 140;
    const levels = eq.beamLevelsMm?.length ? eq.beamLevelsMm : [3000, 4200];
    const baysX = [-halfL, 0, halfL];

    for (const bx of baysX) {
      for (const side of [-1, 1]) {
        const col = new THREE.Mesh(new THREE.BoxGeometry(colSec, colSec, colH), accentMat);
        col.position.set(bx, side * halfW, colH / 2);
        addBodyMesh(col);

        const plate = new THREE.Mesh(new THREE.BoxGeometry(colSec * 1.7, colSec * 1.7, 24), baseMat);
        plate.position.set(bx, side * halfW, 12);
        addBodyMesh(plate);
      }

      // Vigas transversales por nivel (la cara superior queda exactamente en z = level = BOP)
      for (const level of levels) {
        const beam = new THREE.Mesh(new THREE.BoxGeometry(beamW, width + colSec, beamH), accentMat);
        beam.position.set(bx, 0, level - beamH / 2);
        beam.userData.rackLevelMm = eq.position[2] + level;
        beam.userData.rackTag = eq.tag;
        beam.userData.equipmentId = eq.id;
        root.add(beam);
      }
    }

    // Largueros longitudinales en ambos costados a la altura de cada nivel
    for (const level of levels) {
      for (const side of [-1, 1]) {
        const stringer = new THREE.Mesh(new THREE.BoxGeometry(eq.lengthMm, beamW * 0.85, beamH * 0.85), baseMat);
        stringer.position.set(0, side * halfW, level - beamH / 2);
        addBodyMesh(stringer);
      }
    }
  } else {
    // Bomba centrífuga sobre skid
    const skid = new THREE.Mesh(new THREE.BoxGeometry(eq.lengthMm, 520, 120), baseMat);
    skid.position.set(0, 0, 60);
    addBodyMesh(skid);

    const motor = new THREE.Mesh(new THREE.CylinderGeometry(165, 165, 480, 20), baseMat);
    motor.rotation.z = Math.PI / 2;
    motor.position.set(-220, 0, eq.elevationMm);
    addBodyMesh(motor);

    const coupling = new THREE.Mesh(new THREE.CylinderGeometry(55, 55, 180, 14), bodyMat);
    coupling.rotation.z = Math.PI / 2;
    coupling.position.set(110, 0, eq.elevationMm);
    addBodyMesh(coupling);

    const volute = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 190, 24), bodyMat);
    volute.rotation.z = Math.PI / 2;
    volute.position.set(340, 0, eq.elevationMm);
    addBodyMesh(volute);
  }

  // Boquillas bridadas con zona táctil para arrancar o conectar cañerías directo desde el equipo
  for (const nozzle of eq.nozzles) {
    const od = approxOdMm(nozzle.nominalDiameter);
    const neckLen = Math.max(40, nozzle.projectionMm ?? 140);
    const flangeR = od * 0.88;
    const dir = new THREE.Vector3(...nozzle.localDir).normalize();
    const face = new THREE.Vector3(...nozzle.localPos);
    const quat = new THREE.Quaternion().setFromUnitVectors(Y_UP, dir);

    const neck = new THREE.Mesh(new THREE.CylinderGeometry(od / 2, od / 2, neckLen, 16), nozzleMat);
    neck.position.copy(face).addScaledVector(dir, -neckLen / 2);
    neck.quaternion.copy(quat);

    const flange = new THREE.Mesh(new THREE.CylinderGeometry(flangeR, flangeR, 26, 20), nozzleMat);
    flange.position.copy(face).addScaledVector(dir, -13);
    flange.quaternion.copy(quat);

    // Anillo cyan en la cara de la boquilla (indicador visual de puerto conectable)
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(od * 0.62, Math.max(5, od * 0.08), 8, 20),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, depthTest: false, transparent: true })
    );
    ring.position.copy(face);
    ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
    ring.renderOrder = 990;

    // Zona táctil amplia (invisible) para facilitar el toque con el dedo en móvil
    const hit = new THREE.Mesh(
      new THREE.SphereGeometry(Math.max(70, flangeR * 1.15), 10, 10),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    hit.position.copy(face);

    const world = nozzleWorldPose(eq, nozzle);
    const nozzleRef = {
      equipmentId: eq.id,
      equipmentTag: eq.tag,
      nozzleId: nozzle.id,
      nozzleTag: nozzle.tag,
      nominalDiameter: nozzle.nominalDiameter,
      pressureClass: nozzle.pressureClass || '150',
      position: [world.position.x, world.position.y, world.position.z] as [number, number, number],
      direction: [world.direction.x, world.direction.y, world.direction.z] as [number, number, number]
    };
    neck.userData.nozzleRef = nozzleRef;
    flange.userData.nozzleRef = nozzleRef;
    ring.userData.nozzleRef = nozzleRef;
    hit.userData.nozzleRef = nozzleRef;

    root.add(neck, flange, ring, hit);
  }

  // Contorno celeste cuando el equipo está seleccionado para edición
  if (selected) {
    const bounds = equipmentLocalBounds(eq);
    const pad = 60;
    const size = new THREE.Vector3().subVectors(bounds.max, bounds.min).addScalar(pad * 2);
    const center = new THREE.Vector3().addVectors(bounds.min, bounds.max).multiplyScalar(0.5);
    const wire = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(Math.max(100, size.x), Math.max(100, size.y), Math.max(100, size.z))),
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.9, depthTest: false })
    );
    wire.position.copy(center);
    wire.renderOrder = 995;
    wire.name = 'equipment-selection-outline';
    root.add(wire);
  }

  return root;
}
