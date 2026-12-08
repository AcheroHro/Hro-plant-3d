import * as THREE from 'three';

/** Texturas PBR generadas en public/textures para acabado metálico e industrial */
export interface PbrTextureSet {
  carbon: THREE.Texture;
  stainless: THREE.Texture;
  castIron: THREE.Texture;
  dispose: () => void;
}

const canLoadBrowserTextures = () =>
  typeof window !== 'undefined' && typeof document !== 'undefined' && typeof Image !== 'undefined';

function loadTiledMap(loader: THREE.TextureLoader, url: string): THREE.Texture {
  const tex = loader.load(url);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Carga las texturas PBR livianas (acero al carbono, inoxidable cepillado y fundición).
 * En entornos sin DOM (tests unitarios en Node) devuelve null sin fallar.
 */
export function loadPbrTextures(): PbrTextureSet | null {
  if (!canLoadBrowserTextures()) return null;
  const loader = new THREE.TextureLoader();
  const carbon = loadTiledMap(loader, '/textures/steel-carbon.jpg');
  const stainless = loadTiledMap(loader, '/textures/steel-stainless.jpg');
  const castIron = loadTiledMap(loader, '/textures/cast-iron.jpg');
  return {
    carbon,
    stainless,
    castIron,
    dispose: () => {
      carbon.dispose();
      stainless.dispose();
      castIron.dispose();
    }
  };
}

/**
 * Aplica el mapa de entorno industrial equirectangular (/textures/env-industrial.jpg)
 * a la escena mediante PMREMGenerator para dar reflejos metálicos realistas en caños y bridas.
 * Devuelve una función de limpieza segura ante desmontaje temprano.
 */
export function applyIndustrialEnvironment(renderer: THREE.WebGLRenderer, scene: THREE.Scene): () => void {
  if (!canLoadBrowserTextures()) return () => {};
  let disposed = false;
  let envTarget: THREE.WebGLRenderTarget | null = null;
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const loader = new THREE.TextureLoader();
  loader.load(
    '/textures/env-industrial.jpg',
    (tex) => {
      if (disposed) {
        tex.dispose();
        return;
      }
      tex.mapping = THREE.EquirectangularReflectionMapping;
      tex.colorSpace = THREE.SRGBColorSpace;
      envTarget = pmrem.fromEquirectangular(tex);
      tex.dispose();
      scene.environment = envTarget.texture;
      if ('environmentIntensity' in scene) {
        (scene as THREE.Scene & { environmentIntensity: number }).environmentIntensity = 1.15;
      }
    },
    undefined,
    () => {
      // Si falla la carga (p.ej. modo sin conexión antes del precaché), las luces de la escena alcanzan
    }
  );

  return () => {
    disposed = true;
    if (scene.environment && envTarget && scene.environment === envTarget.texture) {
      scene.environment = null;
    }
    envTarget?.dispose();
    envTarget = null;
    pmrem.dispose();
  };
}
