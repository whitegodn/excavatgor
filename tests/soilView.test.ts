import { describe, it, expect } from 'vitest';
import { SoilGrid, bowlDepth } from '../src/app/view/soilGrid';
import { SoilTimeline, fallTime, RELEASE_SPEED, GRAVITY } from '../src/app/view/soilTimeline';
import { Autopilot } from '../src/equipment/excavator/autopilot';
import { ExcavatorSim } from '../src/equipment/excavator/excavatorSim';
import { TRAINING_YARD } from '../src/sites/site';
import { TRUCK_YARD } from '../src/sites/simSites';
import { BUCKET_PROFILE } from '../src/equipment/excavator/bucketProfile';

describe('버킷과 트럭의 흙 부피', () => {
  it('바닥판과 동일한 윤곽을 따른다', () => {
    for (const [v, n] of BUCKET_PROFILE) expect(bowlDepth(v)).toBeCloseTo(n);
  });
  it.each([0, 0.002, 0.08, 0.31, 0.52, 0.6])('%f m³를 기울여도 양이 변하지 않고 옆판을 넘지 않는다', (v) => {
    const g = new SoilGrid(40, 100, 0.988, 1.35, true);
    for (const a of [-Math.PI, -2.7, -1.65, -1]) {
      g.fill(v, a);
      expect(g.volume()).toBeCloseTo(v, 5);
      for (let j = 0; j <= g.nz; j++)
        for (const i of [0, g.nx]) {
          const k = j * (g.nx + 1) + i;
          expect(g.thickness[k]).toBeLessThanOrEqual(g.base[k] + 1e-6);
        }
    }
  });
  it('버킷을 펴면 무게중심이 날 끝으로 이동한다', () => {
    const g = new SoilGrid(40, 100, 0.988, 1.35, true);
    const center = (angle: number) => {
      g.fill(0.24, angle);
      return g.thickness.reduce((s, d, i) => s + Math.floor(i / 41) * d, 0) / g.thickness.reduce((s, d) => s + d, 0);
    };
    expect(center(-1.65)).toBeGreaterThan(center(-Math.PI) + 8);
  });
  it('두 번째로 다른 곳에 쏟아도 앞서 쌓인 더미는 움직이지 않는다', () => {
    const g = new SoilGrid(60, 52, 2.88, 2.48, false);
    g.fill(0.4, 0, -0.91, 0);
    const before = g.thickness.slice();
    g.fill(0.8, 0, 0.91, 0);
    expect(g.thickness.every((d, i) => d >= before[i])).toBe(true);
    expect(g.heightAt(0.91, 0)).toBeGreaterThan(0.25);
    expect(g.volume()).toBeCloseTo(0.8, 4);
  });
  it('적재함 가장자리에서 쏟아도 부피를 유지한다', () => {
    const g = new SoilGrid(60, 52, 2.88, 2.48, false);
    for (const v of [0.02, 0.6, 2.1, 6]) {
      g.fill(v, 0, -1, 0.64);
      expect(g.volume()).toBeCloseTo(v, 4);
    }
  });
});

describe('흙의 낙하와 지면 반영', () => {
  it('높이에 따라 낙하 시간이 길어진다', () => {
    expect(fallTime(0)).toBe(0);
    expect(fallTime(2)).toBeGreaterThan(fallTime(0.6));
    const t = fallTime(3.1);
    expect(t * RELEASE_SPEED + 0.5 * GRAVITY * t * t).toBeCloseTo(3.1);
  });
  it.each([TRAINING_YARD, TRUCK_YARD])('$name에서 실제 조작과 같은 부피로 수렴한다', (site) => {
    const sim = new ExcavatorSim(site),
      copy = new ExcavatorSim(site);
    const timeline = new SoilTimeline(sim.terrain);
    const heap = site.truck ? new SoilGrid(60, 52, 2.88, 2.48, false) : undefined;
    const demo = new Autopilot(1, -Math.PI / 2, site.truck ? 3.6 : 2.4);
    let inFlight = false;
    while (!demo.done && sim.tick < 1400) {
      const cmd = demo.next(sim);
      sim.step(cmd);
      copy.step(cmd);
      timeline.step(sim, heap);
      if (sim.dropRate > 0 && sim.dropY > 1) {
        const idx = sim.terrain.nearestIndex(sim.dropX, sim.dropZ);
        if (site.truck ? sim.truckLoad > timeline.truckVolume : sim.terrain.h[idx] > timeline.ground.h[idx]) inFlight = true;
      }
    }
    expect(demo.done).toBe(true);
    expect(inFlight).toBe(true);
    expect(sim.hash()).toBe(copy.hash());
    expect(sim.dumped).toBeCloseTo(0.6, 5);
    if (heap) expect(heap.volume()).toBeCloseTo(sim.truckLoad, 4);
    expect(timeline.truckVolume).toBeCloseTo(sim.truckLoad, 7);
    expect(timeline.ground.h.every((y, i) => y === sim.terrain.h[i])).toBe(true);
    expect(timeline.ground.loose.every((y, i) => y === sim.terrain.loose[i])).toBe(true);
    expect(sim.conservationError()).toBeLessThan(0.001);
  });
});
