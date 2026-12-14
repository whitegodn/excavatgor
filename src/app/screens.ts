import { careerStats, DISPATCH, FIELDS, MOCKS, PAINTS, type PlayMode, recommendedJob } from '../curriculum/modes';
import { STAGES } from '../curriculum/simulatorMode';
import type { LeverPattern } from '../core/input/levers';
import type { Score } from '../core/scoring/score';
import type { Progress, TaskRecord } from '../curriculum/progress';
import type { LevelDef, QuizQuestion, TaskDef } from '../curriculum/task';
import type { CycleReport } from '../equipment/excavator/excavatorSim';

export type ScreenAction =
  | { act: 'task'; id: string }
  | { act: 'free'; index: number }
  | { act: 'camera' | 'guide' }
  | { act: 'paint'; paint: typeof PAINTS[number] }
  | { act: 'tab'; tab: PlayMode | 'home' }
  | { act: 'begin' }
  | { act: 'menu' }
  | { act: 'retry' }
  | { act: 'next' }
  | { act: 'resume' }
  | { act: 'pattern' }
  | { act: 'reset' }
  | { act: 'quizDone'; correct: number; total: number };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** 결과 화면에 덧붙이는 기록: 과제 중 나온 실수 알림, 사이클별 결과 */
export interface ResultExtra {
  notes: string[];
  cycles: CycleReport[];
}

const FAULT_LABEL: Record<string, string> = {
  returned: '세지 않음 · 담은 흙을 도로 떨어뜨림',
  none: '세지 않음 · 파란 구역에 거의 못 쏟음',
  spill: '세지 않음 · 구역 밖에 많이 흘림',
  source: '세지 않음 · 노란 구역 밖에서 팜',
};

/** 게임 모드 메뉴에 필요한 값 */
export interface SimMenu {
  paint: typeof PAINTS[number];
  stages: readonly TaskDef[];
  levelNames: Record<number, string>;
  progress: Progress;
  xp: number;
  rank: { level: number; name: string; xp: number };
  next: { level: number; name: string; xp: number } | null;
  unlocked: (stage: TaskDef) => boolean;
  stars: (score: number) => number;
}

/** 퀴즈를 풀 때마다 보기 순서를 섞는다 (정답 자리를 외워서 푸는 것을 막는다) */
function shuffled(q: QuizQuestion): QuizQuestion {
  const order = q.choices.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return { ...q, choices: order.map((i) => q.choices[i]), answer: order.indexOf(q.answer) };
}

/**
 * 장비 화면 위에 덮는 화면들: 과정 메뉴, 과제 설명, 퀴즈, 일시 정지, 결과.
 * 단추는 마우스로 누르거나 Enter(기본 단추), Esc(뒤로)로 고른다.
 */
export class Screens {
  onAction: (a: ScreenAction) => void = () => {};
  private quiz: { questions: QuizQuestion[]; index: number; correct: number; answered: number | null } | null = null;

  constructor(private readonly root: HTMLElement) {
    root.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
      if (!el || el.hasAttribute('disabled')) return;
      const act = el.dataset.act!;
      if (act === 'choice') this.answer(Number(el.dataset.i));
      else if (act === 'quizNext') this.quizNext();
      else if (act === 'task') this.onAction({ act, id: el.dataset.id! });
      else if (act === 'free') this.onAction({ act, index: Number(el.dataset.index) });
      else if (act === 'paint') this.onAction({ act, paint: PAINTS[Number(el.dataset.index)] });
      else if (act === 'tab') this.onAction({ act, tab: el.dataset.tab as PlayMode | 'home' });
      else this.onAction({ act } as ScreenAction);
    });
  }

  get open(): boolean {
    return !this.root.classList.contains('hidden');
  }

  hide(): void {
    this.quiz = null;
    this.root.classList.add('hidden');
    document.body.classList.remove('screen-open');
  }

  private show(html: string, wide = false): void {
    this.root.innerHTML = `<div class="card${wide ? ' wide' : ''}">${html}</div>`;
    this.root.classList.remove('hidden');
    document.body.classList.add('screen-open');
    this.root.querySelector<HTMLElement>('.card')!.scrollTop = 0;
  }

  /** Enter: 기본 단추 */
  confirm(): void {
    this.root.querySelector<HTMLElement>('[data-primary]')?.click();
  }

  /** Esc: 뒤로 */
  back(): void {
    this.root.querySelector<HTMLElement>('[data-back]')?.click();
  }

  /** 숫자 키: 퀴즈 보기 고르기 */
  digit(n: number): void {
    if (this.quiz && this.quiz.answered === null) this.answer(n - 1);
  }

  loading(): void {
    this.show('<h1 role="status">작업장을 준비하고 있습니다…</h1><p class="sub">처음 실행할 때 3D 그래픽을 불러옵니다.</p>');
  }

  loadFailed(): void {
    this.show(`<h1>작업장을 열 수 없습니다</h1>
      <p>네트워크 연결과 브라우저의 WebGL 지원 여부를 확인해 주세요.</p>
      <footer><button data-act="retry" class="primary" data-primary>다시 시도</button>
      <button data-act="menu" data-back>메뉴로</button></footer>`);
  }

  home(done: number, total: number, rank: string, game: Progress): void {
    const { cleared, medals } = careerStats(game);
    const cards = [
      ['exam', '시험 모드', '기초부터 익히거나 모의평가에 바로 도전하세요.', `교육 ${done} / ${total} 완료`, 'M6 5H3v17h16V5h-3 M7 3h8v4H7z M7 14l3 3 6-7'],
      ['game', '게임 모드', '첫 출근부터 현장 반장까지, 의뢰를 완수하고 승급하세요.', `${rank} · 의뢰 ${cleared}/${STAGES.length} · ★ ${medals}`, 'M3 9h18v12H3z M8 9V5h8v4 M3 13l9 3 9-3 M12 14v4'],
      ['sandbox', '시뮬레이션 모드', '원하는 현장에서 시간과 점수에 구애받지 않고 연습하세요.', `현장 ${FIELDS.length}곳 · 자유 작업`, 'M2 6l7-3 6 3 7-3v15l-7 3-6-3-7 3z M9 3v15 M15 6v15'],
    ];
    this.show(`<div class="landing">
      <div class="hero"><div class="brand"><i></i> FIELDWORK &nbsp; / &nbsp; 01</div>
      <h1>굴착기<br>시뮬레이터</h1></div>
      <div class="modes">${cards.map(([id, title, copy, stat, icon], i) => `
        <button data-act="tab" data-tab="${id}" ${!i ? 'data-primary' : ''}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icon}"/></svg>
          <b>${title}</b><span>${copy}</span><strong>${stat} <span>→</span></strong>
        </button>`).join('')}</div>
      <div class="footnote"><span>처음이라면 평지 연습장에서 <kbd>G</kbd>로 시범을 확인하세요.</span><span>기록은 이 브라우저에 저장됩니다.</span></div>
    </div>`, true);
  }

  private heading(title: string, copy: string): string {
    return `<button class="back" data-act="tab" data-tab="home" data-back>← 모드 선택</button>
      <h1>${title}</h1><p class="intro">${copy}</p>`;
  }

  sandbox(pattern: LeverPattern, cab: boolean, guide: boolean): void {
    this.show(`${this.heading('시뮬레이션 모드', '현장을 선택하면 바로 시작합니다. 횟수나 시간 제한 없이 연습하세요.')}
      <div class="options">
        <button data-act="pattern">레버 · ${pattern}</button>
        <button data-act="camera">시작 시점 · ${cab ? '운전석' : '외부'}</button>
        <button data-act="guide" aria-pressed="${guide}">단계 안내 · ${guide ? '켜짐' : '꺼짐'}</button>
      </div>
      <div class="fields">${FIELDS.map(({ site, hint }, i) => `
        <button data-act="free" data-index="${i}" ${i ? '' : 'data-primary'}>
          <b>${site.name}</b><small>${hint}</small>
        </button>`).join('')}</div>
      <p class="hint"><kbd>B</kbd> 안전벨트 → <kbd>R</kbd> 시동 → <kbd>F</kbd> 레버 해제　 <kbd>H</kbd> 조작법　 <kbd>Backspace</kbd> 현장 초기화</p>`, true);
  }

  /** 시험 코스(① 자격증 취득 과정) 메뉴 */
  menu(levels: readonly LevelDef[], tasks: readonly TaskDef[], progress: Progress, pattern: LeverPattern, mock: Progress): void {
    const next = progress.next();
    const badge = progress.badge();
    const done = tasks.filter((t) => progress.get(t.id)?.passed).length;
    let html = `${this.heading('시험 모드', '장비 이름부터 굴착까지 한 단계씩 배우세요. 모의평가는 진도와 관계없이 응시할 수 있습니다.')}
      <header>
        <div><b>교육 과정 · ${done} / ${tasks.length} 통과</b>
        <p class="sub">${badge ? badge.tier + ' · ' + badge.name : '기초와 복합 조작을 마치면 입문 운전자 등급을 받습니다.'}</p></div>
        ${next ? `<button class="primary" data-primary data-act="task" data-id="${next.id}">${done ? '이어서' : '교육 시작'} · ${esc(next.title)} →</button>` : '<b>전 과정 이수</b>'}
      </header>
      <div class="bar"><i style="width:${Math.round((done / tasks.length) * 100)}%"></i></div>
      <h2>바로 응시 <small>연습용 임시 규격 · 교육 진도와 별도 기록</small></h2>
      <div class="fields">${MOCKS.map(t => {
        const rec = mock.get(t.id);
        return `<button data-act="task" data-id="${t.id}"><b>${t.title}</b>
          <small>${rec ? (rec.passed ? '통과' : '재도전') + ' · 최고 ' + rec.best + '점' : t.summary}</small></button>`;
      }).join('')}</div>`;
    for (const lv of levels) {
      const list = tasks.filter((t) => t.level === lv.level);
      if (!list.length) continue;
      html += `<details ${next?.level === lv.level ? 'open' : ''}><summary>${lv.level + 1}교시 · ${esc(lv.name)} <small>${list.filter(t => progress.get(t.id)?.passed).length} / ${list.length}</small></summary>`;
      html += '<div class="tasks">';
      for (const t of list) {
        const rec = progress.get(t.id);
        const unlocked = progress.isUnlocked(t.id);
        const state = rec?.passed ? 'passed' : unlocked ? 'open' : 'locked';
        const mark = rec?.passed ? `통과 · 최고 ${rec.best}점` : rec ? `최고 ${rec.best}점` : unlocked ? '새 과제' : '잠김 · 앞 과제를 통과하면 열림';
        html += `
          <button class="task ${state}" data-act="task" data-id="${t.id}" ${unlocked ? '' : 'disabled'}
          >
            <span class="tid">${t.id}</span>
            <span class="tt"><b>${esc(t.title)}${t.provisional ? ' <em>임시 규격</em>' : ''}</b><small>${esc(t.summary)}</small></span>
            <span class="tm">${mark}</span>
          </button>`;
      }
      html += '</div></details>';
    }
    html += `
      <footer>
        <button data-act="pattern">레버 방식: ${pattern} <small>누르면 바뀜</small></button>
        <button data-act="reset" class="quiet">시험 기록 지우기</button>
      </footer>`;
    this.show(html, true);
  }

  /** 게임 모드 메뉴: 내 레벨과 경험치, 레벨별 스테이지 */
  simMenu(m: SimMenu, pattern: LeverPattern): void {
    const span = m.next ? m.next.xp - m.rank.xp : 1;
    const into = m.next ? m.xp - m.rank.xp : 1;
    const pick = recommendedJob(m.progress);
    const { cleared, medals } = careerStats(m.progress);
    const story = [
      '신입 기사로 첫 출근을 했습니다. 첫 작업장까지 장비를 옮기고 상차를 익히세요.',
      '산길 복구팀이 지원을 요청했습니다. 고개를 넘어 흙을 운반하세요.',
      '도심 공사팀에 합류했습니다. 도로 주행과 정밀 작업을 맡아 주세요.',
      '이제 현장 반장입니다. 남은 의뢰를 마치고 모든 현장에서 별 세 개에 도전하세요.',
    ];
    const goal = m.next ? `${m.next.name}까지 ${m.next.xp - m.xp} XP` : '최고 등급';
    let html = `${this.heading('게임 모드', cleared === m.stages.length ? '모든 의뢰를 마쳤습니다. 현장마다 별 세 개에 도전하세요.' : story[m.rank.level - 1])}
      <header>
        <div class="rank"><b>Lv.${m.rank.level} ${m.rank.name} · ${m.xp} XP</b>
        <span>${goal}　★ ${medals} / ${m.stages.length * 3}</span></div>
        ${pick ? `<button data-act="task" class="primary" data-primary data-id="${pick.id}">${m.progress.get(pick.id)?.passed ? '기록 경신' : '추천 의뢰'} · ${pick.title} →</button>` : '<b>모든 별 획득</b>'}
      </header>
      <div class="bar"><i style="width:${Math.round((into / span) * 100)}%"></i></div>
      <p class="hint">의뢰별 최고 점수의 합이 경험치입니다. 실패한 점수도 포함됩니다. 통과한 의뢰는 60 · 80 · 95점에 별을 받습니다.</p>
      <div class="options"><b>장비 도장</b>${PAINTS.map((p,i) => `<button data-act="paint" data-index="${i}" aria-pressed="${m.paint === p}" ${m.rank.level < p.level ? 'disabled' : ''}><i style="background:${p.color}"></i>${p.name}${p.level > m.rank.level ? ' · Lv.' + p.level : ''}</button>`).join('')}</div>`;
    const levelsInUse = [...new Set(m.stages.map((st) => st.level))].sort((a, b) => a - b);
    for (const lv of levelsInUse) {
      const open = lv <= m.rank.level;
      html += `<details ${(pick?.level ?? m.rank.level) === lv ? 'open' : ''}><summary>챕터 ${lv} · ${esc(m.levelNames[lv] ?? '')} <small>${open ? '열림' : `레벨 ${lv}부터 열림`}</small></summary><div class="tasks">`;
      for (const st of m.stages.filter((x) => x.level === lv)) {
        const rec = m.progress.get(st.id);
        const unlocked = m.unlocked(st);
        const n = rec?.passed ? m.stars(rec.best) : 0;
        const mark = rec ? `${'★'.repeat(n)}${'☆'.repeat(3 - n)} 최고 ${rec.best}점` : unlocked ? '새 의뢰' : '잠김';
        html += `
          <button class="task ${rec?.passed ? 'passed' : unlocked ? 'open' : 'locked'}" data-act="task" data-id="${st.id}"
            ${unlocked ? '' : 'disabled'}>
            <span class="tid">${st.id}</span>
            <span class="tt"><b>${esc(st.title)}</b><small>${esc(st.site.name)} · ${esc(st.summary)}</small></span>
            <span class="tm">${mark}</span>
          </button>`;
      }
      html += '</div></details>';
    }
    html += `
      <footer>
        <button data-act="pattern">레버 방식: ${pattern} <small>누르면 바뀜</small></button>
        <button data-act="reset" class="quiet">게임 기록 지우기</button>
      </footer>`;
    this.show(html, true);
  }

  // ── 과제 설명 ──
  brief(task: TaskDef, record: TaskRecord | null): void {
    const limit = task.timeLimit ? `${Math.floor(task.timeLimit / 60)}분${task.timeLimit % 60 ? ` ${task.timeLimit % 60}초` : ''}` : '없음';
    const help = { full: '단계 안내와 실수 알림', notices: '실수 알림만', none: '없음 (시험 방식)' }[task.coach];
    this.show(`
      <p class="sub">${MOCKS.includes(task) ? '모의평가' : STAGES.includes(task) ? '현장 의뢰' : '시험 교육'} · ${task.id}${task.provisional ? ' · <em>임시 규격</em>' : ''}</p>
      <h1>${esc(task.title)}</h1>
      ${DISPATCH[task.id] ? `<p class="dispatch">현장 반장　“${esc(DISPATCH[task.id])}”</p>` : ''}
      <ul class="brief">${task.brief.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>
      <div class="facts">
        <div><span>${STAGES.includes(task) ? '완료 기준' : '합격 기준'}</span><b>${esc(task.passText)}</b></div>
        <div><span>제한 시간</span><b>${limit}</b></div>
        ${task.quiz ? '' : `<div><span>화면 도움</span><b>${help}</b></div>`}
        <div><span>내 기록</span><b>${record ? `최고 ${record.best}점 · ${record.attempts}번 시도${record.passed ? ' · 통과' : ''}` : '첫 시도'}</b></div>
      </div>
      ${task.quiz ? '' : '<p class="hint">시작하면 안전벨트(<kbd>B</kbd>) → 시동(<kbd>R</kbd>) → 안전레버 해제(<kbd>F</kbd>) 순서로 준비합니다. 시간은 안전레버를 푼 뒤부터 잽니다.</p>'}
      <footer>
        <button data-act="begin" data-primary class="primary">시작 <kbd>Enter</kbd></button>
        <button data-act="menu" data-back>메뉴로 <kbd>Esc</kbd></button>
      </footer>`);
  }

  // ── 퀴즈 ──
  startQuiz(task: TaskDef): void {
    this.quiz = { questions: task.quiz!.map(shuffled), index: 0, correct: 0, answered: null };
    this.renderQuiz(task.title);
  }

  private quizTitle = '';

  private renderQuiz(title?: string): void {
    if (title) this.quizTitle = title;
    const qz = this.quiz!;
    const q = qz.questions[qz.index];
    const answered = qz.answered !== null;
    const right = qz.answered === q.answer;
    this.show(`
      <p class="sub">${esc(this.quizTitle)} · 문제 ${qz.index + 1} / ${qz.questions.length}</p>
      <h1 class="q">${esc(q.q)}</h1>
      <div class="choices">
        ${q.choices
          .map((c, i) => {
            const cls = !answered ? '' : i === q.answer ? 'right' : i === qz.answered ? 'wrong' : 'dim';
            return `<button class="choice ${cls}" data-act="choice" data-i="${i}" ${answered ? 'disabled' : ''}><kbd>${i + 1}</kbd> ${esc(c)}</button>`;
          })
          .join('')}
      </div>
      ${answered ? `<p class="why ${right ? 'right' : 'wrong'}"><b>${right ? '맞았습니다.' : '틀렸습니다.'}</b> ${esc(q.why)}</p>` : '<p class="hint">보기를 누르거나 숫자 키로 고르세요</p>'}
      <footer>
        ${answered ? `<button data-act="quizNext" data-primary class="primary">${qz.index + 1 < qz.questions.length ? '다음 문제' : '결과 보기'} <kbd>Enter</kbd></button>` : ''}
        <button data-act="menu" data-back>그만두기 <kbd>Esc</kbd></button>
      </footer>`);
  }

  private answer(i: number): void {
    const qz = this.quiz;
    if (!qz || qz.answered !== null || i < 0 || i >= qz.questions[qz.index].choices.length) return;
    qz.answered = i;
    if (i === qz.questions[qz.index].answer) qz.correct++;
    this.renderQuiz();
  }

  private quizNext(): void {
    const qz = this.quiz;
    if (!qz || qz.answered === null) return;
    if (qz.index + 1 < qz.questions.length) {
      qz.index++;
      qz.answered = null;
      this.renderQuiz();
    } else {
      this.quiz = null;
      this.onAction({ act: 'quizDone', correct: qz.correct, total: qz.questions.length });
    }
  }

  // ── 일시 정지 ──
  pause(title: string): void {
    this.show(`
      <p class="sub">일시 정지</p>
      <h1>${esc(title)}</h1>
      <footer class="col">
        <button data-act="resume" data-primary data-back class="primary">계속하기 <kbd>Enter</kbd></button>
        <button data-act="retry">처음부터 다시</button>
        <button data-act="menu">메뉴로 나가기</button>
        <button data-act="tab" data-tab="home">모드 선택</button>
      </footer>`);
  }

  // ── 결과 ──
  result(
    task: TaskDef,
    score: Score,
    record: TaskRecord,
    next: TaskDef | null,
    newBadge: string | null,
    extra: ResultExtra = { notes: [], cycles: [] },
  ): void {
    const cycles = extra.cycles.length
      ? `<h2>사이클별 기록</h2>
        <table class="score cycles">
          <tr><th>#</th><th>결과</th><th>시간</th><th>쏟음</th><th>구역 밖</th><th>떨어뜨림</th></tr>
          ${extra.cycles
            .map(
              (c, i) => `<tr class="${c.valid ? '' : 'bad'}">
                <td>${i + 1}</td>
                <td>${c.valid ? '인정' : c.fault === 'open' ? '진행 중' : (FAULT_LABEL[c.fault] ?? '세지 않음')}</td>
                <td>${c.valid ? `${c.time.toFixed(1)}초` : '—'}</td>
                <td>${c.dumped.toFixed(2)}</td><td>${c.spilled.toFixed(2)}</td><td>${c.returned.toFixed(2)}</td>
              </tr>`,
            )
            .join('')}
        </table>
        <p class="hint">"진행 중"은 과제가 끝날 때 아직 마치지 못한 사이클입니다. 그 흙도 위 채점의 흘림 합계에는 들어갑니다.</p>`
      : '';
    const notes = extra.notes.length
      ? `<h2>과제 중 나온 실수 알림</h2><ul class="notes">${extra.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`
      : '';
    const game = STAGES.includes(task);
    const verdict = game ? (score.pass ? '의뢰 완료' : '의뢰 실패') : score.pass ? '합격' : score.fatal ? '실격 (점수와 상관없이 불합격)' : '불합격';
    this.show(`
      <p class="sub">${MOCKS.includes(task) ? '모의평가' : STAGES.includes(task) ? '현장 의뢰' : '시험 교육'} · ${task.id} · ${esc(task.title)}${task.provisional ? ' · <em>임시 규격</em>' : ''}</p>
      <div class="verdict ${score.pass ? 'pass' : 'fail'}">
        <b>${verdict}</b>
        <span>${score.total}점 <small>/ 100 · ${game ? '목표' : '합격선'} ${score.passScore}점</small></span>
      </div>
      ${score.fatal ? `<p class="why wrong"><b>실격 사유:</b> ${esc(score.fatal)}</p>` : ''}
      <table class="score">
        ${score.items
          .map(
            (it) => `<tr>
              <th>${esc(it.label)}</th>
              <td class="pts ${it.points >= it.max ? 'full' : it.points < it.max * 0.5 ? 'low' : ''}">${it.points} <small>/ ${it.max}</small></td>
              <td>${esc(it.detail)}</td>
            </tr>`,
          )
          .join('')}
      </table>
      ${cycles}
      ${notes}
      <p class="sub">내 기록: 최고 ${record.best}점 · ${record.attempts}번 시도</p>
      ${newBadge ? `<p class="why right">${esc(newBadge)}</p>` : ''}
      <footer>
        ${score.pass && next ? `<button data-act="next" data-primary class="primary">${game ? next === task ? '기록 경신' : '추천 의뢰' : '다음 과제'} · ${esc(next.title)} <kbd>Enter</kbd></button>` : ''}
        <button data-act="retry" ${score.pass && next ? '' : 'data-primary class="primary"'}>다시 하기${score.pass && next ? '' : ' <kbd>Enter</kbd>'}</button>
        <button data-act="menu" data-back>메뉴로 <kbd>Esc</kbd></button>
      </footer>`);
  }
}
