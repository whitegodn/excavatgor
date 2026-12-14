export interface Point {
  x: number;
  z: number;
}

/** 두 선분의 평행선을 교차시켜 포장, 경계석, 도색 모두 같은 모서리에서 잇는다. */
export function roadJoints(route: readonly Point[]) {
  const path = route.filter((p, i) => !i || p.x !== route[i - 1].x || p.z !== route[i - 1].z);
  if (path.length < 2) return [];
  const last = path.length - 1;
  const loop = path[0].x === path[last].x && path[0].z === path[last].z;
  const normals = path.slice(1).map((p, i) => {
    const dx = p.x - path[i].x,
      dz = p.z - path[i].z,
      len = Math.hypot(dx, dz);
    return { x: dz / len, z: -dx / len };
  });
  return path.map((p, i) => {
    const a = normals[i - 1] ?? normals[loop ? last - 1 : 0];
    const b = normals[i] ?? normals[loop ? 0 : last - 1];
    const den = 1 + a.x * b.x + a.z * b.z;
    const n = den < 0.25 ? b : { x: (a.x + b.x) / den, z: (a.z + b.z) / den };
    return (offset: number) => ({ x: p.x + n.x * offset, z: p.z + n.z * offset });
  });
}

/** 직선부를 유지하면서 꺾이는 곳을 완만하게 만든다. 순환 경로에서는 양 끝을 같은 곡선에 놓는다. */
export function softenCorners(points: Point[]): Point[] {
  if (points.length < 3) return points;
  const last = points.length - 1;
  const loop = points[0].x === points[last].x && points[0].z === points[last].z;
  const result: Point[] = [];
  for (let i = 0; i < points.length; i++) {
    if (!loop && (i === 0 || i === last)) {
      result.push(points[i]);
      continue;
    }
    const p = points[i],
      a = points[i - 1] ?? points[last - 1],
      b = points[i + 1] ?? points[1];
    for (let k = i === 0 ? 5 : 0; k <= (i === last ? 5 : 10); k++) {
      const t = k / 10,
        u = (1 - t) ** 2 * 0.19,
        v = t * t * 0.19;
      result.push({ x: p.x + u * (a.x - p.x) + v * (b.x - p.x), z: p.z + u * (a.z - p.z) + v * (b.z - p.z) });
    }
  }
  return result;
}
