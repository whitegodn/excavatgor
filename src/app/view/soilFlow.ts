import {
  Matrix,
  MeshBuilder,
  Quaternion,
  Vector3,
  VertexBuffer,
  VertexData,
  type Mesh,
  type Scene,
  type ShadowGenerator,
} from '@babylonjs/core';
import { DT } from '../../core/sim/command';
import { clamp } from '../../core/sim/math';
import type { ExcavatorSim } from '../../equipment/excavator/excavatorSim';
import type { SoilTimeline } from './soilTimeline';
import { GRAVITY, RELEASE_SPEED, TRUCK_FLOOR } from './soilTimeline';
import { looseMaterial, SOIL_LAYER, type LoadSurface } from './soilSurface';

const LIMIT = 2400;
interface Piece {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  angle: number;
  spin: number;
  tint: number;
  truck: boolean;
  age: number;
  settling: number;
}

/** 고정 틱으로 움직이는 흙덩이. 한 메시의 인스턴스 버퍼를 재사용한다. */
export class SoilFlow {
  private readonly mesh: Mesh;
  private readonly pieces: Piece[] = [];
  private readonly transforms = new Float32Array(LIMIT * 16);
  private readonly colors = new Float32Array(LIMIT * 4);
  private readonly rotation = new Quaternion();
  private readonly scale = new Vector3();
  private readonly position = new Vector3();
  private readonly transform = new Matrix();
  private emitted = 0;
  private lastCut = 0;
  private seed = 215;
  private impactPower = 0;
  readonly impact = new Vector3();

  constructor(scene: Scene, shadows: ShadowGenerator) {
    const mesh = (this.mesh = MeshBuilder.CreateIcoSphere('fallingSoil', { radius: 1, subdivisions: 2, flat: true }, scene));
    const pos = mesh.getVerticesData(VertexBuffer.PositionKind)!;
    const normals = mesh.getVerticesData(VertexBuffer.NormalKind)!;
    const uv = mesh.getVerticesData(VertexBuffer.UVKind)!;
    for (let i = 0; i < pos.length; i += 3) {
      const wobble = 0.94 + 0.14 * Math.sin(pos[i] * 5 + pos[i + 1] * 2) * Math.cos(pos[i + 2] * 6) + 0.09 * Math.sin(9 * pos[i + 1]);
      pos[i] *= wobble;
      pos[i + 1] *= wobble;
      pos[i + 2] *= wobble;
    }
    for (let i = 0; i < uv.length; i++) uv[i] = 0.14 + uv[i] * 0.25;
    VertexData.ComputeNormals(pos, mesh.getIndices()!, normals);
    mesh.setVerticesData(VertexBuffer.PositionKind, pos);
    mesh.setVerticesData(VertexBuffer.NormalKind, normals);
    mesh.setVerticesData(VertexBuffer.UVKind, uv);
    mesh.material = looseMaterial(scene);
    mesh.layerMask |= SOIL_LAYER;
    mesh.receiveShadows = true;
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.thinInstanceSetBuffer('matrix', this.transforms, 16, false);
    mesh.thinInstanceSetBuffer('color', this.colors, 4, false);
    mesh.thinInstanceCount = 0;
    mesh.setEnabled(false);
    shadows.addShadowCaster(mesh);
  }

  reset() {
    this.seed = 215;
    this.pieces.length = 0;
    this.emitted = this.lastCut = this.impactPower = 0;
    this.mesh.setEnabled(false);
  }

  private random() {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  private emit(sim: ExcavatorSim, truck: boolean) {
    const cut = Math.max(0, sim.cutTotal - this.lastCut);
    this.lastCut = sim.cutTotal;
    const pour = sim.dropRate * DT;
    if (pour <= 0 && cut <= 0) return;
    const p = sim.pose();
    const scraping = pour <= 0 || sim.dropY < sim.terrain.heightAt(sim.dropX, sim.dropZ) + 0.09;
    const amount = scraping ? (cut + pour) * 490 : pour * 3870;
    this.emitted += amount;
    const count = Math.floor(this.emitted);
    this.emitted -= count;
    const x = scraping ? p.baseX + p.fwdX * p.tipR : sim.dropX;
    const z = scraping ? p.baseZ + p.fwdZ * p.tipR : sim.dropZ;
    for (let n = 0; n < count && this.pieces.length < LIMIT; n++) {
      const u = (n + this.random()) / count - 0.5;
      const across = (scraping ? Math.sign(u) * (0.39 + this.random() * 0.16) : u * 0.93) * sim.spec.bucketWidth;
      const along = (this.random() - 0.5) * (scraping ? 0.3 : 0.17);
      const px = x + across * p.latX + along * p.fwdX;
      const pz = z + across * p.latZ + along * p.fwdZ;
      const radius = (0.009 + 0.052 * this.random() ** 1.32 + (this.random() < 0.076 ? 0.023 : 0)) * (scraping ? 0.62 : 1);
      const speed = (this.random() - 0.5) * (scraping ? 1.25 : 0.68);
      const drift = (this.random() - 0.5) * 0.57 + (scraping ? Math.sign(u) * 0.47 : u * 0.23);
      this.pieces.push({
        x: px,
        y: scraping ? sim.terrain.heightAt(px, pz) + 0.02 : sim.dropY + this.random() * 0.035,
        z: pz,
        vx: p.fwdX * speed + p.latX * drift,
        vz: p.fwdZ * speed + p.latZ * drift,
        vy: scraping ? 0.43 + this.random() * 1.33 : -RELEASE_SPEED * (0.45 + this.random() * 1.22),
        angle: this.random() * 6.28,
        spin: (this.random() - 0.5) * 19,
        tint: 0.78 + this.random() * 0.66,
        radius,
        truck,
        age: 0,
        settling: -1,
      });
    }
  }

  private truckHeight(p: Piece, bed: LoadSurface) {
    const g = bed.grid,
      m = bed.surface.mesh.position;
    return TRUCK_FLOOR + g.heightAt(p.x - m.x - g.width / 2, p.z - m.z - g.length / 2);
  }

  step(sim: ExcavatorSim, timeline: SoilTimeline, bed: LoadSurface | null) {
    const intoTruck = timeline.step(sim, bed?.grid);
    this.emit(sim, intoTruck);
    this.impactPower *= 0.79;
    let visible = 0;
    const zone = sim.site.dumpZone;
    for (const piece of this.pieces) {
      const p = piece;
      p.age += DT;
      p.x += p.vx * DT;
      p.z += p.vz * DT;
      p.y += p.vy * DT - 0.5 * GRAVITY * DT * DT;
      p.vy -= GRAVITY * DT;
      p.angle += p.spin * DT;
      if (p.truck && bed) {
        p.x = clamp(p.x, zone.x0 + 0.12, zone.x1 - 0.12);
        p.z = clamp(p.z, zone.z0 + 0.12, zone.z1 - 0.12);
      }
      const floor = p.truck && bed ? this.truckHeight(p, bed) : timeline.ground.heightAt(p.x, p.z);
      if (p.y <= floor + p.radius * 0.55 && p.vy < 0) {
        p.y = floor + p.radius * 0.55;
        if (p.settling < 0) {
          if (p.vy < -1.9) {
            this.impact.set(p.x, p.y + 0.035, p.z);
            this.impactPower = Math.min(1, this.impactPower + p.radius * 0.49);
          }
          p.settling = 0;
          p.vy = Math.min(1, -p.vy * (0.05 + this.random() * 0.15));
          p.vx += (this.random() - 0.5) * 1.04;
          p.vz += (this.random() - 0.5) * 1.04;
        } else {
          p.vy = 0;
          p.spin *= 0.63;
          p.vx *= 0.74;
          p.vz *= 0.74;
        }
      }
      if (p.settling >= 0) p.settling += DT;
      if (p.settling < 0.29 && p.age < 2.8) this.pieces[visible++] = p;
    }
    this.pieces.length = visible;
  }

  /** 한 프레임에 여러 틱을 진행해도 GPU로는 마지막 자세만 보낸다. */
  draw() {
    const mesh = this.mesh;
    const count = this.pieces.length;
    mesh.setEnabled(count > 0);
    mesh.thinInstanceCount = count;
    if (count) {
      for (let i = 0; i < count; i++) {
        const p = this.pieces[i],
          r = p.radius * (1 - clamp((p.settling - 0.05) / 0.24, 0, 1));
        this.position.set(p.x, p.y, p.z);
        this.scale.set(r * (0.65 + 0.57 * p.tint), r * 0.76, r);
        Quaternion.RotationYawPitchRollToRef(p.angle, p.angle * 0.71, p.angle * 0.31, this.rotation);
        Matrix.ComposeToRef(this.scale, this.rotation, this.position, this.transform);
        this.transform.copyToArray(this.transforms, i * 16);
        this.colors[i * 4] = p.tint;
        this.colors[i * 4 + 1] = p.tint;
        this.colors[i * 4 + 2] = p.tint;
        this.colors[i * 4 + 3] = 1;
      }
      mesh.thinInstanceBufferUpdated('matrix');
      mesh.thinInstanceBufferUpdated('color');
      mesh.thinInstanceRefreshBoundingInfo();
    }
    return this.impactPower;
  }
}
