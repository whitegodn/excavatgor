import { describe, expect, it } from 'vitest';
import { promptFor } from '../src/app/prompt';
import { finalize, scoreItem } from '../src/core/scoring/score';
import { TASKS } from '../src/curriculum/excavatorLicense';
import { careerStats, DISPATCH, FIELDS, MOCKS, PAINTS, recommendedJob } from '../src/curriculum/modes';
import { Progress } from '../src/curriculum/progress';
import { SIM_RANKS, STAGES, simXp } from '../src/curriculum/simulatorMode';
import { ExcavatorSim } from '../src/equipment/excavator/excavatorSim';
import { HAUL_SITE, ROAD_COURSE } from '../src/sites/simSites';

const result = (points: number, fatal: string | null = null) =>
  finalize([scoreItem('test', '작업', 100, points / 100, '')], fatal);

describe('독립된 세 가지 모드', () => {
  it('각 모의평가는 교육이나 게임 기록 없이 자체 판정기를 실행한다', () => {
    const ids = [...TASKS, ...MOCKS, ...STAGES].map(t => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(MOCKS).toHaveLength(2);
    for (const t of MOCKS) {
      const sim = new ExcavatorSim(t.site);
      expect(t.coach).toBe('none');
      expect(t.provisional).toBe(true);
      expect(t.create!(sim).timeLimit).toBe(t.timeLimit);
    }
  });

  it('기존 스테이지 기록을 이어받고 모의평가 초기화 시에도 보존한다', () => {
    const data = new Map([['excavator-sim-v1', JSON.stringify({'S1-1': {best: 85, attempts: 2, passed: true}})]]);
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) };
    const mock = new Progress(MOCKS, store, 'excavator-mock-v1');
    mock.record('M1', result(90));
    mock.reset();
    const game = new Progress(STAGES, store, 'excavator-sim-v1');
    expect(simXp(game)).toBe(85);
    expect(recommendedJob(game)?.id).toBe('S1-2');
    expect(new Progress(TASKS, store).next()).toBe(TASKS[0]);
  });

  it('의뢰 스토리와 승급 도장이 빠짐없이 연결되어 있다', () => {
    expect(STAGES.every(t => DISPATCH[t.id])).toBe(true);
    expect(PAINTS.map(p => p.level)).toEqual(SIM_RANKS.map(r => r.level));
  });

  it('다음 챕터까지 XP가 부족하면 낮은 기록을 추천하고, 승급하면 새 의뢰를 연다', () => {
    const game = new Progress(STAGES, null);
    game.record('S1-1', result(72));
    game.record('S1-2', result(60));
    expect(recommendedJob(game)?.id).toBe('S1-2');
    game.record('S1-2', result(68));
    expect(recommendedJob(game)?.id).toBe('S2-1');
    for (const t of STAGES) game.record(t.id, result(95));
    expect(recommendedJob(game)).toBeNull();
    expect(careerStats(game)).toEqual({ cleared: 7, medals: 21 });
  });

  it('실격 점수는 기존 XP 규칙을 따르고 의뢰 완료로 표시하지 않는다', () => {
    const game = new Progress(STAGES, null);
    game.record('S1-1', result(80, '실격'));
    expect(simXp(game)).toBe(80);
    expect(careerStats(game)).toEqual({ cleared: 0, medals: 0 });
    expect(recommendedJob(game)?.id).toBe('S1-1');
  });

  it('자유 현장 7곳의 이름은 서로 다르고 주행과 장거리 운반 안내가 맞다', () => {
    expect(new Set(FIELDS.map(f => f.site.name)).size).toBe(7);
    const input = {
      sim: new ExcavatorSim(ROAD_COURSE), task: null, objective: null, belt: true, engineOn: true,
      locked: false, pattern: 'ISO' as const, coachOn: true, demo: null,
    };
    expect(promptFor(input)).toContain('주행');
    expect(promptFor({ ...input, coachOn: false })).toBe('');
    expect(promptFor({ ...input, belt: false })).not.toContain('실격');
    input.sim = new ExcavatorSim(HAUL_SITE);
    input.sim.load = 0.4;
    expect(promptFor(input)).toContain('파란 구역 쪽으로 주행');
  });
});
