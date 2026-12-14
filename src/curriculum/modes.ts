import { TRAINING_YARD } from '../sites/site';
import { EXAM_YARD, FLAT_COURSE, HAUL_SITE, HILL_COURSE, ROAD_COURSE, TRUCK_YARD } from '../sites/simSites';
import { taskById } from './excavatorLicense';
import type { Progress } from './progress';
import { STAGES, stageById, stageUnlocked, stars } from './simulatorMode';
import type { TaskDef } from './task';

export type PlayMode = 'exam' | 'game' | 'sandbox';

// 기존 평가의 판정과 채점표는 공유하고 기록과 해금 조건은 분리한다.
export const MOCKS: TaskDef[] = [
  { ...stageById('S1-1')!, id: 'M1', title: '주행 모의평가', coach: 'none', provisional: true },
  { ...taskById('L3-4')!, id: 'M2', title: '굴착 모의평가', site: EXAM_YARD },
];

export const FIELDS = [
  { site: TRAINING_YARD, hint: '기본 굴착과 선회 · G 시범 운전' },
  { site: TRUCK_YARD, hint: '왼쪽 덤프트럭에 흙 싣기' },
  { site: EXAM_YARD, hint: '통과 구역을 지나 쏟기 · O 표시 전환' },
  { site: HAUL_SITE, hint: '먼 곳까지 흙을 싣고 주행하기' },
  { site: FLAT_COURSE, hint: '평지에서 전진과 방향 전환 익히기' },
  { site: HILL_COURSE, hint: '비탈길에서 속도와 균형 조절하기' },
  { site: ROAD_COURSE, hint: '도심 순환 도로에서 고속 주행하기' },
];

export const DISPATCH: Record<string, string> = {
  'S1-1': '첫 출근이죠? 차고에서 작업장까지 노란 깃발을 세워 뒀어요. 마지막 깃발에서 만납시다.',
  'S1-2': '첫 주문이 들어왔어요. 마을길 보수에 쓸 흙입니다. 왼쪽 트럭에 한 차분을 실어 주세요.',
  'S2-1': '어젯밤 비로 산길이 패였어요. 고개 너머 복구팀까지 장비를 옮겨 주세요.',
  'S2-2': '트럭이 들어올 수 없는 좁은 구간이에요. 여기서 흙을 퍼서 건너편에 내려 주세요.',
  'S3-1': '시내 공사팀에서 지원 요청이 왔어요. 도로를 따라 집결지까지 돌아오세요.',
  'S3-2': '이제 상차는 혼자 맡길게요. 마지막 트럭이 출발할 수 있게 적재함을 채워 주세요.',
  'S3-3': '반장 후보에게 맡기는 정밀 작업입니다. 제한선 사이로 버킷을 통과시켜 흙을 옮겨 주세요.',
};

export const PAINTS = [
  { name: '옐로', color: '#eda814', level: 1 },
  { name: '오렌지', color: '#f45724', level: 2 },
  { name: '블루', color: '#328cec', level: 3 },
  { name: '민트', color: '#25c7a1', level: 4 },
];

export function careerStats(progress: Progress) {
  let cleared = 0;
  let medals = 0;
  for (const stage of STAGES) {
    const rec = progress.get(stage.id);
    if (rec?.passed) {
      cleared++;
      medals += stars(rec.best);
    }
  }
  return { cleared, medals };
}

// 합격한 현장만 남았는데 다음 지역에 필요한 경험치가 모자라면 개선 폭이 큰 곳부터 추천한다.
export function recommendedJob(progress: Progress, current?: TaskDef): TaskDef | null {
  const open = STAGES.filter(st => stageUnlocked(st, progress));
  const pending = open.filter(st => !progress.get(st.id)?.passed);
  if (pending.length) return pending.find(st => st !== current) ?? pending[0];
  return open.filter(st => (progress.get(st.id)?.best ?? 0) < 95)
    .sort((a, b) => progress.get(a.id)!.best - progress.get(b.id)!.best)[0] ?? null;
}
