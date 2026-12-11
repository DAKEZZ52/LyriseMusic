import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHATROOM_AUDIO_SETTINGS_KEY,
  applySpeakerOutput,
  readSpeakerOutputSettings,
} from '../src/renderer/utils/chatroomAudioOutput.ts';

/** 造一个只关心 volume 的假 audio 元素 */
const fakeAudio = () => ({ volume: 1 }) as unknown as HTMLAudioElement;

test('没存过设置时用默认值（85%、未静音）', () => {
  assert.deepEqual(readSpeakerOutputSettings(), {
    speakerId: '',
    speakerVol: 85,
    speakerMuted: false,
  });
});

test('读到面板保存的设置，脏数据回落到默认', () => {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  store.set(
    CHATROOM_AUDIO_SETTINGS_KEY,
    JSON.stringify({ speakerId: 'spk-1', speakerVol: 40, speakerMuted: true }),
  );
  assert.deepEqual(readSpeakerOutputSettings(), {
    speakerId: 'spk-1',
    speakerVol: 40,
    speakerMuted: true,
  });

  store.set(CHATROOM_AUDIO_SETTINGS_KEY, JSON.stringify({ speakerVol: 'x', speakerMuted: 1 }));
  assert.deepEqual(readSpeakerOutputSettings(), {
    speakerId: '',
    speakerVol: 85,
    speakerMuted: false,
  });

  // 损坏的 JSON 不能把调用方炸掉
  store.set(CHATROOM_AUDIO_SETTINGS_KEY, '{not json');
  assert.equal(readSpeakerOutputSettings().speakerVol, 85);
  delete (globalThis as any).localStorage;
});

test('新 attach 的音频按保存的设置套音量，静音就是 0', () => {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };

  store.set(CHATROOM_AUDIO_SETTINGS_KEY, JSON.stringify({ speakerVol: 40 }));
  const el = fakeAudio();
  applySpeakerOutput(el);
  assert.equal(el.volume, 0.4);

  store.set(CHATROOM_AUDIO_SETTINGS_KEY, JSON.stringify({ speakerVol: 40, speakerMuted: true }));
  const muted = fakeAudio();
  applySpeakerOutput(muted);
  assert.equal(muted.volume, 0);

  // 空元素是安全的（轨道已销毁的回调）
  applySpeakerOutput(null);
  delete (globalThis as any).localStorage;
});
