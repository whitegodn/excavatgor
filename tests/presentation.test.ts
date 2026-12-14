import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { shoePose } from '../src/app/view/trackPath';

describe('궤도 주행', () => {
  const length = 3.6;
  const radius = 0.35;
  const loop = 2 * (length + Math.PI * radius);
  const pose = (s: number) => shoePose(s, length, radius);

  it('전진할 때 위는 앞으로, 접지면은 뒤로 움직인다', () => {
    expect(pose(1.1).z - pose(1).z).toBeCloseTo(0.1);
    expect(pose(loop / 2 + 1.1).z - pose(loop / 2 + 1).z).toBeCloseTo(-0.1);
  });

  it('정방향과 역방향 모두 곡선 연결부에서 위치가 튀지 않는다', () => {
    for (const s of [0, length, loop / 2, loop / 2 + length, loop]) {
      const a = pose(s - 0.0001);
      const b = pose(s + 0.0001);
      expect(Math.hypot(a.y - b.y, a.z - b.z)).toBeCloseTo(0.0002, 6);
      expect(Math.cos(a.angle - b.angle)).toBeCloseTo(1, 5);
    }
  });
});

describe('녹음 리소스', () => {
  it.each(['diesel', 'tracks', 'hydraulics', 'scoop', 'gravel', 'starter', 'coupler'])(
    '%s 파일의 PCM 형식과 신호 레벨을 확인한다',
    (name) => {
      const buf = readFileSync('public/audio/' + name + '.wav');
      expect(buf.toString('ascii', 0, 4)).toBe('RIFF');
      expect(buf.toString('ascii', 8, 12)).toBe('WAVE');
      expect(buf.readUInt16LE(20)).toBe(1);
      expect(buf.readUInt16LE(22)).toBe(1);
      expect(buf.readUInt32LE(24)).toBe(32000);
      expect(buf.readUInt16LE(34)).toBe(16);
      const start = buf.indexOf('data') + 8;
      expect(buf.readUInt32LE(start - 4)).toBe(buf.length - start);
      let power = 0;
      for (let i = start; i < buf.length; i += 2) power += (buf.readInt16LE(i) / 32768) ** 2;
      const rms = Math.sqrt((power * 2) / (buf.length - start));
      expect(rms).toBeGreaterThan(0.12);
      expect(rms).toBeLessThan(0.25);
      if (!['starter', 'coupler'].includes(name)) {
        expect(Math.abs(buf.readInt16LE(start) - buf.readInt16LE(buf.length - 2))).toBeLessThan(9000);
      }
    },
  );
});
