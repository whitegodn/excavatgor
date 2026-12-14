import {
  Color3,
  DynamicTexture,
  Texture,
  type Material,
  Mesh,
  MeshBuilder,
  type Scene,
  type ShadowGenerator,
  StandardMaterial,
  Vector3,
  VertexData,
} from '@babylonjs/core';
import { roadJoints, softenCorners } from './roadLayout';
import type { Site } from '../../sites/site';
import { photoMaterial, placeProps, planarUV, type PropSpot } from './assets';

/**
 * 현장의 배경: 도로, 건물, 가로등, 나무, 공사장 울타리와 자재, 작업자.
 * 보기만 하는 것들이다. 부딪히는 판정은 없으므로 주행 경로와 작업 반경에서 떨어뜨려 놓는다.
 * 같은 현장은 언제나 같은 모습이 되도록 정해진 씨앗의 난수를 쓴다.
 */

type Ground = (x: number, z: number) => number;
interface Pt {
  x: number;
  z: number;
}

const PREFIX = 'sc_';
/** 현장이 바뀔 때마다 올라간다. 늦게 읽힌 모델이 다른 현장에 놓이지 않게 한다 */
let generation = 0;

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 점에서 꺾은선(경로)까지의 가장 가까운 거리 */
function distToPath(x: number, z: number, path: readonly Pt[]): number {
  let best = Infinity;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i];
    const b = path[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - a.x - dx * t, z - a.z - dz * t));
  }
  return best;
}

/** 경로를 따라 step(m)마다 한 점씩: 위치와 진행 방향 */
function alongPath(path: readonly Pt[], step: number): { x: number; z: number; nx: number; nz: number; yaw: number }[] {
  const out = [];
  let carry = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i];
    const b = path[i + 1];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const ux = (b.x - a.x) / len;
    const uz = (b.z - a.z) / len;
    for (let d = carry; d < len; d += step) {
      out.push({ x: a.x + ux * d, z: a.z + uz * d, nx: uz, nz: -ux, yaw: Math.atan2(ux, uz) });
    }
    carry = (carry - len) % step;
    if (carry < 0) carry += step;
  }
  return out;
}

interface PropJob {
  spots: PropSpot[];
  part?: string;
  /** 모델을 읽지 못했을 때 코드로 대신 그리는 함수들 */
  fallback: (() => void)[];
}

class Kit {
  private readonly jobs = new Map<string, PropJob>();

  constructor(
    readonly scene: Scene,
    readonly ground: Ground,
  ) {}

  /** 사진 질감 재질. tint를 주면 그 색을 입힌다 */
  photo(name: string, asset: string, tile = 1, tint?: Color3): Material {
    return photoMaterial(this.scene, `${PREFIX}pm_${name}`, asset, tile, tint);
  }

  /**
   * 사진으로 만든 소품 모델을 땅 위에 놓는다. 모델은 나중에 한꺼번에 읽는다(flush).
   * 읽지 못하면 fallback으로 대신 그린다.
   */
  prop(asset: string, x: number, z: number, yaw: number, scale: number, fallback?: () => void, part?: string, lift = 0): void {
    const key = part ? `${asset}#${part}` : asset;
    let job = this.jobs.get(key);
    if (!job) {
      job = { spots: [], part, fallback: [] };
      this.jobs.set(key, job);
    }
    job.spots.push({ x, y: this.ground(x, z) + lift, z, yaw, scale });
    if (fallback) job.fallback.push(fallback);
  }

  // 상점, 울타리, 창틀 등의 고정 부품을 재질별로 묶는다. 유리는 정렬을 위해 따로 둔다.
  batch(): void {
    const groups = new Map<Material, Mesh[]>();
    for (const m of this.scene.meshes) {
      if (!(m instanceof Mesh) || !['sc_box', 'sc_cyl'].includes(m.name) || !m.material || m.material.alpha < 1) continue;
      const parts = groups.get(m.material) ?? [];
      parts.push(m);
      groups.set(m.material, parts);
    }
    const shadows = this.scene.getLightByName('sun')?.getShadowGenerator() as ShadowGenerator | undefined;
    for (const [mat, parts] of groups) {
      if (parts.length < 3) continue;
      for (const m of parts) shadows?.removeShadowCaster(m);
      const merged = Mesh.MergeMeshes(parts, true, true)!;
      merged.name = PREFIX + 'static_' + mat.name;
      merged.isPickable = false;
      merged.receiveShadows = true;
      shadows?.addShadowCaster(merged);
    }
  }

  /** 모아 둔 소품을 읽어서 놓는다 */
  flush(): void {
    const mine = generation;
    for (const [key, job] of this.jobs) {
      const asset = key.split('#')[0];
      placeProps(this.scene, asset, job.spots, PREFIX, () => mine === generation, job.part).catch(() => {
        if (mine === generation) for (const f of job.fallback) f();
      });
    }
    this.jobs.clear();
  }

  mat(name: string, r: number, g: number, b: number, glow = 0): StandardMaterial {
    const id = `${PREFIX}m_${name}`;
    const found = this.scene.getMaterialByName(id) as StandardMaterial | null;
    if (found) return found;
    const m = new StandardMaterial(id, this.scene);
    m.diffuseColor = new Color3(r, g, b);
    m.specularColor = Color3.Black();
    if (glow > 0) m.emissiveColor = new Color3(r * glow, g * glow, b * glow);
    return m;
  }

  /** 창문이 그려진 건물 벽 */
  wall(name: string, base: string, glass: string): StandardMaterial {
    const id = `${PREFIX}m_${name}`;
    const found = this.scene.getMaterialByName(id) as StandardMaterial | null;
    if (found) return found;
    const tex = new DynamicTexture(id + '_t', { width: 512, height: 1024 }, this.scene, true);
    const ctx = tex.getContext() as CanvasRenderingContext2D;
    const random = rng(name.charCodeAt(name.length - 1) * 837);
    const rect = (x: number, y: number, w: number, h: number, color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    };
    rect(0, 0, 512, 1024, base);
    for (let row = 0; row < 8; row++) {
      const y = row * 128;
      rect(0, y, 512, 7, '#00000030');
      rect(0, y + 7, 512, 2, '#ffffff49');
      for (let col = 0; col < 4; col++) {
        const x = col * 128 + 13;
        rect(x - 6, y + 21, 113, 84, '#ffffff55');
        rect(x - 3, y + 23, 108, 79, '#2b3036');
        const grad = ctx.createLinearGradient(x, y + 26, x + 85, y + 103);
        grad.addColorStop(0, random() < 0.13 ? '#e2cb97' : glass);
        grad.addColorStop(1, random() < 0.46 ? '#1c2832' : '#536777');
        ctx.fillStyle = grad;
        ctx.fillRect(x, y + 26, 102, 72);
        if (random() < 0.56) rect(x, y + 26, 102, Math.floor(57 * random()), '#d8d6cb96');
        rect(x + 49, y + 26, 4, 72, '#abb2ae');
        rect(x, y + 44, 102, 3, '#939b9b');
        rect(x - 6, y + 101, 114, 5, '#d0d2ce');
        rect(x - 6, y + 106, 114, 6, '#00000045');
        if (random() < 0.24) {
          rect(x + 60, y + 86, 43, 26, '#4e5559');
          rect(x + 59, y + 84, 43, 25, '#c9c7b9');
          for (let j = 0; j < 5; j++) rect(x + 62, y + 87 + j * 4, 27, 2, '#676d6b');
        }
      }
    }
    for (let i = 0; i < 32000; i++) rect(random() * 512, random() * 1024, 1, 3, '#382a200b');
    tex.update();
    const m = new StandardMaterial(id, this.scene);
    m.diffuseTexture = tex;
    m.specularColor = Color3.Black();
    return m;
  }

  /** 글씨가 적힌 판 */
  sign(text: string, bg: string, fg: string): StandardMaterial {
    const id = `${PREFIX}m_sign_${text}`;
    const found = this.scene.getMaterialByName(id) as StandardMaterial | null;
    if (found) return found;
    const tex = new DynamicTexture(`${id}_t`, { width: 512, height: 128 }, this.scene, true);
    tex.drawText(text, null, 88, "bold 64px 'Malgun Gothic', sans-serif", fg, bg, true);
    const m = new StandardMaterial(id, this.scene);
    m.diffuseTexture = tex;
    m.emissiveColor = new Color3(0.35, 0.35, 0.35);
    m.specularColor = Color3.Black();
    m.backFaceCulling = false;
    return m;
  }

  private place(m: Mesh, x: number, y: number, z: number, mat: Material, yaw: number): Mesh {
    m.position.set(x, y, z);
    m.rotation.y = yaw;
    m.material = mat;
    m.receiveShadows = true;
    (this.scene.getLightByName('sun')?.getShadowGenerator() as ShadowGenerator | null)?.addShadowCaster(m);
    m.isPickable = false;
    return m;
  }

  /** 신발과 바퀴 바로 밑의 짧은 접촉 음영은 그림자 맵의 해상도와 무관하게 유지한다. */
  contact(x: number, z: number, w: number, d: number, yaw = 0, lift = 0) {
    const mat = this.mat('contact', 0, 0, 0);
    if (!mat.opacityTexture) {
      const t = new DynamicTexture('groundAO', 64, this.scene, true);
      const c = t.getContext() as CanvasRenderingContext2D;
      const gradient = c.createRadialGradient(32, 32, 0, 32, 32, 32);
      gradient.addColorStop(0, 'rgba(0,0,0,0.57)');
      gradient.addColorStop(0.5, 'rgba(0,0,0,0.24)');
      gradient.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = gradient;
      c.fillRect(0, 0, 64, 64);
      t.hasAlpha = true;
      t.update();
      mat.opacityTexture = t;
      mat.disableLighting = true;
    }
    const m = MeshBuilder.CreateGround(PREFIX + 'contact', { width: w, height: d }, this.scene);
    m.material = mat;
    m.position.set(x, this.ground(x, z) + lift + 0.009, z);
    m.rotation.y = yaw;
    m.isPickable = false;
  }

  /** 땅 위에 놓는 상자. lift만큼 띄울 수 있다 */
  box(w: number, h: number, d: number, x: number, z: number, mat: Material, yaw = 0, lift = 0): Mesh {
    const m = MeshBuilder.CreateBox(`${PREFIX}box`, { width: w, height: h, depth: d }, this.scene);
    return this.place(m, x, this.ground(x, z) + h / 2 + lift, z, mat, yaw);
  }

  cyl(h: number, dTop: number, dBottom: number, x: number, z: number, mat: Material, lift = 0): Mesh {
    const m = MeshBuilder.CreateCylinder(
      `${PREFIX}cyl`,
      { height: h, diameterTop: dTop, diameterBottom: dBottom, tessellation: 10 },
      this.scene,
    );
    return this.place(m, x, this.ground(x, z) + h / 2 + lift, z, mat, 0);
  }

  ball(dia: number, x: number, z: number, mat: Material, lift: number): Mesh {
    const m = MeshBuilder.CreateSphere(`${PREFIX}ball`, { diameter: dia, segments: 8 }, this.scene);
    return this.place(m, x, this.ground(x, z) + lift, z, mat, 0);
  }
}

/** 주행 코스는 평지다. 판정용 경로와 동일한 중심선을 따라 도로를 펼친다. */
function road(kit: Kit, path: readonly Pt[], city: boolean): void {
  if (path.length < 2) return;
  // 직선 코스 출발선 뒤로 장비의 궤도와 진입로가 놓일 여유를 둔다.
  const entrance = { x: path[0].x, z: path[0].z - 11 };
  const end = path[path.length - 1],
    prev = path[path.length - 2];
  const exit = { x: end.x + (end.x - prev.x) * 0.65, z: end.z + (end.z - prev.z) * 0.65 };
  const joints = roadJoints(city ? path : [entrance, ...path, exit]);
  if (joints.length < 2) return;
  const asphalt = kit.photo('asphalt', 'asphalt_02', 1, new Color3(1.36, 1.36, 1.38));
  const white = kit.mat('paint', 0.86, 0.85, 0.79, 0.08);
  const ochre = kit.mat('centerline', 0.96, 0.63, 0.065, 0.08);
  const curb = kit.mat('kerb', 0.59, 0.57, 0.54);
  const pavement = kit.mat('pavers', 1, 1, 1);
  if (!pavement.diffuseTexture) {
    const tex = new DynamicTexture('paving', 512, kit.scene, true);
    const c = tex.getContext(),
      random = rng(311);
    c.fillStyle = '#565453';
    c.fillRect(0, 0, 512, 512);
    for (let j = 0; j < 16; j++)
      for (let i = -1; i < 8; i++) {
        const x = i * 64 + (j % 2) * 32,
          y = j * 32;
        const v = 138 + Math.floor(random() * 29);
        c.fillStyle = 'rgb(' + v + ',' + (v - 4) + ',' + (v - 9) + ')';
        c.fillRect(x + 1, y + 1, 62, 30);
        c.fillStyle = '#bbb6ab';
        c.fillRect(x + 1, y + 1, 62, 1);
      }
    for (let i = 0; i < 34000; i++) {
      c.fillStyle = i % 2 ? '#00000016' : '#ffffff1b';
      c.fillRect(random() * 512, random() * 512, 2, 1);
    }
    tex.wrapU = tex.wrapV = Texture.WRAP_ADDRESSMODE;
    tex.anisotropicFilteringLevel = 8;
    tex.update();
    pavement.diffuseTexture = tex;
  }
  function strip(name: string, mat: Material, profile: number[][], tile = 4) {
    const paths = profile.map(([offset, h]) => {
      const edge = joints.map((point) => point(offset));
      return softenCorners(edge).map(({ x, z }) => {
        return new Vector3(x, kit.ground(x, z) + h, z);
      });
    });
    const m = MeshBuilder.CreateRibbon(PREFIX + name, { pathArray: paths, sideOrientation: Mesh.DOUBLESIDE }, kit.scene);
    planarUV(m, tile);
    m.material = mat;
    m.isPickable = false;
    m.receiveShadows = true;
  }
  strip('road', asphalt, [
    [-3.57, 0.04],
    [3.57, 0.04],
  ]);
  for (const side of [-1, 1]) {
    strip('edge', white, [
      [3.01 * side, 0.048],
      [3.13 * side, 0.048],
    ]);
    strip('gutter', kit.mat('channel', 0.38, 0.38, 0.37), [
      [side * 3.27, 0.044],
      [side * 3.55, 0.044],
    ]);
    strip('curb', curb, [
      [side * 3.54, 0.04],
      [side * 3.54, 0.145],
      [side * 3.57, 0.17],
      [side * 3.76, 0.17],
    ]);
    const end = side * (city ? 9.1 : 6.35);
    strip(
      'paving',
      pavement,
      [
        [3.76 * side, 0.166],
        [end, 0.166],
        [end, -0.03],
      ],
      3.2,
    );
    if (city)
      strip('median', ochre, [
        [side * 0.065, 0.05],
        [side * 0.165, 0.05],
      ]);
  }
  if (!city)
    alongPath(softenCorners([...path, exit]), 5)
      .slice(1)
      .forEach((p) => kit.box(0.13, 0.008, 2.3, p.x, p.z, white, p.yaw, 0.046));
  const iron = kit.mat('castIron', 0.16, 0.165, 0.17);
  for (const side of [-1, 1]) {
    const gutter = softenCorners(joints.map((point) => point(side * 3.4)));
    for (const p of alongPath(gutter, 17).slice(1)) {
      const { x, z } = p;
      kit.box(0.245, 0.01, 0.61, x, z, iron, p.yaw, 0.045);
      for (let i = -3; i <= 3; i++)
        kit.box(0.213, 0.007, 0.025, x + Math.sin(p.yaw) * i * 0.077, z + Math.cos(p.yaw) * i * 0.077, curb, p.yaw, 0.055);
    }
  }
  if (city) {
    const a = path[0];
    for (const side of [-1, 1])
      for (let i = 0; i < 4; i++) kit.box(0.42, 0.008, 3, a.x + side * (0.53 + i * 0.69), a.z + 11, white, 0, 0.047);
    kit.box(2.8, 0.008, 0.32, a.x + 1.6, a.z + 8, white, 0, 0.05);
    kit.box(2.8, 0.008, 0.32, a.x - 1.6, a.z + 14, white, 0, 0.05);
    const pole = kit.mat('galvanized', 0.44, 0.45, 0.46);
    for (const side of [-1, 1]) {
      const x = a.x + side * 4.14,
        z = a.z + (side > 0 ? 7 : 15);
      kit.cyl(2.63, 0.055, 0.09, x, z, pole);
      const id = PREFIX + 'limit';
      const face = kit.mat('limit', 1, 1, 1, 0.21);
      if (!face.diffuseTexture) {
        const tex = new DynamicTexture(id, 256, kit.scene, true);
        const c = tex.getContext() as CanvasRenderingContext2D;
        c.fillStyle = '#c82320';
        c.fillRect(0, 0, 256, 256);
        c.fillStyle = '#fffffa';
        c.beginPath();
        c.arc(128, 128, 101, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = '#182027';
        c.font = 'bold 134px Arial';
        c.textAlign = 'center';
        c.fillText('30', 128, 175);
        tex.update();
        face.diffuseTexture = tex;
      }
      const plate = kit.cyl(0.044, 0.68, 0.68, x, z, pole, 2.36);
      plate.position.z -= 0.056 * side;
      plate.rotation.x = Math.PI / 2;
      const disc = MeshBuilder.CreateDisc(id, { radius: 0.325, tessellation: 48 }, kit.scene);
      disc.position.set(x, 2.382, z - 0.083 * side);
      disc.rotation.y = side > 0 ? 0 : Math.PI;
      disc.material = face;
      disc.isPickable = false;
    }
    worker(kit, a.x - 4.67, a.z + 10, true, 1.7, 0.166);
    worker(kit, a.x + 5.3, a.z + 12.2, false, -1.85, 0.166);
  }
}

function tree(kit: Kit, x: number, z: number, size: number, shrub = false, urban = false): void {
  const n = Math.floor(Math.abs(x * 31 + z * 19));
  const species = shrub ? 'shrub' : urban ? (n % 2 ? 'aspen' : 'ash') : ['ash', 'pine', 'aspen'][n % 3];
  const height = size * (shrub ? 1.18 : urban ? 7 : species === 'pine' ? 7.5 : 5.75);
  kit.prop(species + '.glb', x, z, n * 2.39, height, () => fallbackTree(kit, x, z, size, shrub), undefined, urban ? 0.1 : -0.09);
}

// 엇갈린 세 면에 같은 수종의 가지와 잎을 배치해 옆에서도 실루엣을 유지한다.
function fallbackTree(kit: Kit, x: number, z: number, size: number, shrub = false): void {
  const variant = Math.floor(Math.abs(x * 31 + z * 19)) % 3;
  const name = PREFIX + 'leaves' + variant;
  let mat = kit.scene.getMaterialByName(name) as StandardMaterial | null;
  if (!mat) {
    const random = rng(715 + variant * 863);
    const tex = new DynamicTexture(name + 'Atlas', 512, kit.scene, true);
    const c = tex.getContext() as CanvasRenderingContext2D;
    c.lineCap = 'round';
    c.strokeStyle = '#48382b';
    const crowns: [number, number][] = [];
    function branch(x0: number, y0: number, a: number, l: number, n: number) {
      const x1 = x0 + Math.sin(a) * l,
        y1 = y0 - Math.cos(a) * l;
      c.beginPath();
      c.moveTo(x0, y0);
      c.lineTo(x1, y1);
      c.lineWidth = Math.max(1, n * n * 0.41);
      c.stroke();
      if (n === 0) {
        crowns.push([x1, y1]);
        return;
      }
      for (const d of [-1, 0, 1])
        branch(x1, y1, a + d * (0.41 + random() * 0.51) + random() * 0.21 - 0.105, l * (0.59 + random() * 0.18), n - 1);
    }
    branch(256, 512, 0, 151, 5);
    for (const [cx, cy] of crowns.sort((a, b) => b[1] - a[1])) {
      const light = random() * 10 + Math.max(0, 260 - cy) * 0.046;
      for (let k = 0; k < 120; k++) {
        const a = random() * Math.PI * 2,
          r = Math.sqrt(random());
        const dx = r * Math.cos(a) * 32,
          dy = r * Math.sin(a) * 26;
        const value = 12 + light - dy * 0.36 + random() * 14;
        c.fillStyle = 'hsl(' + (72 + variant * 11 + random() * 10) + ' 35% ' + value + '%)';
        c.fillRect(cx + dx, cy + dy, 3 + random() * 6, 3 + random() * 4);
      }
    }
    tex.hasAlpha = true;
    tex.update();
    mat = new StandardMaterial(name, kit.scene);
    mat.diffuseTexture = tex;
    mat.backFaceCulling = false;
    mat.specularColor = Color3.Black();
    mat.emissiveColor.set(0.38, 0.4, 0.35);
    // StandardMaterial은 diffuseTexture의 알파로 불투명 픽셀만 그린다.
    mat.alphaCutOff = 0.36;
  }
  const h = shrub ? 1.26 * size : 5.3 * size;
  const planes = [];
  for (let i = 0; i < 3; i++) {
    const m = MeshBuilder.CreatePlane(PREFIX + 'treeCard', { width: h * (shrub ? 1.3 : 0.86), height: h }, kit.scene);
    m.rotation.y = x * 0.7 + z + (i * Math.PI) / 3;
    planes.push(m);
  }
  const foliage = Mesh.MergeMeshes(planes, true)!;
  foliage.name = PREFIX + 'foliage';
  foliage.position.set(x, kit.ground(x, z) + h * (shrub ? 0.18 : 0.45), z);
  foliage.material = mat;
  foliage.isPickable = false;
  foliage.receiveShadows = true;
  (kit.scene.getLightByName('sun')?.getShadowGenerator() as ShadowGenerator | null)?.addShadowCaster(foliage);
}

function lamp(kit: Kit, x: number, z: number, yaw: number): void {
  const pole = kit.mat('pole', 0.3, 0.32, 0.35);
  kit.cyl(5.5, 0.1, 0.16, x, z, pole);
  kit.box(0.12, 0.1, 1.5, x + Math.sin(yaw) * 0.7, z + Math.cos(yaw) * 0.7, pole, yaw, 5.4);
  kit.box(0.3, 0.1, 0.5, x + Math.sin(yaw) * 1.3, z + Math.cos(yaw) * 1.3, kit.mat('lampGlow', 1, 0.95, 0.7, 0.8), yaw, 5.32);
}

function car(kit: Kit, x: number, z: number, yaw: number, color: Material): void {
  kit.prop(
    'silver-sedan-car.glb',
    x,
    z,
    yaw,
    2.38,
    () => {
      kit.box(1.8, 0.7, 4.2, x, z, color, yaw, 0.35);
      kit.box(1.6, 0.6, 2.2, x - Math.sin(yaw) * 0.2, z - Math.cos(yaw) * 0.2, kit.mat('carGlass', 0.25, 0.32, 0.4), yaw, 1.05);
    },
    undefined,
    0.17,
  );
}

/** 작업자: 안전모와 조끼 */
function worker(kit: Kit, x: number, z: number, female = false, yaw = Math.atan2(-x, -z), lift = 0): void {
  kit.contact(x, z, 1.09, 0.74, yaw, lift);
  kit.prop(
    female ? 'female-construction-worker.glb' : 'construction-worker-character.glb',
    x,
    z,
    yaw,
    female ? 0.89 : 0.95,
    () => fallbackWorker(kit, x, z),
    undefined,
    lift,
  );
}
function fallbackWorker(kit: Kit, x: number, z: number): void {
  const navy = kit.mat('pants', 0.18, 0.22, 0.32);
  const vest = kit.mat('vest', 1, 0.5, 0.05, 0.25);
  const tape = kit.mat('tape', 0.85, 0.85, 0.77, 0.12);
  for (const side of [-1, 1]) {
    kit.cyl(0.86, 0.155, 0.125, x + side * 0.103, z, navy, 0.08);
    kit.box(0.14, 0.12, 0.27, x + side * 0.103, z - 0.04, kit.mat('boot', 0.12, 0.11, 0.1));
    kit.cyl(0.52, 0.12, 0.095, x + side * 0.238, z, navy, 0.94).rotation.z = side * 0.13;
    kit.ball(0.105, x + side * 0.27, z, tape, 0.91);
    kit.box(0.04, 0.3, 0.045, x + side * 0.11, z - 0.175, tape, 0, 1.17);
  }
  kit.cyl(0.64, 0.413, 0.35, x, z, vest, 0.86);
  kit.cyl(0.06, 0.397, 0.391, x, z, tape, 1.08);
  kit.cyl(0.035, 0.34, 0.34, x, z, kit.mat('helmet', 1, 0.85, 0.1, 0.2), 1.71);
  kit.ball(0.26, x, z, kit.mat('skin', 0.85, 0.68, 0.55), 1.64);
  kit.ball(0.3, x, z, kit.mat('helmet', 1, 0.85, 0.1, 0.2), 1.74);
}

/** 사진 모델은 삼각형이 많다(가로등 3만, 바위 6만 6천, 방호벽 6만 1천). 현장마다 이 개수까지만 놓는다 */
const MAX_PHOTO_LAMPS = 5;
const MAX_PHOTO_ROCKS = 4;

/** 길 양옆의 건물·가로등·가로수·세워 둔 차 */
function street(kit: Kit, path: readonly Pt[], rand: () => number, dense: boolean): void {
  const walls = [
    kit.wall('wallA', '#b9b2a5', '#5f7d96'),
    kit.wall('wallB', '#8f9aa6', '#33485c'),
    kit.wall('wallC', '#c79a78', '#6b5a4e'),
    kit.wall('wallD', '#d8d4cc', '#7fa3b8'),
  ];
  const cars = [
    kit.mat('carRed', 0.7, 0.16, 0.14),
    kit.mat('carWhite', 0.9, 0.9, 0.9),
    kit.mat('carBlue', 0.15, 0.3, 0.6),
    kit.mat('carGrey', 0.4, 0.42, 0.45),
  ];
  const used: Pt[] = [];
  const free = (x: number, z: number, gap: number) => used.every((u) => Math.hypot(u.x - x, u.z - z) > gap);

  // 외부 시점의 카메라는 장비에서 19m쯤 떨어져 13m 높이에 있다.
  // 그 사이를 가리지 않게, 길 가까이에는 낮은 상가만 두고 높은 건물은 멀리 세운다
  const shop = [kit.mat('shopA', 0.78, 0.7, 0.58), kit.mat('shopB', 0.62, 0.68, 0.72), kit.mat('shopC', 0.72, 0.56, 0.5)];
  const awning = [kit.mat('awnA', 0.8, 0.2, 0.18), kit.mat('awnB', 0.15, 0.45, 0.35), kit.mat('awnC', 0.2, 0.3, 0.6)];
  const brands = [
    ['한빛 철물', '#963321'],
    ['오늘 커피', '#23453c'],
    ['중앙 공구', '#255171'],
    ['서울 식당', '#714631'],
    ['늘푸른 약국', '#20685d'],
  ];
  const trim = kit.mat('aluminum', 0.22, 0.24, 0.24),
    cap = kit.mat('cement', 0.65, 0.65, 0.61);
  const glass = kit.mat('retailGlass', 1, 1, 1, 0.09);
  if (!glass.diffuseTexture) {
    const t = new DynamicTexture('storeGlass', { width: 512, height: 192 }, kit.scene, true);
    const c = t.getContext() as CanvasRenderingContext2D,
      rand = rng(222);
    const grad = c.createLinearGradient(0, 0, 0, 192);
    grad.addColorStop(0, '#1d3037');
    grad.addColorStop(0.48, '#38515b');
    grad.addColorStop(1, '#172127');
    c.fillStyle = grad;
    c.fillRect(0, 0, 512, 192);
    for (let j = 0; j < 3; j++) {
      c.fillStyle = '#dce3cbbf';
      c.fillRect(j * 192 + 53, 41, 84, 3);
      c.fillStyle = '#070e13b0';
      c.fillRect(0, 98 + j * 32, 512, 4);
      for (let i = 0; i < 42; i++) {
        const h = 6 + rand() * 17;
        c.fillStyle = ['#c3986950', '#d2d6cb62', '#9c48377f', '#73928980'][Math.floor(rand() * 4)];
        c.fillRect(i * 12, 98 + j * 32 - h, 8 + rand() * 4, h);
      }
    }
    c.fillStyle = '#94b8d11c';
    for (let i = 0; i < 512; i += 58) c.fillRect(i, 0, 22, 192);
    t.update();
    glass.diffuseTexture = t;
  }
  glass.specularColor.set(0.42, 0.44, 0.47);
  let storefront = 0;
  alongPath(path, 11).forEach((p) => {
    for (const side of [-1, 1]) {
      if (rand() < (dense ? 0.17 : 0.48)) continue;
      const w = 6 + rand() * 2.4,
        off = dense ? 11.5 : 8.8;
      const x = p.x + p.nx * side * off,
        z = p.z + p.nz * side * off;
      if (distToPath(x, z, path) < off - 0.5 || !free(x, z, 9)) continue;
      used.push({ x, z });
      const yaw = p.yaw + (side * Math.PI) / 2;
      const local = (u: number, v: number) => ({
        x: x + u * Math.cos(yaw) + v * Math.sin(yaw),
        z: z - u * Math.sin(yaw) + v * Math.cos(yaw),
      });
      const box = (a: number, b: number, d: number, u: number, v: number, h: number, m: Material) => {
        const at = local(u, v);
        return kit.box(a, b, d, at.x, at.z, m, yaw, h);
      };
      const k = storefront++ % brands.length;
      const h = 3.8 + rand() * 0.67;
      box(w, h, 5, 0, 0, 0, shop[k % 3]);
      for (const side of [-1, 1]) {
        box(0.07, 1.42, 2.83, side * w * 0.5, 0, 1.08, trim);
        box(0.078, 1.27, 2.65, side * w * 0.5, 0, 1.16, glass);
        for (const v of [-0.64, 0, 0.64]) box(0.1, 1.34, 0.043, side * w * 0.5, v, 1.11, cap);
        box(0.22, 0.076, 3.04, side * w * 0.5, 0, 1.04, cap);
        box(0.11, h, 0.11, side * w * 0.498, 1.96, 0, trim);
      }
      box(w + 0.22, 0.17, 5.27, 0, 0, h, cap);
      box(w, 0.21, 5.16, 0, 0, 0.11, trim);
      box(w - 0.6, 2.19, 0.08, 0, -2.53, 0.32, glass);
      box(w * 0.2, 2.35, 0.09, -w * 0.24, -2.57, 0.165, trim);
      box(w * 0.2 - 0.14, 2.14, 0.05, -w * 0.24, -2.64, 0.245, glass);
      box(0.045, 0.61, 0.095, -w * 0.17, -2.71, 1.04, cap);
      for (let i = -3; i <= 3; i++) box(0.063, 2.25, 0.13, (i * (w - 0.6)) / 6, -2.55, 0.31, trim);
      box(w - 0.4, 0.063, 0.15, 0, -2.55, 2.12, cap);
      const [text, bg] = brands[k];
      box(w, 0.7, 0.25, 0, -2.61, 2.9, trim);
      const sign = MeshBuilder.CreatePlane(PREFIX + 'shopSign', { width: 3.72, height: 0.68 }, kit.scene);
      const pos = local(0, -2.753);
      sign.position.set(pos.x, kit.ground(x, z) + 3.25, pos.z);
      sign.rotation.y = yaw;
      sign.isPickable = false;
      sign.material = kit.sign(text, bg, '#fffbea');
      const fabric = awning[k % 3];
      box(w - 0.14, 0.08, 0.92, 0, -2.91, 2.59, fabric).rotation.x = -0.19;
      box(w - 0.14, 0.16, 0.055, 0, -3.36, 2.38, fabric);
      box(1.45, 0.84, 1, w * 0.25, 0.92, h + 0.16, cap);
      for (let j = 0; j < 5; j++) box(1.31, 0.043, 0.042, w * 0.25, 0.404, h + 0.34 + j * 0.112, trim);
    }
  });
  alongPath(path, dense ? 8 : 15).forEach((p) => {
    for (const side of [-1, 1]) {
      const w = 7 + rand() * 6;
      const d = 7 + rand() * 5;
      const h = dense ? 9 + rand() * 20 : 5 + rand() * 6;
      const off = 23 + d / 2 + rand() * 9;
      const x = p.x + p.nx * side * off;
      const z = p.z + p.nz * side * off;
      // 길이 꺾이는 곳에서는 건물이 길 가까이 오지 않게 건너뛴다
      if (distToPath(x, z, path) < 21 || !free(x, z, 10)) continue;
      used.push({ x, z });
      kit.box(w, h, d, x, z, walls[Math.floor(rand() * walls.length)], p.yaw);
      kit.box(w + 0.38, 0.35, d + 0.38, x, z, cap, p.yaw, h);
      kit.box(w * 0.46, 1.9, d * 0.4, x, z, trim, p.yaw, h + 0.33);
    }
  });
  let photoLamps = 0;
  alongPath(path, 14).forEach((p, i) => {
    if (i === 0 && dense) return;
    const side = i % 2 === 0 ? 1 : -1;
    const lx = p.x + p.nx * side * 4.6;
    const lz = p.z + p.nz * side * 4.6;
    if (distToPath(lx, lz, path) > 4) {
      const yaw = Math.atan2(-p.nx * side, -p.nz * side);
      // 출발 지점 가까운 가로등 몇 개만 사진 모델로 세운다 (모델 하나가 삼각형 3만 개)
      if (photoLamps < MAX_PHOTO_LAMPS) {
        photoLamps++;
        kit.prop('street_lamp_01', lx, lz, yaw, 1.4, () => lamp(kit, lx, lz, yaw));
      } else lamp(kit, lx, lz, yaw);
    }
    const tx = p.x - p.nx * side * 5.4;
    const tz = p.z - p.nz * side * 5.4;
    if (distToPath(tx, tz, path) > 5.05) {
      const rim = kit.mat('planterEdge', 0.52, 0.51, 0.48);
      kit.cyl(0.23, 1.48, 1.53, tx, tz, rim);
      kit.cyl(0.045, 1.31, 1.34, tx, tz, kit.mat('mulch', 0.21, 0.16, 0.1), 0.214);
      tree(kit, tx, tz, 0.67 + rand() * 0.27, false, true);
    }
  });
  alongPath(path, 23).forEach((p, i) => {
    if (!dense || i === 0 || rand() < 0.25) return;
    const side = rand() < 0.5 ? 1 : -1;
    const x = p.x + p.nx * side * 7.4;
    const z = p.z + p.nz * side * 7.4;
    if (distToPath(x, z, path) > 6.95 && free(x, z, 4)) car(kit, x, z, p.yaw, cars[Math.floor(rand() * cars.length)]);
  });
}

/** 6 m 모듈 두 동. 창문 사이 벽체만 세워 측면과 정면 양쪽으로 실내가 보인다. */
function fieldOffice(kit: Kit, x: number, z: number) {
  const walls = [
    kit.photo('officeWall', 'corrugated_iron', 2, new Color3(1.6, 1.7, 1.74)),
    kit.photo('officeBlue', 'corrugated_iron', 2, new Color3(0.32, 0.62, 0.92)),
  ];
  const frame = kit.mat('frameSteel', 0.72, 0.75, 0.73),
    graphite = kit.mat('graphite', 0.12, 0.15, 0.16);
  const glass = kit.mat('officeGlass', 0.32, 0.55, 0.64, 0.16);
  glass.specularColor.set(0.39, 0.45, 0.48);
  glass.alpha = 0.27;
  const oak = kit.mat('plywood', 0.67, 0.51, 0.32, 0.16),
    paper = kit.mat('paper', 0.88, 0.88, 0.8, 0.23);
  const taskLight = kit.mat('officeLED', 1, 0.94, 0.8, 0.91);
  const screen = kit.mat('desktop', 0.2, 0.6, 0.78, 0.7);
  const box = (w: number, h: number, d: number, u: number, v: number, y: number, m: Material) => kit.box(w, h, d, x + u, z + v, m, 0, y);
  for (const [i, wall] of walls.entries()) {
    const y = i * 2.6;
    box(6, 0.12, 2.6, 0, 0, y, graphite);
    box(6.16, 0.12, 2.78, 0, 0, y + 2.53, frame);
    box(6, 2.42, 0.09, 0, 1.25, y + 0.12, wall);
    box(0.1, 2.42, 2.5, 2.95, 0, y + 0.12, wall);
    for (const [a, b] of [
      [0.12, 0.84],
      [2.18, 0.36],
    ]) {
      box(4.68, b, 0.1, 0.66, -1.25, y + a, wall);
      box(0.1, b, 2.5, -2.95, 0, y + a, wall);
    }
    for (const dx of [-1.52, 0.66, 2.84]) box(0.32, 1.22, 0.12, dx, -1.25, y + 0.96, wall);
    for (const dz of [-1.02, 1.02]) box(0.1, 1.22, 0.5, -2.95, dz, y + 0.96, wall);
    box(0.02, 1.22, 1.56, -2.955, 0, y + 0.96, glass);
    for (const h of [0.92, 2.15]) {
      box(0.18, 0.065, 1.66, -2.96, 0, y + h, frame);
      box(4.42, 0.065, 0.18, 0.66, -1.27, y + h, frame);
    }
    for (const v of [-0.79, 0, 0.79]) box(0.135, 1.22, 0.043, -2.96, v, y + 0.96, frame);
    for (const u of [-0.43, 1.75]) {
      box(1.86, 1.21, 0.02, u, -1.26, y + 0.96, glass);
      for (const du of [-0.93, 0, 0.93]) box(0.056, 1.2, 0.14, u + du, -1.27, y + 0.96, frame);
      box(1.76, 0.07, 0.69, u, -0.46, y + 0.84, oak);
      for (const du of [-0.78, 0.78]) box(0.08, 0.76, 0.54, u + du, -0.46, y + 0.12, frame);
      box(0.48, 0.33, 0.045, u, -0.57, y + 1.01, graphite);
      box(0.42, 0.26, 0.02, u, -0.54, y + 1.04, screen);
      box(0.07, 0.13, 0.07, u, -0.57, y + 0.9, graphite);
      box(0.42, 0.022, 0.14, u, -0.25, y + 0.91, graphite);
      box(0.26, 0.045, 0.34, u + 0.54, -0.47, y + 0.91, paper);
      box(0.43, 0.09, 0.42, u, 0.13, y + 0.54, graphite);
      box(0.42, 0.51, 0.11, u, 0.33, y + 0.59, graphite);
      box(0.095, 0.47, 0.1, u, 0.13, y + 0.12, frame);
      box(1.32, 0.05, 0.2, u, 0, y + 2.45, taskLight);
    }
    box(2.36, 1.17, 0.06, -0.55, 1.16, y + 1.04, oak);
    for (let j = 0; j < 5; j++) box(0.32, 0.47, 0.02, -1.42 + j * 0.44, 1.11, y + 1.53 - (j % 2) * 0.27, paper);
    box(1.2, 1.8, 0.42, 2.18, 0.94, y + 0.12, frame);
    for (let j = 0; j < 4; j++) box(1.12, 0.035, 0.05, 2.18, 0.72, y + 0.53 + j * 0.41, graphite);
    box(0.18, 2.44, 0.1, -2.91, -1.25, y + 0.11, frame);
    box(0.2, 2.44, 0.1, -1.78, -1.25, y + 0.11, frame);
    box(1, 0.4, 0.1, -2.35, -1.25, y + 2.14, wall);
    if (i) {
      box(1, 2.04, 0.1, -2.35, -1.25, y + 0.12, frame);
      box(0.71, 0.84, 0.08, -2.35, -1.32, y + 1.12, graphite);
    } else {
      box(0.09, 2.02, 1.02, -2.83, -0.74, y + 0.12, frame);
      box(1.2, 0.12, 0.53, -2.32, -1.53, 0, graphite);
    }
  }
  const sign = MeshBuilder.CreatePlane(PREFIX + 'officeSign', { width: 2.27, height: 0.46 }, kit.scene);
  sign.position.set(x + 0.5, 2.59, z - 1.41);
  sign.material = kit.sign('현장 사무실', '#174962', '#f9fbff');
  sign.isPickable = false;
  const rail = kit.mat('handrail', 0.97, 0.62, 0.07);
  box(1.54, 0.11, 1.1, -2.55, -1.91, 2.6, graphite);
  for (let j = 0; j < 14; j++) {
    const dx = -3.45 - j * 0.246,
      h = 2.6 - (j + 1) * 0.18;
    box(0.26, 0.085, 0.98, dx, -1.91, h, frame);
    if (j % 3 === 0) for (const v of [-1.45, -2.37]) box(0.047, 1.01, 0.047, dx, v, h, rail);
  }
  for (const v of [-1.45, -2.37]) {
    box(4.27, 0.14, 0.082, -5.05, v, 1.15, graphite).rotation.z = 0.632;
    box(4.27, 0.057, 0.053, -5.05, v, 2.23, rail).rotation.z = 0.632;
    box(0.08, 2.6, 0.08, -3.26, v, 0, graphite);
    box(0.06, 3.62, 0.06, -1.86, v, 0, graphite);
  }
  box(1.49, 0.056, 0.056, -2.55, -2.36, 3.59, rail);
}

/** 공사 현장: 가설 울타리, 현장 사무실, 자재, 안내판, 작업자, 멀리 타워크레인 */
function construction(kit: Kit, site: Site): void {
  const half = site.terrainSize / 2 - 0.6;
  // 주행 범위 밖의 흙 둔덕으로 현장과 원경을 잇는다.
  const earth = kit.photo('bank', 'brown_mud_02', 1, new Color3(1.35, 1.18, 0.91));
  const jitter = rng(472);
  const paths: Vector3[][] = [];
  for (let i = 0; i < 224; i++) {
    const a = (i * Math.PI) / 112;
    const dx = Math.sin(a),
      dz = Math.cos(a);
    const base = (half + 6) / Math.max(Math.abs(dx), Math.abs(dz));
    const h = 5.6 + 0.94 * Math.sin(a * 7) + 0.42 * Math.cos(a * 15) + jitter() * 0.64;
    const row: Vector3[] = [];
    for (let j = 0; j <= 14; j++) {
      const r = base + j * 1.35;
      row.push(new Vector3(dx * r, h * Math.sin((j * Math.PI) / 14) + jitter() * 0.41 - 0.45, dz * r));
    }
    paths.push(row);
  }
  const bank = MeshBuilder.CreateRibbon(PREFIX + 'bank', { pathArray: paths, closeArray: true, sideOrientation: 2 }, kit.scene);
  bank.material = earth;
  bank.receiveShadows = true;
  planarUV(bank, 5);
  // 가설 울타리: 골함석 사진에 주황·흰색을 입힌다
  const panelA = kit.photo('fenceA', 'corrugated_iron', 1, new Color3(1.9, 0.95, 0.25));
  const panelB = kit.photo('fenceB', 'corrugated_iron', 1, new Color3(1.8, 1.8, 1.75));
  let n = 0;
  for (let t = -half + 1; t < half; t += 2) {
    const m = n++ % 2 === 0 ? panelA : panelB;
    kit.box(1.9, 1.8, 0.08, t, half, m);
    kit.box(1.9, 1.8, 0.08, t, -half, m);
    kit.box(0.08, 1.8, 1.9, half, t, m);
    kit.box(0.08, 1.8, 1.9, -half, t, m);
  }
  // 현장 사무실(2층 컨테이너)과 간이 화장실: 오른쪽 앞 구석.
  // 외부 시점의 카메라가 오른쪽 뒤에 있으므로 그쪽 구석은 비워 둔다
  const ox = half - 5,
    oz = half - 4;
  fieldOffice(kit, ox, oz);
  const orange = kit.mat('orange', 0.97, 0.29, 0.022),
    tape = kit.mat('highVis', 0.97, 0.97, 0.9, 0.19);
  for (const [x, z] of [
    [half - 5.3, half - 10.7],
    [half - 2, half - 11.7],
    [-half + 6, half - 4],
    [half - 6, half - 7.8],
    [-half + 3, -half + 8],
    [-half + 8, -half + 8],
  ]) {
    kit.box(0.42, 0.062, 0.42, x, z, kit.mat('foot', 0.105, 0.12, 0.123), 0.23);
    kit.cyl(0.66, 0.06, 0.34, x, z, orange, 0.06);
    kit.cyl(0.13, 0.153, 0.209, x, z, tape, 0.382);
  }
  kit.contact(ox - 2, oz - 3, 2.1, 1.42, -0.55);
  kit.contact(ox - 3.5, oz - 3.9, 1.37, 2.24, 1.09);
  kit.prop('portable-cement-mixer.glb', ox - 2, oz - 3, -0.55, 0.79);
  kit.prop('steel-wheelbarrow.glb', ox - 3.5, oz - 3.9, 1.09, 0.9);
  for (let i = 0; i < 12; i++) {
    const x = (i / 11 - 0.5) * (half * 2 + 6);
    tree(kit, x, half + 2 + jitter() * 3, 0.9 + jitter() * 0.77);
    tree(kit, -half - 3, x, 0.8 + jitter() * 0.7);
  }
  // 자재: 관 더미, 철근 다발, 흙 포대
  const pipe = kit.photo('pipe', 'rust_coarse_01', 2, new Color3(1.5, 1.45, 1.4));
  for (let row = 0; row < 3; row++) {
    for (let i = 0; i < 4 - row; i++) {
      const p = MeshBuilder.CreateCylinder(
        `${PREFIX}pipe`,
        { height: 5, diameter: 0.7, tessellation: 32, cap: Mesh.NO_CAP, sideOrientation: Mesh.DOUBLESIDE },
        kit.scene,
      );
      p.rotation.x = Math.PI / 2;
      p.position.set(-half + 4 + i * 0.72 + row * 0.36, 0.36 + row * 0.62, -half + 5);
      p.material = pipe;
      const ring = MeshBuilder.CreateTorus(PREFIX + 'rim', { diameter: 0.67, thickness: 0.043, tessellation: 32 }, kit.scene);
      ring.position.copyFrom(p.position);
      ring.position.z += 2.5;
      ring.rotation.x = Math.PI / 2;
      ring.material = pipe;
      ring.isPickable = false;
      p.receiveShadows = true;
      p.isPickable = false;
    }
  }
  kit.box(0.5, 0.3, 6, -half + 9, -half + 4, kit.photo('rebar', 'rust_coarse_01', 1));
  // 드럼통 몇 개와 콘크리트 방호벽 (사진 모델)
  const barrels: [number, number][] = [
    [11, 6],
    [11.8, 6.3],
    [11.3, 7],
    [12.4, 5.6],
    [13.2, 6.6],
  ];
  barrels.forEach(([dx, dz], i) => kit.prop('barrel_03', -half + dx, -half + dz, i * 1.3, 1));
  for (let i = 0; i < 3; i++) kit.prop('concrete_road_barrier', -1.6 + i * 1.6, half - 3.2, 0, 1);
  for (let i = 0; i < 5; i++)
    kit.box(
      0.9,
      0.5,
      0.6,
      -half + 3 + (i % 3),
      -half + 9 + Math.floor(i / 3) * 0.7,
      kit.mat('sack', 0.8, 0.76, 0.62),
      0,
      Math.floor(i / 3) * 0.02,
    );
  // 안내판
  const board = MeshBuilder.CreatePlane(`${PREFIX}sign`, { width: 6, height: 1.5 }, kit.scene);
  board.position.set(0, 2.6, half - 0.2);
  board.material = kit.sign('공사중 · 안전제일', '#ffc531', '#1a1a1a');
  board.isPickable = false;
  kit.cyl(2, 0.1, 0.1, -2.7, half - 0.2, kit.mat('pole', 0.3, 0.32, 0.35));
  kit.cyl(2, 0.1, 0.1, 2.7, half - 0.2, kit.mat('pole', 0.3, 0.32, 0.35));
  // 작업자: 선회 반경 밖에서 지켜본다
  worker(kit, half - 3, half - 9);
  worker(kit, half - 4.2, half - 9.4, true, -1.15);
  worker(kit, -half + 7, half - 3);
  // 멀리 보이는 타워크레인과 짓는 중인 건물
  const steel = kit.mat('crane', 0.95, 0.75, 0.1);
  const tower: Mesh[] = [];
  for (const side of [-0.65, 0.65]) {
    for (const dx of [-0.65, 0.65]) tower.push(kit.box(0.13, 34, 0.13, half + 26 + dx, half + 30 + side, steel));
    for (let i = 0; i < 20; i++) {
      const brace = kit.box(0.095, 2.14, 0.095, half + 26, half + 30 + side, steel, 0, 1.7 * i - 0.22);
      brace.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.65;
      tower.push(brace);
      const other = kit.box(0.095, 2.14, 0.095, half + 26 + side, half + 30, steel, 0, 1.7 * i - 0.22);
      other.rotation.x = brace.rotation.z;
      tower.push(other);
    }
    tower.push(kit.box(26, 0.15, 0.15, half + 20, half + 30 + side, steel, 0, 32));
  }
  const crane = Mesh.MergeMeshes(tower, true)!;
  crane.material = steel;
  crane.name = PREFIX + 'crane';
  crane.isPickable = false;
  kit.box(16, 14, 12, half + 6, half + 34, kit.wall('wallB', '#8f9aa6', '#33485c'));
  kit.box(14, 9, 12, -half - 12, half + 30, kit.wall('works', '#a79e93', '#465969'));
}

/** 흙길 주변에 군락 단위로 풀을 심고 한 메시로 묶는다. */
function vergeGrass(kit: Kit, path: readonly Pt[]) {
  const random = rng(610284);
  const vertices: number[] = [],
    indices: number[] = [],
    colors: number[] = [];
  for (const p of alongPath(path, 0.48)) {
    for (const side of [-1, 1]) {
      const distance = side * (3.12 + random() ** 2 * 8);
      const ox = p.x + p.nx * distance,
        oz = p.z + p.nz * distance;
      if (distToPath(ox, oz, path) < 2.95) continue;
      const dry = random(),
        h = 0.086 + random() * 0.19;
      for (let i = 0; i < 10; i++) {
        const x = ox + (random() - 0.5) * 1.27,
          z = oz + (random() - 0.5) * 1.27;
        const y = kit.ground(x, z) - 0.035;
        for (let j = 0; j < 6; j++) {
          const a = random() * Math.PI * 2,
            s = Math.sin(a),
            c = Math.cos(a);
          const tip = h * (0.65 + random() * 0.86),
            w = 0.012 + random() * 0.019;
          const k = vertices.length / 3;
          vertices.push(x - s * w, y, z + c * w, x + s * w, y, z - c * w, x + c * tip * 0.61, y + tip, z + s * tip * 0.61);
          indices.push(k, k + 1, k + 2);
          colors.push(0.11, 0.14, 0.044, 1, 0.16, 0.19, 0.055, 1, 0.34 + dry * 0.32, 0.45 + dry * 0.15, 0.14 + dry * 0.12, 1);
        }
      }
    }
  }
  const mesh = new Mesh(PREFIX + 'verge', kit.scene);
  const data = new VertexData();
  data.positions = vertices;
  data.indices = indices;
  data.colors = colors;
  const normals: number[] = [];
  for (let i = 0; i < vertices.length; i += 3) normals.push(0, 1, 0);
  data.normals = normals;
  data.applyToMesh(mesh);
  const mat = kit.mat('meadow', 0.82, 0.83, 0.77);
  mat.backFaceCulling = false;
  mesh.material = mat;
  mesh.isPickable = false;
  mesh.receiveShadows = true;
}

/** 언덕: 나무와 바위, 흙길 */
function hills(kit: Kit, site: Site, path: readonly Pt[], rand: () => number): void {
  vergeGrass(kit, path);
  // 흙길은 지면 버텍스에 직접 칠해 경사면에 밀착시킨다.
  const half = site.terrainSize / 2 - 3;
  const rock = kit.photo('weatheredRock', 'brown_mud_02', 1, new Color3(0.94, 1.13, 1.38));
  const boulder = (dia: number, x: number, z: number) => {
    const m = MeshBuilder.CreateIcoSphere(PREFIX + 'stone', { radius: dia * 0.5, subdivisions: 2 }, kit.scene);
    m.position.set(x, kit.ground(x, z), z);
    m.rotation.y = x;
    m.scaling.set(1.25, 0.72 + Math.sin(z) * 0.2, 0.91);
    m.material = rock;
    m.receiveShadows = true;
    m.isPickable = false;
    (kit.scene.getLightByName('sun')?.getShadowGenerator() as ShadowGenerator | null)?.addShadowCaster(m);
  };
  let photoRocks = 0;
  for (let i = 0; i < 170; i++) {
    const x = (rand() * 2 - 1) * half;
    const z = (rand() * 2 - 1) * half;
    const near = distToPath(x, z, path);
    if (near < 4) continue;
    const pick = rand();
    if (near < 8.7) {
      // 길 가까이는 시야를 가리지 않는 덤불과 바위만
      if (pick < 0.6) tree(kit, x, z, 1.1 + rand() * 0.8, true);
      else {
        const dia = 0.7 + rand() * 0.8;
        if (photoRocks < MAX_PHOTO_ROCKS && near < 9) {
          photoRocks++;
          kit.prop('boulder_01', x, z, rand() * 6.28, dia * 0.8, () => boulder(dia, x, z));
        } else boulder(dia, x, z);
      }
    } else if (pick < 0.8) tree(kit, x, z, 0.8 + rand() * 0.9);
    else tree(kit, x, z, 1.2 + rand(), true);
  }
}

export function disposeScenery(scene: Scene): void {
  generation++;
  for (const m of scene.meshes.filter((x) => x.name.startsWith(PREFIX))) m.dispose();
  for (const n of scene.transformNodes.filter((x) => x.name.startsWith(PREFIX))) n.dispose();
}

/** 현장에 정해진 배경을 만든다. 먼저 있던 배경은 치운다 */
export function buildScenery(scene: Scene, site: Site, ground: Ground): void {
  disposeScenery(scene);
  if (!site.scenery) return;
  const kit = new Kit(scene, ground);
  const rand = rng(site.terrainSize * 131 + site.name.length * 17);
  const path: Pt[] = [{ x: site.start.x, z: site.start.z }, ...(site.route ?? [])];
  if (site.scenery === 'construction') construction(kit, site);
  else if (site.scenery === 'hills') hills(kit, site, path, rand);
  else {
    road(kit, path, site.scenery === 'city');
    street(kit, path, rand, site.scenery === 'city');
    // 출발선
    const s = alongPath(path, 2)[0];
    if (s && site.scenery !== 'city') kit.box(6.2, 0.012, 0.36, s.x, s.z, kit.mat('paint', 0.95, 0.95, 0.9, 0.3), s.yaw, 0.06);
  }
  kit.batch();
  kit.flush();
}
