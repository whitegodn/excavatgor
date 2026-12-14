import {
  Color3,
  DynamicTexture,
  Mesh,
  MeshBuilder,
  StandardMaterial,
  Vector3,
  VertexData,
  type Scene,
  type TransformNode,
  type ShadowGenerator,
} from '@babylonjs/core';
import type { ExcavatorSpec } from '../../equipment/excavator/params';

import { shoePose } from './trackPath';

type Point = [number, number, number];
type Station = [number, number, number];

// 단면마다 다른 폭과 높이를 가진 철판. 각 단면의 모서리를 깎아 얇은 빛 반사가 생기게 한다.
function section(scene: Scene, width: number, rows: Station[], bevel: number) {
  const mesh = new Mesh('formedPlate', scene);
  const positions: number[] = [],
    indices: number[] = [],
    uvs: number[] = [];
  const w = width / 2;
  for (const [z, lo, hi] of rows) {
    const b = Math.min(bevel, (hi - lo) * 0.4);
    for (const [x, y] of [
      [-w + b, lo],
      [w - b, lo],
      [w, lo + b],
      [w, hi - b],
      [w - b, hi],
      [-w + b, hi],
      [-w, hi - b],
      [-w, lo + b],
    ]) {
      positions.push(x, y, z);
      uvs.push(z * 0.45, (y + x) * 0.45);
    }
  }
  for (let i = 0; i < rows.length - 1; i++) {
    for (let j = 0; j < 8; j++) {
      const a = i * 8 + j,
        b = i * 8 + ((j + 1) % 8);
      indices.push(a, a + 8, b, b, a + 8, b + 8);
    }
  }
  const end = (rows.length - 1) * 8;
  for (let i = 1; i < 7; i++) indices.push(0, i, i + 1, end, end + i + 1, end + i);
  const data = new VertexData();
  data.positions = positions;
  data.indices = indices;
  data.uvs = uvs;
  data.normals = [];
  VertexData.ComputeNormals(positions, indices, data.normals);
  data.applyToMesh(mesh);
  mesh.convertToFlatShadedMesh();
  return mesh;
}

export class EquipmentFinish {
  private tracks: { mesh: Mesh; x: number; matrices: Float32Array; distance: number }[] = [];
  private time = 0;
  private length: number;
  private radius = 0.35;
  private count = 54;

  constructor(
    scene: Scene,
    shadows: ShadowGenerator,
    spec: ExcavatorSpec,
    chassis: TransformNode,
    upper: TransformNode,
    boom: TransformNode,
    arm: TransformNode,
    bucket: TransformNode,
    paint: StandardMaterial,
    dark: StandardMaterial,
    steel: StandardMaterial,
    rod: StandardMaterial,
  ) {
    this.length = spec.trackLength;
    const finish = (name: string, hex: string) => {
      const m = new StandardMaterial(name, scene);
      m.diffuseColor = Color3.FromHexString(hex);
      m.specularColor = new Color3(0.16, 0.17, 0.18);
      m.specularPower = 48;
      return m;
    };
    const rubber = finish('jointRubber', '#14191c');
    const iron = finish('castIron', '#46443f');
    const rim = finish('polishedRim', '#928977');
    const wear = new DynamicTexture('enamelWear', 512, scene, true);
    const ctx = wear.getContext() as CanvasRenderingContext2D;
    ctx.fillStyle = '#faf8f4';
    ctx.fillRect(0, 0, 512, 512);
    let seed = 3917;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    for (let i = 0; i < 24000; i++) {
      ctx.fillStyle = i % 3 ? '#482e1714' : '#ffffff51';
      ctx.fillRect(random() * 512, random() * 512, i % 173 ? 1.4 : 14, random() * 2);
    }
    wear.update();
    paint.diffuseTexture = iron.diffuseTexture = rim.diffuseTexture = wear;
    const parts = new Map<TransformNode, Map<StandardMaterial, Mesh[]>>();
    let parent = chassis;
    const put = (mesh: Mesh, mat: StandardMaterial, x: number, y: number, z: number) => {
      mesh.position.set(x, y, z);
      if (!parts.has(parent)) parts.set(parent, new Map());
      const group = parts.get(parent)!;
      if (!group.has(mat)) group.set(mat, []);
      group.get(mat)!.push(mesh);
      return mesh;
    };
    const box = (mat: StandardMaterial, x: number, y: number, z: number, w: number, h: number, d: number) =>
      put(MeshBuilder.CreateBox('panel', { width: w, height: h, depth: d }, scene), mat, x, y, z);
    const cyl = (mat: StandardMaterial, x: number, y: number, z: number, diameter: number, height: number, horizontal = false) => {
      const m = put(MeshBuilder.CreateCylinder('hub', { height, diameter, tessellation: diameter > 0.24 ? 32 : 12 }, scene), mat, x, y, z);
      if (horizontal) m.rotation.z = Math.PI / 2;
      return m;
    };
    const hose = (mat: StandardMaterial, radius: number, points: Point[]) =>
      put(MeshBuilder.CreateTube('pipe', { path: points.map((p) => new Vector3(...p)), radius, tessellation: 8 }, scene), mat, 0, 0, 0);
    const mount = (mesh: Mesh, node: TransformNode, mat: StandardMaterial) => {
      mesh.parent = node;
      mesh.material = mat;
      mesh.receiveShadows = true;
      mesh.isPickable = false;
      shadows.addShadowCaster(mesh);
    };
    // 한쪽 궤도별로 슈와 미끄럼 방지 돌기를 하나의 인스턴스 버퍼로 그린다.
    for (const side of [-1, 1]) {
      const x = (side * spec.trackGauge) / 2;
      const shoe = MeshBuilder.CreateBox('shoe', { width: 0.604, height: 0.055, depth: 0.162 }, scene);
      const rib = MeshBuilder.CreateBox('grouser', { width: 0.59, height: 0.033, depth: 0.03 }, scene);
      rib.position.y = 0.039;
      const link = MeshBuilder.CreateBox('link', { width: 0.26, height: 0.065, depth: 0.18 }, scene);
      link.position.y = -0.055;
      const mesh = Mesh.MergeMeshes([shoe, rib, link], true)!;
      mesh.name = side < 0 ? 'trackL' : 'trackR';
      mount(mesh, chassis, iron);
      const matrices = new Float32Array(this.count * 16);
      this.tracks.push({ mesh, x, matrices, distance: 0 });
      box(dark, x, 0.345, 0, 0.43, 0.34, spec.trackLength);
      box(iron, x, 0.45, 0, 0.46, 0.065, spec.trackLength - 0.2);
      for (const z of [-this.length / 2, this.length / 2]) {
        cyl(dark, x, 0.405, z, 0.58, 0.46, true);
        cyl(rim, x + side * 0.231, 0.405, z, 0.51, 0.022, true);
        cyl(iron, x + side * 0.255, 0.405, z, 0.43, 0.046, true);
        cyl(dark, x + side * 0.286, 0.405, z, 0.245, 0.06, true);
        for (let i = 0; i < 8; i++) {
          const a = (i * Math.PI) / 4;
          cyl(steel, x + side * 0.29, 0.405 + Math.cos(a) * 0.169, z + Math.sin(a) * 0.169, 0.036, 0.035, true);
        }
      }
      for (let i = -3; i <= 3; i++) {
        cyl(dark, x, 0.24, i * 0.42, 0.29, 0.49, true);
        cyl(steel, x + side * 0.25, 0.24, i * 0.42, 0.145, 0.025, true);
      }
      for (const z of [-0.9, 0, 0.9]) cyl(iron, x, 0.58, z, 0.17, 0.4, true);
    }
    this.sync(0, 0, 0);
    for (const t of this.tracks) {
      t.mesh.thinInstanceSetBuffer('matrix', t.matrices, 16, false);
      t.mesh.thinInstanceRefreshBoundingInfo();
    }
    cyl(rubber, 0, 0.8, 0, 1.56, 0.17);
    cyl(steel, 0, 0.85, 0, 1.59, 0.043);
    parent = upper;
    // 둥근 후방 카운터웨이트와 흡기구
    const hood = (mat: StandardMaterial, y: number, h: number, w: number, d: number) => {
      const shape = section(
        scene,
        h,
        [
          [-d, -w + 0.6, w - 0.6],
          [-d + 0.07, -w + 0.32, w - 0.32],
          [-d + 0.21, -w + 0.13, w - 0.13],
          [-d + 0.4, -w + 0.03, w - 0.03],
          [-d + 0.6, -w, w],
          [-0.17, -w, w],
        ],
        0.035,
      );
      put(shape, mat, 0, y, 0).rotation.z = Math.PI / 2;
    };
    hood(dark, 1.02, 0.22, 1.23, 2.79);
    hood(paint, 1.45, 0.65, 1.25, 2.83);
    hood(dark, 1.87, 0.22, 1.235, 2.8);
    hood(paint, 2.03, 0.14, 1.205, 2.77);
    box(dark, -0.05, 2.13, -1.4, 1.58, 0.08, 1.65);
    box(iron, -0.05, 2.19, -1.52, 1.42, 0.07, 1.28);
    for (let i = 0; i < 18; i++) box(rubber, -0.05, 2.23, -2.02 + i * 0.06, 1.22, 0.015, 0.028);
    for (const s of [-1, 1]) {
      box(rubber, s * 1.254, 1.48, -1.5, 0.018, 0.54, 0.97);
      for (let i = 0; i < 9; i++) box(iron, s * 1.273, 1.245 + i * 0.058, -1.5, 0.035, 0.029, 0.92).rotation.z = 0.25 * s;
      for (const z of [-0.28, -0.88, -2.1]) box(dark, s * 1.253, 1.46, z, 0.009, 0.61, 0.014);
      box(dark, s * 0.74, 1.51, -2.804, 0.26, 0.12, 0.042).rotation.y = -s * 0.35;
      box(finish('tailLight', '#a63220'), s * 0.74, 1.51, -2.827, 0.21, 0.065, 0.045).rotation.y = -s * 0.35;
    }
    const plate = finish('modelPlate', '#ffffff');
    const label = new DynamicTexture('serial', { width: 512, height: 128 }, scene, true);
    const ink = label.getContext() as CanvasRenderingContext2D;
    ink.fillStyle = '#20272b';
    ink.fillRect(0, 0, 512, 128);
    ink.font = 'italic 900 88px Arial';
    ink.textAlign = 'center';
    ink.fillStyle = '#f6f5e9';
    ink.fillText('FX  140', 256, 97);
    label.update();
    plate.diffuseTexture = label;
    put(MeshBuilder.CreatePlane('plate', { width: 1.12, height: 0.28 }, scene), plate, 0, 1.55, -2.837);
    cyl(rubber, 0.85, 2.26, -1.9, 0.22, 0.35);
    cyl(iron, 0.86, 1.64, 0.55, 0.22, 0.08);
    box(paint, 0.885, 1.62, 0.55, 0.66, 0.06, 1.36);
    for (let i = 0; i < 10; i++) box(iron, 0.925, 1.66, 0.03 + i * 0.032, 0.48, 0.014, 0.018);

    // 운전실 창틀, 와이퍼, 발판과 승하차 손잡이
    box(rubber, -0.72, 2.57, 0.55, 1, 0.07, 1.46);
    box(steel, -0.72, 2.67, 0.45, 0.73, 0.045, 0.82);
    box(dark, -0.72, 2.698, 0.45, 0.66, 0.017, 0.73);
    box(dark, -0.72, 1.31, 0.55, 0.986, 0.28, 1.43);
    for (const x of [-1.204, -0.236]) {
      box(rubber, x, 1.95, 0.27, 0.03, 1.25, 0.062);
      box(dark, x, 1.74, 0.56, 0.04, 0.038, 1.37);
    }
    hose(dark, 0.02, [
      [-1.2, 1.28, 1.22],
      [-1.32, 1.37, 1.22],
      [-1.32, 2.24, 1.22],
      [-1.2, 2.29, 1.22],
    ]);
    hose(dark, 0.018, [
      [-1.19, 2.32, 1.21],
      [-1.32, 2.34, 1.37],
      [-1.32, 2.18, 1.37],
    ]);
    hose(dark, 0.018, [
      [1.14, 1.68, 0.9],
      [1.25, 1.73, 0.9],
      [1.25, 2, 0.9],
    ]);
    box(rubber, -0.72, 1.49, 1.265, 0.93, 0.046, 0.04);
    box(rubber, -0.445, 1.85, 1.274, 0.014, 0.78, 0.018).rotation.z = -0.29;
    box(rubber, -0.35, 2.04, 1.291, 0.02, 0.8, 0.017).rotation.z = -0.06;
    for (let i = 0; i < 9; i++) box(rubber, -1.32, 0.986, 0.19 + i * 0.093, 0.28, 0.015, 0.024);
    // 붐의 양 끝 피벗은 운동 모델의 축과 일치시킨다.
    parent = boom;
    const L = spec.boomLen;
    put(
      section(
        scene,
        0.43,
        [
          [-0.16, -0.09, 0.1],
          [0, -0.22, 0.25],
          [1.25, 0.23, 0.86],
          [1.72, 0.36, 1.04],
          [2.05, 0.36, 1.07],
          [2.45, 0.29, 0.98],
          [L - 0.25, -0.18, 0.28],
          [L, -0.18, 0.2],
          [L + 0.13, -0.08, 0.08],
        ],
        0.045,
      ),
      paint,
      0,
      0,
      0,
    );
    for (const x of [-0.146, -0.073, 0, 0.073, 0.146]) {
      hose(rubber, 0.023, [
        [x, 0.22, -0.07],
        [x, 0.94, 1.3],
        [x, 1.11, 1.73],
        [x, 1.13, 2.1],
        [x, 1.03, 2.5],
        [x, 0.36, L - 0.36],
        [x, 0.21, L],
      ]);
    }
    for (const [z, y] of [
      [1.3, 0.95],
      [2.12, 1.14],
      [3.3, 0.84],
      [4.4, 0.55],
    ])
      box(steel, 0, y, z, 0.41, 0.075, 0.065);
    const joint = (z: number, y: number, w: number, d: number) => {
      cyl(paint, 0, y, z, d, w, true);
      cyl(dark, 0, y, z, d * 0.72, w + 0.035, true);
      cyl(steel, 0, y, z, d * 0.51, w + 0.066, true);
      cyl(rim, 0, y, z, d * 0.28, w + 0.075, true);
    };
    joint(0, 0, 0.57, 0.39);
    joint(2.3, 0.43, 0.72, 0.26);
    joint(L, 0, 0.56, 0.39);
    joint(L - spec.arm.a, 0.94, 0.35, 0.22);
    parent = arm;
    const A = spec.armLen;
    put(
      section(
        scene,
        0.31,
        [
          [-0.78, -0.04, 0.14],
          [-0.62, -0.17, 0.24],
          [0, -0.34, 0.26],
          [0.55, -0.31, 0.25],
          [A, -0.145, 0.14],
        ],
        0.025,
      ),
      paint,
      0,
      0,
      0,
    );
    joint(-0.65, 0.056, 0.39, 0.255);
    joint(A - spec.bucket.a, 0.23, 0.38, 0.19);
    joint(A, 0, 0.49, 0.29);
    for (const x of [-0.18, 0.18]) {
      hose(dark, 0.02, [
        [x, 0.08, -0.52],
        [x, 0.18, -0.27],
        [x, 0.17, 0.37],
        [x, 0.1, 1.6],
        [x, 0.08, A - 0.4],
      ]);
      box(steel, x, 0.14, 0.92, 0.047, 0.1, 0.055);
    }
    parent = bucket;
    for (let i = -2; i <= 2; i++) {
      put(
        section(
          scene,
          0.127,
          [
            [spec.bucketLen - 0.22, 0.002, 0.135],
            [spec.bucketLen - 0.04, -0.01, 0.081],
            [spec.bucketLen + 0.035, -0.01, 0.013],
          ],
          0.01,
        ),
        rim,
        i * 0.206,
        0,
        0,
      );
      hose(iron, 0.032, [
        [i * 0.18, 0.53, 1.08],
        [i * 0.18, 0.75, 0.61],
        [i * 0.18, 0.58, 0.16],
      ]);
    }
    for (const x of [-0.18, 0.18]) box(iron, x, 0.18, 0.12, 0.07, 0.47, 0.29);
    joint(0.12, 0.39, 0.43, 0.15);
    // 움직이는 마디와 재질이 같은 정적 부품을 묶어 드로 콜을 제한한다.
    for (const [node, group] of parts)
      for (const [mat, meshes] of group) {
        const m = meshes.length === 1 ? meshes[0] : Mesh.MergeMeshes(meshes, true, true)!;
        m.name = node.name + '_' + mat.name;
        mount(m, node, mat);
      }
  }

  sync(time: number, left: number, right: number) {
    const dt = Math.max(0, time - this.time);
    this.time = time;
    const pitch = (2 * (this.length + Math.PI * this.radius)) / this.count;
    for (const t of this.tracks) {
      const speed = t.x < 0 ? left : right;
      if (time > 0 && speed === 0 && dt < time) continue;
      t.distance = time === 0 ? 0 : t.distance + dt * speed;
      for (let i = 0; i < this.count; i++) {
        const { y, z, angle } = shoePose(i * pitch + t.distance, this.length, this.radius);
        const a = i * 16,
          c = Math.cos(angle),
          s = Math.sin(angle),
          m = t.matrices;
        m[a] = 1;
        m[a + 5] = c;
        m[a + 6] = s;
        m[a + 9] = -s;
        m[a + 10] = c;
        m[a + 12] = t.x;
        m[a + 13] = y + 0.055;
        m[a + 14] = z;
        m[a + 15] = 1;
      }
      if (t.mesh.hasThinInstances) t.mesh.thinInstanceBufferUpdated('matrix');
    }
  }
}
