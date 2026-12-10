import { DEG, wrapAngle } from '../../core/sim/math';
import type { ExcavatorSim } from '../../equipment/excavator/excavatorSim';

/**
 * 버킷 통과 구역: 선회 경로에 가로놓인 두 기둥(폴) 사이.
 * 실기시험의 굴착작업에서 버킷은 아래의 줄보다 높게, 위의 가상 통과 제한선보다 낮게,
 * 그리고 두 기둥 사이로 지나가야 한다. 굴착 쪽과 쏟는 쪽을 오가는 길은 이곳뿐이다.
 */
export interface Hurdle {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  /** 아래 줄의 높이(m). 버킷 바닥이 이보다 높아야 한다 */
  height: number;
  /** 위쪽 통과 제한선의 높이(m). 버킷 위쪽이 이보다 낮아야 한다. 없으면 위쪽 제한이 없다 */
  top?: number;
}

/** 버킷 양 끝이 기둥에서 이만큼은 떨어져야 "사이로" 지나간 것이다 */
export const POLE_MARGIN = 0.3;
/**
 * 통과로 세려면 건너편으로 이 각도(도)만큼 더 가야 한다.
 * 구역은 통과 구역에서 45°씩 떨어져 있으므로, 줄 근처에서 조금씩 흔들어서는 세지 않는다.
 */
export const COMMIT_ANGLE = 25;
/** 줄·제한선에서 이만큼은 여유를 두라고 안내한다 (판정선 자체는 여유 없이 본다) */
export const SAFE_GAP = 0.15;

/** 선분 a-b가 통과 구역의 선(두 기둥 사이)을 가로지르는가 */
export function crosses(ax: number, az: number, bx: number, bz: number, h: Hurdle): boolean {
  const side = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number) =>
    (qx - px) * (rz - pz) - (qz - pz) * (rx - px);
  const d1 = side(h.x1, h.z1, h.x2, h.z2, ax, az);
  const d2 = side(h.x1, h.z1, h.x2, h.z2, bx, bz);
  const d3 = side(ax, az, bx, bz, h.x1, h.z1);
  const d4 = side(ax, az, bx, bz, h.x2, h.z2);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** 통과 구역을 지날 때 보는 버킷의 상태 */
export interface BucketState {
  /** 버킷에서 가장 낮은 곳의 높이(처음 지면 기준) */
  low: number;
  /** 가장 높은 곳의 높이 */
  high: number;
  /** 오므린 정도 (0 = 다 폄, 1 = 다 오므림) */
  stroke: number;
}

/** 버킷에서 가장 낮은 곳과 가장 높은 곳의 높이(처음 지면 기준) */
export function bucketSpan(sim: ExcavatorSim): { low: number; high: number } {
  const p = sim.pose();
  return {
    low: p.baseY + Math.min(p.tipY, p.wristY) - 0.15,
    high: p.baseY + Math.max(p.tipY, p.wristY) + 0.15,
  };
}

export function bucketState(sim: ExcavatorSim): BucketState {
  return { ...bucketSpan(sim), stroke: sim.bucket.stroke };
}

/** 버킷이 줄·제한선에서 얼마나 떨어져 있는가 (음수면 넘어선 것) */
export function gateGaps(b: BucketState, gate: Hurdle): { over: number; under: number } {
  return {
    over: b.low - gate.height,
    under: gate.top === undefined ? Number.POSITIVE_INFINITY : gate.top - b.high,
  };
}

/**
 * pass: 줄과 제한선 사이로 지나감 / low: 아래 줄에 닿음 / high: 위쪽 제한선을 넘음 /
 * pole: 두 기둥 사이가 아닌 곳(안쪽·바깥쪽)으로 지나감 / around: 통과 구역을 지나지 않고 반대쪽으로 돌아감
 */
export type GateEventKind = 'pass' | 'low' | 'high' | 'pole' | 'around';

/** 통과 구역을 지난 한 번의 결과. 지나간 순간의 버킷 상태를 함께 담는다 */
export interface GateEvent {
  kind: GateEventKind;
  /** 지나간 순간 버킷의 바닥·위쪽 높이 */
  low: number;
  high: number;
  /** 지나간 순간 버킷 양 끝의 거리(장비 기준) */
  nearR: number;
  farR: number;
  /** 지나간 순간 버킷을 오므린 정도 (0 = 다 폄, 1 = 다 오므림) */
  stroke: number;
  /** 어느 쪽으로 갔는가 */
  toward: 'dump' | 'dig';
}

/**
 * 버킷이 통과 구역을 오가는 것을 지켜본다.
 *
 * 줄 근처에서 조금 흔드는 것으로는 세지 않는다: 건너편으로 COMMIT_ANGLE만큼 더 간 뒤에야
 * 그 한 번이 결정된다. 통과 구역을 지나지 않고 반대쪽으로 돌아가는 것도 잡는다.
 */
export class GateWatch {
  /** 줄과 제한선 사이, 두 기둥 사이로 깨끗하게 지나간 횟수 */
  passes = 0;
  /** 잘못 지나간 횟수 (줄 접촉, 제한선 초과, 기둥 밖, 반대쪽으로 돌아감) */
  hits = 0;
  /** 잘못의 종류별 횟수 */
  readonly counts: Record<Exclude<GateEventKind, 'pass'>, number> = { low: 0, high: 0, pole: 0, around: 0 };
  /** 지나가는 중(아직 건너편에 닿지 않음)인 판정 */
  private pending: GateEvent | null = null;
  private side = 0;
  private armed = 0;
  private prevAngle = 0;

  constructor(
    readonly gate: Hurdle,
    /** 이 횟수만큼 잘못하면 실격. 0이면 실격이 없는 연습 과제 */
    readonly failAt = 0,
  ) {}

  /** 통과 구역 중심의 방향에서 버킷이 얼마나 떨어져 있는가(도). 양수는 굴착 쪽, 음수는 쏟는 쪽 */
  angleFromGate(sim: ExcavatorSim): number {
    const p = sim.pose();
    const r = (p.wristR + p.tipR) / 2;
    const cx = p.baseX + p.fwdX * r;
    const cz = p.baseZ + p.fwdZ * r;
    const gateAz = Math.atan2((this.gate.x1 + this.gate.x2) / 2 - sim.x, (this.gate.z1 + this.gate.z2) / 2 - sim.z);
    return wrapAngle(Math.atan2(cx - sim.x, cz - sim.z) - gateAz) / DEG;
  }

  /** 지금 버킷이 통과 구역을 지난다면 어떤 결과가 되는가 */
  private verdict(sim: ExcavatorSim, toward: 'dump' | 'dig'): GateEvent {
    const p = sim.pose();
    const span = bucketSpan(sim);
    const nearR = Math.min(p.wristR, p.tipR);
    const farR = Math.max(p.wristR, p.tipR);
    const poleNear = Math.hypot(this.gate.x1 - sim.x, this.gate.z1 - sim.z);
    const poleFar = Math.hypot(this.gate.x2 - sim.x, this.gate.z2 - sim.z);
    const inner = Math.min(poleNear, poleFar) + POLE_MARGIN;
    const outer = Math.max(poleNear, poleFar) - POLE_MARGIN;
    const base = { low: span.low, high: span.high, nearR, farR, stroke: sim.bucket.stroke, toward };
    if (nearR < inner || farR > outer) return { ...base, kind: 'pole' };
    if (span.low < this.gate.height) return { ...base, kind: 'low' };
    if (this.gate.top !== undefined && span.high > this.gate.top) return { ...base, kind: 'high' };
    return { ...base, kind: 'pass' };
  }

  /**
   * 매 틱 부른다. 한 번의 오감이 결정된 순간에만 결과를 돌려준다.
   * 결과는 통과 구역을 지난 순간의 상태이고, 건너편에 닿은 지금 돌려준다.
   */
  update(sim: ExcavatorSim): GateEvent | null {
    const angle = this.angleFromGate(sim);
    const newSide = angle > 0 ? 1 : -1;
    if (this.side === 0) {
      this.side = newSide;
      this.armed = Math.abs(angle) >= COMMIT_ANGLE ? newSide : 0;
      this.prevAngle = angle;
      return null;
    }
    if (newSide !== this.side) {
      const toward: 'dump' | 'dig' = newSide < 0 ? 'dump' : 'dig';
      // 통과 구역 쪽(0°)을 지났는지, 반대쪽(±180°)으로 돌아갔는지
      const roundTheBack = Math.abs(angle) > 90 && Math.abs(this.prevAngle) > 90;
      if (this.armed === this.side) {
        this.pending = roundTheBack
          ? { ...this.verdict(sim, toward), kind: 'around' }
          : this.verdict(sim, toward);
      } else {
        // 건너편까지 가 보지 않은 흔들림은 없던 일로 친다
        this.pending = null;
      }
      this.side = newSide;
    }
    this.prevAngle = angle;

    if (Math.abs(angle) >= COMMIT_ANGLE && this.armed !== newSide) {
      this.armed = newSide;
      const done = this.pending;
      this.pending = null;
      if (done) {
        if (done.kind === 'pass') this.passes++;
        else {
          this.hits++;
          this.counts[done.kind]++;
        }
        return done;
      }
    }
    return null;
  }

  /**
   * 한 번으로 세려면 건너편으로 몇 도를 더 가야 하는가. 0이면 이미 건너편에 닿았다.
   * 아직 통과 구역을 지나지 않았으면 null.
   */
  commitLeft(sim: ExcavatorSim): number | null {
    if (!this.pending) return null;
    return Math.max(0, COMMIT_ANGLE - Math.abs(this.angleFromGate(sim)));
  }

  /** 남은 기회를 알려 주는 꼬리말. 실격이 없는 과제에서는 붙이지 않는다 */
  private left(): string {
    if (this.failAt <= 0) return '';
    const left = this.failAt - this.hits;
    return left > 0 ? ` · ${left}번 더 닿으면 실격` : '';
  }

  /** 잘못 지나갔을 때 띄울 알림 */
  message(event: GateEvent): string {
    const g = this.gate;
    const n = `(${this.hits}회${this.left()})`;
    switch (event.kind) {
      case 'low':
        return `아래 줄에 버킷이 닿았습니다 ${n}. 버킷 바닥이 줄(${g.height.toFixed(1)}m)보다 ${(g.height - event.low).toFixed(2)}m 낮았습니다. 붐을 올리거나 버킷을 오므려 들고 지나가세요`;
      case 'high':
        return `버킷이 위쪽 통과 제한선을 넘었습니다 ${n}. 버킷 위쪽이 제한선(${(g.top ?? 0).toFixed(1)}m)보다 ${(event.high - (g.top ?? 0)).toFixed(2)}m 높았습니다. 붐을 내려 지나가세요`;
      case 'pole':
        return `두 기둥 사이가 아닌 곳으로 지나갔습니다 ${n}. 버킷이 장비에서 ${event.nearR.toFixed(1)}~${event.farR.toFixed(1)}m에 있었습니다. 암으로 거리를 맞춰 기둥 사이로 지나가세요`;
      case 'around':
        return `통과 구역을 지나지 않고 반대쪽으로 돌아갔습니다 ${n}. 굴착 쪽과 쏟는 쪽은 통과 구역으로만 오가야 합니다`;
      default:
        return '';
    }
  }
}
