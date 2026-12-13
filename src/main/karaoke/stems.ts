/**
 * LyriseMusic - K歌伴奏准备
 * 文件：stems.ts
 * 描述：把一首歌跑一次人声分离，伴奏/原唱落盘到 cache，同时算出参考音高轨迹并缓存。
 */
import { app } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import log from 'electron-log';
import { encodeWav } from '../separator/wav';
import { clearPendingStems, safeFileName, separatePcm } from '../separator/service';
import { extractPitch } from './pitch';
import type {
  KaraokeLine,
  KaraokePitchFrame,
  KaraokePrepareInput,
  KaraokePrepareResult,
} from '../../shared/karaoke';
import type { SeparatorProgress } from '../../shared/separator';

/** K歌 根目录（作品与缓存都在这下面） */
export const getKaraokeRoot = () => path.join(app.getPath('userData'), 'karaoke');

export const getCacheDir = (songKey: string) =>
  path.join(getKaraokeRoot(), 'cache', safeKey(songKey));

const safeKey = (key: string) => key.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 64);

/** 歌曲 + 模型的稳定 key，同一首歌第二次唱直接命中缓存 */
export function songKeyFor(song: { id: string }, modelId: string): string {
  return crypto.createHash('sha1').update(`${song.id}:${modelId}`).digest('hex').slice(0, 16);
}

interface CacheMeta {
  songKey: string;
  title: string;
  artist: string;
  durationSec: number;
  lines: KaraokeLine[];
  /** [t, hz, confidence] ，避免每次重算参考音高 */
  refFrames: Array<[number, number, number]>;
}

const readMeta = (dir: string): CacheMeta | null => {
  try {
    const raw = fs.readFileSync(path.join(dir, 'meta.json'), 'utf8');
    const meta = JSON.parse(raw) as CacheMeta;
    if (!meta || !Array.isArray(meta.refFrames)) return null;
    return meta;
  } catch {
    return null;
  }
};

/** 多声道混成单声道（音高分析只关心基频） */
const toMono = (channels: Float32Array[]): Float32Array => {
  if (channels.length === 1) return channels[0];
  const len = Math.max(...channels.map((c) => c.length));
  const out = new Float32Array(len);
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) out[i] += ch[i] / channels.length;
  }
  return out;
};

/**
 * 准备一首歌：命中缓存直接返回，否则分离 → 落盘 → 算参考音高 → 写 meta。
 * 进度按分离阶段回调（download / separate / save）。
 */
export async function prepareKaraoke(
  input: KaraokePrepareInput,
  onProgress: (stage: SeparatorProgress['stage'], percent: number) => void = () => {},
): Promise<KaraokePrepareResult> {
  const songKey = songKeyFor(input.song, input.modelId);
  const dir = getCacheDir(songKey);
  const instrumentalPath = path.join(dir, 'instrumental.wav');
  const vocalsPath = path.join(dir, 'vocals.wav');

  const cached = readMeta(dir);
  if (cached && fs.existsSync(instrumentalPath)) {
    log.info('[Karaoke] prepare cache hit', { songKey });
    return {
      songKey,
      instrumentalPath,
      durationSec: cached.durationSec,
      refFrames: cached.refFrames.map(([t, hz, confidence]) => ({ t, hz, confidence })),
      lines: cached.lines,
      source: 'separate',
    };
  }

  const { stems } = await separatePcm(
    {
      modelId: input.modelId,
      input: {
        channels: input.channels,
        sampleRate: input.sampleRate,
        data: input.data,
        baseName: safeFileName(input.song.baseName || input.song.title || 'karaoke'),
      },
    },
    onProgress,
  );

  onProgress('save', 0);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(instrumentalPath, encodeWav(stems.instrumental, stems.sampleRate, 24));
  fs.writeFileSync(vocalsPath, encodeWav(stems.vocals, stems.sampleRate, 24));

  const durationSec =
    stems.sampleRate > 0 && stems.vocals[0] ? stems.vocals[0].length / stems.sampleRate : 0;
  const refFrames = extractPitch(toMono(stems.vocals), stems.sampleRate);
  // 落盘后立刻释放内存里的整首波形（两轨 5 分钟歌约 200MB）
  clearPendingStems();
  onProgress('save', 1);

  const meta: CacheMeta = {
    songKey,
    title: input.song.title,
    artist: input.song.artist,
    durationSec,
    lines: input.lines,
    refFrames: refFrames.map(
      (f) =>
        [Number(f.t.toFixed(3)), Number(f.hz.toFixed(2)), Number(f.confidence.toFixed(2))] as [
          number,
          number,
          number,
        ],
    ),
  };
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
  log.info('[Karaoke] prepare done', { songKey, durationSec: Math.round(durationSec) });

  return {
    songKey,
    instrumentalPath,
    durationSec,
    refFrames,
    lines: input.lines,
    source: 'separate',
  };
}

export type { KaraokePitchFrame };
