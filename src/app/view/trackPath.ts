// 경로 양 끝의 반원까지 포함한 궤도 중심선. 바닥에서는 차체 진행의 반대 방향으로 움직인다.
export function shoePose(distance: number, length: number, radius: number) {
  const arc = Math.PI * radius;
  const loop = 2 * (length + arc);
  const s = ((distance % loop) + loop) % loop;
  const half = length / 2;
  if (s < length) return { z: s - half, y: 2 * radius, angle: 0 };
  if (s < length + arc) {
    const angle = (s - length) / radius;
    return { z: half + radius * Math.sin(angle), y: radius * (1 + Math.cos(angle)), angle };
  }
  if (s < 2 * length + arc) return { z: half - (s - length - arc), y: 0, angle: Math.PI };
  const angle = (s - 2 * length) / radius;
  return { z: -half + radius * Math.sin(angle), y: radius * (1 + Math.cos(angle)), angle };
}
