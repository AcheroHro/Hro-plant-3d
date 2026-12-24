import type { Vector3 } from 'three';

/**
 * Índice de puntos por celdas: da los que están a menos de `radius` sin recorrerlos todos.
 * Con un PCF de miles de piezas, buscar qué boca toca a cuál deja de ser n².
 */
export class PointIndex<T> {
  private readonly cells = new Map<string, { p: Vector3; item: T; n: number }[]>();
  private count = 0;

  constructor(private readonly cellSize: number) {}

  public add(p: Vector3, item: T): void {
    const key = this.key(this.cell(p.x), this.cell(p.y), this.cell(p.z));
    const entry = { p, item, n: this.count++ };
    const list = this.cells.get(key);
    if (list) list.push(entry);
    else this.cells.set(key, [entry]);
  }

  /** Puntos a `radius` o menos, en el orden en que se agregaron */
  public near(p: Vector3, radius: number): { item: T; d: number }[] {
    const out: { item: T; d: number; n: number }[] = [];
    for (let x = this.cell(p.x - radius); x <= this.cell(p.x + radius); x++)
      for (let y = this.cell(p.y - radius); y <= this.cell(p.y + radius); y++)
        for (let z = this.cell(p.z - radius); z <= this.cell(p.z + radius); z++)
          for (const e of this.cells.get(this.key(x, y, z)) ?? []) {
            const d = e.p.distanceTo(p);
            if (d <= radius) out.push({ item: e.item, d, n: e.n });
          }
    return out.sort((a, b) => a.n - b.n);
  }

  private cell(v: number): number {
    return Math.floor(v / this.cellSize);
  }

  private key(x: number, y: number, z: number): string {
    return `${x},${y},${z}`;
  }
}
