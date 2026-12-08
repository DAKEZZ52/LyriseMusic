/**
 * 登录设备列表的平台标签
 * 文件：loginDeviceLabel.ts
 *
 * 酷狗 /v2/get_dev 返回的 `app` 已经是一段现成文案（「安卓酷狗概念版」这种），
 * 但同一个账号下多端混用时分不清客户端版本。这里按 appid 归一出
 * 「平台 · 客户端」，本机那条单独标成里拉音乐。
 *
 * 纯函数，放 utils 里方便单测。
 */

/** 本机（当前登录设备）的客户端名。PC 版叫 Lyrise 音乐，安卓那边才是里拉音乐不同名。 */
export const LOCAL_CLIENT_LABEL = 'Lyrise 音乐';

/** appid → 客户端名。3116/3166 是概念版，1001/1002/1005 是标准版酷狗音乐。 */
const CLIENT_APPID_LABELS: Record<string, string> = {
  '3116': '概念版',
  '3166': '概念版',
  '1001': '酷狗音乐',
  '1002': '酷狗音乐',
  '1005': '酷狗音乐',
};

const PLATFORM_RULES: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /ipad|平板|tablet/, label: '平板' },
  { pattern: /mac|darwin|osx/, label: 'macOS' },
  { pattern: /ios|iphone|ipod/, label: 'iOS' },
  { pattern: /android|安卓|harmony|鸿蒙/, label: '安卓' },
  { pattern: /windows|win32|win64/, label: 'Windows' },
  { pattern: /web|网页|浏览器|h5/, label: '网页' },
];

export interface LoginDeviceLabelInput {
  /** 接口返回的 app 字段，可能已经是「安卓酷狗概念版」这类文案 */
  platform: string;
  /** 接口返回的 appid，概念版 3116/3166，标准版 1001/1002/1005 */
  appid: string;
  /** 是否本机 */
  isCurrent: boolean;
}

/** 只取平台名：Windows / macOS / iOS / 安卓 / 平板 / 网页 */
export const resolvePlatformBase = (platform: string, appid = ''): string => {
  const text = `${platform} ${appid}`.toLowerCase();
  const hit = PLATFORM_RULES.find((rule) => rule.pattern.test(text));
  if (hit) return hit.label;
  const trimmed = platform.trim();
  return trimmed || '未知设备';
};

/** 设备卡片上显示的平台标签 */
export const resolveDevicePlatformLabel = ({
  platform,
  appid,
  isCurrent,
}: LoginDeviceLabelInput): string => {
  const base = resolvePlatformBase(platform, appid);
  if (isCurrent) return `${base} · ${LOCAL_CLIENT_LABEL}`;
  const client = CLIENT_APPID_LABELS[String(appid).trim()];
  if (client) return `${base} · ${client}`;
  // 认不出客户端的（网页、手表等）保留接口原话，别硬编一个错的
  return platform.trim() || base;
};
