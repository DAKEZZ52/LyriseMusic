import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  LOCAL_CLIENT_LABEL,
  resolveDevicePlatformLabel,
  resolvePlatformBase,
} from '../src/renderer/utils/loginDeviceLabel.ts';

test('appid 3116 / 3166 标成概念版', () => {
  assert.equal(
    resolveDevicePlatformLabel({ platform: '安卓酷狗概念版', appid: '3116', isCurrent: false }),
    '安卓 · 概念版',
  );
  assert.equal(
    resolveDevicePlatformLabel({ platform: 'Windows', appid: '3166', isCurrent: false }),
    'Windows · 概念版',
  );
});

test('标准版 appid 标成酷狗音乐', () => {
  for (const appid of ['1001', '1002', '1005']) {
    assert.equal(
      resolveDevicePlatformLabel({ platform: '安卓酷狗音乐', appid, isCurrent: false }),
      '安卓 · 酷狗音乐',
    );
  }
});

test('本机那条覆盖成 Lyrise 音乐，不管 appid 是什么', () => {
  assert.equal(
    resolveDevicePlatformLabel({ platform: 'Windows酷狗概念版', appid: '3116', isCurrent: true }),
    `Windows · ${LOCAL_CLIENT_LABEL}`,
  );
});

test('认不出的 appid 保留接口原话，别硬编一个错的', () => {
  assert.equal(
    resolveDevicePlatformLabel({ platform: '网页版酷狗', appid: '9999', isCurrent: false }),
    '网页版酷狗',
  );
});

test('平台名从文案里认出来', () => {
  assert.equal(resolvePlatformBase('安卓酷狗概念版'), '安卓');
  assert.equal(resolvePlatformBase('Windows酷狗音乐'), 'Windows');
  assert.equal(resolvePlatformBase('iPad'), '平板');
  assert.equal(resolvePlatformBase('iPhone'), 'iOS');
  assert.equal(resolvePlatformBase('MacBook Pro'), 'macOS');
});

test('平台文案为空时给出兜底', () => {
  assert.equal(resolvePlatformBase(''), '未知设备');
  assert.equal(
    resolveDevicePlatformLabel({ platform: '', appid: '', isCurrent: false }),
    '未知设备',
  );
});
