/**
 * LyriseMusic - K歌 WAV 读取
 * 文件：wavRead.ts
 * 描述：解析 PCM/float WAV（16/24/32bit）成 Float32Array，供混音与导出使用。
 */
export interface DecodedWav {
  channels: Float32Array[];
  sampleRate: number;
}

export function decodeWav(buffer: Buffer): DecodedWav {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF') {
    throw new Error('不是有效的 WAV 文件');
  }
  let offset = 12;
  let channels = 1;
  let sampleRate = 44100;
  let bits = 24;
  let format = 1; // 1=PCM, 3=IEEE float
  let dataStart = -1;
  let dataLength = 0;

  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      format = buffer.readUInt16LE(body);
      channels = buffer.readUInt16LE(body + 2);
      sampleRate = buffer.readUInt32LE(body + 4);
      bits = buffer.readUInt16LE(body + 14);
    } else if (id === 'data') {
      dataStart = body;
      dataLength = Math.min(size, buffer.length - body);
    }
    offset = body + size + (size % 2);
  }

  if (dataStart < 0) throw new Error('WAV 缺少 data 段');

  const bytesPerSample = bits / 8;
  const frameCount = Math.floor(dataLength / (bytesPerSample * channels));
  const out: Float32Array[] = Array.from({ length: channels }, () => new Float32Array(frameCount));

  for (let frame = 0; frame < frameCount; frame++) {
    for (let ch = 0; ch < channels; ch++) {
      const pos = dataStart + (frame * channels + ch) * bytesPerSample;
      let value = 0;
      if (format === 3 && bits === 32) {
        value = buffer.readFloatLE(pos);
      } else if (bits === 16) {
        value = buffer.readInt16LE(pos) / 32768;
      } else if (bits === 24) {
        const raw = buffer.readUIntLE(pos, 3);
        value = (raw & 0x800000 ? raw - 0x1000000 : raw) / 8388608;
      } else if (bits === 32) {
        value = buffer.readInt32LE(pos) / 2147483648;
      }
      out[ch][frame] = value;
    }
  }

  return { channels: out, sampleRate };
}
