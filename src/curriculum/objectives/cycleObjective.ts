import type { LeverPattern } from '../../core/input/levers';
import type { Command } from '../../core/sim/command';
import type { CycleReport, ExcavatorSim } from '../../equipment/excavator/excavatorSim';
import { type Marker, type Metrics, Objective, type ProgressLine } from '../task';
import { bucketState, gateGaps, GateWatch, type Hurdle, SAFE_GAP } from './gate';

export type { Hurdle } from './gate';

/** 이 횟수만큼 통과 구역을 잘못 지나가면 실격 (임시 기준) */
const HURDLE_FAIL = 3;

/**
 * 굴착 → 선회 → 쏟기 사이클을 정해진 횟수만큼 하는 과제.
 * 사이클 인정 여부는 시뮬레이션의 판정(굴착 구역의 흙, 덤프 구역에 쏟기, 복귀)을 그대로 쓴다.
 * hurdle을 주면 선회할 때 버킷이 통과 구역(아래 줄과 위쪽 제한선 사이)을 지나가야 한다.
 */
export class CycleObjective extends Objective {
  /** 사이클마다의 결과(인정된 것과 세지 않은 것 모두). 결과 화면에 보여 준다 */
  readonly reports: CycleReport[] = [];
  private seenReports = 0;
  /** 통과 구역 판정기. 코치가 닿기 전에 미리 알려 주는 데도 쓴다 */
  readonly watch: GateWatch | null;

  constructor(
    readonly cycles: number,
    timeLimit: number | null,
    readonly hurdle: Hurdle | null = null,
  ) {
    super(timeLimit);
    this.watch = hurdle ? new GateWatch(hurdle, HURDLE_FAIL) : null;
  }

  /** 통과 구역의 줄이나 제한선에 닿은 횟수 */
  get hurdleHits(): number {
    return this.watch?.hits ?? 0;
  }

  protected step(sim: ExcavatorSim, _cmd: Command): void {
    if (sim.reportCount !== this.seenReports) {
      this.seenReports = sim.reportCount;
      if (sim.lastCycle) this.reports.push({ ...sim.lastCycle });
    }
    if (this.watch) {
      const event = this.watch.update(sim);
      if (event && event.kind !== 'pass') {
        this.say(this.watch.message(event), 'warn');
        if (this.watch.hits >= HURDLE_FAIL) {
          this.fatal = `통과 구역을 ${HURDLE_FAIL}번 잘못 지나갔습니다`;
          this.done = true;
        }
      }
    }
    if (sim.cycles >= this.cycles) {
      this.done = true;
      this.say(`${this.cycles}사이클을 모두 마쳤습니다`);
    }
  }

  goal(_sim: ExcavatorSim, _pattern: LeverPattern): string | null {
    // 굴착 사이클은 앱의 일반 굴착 안내(①~⑦)를 그대로 쓴다
    return null;
  }

  brief(sim: ExcavatorSim): string {
    const h = this.hurdle;
    const over = !h
      ? ''
      : h.top === undefined
        ? ' 선회할 때는 버킷을 장애물 줄보다 높이 드세요.'
        : ` 선회할 때는 버킷을 줄(${h.height.toFixed(1)}m)과 제한선(${h.top.toFixed(1)}m) 사이 높이로 지나가세요.`;
    return `노란 구역의 흙을 파서 파란 구역에 쏟으세요 (${Math.min(sim.cycles, this.cycles)}/${this.cycles}사이클).${over}`;
  }

  lines(sim: ExcavatorSim): ProgressLine[] {
    const lines: ProgressLine[] = [
      { label: '완료한 사이클', value: `${Math.min(sim.cycles, this.cycles)} / ${this.cycles}` },
    ];
    const h = this.hurdle;
    if (h) {
      const gaps = gateGaps(bucketState(sim), h);
      const tone = (gap: number) => (gap < 0 ? ('warn' as const) : gap < SAFE_GAP ? undefined : ('good' as const));
      lines.push({
        label: `줄 위 여유 (줄 ${h.height.toFixed(1)}m)`,
        value: `${gaps.over >= 0 ? '+' : ''}${gaps.over.toFixed(2)} m`,
        tone: tone(gaps.over),
      });
      if (h.top !== undefined) {
        lines.push({
          label: `제한선 아래 여유 (제한선 ${h.top.toFixed(1)}m)`,
          value: `${gaps.under >= 0 ? '+' : ''}${gaps.under.toFixed(2)} m`,
          tone: tone(gaps.under),
        });
      }
      lines.push({
        label: '통과 구역 잘못 지나감',
        value: `${this.hurdleHits} 회`,
        tone: this.hurdleHits > 0 ? 'warn' : undefined,
      });
    }
    // 시험 방식 과제에서는 알림이 없으므로, 버킷에 남은 흙을 숫자로 보여 준다 (7차 리뷰)
    lines.push({ label: '버킷에 남은 흙', value: `${sim.load.toFixed(2)} m³`, tone: sim.dumpingStarted && sim.load > 0.1 ? 'warn' : undefined });
    return lines;
  }

  /** 결과 화면에 보여 줄 기록: 끝난 사이클과, 끝나지 않은 채 흙을 옮긴 사이클 */
  history(sim: ExcavatorSim): CycleReport[] {
    const open = sim.openCycle();
    return open ? [...this.reports, open] : this.reports;
  }

  markers(_sim: ExcavatorSim): Marker[] {
    return this.hurdle ? [{ kind: 'bar', ...this.hurdle }] : [];
  }

  metrics(sim: ExcavatorSim): Metrics {
    return {
      cycles: Math.min(sim.cycles, this.cycles),
      target: this.cycles,
      // 사이클로 인정된 흙만 작업량으로 친다
      dumped: this.reports.filter((r) => r.valid).reduce((sum, r) => sum + r.dumped, 0),
      uncounted: this.reports.filter((r) => !r.valid).length,
      spilled: sim.spilled,
      returned: sim.returned,
      time: this.time,
      hurdleHits: this.hurdleHits,
      belt: this.beltViolations,
    };
  }
}
