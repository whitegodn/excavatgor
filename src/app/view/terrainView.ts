import { Color3, Mesh, type Scene, VertexBuffer, VertexData } from '@babylonjs/core';
import type { Terrain } from '../../core/terrain/terrain';
import type { Site } from '../../sites/site';
import type { ExcavatorSim } from '../../equipment/excavator/excavatorSim';
import { LoosePatches, SOIL_LAYER } from './soilSurface';
import { SoilTimeline } from './soilTimeline';
import { photoMaterial } from './assets';

/** 진흙 사진에 곱하는 밝기. 꼭짓점 색과 곱해져 마른 흙빛이 된다 */
export const GROUND_TINT = new Color3(2.3, 2.2, 2.0);
/** 햇빛을 세게 받게 해서 그림자가 또렷이 보이게 한다 */
export const GROUND_SUN = 2.5;

/** 얼룩은 절반만 남기고 요철도 약하게 한다 */
export const GROUND_LOOK = { soften: 0.45, bump: 0.55 };

/** 격자점 번호로 만드는 고정 잡음(0..1). 땅 색에 얼룩을 넣어 움직임이 보이게 한다. */
function noise(i: number, j: number): number {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** 깊이 띠의 간격(m). 띠 하나가 25cm다 */
export const DEPTH_BAND = 0.25;

/**
 * 등고선 띠의 밝기. 높이(또는 깊이) v가 띠의 경계에 가까우면 line만큼 어둡게,
 * 그 밖에는 띠마다 번갈아 1과 alt를 준다.
 */
function bandShade(v: number, line: number, alt: number): number {
  const t = v / DEPTH_BAND;
  const frac = t - Math.floor(t);
  const edge = Math.min(frac, 1 - frac);
  if (edge < 0.14) return line + (1 - line) * (edge / 0.14) * 0.5;
  return Math.floor(t) % 2 === 0 ? 1 : alt;
}

/** 높이맵 지형을 그리는 메시. 바뀐 부분만 다시 계산한다. */
export class TerrainView {
  readonly mesh: Mesh;
  readonly soil: SoilTimeline;
  private readonly patches: LoosePatches;
  private readonly verge?: Float32Array;
  private readonly marks: Float32Array;
  private footprint: { x: number; z: number; a: number } | null = null;
  private readonly positions: Float32Array;
  private readonly normals: Float32Array;
  private readonly colors: Float32Array;

  constructor(
    scene: Scene,
    private readonly terrain: Terrain,
    site: Site,
  ) {
    const n = terrain.n;
    this.soil = new SoilTimeline(terrain);
    this.patches = new LoosePatches(scene, n, terrain.cell, terrain.minX, terrain.minZ);
    this.marks = new Float32Array(n * n);
    this.positions = new Float32Array(n * n * 3);
    this.normals = new Float32Array(n * n * 3);
    this.colors = new Float32Array(n * n * 4);
    const indices = new Uint32Array((n - 1) * (n - 1) * 6);
    let q = 0;
    for (let j = 0; j < n - 1; j++) {
      for (let i = 0; i < n - 1; i++) {
        const a = j * n + i;
        indices[q++] = a;
        indices[q++] = a + 1;
        indices[q++] = a + n;
        indices[q++] = a + 1;
        indices[q++] = a + n + 1;
        indices[q++] = a + n;
      }
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = (j * n + i) * 3;
        this.positions[k] = terrain.minX + i * terrain.cell;
        this.positions[k + 2] = terrain.minZ + j * terrain.cell;
      }
    }
    // 흙 무늬는 3m마다 되풀이된다
    const uvs = new Float32Array(n * n * 2);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        uvs[(j * n + i) * 2] = (i * terrain.cell) / 3;
        uvs[(j * n + i) * 2 + 1] = (j * terrain.cell) / 3;
      }
    }
    if (site.route && ['hills', 'road', 'city'].includes(site.scenery ?? '')) {
      const points = [site.start, ...site.route];
      this.verge = new Float32Array(n * n);
      for (let i = 0; i < n * n; i++) {
        const x = this.positions[i * 3],
          z = this.positions[i * 3 + 2];
        let nearest = Infinity;
        for (let k = 1; k < points.length; k++) {
          const p = points[k - 1],
            q = points[k],
            dx = q.x - p.x,
            dz = q.z - p.z;
          const t = Math.min(1, Math.max(0, ((x - p.x) * dx + (z - p.z) * dz) / (dx * dx + dz * dz || 1)));
          nearest = Math.min(nearest, Math.hypot(x - p.x - dx * t, z - p.z - dz * t));
        }
        this.verge[i] = Math.min(1, Math.max(0, (nearest - 2.15) * 1.8 + noise(i, 17) * 0.54));
      }
    }
    this.refresh(0, n - 1, 0, n - 1);

    const vd = new VertexData();
    vd.positions = this.positions;
    vd.normals = this.normals;
    vd.colors = this.colors;
    vd.uvs = uvs;
    vd.indices = indices;
    this.mesh = new Mesh('terrain', scene);
    vd.applyToMesh(this.mesh, true);
    // 진흙 사진 질감에 꼭짓점 색(파낸 자리, 쌓인 흙)을 곱한다. 사진이 어두워서 밝기를 올려 준다
    const mat = photoMaterial(scene, 'terrainPhoto', 'brown_mud_02', 1, GROUND_TINT, GROUND_LOOK);
    mat.directIntensity = GROUND_SUN;
    mat.environmentIntensity = 0.16;
    this.mesh.layerMask |= SOIL_LAYER;
    mat.backFaceCulling = false;
    // 높이맵의 위쪽 법선을 뒤집으면 직사광과 그림자가 사라진다.
    mat.twoSidedLighting = false;
    this.mesh.material = mat;
    this.mesh.receiveShadows = true;
    this.mesh.alwaysSelectAsActiveMesh = true;
    this.mesh.isPickable = false;
  }

  private refresh(i0: number, i1: number, j0: number, j1: number): void {
    const t = this.soil.ground;
    const n = t.n;
    const h = t.h;
    const inv = 1 / (2 * t.cell);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const idx = j * n + i;
        const k = idx * 3;
        const y = h[idx];
        this.positions[k + 1] = y;
        const hl = h[i > 0 ? idx - 1 : idx];
        const hr = h[i < n - 1 ? idx + 1 : idx];
        const hd = h[j > 0 ? idx - n : idx];
        const hu = h[j < n - 1 ? idx + n : idx];
        const nx = -(hr - hl) * inv;
        const nz = -(hu - hd) * inv;
        const len = Math.hypot(nx, 1, nz);
        this.normals[k] = nx / len;
        this.normals[k + 1] = 1 / len;
        this.normals[k + 2] = nz / len;

        // 색: 원지반(다진 흙) / 깎인 면(짙은 흙) / 풀린 흙(붉은 갈색)
        const loose = t.loose[idx];
        let r = 0.8;
        let g = 0.73;
        let b = 0.56;
        if (loose > 0.004) {
          const w = Math.min(1, loose / 0.04);
          r += (0.6 - r) * w;
          g += (0.42 - g) * w;
          b += (0.26 - b) * w;
        } else if (y < -0.015) {
          const w = Math.min(1, -y / 1.2);
          r = 0.66 - 0.18 * w;
          g = 0.51 - 0.15 * w;
          b = 0.35 - 0.1 * w;
        }
        let shade = 0.9 + 0.2 * noise(i, j);
        // 파인 깊이를 눈으로 읽을 수 있게: 깊을수록 어둡게 하고, 25cm마다 등고선처럼 띠를 넣는다.
        // 쌓인 흙에도 같은 간격으로 옅은 띠를 넣어 높이를 가늠하게 한다
        if (loose > 0.004) {
          shade *= 0.84 + 0.12 * noise(i, j);
        } else if (y < -DEPTH_BAND * 0.2) {
          const depth = -y;
          shade *= 1 - 0.34 * Math.min(1, depth / 2);
          shade *= bandShade(depth, 0.62, 0.9);
        } else if (y > DEPTH_BAND * 0.6) {
          shade *= bandShade(y, 0.8, 1);
        }
        if (this.verge && loose < 0.004) {
          const grass = this.verge[idx];
          shade = 1.22 - grass * (0.48 + noise(i, j) * 0.21) + 0.13 * noise(j, i);
          r *= 1 - grass * 0.56;
          g *= 1 + grass * 0.15;
          b *= 1 - grass * 0.32;
        }
        const pose = this.footprint;
        if (pose) {
          const dx = this.positions[k] - pose.x,
            dz = this.positions[k + 2] - pose.z;
          const lateral = Math.abs(dx * Math.cos(pose.a) - dz * Math.sin(pose.a));
          const along = Math.abs(dx * Math.sin(pose.a) + dz * Math.cos(pose.a));
          // 궤도 아래 접촉 음영과 다져진 흙의 색만 바꾼다. 판정 높이는 변하지 않는다.
          const edge = Math.max(0, lateral - 1.35, along - 1.8);
          shade *= 1 - 0.59 * Math.exp(-edge * edge * 6);
        }
        shade *= 1 - this.marks[idx];
        const c = idx * 4;
        this.colors[c] = r * shade;
        this.colors[c + 1] = g * shade;
        this.colors[c + 2] = b * shade;
        this.colors[c + 3] = 1;
      }
    }
  }

  /** 시뮬레이션에서 바뀐 영역을 화면에 반영한다. */
  private imprint(sim: ExcavatorSim): boolean {
    const prev = this.footprint;
    if (prev && Math.hypot(sim.x - prev.x, sim.z - prev.z) < 0.075 && Math.abs(sim.heading - prev.a) < 0.035) return false;
    this.footprint = { x: sim.x, z: sim.z, a: sim.heading };
    const { cell, minX, minZ, n } = this.terrain;
    const cx = (sim.x - minX) / cell,
      cz = (sim.z - minZ) / cell;
    const cos = Math.cos(sim.heading),
      sin = Math.sin(sim.heading);
    if (!sim.site.hideZones && prev) {
      for (const sign of [-1, 1])
        for (let a = -1.75; a <= 1.75; a += cell * 0.7) {
          for (let d = -0.23; d < 0.26; d += cell * 0.8) {
            const b = (sign * sim.spec.trackGauge) / 2 + d;
            const i = Math.round(cx + (a * sin + b * cos) / cell),
              j = Math.round(cz + (a * cos - b * sin) / cell);
            if (i >= 0 && j >= 0 && i < n && j < n) this.marks[j * n + i] = 0.19 + noise(i, j) * 0.12;
          }
        }
    }
    const radius = Math.ceil(4 / cell);
    for (const pos of [prev, this.footprint]) {
      if (!pos) continue;
      const i = Math.round((pos.x - minX) / cell),
        j = Math.round((pos.z - minZ) / cell);
      this.refresh(Math.max(0, i - radius), Math.min(n - 1, i + radius), Math.max(0, j - radius), Math.min(n - 1, j + radius));
    }
    return true;
  }

  dispose() {
    this.mesh.dispose();
    this.patches.dispose();
  }

  sync(sim: ExcavatorSim): void {
    const changed = this.imprint(sim);
    const r = this.soil.takeDirty();
    if (!r) {
      if (changed) this.mesh.updateVerticesData(VertexBuffer.ColorKind, this.colors, false, false);
      return;
    }
    const n = this.terrain.n;
    this.patches.refresh(Math.max(0, r.i0 - 1), r.i1 + 1, Math.max(0, r.j0 - 1), r.j1 + 1, this.soil.ground.h, this.soil.ground.loose);
    this.refresh(Math.max(0, r.i0 - 1), Math.min(n - 1, r.i1 + 1), Math.max(0, r.j0 - 1), Math.min(n - 1, r.j1 + 1));
    this.mesh.updateVerticesData(VertexBuffer.PositionKind, this.positions, false, false);
    this.mesh.updateVerticesData(VertexBuffer.NormalKind, this.normals, false, false);
    this.mesh.updateVerticesData(VertexBuffer.ColorKind, this.colors, false, false);
  }
}
