import {
  Color3,
  DynamicTexture,
  Mesh,
  MeshBuilder,
  type Scene,
  type ShadowGenerator,
  StandardMaterial,
  TransformNode,
  VertexData,
} from '@babylonjs/core';
import { SoilGrid } from './soilGrid';
import { LoadSurface } from './soilSurface';
import { EquipmentFinish } from './equipmentFinish';
import type { LeverAxes } from '../../core/input/levers';
import { DEG } from '../../core/sim/math';
import { BUCKET_PROFILE } from '../../equipment/excavator/bucketProfile';
import type { ExcavatorSim } from '../../equipment/excavator/excavatorSim';
import type { ExcavatorSpec } from '../../equipment/excavator/params';

function material(scene: Scene, name: string, r: number, g: number, b: number, alpha = 1): StandardMaterial {
  const m = new StandardMaterial(name, scene);
  m.diffuseColor = new Color3(r, g, b);
  m.specularColor = new Color3(0.12, 0.12, 0.12);
  m.alpha = alpha;
  return m;
}

/** 운전실 조종 장치를 움직이는 데 필요한 값 */
export interface CabControls {
  levers: LeverAxes;
  locked: boolean;
  rpm: number;
  engineOn?: boolean;
}

/** 운전석 화면에서 이름표를 붙일 조종 장치 */
export type CabPart = 'joyL' | 'joyR' | 'travel' | 'lock' | 'dial';

/**
 * 버킷 판정과 동일한 관절 좌표를 쓰는 궤도식 굴착기.
 * 좌표: 상부 선회체 기준으로 +Z가 앞, +Y가 위, +X가 오른쪽이다.
 * 작업 장치의 위치와 각도는 시뮬레이션의 자세 값을 그대로 쓴다.
 */
export class ExcavatorView {
  private readonly paint: StandardMaterial;

  setPaint(hex: string): void {
    this.paint.diffuseColor = Color3.FromHexString(hex);
  }

  readonly chassis: TransformNode;
  readonly upper: TransformNode;
  private readonly boomNode: TransformNode;
  private readonly armNode: TransformNode;
  private readonly bucketNode: TransformNode;
  private readonly finish: EquipmentFinish;
  private readonly sleeves = new Map<Mesh, Mesh>();
  private readonly leftCyl: Mesh;
  private readonly boomCyl: Mesh;
  private readonly armCyl: Mesh;
  private readonly bucketCyl: Mesh;
  private readonly soil: LoadSurface;
  /** 배기관 끝 (배기가스가 나오는 자리) */
  exhaust!: Mesh;
  private beacon!: StandardMaterial;
  // 운전실 조종 장치
  private joyL!: TransformNode;
  private joyR!: TransformNode;
  private travelL!: TransformNode;
  private travelR!: TransformNode;
  private lockLever!: TransformNode;
  private display!: DynamicTexture;
  private lastDisplay = '';
  private dial!: Mesh;
  private lockKnob!: Mesh;
  private gripOn!: StandardMaterial;
  private gripOff!: StandardMaterial;
  private lockRed!: StandardMaterial;
  private lockGreen!: StandardMaterial;
  private readonly grips: Record<string, Mesh> = {};
  /** 이름표를 붙일 위치 */
  readonly anchors = {} as Record<CabPart, TransformNode>;

  constructor(
    scene: Scene,
    private readonly spec: ExcavatorSpec,
    shadows: ShadowGenerator,
  ) {
    const yellow = material(scene, 'yellow', 0.93, 0.66, 0.08);
    // 도장한 철판: 햇빛을 받으면 번들거린다
    this.paint = yellow;
    yellow.specularColor = new Color3(0.55, 0.5, 0.38);
    yellow.specularPower = 38;
    const dark = material(scene, 'dark', 0.14, 0.14, 0.15);
    const steel = material(scene, 'steel', 0.33, 0.34, 0.36);
    const rod = material(scene, 'rod', 0.78, 0.8, 0.82);
    rod.specularColor = new Color3(0.9, 0.9, 0.9);
    rod.specularPower = 90;
    const glass = material(scene, 'glass', 0.16, 0.32, 0.39, 0.32);
    glass.specularColor = new Color3(1, 1, 1);
    glass.specularPower = 180;
    const cast = (m: Mesh) => {
      if (m.material !== glass) shadows.addShadowCaster(m);
      m.receiveShadows = true;
      m.isPickable = false;
      return m;
    };
    const box = (
      name: string,
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number,
      mat: StandardMaterial,
      parent: TransformNode,
    ) => {
      const m = MeshBuilder.CreateBox(name, { width: w, height: h, depth: d }, scene);
      m.position.set(x, y, z);
      m.material = mat;
      m.parent = parent;
      return cast(m);
    };

    // 하부 주행체
    this.chassis = new TransformNode('chassis', scene);
    box('carBody', spec.trackGauge - 0.5, 0.4, 2.0, 0, 0.6, 0, steel, this.chassis);
    // 상부 선회체
    this.upper = new TransformNode('upper', scene);
    this.upper.parent = this.chassis;
    box('deck', 2.4, 0.15, 3.65, 0, 0.93, -0.58, steel, this.upper);
    box('tank', 0.62, 0.6, 1.35, 0.89, 1.3, 0.52, yellow, this.upper);
    // 운전실: 왼쪽 앞. 유리는 반투명, 네 귀퉁이에 기둥
    const cabX = -0.72;
    const cabZ = 0.55;
    const cab = box('cab', 0.95, 1.6, 1.4, cabX, 1.8, cabZ, glass, this.upper);
    cab.visibility = 1;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        box('pillar', 0.05, 1.6, 0.05, cabX + sx * 0.44, 1.8, cabZ + sz * 0.67, dark, this.upper);
      }
    }
    box('cabRoof', 1.0, 0.06, 1.45, cabX, 2.62, cabZ, dark, this.upper);
    box('cabBase', 0.95, 0.25, 1.4, cabX, 1.075, cabZ, yellow, this.upper);
    this.buildCabInterior(scene, cabX, steel, dark);

    // ── 세부: 둥근 궤도 끝, 배기관, 경광등, 작업등, 거울, 난간, 뒤쪽 경고 줄무늬 ──
    this.exhaust = MeshBuilder.CreateCylinder('exhaust', { height: 0.8, diameter: 0.15, tessellation: 10 }, scene);
    this.exhaust.position.set(0.85, 2.5, -1.9);
    this.exhaust.material = dark;
    const outlet = MeshBuilder.CreateCylinder('outlet', { height: 0.018, diameter: 0.114, tessellation: 20 }, scene);
    outlet.parent = this.exhaust;
    outlet.position.y = 0.4;
    outlet.material = material(scene, 'carbon', 0.018, 0.017, 0.017);
    this.exhaust.parent = this.upper;
    cast(this.exhaust);
    const glow = material(scene, 'workLight', 1, 0.97, 0.85);
    glow.emissiveColor = new Color3(1, 0.95, 0.8);
    box('lightL', 0.2, 0.12, 0.08, cabX - 0.3, 2.72, cabZ + 0.72, glow, this.upper);
    box('lightR', 0.2, 0.12, 0.08, cabX + 0.3, 2.72, cabZ + 0.72, glow, this.upper);
    this.beacon = material(scene, 'beacon', 1, 0.5, 0.05);
    const beacon = MeshBuilder.CreateCylinder('beacon', { height: 0.16, diameter: 0.16, tessellation: 10 }, scene);
    beacon.position.set(cabX + 0.25, 2.73, cabZ - 0.5);
    beacon.material = this.beacon;
    beacon.parent = this.upper;
    beacon.isPickable = false;
    box('mirrorL', 0.04, 0.3, 0.18, cabX - 0.6, 2.2, cabZ + 0.75, dark, this.upper);
    box('mirrorR', 0.04, 0.3, 0.18, 1.25, 2.0, 0.9, dark, this.upper);
    box('rail1', 0.04, 0.04, 2.1, 1.12, 2.5, -1.28, steel, this.upper);
    box('rail2', 0.04, 0.42, 0.04, 1.12, 2.3, -0.3, steel, this.upper);
    box('rail3', 0.04, 0.42, 0.04, 1.12, 2.3, -2.3, steel, this.upper);
    box('step', 0.3, 0.06, 0.9, cabX - 0.6, 0.95, cabZ, steel, this.upper);
    const stripeTex = new DynamicTexture('stripeTex', { width: 256, height: 64 }, scene, true);
    const sctx = stripeTex.getContext();
    sctx.fillStyle = '#f2b200';
    sctx.fillRect(0, 0, 256, 64);
    sctx.fillStyle = '#151515';
    for (let i = -2; i < 9; i++) {
      sctx.beginPath();
      sctx.moveTo(i * 32, 64);
      sctx.lineTo(i * 32 + 16, 64);
      sctx.lineTo(i * 32 + 48, 0);
      sctx.lineTo(i * 32 + 32, 0);
      sctx.fill();
    }
    stripeTex.update();
    const stripe = material(scene, 'stripe', 1, 1, 1);
    stripe.diffuseTexture = stripeTex;
    box('stripe', 1.18, 0.105, 0.012, 0, 1.235, -2.835, stripe, this.upper);
    box('boomLight', 0.18, 0.1, 0.1, 0, 0.28, spec.boomLen * 0.45, glow, this.boomNodeEarly(scene));

    // 붐
    this.boomNode = this.earlyBoom!;
    this.boomNode.parent = this.upper;

    this.armNode = new TransformNode('armNode', scene);
    this.armNode.parent = this.upper;

    // 버킷
    this.bucketNode = new TransformNode('bucketNode', scene);
    this.bucketNode.parent = this.upper;
    const bucketMat = material(scene, 'bucket', 0.34, 0.32, 0.29);
    bucketMat.backFaceCulling = false;
    bucketMat.twoSidedLighting = true;
    const bucket = this.buildBucket(scene);
    bucket.material = bucketMat;
    bucket.parent = this.bucketNode;
    cast(bucket);
    this.finish = new EquipmentFinish(
      scene,
      shadows,
      spec,
      this.chassis,
      this.upper,
      this.boomNode,
      this.armNode,
      this.bucketNode,
      yellow,
      dark,
      steel,
      rod,
    );

    const width = spec.bucketWidth - 0.012;
    this.soil = new LoadSurface(scene, new SoilGrid(40, 100, width, spec.bucketLen, true), shadows);
    this.soil.surface.mesh.parent = this.bucketNode;
    this.soil.surface.mesh.position.x = -width / 2;

    // 유압 실린더
    const strut = (name: string, dia: number) => {
      const m = MeshBuilder.CreateCylinder(name, { height: 1, diameter: dia, tessellation: 10 }, scene);
      m.material = rod;
      m.parent = this.upper;
      const sleeve = MeshBuilder.CreateCylinder(name + 'Barrel', { height: 1, diameter: dia * 1.68, tessellation: 20 }, scene);
      sleeve.material = dark;
      sleeve.parent = this.upper;
      this.sleeves.set(m, cast(sleeve));
      return cast(m);
    };
    this.boomCyl = strut('boomCyl', 0.11);
    this.leftCyl = strut('leftCyl', 0.11);
    this.armCyl = strut('armCyl', 0.114);
    this.bucketCyl = strut('bucketCyl', 0.092);
  }

  /**
   * 운전실 안: 좌석, 좌·우 조종 레버, 주행 레버와 페달, 안전레버, 계기판과 엔진 다이얼.
   * 크롤러 굴착기에는 자동차 같은 가속 페달이 없다. 엔진 회전은 다이얼로 맞춰 두고,
   * 발 페달은 주행 레버와 한 몸으로 움직이는 주행 페달이다.
   */
  private buildCabInterior(scene: Scene, cabX: number, steel: StandardMaterial, dark: StandardMaterial): void {
    const consoleMat = material(scene, 'console', 0.2, 0.21, 0.23);
    const seatMat = material(scene, 'seat', 0.12, 0.13, 0.16);
    this.gripOff = material(scene, 'grip', 0.06, 0.06, 0.07);
    this.gripOn = material(scene, 'gripOn', 1.0, 0.77, 0.19);
    this.gripOn.emissiveColor = new Color3(0.55, 0.4, 0.06);
    this.lockRed = material(scene, 'lockRed', 0.9, 0.16, 0.12);
    this.lockRed.emissiveColor = new Color3(0.4, 0.05, 0.04);
    this.lockGreen = material(scene, 'lockGreen', 0.2, 0.85, 0.4);
    this.lockGreen.emissiveColor = new Color3(0.05, 0.35, 0.12);
    const screenMat = material(scene, 'screen', 0.1, 0.2, 0.3);
    screenMat.emissiveColor = new Color3(0.08, 0.22, 0.32);
    const white = material(scene, 'pointer', 0.95, 0.95, 0.95);
    white.emissiveColor = new Color3(0.6, 0.6, 0.6);

    const part = (
      name: string,
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number,
      mat: StandardMaterial,
      parent: TransformNode,
    ) => {
      const m = MeshBuilder.CreateBox(name, { width: w, height: h, depth: d }, scene);
      m.position.set(x, y, z);
      m.material = mat;
      m.parent = parent;
      m.isPickable = false;
      return m;
    };
    const cyl = (name: string, h: number, dTop: number, dBottom: number, mat: StandardMaterial, parent: TransformNode) => {
      const m = MeshBuilder.CreateCylinder(name, { height: h, diameterTop: dTop, diameterBottom: dBottom, tessellation: 12 }, scene);
      m.material = mat;
      m.parent = parent;
      m.isPickable = false;
      return m;
    };
    const satin = material(scene, 'satinTrim', 0.46, 0.49, 0.49);
    satin.specularColor.set(0.52, 0.54, 0.56);
    const rubber = material(scene, 'moldedRubber', 0.13, 0.14, 0.15);
    rubber.specularColor.set(0.21, 0.22, 0.23);
    rubber.emissiveColor.set(0.038, 0.042, 0.046);
    const amber = material(scene, 'rockerAmber', 0.98, 0.53, 0.075);
    amber.emissiveColor.set(0.32, 0.12, 0.01);
    const lining = material(scene, 'headliner', 0.36, 0.37, 0.35);
    const fabric = new DynamicTexture('woven', 128, scene, true);
    const cloth = fabric.getContext();
    cloth.fillStyle = '#65747b';
    cloth.fillRect(0, 0, 128, 128);
    for (let j = 0; j < 64; j++)
      for (let i = 0; i < 32; i++) {
        cloth.fillStyle = (j + i) % 3 ? '#a4b0b4' : '#829198';
        cloth.fillRect(i * 4 + (j % 2) * 2, j * 2, 2, 1);
      }
    fabric.update();
    seatMat.diffuseTexture = fabric;
    seatMat.diffuseColor.set(0.59, 0.62, 0.66);
    const cap = (name: string, d: number, h: number, z: number, y: number, m: StandardMaterial, parent: TransformNode) => {
      const c = MeshBuilder.CreateSphere(name, { diameterX: d, diameterY: h, diameterZ: d, segments: 10 }, scene);
      c.material = m;
      c.parent = parent;
      c.position.set(0, y, z);
      c.isPickable = false;
      return c;
    };
    /** 밑동을 축으로 기울어지는 레버: 막대 + 손잡이 */
    const lever = (name: string, x: number, y: number, z: number, rodLen: number, rodDia: number, gripDia: number) => {
      const node = new TransformNode(name, scene);
      node.parent = this.upper;
      node.position.set(x, y, z);
      const rod = cyl(`${name}Rod`, rodLen, rodDia, rodDia, steel, node);
      rod.position.y = rodLen / 2;
      const grip = cyl(`${name}Grip`, 0.12, gripDia, gripDia * 0.85, this.gripOff, node);
      grip.position.y = rodLen + 0.04;
      const joystick = name.startsWith('joy');
      const collar = cyl('gripFerrule', 0.024, gripDia * 0.84, gripDia * 0.63, satin, node);
      collar.position.y = rodLen - 0.021;
      for (let i = 0; i < 3; i++) {
        const ring = cyl('fingerRest', 0.007, gripDia * (0.95 + 0.035 * i), gripDia * 0.95, rubber, node);
        ring.position.y = rodLen + i * 0.019;
      }
      const top = cap('leverCap', gripDia * (joystick ? 1.34 : 1.02), joystick ? 0.09 : 0.039, 0, rodLen + 0.094, rubber, node);
      if (joystick) {
        top.scaling.z = 1.13;
        const button = cyl('thumbSwitch', 0.012, 0.026, 0.028, name === 'joyL' ? amber : this.lockRed, node);
        button.position.set(name === 'joyL' ? 0.011 : -0.011, rodLen + 0.11, -0.043);
        button.rotation.x = -1.09;
        const rocker = part('rocker', 0.024, 0.019, 0.022, name === 'joyL' ? -0.019 : 0.019, rodLen + 0.102, -0.036, satin, node);
        rocker.rotation.x = -0.41;
        part('trigger', 0.025, 0.047, 0.018, 0, rodLen + 0.058, 0.032, rubber, node).rotation.x = 0.22;
      }
      this.grips[name] = grip;
      return node;
    };

    const floorY = 1.2;
    part('cabFloor', 0.9, 0.04, 1.36, cabX, floorY, 0.55, dark, this.upper);
    part('seat', 0.5, 0.12, 0.5, cabX, 1.6, 0.25, seatMat, this.upper);
    part('seatBack', 0.5, 0.62, 0.1, cabX, 1.95, -0.02, seatMat, this.upper);

    part('ceiling', 0.86, 0.037, 1.21, cabX, 2.526, 0.55, lining, this.upper);
    part('visor', 0.74, 0.076, 0.04, cabX, 2.475, 1.163, rubber, this.upper).rotation.x = -0.19;
    part('headrest', 0.32, 0.17, 0.116, cabX, 2.33, -0.013, seatMat, this.upper);
    part('seatMount', 0.38, 0.32, 0.37, cabX, 1.38, 0.21, dark, this.upper);
    for (let i = 0; i < 5; i++) {
      part('paddedBack', 0.356, 0.08, 0.063, cabX, 1.77 + i * 0.094, 0.043, seatMat, this.upper);
      part('suspension', 0.413, 0.023, 0.38, cabX, 1.26 + i * 0.056, 0.21, rubber, this.upper);
    }
    for (const side of [-1, 1]) {
      part('bolster', 0.066, 0.56, 0.12, cabX + 0.211 * side, 1.94, 0.031, seatMat, this.upper);
      part('welt', 0.005, 0.54, 0.008, cabX + 0.19 * side, 1.94, 0.093, lining, this.upper);
      part('armrest', 0.118, 0.073, 0.32, cabX + 0.314 * side, 1.693, 0.525, rubber, this.upper);
      part('seal', 0.024, 1.07, 0.032, cabX + 0.414 * side, 1.986, 1.19, rubber, this.upper);
      part('trim', 0.038, 1.01, 0.037, cabX + 0.443 * side, 1.994, 1.175, lining, this.upper);
      for (const y of [1.71, 2.19, 2.43]) {
        const screw = cyl('countersunk', 0.006, 0.013, 0.013, satin, this.upper);
        screw.position.set(cabX + 0.444 * side, y, 1.154);
        screw.rotation.x = Math.PI / 2;
      }
    }
    const warning = new DynamicTexture('pillarLabel', { width: 128, height: 512 }, scene, true);
    const decal = warning.getContext() as CanvasRenderingContext2D;
    decal.fillStyle = '#d3d0bc';
    decal.fillRect(0, 0, 128, 512);
    for (let j = 0; j < 2; j++) {
      const y = j * 254;
      decal.fillStyle = '#e6a024';
      decal.fillRect(0, y, 128, 48);
      decal.fillStyle = '#131717';
      decal.font = 'bold 34px Arial';
      decal.fillText(j ? 'ISO' : '주의', 22, y + 36);
      decal.beginPath();
      decal.moveTo(64, y + 60);
      decal.lineTo(16, y + 142);
      decal.lineTo(112, y + 142);
      decal.fill();
      decal.fillStyle = '#fff7df';
      decal.font = 'bold 62px Arial';
      decal.fillText('!', 54, y + 134);
      decal.fillStyle = '#343935';
      for (let k = 0; k < 6; k++) decal.fillRect(11, y + 153 + k * 14, k === 5 ? 77 : 105, 6);
    }
    warning.update();
    const sticker = material(scene, 'warning', 1, 1, 1);
    sticker.diffuseTexture = warning;
    sticker.emissiveColor.set(0.23, 0.23, 0.23);
    const placard = MeshBuilder.CreatePlane('label', { width: 0.034, height: 0.139 }, scene);
    placard.position.set(cabX - 0.443, 2.056, 1.154);
    placard.material = sticker;
    placard.parent = this.upper;
    placard.isPickable = false;
    // 좌·우 조종대와 조종 레버
    const consoleTop = 1.62;
    for (const side of [-1, 1]) {
      part('console', 0.16, consoleTop - floorY, 0.62, cabX + side * 0.27, (consoleTop + floorY) / 2, 0.72, consoleMat, this.upper);
      const boot = cyl('boot', 0.07, 0.045, 0.11, dark, this.upper);
      for (let j = 0; j < 5; j++) {
        const r = 0.126 - j * 0.014;
        const pleat = cyl('gaiter', 0.012, r, r - 0.01, rubber, this.upper);
        pleat.position.set(cabX + side * 0.25, consoleTop + 0.012 + j * 0.014, 0.98);
      }
      boot.position.set(cabX + side * 0.25, consoleTop + 0.035, 0.98);
    }
    this.joyL = lever('joyL', cabX - 0.25, consoleTop + 0.03, 0.98, 0.2, 0.03, 0.062);
    this.joyR = lever('joyR', cabX + 0.25, consoleTop + 0.03, 0.98, 0.2, 0.03, 0.062);

    // 주행 레버와 페달 (좌·우 궤도). 레버와 페달은 한 몸으로 움직인다
    this.travelL = lever('travelL', cabX - 0.085, floorY + 0.02, 1.08, 0.56, 0.026, 0.046);
    this.travelR = lever('travelR', cabX + 0.085, floorY + 0.02, 1.08, 0.56, 0.026, 0.046);
    for (const [node, side] of [
      [this.travelL, -1],
      [this.travelR, 1],
    ] as const) {
      const pedal = part('pedal', 0.12, 0.02, 0.22, side * 0.07, 0.1, 0.0, steel, node);
      pedal.rotation.x = -0.6;
      for (let j = -3; j <= 3; j++) part('tread', 0.103, 0.009, 0.016, 0, 0.012, j * 0.028, rubber, pedal);
    }
    const mid = new TransformNode('travelMid', scene);
    mid.parent = this.upper;
    mid.position.set(cabX, floorY + 0.66, 1.08);

    // 안전레버: 세워져 있으면 잠김(빨강), 앞으로 눕히면 해제(초록)
    this.lockLever = new TransformNode('lockLever', scene);
    this.lockLever.parent = this.upper;
    this.lockLever.position.set(cabX - 0.38, consoleTop - 0.04, 1.0);
    const lockRod = cyl('lockRod', 0.2, 0.024, 0.024, steel, this.lockLever);
    lockRod.position.y = 0.1;
    this.lockKnob = MeshBuilder.CreateSphere('lockKnob', { diameter: 0.07, segments: 10 }, scene);
    this.lockKnob.position.y = 0.22;
    this.lockKnob.parent = this.lockLever;
    this.lockKnob.isPickable = false;

    // 오른쪽 앞 계기판: 화면과 엔진 다이얼
    const panel = new TransformNode('panel', scene);
    panel.parent = this.upper;
    panel.position.set(cabX + 0.344, 1.933, 1.091);
    panel.rotation.x = -0.9;
    part('panelBody', 0.2, 0.02, 0.28, 0, 0, 0, consoleMat, panel);
    part('mount', 0.064, 0.21, 0.048, cabX + 0.37, 1.727, 1.135, dark, this.upper);
    part('visorLip', 0.205, 0.032, 0.012, 0, 0.015, 0.137, rubber, panel);
    part('bezel', 0.183, 0.004, 0.125, 0, 0.011, 0.063, dark, panel);
    for (const side of [-1, 1]) {
      part('panelTrim', 0.007, 0.019, 0.273, side * 0.096, 0.007, 0, satin, panel);
      for (let i = 0; i < 3; i++)
        part('keyLED', 0.014, 0.003, 0.005, side * 0.071, 0.019, -0.036 - i * 0.035, i === 0 ? amber : lining, panel);
    }
    const bezel = cyl('dialTrim', 0.009, 0.087, 0.093, satin, panel);
    bezel.position.set(0, 0.012, -0.075);
    for (let i = 0; i < 10; i++) {
      const a = (-135 + i * 30) * DEG;
      part(
        'dialTick',
        0.003,
        0.003,
        0.009,
        0.05 * Math.sin(a),
        0.012,
        -0.075 + 0.05 * Math.cos(a),
        i > 7 ? amber : white,
        panel,
      ).rotation.y = a;
    }
    this.display = new DynamicTexture('instrumentLCD', { width: 384, height: 256 }, scene, false);
    screenMat.disableLighting = true;
    screenMat.diffuseColor = screenMat.emissiveColor = Color3.Black();
    screenMat.emissiveTexture = this.display;
    const lcd = MeshBuilder.CreatePlane('monitor', { width: 0.17, height: 0.115 }, scene);
    lcd.rotation.x = Math.PI / 2;
    lcd.position.set(0, 0.014, 0.063);
    lcd.material = screenMat;
    lcd.parent = panel;
    lcd.isPickable = false;
    for (const side of [-1, 1])
      for (let i = 0; i < 3; i++) part('panelKey', 0.026, 0.01, 0.024, side * 0.071, 0.013, -0.036 - i * 0.035, dark, panel);
    this.dial = cyl('dial', 0.025, 0.075, 0.075, dark, panel);
    this.dial.position.set(0, 0.022, -0.075);
    part('dialPointer', 0.01, 0.008, 0.034, 0, 0.016, 0.016, white, this.dial);

    this.anchors.joyL = this.grips.joyL;
    this.anchors.joyR = this.grips.joyR;
    this.anchors.travel = mid;
    this.anchors.lock = this.lockKnob;
    this.anchors.dial = this.dial;
  }

  /** 레버 기울기, 안전레버, 엔진 다이얼을 운전실 조종 장치에 반영한다 */
  private syncControls(c: CabControls): void {
    const status = [c.engineOn, c.locked, c.rpm].join('/');
    if (this.lastDisplay !== status) {
      this.lastDisplay = status;
      const ctx = this.display.getContext() as CanvasRenderingContext2D;
      ctx.fillStyle = '#0b161c';
      ctx.fillRect(0, 0, 384, 256);
      if (c.engineOn) {
        ctx.fillStyle = '#21343c';
        ctx.fillRect(0, 0, 384, 55);
        ctx.fillStyle = '#d9f1f7';
        ctx.font = 'bold 32px Arial';
        ctx.fillText('FX 140', 18, 40);
        ctx.fillStyle = c.locked ? '#ffb84d' : '#77efb2';
        ctx.fillText(c.locked ? 'LOCK' : 'READY', 235, 40);
        ctx.lineWidth = 17;
        for (let i = 0; i < 10; i++) {
          const a = 2.48 + i * 0.44;
          ctx.strokeStyle = i < c.rpm ? (i > 7 ? '#ffa83b' : '#60d3da') : '#364a55';
          ctx.beginPath();
          ctx.arc(112, 164, 82, a, a + 0.377);
          ctx.stroke();
        }
        ctx.fillStyle = '#f6fafb';
        ctx.font = 'bold 72px Arial';
        ctx.textAlign = 'center';
        ctx.fillText(String(c.rpm), 112, 183);
        ctx.font = 'bold 24px Arial';
        ctx.fillText('DIAL', 112, 226);
        ctx.textAlign = 'left';
        ctx.fillStyle = '#89a5b6';
        ctx.fillText('ENGINE', 232, 102);
        ctx.fillText('HYD', 232, 178);
        ctx.fillStyle = '#83edb8';
        ctx.font = 'bold 32px Arial';
        ctx.fillText('ON', 232, 139);
        ctx.fillStyle = c.locked ? '#ffb84d' : '#83edb8';
        ctx.fillText(c.locked ? 'OFF' : 'ON', 232, 215);
      }
      this.display.update();
    }
    const tilt = 0.32;
    const set = (node: TransformNode, name: string, x: number, y: number) => {
      node.rotation.x = y * tilt;
      node.rotation.z = -x * tilt;
      this.grips[name].material = Math.abs(x) > 0.05 || Math.abs(y) > 0.05 ? this.gripOn : this.gripOff;
    };
    set(this.joyL, 'joyL', c.levers.lx, c.levers.ly);
    set(this.joyR, 'joyR', c.levers.rx, c.levers.ry);
    set(this.travelL, 'travelL', 0, c.levers.tl * 0.8);
    set(this.travelR, 'travelR', 0, c.levers.tr * 0.8);
    this.lockLever.rotation.x = c.locked ? -0.45 : 1.05;
    this.lockKnob.material = c.locked ? this.lockRed : this.lockGreen;
    this.dial.rotation.y = (-135 + ((c.rpm - 1) / 9) * 270) * DEG;
  }

  private earlyBoom: TransformNode | null = null;

  /** 붐 마디는 붐에 다는 작업등 때문에 조금 먼저 만든다 */
  private boomNodeEarly(scene: Scene): TransformNode {
    this.earlyBoom = new TransformNode('boomNode', scene);
    return this.earlyBoom;
  }

  /** 버킷 옆모습을 폭 방향으로 늘려 만든 껍데기. 지형을 깎는 윤곽과 같은 데이터다. */
  private buildBucket(scene: Scene): Mesh {
    const L = this.spec.bucketLen;
    const hw = this.spec.bucketWidth / 2;
    const pos: number[] = [];
    const idx: number[] = [];
    const np = BUCKET_PROFILE.length;
    // 바닥판
    for (const [c, n] of BUCKET_PROFILE) {
      pos.push(-hw, n * L, c * L, hw, n * L, c * L);
    }
    for (let i = 0; i < np - 1; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    // 양쪽 옆판 (핀을 기준으로 부채꼴)
    for (const x of [-hw, hw]) {
      const base = pos.length / 3;
      for (const [c, n] of BUCKET_PROFILE) pos.push(x, n * L, c * L);
      const pivot = base + np - 1;
      for (let i = 0; i < np - 2; i++) idx.push(pivot, base + i, base + i + 1);
    }
    const normals: number[] = [];
    VertexData.ComputeNormals(pos, idx, normals);
    const vd = new VertexData();
    vd.positions = pos;
    vd.indices = idx;
    vd.normals = normals;
    const mesh = new Mesh('bucket', scene);
    vd.applyToMesh(mesh);
    mesh.convertToFlatShadedMesh();
    return mesh;
  }

  /** (r0,y0) → (r1,y1)을 잇는 실린더를 놓는다. r은 앞 방향(+Z)이다. */
  private placeStrut(m: Mesh, x: number, r0: number, y0: number, r1: number, y1: number): void {
    const dr = r1 - r0;
    const dy = y1 - y0;
    m.position.set(x, (y0 + y1) / 2, (r0 + r1) / 2);
    m.scaling.y = Math.hypot(dr, dy);
    m.rotation.x = Math.PI / 2 - Math.atan2(dy, dr);
    const sleeve = this.sleeves.get(m)!;
    const length = Math.min(m.scaling.y * 0.92, m === this.bucketCyl ? 0.77 : m === this.armCyl ? 1.46 : 1.65);
    const u = length / (2 * m.scaling.y);
    sleeve.scaling.y = length;
    sleeve.rotation.x = m.rotation.x;
    sleeve.position.set(x, y0 + dy * u, r0 + dr * u);
  }

  sync(sim: ExcavatorSim, controls?: CabControls): void {
    if (controls) {
      this.syncControls(controls);
      // 시동이 걸려 있으면 경광등이 깜빡인다
      const blink = controls.engineOn && Math.floor(sim.tick / 20) % 2 === 0 ? 1 : 0.08;
      this.beacon.emissiveColor.set(blink, blink * 0.45, 0);
    }
    const sp = this.spec;
    const p = sim.pose();
    const x = sp.latOffset;
    this.finish.sync(sim.time, sim.trackL, sim.trackR);
    this.chassis.position.set(sim.x, sim.y, sim.z);
    this.chassis.rotation.y = sim.heading;
    // 경사진 현장에서는 차체를 지형에 맞춰 기울여 보여 준다 (계산에는 넣지 않고 보이는 것만)
    if (sim.site.shape) {
      const fx = Math.sin(sim.heading);
      const fz = Math.cos(sim.heading);
      const t = sim.terrain;
      const hf = t.heightAt(sim.x + fx * 1.6, sim.z + fz * 1.6);
      const hb = t.heightAt(sim.x - fx * 1.6, sim.z - fz * 1.6);
      const hr = t.heightAt(sim.x + fz * 1.1, sim.z - fx * 1.1);
      const hl = t.heightAt(sim.x - fz * 1.1, sim.z + fx * 1.1);
      this.chassis.rotation.x = -Math.atan2(hf - hb, 3.2);
      this.chassis.rotation.z = Math.atan2(hr - hl, 2.2);
    } else {
      this.chassis.rotation.x = 0;
      this.chassis.rotation.z = 0;
    }
    this.upper.rotation.y = sim.swing;

    this.boomNode.position.set(x, p.pivotY, p.pivotR);
    this.boomNode.rotation.x = -p.a1;
    this.armNode.position.set(x, p.elbowY, p.elbowR);
    this.armNode.rotation.x = -p.a2;
    this.bucketNode.position.set(x, p.wristY, p.wristR);
    this.bucketNode.rotation.x = -p.a3;
    this.soil.sync(sim.load, p.a3);

    const dir = (a: number, len: number): [number, number] => [Math.cos(a) * len, Math.sin(a) * len];

    // 붐 실린더: 차체 앞 아래 ↔ 붐 중간
    const [bbR, bbY] = dir(-sp.boom.phiC, sp.boom.b);
    const [baR, baY] = dir(p.a1, sp.boom.a);
    for (const [cylinder, side] of [
      [this.boomCyl, 1],
      [this.leftCyl, -1],
    ] as const) {
      this.placeStrut(
        cylinder,
        x + side * 0.326,
        p.pivotR + bbR,
        p.pivotY + bbY,
        p.pivotR + baR - Math.sin(p.a1) * 0.43,
        p.pivotY + baY + Math.cos(p.a1) * 0.43,
      );
    }

    // 암 실린더: 붐 위쪽 ↔ 암 꼬리. 붐 윗면으로 살짝 띄운다
    const [abR, abY] = dir(p.a1 + Math.PI, sp.arm.a);
    const [aaR, aaY] = dir(p.a2 + Math.PI - sp.arm.phiC, sp.arm.b);
    this.placeStrut(
      this.armCyl,
      x,
      p.elbowR + abR - Math.sin(p.a1) * 0.94,
      p.elbowY + abY + Math.cos(p.a1) * 0.94,
      p.elbowR + aaR,
      p.elbowY + aaY,
    );

    // 버킷 실린더: 암 바깥쪽 ↔ 버킷 링크
    const outR = -Math.sin(p.a2) * 0.27;
    const outY = Math.cos(p.a2) * 0.27;
    const [kbR, kbY] = dir(p.a2 + Math.PI, sp.bucket.a);
    const [kaR, kaY] = dir(p.a3 + Math.PI / 2, 0.39);
    this.placeStrut(
      this.bucketCyl,
      x,
      p.wristR + kbR + outR,
      p.wristY + kbY + outY,
      p.wristR + kaR + Math.cos(p.a3) * 0.12,
      p.wristY + kaY + Math.sin(p.a3) * 0.12,
    );
  }
}
