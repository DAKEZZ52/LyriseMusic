import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { ensureInside } from '../src/main/karaoke/paths.ts';

const root = path.join('C:', 'data', 'karaoke');

test('根目录内的路径放行', () => {
  const target = path.join(root, 'works', 'abc', 'take.wav');
  assert.equal(ensureInside(root, target), path.resolve(target));
});

test('向上一级越界被拒', () => {
  assert.throws(() => ensureInside(root, path.join(root, '..', 'secret.txt')), /路径越界/);
});

test('前缀相同但不在根内的路径被拒', () => {
  assert.throws(
    () => ensureInside(root, path.join('C:', 'data', 'karaoke-evil', 'x.wav')),
    /路径越界/,
  );
});

test('根目录本身被拒（不是文件路径）', () => {
  assert.throws(() => ensureInside(root, root), /路径越界/);
});
