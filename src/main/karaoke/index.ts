/**
 * LyriseMusic - K歌 IPC
 * 文件：index.ts
 * 描述：注册 karaoke:* 通道：准备伴奏、录音、打分、作品读写。
 */
import { dialog, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import log from 'electron-log';
import { ipcRegistry } from '../ipc/registry';
import type { IpcContext } from '../ipc/types';
import { assertFeatureEnabled } from '../remoteFlags';
import { requireAudioCapture } from '../audioCapture';
import { encodeWav } from '../separator/wav';
import { pitchShift } from '../separator/pitchShift';
import { prepareKaraoke, getCacheDir, getKaraokeRoot, songKeyFor } from './stems';
import { prepareFromOfficial } from './official';
import { ensureInside } from './paths';
import { scoreTake } from './scoring';
import { extractPitch } from './pitch';
import { decodeWav } from './wavRead';
import { deleteWork, exportWork, listWorks, readWorkResult, renderMix, saveWork } from './works';
import {
  KARAOKE_IPC_CHANNELS,
  type KaraokeLine,
  type KaraokePitchFrame,
  type KaraokePrepareInput,
  type KaraokePrepareResult,
  type KaraokeResult,
  type KaraokeResultMeta,
  type KaraokeTake,
  type KaraokeWorkSummary,
} from '../../shared/karaoke';

// 原生采集环缓冲上限 300s（见 native/lyrise-audio-capture/src/lib.rs），超过会覆盖开头
const CAPTURE_LIMIT_MS = 300_000;

const takeBufferToFloat32 = (data: Buffer): Float32Array => {
  const usable = data.length - (data.length % 4);
  const out = new Float32Array(usable / 4);
  for (let i = 0; i < out.length; i++) out[i] = data.readFloatLE(i * 4);
  return out;
};

export const registerKaraokeHandlers = (context: IpcContext): void => {
  /** 准备伴奏：分离 + 落盘 + 参考音高（首次慢，之后命中缓存） */
  ipcRegistry.registerHandler(
    KARAOKE_IPC_CHANNELS.prepare,
    async (event, input: KaraokePrepareInput): Promise<KaraokePrepareResult> => {
      await assertFeatureEnabled('separator');
      return prepareKaraoke(input, (stage, percent) => {
        event.sender.send(KARAOKE_IPC_CHANNELS.prepareProgress, { stage, percent });
      });
    },
  );

  /** 打分：渲染层把参考轨迹与录音轨迹送进来，纯计算不落盘 */
  ipcRegistry.registerHandler(
    KARAOKE_IPC_CHANNELS.score,
    async (
      _event,
      payload: {
        ref: KaraokePitchFrame[];
        take: KaraokePitchFrame[];
        lines: KaraokeLine[];
        durationSec: number;
        meta: KaraokeResultMeta;
        speakerRecording?: boolean;
      },
    ): Promise<KaraokeResult> => scoreTake(payload),
  );

  /** 开始录音（麦克风） */
  ipcRegistry.registerHandler(
    KARAOKE_IPC_CHANNELS.takeStart,
    async (_event, payload: { deviceId?: string } = {}) => {
      const capture = requireAudioCapture();
      const status = capture.getCaptureStatus();
      if (status.running) throw new Error('上一次录音还没结束');
      return capture.startCapture({
        source: 'input',
        deviceId: payload?.deviceId,
        maxBufferDurationMs: CAPTURE_LIMIT_MS,
      });
    },
  );

  /** 结束录音，返回单声道 Float32 PCM */
  ipcRegistry.registerHandler(KARAOKE_IPC_CHANNELS.takeStop, async (): Promise<KaraokeTake> => {
    const capture = requireAudioCapture();
    const captured = capture.stopCapture({ sampleFormat: 'f32le' });
    const mono = takeBufferToFloat32(captured.data);
    return {
      data: [mono],
      sampleRate: captured.sampleRate,
      channels: 1,
      durationMs: captured.durationMs,
    };
  });

  ipcRegistry.registerHandler(
    KARAOKE_IPC_CHANNELS.saveWork,
    async (_event, payload: { songKey: string; result: KaraokeResult; take: KaraokeTake }) =>
      saveWork(payload),
  );

  ipcRegistry.registerHandler(
    KARAOKE_IPC_CHANNELS.listWorks,
    async (): Promise<KaraokeWorkSummary[]> => listWorks(),
  );

  /** 官方分轨：命中就用酷狗 MKV 多轨拆伴奏，省掉本地分离 */
  ipcRegistry.registerHandler(
    KARAOKE_IPC_CHANNELS.prepareOfficial,
    async (
      _event,
      payload: {
        song: { id: string; title: string; artist: string };
        urls: string[];
        lines: KaraokeLine[];
      },
    ): Promise<KaraokePrepareResult> =>
      prepareFromOfficial({
        song: { ...payload.song, songKey: songKeyFor(payload.song, 'official') },
        urls: payload.urls,
        lines: payload.lines,
      }),
  );

  ipcRegistry.registerHandler(
    KARAOKE_IPC_CHANNELS.readWork,
    async (_event, payload: { workId: string }): Promise<KaraokeResult | null> =>
      readWorkResult(payload?.workId),
  );

  ipcRegistry.registerHandler(
    KARAOKE_IPC_CHANNELS.deleteWork,
    async (_event, payload: { workId: string }) => deleteWork(payload?.workId),
  );

  ipcRegistry.registerHandler(
    KARAOKE_IPC_CHANNELS.renderMix,
    async (_event, payload: { workId: string; gains?: { vocal: number; music: number } }) =>
      renderMix(payload.workId, payload.gains ?? { vocal: 0.9, music: 0.9 }),
  );

  /** 伴奏升降调：离线重建并缓存到 cache/<songKey>/shifted-<n>.wav */
  ipcRegistry.registerHandler(
    KARAOKE_IPC_CHANNELS.renderShifted,
    async (_event, payload: { songKey: string; semitones: number }): Promise<{ path: string }> => {
      const semitones = Math.round(Math.max(-5, Math.min(5, Number(payload?.semitones) || 0)));
      const dir = getCacheDir(payload.songKey);
      const source = path.join(dir, 'instrumental.wav');
      const target = path.join(dir, `shifted-${semitones}.wav`);
      if (fs.existsSync(target)) return { path: target };
      if (!fs.existsSync(source)) throw new Error('伴奏还没准备好');
      if (semitones === 0) return { path: source };

      const decoded = decodeWav(fs.readFileSync(source));
      const shifted = pitchShift(decoded.channels, semitones);
      fs.writeFileSync(target, encodeWav(shifted, decoded.sampleRate, 24));
      return { path: target };
    },
  );

  /** 从录音 PCM 提取音高轨迹（音高算法在主进程，避免把大数组搬来搬去） */
  ipcRegistry.registerHandler(
    KARAOKE_IPC_CHANNELS.extractPitch,
    async (_event, take: KaraokeTake): Promise<KaraokePitchFrame[]> => {
      const channels = (take?.data ?? []).map((c) => Float32Array.from(c as ArrayLike<number>));
      if (!channels.length || !channels[0]?.length) return [];
      const mono =
        channels.length === 1
          ? channels[0]
          : channels[0].map(
              (v, i) =>
                v / channels.length +
                channels.slice(1).reduce((s, c) => s + (c[i] ?? 0), 0) / channels.length,
            );
      return extractPitch(mono, take.sampleRate || 44100);
    },
  );

  /** 读取本地音频字节（渲染层拿不到 file:// 的 fetch）：返回 Uint8Array */
  ipcRegistry.registerHandler(
    KARAOKE_IPC_CHANNELS.readAudio,
    async (_event, payload: { path: string }): Promise<Uint8Array> => {
      // 只允许读 K歌 自己的缓存/作品，渲染层传什么都不能越界
      const target = ensureInside(getKaraokeRoot(), String(payload?.path || ''));
      return new Uint8Array(fs.readFileSync(target));
    },
  );

  /** 读用户自己选的本地音频（唱本地音乐用）；只放行常见音频扩展名 */
  ipcRegistry.registerHandler(
    KARAOKE_IPC_CHANNELS.readLocalAudio,
    async (_event, payload: { path: string }): Promise<Uint8Array> => {
      const target = path.resolve(String(payload?.path || ''));
      if (!/\.(mp3|flac|m4a|aac|wav|ogg|opus|wma)$/i.test(target)) {
        throw new Error('只支持常见音频文件');
      }
      if (!fs.existsSync(target)) throw new Error('文件不存在');
      return new Uint8Array(fs.readFileSync(target));
    },
  );

  /** 导出：目录只认系统选择框的结果，不接受渲染层传任意路径 */
  ipcRegistry.registerHandler(
    KARAOKE_IPC_CHANNELS.exportWork,
    async (_event, payload: { workId: string }) => {
      const window = context.getMainWindow();
      const picked = await dialog.showOpenDialog(window as Electron.BrowserWindow, {
        title: '选择导出目录',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (picked.canceled || !picked.filePaths.length) return { path: '' };
      const result = exportWork(payload.workId, picked.filePaths[0]);
      try {
        shell.showItemInFolder(result.path);
      } catch (error) {
        log.warn('[Karaoke] reveal export failed', error);
      }
      return result;
    },
  );
};
