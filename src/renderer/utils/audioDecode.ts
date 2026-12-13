/**
 * LyriseMusic - 音频解码工具
 * 文件：audioDecode.ts
 * 描述：把任意音频 ArrayBuffer 解码并重采样到 44100 的 Float32 PCM；
 *       原来写在 Separator.vue 里，K歌 也要用，抽出来共用。
 */

/** 分离/打分统一的目标采样率 */
export const TARGET_RATE = 44100;

export interface DecodedAudio {
  data: Float32Array[];
  channels: number;
  sampleRate: number;
}

/** 解码并重采样到 TARGET_RATE。 */
export async function decodeResample(arrayBuffer: ArrayBuffer): Promise<DecodedAudio> {
  const ctx = new AudioContext();
  const audio = await ctx.decodeAudioData(arrayBuffer.slice(0));
  let buffer: AudioBuffer = audio;

  if (audio.sampleRate !== TARGET_RATE) {
    const targetLen = Math.round((audio.length * TARGET_RATE) / audio.sampleRate);
    const offline = new OfflineAudioContext(audio.numberOfChannels, targetLen, TARGET_RATE);
    const node = offline.createBufferSource();
    node.buffer = audio;
    node.connect(offline.destination);
    node.start();
    buffer = await offline.startRendering();
  }
  void ctx.close();

  const data: Float32Array[] = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch += 1) {
    data.push(buffer.getChannelData(ch).slice());
  }
  return { data, channels: buffer.numberOfChannels, sampleRate: TARGET_RATE };
}

/** 下载/读取一首歌的音频，返回 ArrayBuffer（供 decodeResample 用） */
export async function fetchSongBuffer(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`音频下载失败 (${res.status})`);
  return res.arrayBuffer();
}
