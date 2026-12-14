import { GamepadInput } from '../core/input/gamepad';
import { type KeyAction, KeyboardInput } from '../core/input/keyboard';
import {
  commandToLevers,
  keysToTargets,
  type LeverAxes,
  type LeverPattern,
  LeverRamp,
  leversToCommand,
  mergeAxes,
  zeroAxes,
} from '../core/input/levers';
import { finalize, type Score, scoreItem } from '../core/scoring/score';
import { type Command, DT, SIM_HZ } from '../core/sim/command';
import { clamp } from '../core/sim/math';
import { LEVELS, PROVISIONAL_HURDLE, taskById, TASKS } from '../curriculum/excavatorLicense';
import { CycleObjective } from '../curriculum/objectives/cycleObjective';
import { GateWatch } from '../curriculum/objectives/gate';
import { PassObjective } from '../curriculum/objectives/passObjective';
import { DriveObjective } from '../curriculum/objectives/driveObjective';
import { TruckObjective } from '../curriculum/objectives/truckObjective';
import { careerStats, FIELDS, MOCKS, PAINTS, recommendedJob, type PlayMode } from '../curriculum/modes';
import { EXAM_YARD } from '../sites/simSites';
import { Progress } from '../curriculum/progress';
import { nextRank, SIM_LEVEL_NAMES, simRank, simXp, STAGES, stageById, stageUnlocked, stars } from '../curriculum/simulatorMode';
import type { Objective, TaskDef } from '../curriculum/task';
import { Autopilot } from '../equipment/excavator/autopilot';
import { ExcavatorSim } from '../equipment/excavator/excavatorSim';
import { TRAINING_YARD } from '../sites/site';
import { SimAudio } from './audio';
import { Coach } from './coach';
import { Hud } from './hud';
import { promptFor } from './prompt';
import { type ResultExtra, type ScreenAction, Screens } from './screens';
import type { World } from './view/world';

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const storage = safeStorage();
const canvas = document.getElementById('view') as HTMLCanvasElement;
let sim = new ExcavatorSim(TRAINING_YARD);
let world: World;
const hud = new Hud(document.getElementById('hud')!);
const screens = new Screens(document.getElementById('screen')!);
const coach = new Coach();
/** 자유 연습에서 O 키로 켜는 버킷 통과 구역. 켜져 있으면 접촉과 통과를 알려 준다 */
let practiceGate: GateWatch | null = null;
const audio = new SimAudio();
// 브라우저는 사용자가 키나 마우스를 누른 뒤에만 소리를 허용한다
for (const ev of ['keydown', 'pointerdown']) window.addEventListener(ev, () => audio.start(), { passive: true });
audio.muted = storage?.getItem('excavator-mute') === '1';
/** 알림이 새로 뜰 때 알림음을 내기 위해 직전 알림을 기억한다 */
let lastNotice: unknown = null;
const progress = new Progress(TASKS, storage);
// 기존 스테이지 저장 키를 유지해 게임 기록을 승계한다.
const simProgress = new Progress(STAGES, storage, 'excavator-sim-v1');
const mockProgress = new Progress(MOCKS, storage, 'excavator-mock-v1');
let tab: PlayMode | 'home' = 'home';
let field = FIELDS[0];
let paint = PAINTS.find(p => p.name === storage?.getItem('excavator-paint') && p.level <= simRank(simXp(simProgress)).level) ?? PAINTS[0];
let startCab = false;
let guided = true;
const isStage = (t: TaskDef) => STAGES.includes(t);

/** 지금까지 장비에 들어간 모든 명령. 이것만 있으면 훈련 전체를 다시 재생할 수 있다. */
let log: Command[] = [];

const switches = { engineOn: false, locked: true, rpm: 8, belt: false, horn: false, fast: false };
let pattern: LeverPattern = storage?.getItem('excavator-pattern') === 'SAE' ? 'SAE' : 'ISO';
let demo: Autopilot | null = null;
let levers: LeverAxes = zeroAxes();
let verify = '—';
let gamepadUsed = false;
let coachOn = true;

/**
 * menu: 과정 메뉴 / brief: 과제 설명 / quiz: 퀴즈 / play: 조작 중 / paused: 일시 정지 / result: 결과.
 * 장비는 play일 때만 움직인다.
 */
type Mode = 'loading' | 'menu' | 'brief' | 'quiz' | 'play' | 'paused' | 'result';
let mode: Mode = 'menu';
/** 지금 하는 과제. 자유 연습이면 null */
let task: TaskDef | null = null;
let objective: Objective | null = null;
/** 설명 화면에 띄워 둔 과제 */
let chosen: TaskDef | null = null;
/** 과제가 끝난 뒤 결과 화면을 띄우기까지 남은 틱 (마지막 알림을 볼 시간) */
let finishIn = -1;

const keyboard = new KeyboardInput(window);
const ramp = new LeverRamp();
const gamepad = new GamepadInput();

// ── 화면 전환 ──

function openMenu(): void {
  mode = 'menu';
  demo = null;
  const rank = simRank(simXp(simProgress));
  if (tab === 'home') {
    screens.home(TASKS.filter(t => progress.get(t.id)?.passed).length, TASKS.length, rank.name, simProgress);
    return;
  }
  if (tab === 'sandbox') {
    screens.sandbox(pattern, startCab, guided);
    return;
  }
  if (tab === 'exam') {
    screens.menu(LEVELS, TASKS, progress, pattern, mockProgress);
    return;
  }
  const xp = simXp(simProgress);
  screens.simMenu(
    {
      stages: STAGES,
      levelNames: SIM_LEVEL_NAMES,
      progress: simProgress,
      xp,
      rank,
      paint,
      next: nextRank(xp),
      unlocked: (st) => stageUnlocked(st, simProgress),
      stars,
    },
    pattern,
  );
}

function openBrief(t: TaskDef): void {
  mode = 'brief';
  chosen = t;
  screens.brief(t, (isStage(t) ? simProgress : MOCKS.includes(t) ? mockProgress : progress).get(t.id));
}

/** 과제(또는 자유 연습)를 처음 상태에서 시작한다 */
async function begin(t: TaskDef | null): Promise<void> {
  if (mode === 'loading') return;
  task = t;
  demo = null;
  finishIn = -1;
  if (t?.quiz) {
    objective = null;
    mode = 'quiz';
    screens.startQuiz(t);
    return;
  }
  sim = new ExcavatorSim(t?.site ?? field.site, undefined, t?.start);
  // 메뉴와 퀴즈에서는 3D 엔진과 현장 에셋이 필요하지 않다.
  if (!world) {
    mode = 'loading';
    screens.loading();
    try {
      const { World } = await import('./view/world');
      const initial = new World(canvas, sim, sim.site);
      const quality = storage?.getItem('excavator-quality');
      if (quality === 'low' || quality === 'medium' || quality === 'high') initial.setQuality(quality);
      world = initial;
      world.engine.runRenderLoop(frame);
    } catch (err) {
      console.error(err);
      mode = 'menu';
      screens.loadFailed();
      return;
    }
  } else {
    world.setSim(sim);
  }
  coachOn = t ? true : guided;
  hud.prepare(!t || isStage(t));
  Object.assign(ramp.axes, zeroAxes());
  levers = zeroAxes();
  keyboard.keys.clear();
  objective = t?.create?.(sim) ?? null;
  // 매번 시동이 꺼지고 안전레버가 잠긴 상태에서 시작한다
  Object.assign(switches, { engineOn: false, locked: true, rpm: 8, belt: false, horn: false, fast: false });
  log = [];
  verify = '—';
  coach.reset();
  // 도움 없는 과제(시험 방식)에서는 코치가 화면에 말하지 않고 기록만 한다. 기록은 결과 화면에 나온다
  coach.muted = t?.coach === 'none';
  // 통과 구역이 있는 과제에서는 닿기 전에 미리 알려 준다 (시험 방식에서는 기록만 남는다)
  coach.gate = objective instanceof CycleObjective ? objective.watch : null;
  practiceGate = !t && field.site === EXAM_YARD ? new GateWatch(PROVISIONAL_HURDLE) : null;
  world.setPaint(t && isStage(t) ? paint.color : PAINTS[0].color);
  if ((!t && startCab) !== (world.cameraMode === 'cab')) world.toggleCamera();
  last = performance.now();
  acc = 0;
  mode = 'play';
  screens.hide();
}

function showResult(score: Score, extra?: ResultExtra): void {
  const t = task!;
  mode = 'result';
  if (MOCKS.includes(t)) {
    mockProgress.record(t.id, score);
    screens.result(t, score, mockProgress.get(t.id)!, MOCKS[MOCKS.indexOf(t) + 1] ?? null, null, extra);
    return;
  }
  if (isStage(t)) {
    // 게임 모드: 경험치가 오르고, 레벨이 오르면 새 스테이지가 열린다
    const before = simXp(simProgress);
    const first = simProgress.record(t.id, score);
    const after = simXp(simProgress);
    const up = simRank(after).level > simRank(before).level;
    const gained = after - before;
    const rank = simRank(after);
    const reward = up
      ? `경험치 +${gained} · ${rank.name} 승급! ${PAINTS[rank.level - 1].name} 도장 해금`
      : `경험치 +${gained} · 누적 ${after} XP`;
    const stats = careerStats(simProgress);
    const ending = first && stats.cleared === STAGES.length ? '모든 현장의 의뢰를 마쳤습니다! ' : '';
    const news = ending + reward + (score.pass ? ` · 이번 의뢰 ★ ${stars(score.total)}/3` : '');
    const next = recommendedJob(simProgress, t);
    screens.result(t, score, simProgress.get(t.id)!, next, news, extra);
    return;
  }
  const before = progress.badge();
  progress.record(t.id, score);
  const after = progress.badge();
  const i = TASKS.indexOf(t);
  const next = i + 1 < TASKS.length && progress.isUnlocked(TASKS[i + 1].id) ? TASKS[i + 1] : null;
  screens.result(t, score, progress.get(t.id)!, next, !before && after ? `${after.tier} 등급 "${after.name}"을 얻었습니다` : null, extra);
}

function finishTask(): void {
  const t = task!;
  const o = objective!;
  showResult(finalize(t.score!(o.metrics(sim), o), o.fatal, t.passScore), {
    notes: [...coach.log].map(([text, n]) => (n > 1 ? `${text} (${n}번)` : text)),
    cycles: o instanceof CycleObjective ? o.history(sim) : [],
  });
}

screens.onAction = (a: ScreenAction) => {
  switch (a.act) {
    case 'task': {
      const mock = MOCKS.find(m => m.id === a.id);
      if (mock) { openBrief(mock); break; }
      const st = stageById(a.id);
      const t = taskById(a.id);
      if (st && stageUnlocked(st, simProgress)) openBrief(st);
      else if (t && progress.isUnlocked(t.id)) openBrief(t);
      break;
    }
    case 'tab':
      tab = a.tab;
      openMenu();
      break;
    case 'paint':
      if (a.paint.level <= simRank(simXp(simProgress)).level) {
        paint = a.paint;
        storage?.setItem('excavator-paint', paint.name);
        openMenu();
      }
      break;
    case 'camera':
      startCab = !startCab;
      openMenu();
      break;
    case 'guide':
      guided = !guided;
      openMenu();
      break;
    case 'free':
      field = FIELDS[a.index] ?? FIELDS[0];
      begin(null);
      break;
    case 'begin':
      if (chosen) begin(chosen);
      break;
    case 'menu':
      openMenu();
      break;
    case 'retry':
      begin(task);
      break;
    case 'next': {
      if (task && (isStage(task) || MOCKS.includes(task))) {
        const next = isStage(task) ? recommendedJob(simProgress, task) : MOCKS[MOCKS.indexOf(task) + 1];
        if (next) openBrief(next);
        else openMenu();
        break;
      }
      const i = task ? TASKS.indexOf(task) : -1;
      if (i >= 0 && i + 1 < TASKS.length) openBrief(TASKS[i + 1]);
      else openMenu();
      break;
    }
    case 'resume':
      mode = 'play';
      screens.hide();
      break;
    case 'pattern':
      pattern = pattern === 'ISO' ? 'SAE' : 'ISO';
      storage?.setItem('excavator-pattern', pattern);
      openMenu();
      break;
    case 'reset':
      if (window.confirm(tab === 'exam' ? '교육 및 모의평가 기록을 모두 지울까요?' : '게임 기록과 도장 해금을 초기화할까요?')) {
        if (tab === 'exam') {
          progress.reset();
          mockProgress.reset();
        } else if (tab === 'game') {
          simProgress.reset();
          paint = PAINTS[0];
          storage?.removeItem('excavator-paint');
        }
        openMenu();
      }
      break;
    case 'quizDone': {
      const t = task!;
      const item = scoreItem('quiz', '정답', 100, a.correct / a.total, `${a.total}문제 중 ${a.correct}문제 정답`);
      showResult(finalize([item], null, t.passScore));
      break;
    }
  }
};

// ── 키 입력 ──

keyboard.onAction = (action: KeyAction) => {
  if (mode !== 'play') {
    if (action === 'confirm') screens.confirm();
    else if (action === 'pause') screens.back();
    return;
  }
  switch (action) {
    case 'belt':
      if (!demo) switches.belt = !switches.belt;
      break;
    case 'gate':
      if (task || demo || (sim.site !== TRAINING_YARD && sim.site !== EXAM_YARD)) coach.say(sim, 'noGate', '통과 구역은 시뮬레이션 모드의 평지 연습장과 시험장에서 사용할 수 있습니다', 'warn', 4);
      else {
        practiceGate = practiceGate ? null : new GateWatch(PROVISIONAL_HURDLE);
        coach.say(
          sim,
          'gate',
          practiceGate
            ? `버킷 통과 구역을 세웠습니다. 선회할 때 버킷이 줄(${PROVISIONAL_HURDLE.height.toFixed(1)}m)과 제한선(${(PROVISIONAL_HURDLE.top ?? 0).toFixed(1)}m) 사이로 지나가게 하세요`
            : '버킷 통과 구역을 치웠습니다',
          'good',
          6,
          0,
        );
      }
      break;
    case 'mute':
      storage?.setItem('excavator-mute', audio.toggleMute() ? '1' : '0');
      coach.say(sim, 'mute', audio.muted ? '소리 끔' : '소리 켬', 'good', 2, 0);
      break;
    case 'quality': {
      const q = world.cycleQuality();
      storage?.setItem('excavator-quality', q.quality);
      coach.say(sim, 'quality', `그래픽 품질: ${q.name}`, 'good', 2, 0);
      break;
    }
    case 'fast':
      switches.fast = !switches.fast;
      coach.say(sim, 'fast', switches.fast ? '주행 고속 단' : '주행 저속 단', 'good', 2, 0);
      break;
    case 'engine':
      if (demo) break;
      switches.engineOn = !switches.engineOn;
      // 시동을 끄면 안전레버도 잠근 상태로 되돌린다
      if (!switches.engineOn) switches.locked = true;
      break;
    case 'lock':
      if (demo) break;
      if (!switches.engineOn) {
        coach.say(sim, 'lockFirst', '먼저 시동을 거세요 [R]. 안전레버는 시동을 건 뒤에 해제합니다');
        break;
      }
      switches.locked = !switches.locked;
      break;
    case 'rpmUp':
      switches.rpm = clamp(switches.rpm + 1, 1, 10);
      break;
    case 'rpmDown':
      switches.rpm = clamp(switches.rpm - 1, 1, 10);
      break;
    case 'camera':
      world.toggleCamera();
      break;
    case 'details':
      hud.toggleDetails();
      break;
    case 'help':
      hud.toggleHelp();
      break;
    case 'dev':
      hud.toggleDev();
      break;
    case 'coach':
      coachOn = !coachOn;
      break;
    case 'levers':
      hud.toggleLevers();
      break;
    case 'pattern':
      pattern = pattern === 'ISO' ? 'SAE' : 'ISO';
      storage?.setItem('excavator-pattern', pattern);
      break;
    case 'demo':
      // 시범은 자유 연습에서만 본다
      if (task || sim.site !== TRAINING_YARD) coach.say(sim, 'noDemo', '시범은 시뮬레이션 모드의 평지 연습장에서 볼 수 있습니다', 'warn', 3);
      else if (demo) endDemo();
      else startDemo();
      break;
    case 'verify':
      verify = verifyReplay();
      break;
    case 'restart':
      begin(task);
      break;
    case 'pause':
      mode = 'paused';
      screens.pause(task ? `${task.id} ${task.title}` : '자유 작업 · ' + sim.site.name);
      break;
    case 'confirm':
    case 'horn':
      break;
    default:
      break;
  }
};

// 퀴즈 보기는 숫자 키로도 고른다
window.addEventListener('keydown', (e) => {
  if (mode === 'quiz' && /^(Digit|Numpad)[1-4]$/.test(e.code)) screens.digit(Number(e.code.slice(-1)));
});

/** 시범은 항상 처음 상태에서 시작하고, 끝나면 다시 처음 상태로 되돌려 내 기록과 섞이지 않게 한다 */
function startDemo(): void {
  begin(null);
  demo = new Autopilot(1);
  Object.assign(switches, { engineOn: true, locked: false, belt: true });
}

function endDemo(): void {
  begin(null);
  coach.say(sim, 'demoEnd', '시범이 끝났습니다. 지형과 기록을 처음 상태로 되돌렸습니다. 이제 직접 해 보세요', 'good', 7);
}

/** 기록된 입력을 새 장비에 처음부터 다시 넣어, 지금 상태와 같은 결과가 나오는지 확인한다. */
function verifyReplay(): string {
  const fresh = new ExcavatorSim(task?.site ?? field.site, undefined, task?.start);
  for (const cmd of log) fresh.step(cmd);
  const same = fresh.hash() === sim.hash();
  return `${same ? '일치' : '불일치'} (${(log.length * DT).toFixed(0)}초 분량)`;
}

// ── 한 틱 ──

function tick(): void {
  if (mode !== 'play') return;
  switches.horn = keyboard.keys.has('Space');
  ramp.update(keysToTargets(keyboard.keys), DT);
  const pad = gamepad.read();
  if (gamepad.lastActive) gamepadUsed = true;
  else if (keyboard.keys.size > 0) gamepadUsed = false;
  const manual = mergeAxes(ramp.axes, pad);
  let cmd: Command;
  if (demo) {
    cmd = demo.next(sim);
    levers = commandToLevers(cmd, pattern);
  } else {
    cmd = leversToCommand(manual, pattern, switches);
    levers = manual;
  }
  log.push(cmd);
  sim.step(cmd);
  world.stepSoil(sim);

  if (demo) {
    if (demo.done) endDemo();
    return;
  }
  // 굴착 코치는 자유 연습과 굴착·상차 과제에서만 쓴다. 공중 조작·절차·주행 과제에는 맞지 않는 조언이다
  if ((!task && !sim.site.hideZones && coachOn) || objective instanceof CycleObjective || objective instanceof TruckObjective) coach.update(sim, cmd, pattern);
  else coach.expire(sim);
  if (!task && practiceGate) {
    const event = practiceGate.update(sim);
    if (event?.kind === 'pass') coach.say(sim, 'gatePass', `통과 구역을 깨끗하게 지나갔습니다 (${practiceGate.passes}번째)`, 'good', 3, 0);
    else if (event) coach.push(sim, practiceGate.message(event), 'warn');
  }
  if (objective) {
    objective.update(sim, cmd);
    for (const e of objective.events.splice(0)) coach.push(sim, e.text, e.kind);
    if (objective.done && finishIn < 0) finishIn = Math.round(1.2 * SIM_HZ);
  }
  if (finishIn > 0 && --finishIn === 0) finishTask();
}

/** 화면 가운데 위 "지금 할 일" */
function promptText(): string {
  return promptFor({
    sim,
    task,
    objective,
    belt: switches.belt,
    engineOn: switches.engineOn,
    locked: switches.locked,
    pattern,
    coachOn,
    demo: demo ? demo.phaseLabel : null,
  });
}

let last = performance.now();
let acc = 0;
let fps = 60;

function frame(): void {
  if (mode !== 'play') {
    last = performance.now();
    audio.update({ sim, active: false, cab: false, engineOn: false, rpm: switches.rpm, horn: false });
    return;
  }
  const now = performance.now();
  const elapsed = Math.min(0.25, (now - last) / 1000);
  last = now;
  if (elapsed > 0) fps += (1 / elapsed - fps) * 0.05;
  acc += elapsed;
  let steps = 0;
  while (acc >= DT && steps < 8) {
    tick();
    acc -= DT;
    steps++;
  }
  if (steps === 8) acc = 0;
  draw();
}

function draw(): void {
  const running = mode === 'play' && switches.engineOn;
  world.sync(sim, { levers, locked: demo ? false : switches.locked, rpm: demo ? 10 : switches.rpm, engineOn: running });
  audio.update({ sim, active: mode === 'play', cab: world.cameraMode === 'cab', engineOn: running, rpm: demo ? 10 : switches.rpm, horn: mode === 'play' && switches.horn });
  if (coach.notice !== lastNotice) {
    lastNotice = coach.notice;
    if (coach.notice && mode === 'play') audio.blip(coach.notice.kind);
  }
  world.syncMarkers(objective ? objective.markers(sim) : practiceGate ? [{ kind: 'bar', ...practiceGate.gate }] : []);
  hud.update({
    sim,
    belt: demo ? true : switches.belt,
    engineOn: switches.engineOn,
    locked: switches.locked,
    rpm: demo ? 10 : switches.rpm,
    pattern,
    inputMode: gamepadUsed ? '조이스틱' : '키보드',
    fast: switches.fast,
    camera: world.cameraMode,
    levers,
    fine: keyboard.fine && !demo,
    prompt: promptText(),
    notice: coach.notice,
    siteName: sim.site.name,
    showDig: !sim.site.hideZones && !(objective instanceof DriveObjective),
    tags: world.cabTags(),
    depthTag: demo ? null : world.depthTag(sim),
    task:
      task && objective
        ? {
            title: `${task.id} ${task.title}`,
            lines: objective.lines(sim),
            time: objective.time,
            limit: task.timeLimit,
          }
        : null,
    focus: objective ? objective.focus() : null,
    hurdle:
      objective instanceof CycleObjective
        ? objective.hurdle
        : objective instanceof PassObjective
          ? objective.gate
          : !task && practiceGate
            ? practiceGate.gate
            : null,
    fps,
    verify,
  });
  world.render();
}

openMenu();

// 개발·자동 점검용 손잡이
Object.assign(window, {
  __dev: {
    get sim() {
      return sim;
    },
    get objective() {
      return objective;
    },
    get world() { return world; },
    switches,
    progress,
    simProgress,
    /** 화면 갱신과 무관하게 n틱을 진행하고 한 번 그린다 */
    advance(n: number) {
      for (let i = 0; i < n; i++) tick();
      if (world) draw();
    },
    /** 과제를 바로 시작한다. id가 없으면 자유 연습 */
    start(id?: string) {
      const t = id ? taskById(id) ?? stageById(id) ?? MOCKS.find(m => m.id === id) : null;
      tab = t ? isStage(t) ? 'game' : 'exam' : 'sandbox';
      field = FIELDS[0];
      return begin(t ?? null);
    },
    startDemo: async () => {
      if (!demo) {
        field = FIELDS[0];
        tab = 'sandbox';
        if (!world) await begin(null);
        if (world) startDemo();
      }
    },
    verify: verifyReplay,
    state() {
      return {
        mode, tab,
        task: task?.id ?? null,
        time: sim.time,
        load: sim.load,
        dumped: sim.dumped,
        spilled: sim.spilled,
        returned: sim.returned,
        cycles: sim.cycles,
        lastCycleTime: sim.lastCycleTime,
        error: sim.conservationError(),
        swingDeg: (sim.swing * 180) / Math.PI,
        engineOn: switches.engineOn,
        locked: switches.locked,
        belt: switches.belt,
        demo: demo ? demo.phaseLabel : null,
        notice: coach.notice?.text ?? null,
        objectiveDone: objective?.done ?? null,
        logTicks: log.length,
        fps,
      };
    },
  },
});
