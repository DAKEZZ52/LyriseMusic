import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimateOffsetSec, scoreTake } from '../src/main/karaoke/scoring.ts';
import type { KaraokeLine, KaraokePitchFrame } from '../src/shared/karaoke.ts';

const frames = (startSec: number, count: number, hz: number): KaraokePitchFrame[] =>
  Array.from({ length: count }, (_, i) => ({ t: startSec + i * 0.01, hz, confidence: 0.9 }));

const line = (index: number, start: number, end: number): KaraokeLine => ({
  index,
  start,
  end,
  text: `第${index + 1}句`,
});

const meta = { id: 'w1', songId: 's1', title: '测试', artist: '某人', createdAt: 0 };

test('音高完全一致得满分', () => {
  const ref = frames(0, 200, 440);
  const r = scoreTake({
    ref,
    take: frames(0, 200, 440),
    lines: [line(0, 0, 2)],
    durationSec: 2,
    meta,
  });
  assert.equal(r.totalScore, 100);
  assert.equal(r.lines[0].bad, false);
});

test('差 200 cents 的行记 0 分并标 bad', () => {
  const ref = frames(0, 200, 440);
  const take = ref.map((f) => ({ ...f, hz: 440 * Math.pow(2, 2 / 12) }));
  const r = scoreTake({ ref, take, lines: [line(0, 0, 2)], durationSec: 2, meta });
  assert.equal(r.lines[0].score, 0);
  assert.equal(r.lines[0].bad, true);
});

test('没唱的行（无声）记 0 分且标记 bad', () => {
  const ref = frames(0, 200, 440);
  const r = scoreTake({ ref, take: [], lines: [line(0, 0, 2)], durationSec: 2, meta });
  assert.equal(r.lines[0].score, 0);
  assert.equal(r.lines[0].bad, true);
});

test('整体晚 0.4 秒能被估出来并抵消', () => {
  const ref = frames(0, 300, 440);
  const take = frames(0.4, 300, 440);
  const offset = estimateOffsetSec(ref, take);
  assert.ok(Math.abs(offset - 0.4) < 0.05, `offset=${offset}`);
  const r = scoreTake({ ref, take, lines: [line(0, 0, 3)], durationSec: 3, meta });
  assert.ok(r.totalScore > 90, `score=${r.totalScore}`);
});

test('没有逐行歌词时不编造节奏分', () => {
  const r = scoreTake({
    ref: frames(0, 100, 440),
    take: frames(0, 100, 440),
    lines: [],
    durationSec: 1,
    meta,
  });
  assert.equal(r.rhythmScore, null);
  // 无逐行歌词不打分（spec §10）
  assert.equal(r.scored, false);
  assert.equal(r.totalScore, 0);
});

test('没有参考音高时不打分', () => {
  const r = scoreTake({
    ref: [],
    take: [],
    lines: [line(0, 0, 2)],
    durationSec: 2,
    meta,
  });
  assert.equal(r.scored, false);
  assert.equal(r.totalScore, 0);
});
