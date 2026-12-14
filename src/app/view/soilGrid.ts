import { BUCKET_PROFILE } from '../../equipment/excavator/bucketProfile';
import { clamp } from '../../core/sim/math';

/** 흙의 무늬가 버킷이나 지표에서 미끄러지지 않도록 위치에 묶은 잡음을 쓴다. */
export function grain(i: number, j: number): number {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

export function bowlDepth(v: number): number {
  for (let i = 1; i < BUCKET_PROFILE.length; i++) {
    const [a, ya] = BUCKET_PROFILE[i - 1],
      [b, yb] = BUCKET_PROFILE[i];
    if (v >= b) return ya + (yb - ya) * ((a - v) / (a - b));
  }
  return 0;
}

/** 격자점 간격의 절반씩 경계에 배정해 가장자리 부피의 중복을 막는다. */
export class SoilGrid {
  readonly base: Float32Array;
  readonly relief: Float32Array;
  readonly thickness: Float32Array;
  private readonly ceiling: Float32Array;
  private readonly slope: Float32Array;
  private readonly area: Float32Array;
  constructor(
    readonly nx: number,
    readonly nz: number,
    readonly width: number,
    readonly length: number,
    readonly bucket: boolean,
  ) {
    const count = (nx + 1) * (nz + 1);
    this.base = new Float32Array(count);
    this.thickness = new Float32Array(count);
    this.relief = new Float32Array(count);
    this.ceiling = new Float32Array(count);
    this.slope = new Float32Array(count);
    this.area = new Float32Array(count);
    for (let j = 0; j <= nz; j++)
      for (let i = 0; i <= nx; i++) {
        const k = j * (nx + 1) + i,
          u = i / nx,
          v = j / nz;
        const depth = bucket ? length * bowlDepth(v) : 0;
        this.base[k] = depth;
        const crown = Math.pow(16 * u * (1 - u) * v * (1 - v), 0.82);
        const rough =
          (grain(i, j) - 0.5) * 0.018 +
          (grain(i >> 1, j >> 1) - 0.5) * 0.021 +
          0.012 * Math.sin(i * 0.64 + j * 0.25) +
          0.007 * Math.cos(j * 0.41 - i * 0.51);
        this.relief[k] = rough;
        this.ceiling[k] = bucket ? depth + crown * 0.23 : Infinity;
        this.area[k] = ((width * length) / (nx * nz)) * (i === 0 || i === nx ? 0.5 : 1) * (j === 0 || j === nz ? 0.5 : 1);
      }
  }
  /** 버킷에서는 중력 방향으로 치우치고, 적재함에서는 낙하지점을 중심으로 안식각을 이룬다.
   * 흙 표면의 기준 높이를 이분 탐색해 굴곡을 포함한 부피를 실제 적재량에 맞춘다. */
  fill(volume: number, angle = 0, cx = 0, cz = 0) {
    if (volume <= 0) {
      this.thickness.fill(0);
      return;
    }
    const tilt = -Math.sin(angle) * this.length * 0.84;
    for (let j = 0, k = 0; j <= this.nz; j++)
      for (let i = 0; i <= this.nx; i++, k++) {
        const u = i / this.nx,
          v = j / this.nz;
        const shape = this.bucket
          ? this.base[k] + 0.34 * 16 * u * (1 - u) * v * (1 - v) + tilt * (v - 0.5)
          : -0.68 * Math.hypot((u - 0.5) * this.width - cx, (v - 0.5) * this.length - cz);
        this.slope[k] = shape + this.relief[k];
      }
    // 이미 실린 흙은 고정한다. 다음 투하 지점에서 경사면을 늘려 남은 부피를 채운다.
    let low = -3,
      high = 3 + volume / (this.width * this.length);
    for (let n = 0; n < 23; n++) {
      const level = (low + high) * 0.5;
      let sum = 0;
      for (let k = 0; k < this.base.length; k++) {
        const d = clamp(this.slope[k] + level, this.bucket ? 0 : this.thickness[k], this.ceiling[k]);
        if (n === 22) this.thickness[k] = d;
        sum += d * this.area[k];
      }
      if (sum < volume) low = level;
      else high = level;
    }
  }
  heightAt(x: number, z: number) {
    const i = Math.round(clamp(x / this.width + 0.5, 0, 1) * this.nx);
    const j = Math.round(clamp(z / this.length + 0.5, 0, 1) * this.nz);
    return this.thickness[j * (this.nx + 1) + i];
  }
  volume() {
    let total = 0;
    for (let k = 0; k < this.base.length; k++) total += this.thickness[k] * this.area[k];
    return total;
  }
}
