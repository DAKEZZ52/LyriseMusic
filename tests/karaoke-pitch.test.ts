import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractPitch } from '../src/main/karaoke/pitch.ts';

const sine = (hz: number, seconds: number, sampleRate = 44100) => {
  const n = Math.round(seconds * sampleRate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = 0.5 * Math.sin((2 * Math.PI * hz * i) / sampleRate);
  return out;
};

test('440Hz 正弦能被认成 A4', () => {
  const frames = extractPitch(sine(440, 1), 44100);
  const voiced = frames.filter((f) => f.confidence > 0.5);
  assert.ok(voiced.length > 30, `voiced=${voiced.length}`);
  const sorted = voiced.map((f) => f.hz).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  assert.ok(Math.abs(median - 440) < 6, `median=${median}`);
});

test('静音没有可用帧', () => {
  const frames = extractPitch(new Float32Array(44100), 44100);
  assert.equal(
    frames.filter((f) => f.confidence > 0.5).length,
    0,
  );
});

test('音高轨迹的时间轴按跳长递增', () => {
  const frames = extractPitch(sine(220, 0.5), 44100);
  for (let i = 1; i < frames.length; i++) assert.ok(frames[i].t > frames[i - 1].t);
});
