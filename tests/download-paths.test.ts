import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  buildDownloadBaseName,
  isSameDownload,
  resolveTargetPath,
  sanitizeFilenamePart,
} from '../src/main/download/downloadPaths.ts';

const song = { id: 's1', title: '遇见', artist: '孙燕姿', hash: 'H1' };

test('伴奏文件名带「伴奏」后缀，原声保持歌名', () => {
  assert.equal(buildDownloadBaseName(song, 'accompaniment'), '孙燕姿 - 遇见 - 伴奏');
  assert.equal(buildDownloadBaseName(song, 'none'), '孙燕姿 - 遇见');
  assert.equal(buildDownloadBaseName(song, undefined), '孙燕姿 - 遇见');
});

test('人声分轨带「人声」后缀', () => {
  assert.equal(buildDownloadBaseName(song, 'vocal'), '孙燕姿 - 遇见 - 人声');
});

test('同名任务去重：音质或音效不同不算同一任务', () => {
  const base = { id: 's1', hash: 'H1', quality: 'flac', effect: 'none' };
  assert.equal(isSameDownload(base, { ...base }), true);
  // 原声 vs 伴奏
  assert.equal(isSameDownload(base, { ...base, effect: 'accompaniment' }), false);
  // 音质不同
  assert.equal(isSameDownload(base, { ...base, quality: 'high' }), false);
  // 同 hash 不同 id（不同入口）仍算同一任务
  assert.equal(isSameDownload(base, { ...base, id: 'other' }), true);
  // 同 id 不同 hash
  assert.equal(isSameDownload(base, { ...base, hash: 'H2' }), true);
  // 都不相同
  assert.equal(isSameDownload(base, { ...base, id: 'x', hash: 'H2' }), false);
  // 缺 id 缺 hash 不应算重复
  assert.equal(isSameDownload({ quality: 'flac' }, { quality: 'flac' }), false);
});

test('重名文件自动追加序号', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyrise-dl-'));
  try {
    const first = await resolveTargetPath(dir, '孙燕姿 - 遇见', 'flac');
    assert.equal(path.basename(first), '孙燕姿 - 遇见.flac');
    fs.writeFileSync(first, 'x');
    const second = await resolveTargetPath(dir, '孙燕姿 - 遇见', 'flac');
    assert.equal(path.basename(second), '孙燕姿 - 遇见 (1).flac');
    fs.writeFileSync(second, 'x');
    const third = await resolveTargetPath(dir, '孙燕姿 - 遇见', 'flac');
    assert.equal(path.basename(third), '孙燕姿 - 遇见 (2).flac');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('文件名清理非法字符', () => {
  assert.equal(sanitizeFilenamePart('a/b:c*?"<>|'), 'a_b_c______');
});
