/**
 * 小房间 · 扬声器输出设置
 * 文件：chatroomAudioOutput.ts
 *
 * 房间里的远端声音是 LiveKit 自己创建的 <audio class="lk-voice-audio">，
 * 音频设置面板只能扫到「此刻已经存在」的元素：谁后来的、或者断线重连后重建的
 * 轨道，都会回到默认音量 100% 和系统默认输出设备——表现为「明明静音了，
 * 新进房的人还是能听见」。
 *
 * 所以把「读设置 + 套到元素上」抽出来，LiveKit 每 attach 一个音频就套一次。
 */

/** 音频设置面板写 localStorage 用的 key（读写必须是同一个） */
export const CHATROOM_AUDIO_SETTINGS_KEY = 'chatroom_ads_devices';

export interface SpeakerOutputSettings {
  speakerId: string;
  speakerVol: number;
  speakerMuted: boolean;
}

const DEFAULTS: SpeakerOutputSettings = {
  speakerId: '',
  speakerVol: 85,
  speakerMuted: false,
};

/** 读本机保存的扬声器设置；没存过就用默认值 */
export const readSpeakerOutputSettings = (): SpeakerOutputSettings => {
  try {
    const raw = localStorage.getItem(CHATROOM_AUDIO_SETTINGS_KEY);
    if (!raw) return { ...DEFAULTS };
    const saved = JSON.parse(raw) as Partial<SpeakerOutputSettings>;
    return {
      speakerId: typeof saved?.speakerId === 'string' ? saved.speakerId : DEFAULTS.speakerId,
      speakerVol:
        typeof saved?.speakerVol === 'number' && saved.speakerVol >= 0 && saved.speakerVol <= 100
          ? saved.speakerVol
          : DEFAULTS.speakerVol,
      speakerMuted:
        typeof saved?.speakerMuted === 'boolean' ? saved.speakerMuted : DEFAULTS.speakerMuted,
    };
  } catch {
    return { ...DEFAULTS };
  }
};

/**
 * 把设置套到一条音频元素上。
 * 音量按 0-1 给；输出设备用 setSinkId（没权限或浏览器不支持时静默跳过）。
 */
export const applySpeakerOutput = (el: HTMLAudioElement | null | undefined) => {
  if (!el) return;
  const { speakerId, speakerVol, speakerMuted } = readSpeakerOutputSettings();
  try {
    el.volume = speakerMuted ? 0 : Math.min(1, Math.max(0, speakerVol / 100));
  } catch {
    // 元素已销毁，忽略
  }
  if (
    speakerId &&
    typeof (el as HTMLAudioElement & { setSinkId?: unknown }).setSinkId === 'function'
  ) {
    const elWithSink = el as HTMLAudioElement & { setSinkId: (id: string) => Promise<void> };
    void elWithSink.setSinkId(speakerId).catch(() => {});
  }
};
