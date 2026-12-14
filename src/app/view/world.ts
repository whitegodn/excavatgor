import {
  ArcRotateCamera,
  Color3,
  Color4,
  DirectionalLight,
  DynamicTexture,
  Engine,
  FreeCamera,
  Mesh,
  VertexData,
  HemisphericLight,
  Matrix,
  MeshBuilder,
  ParticleSystem,
  Scene,
  ShadowGenerator,
  StandardMaterial,
  Vector2,
  Vector3,
} from '@babylonjs/core';
import type { Marker } from '../../curriculum/task';
import type { ExcavatorSim } from '../../equipment/excavator/excavatorSim';
import { type Site, type Zone, zoneAt } from '../../sites/site';
import { photoMaterial, planarUV } from './assets';
import { Atmosphere, HORIZON, type Quality, QUALITY_NAMES } from './atmosphere';
import { type CabControls, type CabPart, ExcavatorView } from './excavatorView';
import { buildScenery } from './scenery';
import { GROUND_LOOK, GROUND_SUN, GROUND_TINT, TerrainView } from './terrainView';

import { LoadSurface, SOIL_LAYER } from './soilSurface';
import { SoilGrid } from './soilGrid';
import { SoilFlow } from './soilFlow';
import { TRUCK_FLOOR } from './soilTimeline';

export type CameraMode = 'cab' | 'ext';

/** 화면에 보이는 모든 것: 조명, 지형, 굴착기, 구역 표시, 카메라. */
export class World {
  readonly engine: Engine;
  readonly scene: Scene;
  cameraMode: CameraMode = 'ext';
  private readonly sun: DirectionalLight;
  private readonly outer: Mesh;
  private terrainView: TerrainView;
  private readonly dropMarker: Mesh;
  private readonly dropMat: StandardMaterial;
  private readonly excavatorView: ExcavatorView;
  private readonly cabCam: FreeCamera;
  private lastHeading = 0;
  private readonly extCam: ArcRotateCamera;
  private readonly dust: ParticleSystem;
  private readonly flow: SoilFlow;
  private markerMeshes: Mesh[] = [];
  private atmosphere!: Atmosphere;
  private smoke!: ParticleSystem;
  private digDust!: ParticleSystem;
  private trackDust!: ParticleSystem;
  private readonly digEmitter = new Vector3();
  private readonly trackEmitter = new Vector3();
  private truckSoil: LoadSurface | null = null;
  /** 지금 현장의 처음 지면 높이 (배경을 땅에 맞춰 놓는 데 쓴다) */
  private groundAt: (x: number, z: number) => number = () => 0;
  private markerKey = '';
  private markerMats: Record<string, StandardMaterial> | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    sim: ExcavatorSim,
    private site: Site,
  ) {
    this.engine = new Engine(canvas, true, { stencil: false, preserveDrawingBuffer: false });
    const scene = new Scene(this.engine);
    this.scene = scene;
    const sky = HORIZON;
    scene.clearColor = new Color4(sky.r, sky.g, sky.b, 1);
    scene.fogMode = Scene.FOGMODE_LINEAR;
    scene.fogColor = sky;
    scene.fogStart = 32;
    scene.fogEnd = 245;

    const hemi = new HemisphericLight('hemi', new Vector3(0.2, 1, 0.1), scene);
    // 두 조명의 합이 1을 넘으면 색이 하얗게 날아가고 그림자가 안 보인다
    hemi.intensity = 0.59;
    hemi.groundColor = new Color3(0.61, 0.57, 0.54);
    // 밝은 운전석과 달리 흙바닥의 간접광은 낮춰 수직 물체의 그림자를 살린다.
    hemi.excludeWithLayerMask = SOIL_LAYER;
    const soilFill = new HemisphericLight('soilFill', hemi.direction.clone(), scene);
    soilFill.intensity = 0.235;
    soilFill.includeOnlyWithLayerMask = SOIL_LAYER;
    soilFill.groundColor.copyFrom(hemi.groundColor);
    // 해를 조금 낮춰 그림자를 길게 하고 따뜻한 색을 준다
    const sun = new DirectionalLight('sun', new Vector3(0.76, -0.88, 0.34).normalize(), scene);
    sun.diffuse = new Color3(1, 0.96, 0.88);
    sun.position = new Vector3(18, 40, -14);
    sun.intensity = 1.38;
    // 그림자 투영 범위에 장비뿐 아니라 아래쪽 지면과 주변 시설도 포함한다.
    sun.autoCalcShadowZBounds = false;
    sun.shadowMinZ = 0.1;
    sun.shadowMaxZ = 105;
    sun.shadowFrustumSize = 46;
    this.sun = sun;
    const shadows = new ShadowGenerator(2048, sun);
    shadows.usePercentageCloserFiltering = true;
    shadows.bias = 0.00035;
    shadows.normalBias = 0.009;
    shadows.darkness = 0.08;

    // 변형되는 지형과, 그 바깥의 넓은 바닥
    this.terrainView = new TerrainView(scene, sim.terrain, sim.site);
    const outer = (this.outer = new Mesh('outer', scene));
    this.fitSurround(outer, sim.terrain.size);
    // 지형의 바탕색(꼭짓점 색)과 같은 색을 곱해 경계가 보이지 않게 한다
    const outerMat = photoMaterial(
      scene,
      'outerPhoto',
      'brown_mud_02',
      200,
      new Color3(0.8 * GROUND_TINT.r, 0.73 * GROUND_TINT.g, 0.56 * GROUND_TINT.b),
      GROUND_LOOK,
    );
    outerMat.directIntensity = GROUND_SUN;
    outer.layerMask |= SOIL_LAYER;
    outerMat.environmentIntensity = 0.16;
    outer.material = outerMat;
    outer.receiveShadows = true;
    outer.isPickable = false;

    this.groundAt = (x, z) => sim.terrain.heightAt(x, z);
    this.buildSite();

    this.excavatorView = new ExcavatorView(scene, sim.spec, shadows);

    // 운전석 시점: 상부 선회체에 붙어 함께 돈다. 마우스로 둘러볼 수 있다
    // 앉은 눈높이. 아래쪽에 조종 레버가, 정면 아래에 주행 레버가 보이도록 조금 내려다본다
    this.cabCam = new FreeCamera('cab', new Vector3(-0.72, 2.3, 0.5), scene);
    this.cabCam.parent = this.excavatorView.upper;
    this.cabCam.rotation.set(0.33, 0.05, 0);
    this.cabCam.minZ = 0.05;
    this.cabCam.maxZ = 600;
    this.cabCam.fov = 1.2;
    this.cabCam.inputs.clear();
    this.cabCam.inputs.addMouse();

    // 외부 시점: 마우스로 돌리고 휠로 확대한다
    // 현장마다 작업과 주행에 맞게 resetCamera에서 시점을 정한다.
    this.extCam = new ArcRotateCamera('ext', -Math.PI / 2 - 1.07, 1.28, 15.5, new Vector3(0, 1.2, 2), scene);
    // 아래쪽 레버 표시에 가리지 않게 장면을 화면 위쪽으로 올린다
    this.extCam.targetScreenOffset = new Vector2(0, 0.25);
    this.extCam.inputs.removeByType('ArcRotateCameraKeyboardMoveInput');
    this.extCam.lowerRadiusLimit = 4.8;
    this.extCam.upperRadiusLimit = 45;
    this.extCam.upperBetaLimit = 1.5;
    this.extCam.wheelPrecision = 12;
    this.extCam.panningSensibility = 0;
    this.extCam.minZ = 0.2;
    this.extCam.maxZ = 600;
    this.lastHeading = sim.heading;
    this.resetCamera();
    scene.activeCamera = this.extCam;
    this.extCam.attachControl(canvas, true);

    // 흙이 떨어질 자리를 바닥에 표시한다. 버킷 높이를 가늠하는 데도 쓴다
    this.dropMat = new StandardMaterial('dropMat', scene);
    this.dropMat.disableLighting = true;
    this.dropMat.emissiveColor = Color3.White();
    this.dropMat.alpha = 0.75;
    this.dropMarker = MeshBuilder.CreateTorus('dropMarker', { diameter: 1.1, thickness: 0.09, tessellation: 28 }, scene);
    this.dropMarker.material = this.dropMat;
    this.dropMarker.isPickable = false;

    this.flow = new SoilFlow(scene, shadows);
    this.dust = this.puffs('impactDust', 160, [0.46, 0.34, 0.22, 0.21], [0.64, 0.51, 0.35, 0.13], 0.11, 0.4, 0.23, 0.64);
    this.dust.emitter = this.flow.impact;
    this.dust.minEmitBox = new Vector3(-0.18, 0, -0.18);
    this.dust.maxEmitBox = new Vector3(0.18, 0.04, 0.18);
    // 배기가스(엔진 부하에 따라 짙어진다), 굴착할 때의 흙먼지, 주행할 때의 먼지
    this.smoke = this.puffs('smoke', 220, [0.2, 0.2, 0.2, 0.5], [0.45, 0.45, 0.45, 0.25], 0.18, 0.55, 1.2, 2.2);
    this.smoke.emitter = this.excavatorView.exhaust;
    this.smoke.direction1 = new Vector3(-0.15, 1, -0.15);
    this.smoke.direction2 = new Vector3(0.15, 1.6, 0.15);
    this.digDust = this.puffs('digDust', 400, [0.62, 0.5, 0.36, 0.5], [0.7, 0.6, 0.45, 0.3], 0.25, 0.8, 0.5, 1.3);
    this.digDust.emitter = this.digEmitter;
    this.trackDust = this.puffs('trackDust', 300, [0.7, 0.62, 0.48, 0.35], [0.75, 0.68, 0.55, 0.2], 0.3, 0.9, 0.6, 1.4);
    this.trackDust.emitter = this.trackEmitter;
    this.trackDust.minEmitBox = new Vector3(-1.3, 0, -1.8);
    this.trackDust.maxEmitBox = new Vector3(1.3, 0.2, 1.8);
    this.atmosphere = new Atmosphere(scene, this.engine, sun, shadows, [this.extCam, this.cabCam]);
    this.atmosphere.setQuality('medium');
    window.addEventListener('resize', () => this.engine.resize());
    this.sync(sim);
  }

  private addZone(zone: Zone, color: Color3, name: string): void {
    const y = 0.04;
    const pts = [
      new Vector3(zone.x0, y, zone.z0),
      new Vector3(zone.x1, y, zone.z0),
      new Vector3(zone.x1, y, zone.z1),
      new Vector3(zone.x0, y, zone.z1),
      new Vector3(zone.x0, y, zone.z0),
    ];
    const lines = MeshBuilder.CreateLines(`${name}Lines`, { points: pts }, this.scene);
    lines.color = color;
    lines.isPickable = false;
    const mat = new StandardMaterial(`${name}PostMat`, this.scene);
    mat.diffuseColor = color;
    mat.emissiveColor = color.scale(0.35);
    for (const p of pts.slice(0, 4)) {
      const post = MeshBuilder.CreateCylinder(`${name}Post`, { height: 1.1, diameter: 0.1 }, this.scene);
      post.position.set(p.x, 0.55, p.z);
      post.material = mat;
      post.isPickable = false;
    }
  }

  /** 그래픽 품질을 정한다. 이름(낮음/보통/높음)을 돌려준다 */
  setQuality(q: Quality): string {
    this.atmosphere.setQuality(q);
    return QUALITY_NAMES[q];
  }

  cycleQuality(): { quality: Quality; name: string } {
    const quality = this.atmosphere.cycle();
    return { quality, name: QUALITY_NAMES[quality] };
  }

  /** 뭉게뭉게 퍼지는 연기·먼지 */
  private puffs(
    name: string,
    capacity: number,
    c1: number[],
    c2: number[],
    minSize: number,
    maxSize: number,
    minLife: number,
    maxLife: number,
  ): ParticleSystem {
    const tex = new DynamicTexture(`${name}Tex`, 32, this.scene, false);
    const ctx = tex.getContext();
    const grad = ctx.createRadialGradient(16, 16, 1, 16, 16, 15);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 32, 32);
    tex.update();
    tex.hasAlpha = true;
    const ps = new ParticleSystem(name, capacity, this.scene);
    ps.particleTexture = tex;
    ps.color1 = new Color4(c1[0], c1[1], c1[2], c1[3]);
    ps.color2 = new Color4(c2[0], c2[1], c2[2], c2[3]);
    ps.colorDead = new Color4(c2[0], c2[1], c2[2], 0);
    ps.minSize = minSize;
    ps.maxSize = maxSize;
    ps.minLifeTime = minLife;
    ps.maxLifeTime = maxLife;
    ps.addSizeGradient(0, 0.6);
    ps.addSizeGradient(1, 2.4);
    ps.gravity = new Vector3(0, 0.35, 0);
    ps.direction1 = new Vector3(-0.5, 0.4, -0.5);
    ps.direction2 = new Vector3(0.5, 1.1, 0.5);
    ps.minEmitPower = 0.3;
    ps.maxEmitPower = 1;
    ps.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    ps.emitRate = 0;
    ps.start();
    return ps;
  }

  /** 바깥 지면은 작업장 둘레에만 놓는다. 구덩이 아래로 넓은 바닥판이 비치지 않게 한다. */
  private fitSurround(outer: Mesh, size: number) {
    const data = new VertexData(),
      positions: number[] = [],
      indices: number[] = [];
    for (const r of [size / 2, 300]) positions.push(-r, 0, -r, r, 0, -r, r, 0, r, -r, 0, r);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      indices.push(i, i + 4, j + 4, i, j + 4, j);
    }
    data.positions = positions;
    data.indices = indices;
    data.normals = Array.from({ length: 24 }, (_, i) => (i % 3 === 1 ? 1 : 0));
    data.applyToMesh(outer);
    planarUV(outer, 600);
  }

  private resetCamera(): void {
    const camera = this.extCam;
    const driving = this.site.hideZones;
    camera.alpha = driving ? -Math.PI / 2 - this.site.start.heading : this.site.truck ? -0.7 : -2.44;
    camera.beta = driving ? 1.09 : this.site.truck ? 1.12 : 1.36;
    camera.radius = driving ? 18 : this.site.truck ? 17.5 : 15.5;
    camera.inertialAlphaOffset = camera.inertialBetaOffset = camera.inertialRadiusOffset = 0;
    this.cabCam.rotation.set(0.33, 0.05, 0);
  }

  setPaint(hex: string): void {
    this.excavatorView.setPaint(hex);
  }

  toggleCamera(): CameraMode {
    const next: CameraMode = this.cameraMode === 'ext' ? 'cab' : 'ext';
    const from = next === 'cab' ? this.extCam : this.cabCam;
    const to = next === 'cab' ? this.cabCam : this.extCam;
    from.detachControl();
    this.scene.activeCamera = to;
    to.attachControl(this.canvas, true);
    this.cameraMode = next;
    return next;
  }

  /** 현장마다 다른 것들: 구역 표시, 덤프트럭. 현장이 바뀌면 다시 만든다 */
  private buildSite(): void {
    const scene = this.scene;
    for (const m of scene.meshes.filter((x) => /^(dig|dump)(Lines|Post)$|^truck/.test(x.name))) m.dispose();
    this.truckSoil = null;
    const site = this.site;
    buildScenery(scene, site, this.groundAt);
    if (!site.hideZones) {
      this.addZone(site.digZone, new Color3(1, 0.85, 0.1), 'dig');
      if (!site.truck) this.addZone(site.dumpZone, new Color3(0.2, 0.55, 1), 'dump');
    }
    if (site.truck) {
      const z = site.dumpZone;
      const cx = (z.x0 + z.x1) / 2;
      const cz = (z.z0 + z.z1) / 2;
      const w = z.x1 - z.x0;
      const d = z.z1 - z.z0;
      const top = site.truck.bedTop;
      const floor = TRUCK_FLOOR - 0.075;
      const mat = (name: string, r: number, g: number, b: number) => {
        const existing = scene.getMaterialByName(name);
        if (existing instanceof StandardMaterial) return existing;
        const m = new StandardMaterial(name, scene);
        m.diffuseColor = new Color3(r, g, b);
        m.specularColor = Color3.Black();
        return m;
      };
      const body = mat('truckBody', 0.21, 0.38, 0.53);
      const glazing = mat('truckGlass', 0.12, 0.21, 0.27);
      glazing.specularColor.set(0.7, 0.8, 0.86);
      const alloy = mat('truckAlloy', 0.55, 0.56, 0.55);
      const lamp = mat('truckLamp', 0.9, 0.85, 0.64);
      const rear = mat('truckRear', 0.65, 0.14, 0.05);
      const dark = mat('truckDark', 0.13, 0.13, 0.14);
      const part = (name: string, bw: number, bh: number, bd: number, x: number, y: number, zz: number, m: StandardMaterial) => {
        const mesh = MeshBuilder.CreateBox(name, { width: bw, height: bh, depth: bd }, scene);
        mesh.position.set(x, y, zz);
        mesh.material = m;
        mesh.receiveShadows = true;
        (this.sun.getShadowGenerator() as ShadowGenerator).addShadowCaster(mesh);
        mesh.isPickable = false;
        return mesh;
      };
      // 적재함: 바닥과 네 벽. 운전실은 적재함 뒤쪽(-Z)에 둔다
      part('truckFloor', w, 0.15, d, cx, floor, cz, body);
      part('truckWallL', 0.12, top - floor, d, z.x0, (top + floor) / 2, cz, body);
      part('truckWallR', 0.12, top - floor, d, z.x1, (top + floor) / 2, cz, body);
      part('truckWallF', w, top - floor, 0.12, cx, (top + floor) / 2, z.z1, body);
      part('truckWallB', w, top - floor, 0.12, cx, (top + floor) / 2, z.z0, body);
      part('truckCab', w * 0.95, 1.9, 1.6, cx, 1.55, z.z0 - 1.0, body);
      part('truckChassis', w * 0.7, 0.35, d + 2.2, cx, 0.75, cz - 0.9, dark);
      const front = z.z0 - 1.81;
      part('truckScreen', w * 0.86, 0.73, 0.045, cx, 2.03, front, glazing);
      part('truckVisor', w * 0.94, 0.065, 0.27, cx, 2.44, front, dark);
      part('truckGrille', 1.5, 0.62, 0.06, cx, 1.24, front, dark);
      for (let j = 0; j < 5; j++) part('truckSlat', 1.44, 0.035, 0.032, cx, 1 + j * 0.115, front - 0.043, alloy);
      part('truckBumper', w * 0.98, 0.2, 0.22, cx, 0.64, front, alloy);
      for (const side of [-1, 1]) {
        const x = cx + (side * w) / 2;
        part('truckMirror', 0.12, 0.47, 0.18, x + side * 0.18, 2.08, front + 0.13, dark);
        part('truckBracket', 0.33, 0.035, 0.055, x + side * 0.065, 2.27, front + 0.14, alloy);
        part('truckHandle', 0.065, 0.058, 0.27, x - side * 0.048, 1.51, z.z0 - 0.54, dark);
        part('truckDoor', 0.05, 0.73, 1.15, cx + side * w * 0.475, 2.02, z.z0 - 1.06, glazing);
        part('truckLight', 0.35, 0.2, 0.12, cx + side * 1.1, 0.97, front, lamp);
        part('truckTail', 0.34, 0.145, 0.07, cx + side * 1.12, 0.94, z.z1 + 0.06, rear);
        part('truckRim', 0.18, 0.09, d + 0.14, x, top - 0.04, cz, alloy);
        for (let j = 0; j <= 4; j++)
          part('truckBrace', 0.08, top - floor, 0.096, x + side * 0.08, (top + floor) / 2, z.z0 + (d * j) / 4, body);
      }
      for (let j = 0; j <= 5; j++) part('truckRib', 0.09, top - floor, 0.08, z.x0 + (j * w) / 5, (top + floor) / 2, z.z1 + 0.08, body);
      for (const wz of [z.z0 - 1.0, cz - 0.26, cz + 0.81]) {
        for (const wx of [z.x0 + 0.15, z.x1 - 0.15]) {
          const wheel = MeshBuilder.CreateCylinder('truckWheel', { height: 0.35, diameter: 1.0 }, scene);
          wheel.rotation.z = Math.PI / 2;
          wheel.position.set(wx, 0.5, wz);
          wheel.material = dark;
          (this.sun.getShadowGenerator() as ShadowGenerator).addShadowCaster(wheel);
          const hub = MeshBuilder.CreateCylinder('truckHub', { height: 0.38, diameter: 0.57 }, scene);
          hub.rotation.z = Math.PI / 2;
          hub.position.copyFrom(wheel.position);
          hub.material = alloy;
          const cap = MeshBuilder.CreateCylinder('truckAxle', { height: 0.406, diameter: 0.29 }, scene);
          cap.rotation.z = Math.PI / 2;
          cap.position.copyFrom(wheel.position);
          cap.material = dark;
          wheel.isPickable = false;
        }
      }
      this.truckSoil = new LoadSurface(
        scene,
        new SoilGrid(60, 52, w - 0.12, d - 0.12, false),
        this.sun.getShadowGenerator() as ShadowGenerator,
      );
      this.truckSoil.surface.mesh.position.set(z.x0 + 0.06, TRUCK_FLOOR, z.z0 + 0.06);
    }
  }

  private markerMaterial(state: string): StandardMaterial {
    if (!this.markerMats) {
      const make = (name: string, r: number, g: number, b: number, alpha: number) => {
        const m = new StandardMaterial(name, this.scene);
        m.disableLighting = true;
        m.emissiveColor = new Color3(r, g, b);
        m.alpha = alpha;
        m.backFaceCulling = false;
        return m;
      };
      this.markerMats = {
        active: make('mkActive', 1, 0.82, 0.15, 0.5),
        todo: make('mkTodo', 1, 1, 1, 0.16),
        done: make('mkDone', 0.3, 0.9, 0.45, 0.12),
        pole: make('mkPole', 1, 0.1, 0.55, 1),
        limit: make('mkLimit', 1, 0.25, 0.2, 0.85),
        pane: make('mkPane', 0.3, 0.9, 0.5, 0.2),
        rope: make('mkRope', 1, 0.1, 0.55, 1),
      };
    }
    return this.markerMats[state];
  }

  /**
   * 과제의 표지를 3D 화면에 놓는다: 목표 공(지금 것은 노랑), 장애물 줄.
   * 표지의 구성이 바뀔 때만 다시 만들고, 평소에는 색만 바꾼다.
   */
  syncMarkers(markers: readonly Marker[]): void {
    const key = markers
      .map((m) =>
        m.kind === 'target'
          ? `t${m.x.toFixed(2)},${m.y.toFixed(2)},${m.z.toFixed(2)}`
          : `b${m.x1},${m.z1},${m.x2},${m.z2},${m.height},${m.top ?? ''}`,
      )
      .join('|');
    if (key !== this.markerKey) {
      for (const mesh of this.markerMeshes) mesh.dispose();
      this.markerMeshes = [];
      this.markerKey = key;
      for (const m of markers) {
        if (m.kind === 'target') {
          const ball = MeshBuilder.CreateSphere('target', { diameter: m.radius * 2, segments: 16 }, this.scene);
          ball.position.set(m.x, m.y, m.z);
          ball.isPickable = false;
          // 공이 얼마나 높이 있는지 알 수 있게 바닥까지 가는 기둥을 세운다
          const stem = MeshBuilder.CreateCylinder('targetStem', { height: 1, diameter: 0.05 }, this.scene);
          stem.scaling.y = m.y;
          stem.position.set(m.x, m.y / 2, m.z);
          stem.isPickable = false;
          this.markerMeshes.push(ball, stem);
        } else {
          for (const [x, z] of [
            [m.x1, m.z1],
            [m.x2, m.z2],
          ]) {
            // 기둥은 위쪽 제한선까지 올라간다
            const tall = (m.top ?? m.height) + 0.3;
            const pole = MeshBuilder.CreateCylinder('pole', { height: tall, diameter: 0.22 }, this.scene);
            pole.position.set(x, tall / 2, z);
            pole.material = this.markerMaterial('pole');
            pole.isPickable = false;
            this.markerMeshes.push(pole);
          }
          const rope = MeshBuilder.CreateTube(
            'rope',
            { path: [new Vector3(m.x1, m.height, m.z1), new Vector3(m.x2, m.height, m.z2)], radius: 0.1 },
            this.scene,
          );
          rope.material = this.markerMaterial('rope');
          rope.isPickable = false;
          this.markerMeshes.push(rope);
          if (m.top !== undefined) {
            // 위쪽 통과 제한선: 실제 줄이 아니라 가상의 선이라 가늘고 비치게 그린다
            const limit = MeshBuilder.CreateTube(
              'limit',
              { path: [new Vector3(m.x1, m.top, m.z1), new Vector3(m.x2, m.top, m.z2)], radius: 0.05 },
              this.scene,
            );
            limit.material = this.markerMaterial('limit');
            limit.isPickable = false;
            // 줄과 제한선 사이가 버킷이 지나갈 자리다. 옅은 막으로 보여 준다
            const dx = m.x2 - m.x1;
            const dz = m.z2 - m.z1;
            const pane = MeshBuilder.CreatePlane(
              'gatePane',
              { width: Math.hypot(dx, dz), height: m.top - m.height, sideOrientation: 2 },
              this.scene,
            );
            pane.position.set((m.x1 + m.x2) / 2, (m.top + m.height) / 2, (m.z1 + m.z2) / 2);
            pane.rotation.y = -Math.atan2(dz, dx);
            pane.material = this.markerMaterial('pane');
            pane.isPickable = false;
            this.markerMeshes.push(limit, pane);
          }
        }
      }
    }
    let i = 0;
    for (const m of markers) {
      if (m.kind === 'target') {
        const mat = this.markerMaterial(m.state);
        this.markerMeshes[i].material = mat;
        this.markerMeshes[i + 1].material = mat;
        this.markerMeshes[i + 1].setEnabled(m.state === 'active');
        i += 2;
      } else {
        i += m.top !== undefined ? 5 : 3;
      }
    }
  }

  /** 새 훈련을 시작할 때: 지형을 새 시뮬레이션의 것으로 바꾼다 */
  setSim(sim: ExcavatorSim): void {
    this.lastHeading = sim.heading;
    this.terrainView.dispose();
    this.flow.reset();
    this.dust.reset();
    this.digDust.reset();
    this.terrainView = new TerrainView(this.scene, sim.terrain, sim.site);
    this.groundAt = (x, z) => sim.terrain.heightAt(x, z);
    if (sim.site !== this.site) {
      this.site = sim.site;
      this.fitSurround(this.outer, sim.terrain.size);
      this.resetCamera();
      this.buildSite();
    }
    this.sync(sim);
  }

  /** 운전석 시점일 때 조종 장치들이 화면 어디에 보이는지(CSS 픽셀). 다른 시점이면 빈 목록 */
  cabTags(): { id: CabPart; x: number; y: number }[] {
    if (this.cameraMode !== 'cab') return [];
    const w = this.engine.getRenderWidth();
    const h = this.engine.getRenderHeight();
    const scale = this.canvas.clientWidth / w;
    const viewport = this.cabCam.viewport.toGlobal(w, h);
    const transform = this.scene.getTransformMatrix();
    const out: { id: CabPart; x: number; y: number }[] = [];
    for (const id of Object.keys(this.excavatorView.anchors) as CabPart[]) {
      const pos = this.excavatorView.anchors[id].getAbsolutePosition();
      const p = Vector3.Project(pos, Matrix.IdentityReadOnly, transform, viewport);
      if (p.z < 0 || p.z > 1) continue;
      out.push({ id, x: p.x * scale, y: p.y * scale });
    }
    return out;
  }

  /**
   * 버킷 날 끝 바로 아래 땅이 처음 지면보다 얼마나 파였는지, 그 자리의 화면 위치와 함께 돌려준다.
   * 파이지 않았으면(5cm 미만) null. 덤프트럭 위에서는 표시하지 않는다.
   */
  depthTag(sim: ExcavatorSim): { x: number; y: number; depth: number } | null {
    const p = sim.pose();
    const tipX = p.baseX + p.fwdX * p.tipR;
    const tipZ = p.baseZ + p.fwdZ * p.tipR;
    if (this.site.truck && zoneAt(this.site, tipX, tipZ) === 'dump') return null;
    const ground = sim.terrain.heightAt(tipX, tipZ);
    const original = this.site.shape ? this.site.shape(tipX, tipZ) : 0;
    const depth = original - ground;
    if (depth < 0.05) return null;
    const cam = this.scene.activeCamera;
    if (!cam) return null;
    const w = this.engine.getRenderWidth();
    const h = this.engine.getRenderHeight();
    const scale = this.canvas.clientWidth / w;
    const at = Vector3.Project(
      new Vector3(tipX, ground, tipZ),
      Matrix.IdentityReadOnly,
      this.scene.getTransformMatrix(),
      cam.viewport.toGlobal(w, h),
    );
    if (at.z < 0 || at.z > 1) return null;
    return { x: at.x * scale, y: at.y * scale, depth };
  }

  stepSoil(sim: ExcavatorSim) {
    this.flow.step(sim, this.terrainView.soil, this.truckSoil);
  }

  /** 시뮬레이션 상태를 화면에 반영한다. */
  sync(sim: ExcavatorSim, controls?: CabControls): void {
    this.sun.position.set(sim.x - 38, sim.y + 44, sim.z - 17);
    this.terrainView.sync(sim);
    this.excavatorView.sync(sim, controls);
    const p = sim.pose();
    const tipX = p.baseX + p.fwdX * p.tipR;
    const tipZ = p.baseZ + p.fwdZ * p.tipR;
    const zone = zoneAt(this.site, tipX, tipZ);
    const truck = this.site.truck;
    // 덤프트럭 위에서는 낙하 지점을 적재함 윗면에 표시한다
    const markY = truck && zone === 'dump' ? truck.bedTop : this.terrainView.soil.ground.heightAt(tipX, tipZ);
    this.dropMarker.setEnabled(!this.site.hideZones && sim.dropRate === 0);
    this.dropMarker.position.set(tipX, markY + 0.06, tipZ);
    this.truckSoil?.sync(this.terrainView.soil.truckVolume);
    // 흰색: 빈 버킷, 초록: 여기에 쏟으면 됨, 빨강: 여기에 쏟으면 흘림
    if (sim.load < 0.03) this.dropMat.emissiveColor.set(1, 1, 1);
    else if (zone === 'dump') this.dropMat.emissiveColor.set(0.25, 1, 0.45);
    else if (zone === 'dig') this.dropMat.emissiveColor.set(1, 0.85, 0.2);
    else this.dropMat.emissiveColor.set(1, 0.25, 0.2);
    // 외부 카메라는 장비를 따라간다
    const fx = Math.sin(sim.heading + sim.swing);
    const fz = Math.cos(sim.heading + sim.swing);
    if (this.site.hideZones) {
      this.extCam.alpha -= sim.heading - this.lastHeading;
    }
    this.lastHeading = sim.heading;
    this.extCam.target.set(sim.x + fx * 2.5, sim.y + 1.2, sim.z + fz * 2.5);
    // 배기가스: 부하가 클수록 많이 나온다
    const sp = sim.spool;
    const effort =
      Math.abs(sp.boom) + Math.abs(sp.arm) + Math.abs(sp.bucket) + Math.abs(sp.swing) + Math.abs(sp.travelL) + Math.abs(sp.travelR);
    this.smoke.emitRate = controls?.engineOn ? 5 + Math.min(1, effort * 0.4 + (1 - sim.digResist)) * 45 : 0;
    // 굴착 먼지: 버킷이 흙을 긁는 동안
    this.digEmitter.set(tipX, p.baseY + p.tipY + 0.2, tipZ);
    this.digDust.emitRate = Math.min(55, sim.cutRate * 110);
    // 주행 먼지: 궤도가 돌 때
    this.trackEmitter.set(sim.x, sim.y + 0.1, sim.z);
    this.trackDust.emitRate = Math.min(60, (Math.abs(sim.trackL) + Math.abs(sim.trackR)) * 28);
    this.dust.emitRate = this.flow.draw() * 94;
  }

  render(): void {
    this.scene.render();
  }
}
