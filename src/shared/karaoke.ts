/**
 * LyriseMusic - K歌模块共享类型
 * 文件：karaoke.ts
 * 描述：IPC 通道常量与主进程/渲染层共用的数据结构。
 */

/** 逐行歌词（时间单位：秒） */
export interface KaraokeLine {
  index: number;
  start: number;
  end: number;
  text: string;
}

/** 单帧音高（t 秒；hz=0 表示该帧无浊音；confidence 为归一化自相关峰值） */
export interface KaraokePitchFrame {
  t: number;
  hz: number;
  confidence: number;
}

export interface KaraokeCurvePoint {
  t: number;
  user: number | null;
  ref: number | null;
}

export interface KaraokeLineScore {
  index: number;
  start: number;
  end: number;
  text: string;
  score: number;
  bad: boolean;
  curve: KaraokeCurvePoint[];
}

export interface KaraokeResultMeta {
  id: string;
  songId: string;
  title: string;
  artist: string;
  createdAt: number;
}

export interface KaraokeResult extends KaraokeResultMeta {
  durationSec: number;
  /** take 相对伴奏起点的全局偏移（秒，正=人声晚） */
  offsetSec: number;
  /** 是否真的评了分（无逐行歌词 / 无参考音高时为 false，UI 显示「不评分」） */
  scored: boolean;
  totalScore: number;
  pitchScore: number;
  /** 没有逐行歌词时为 null，不编造节奏分 */
  rhythmScore: number | null;
  lines: KaraokeLineScore[];
  /** 外放录制时标注，分数仅供参考 */
  speakerRecording?: boolean;
}

export interface KaraokeWorkSummary {
  id: string;
  songId: string;
  title: string;
  artist: string;
  createdAt: number;
  scored: boolean;
  totalScore: number;
  durationSec: number;
  hasMix: boolean;
}

export interface KaraokePrepareInput {
  song: { id: string; title: string; artist: string; baseName: string };
  modelId: string;
  channels: number;
  sampleRate: number;
  data: Float32Array[];
  lines: KaraokeLine[];
}

export interface KaraokePrepareResult {
  songKey: string;
  /** 伴奏来源：官方分轨（快）还是本地分离 */
  source: 'official' | 'separate';
  instrumentalPath: string;
  durationSec: number;
  refFrames: KaraokePitchFrame[];
  lines: KaraokeLine[];
}

export interface KaraokeTake {
  data: Float32Array[];
  sampleRate: number;
  channels: number;
  durationMs: number;
}

export const KARAOKE_IPC_CHANNELS = {
  prepare: 'karaoke:prepare',
  prepareProgress: 'karaoke:prepareProgress',
  prepareOfficial: 'karaoke:prepareOfficial',
  score: 'karaoke:score',
  takeStart: 'karaoke:takeStart',
  takeStop: 'karaoke:takeStop',
  saveWork: 'karaoke:saveWork',
  listWorks: 'karaoke:listWorks',
  deleteWork: 'karaoke:deleteWork',
  renderMix: 'karaoke:renderMix',
  renderShifted: 'karaoke:renderShifted',
  exportWork: 'karaoke:exportWork',
  readAudio: 'karaoke:readAudio',
  readLocalAudio: 'karaoke:readLocalAudio',
  extractPitch: 'karaoke:extractPitch',
  readWork: 'karaoke:readWork',
} as const;
