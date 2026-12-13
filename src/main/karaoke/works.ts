/**
 * LyriseMusic - K歌作品存储
 * 文件：works.ts
 * 描述：作品目录读写、混音与导出。作品目录结构：
 *   works/<workId>/{instrumental.wav, take.wav, mixed.wav(懒生成), result.json}
 */
import fs from 'node:fs';
import path from 'node:path';
import log from 'electron-log';
import { encodeWav } from '../separator/wav';
import { decodeWav } from './wavRead';
import { getCacheDir, getKaraokeRoot } from './stems';
import type { KaraokeResult, KaraokeTake, KaraokeWorkSummary } from '../../shared/karaoke';

const getWorksDir = () => path.join(getKaraokeRoot(), 'works');

const getWorkDir = (workId: string) => {
  const safe = workId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safe) throw new Error('作品 ID 非法');
  return path.join(getWorksDir(), safe);
};

/** 保存一次作品：伴奏从 cache 复制，录音写 take.wav，分数写 result.json */
export function saveWork(input: { songKey: string; result: KaraokeResult; take: KaraokeTake }): {
  workId: string;
  dir: string;
} {
  const workId = input.result.id.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!workId) throw new Error('作品 ID 非法');
  const dir = getWorkDir(workId);
  fs.mkdirSync(dir, { recursive: true });

  const cacheInstrumental = path.join(getCacheDir(input.songKey), 'instrumental.wav');
  if (fs.existsSync(cacheInstrumental)) {
    fs.copyFileSync(cacheInstrumental, path.join(dir, 'instrumental.wav'));
  }

  fs.writeFileSync(
    path.join(dir, 'take.wav'),
    encodeWav(input.take.data, input.take.sampleRate || 44100, 24),
  );
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(input.result));
  log.info('[Karaoke] work saved', { workId });
  return { workId, dir };
}

export function listWorks(): KaraokeWorkSummary[] {
  const root = getWorksDir();
  if (!fs.existsSync(root)) return [];
  const items: KaraokeWorkSummary[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    try {
      const raw = fs.readFileSync(path.join(dir, 'result.json'), 'utf8');
      const result = JSON.parse(raw) as KaraokeResult;
      items.push({
        id: result.id,
        songId: result.songId,
        title: result.title,
        artist: result.artist,
        createdAt: result.createdAt,
        scored: result.scored !== false,
        totalScore: result.totalScore,
        durationSec: result.durationSec,
        hasMix: fs.existsSync(path.join(dir, 'mixed.wav')),
      });
    } catch (error) {
      log.warn('[Karaoke] 跳过损坏的作品目录', { dir, error });
    }
  }
  return items.sort((a, b) => b.createdAt - a.createdAt);
}

export function readWorkResult(workId: string): KaraokeResult | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(getWorkDir(workId), 'result.json'), 'utf8'));
  } catch {
    return null;
  }
}

export function deleteWork(workId: string): boolean {
  const dir = getWorkDir(workId);
  if (!fs.existsSync(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  log.info('[Karaoke] work deleted', { workId });
  return true;
}

/** 混音：伴奏 + 人声按增益线性相加，结果写 mixed.wav（已存在且要求重算时覆盖） */
export function renderMix(
  workId: string,
  gains: { vocal: number; music: number } = { vocal: 0.9, music: 0.9 },
): { mixedPath: string } {
  const dir = getWorkDir(workId);
  const mixedPath = path.join(dir, 'mixed.wav');
  const musicPath = path.join(dir, 'instrumental.wav');
  const takePath = path.join(dir, 'take.wav');
  if (!fs.existsSync(musicPath) || !fs.existsSync(takePath)) {
    throw new Error('作品文件缺失，无法混音');
  }

  const music = decodeWav(fs.readFileSync(musicPath));
  const take = decodeWav(fs.readFileSync(takePath));
  const sampleRate = music.sampleRate;
  const channelCount = Math.max(music.channels.length, 1);
  const length = Math.max(music.channels[0]?.length ?? 0, take.channels[0]?.length ?? 0);
  const mixed: Float32Array[] = Array.from(
    { length: channelCount },
    () => new Float32Array(length),
  );

  for (let ch = 0; ch < channelCount; ch++) {
    const musicCh = music.channels[Math.min(ch, music.channels.length - 1)];
    const takeCh = take.channels[Math.min(ch, take.channels.length - 1)];
    const out = mixed[ch];
    for (let i = 0; i < length; i++) {
      const a = (musicCh?.[i] ?? 0) * gains.music;
      const b = (takeCh?.[i] ?? 0) * gains.vocal;
      out[i] = Math.max(-1, Math.min(1, a + b));
    }
  }

  fs.writeFileSync(mixedPath, encodeWav(mixed, sampleRate, 24));
  log.info('[Karaoke] mix rendered', { workId });
  return { mixedPath };
}

/** 导出：确保有 mixed.wav，再复制到用户选择的目录 */
export function exportWork(workId: string, dir: string): { path: string } {
  const { mixedPath } = renderMix(workId);
  const result = readWorkResult(workId);
  const base = `${result?.title || 'karaoke'}-${workId}`.replace(/[\\/:*?"<>|]/g, '_');
  const target = path.join(dir, `${base}.wav`);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(mixedPath, target);
  return { path: target };
}
