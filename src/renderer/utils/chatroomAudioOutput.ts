/**
 * 小房间 · 扬声器输出 / 音量设置
 * 文件：chatroomAudioOutput.ts
 *
 * 房间里的远端声音是 LiveKit 自己创建的 <audio class="lk-voice-audio">，
 * 音频设置面板只能扫到「此刻已经存在」的元素：谁后来的、或者断线重连后重建的
 * 轨道，都会回到默认音量 100% 和系统默认输出设备——表现为「明明静音了，
 * 新进房的人还是能听见」。
 *
 * 所以「读设置 / 写设置 / 套到元素上」都收在这里：
 * - LiveKit 每 attach 一个音频就套一次
 * - 音频设置面板和房间顶栏的音量条读写同一份状态，改哪边都同步
 */
import { ref } from 'vue';

/** 音频设置面板写 localStorage 用的 key（读写必须是同一个） */
export const CHATROOM_AUDIO_SETTINGS_KEY = 'chatroom_ads_devices';

export interface SpeakerOutputSettings {
  speakerId: string;
  speakerVol: number;
  speakerMuted: boolean;
}

/** 整份音频设置（面板会连麦克风那几项一起写） */
export interface ChatroomAudioSettings extends SpeakerOutputSettings {
  micId: string;
  micVol: number;
}

const DEFAULTS: ChatroomAudioSettings = {
  micId: '',
  micVol: 60,
  speakerId: '',
  speakerVol: 85,
  speakerMuted: false,
};

const clampVolume = (value: unknown, min: number, max: number, fallback: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
};

/** 读整份设置；没存过或数据脏就用默认值 */
export const readChatroomAudioSettings = (): ChatroomAudioSettings => {
  try {
    const raw = localStorage.getItem(CHATROOM_AUDIO_SETTINGS_KEY);
    if (!raw) return { ...DEFAULTS };
    const saved = JSON.parse(raw) as Partial<ChatroomAudioSettings>;
    return {
      micId: typeof saved?.micId === 'string' ? saved.micId : DEFAULTS.micId,
      micVol: clampVolume(saved?.micVol, 0, 200, DEFAULTS.micVol),
      speakerId: typeof saved?.speakerId === 'string' ? saved.speakerId : DEFAULTS.speakerId,
      speakerVol: clampVolume(saved?.speakerVol, 0, 100, DEFAULTS.speakerVol),
      speakerMuted:
        typeof saved?.speakerMuted === 'boolean' ? saved.speakerMuted : DEFAULTS.speakerMuted,
    };
  } catch {
    return { ...DEFAULTS };
  }
};

/** 读扬声器那部分（LiveKit attach 音频时只需要这几项） */
export const readSpeakerOutputSettings = (): SpeakerOutputSettings => {
  const { speakerId, speakerVol, speakerMuted } = readChatroomAudioSettings();
  return { speakerId, speakerVol, speakerMuted };
};

/** 合并写回设置；没传的字段保持原值 */
export const writeChatroomAudioSettings = (patch: Partial<ChatroomAudioSettings>) => {
  try {
    const next = { ...readChatroomAudioSettings(), ...patch };
    localStorage.setItem(CHATROOM_AUDIO_SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // 隐私模式 / 配额满：写不进去也不影响本次会话的使用
  }
};

/* ── 共享状态：房间顶栏的音量条与设置面板读同一份 ── */
const initialSettings = readChatroomAudioSettings();

export const speakerOutputId = ref(initialSettings.speakerId);
export const speakerOutputVolume = ref(initialSettings.speakerVol);
export const speakerOutputMuted = ref(initialSettings.speakerMuted);

/** 把当前共享状态落盘（音量拖动结束、切静音时调） */
export const persistSpeakerOutput = () => {
  writeChatroomAudioSettings({
    speakerId: speakerOutputId.value,
    speakerVol: speakerOutputVolume.value,
    speakerMuted: speakerOutputMuted.value,
  });
};

/**
 * 把设置套到一条音频元素上。
 * 音量按 0-1 给；输出设备用 setSinkId（没权限或浏览器不支持时静默跳过）。
 * 传 settings 就用传入的，不传就读 localStorage。
 */
export const applySpeakerOutput = (
  el: HTMLAudioElement | null | undefined,
  settings?: SpeakerOutputSettings,
) => {
  if (!el) return;
  const { speakerId, speakerVol, speakerMuted } = settings ?? readSpeakerOutputSettings();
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

/** 把当前共享状态套到房间里所有远端音频上（顶栏拖音量时用） */
export const applySpeakerOutputToAll = () => {
  const settings: SpeakerOutputSettings = {
    speakerId: speakerOutputId.value,
    speakerVol: speakerOutputVolume.value,
    speakerMuted: speakerOutputMuted.value,
  };
  document
    .querySelectorAll('audio.lk-voice-audio')
    .forEach((el) => applySpeakerOutput(el as HTMLAudioElement, settings));
};
