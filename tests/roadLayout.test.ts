import { describe, expect, it } from 'vitest';
import { FLAT_COURSE, ROAD_COURSE } from '../src/sites/simSites';
import { roadJoints, softenCorners } from '../src/app/view/roadLayout';
import { readFileSync } from 'node:fs';

describe('도로와 보도', () => {
  it.each([FLAT_COURSE, ROAD_COURSE])('$name의 모든 구간은 꺾이는 지점에서도 폭이 일정하다', (site) => {
    const path = [site.start, ...site.route!],
      joints = roadJoints(path);
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1],
        b = path[i],
        dx = b.x - a.x,
        dz = b.z - a.z;
      for (const d of [-3.54, 0, 3.54]) {
        for (const j of [i - 1, i]) {
          const p = joints[j](d);
          expect(((p.x - a.x) * dz - (p.z - a.z) * dx) / Math.hypot(dx, dz)).toBeCloseTo(d);
        }
      }
    }
  });
  it('도심 순환 코스 끝과 시작이 이어진다', () => {
    const joints = roadJoints([ROAD_COURSE.start, ...ROAD_COURSE.route!]);
    for (const d of [-9.1, -3.54, 3.54, 9.1]) {
      const edge = softenCorners(joints.map((p) => p(d)));
      expect(edge.at(-1)).toEqual(edge[0]);
      expect(joints.at(-1)!(d)).toEqual(joints[0](d));
    }
  });
  it('연속한 중복 좌표는 건너뛴다', () => {
    const a = { x: 1, z: 1 },
      b = { x: 1, z: 3 };
    expect(roadJoints([a, a, b])[1](2)).toEqual({ x: 3, z: 3 });
    expect(roadJoints([a, a])).toHaveLength(0);
  });
});

describe('현장 GLB', () => {
  it.each([
    'ash',
    'aspen',
    'pine',
    'shrub',
    'construction-worker-character',
    'female-construction-worker',
    'silver-sedan-car',
    'steel-wheelbarrow',
    'portable-cement-mixer',
  ])('%s의 모델과 질감은 파일에 내장되어 있다', (id) => {
    const file = readFileSync('public/assets/site/' + id + '.glb');
    expect(file.toString('ascii', 0, 4)).toBe('glTF');
    expect(file.readUInt32LE(8)).toBe(file.length);
    const model = JSON.parse(file.toString('utf8', 20, 20 + file.readUInt32LE(12)));
    expect(model.images.length).toBeGreaterThan(0);
    for (const img of model.images) expect(img.bufferView).toBeDefined();
    for (const mesh of model.meshes) {
      const accessor = model.accessors[mesh.primitives[0].attributes.POSITION];
      expect(accessor.min[1]).toBeGreaterThanOrEqual(-0.001);
    }
  });
});
