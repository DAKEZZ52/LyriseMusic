/**
 * LyriseMusic - K歌 store
 * 文件：karaoke.ts (store)
 * 描述：作品列表、当前演唱会话（准备/录音/打分/保存）。
 */
import { defineStore } from 'pinia';
import { getLyric, getSongUrl, searchLyric } from '@/api/music';
import { decodeResample, fetchSongBuffer } from '@/utils/audioDecode';
import { resolveUrlsFromResponse } from '@/stores/player/utils';
import { parseLRC } from '@/utils/lyric';
import { logger } from '@/utils/logger';
import { karaokePlayer } from '@/utils/karaokePlayer';
import type {
  KaraokeLine,
  KaraokePitchFrame,
  KaraokePrepareResult,
  KaraokeResult,
  KaraokeTake,
  KaraokeWorkSummary,
} from '../../shared/karaoke';

interface KaraokeSong {
  id: string | number;
  title?: string;
  name?: string;
  artist?: string;
  audioUrl?: string;
  hash?: string;
  duration?: number;
}

interface Session {
  songKey: string;
  songId: string;
  title: string;
  artist: string;
  instrumentalPath: string;
  durationSec: number;
  lines: KaraokeLine[];
  refFrames: KaraokePitchFrame[];
  prepared: boolean;
  preparing: boolean;
  progress: number;
  stage: string;
  speakerRecording: boolean;
}

const lyricCandidate = (payload: unknown): { id: string; accesskey: string } | null => {
  const record = payload as { candidates?: Array<Record<string, unknown>>; data?: unknown };
  const list = Array.isArray(record?.candidates)
    ? record.candidates
    : Array.isArray((record?.data as { candidates?: unknown[] })?.candidates)
      ? ((record?.data as { candidates: Array<Record<string, unknown>> }).candidates ?? [])
      : [];
  for (const item of list) {
    const id = item?.id ?? item?.lyric_id ?? item?.download_id;
    const accesskey = item?.accesskey ?? item?.access_key;
    if (id !== undefined && accesskey !== undefined) {
      return { id: String(id), accesskey: String(accesskey) };
    }
  }
  return null;
};

const lyricContent = (payload: unknown): string => {
  const record = payload as { decodeContent?: unknown; lyric?: unknown; data?: unknown };
  const data = (record?.data ?? {}) as { decodeContent?: unknown; lyric?: unknown };
  const raw = record?.decodeContent ?? record?.lyric ?? data.decodeContent ?? data.lyric ?? '';
  return typeof raw === 'string' ? raw : '';
};

/** LRC 文本 → 逐行（end 用下一行起点，最后一行 +4s） */
export const toKaraokeLines = (lrc: string): KaraokeLine[] => {
  const parsed = parseLRC(lrc || '');
  const lines = parsed
    .filter((line) => line.text && line.text.trim())
    .map((line) => ({ start: Number(line.time) || 0, text: line.text.trim() }));
  return lines.map((line, index) => ({
    index,
    start: line.start,
    end: lines[index + 1]?.start ?? line.start + 4,
    text: line.text,
  }));
};

export const useKaraokeStore = defineStore('karaoke', {
  state: () => ({
    works: [] as KaraokeWorkSummary[],
    worksLoading: false,
    session: null as Session | null,
    lastResult: null as KaraokeResult | null,
    lastTake: null as KaraokeTake | null,
    error: '',
  }),
  getters: {
    preparing: (state) => state.session?.preparing ?? false,
    progress: (state) => state.session?.progress ?? 0,
  },
  actions: {
    async fetchWorks() {
      this.worksLoading = true;
      try {
        this.works = await window.electron.karaoke.listWorks();
      } catch (error) {
        logger.warn('Karaoke', '拉取作品失败', error);
      } finally {
        this.worksLoading = false;
      }
    },

    /** 选歌 → 解码 → 取歌词 → 分离准备（命中缓存秒开） */
    async prepareSong(song: KaraokeSong): Promise<Session> {
      this.error = '';
      const title = song.title || song.name || '未命名';
      const artist = song.artist || '';
      const session: Session = {
        songKey: '',
        songId: String(song.id),
        title,
        artist,
        instrumentalPath: '',
        durationSec: 0,
        lines: [],
        refFrames: [],
        prepared: false,
        preparing: true,
        progress: 0,
        stage: 'decode',
        speakerRecording: false,
      };
      this.session = session;

      try {
        if (!song.audioUrl) throw new Error('这首歌没有可用的音频地址');
        // http(s)/blob 直接下载；本地音乐的 audioUrl 是裸文件路径，走主进程读字节
        const buffer = /^(https?:|blob:)/.test(song.audioUrl)
          ? await fetchSongBuffer(song.audioUrl)
          : await window.electron.karaoke
              .readLocalAudio(song.audioUrl)
              .then((bytes) => bytes.slice().buffer as ArrayBuffer);
        const decoded = await decodeResample(buffer);

        let lines: KaraokeLine[] = [];
        if (song.hash) {
          try {
            const search = await searchLyric(String(song.hash), {
              duration: song.duration ? Math.round(Number(song.duration)) : undefined,
            });
            const candidate = lyricCandidate(search);
            if (candidate) {
              const detail = await getLyric(candidate.id, candidate.accesskey);
              lines = toKaraokeLines(lyricContent(detail));
            }
          } catch (error) {
            logger.warn('Karaoke', '取歌词失败，将不评分', error);
          }
        }

        const modelId = await this.pickModelId();
        const off = window.electron.karaoke.onPrepareProgress(({ stage, percent }) => {
          if (!this.session) return;
          this.session.stage = stage;
          this.session.progress = percent;
        });

        try {
          // 先试官方分轨：命中就是几秒，不用跑几十秒的分离
          let prepared: KaraokePrepareResult | null = null;
          if (song.hash) {
            session.stage = 'official';
            try {
              const effect = await getSongUrl(String(song.hash), 'acappella');
              const urls = resolveUrlsFromResponse(effect);
              if (urls.length) {
                prepared = await window.electron.karaoke.prepareOfficial({
                  song: { id: String(song.id), title, artist },
                  urls,
                  lines,
                });
              }
            } catch (error) {
              logger.info('Karaoke', '官方分轨不可用，回退本地分离', error);
              prepared = null;
            }
          }

          if (!prepared) {
            prepared = await window.electron.karaoke.prepare({
              song: { id: String(song.id), title, artist, baseName: `${title}-${artist}` },
              modelId,
              channels: decoded.channels,
              sampleRate: decoded.sampleRate,
              data: decoded.data,
              lines,
            });
          }

          Object.assign(session, {
            songKey: prepared.songKey,
            instrumentalPath: prepared.instrumentalPath,
            durationSec: prepared.durationSec,
            lines: prepared.lines,
            refFrames: prepared.refFrames,
            prepared: true,
            source: prepared.source,
          });
        } finally {
          off();
        }
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error);
        session.preparing = false;
        throw error;
      } finally {
        session.preparing = false;
      }
      return session;
    },

    /** 选一个已下载的分离模型；没有已下载的就挑第一个并让主进程报「请先下载」 */
    async pickModelId(): Promise<string> {
      try {
        const models = await window.electron.separator.listModels();
        const downloaded = models.find((m) => m.downloaded);
        return downloaded?.id || models[0]?.id || '';
      } catch {
        return '';
      }
    },

    async startTake(deviceId?: string) {
      await window.electron.karaoke.takeStart({ deviceId });
    },

    async stopTake(): Promise<KaraokeTake> {
      const take = await window.electron.karaoke.takeStop();
      this.lastTake = take;
      return take;
    },

    /** 打分：take 的音高轨迹在主进程算不了（要 PCM），这里交给主进程统一比 */
    async score(): Promise<KaraokeResult | null> {
      const session = this.session;
      const take = this.lastTake;
      if (!session || !take) return null;
      // 录音 PCM → 音高轨迹由主进程提取：这里先请求主进程算 take 轨迹
      const takeFrames = await window.electron.karaoke.extractPitch(take);
      const meta = {
        id: `${Date.now().toString(36)}-${session.songKey}`,
        songId: session.songId,
        title: session.title,
        artist: session.artist,
        createdAt: Date.now(),
      };
      const result = await window.electron.karaoke.score({
        ref: session.refFrames,
        take: takeFrames,
        lines: session.lines,
        durationSec: session.durationSec,
        meta,
        speakerRecording: session.speakerRecording,
      });
      this.lastResult = result;
      return result;
    },

    async saveWork(): Promise<string | null> {
      const session = this.session;
      const result = this.lastResult;
      const take = this.lastTake;
      if (!session || !result || !take) return null;
      const saved = await window.electron.karaoke.saveWork({
        songKey: session.songKey,
        result,
        take,
      });
      await this.fetchWorks();
      return saved.workId;
    },

    async deleteWork(workId: string) {
      await window.electron.karaoke.deleteWork(workId);
      await this.fetchWorks();
    },

    async playWork(workId: string) {
      const { mixedPath } = await window.electron.karaoke.renderMix(workId);
      await karaokePlayer.load(mixedPath);
      await karaokePlayer.play(0);
    },

    reset() {
      this.session = null;
      this.lastResult = null;
      this.lastTake = null;
      this.error = '';
    },
  },
});

export type { Session as KaraokeSession };
