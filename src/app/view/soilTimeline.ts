import { Terrain, type Rect } from '../../core/terrain/terrain';
import { DT } from '../../core/sim/command';
import type { ExcavatorSim } from '../../equipment/excavator/excavatorSim';
import type { SoilGrid } from './soilGrid';
import { clamp } from '../../core/sim/math';

export const TRUCK_FLOOR = 1.075;
export const RELEASE_SPEED = 0.56;
export const GRAVITY = 9.81;

export function fallTime(height: number) {
  return (Math.sqrt(RELEASE_SPEED ** 2 + 2 * GRAVITY * Math.max(0, height)) - RELEASE_SPEED) / GRAVITY;
}

interface Snapshot {
  at: number;
  patch?: { r: Rect; data: Float64Array };
  truck: number;
  x: number;
  z: number;
}

/** 판정은 시뮬레이터가 즉시 처리한다. 화면은 떨어진 흙이 닿는 틱에 지면과 적재함을 갱신한다. */
export class SoilTimeline {
  readonly ground: Terrain;
  private pending: Snapshot[] = [];
  private dirty: Rect | null = null;
  private previousTruck = 0;
  truckVolume = 0;

  constructor(private readonly source: Terrain) {
    this.ground = new Terrain(source.size, source.cell);
    this.ground.h.set(source.h);
    this.ground.loose.set(source.loose);
  }

  private mark(r: Rect) {
    if (!this.dirty) this.dirty = { ...r };
    else {
      this.dirty.i0 = Math.min(this.dirty.i0, r.i0);
      this.dirty.j0 = Math.min(this.dirty.j0, r.j0);
      this.dirty.i1 = Math.max(this.dirty.i1, r.i1);
      this.dirty.j1 = Math.max(this.dirty.j1, r.j1);
    }
  }

  private transfer(r: Rect, buffer?: Float64Array, save = false) {
    const t = this.source;
    let k = 0;
    for (let j = r.j0; j <= r.j1; j++)
      for (let i = r.i0; i <= r.i1; i++) {
        const idx = j * t.n + i;
        if (buffer && save) {
          buffer[k++] = t.h[idx];
          buffer[k++] = t.loose[idx];
        } else {
          this.ground.h[idx] = buffer ? buffer[k++] : t.h[idx];
          this.ground.loose[idx] = buffer ? buffer[k++] : t.loose[idx];
        }
      }
    if (!save) this.mark(r);
  }

  step(sim: ExcavatorSim, heap?: SoilGrid) {
    const r = this.source.takeRenderDirty();
    const truck = sim.truckLoad - this.previousTruck;
    this.previousTruck = sim.truckLoad;
    if (r || truck > 0) {
      const bed = sim.site.dumpZone;
      const depth = heap?.heightAt(sim.dropX - (bed.x0 + bed.x1) / 2, sim.dropZ - (bed.z0 + bed.z1) / 2) ?? 0;
      const floor = truck > 0 ? TRUCK_FLOOR + depth : this.ground.heightAt(sim.dropX, sim.dropZ);
      const delay = sim.dropRate > 0 ? Math.round(fallTime(sim.dropY - floor) / DT) : 0;
      // 연속 투하 중 버킷이 내려가더라도 이전 지형을 뒤늦게 덮어쓰지 않는다.
      const at = Math.max(this.pending.at(-1)?.at ?? 0, sim.tick + delay);
      if (at === sim.tick && truck === 0 && r) this.transfer(r);
      else {
        const frame: Snapshot = { at, truck, x: sim.dropX, z: sim.dropZ };
        if (r) {
          const data = new Float64Array((r.i1 - r.i0 + 1) * (r.j1 - r.j0 + 1) * 2);
          this.transfer(r, data, true);
          frame.patch = { r, data };
        }
        this.pending.push(frame);
      }
    }
    while (this.pending.length && this.pending[0].at <= sim.tick) {
      const f = this.pending.shift()!;
      if (f.patch) this.transfer(f.patch.r, f.patch.data);
      if (f.truck > 0) {
        const zone = sim.site.dumpZone;
        this.truckVolume += f.truck;
        const x = clamp(f.x, zone.x0 + 0.18, zone.x1 - 0.18) - (zone.x0 + zone.x1) / 2;
        const z = clamp(f.z, zone.z0 + 0.18, zone.z1 - 0.18) - (zone.z0 + zone.z1) / 2;
        heap?.fill(this.truckVolume, 0, x, z);
      }
    }
    return truck > 0;
  }

  takeDirty() {
    const r = this.dirty;
    this.dirty = null;
    return r;
  }
}
