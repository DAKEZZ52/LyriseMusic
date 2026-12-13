/**
 * LyriseMusic - K歌打分
 * 文件：scoring.ts
 * 描述：全局偏移估计 + 逐句音准/节奏打分，纯函数，不碰文件与 electron。
 */
import type {
  KaraokeCurvePoint,
  KaraokeLine,
  KaraokeLineScore,
  KaraokePitchFrame,
  KaraokeResult,
  KaraokeResultMeta,
} from '../../shared/karaoke';

/** 音高差 ≤ 该值记满分（cents） */
export const PITCH_GOOD_CENTS = 50;
/** 音高差 ≥ 该值记 0 分（cents） */
export const PITCH_ZERO_CENTS = 100;
/** 句分低于该值标记为唱错 */
export const LINE_BAD_SCORE = 60;
/** 有效浊音帧占比低于该值视为「没唱」 */
export const MIN_VOICED_RATIO = 0.3;
/** 句内对齐搜索范围（秒） */
const LINE_ALIGN_SEC = 0.3;
/** 逐句曲线最多保留的点数（UI 画折线够用，避免 result.json 过大） */
const CURVE_MAX_POINTS = 60;

const GRID_SEC = 0.01;

const hzToCents = (hz: number) => 1200 * Math.log2(hz / 440) + 6900; // 以 A4=440Hz 为基准的绝对音分

/** 把浊音帧坍缩成 10ms 网格的「有无浊音」序列 */
function voicedGrid(frames: KaraokePitchFrame[], offsetSec = 0): number[] {
  const grid: number[] = [];
  for (const f of frames) {
    if (f.hz <= 0 || f.confidence <= 0.5) continue;
    const idx = Math.max(0, Math.round((f.t - offsetSec) / GRID_SEC));
    while (grid.length <= idx) grid.push(0);
    grid[idx] = 1;
  }
  return grid;
}

/**
 * 估计 take 相对 ref 的整体时间偏移（秒，正=人声晚）。
 * 做法：两边浊音包络按 10ms 网格互相关，在 ±maxSec 内找最大重合。
 */
export function estimateOffsetSec(
  ref: KaraokePitchFrame[],
  take: KaraokePitchFrame[],
  maxSec = 2,
): number {
  const refGrid = voicedGrid(ref);
  const takeGrid = voicedGrid(take);
  if (!refGrid.length || !takeGrid.length) return 0;

  const maxShift = Math.round(maxSec / GRID_SEC);
  let bestShift = 0;
  let bestScore = -1;
  for (let shift = -maxShift; shift <= maxShift; shift++) {
    let score = 0;
    for (let i = 0; i < takeGrid.length; i++) {
      const j = i + shift;
      if (j < 0 || j >= refGrid.length) continue;
      score += takeGrid[i] * refGrid[j];
    }
    if (score > bestScore) {
      bestScore = score;
      bestShift = shift;
    }
  }
  return Number((-bestShift * GRID_SEC).toFixed(3));
}

/** 在 take 中找离目标时间最近、且有效的一帧 */
function nearestFrame(
  frames: KaraokePitchFrame[],
  t: number,
  toleranceSec: number,
): KaraokePitchFrame | null {
  let best: KaraokePitchFrame | null = null;
  let bestDelta = Infinity;
  for (const f of frames) {
    const delta = Math.abs(f.t - t);
    if (delta > toleranceSec) continue;
    if (f.hz <= 0 || f.confidence <= 0.5) continue;
    if (delta < bestDelta) {
      bestDelta = delta;
      best = f;
    }
  }
  return best;
}

/** 单帧音高差 → 分数 */
function pitchFrameScore(refHz: number, userHz: number): number {
  const diff = Math.abs(hzToCents(userHz) - hzToCents(refHz));
  if (diff <= PITCH_GOOD_CENTS) return 100;
  if (diff >= PITCH_ZERO_CENTS) return 0;
  return (100 * (PITCH_ZERO_CENTS - diff)) / (PITCH_ZERO_CENTS - PITCH_GOOD_CENTS);
}

interface ScoreInput {
  ref: KaraokePitchFrame[];
  take: KaraokePitchFrame[];
  lines: KaraokeLine[];
  durationSec: number;
  meta: KaraokeResultMeta;
  speakerRecording?: boolean;
}

/**
 * 逐句打分。
 * 行分 = 句内参考浊音帧的平均分；参考浊音帧占比不足 MIN_VOICED_RATIO 的行记 0 并标 bad。
 * 总分 = 按行长加权平均。没有逐行歌词时 rhythmScore=null，且不做逐句评分（lines 置空）。
 */
export function scoreTake(input: ScoreInput): KaraokeResult {
  const { ref, take, lines, durationSec, meta } = input;
  const offsetSec = estimateOffsetSec(ref, take);
  // 把 take 的时间整体前移，等价于用户"晚唱了 offset"
  const aligned = take.map((f) => ({ ...f, t: f.t - offsetSec }));

  const lineScores: KaraokeLineScore[] = [];
  let weightedSum = 0;
  let weightSum = 0;
  const rhythmScores: number[] = [];

  if (lines.length) {
    for (const line of lines) {
      const refFrames = ref.filter(
        (f) => f.t >= line.start && f.t < line.end && f.hz > 0 && f.confidence > 0.5,
      );
      const takeFrames = aligned.filter(
        (f) =>
          f.t >= line.start - LINE_ALIGN_SEC &&
          f.t < line.end + LINE_ALIGN_SEC &&
          f.hz > 0 &&
          f.confidence > 0.5,
      );

      if (!refFrames.length || !takeFrames.length) {
        lineScores.push({
          index: line.index,
          start: line.start,
          end: line.end,
          text: line.text,
          score: 0,
          bad: true,
          curve: [],
        });
        weightSum += Math.max(0.5, line.end - line.start);
        continue;
      }

      // 句内残余对齐：在 ±LINE_ALIGN_SEC 内找让音高最接近的平移量
      let bestShift = 0;
      let bestCost = Infinity;
      const steps = Math.round((LINE_ALIGN_SEC * 2) / GRID_SEC);
      for (let s = -steps; s <= steps; s += 5) {
        const shift = s * GRID_SEC;
        let cost = 0;
        let counted = 0;
        for (const rf of refFrames) {
          const uf = nearestFrame(takeFrames, rf.t + shift, 0.04);
          if (!uf) continue;
          cost += Math.abs(hzToCents(uf.hz) - hzToCents(rf.hz));
          counted += 1;
        }
        if (counted === 0) continue;
        const avg = cost / counted;
        if (avg < bestCost) {
          bestCost = avg;
          bestShift = shift;
        }
      }

      let sum = 0;
      let counted = 0;
      const curve: KaraokeCurvePoint[] = [];
      const step = Math.max(1, Math.ceil(refFrames.length / CURVE_MAX_POINTS));
      for (let i = 0; i < refFrames.length; i++) {
        const rf = refFrames[i];
        const uf = nearestFrame(takeFrames, rf.t + bestShift, 0.04);
        const userCents = uf ? hzToCents(uf.hz) : null;
        if (uf) {
          sum += pitchFrameScore(rf.hz, uf.hz);
          counted += 1;
        }
        if (i % step === 0) {
          curve.push({
            t: Number(rf.t.toFixed(3)),
            user: userCents,
            ref: Number(hzToCents(rf.hz).toFixed(1)),
          });
        }
      }

      const voicedRatio = counted / refFrames.length;
      const score =
        voicedRatio < MIN_VOICED_RATIO || counted === 0
          ? 0
          : Math.round(Math.min(100, Math.max(0, sum / counted)));

      lineScores.push({
        index: line.index,
        start: line.start,
        end: line.end,
        text: line.text,
        score,
        bad: score < LINE_BAD_SCORE,
        curve,
      });

      const weight = Math.max(0.5, line.end - line.start);
      weightedSum += score * weight;
      weightSum += weight;

      // 节奏：句内第一个有效演唱帧相对句子起点的偏差
      const first = takeFrames.filter((f) => f.t >= line.start - LINE_ALIGN_SEC)[0];
      if (first) {
        const delta = Math.abs(first.t - line.start);
        rhythmScores.push(Math.max(0, 100 - (delta / 1) * 100));
      }
    }
  }

  const hasPitch = ref.some((f) => f.hz > 0 && f.confidence > 0.5);
  let pitchScore: number;
  if (weightSum > 0) {
    pitchScore = Math.round(weightedSum / weightSum);
  } else {
    // 没有逐行歌词时不做逐句评分，但仍给一个整体音准分（有参考音高才算）
    let sum = 0;
    let counted = 0;
    for (const rf of ref) {
      if (rf.hz <= 0 || rf.confidence <= 0.5) continue;
      const uf = nearestFrame(aligned, rf.t, 0.04);
      if (!uf) continue;
      sum += pitchFrameScore(rf.hz, uf.hz);
      counted += 1;
    }
    pitchScore = counted > 0 && hasPitch ? Math.round(sum / counted) : 0;
  }
  // 没有逐行歌词或没有参考音高（纯音乐）：明确标记为「没评分」，UI 据此显示不评分
  const scored = lines.length > 0 && hasPitch && pitchScore > 0;
  const totalScore = scored ? pitchScore : 0;

  return {
    ...meta,
    durationSec: Number(durationSec.toFixed(2)),
    offsetSec,
    scored,
    totalScore,
    pitchScore,
    rhythmScore: rhythmScores.length
      ? Math.round(rhythmScores.reduce((a, b) => a + b, 0) / rhythmScores.length)
      : null,
    lines: lineScores,
    ...(input.speakerRecording ? { speakerRecording: true } : {}),
  };
}
