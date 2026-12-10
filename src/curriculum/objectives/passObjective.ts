import { keyFor, type LeverPattern } from '../../core/input/levers';
import type { Command } from '../../core/sim/command';
import { DEG, wrapAngle } from '../../core/sim/math';
import type { ExcavatorSim } from '../../equipment/excavator/excavatorSim';
import { type Marker, type Metrics, Objective, type ProgressLine } from '../task';
import { type BucketState, bucketState, type GateEvent, gateGaps, GateWatch, type Hurdle, SAFE_GAP } from './gate';

const k = (name: string) => `<kbd>${name}</kbd>`;

/** 한 단계: 정해진 자세로 통과 구역을 몇 번 지나간다 */
export interface PassStage {
  /** 이 단계에서 지나가야 하는 횟수 */
  count: number;
  /** 단계 이름 (과제 표시와 안내에 나온다) */
  title: string;
  /** 왜 이 자세로 연습하는가 */
  why: string;
  /** 이 버킷 상태가 단계의 자세인가. 아니면 무엇이 잘못됐는지 */
  wrong: (b: BucketState, gate: Hurdle) => string | null;
}

/** 버킷을 오므린 정도로 자세를 가른다 (0 = 다 폄, 1 = 다 오므림) */
const CURLED = 0.55;
const OPENED = 0.25;
/** 마지막 단계에서 지나가야 하는 띠: 줄 위 이 범위 */
const BAND = { from: 0.1, to: 0.7 };

export const PASS_STAGES: PassStage[] = [
  {
    count: 2,
    title: '버킷을 오므린 채',
    why: '흙을 담아 나를 때의 자세입니다',
    wrong: (b) => (b.stroke >= CURLED ? null : `버킷을 더 오므리세요 (지금 ${Math.round(b.stroke * 100)}%, ${Math.round(CURLED * 100)}% 이상)`),
  },
  {
    count: 2,
    title: '버킷을 편 채',
    why: '흙을 쏟은 직후의 자세입니다. 버킷을 펴면 붐을 안 건드려도 바닥이 내려갑니다',
    wrong: (b) => (b.stroke <= OPENED ? null : `버킷을 더 펴세요 (지금 ${Math.round(b.stroke * 100)}%, ${Math.round(OPENED * 100)}% 이하)`),
  },
  {
    count: 2,
    title: `줄 바로 위(${BAND.from.toFixed(1)}~${BAND.to.toFixed(1)}m)로 낮게`,
    why: '줄에 닿지 않으면서 낮게 지나가는 연습입니다',
    wrong: (b, gate) => {
      const over = gateGaps(b, gate).over;
      if (over < BAND.from) return `줄 위 ${over.toFixed(2)}m로 너무 낮습니다 (${BAND.from.toFixed(1)}m 이상)`;
      if (over > BAND.to) return `줄 위 ${over.toFixed(2)}m로 너무 높습니다 (${BAND.to.toFixed(1)}m 이하)`;
      return null;
    },
  },
];

/**
 * 버킷 통과 구역 높이 연습: 자세를 바꿔 가며 줄과 제한선 사이로 통과 구역을 오간다.
 * 흙은 파지 않는다. 한 번 지나갈 때마다 단계의 자세 조건을 함께 본다.
 */
export class PassObjective extends Objective {
  readonly watch: GateWatch;
  /** 단계 조건까지 맞춘 통과 횟수 */
  cleared = 0;
  /** 높이는 맞았지만 단계 자세가 아니어서 세지 않은 횟수 */
  missed = 0;
  readonly target: number;

  constructor(
    readonly gate: Hurdle,
    readonly stages: PassStage[],
    timeLimit: number | null,
  ) {
    super(timeLimit);
    this.watch = new GateWatch(gate);
    this.target = stages.reduce((sum, s) => sum + s.count, 0);
  }

  /** 지금 해야 하는 단계. 다 했으면 마지막 단계 */
  get stage(): PassStage {
    let left = this.cleared;
    for (const s of this.stages) {
      if (left < s.count) return s;
      left -= s.count;
    }
    return this.stages[this.stages.length - 1];
  }

  /** 지금 단계에서 몇 번째인가 */
  private inStage(): { index: number; done: number } {
    let left = this.cleared;
    for (let i = 0; i < this.stages.length; i++) {
      if (left < this.stages[i].count) return { index: i, done: left };
      left -= this.stages[i].count;
    }
    return { index: this.stages.length - 1, done: this.stages[this.stages.length - 1].count };
  }

  protected step(sim: ExcavatorSim, _cmd: Command): void {
    const event = this.watch.update(sim);
    if (!event) return;
    if (event.kind !== 'pass') {
      this.say(this.watch.message(event), 'warn');
      return;
    }
    const wrong = this.stage.wrong({ low: event.low, high: event.high, stroke: event.stroke }, this.gate);
    if (wrong) {
      this.missed++;
      this.say(`줄과 제한선 사이로 지나갔지만 "${this.stage.title}"이 아니어서 세지 않았습니다 — ${wrong}`, 'warn');
      return;
    }
    this.cleared++;
    if (this.cleared >= this.target) {
      this.done = true;
      this.say(`통과 구역을 ${this.target}번 지나갔습니다`);
    } else {
      const at = this.inStage();
      this.say(`통과 ${this.cleared}/${this.target} · ${at.done === 0 ? `다음 단계: ${this.stage.title}` : `${this.stage.title} ${at.done}/${this.stage.count}`}`);
    }
  }

  goal(sim: ExcavatorSim, pattern: LeverPattern): string | null {
    if (this.done) return this.timedOut ? '제한 시간이 끝났습니다' : '연습 완료';
    const g = this.gate;
    const stage = this.stage;
    const at = this.inStage();
    const now = bucketState(sim);
    const gaps = gateGaps(now, g);
    const key = (fn: Parameters<typeof keyFor>[0]) => k(keyFor(fn, pattern));
    const head = `${at.index + 1}단계 "${stage.title}" ${at.done}/${stage.count} · 모두 ${this.cleared}/${this.target}`;
    const gapText = `줄 위 ${gaps.over >= 0 ? '+' : ''}${gaps.over.toFixed(2)}m · 제한선 아래 ${Number.isFinite(gaps.under) ? `${gaps.under.toFixed(2)}m` : '—'}`;
    const line = (main: string, small: string) => `${main}<small>${small} · ${head}</small>`;

    // 단계의 자세부터 맞춘다
    const wrong = stage.wrong(now, g);
    if (wrong && stage.title.startsWith('버킷')) {
      const fn = at.index === 0 ? 'curl' : 'open';
      return line(`${at.index + 1}단계: ${stage.title} 지나가야 합니다. ${wrong} (${key(fn)})`, stage.why);
    }
    // 줄과 제한선 사이로
    if (gaps.over < SAFE_GAP) {
      return line(
        `붐을 올려(${key('boomUp')}) 버킷 바닥을 줄보다 ${SAFE_GAP.toFixed(2)}m 넘게 띄우세요`,
        `${gapText} · 줄은 ${g.height.toFixed(1)}m입니다`,
      );
    }
    if (gaps.under < SAFE_GAP) {
      return line(
        `붐을 내려(${key('boomDown')}) 버킷 위쪽을 제한선보다 ${SAFE_GAP.toFixed(2)}m 넘게 낮추세요`,
        `${gapText} · 제한선은 ${(g.top ?? 0).toFixed(1)}m입니다`,
      );
    }
    if (wrong) return line(`${at.index + 1}단계: ${wrong}`, `${stage.why} · ${gapText}`);

    // 버킷이 두 기둥 사이 거리에 있어야 한다
    const p = sim.pose();
    const poleNear = Math.hypot(g.x1 - sim.x, g.z1 - sim.z);
    const poleFar = Math.hypot(g.x2 - sim.x, g.z2 - sim.z);
    const inner = Math.min(poleNear, poleFar);
    const outer = Math.max(poleNear, poleFar);
    const nearR = Math.min(p.wristR, p.tipR);
    const farR = Math.max(p.wristR, p.tipR);
    const poles = `기둥은 장비에서 ${inner.toFixed(1)}m와 ${outer.toFixed(1)}m에 있습니다`;
    if (nearR < inner + 0.45) return line(`암을 펴서(${key('armOut')}) 버킷을 두 기둥 사이로 보내세요`, `${poles} · 지금 버킷 ${nearR.toFixed(1)}~${farR.toFixed(1)}m`);
    if (farR > outer - 0.45) return line(`암을 당겨(${key('armIn')}) 버킷을 두 기둥 사이로 들이세요`, `${poles} · 지금 버킷 ${nearR.toFixed(1)}~${farR.toFixed(1)}m`);

    // 통과 구역을 향해 선회한다
    const mid = Math.atan2((g.x1 + g.x2) / 2 - sim.x, (g.z1 + g.z2) / 2 - sim.z);
    const off = wrapAngle(sim.heading + sim.swing - mid) / DEG;
    const dir = off > 0 ? `왼쪽으로 선회해(${key('swingL')})` : `오른쪽으로 선회해(${key('swingR')})`;
    const where = off > 0 ? '쏟는 쪽' : '굴착 쪽';
    const left = this.watch.commitLeft(sim);
    if (left !== null) {
      return line(
        `통과 구역을 지났습니다. ${dir} ${where}까지 ${left.toFixed(0)}° 더 가세요`,
        `건너편까지 가야 한 번으로 셉니다. 중간에 되돌아오면 세지 않습니다`,
      );
    }
    return line(
      `높이와 자세가 맞습니다. ${dir} ${where}까지 건너가세요`,
      `${gapText} · 선회하는 동안 다른 레버는 놓으세요. 건너편까지 가야 한 번으로 셉니다`,
    );
  }

  brief(_sim: ExcavatorSim): string {
    const stage = this.stage;
    return `${stage.title} 통과 구역을 지나가세요 (${this.cleared}/${this.target})`;
  }

  lines(sim: ExcavatorSim): ProgressLine[] {
    const g = this.gate;
    const now = bucketState(sim);
    const gaps = gateGaps(now, g);
    const at = this.inStage();
    const stage = this.stage;
    return [
      { label: '깨끗한 통과', value: `${this.cleared} / ${this.target}` },
      { label: `${at.index + 1}단계 ${stage.title}`, value: `${at.done} / ${stage.count}`, tone: stage.wrong(now, g) ? 'warn' : 'good' },
      {
        label: `줄 위 여유 (줄 ${g.height.toFixed(1)}m)`,
        value: `${gaps.over >= 0 ? '+' : ''}${gaps.over.toFixed(2)} m`,
        tone: gaps.over < 0 ? 'warn' : gaps.over < SAFE_GAP ? undefined : 'good',
      },
      ...(g.top !== undefined
        ? [
            {
              label: `제한선 아래 여유 (제한선 ${g.top.toFixed(1)}m)`,
              value: `${gaps.under >= 0 ? '+' : ''}${gaps.under.toFixed(2)} m`,
              tone: gaps.under < 0 ? ('warn' as const) : gaps.under < SAFE_GAP ? undefined : ('good' as const),
            },
          ]
        : []),
      { label: '잘못 지나감', value: `${this.watch.hits} 회`, tone: this.watch.hits > 0 ? 'warn' : undefined },
      ...(this.missed > 0 ? [{ label: '자세가 달라 세지 않음', value: `${this.missed} 회`, tone: 'warn' as const }] : []),
    ];
  }

  markers(_sim: ExcavatorSim): Marker[] {
    return [{ kind: 'bar', ...this.gate }];
  }

  metrics(_sim: ExcavatorSim): Metrics {
    return {
      passes: Math.min(this.cleared, this.target),
      target: this.target,
      hits: this.watch.hits,
      missed: this.missed,
      time: this.time,
      belt: this.beltViolations,
    };
  }
}
