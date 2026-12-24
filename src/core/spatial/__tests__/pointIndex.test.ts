import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PointIndex } from '../pointIndex';

describe('PointIndex', () => {
  it('da lo mismo que comparar contra todos, también en los bordes de celda y con negativos', () => {
    // Puntos fijos repartidos (sin azar: el test tiene que dar siempre igual)
    const points = Array.from({ length: 300 }, (_, i) => new THREE.Vector3(((i * 37) % 101) - 50, ((i * 53) % 89) - 44, ((i * 71) % 61) - 30));
    const index = new PointIndex<number>(5);
    points.forEach((p, i) => index.add(p, i));
    for (const q of points.slice(0, 60)) {
      const brute = points.map((p, i) => ({ i, d: p.distanceTo(q) })).filter((x) => x.d <= 12).map((x) => x.i);
      expect(index.near(q, 12).map((x) => x.item)).toEqual(brute);
    }
  });
});
