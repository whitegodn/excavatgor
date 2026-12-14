const clips = ['diesel', 'starter', 'hydraulics', 'tracks', 'scoop', 'gravel', 'coupler'] as const;
type Clip = (typeof clips)[number];
type Loop = Exclude<Clip, 'starter' | 'coupler'>;

export class Recordings {
  private buffers = new Map<Clip, AudioBuffer>();
  private loops = new Map<Loop, { source: AudioBufferSourceNode; gain: GainNode }>();
  private bus: GainNode;
  private filter: BiquadFilterNode;
  private started = -Infinity;
  private engine = false;
  private lastImpact = -Infinity;

  constructor(
    private ctx: AudioContext,
    out: AudioNode,
  ) {
    this.bus = ctx.createGain();
    this.bus.gain.value = 0;
    this.filter = ctx.createBiquadFilter();
    this.filter.Q.value = -3;
    this.bus.connect(this.filter).connect(out);
    for (const name of clips) void this.load(name);
  }

  private async load(name: Clip) {
    try {
      const response = await fetch(`/audio/${name}.wav`);
      if (!response.ok) throw new Error(response.statusText);
      const buffer = await this.ctx.decodeAudioData(await response.arrayBuffer());
      this.buffers.set(name, buffer);
    } catch (error) {
      console.warn(`녹음 파일을 불러오지 못해 합성음을 사용합니다 (${name})`, error);
    }
  }

  private hit(name: 'starter' | 'coupler', volume: number) {
    const buffer = this.buffers.get(name);
    if (!buffer) return false;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    const g = this.ctx.createGain();
    g.gain.value = volume;
    source.connect(g).connect(this.bus);
    source.start();
    return true;
  }

  impact() {
    const now = this.ctx.currentTime;
    if (now - this.lastImpact < 0.35) return true;
    this.lastImpact = now;
    return this.hit('coupler', 0.37);
  }

  // 일시 정지 후 재개할 때는 시동 소리를 다시 내지 않는다.
  update(active: boolean, engineOn: boolean, cab: boolean) {
    const now = this.ctx.currentTime;
    this.bus.gain.setTargetAtTime(active ? (cab ? 0.75 : 1) : 0, now, 0.04);
    this.filter.frequency.setTargetAtTime(cab ? 1700 : 13500, now, 0.09);
    if (!active) return;
    if (engineOn && !this.engine && this.hit('starter', 0.95)) this.started = now;
    this.engine = engineOn;
  }

  mix(name: Loop, level: number, speed: number): boolean {
    const buffer = this.buffers.get(name);
    if (!buffer) return false;
    const now = this.ctx.currentTime;
    let pair = this.loops.get(name);
    if (!pair) {
      if (level <= 0) return true;
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.playbackRate.value = speed;
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      source.connect(gain).connect(this.bus);
      source.start();
      pair = { source, gain };
      this.loops.set(name, pair);
    }
    const fade = name === 'diesel' ? Math.min(1, Math.max(0, (now - this.started - 0.4) * 2)) : 1;
    pair.gain.gain.setTargetAtTime(level * fade, now, name === 'diesel' ? 0.14 : 0.065);
    pair.source.playbackRate.setTargetAtTime(speed, now, 0.12);
    return true;
  }
}
