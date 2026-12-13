/**
 * LyriseMusic - K歌 官方分轨
 * 文件：official.ts
 * 描述：酷狗 acappella 资源是 MKV 多音轨（伴奏/人声），用打包的 ffmpeg 拆成两条 WAV，
 *       省掉本地分离那几十秒。拆不出来就让调用方回退到分离。
 */
import { app, net } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import log from 'electron-log';
import { extractPitch } from './pitch';
import { getCacheDir, getKaraokeRoot } from './stems';
import { decodeWav } from './wavRead';
import type { KaraokeLine, KaraokePitchFrame, KaraokePrepareResult } from '../../shared/karaoke';

/** 打包后 ffmpeg 在 asar 外，需要把路径换到 unpacked */
const resolveFfmpegPath = (): string | null => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const raw = require('ffmpeg-static') as string | null;
    if (!raw) return null;
    const candidate = app.isPackaged ? raw.replace('app.asar', 'app.asar.unpacked') : raw;
    return fs.existsSync(candidate) ? candidate : null;
  } catch (error) {
    log.warn('[Karaoke] ffmpeg-static 不可用', error);
    return null;
  }
};

export const hasFfmpeg = () => resolveFfmpegPath() !== null;

/** 用 electron net 下载到文件（走系统代理、自动跟随重定向） */
async function downloadToFile(url: string, target: string): Promise<void> {
  const res = await net.fetch(url);
  if (!res.ok || !res.body) throw new Error(`下载伴奏失败 (${res.status})`);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  const buffer = Buffer.from(await res.arrayBuffer());
  await fs.promises.writeFile(target, buffer);
}

interface FfmpegResult {
  code: number;
  stderr: string;
}

function runFfmpeg(args: string[]): Promise<FfmpegResult> {
  const bin = resolveFfmpegPath();
  if (!bin) return Promise.reject(new Error('缺少 ffmpeg'));
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? -1, stderr }));
  });
}

/** 抽一条音轨成 WAV；音轨不存在时返回 false 而不是抛错 */
async function extractTrack(input: string, output: string, trackIndex: number): Promise<boolean> {
  const result = await runFfmpeg([
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    input,
    '-map',
    `0:a:${trackIndex}`,
    '-ac',
    '2',
    '-ar',
    '44100',
    '-c:a',
    'pcm_s24le',
    output,
  ]);
  if (result.code !== 0 || !fs.existsSync(output)) {
    log.warn('[Karaoke] 抽轨失败', {
      trackIndex,
      code: result.code,
      stderr: result.stderr.slice(-300),
    });
    return false;
  }
  return true;
}

/** 读 WAV → 单声道 PCM，供音高分析 */
const readMono = (file: string): { mono: Float32Array; sampleRate: number } | null => {
  try {
    const decoded = decodeWav(fs.readFileSync(file));
    if (!decoded.channels.length) return null;
    const len = decoded.channels[0].length;
    const mono = new Float32Array(len);
    for (const ch of decoded.channels) {
      for (let i = 0; i < len; i++) mono[i] += ch[i] / decoded.channels.length;
    }
    return { mono, sampleRate: decoded.sampleRate };
  } catch {
    return null;
  }
};

export interface OfficialPrepareInput {
  song: { id: string; title: string; artist: string; songKey: string };
  urls: string[];
  lines: KaraokeLine[];
}

/**
 * 走官方分轨准备伴奏。
 * 成功后返回与本地分离完全一致的 KaraokePrepareResult；失败抛错，调用方回退分离。
 */
export async function prepareFromOfficial(
  input: OfficialPrepareInput,
): Promise<KaraokePrepareResult> {
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) throw new Error('缺少 ffmpeg，回退到本地分离');

  const dir = getCacheDir(input.song.songKey);
  const instrumentalPath = path.join(dir, 'instrumental.wav');
  const vocalsPath = path.join(dir, 'vocals.wav');
  const metaPath = path.join(dir, 'meta.json');
  if (fs.existsSync(instrumentalPath) && fs.existsSync(metaPath)) {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
      durationSec: number;
      lines: KaraokeLine[];
      refFrames: Array<[number, number, number]>;
    };
    return {
      songKey: input.song.songKey,
      instrumentalPath,
      durationSec: meta.durationSec,
      refFrames: meta.refFrames.map(([t, hz, confidence]) => ({ t, hz, confidence })),
      lines: meta.lines,
      source: 'official',
    };
  }

  const source = input.urls.find((url) => /\.mkv(?:[?#]|$)/i.test(url)) || input.urls[0];
  if (!source) throw new Error('没有可用的官方分轨地址');

  fs.mkdirSync(dir, { recursive: true });
  const tempFile = path.join(getKaraokeRoot(), 'cache', `official-${input.song.songKey}.mkv`);
  try {
    await downloadToFile(source, tempFile);
    // 约定：第 0 条是伴奏，第 1 条是人声（与播放器 load-mkv-track 的兜底一致）
    const ok = await extractTrack(tempFile, instrumentalPath, 0);
    if (!ok) throw new Error('官方分轨里没有伴奏轨');
    const hasVocal = await extractTrack(tempFile, vocalsPath, 1);
    if (!hasVocal) fs.rmSync(vocalsPath, { force: true });

    const instrumentalPcm = readMono(instrumentalPath);
    const durationSec = instrumentalPcm
      ? instrumentalPcm.mono.length / instrumentalPcm.sampleRate
      : 0;
    const vocalPcm = hasVocal ? readMono(vocalsPath) : null;
    const refFrames: KaraokePitchFrame[] = vocalPcm
      ? extractPitch(vocalPcm.mono, vocalPcm.sampleRate)
      : [];

    fs.writeFileSync(
      metaPath,
      JSON.stringify({
        songKey: input.song.songKey,
        title: input.song.title,
        artist: input.song.artist,
        durationSec,
        lines: input.lines,
        source: 'official',
        refFrames: refFrames.map(
          (f) =>
            [Number(f.t.toFixed(3)), Number(f.hz.toFixed(2)), Number(f.confidence.toFixed(2))] as [
              number,
              number,
              number,
            ],
        ),
      }),
    );
    log.info('[Karaoke] 官方分轨准备完成', { songKey: input.song.songKey, hasVocal });
    return {
      songKey: input.song.songKey,
      instrumentalPath,
      durationSec,
      refFrames,
      lines: input.lines,
      source: 'official',
    };
  } finally {
    fs.rmSync(tempFile, { force: true });
  }
}
