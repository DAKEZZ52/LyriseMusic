/**
 * LyriseMusic - K歌伴奏播放通道
 * 文件：karaokePlayer.ts
 * 描述：独立 WebAudio 通道播放伴奏/混音，不复用全局播放器（避免改写 currentTrack、
 *       播放历史、桌面歌词与系统媒体会话）。单例，页面卸载时 dispose。
 */

interface PlayerState {
  ctx: AudioContext | null;
  buffer: AudioBuffer | null;
  source: AudioBufferSourceNode | null;
  gain: GainNode | null;
  startedAt: number;
  pausedAt: number;
  playing: boolean;
  endedHandler: (() => void) | null;
}

const state: PlayerState = {
  ctx: null,
  buffer: null,
  source: null,
  gain: null,
  startedAt: 0,
  pausedAt: 0,
  playing: false,
  endedHandler: null,
};

const ensureContext = (): AudioContext => {
  if (!state.ctx) {
    const Ctor: typeof AudioContext =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    state.ctx = new Ctor();
    state.gain = state.ctx.createGain();
    state.gain.connect(state.ctx.destination);
  }
  return state.ctx;
};

const stopSource = () => {
  if (state.source) {
    try {
      state.source.onended = null;
      state.source.stop();
    } catch {
      // 已经停了
    }
    try {
      state.source.disconnect();
    } catch {
      // 忽略
    }
    state.source = null;
  }
};

export const karaokePlayer = {
  /** 载入一首伴奏（绝对路径），会走主进程读字节再解码 */
  async load(path: string): Promise<void> {
    const ctx = ensureContext();
    stopSource();
    state.playing = false;
    state.pausedAt = 0;
    state.buffer = null;
    const bytes = await window.electron.karaoke.readAudio(path);
    const copy = bytes.slice().buffer;
    state.buffer = await ctx.decodeAudioData(copy);
  },

  async play(fromSec?: number): Promise<void> {
    if (!state.buffer) return;
    const ctx = ensureContext();
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
    stopSource();

    const offset = Math.max(0, Math.min(fromSec ?? state.pausedAt, state.buffer.duration));
    const src = ctx.createBufferSource();
    src.buffer = state.buffer;
    src.connect(state.gain!);
    src.onended = () => {
      if (state.playing) {
        state.playing = false;
        state.pausedAt = state.buffer?.duration ?? 0;
        state.endedHandler?.();
      }
    };
    src.start(0, offset);
    state.source = src;
    state.startedAt = ctx.currentTime;
    state.pausedAt = offset;
    state.playing = true;
  },

  pause(): void {
    if (!state.playing) return;
    state.pausedAt = this.getCurrentTime();
    state.playing = false;
    stopSource();
  },

  seek(sec: number): void {
    const wasPlaying = state.playing;
    state.pausedAt = Math.max(0, sec);
    if (wasPlaying) {
      void this.play(state.pausedAt);
    }
  },

  getCurrentTime(): number {
    if (!state.playing || !state.ctx) return state.pausedAt;
    return state.pausedAt + (state.ctx.currentTime - state.startedAt);
  },

  getDuration(): number {
    return state.buffer?.duration ?? 0;
  },

  isPlaying(): boolean {
    return state.playing;
  },

  setVolume(value: number): void {
    if (!state.gain) return;
    state.gain.gain.value = Math.max(0, Math.min(1, value));
  },

  onEnded(handler: (() => void) | null): void {
    state.endedHandler = handler;
  },

  dispose(): void {
    stopSource();
    state.buffer = null;
    state.playing = false;
    state.pausedAt = 0;
    state.endedHandler = null;
    if (state.ctx) {
      void state.ctx.close().catch(() => {});
      state.ctx = null;
      state.gain = null;
    }
  },
};
