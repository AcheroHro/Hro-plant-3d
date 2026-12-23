import * as THREE from 'three';
import { getSteelProfile, SteelProfileSpec } from '../core/structure/steelProfiles';
import {
  StructuralElement,
  footingDimensions,
  structureLocalBounds
} from '../core/structure/structureCatalog';
import { VisualStyle } from '../store/useUiConfigStore';

/**
 * Construye una barra de perfil normalizado a lo largo del eje X local (`[-L/2, +L/2]`),
 * con la altura del perfil `depthMm` centrada en el eje Z local y el ancho `widthMm` en Y local.
 */
export function buildProfileBarGroup(
  lengthMm: number,
  profile: SteelProfileSpec,
  mat: THREE.Material
): THREE.Group {
  const g = new THREE.Group();
  const L = Math.max(20, lengthMm);
  const h = profile.depthMm;
  const b = profile.widthMm;
  const tf = Math.min(h * 0.4, profile.flangeThkMm);
  const tw = Math.min(b * 0.6, profile.webThkMm);
  const webH = Math.max(4, h - 2 * tf);

  const topFlange = new THREE.Mesh(new THREE.BoxGeometry(L, b, tf), mat);
  topFlange.position.set(0, 0, h / 2 - tf / 2);

  const botFlange = new THREE.Mesh(new THREE.BoxGeometry(L, b, tf), mat);
  botFlange.position.set(0, 0, -h / 2 + tf / 2);

  const web = new THREE.Mesh(new THREE.BoxGeometry(L, tw, webH), mat);
  // Canal UPN: el alma se ubica al costado del ala; doble T (W/IPE/HEB): alma centrada
  web.position.set(0, profile.family === 'UPN' ? -b / 2 + tw / 2 : 0, 0);

  g.add(topFlange, botFlange, web);
  return g;
}

/**
 * Construye la malla 3D de un elemento estructural metálico o de hormigón con perfiles reales
 * (W, IPE, HEB, UPN) y marca `userData.structureId` en cada malla para selección táctil.
 */
export function buildStructureGroup(
  item: StructuralElement,
  visualStyle: VisualStyle = 'shaded',
  selected = false
): THREE.Group {
  const root = new THREE.Group();
  root.name = `structure-${item.tag}`;
  root.visible = item.visible;
  root.position.set(item.position[0], item.position[1], item.position[2]);
  root.rotation.z = THREE.MathUtils.degToRad(item.rotationDeg || 0);

  const xray = visualStyle === 'xray';
  const wireframe = visualStyle === 'wireframe';

  const steelMat = new THREE.MeshStandardMaterial({
    color: item.kind === 'brace' ? 0x64748b : item.kind === 'column' ? 0x475569 : 0x52657a,
    metalness: 0.62,
    roughness: 0.44,
    transparent: xray,
    opacity: xray ? 0.35 : 1,
    depthWrite: !xray,
    wireframe
  });
  const plateMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    metalness: 0.55,
    roughness: 0.55,
    transparent: xray,
    opacity: xray ? 0.35 : 1,
    depthWrite: !xray,
    wireframe
  });
  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    metalness: 0.08,
    roughness: 0.88,
    transparent: xray,
    opacity: xray ? 0.38 : 1,
    depthWrite: !xray,
    wireframe
  });

  const tagMesh = (obj: THREE.Object3D) => {
    obj.traverse((child) => {
      if (child instanceof THREE.Mesh) child.userData.structureId = item.id;
    });
    root.add(obj);
  };

  if (item.kind === 'column') {
    const prof = getSteelProfile(item.profileId);
    const H = Math.max(100, item.heightMm);
    const bar = buildProfileBarGroup(H, prof, steelMat);
    // Llevar eje X local (largo) a +Z vertical
    bar.rotation.y = -Math.PI / 2;
    bar.position.z = H / 2;
    tagMesh(bar);

    if (item.hasBasePlate !== false) {
      const pL = prof.depthMm + 160;
      const pW = prof.widthMm + 160;
      const pT = 22;
      const plate = new THREE.Mesh(new THREE.BoxGeometry(pL, pW, pT), plateMat);
      plate.position.set(0, 0, pT / 2);
      tagMesh(plate);

      // 4 pernos de anclaje visibles en las esquinas
      const bx = pL / 2 - 36;
      const by = pW / 2 - 36;
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          const bolt = new THREE.Mesh(new THREE.CylinderGeometry(12, 12, 28, 8), steelMat);
          bolt.rotation.x = Math.PI / 2;
          bolt.position.set(sx * bx, sy * by, pT + 14);
          tagMesh(bolt);
        }
      }
    }
  } else if (item.kind === 'beam') {
    const prof = getSteelProfile(item.profileId);
    const bar = buildProfileBarGroup(item.lengthMm, prof, steelMat);
    // Top of Steel (TOS) exactamente en z = 0 local
    bar.position.set(0, 0, -prof.depthMm / 2);
    tagMesh(bar);
  } else if (item.kind === 'brace') {
    const prof = getSteelProfile(item.profileId);
    const span = Math.max(200, item.lengthMm);
    const H = Math.max(200, item.heightMm);
    const diagLen = Math.hypot(span, H);
    const angle = Math.atan2(H, span);

    const addDiag = (dirSign: 1 | -1) => {
      const bar = buildProfileBarGroup(diagLen, prof, steelMat);
      bar.position.set(0, 0, H / 2);
      bar.rotation.y = dirSign === 1 ? -angle : angle;
      tagMesh(bar);
    };
    addDiag(1);
    if (item.braceStyle !== 'single') addDiag(-1);

    // Cartelas (gusset plates) en las esquinas del vano
    const gSize = Math.min(260, Math.max(120, prof.depthMm * 1.3));
    const corners: [number, number][] =
      item.braceStyle === 'single'
        ? [
            [-span / 2, 0],
            [span / 2, H]
          ]
        : [
            [-span / 2, 0],
            [span / 2, 0],
            [-span / 2, H],
            [span / 2, H]
          ];
    for (const [cx, cz] of corners) {
      const gusset = new THREE.Mesh(new THREE.BoxGeometry(gSize, 16, gSize), plateMat);
      gusset.position.set(cx + (cx < 0 ? gSize / 4 : -gSize / 4), 0, cz + (cz === 0 ? gSize / 4 : -gSize / 4));
      tagMesh(gusset);
    }
  } else if (item.kind === 'footing') {
    const { slabH, pedH, pedL, pedW } = footingDimensions(item);
    // Pedestal llega exactamente a z = 0 local (topZ en mundo)
    const pedestal = new THREE.Mesh(new THREE.BoxGeometry(pedL, pedW, pedH), concreteMat);
    pedestal.position.set(0, 0, -pedH / 2);
    tagMesh(pedestal);

    const slab = new THREE.Mesh(new THREE.BoxGeometry(item.lengthMm, item.widthMm, slabH), concreteMat);
    slab.position.set(0, 0, -pedH - slabH / 2);
    tagMesh(slab);

    // Grout de nivelación superior de 20 mm
    const grout = new THREE.Mesh(new THREE.BoxGeometry(pedL + 40, pedW + 40, 20), plateMat);
    grout.position.set(0, 0, -10);
    tagMesh(grout);
  } else {
    // sleeper: durmiente de hormigón con cara superior (TOS) en z = 0 local
    const H = Math.max(100, item.heightMm);
    const capThk = item.steelCap !== false ? 14 : 0;
    const bodyH = Math.max(40, H - capThk);
    const body = new THREE.Mesh(new THREE.BoxGeometry(item.lengthMm, item.widthMm, bodyH), concreteMat);
    body.position.set(0, 0, -capThk - bodyH / 2);
    tagMesh(body);

    if (item.steelCap !== false) {
      const capW = Math.max(80, item.widthMm * 0.5);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(item.lengthMm, capW, capThk), plateMat);
      cap.position.set(0, 0, -capThk / 2);
      tagMesh(cap);
    }
  }

  if (selected) {
    const bounds = structureLocalBounds(item);
    const pad = 45;
    const size = new THREE.Vector3().subVectors(bounds.max, bounds.min).addScalar(pad * 2);
    const center = new THREE.Vector3().addVectors(bounds.min, bounds.max).multiplyScalar(0.5);
    const wire = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(Math.max(80, size.x), Math.max(80, size.y), Math.max(80, size.z))),
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.92, depthTest: false })
    );
    wire.position.copy(center);
    wire.renderOrder = 995;
    wire.name = 'structure-selection-outline';
    root.add(wire);
  }

  return root;
}
