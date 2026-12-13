/**
 * LyriseMusic - K歌音高提取
 * 文件：pitch.ts
 * 描述：单声道 PCM → 基频轨迹（归一化自相关 / YIN 思路），纯函数，不碰 electron。
 */
import type { KaraokePitchFrame } from '../../shared/karaoke';

const WINDOW = 512;
/** 内部统一降到这个采样率做音高分析：够覆盖 80–1000Hz，计算量只有 44.1k 的四分之一 */
const TARGET_RATE = 11025;
/** 帧间隔（秒），20ms 一帧，够画曲线也不至于太慢 */
const HOP_SEC = 0.02;
const MIN_HZ = 80;
const MAX_HZ = 1000;
const SILENCE_RMS = 0.004;

/** 简单盒式降采样（音高分析不需要高质量重采样） */
function downsample(mono: Float32Array, sampleRate: number): { data: Float32Array; rate: number } {
  const factor = Math.max(1, Math.floor(sampleRate / TARGET_RATE));
  if (factor === 1) return { data: mono, rate: sampleRate };
  const outLen = Math.floor(mono.length / factor);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    let sum = 0;
    for (let k = 0; k < factor; k++) sum += mono[i * factor + k];
    out[i] = sum / factor;
  }
  return { data: out, rate: sampleRate / factor };
}

/**
 * 单帧基频（YIN：累计均值归一化差分函数 CMNDF，取第一个低于阈值的谷，避免倍频/半频错判）。
 * @returns { hz, confidence }，confidence = 1 - CMNDF(τ*)；太安静或无周期时 hz=0。
 */
function framePitch(
  mono: Float32Array,
  offset: number,
  sampleRate: number,
): { hz: number; confidence: number } {
  const len = Math.min(WINDOW, mono.length - offset);
  if (len < WINDOW / 4) return { hz: 0, confidence: 0 };

  // 去直流，顺便算能量
  let mean = 0;
  for (let i = 0; i < len; i++) mean += mono[offset + i];
  mean /= len;

  const buf = new Float32Array(len);
  let energy = 0;
  for (let i = 0; i < len; i++) {
    const v = mono[offset + i] - mean;
    buf[i] = v;
    energy += v * v;
  }
  const rms = Math.sqrt(energy / len);
  if (rms < SILENCE_RMS) return { hz: 0, confidence: 0 };

  const minLag = Math.max(2, Math.floor(sampleRate / MAX_HZ));
  const maxLag = Math.min(len / 2 - 1, Math.ceil(sampleRate / MIN_HZ));
  if (maxLag <= minLag) return { hz: 0, confidence: 0 };

  // 差分函数 d(τ)
  const diff = new Float64Array(maxLag + 1);
  for (let tau = 1; tau <= maxLag; tau++) {
    let sum = 0;
    for (let i = 0; i + tau < len; i++) {
      const delta = buf[i] - buf[i + tau];
      sum += delta * delta;
    }
    diff[tau] = sum;
  }

  // 累计均值归一化
  const cmndf = new Float64Array(maxLag + 1);
  cmndf[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= maxLag; tau++) {
    running += diff[tau];
    cmndf[tau] = running === 0 ? 1 : (diff[tau] * tau) / running;
  }

  // 第一个低于阈值的谷；没有就取全局最小
  const THRESHOLD = 0.15;
  let tauStar = -1;
  for (let tau = minLag; tau <= maxLag; tau++) {
    if (cmndf[tau] < THRESHOLD) {
      while (tau + 1 <= maxLag && cmndf[tau + 1] < cmndf[tau]) tau += 1;
      tauStar = tau;
      break;
    }
  }
  if (tauStar < 0) {
    let best = Infinity;
    for (let tau = minLag; tau <= maxLag; tau++) {
      if (cmndf[tau] < best) {
        best = cmndf[tau];
        tauStar = tau;
      }
    }
    if (tauStar < 0 || best > 0.5) return { hz: 0, confidence: Math.max(0, 1 - best) };
  }

  // 抛物线插值精化
  let refined = tauStar;
  if (tauStar > minLag && tauStar < maxLag) {
    const s0 = cmndf[tauStar - 1];
    const s1 = cmndf[tauStar];
    const s2 = cmndf[tauStar + 1];
    const denom = 2 * (2 * s1 - s0 - s2);
    if (denom !== 0) refined = tauStar + (s0 - s2) / denom;
  }

  const confidence = Math.max(0, Math.min(1, 1 - cmndf[tauStar]));
  if (confidence < 0.5) return { hz: 0, confidence };
  return { hz: sampleRate / refined, confidence };
}

/** 整段 PCM 的音高轨迹：内部降到 11k、窗 512、20ms 一帧。 */
export function extractPitch(mono: Float32Array, sampleRate: number): KaraokePitchFrame[] {
  if (!mono.length) return [];
  const { data, rate } = downsample(mono, sampleRate || TARGET_RATE);
  const hop = Math.max(1, Math.round(HOP_SEC * rate));
  const frames: KaraokePitchFrame[] = [];
  for (let offset = 0; offset + hop <= data.length; offset += hop) {
    const { hz, confidence } = framePitch(data, offset, rate);
    frames.push({ t: Number(((offset + hop / 2) / rate).toFixed(4)), hz, confidence });
  }
  return frames;
}
