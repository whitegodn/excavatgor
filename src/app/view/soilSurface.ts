import { Color3, Mesh, VertexBuffer, VertexData, type Scene, type ShadowGenerator } from '@babylonjs/core';
import { photoMaterial } from './assets';
import { grain, SoilGrid } from './soilGrid';
import { clamp } from '../../core/sim/math';

export const SOIL_LAYER = 0x10000000;

export function looseMaterial(scene: Scene) {
  const material = photoMaterial(scene, 'looseEarth', 'brown_mud_dry', 1, new Color3(1.21, 1.06, 0.91), { bump: 0.84 });
  material.environmentIntensity = 0.39;
  material.directIntensity = 1.95;
  material.backFaceCulling = false;
  return material;
}

/** 공통 표면. 버킷의 안쪽은 로컬 -Y 방향이므로 삼각형 순서도 반대다. */
export class EarthSurface {
  readonly mesh: Mesh;
  readonly positions: Float32Array;
  readonly colors: Float32Array;
  private readonly normals: Float32Array;
  private readonly indices: number[] = [];
  constructor(scene: Scene, name: string, nx: number, nz: number, dx: number, dz: number, reverse = false) {
    const count = (nx + 1) * (nz + 1),
      uv = new Float32Array(count * 2);
    this.positions = new Float32Array(count * 3);
    this.normals = new Float32Array(count * 3);
    this.colors = new Float32Array(count * 4).fill(1);
    for (let j = 0; j <= nz; j++)
      for (let i = 0; i <= nx; i++) {
        const a = j * (nx + 1) + i,
          b = a + nx + 1;
        this.positions[3 * a] = i * dx;
        this.positions[3 * a + 2] = j * dz;
        uv[a * 2] = (i * dx) / 1.25;
        uv[a * 2 + 1] = (j * dz) / 1.25;
        if (j < nz && i < nx) {
          if (reverse) this.indices.push(a, b, a + 1, b, b + 1, a + 1);
          else this.indices.push(a, a + 1, b, a + 1, b + 1, b);
        }
      }
    const data = new VertexData();
    data.indices = this.indices;
    data.positions = this.positions;
    data.colors = this.colors;
    data.normals = this.normals;
    data.uvs = uv;
    const m = (this.mesh = new Mesh(name, scene));
    data.applyToMesh(m, true);
    m.isPickable = false;
    m.receiveShadows = true;
    m.material = looseMaterial(scene);
    m.layerMask |= SOIL_LAYER;
    m.setEnabled(false);
  }
  update(wet?: Float32Array) {
    if (wet) {
      const visible = [];
      for (let i = 0; i < this.indices.length; i += 3) {
        const a = this.indices[i],
          b = this.indices[i + 1],
          c = this.indices[i + 2];
        if (wet[a] + wet[b] + wet[c] > 0.0003) visible.push(a, b, c);
      }
      this.mesh.setIndices(visible);
    }
    VertexData.ComputeNormals(this.positions, this.indices, this.normals);
    this.mesh.updateVerticesData(VertexBuffer.PositionKind, this.positions, true);
    this.mesh.updateVerticesData(VertexBuffer.NormalKind, this.normals);
    this.mesh.updateVerticesData(VertexBuffer.ColorKind, this.colors);
    this.mesh.setEnabled(true);
    // 위치를 그대로 둔 채 높이만 바꿔도 절두체 검사는 새 월드 좌표 범위를 써야 한다.
    this.mesh.computeWorldMatrix(true);
    this.mesh.getBoundingInfo().update(this.mesh.getWorldMatrix());
  }
}

export class LoadSurface {
  readonly surface: EarthSurface;
  private lastVolume = -1;
  private lastAngle = 0;
  constructor(
    scene: Scene,
    readonly grid: SoilGrid,
    shadows: ShadowGenerator,
  ) {
    const { nx, nz, width, length, bucket } = grid;
    this.surface = new EarthSurface(scene, bucket ? 'bucketSoil' : 'truckSoil', nx, nz, width / nx, length / nz, bucket);
    this.surface.mesh.alwaysSelectAsActiveMesh = true;
    shadows.addShadowCaster(this.surface.mesh);
  }
  sync(volume: number, angle = 0) {
    const s = this.surface,
      g = this.grid;
    if (volume < 0.0001) {
      if (this.lastVolume !== 0) {
        g.thickness.fill(0);
        s.mesh.setEnabled(false);
        this.lastVolume = 0;
      }
      return;
    }
    if (this.lastVolume === volume && Math.abs(this.lastAngle - angle) < 0.003) return;
    this.lastVolume = volume;
    this.lastAngle = angle;
    if (g.bucket) g.fill(volume, angle);
    for (let k = 0; k < g.thickness.length; k++) {
      const d = g.thickness[k];
      // 바닥과 겹치는 면은 버킷에서는 생략하고 적재함에서는 바닥 아래에 둔다.
      s.positions[k * 3 + 1] = g.bucket ? g.base[k] - Math.max(d, 0.0015) : d - 0.002;
      const ao = 0.74 + 0.2 * clamp(d * 12, 0, 1) + g.relief[k] * 3.2;
      s.colors[k * 4] = ao;
      s.colors[k * 4 + 1] = ao;
      s.colors[k * 4 + 2] = ao;
    }
    s.update(g.bucket ? g.thickness : undefined);
  }
}

/** 지형의 삼각형을 따라가되 느슨한 흙이 있는 부분만 세분화한다. */
export class LoosePatches {
  private readonly patches = new Map<number, EarthSurface>();
  constructor(
    private readonly scene: Scene,
    private readonly n: number,
    private readonly cell: number,
    private readonly minX: number,
    private readonly minZ: number,
  ) {}
  dispose() {
    for (const s of this.patches.values()) s.mesh.dispose();
    this.patches.clear();
  }
  refresh(i0: number, i1: number, j0: number, j1: number, h: Float64Array, loose: Float64Array) {
    const step = 12,
      n = this.n,
      res = 3;
    for (let j = Math.floor(j0 / step) * step; j <= Math.min(n - 2, j1); j += step)
      for (let i = Math.floor(i0 / step) * step; i <= Math.min(n - 2, i1); i += step) {
        const key = j * n + i,
          w = Math.min(step, n - 1 - i),
          l = Math.min(step, n - 1 - j);
        let found = false;
        for (let z = 0; z <= l && !found; z++)
          for (let x = 0; x <= w; x++)
            if (loose[key + z * n + x] > 0.005) {
              found = true;
              break;
            }
        let s = this.patches.get(key);
        if (!found) {
          if (s) {
            s.mesh.dispose();
            this.patches.delete(key);
          }
          continue;
        }
        if (!s) {
          s = new EarthSurface(this.scene, 'crumbledSoil', w * res, l * res, this.cell / res, this.cell / res);
          s.mesh.position.set(this.minX + i * this.cell, 0, this.minZ + j * this.cell);
          this.patches.set(key, s);
        }
        for (let z = 0, k = 0; z <= l * res; z++)
          for (let x = 0; x <= w * res; x++, k++) {
            const a = Math.min(w - 1, Math.floor(x / res)),
              b = Math.min(l - 1, Math.floor(z / res));
            const u = x / res - a,
              v = z / res - b,
              idx = key + a + b * n;
            const sample = (data: Float64Array) =>
              u + v <= 1
                ? data[idx] * (1 - u - v) + u * data[idx + 1] + v * data[idx + n]
                : data[idx + n + 1] * (u + v - 1) + (1 - u) * data[idx + n] + (1 - v) * data[idx + 1];
            const depth = sample(loose),
              t = clamp(depth / 0.042, 0, 1);
            const X = i * res + x,
              Z = j * res + z;
            const rock = grain(X, Z),
              r = grain(X >> 1, Z >> 1);
            s.positions[k * 3 + 1] = sample(h) - 0.004 + t * (0.008 + 0.02 * rock * rock + 0.015 * r * r);
            const shade = 0.78 + 0.27 * rock + 0.08 * r;
            s.colors[k * 4] = shade;
            s.colors[k * 4 + 1] = shade;
            s.colors[k * 4 + 2] = shade;
          }
        s.update();
      }
  }
}
