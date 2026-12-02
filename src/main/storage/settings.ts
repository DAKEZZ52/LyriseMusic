import { MAIN_WINDOW_DEFAULT_SIZE } from '../windowSizing';
import type { WindowBackground } from '../../shared/windowBackground';
import type { CloseBehavior, ThemeMode } from '../../shared/app';
import type { DesktopLyricSettings } from '../../shared/desktopLyric';
import { DEFAULT_DESKTOP_LYRIC_SETTINGS } from '../../shared/desktopLyric';
import type { LogSettings } from '../../shared/logging';
import { DEFAULT_LOG_SETTINGS } from '../../shared/logging';
import { getKvStorage } from './kv';

export type MainWindowState = {
  width: number;
  height: number;
  x?: number;
  y?: number;
  isMaximized: boolean;
};

export type MiniPlayerWindowState = {
  width: number;
  height: number;
  x?: number;
  y?: number;
  alwaysOnTop: boolean;
};

export type MainAppSettings = {
  closeBehavior: CloseBehavior;
  theme: ThemeMode;
  windowBackground: WindowBackground;
  windowZoomLevel: number;
  rememberWindowSize: boolean;
  preventSleep: boolean;
  disableGpuAcceleration: boolean;
  autoLaunch: boolean;
  startMinimized: boolean;
  highDpiEnabled: boolean;
  dpiScale: number;
  devToolsEnabled: boolean;
  taskbarCoverPreview: boolean;
  taskbarProgress: boolean;
  windowState: MainWindowState;
  miniPlayerWindowState: MiniPlayerWindowState;
};

export type DesktopLyricWindowState = {
  width: number;
  height: number;
  x?: number;
  y?: number;
};

export type DesktopLyricPersistedSettings = DesktopLyricSettings & {
  windowState: DesktopLyricWindowState;
};

export const DEFAULT_MAIN_APP_SETTINGS: MainAppSettings = {
  closeBehavior: 'tray',
  theme: 'system',
  // 默认开毛玻璃：Win11 上观感最好，受不了的用户自己切「关闭」。
  windowBackground: { enabled: true, transparency: 0, frosted: true, color: '' },
  windowZoomLevel: 0,
  rememberWindowSize: true,
  preventSleep: true,
  disableGpuAcceleration: false,
  autoLaunch: false,
  startMinimized: false,
  highDpiEnabled: false,
  dpiScale: 1,
  devToolsEnabled: false,
  taskbarCoverPreview: false,
  taskbarProgress: true,
  windowState: {
    ...MAIN_WINDOW_DEFAULT_SIZE,
    isMaximized: false,
  },
  miniPlayerWindowState: {
    width: 560,
    height: 120,
    alwaysOnTop: false,
  },
};

export const DEFAULT_DESKTOP_LYRIC_PERSISTED_SETTINGS: DesktopLyricPersistedSettings = {
  ...DEFAULT_DESKTOP_LYRIC_SETTINGS,
  windowState: {
    width: 800,
    height: 180,
  },
};

const MAIN_SETTINGS_KEY = 'main:settings';
const LOG_SETTINGS_KEY = 'main:logSettings';
const DESKTOP_LYRIC_SETTINGS_KEY = 'main:desktopLyricSettings';

const mergeObject = <T extends Record<string, unknown>>(defaults: T, saved: Partial<T> | null): T =>
  ({
    ...defaults,
    ...(saved ?? {}),
  }) as T;

/**
 * 老配置的一次性迁移：把「窗口背景效果＝关闭」迁到毛玻璃。
 *
 * 之前默认是关闭，改代码只影响新装用户；已经存过配置的不会变。
 * 用 kv 里一个独立标记做闸门，保证只迁一次——用户手动切回关闭后
 * 不会再被强行改回去。
 */
const WINDOW_FROST_MIGRATION_KEY = 'main:windowFrostMigrated';

const migrateWindowFrostDefault = (
  saved: Partial<MainAppSettings> | null,
): Partial<MainAppSettings> | null => {
  const kv = getKvStorage();
  if (kv.get<boolean>(WINDOW_FROST_MIGRATION_KEY) === true) return saved;

  kv.set(WINDOW_FROST_MIGRATION_KEY, true);

  // 没存过配置 = 新装用户，走新默认值就行，不用迁
  if (!saved) return saved;

  const bg = saved.windowBackground;
  // 只在「明确关闭过」的情况下迁；已经是透明/毛玻璃的不动
  if (bg && bg.enabled !== true) {
    return {
      ...saved,
      windowBackground: { enabled: true, transparency: 0, frosted: true, color: '' },
    };
  }
  return saved;
};

export const getMainAppSettings = (): MainAppSettings => {
  const raw = getKvStorage().get<Partial<MainAppSettings>>(MAIN_SETTINGS_KEY);
  const saved = migrateWindowFrostDefault(raw);
  const merged = mergeObject(DEFAULT_MAIN_APP_SETTINGS, saved);
  return {
    ...merged,
    windowState: {
      ...DEFAULT_MAIN_APP_SETTINGS.windowState,
      ...(saved?.windowState ?? {}),
    },
    miniPlayerWindowState: {
      ...DEFAULT_MAIN_APP_SETTINGS.miniPlayerWindowState,
      ...(saved?.miniPlayerWindowState ?? {}),
    },
  };
};

export const setMainAppSetting = <K extends keyof MainAppSettings>(
  key: K,
  value: MainAppSettings[K],
) => {
  const next = {
    ...getMainAppSettings(),
    [key]: value,
  };
  getKvStorage().set(MAIN_SETTINGS_KEY, next);
};

export const getDisableGpuAccelerationSetting = () =>
  Boolean(getMainAppSettings().disableGpuAcceleration);

export const getHighDpiSettings = () => {
  const settings = getMainAppSettings();
  const dpiScale = Math.min(2, Math.max(0.5, Number(settings.dpiScale) || 1));
  return {
    enabled: Boolean(settings.highDpiEnabled),
    dpiScale,
  };
};

export const getDevToolsEnabledSetting = () => Boolean(getMainAppSettings().devToolsEnabled);

export const getPersistedLogSettings = (): LogSettings =>
  getKvStorage().get<LogSettings>(LOG_SETTINGS_KEY) ?? DEFAULT_LOG_SETTINGS;

export const setPersistedLogSettings = (settings: LogSettings) => {
  getKvStorage().set(LOG_SETTINGS_KEY, settings);
};

export const getDesktopLyricPersistedSettings = (): DesktopLyricPersistedSettings => {
  const saved = getKvStorage().get<Partial<DesktopLyricPersistedSettings>>(
    DESKTOP_LYRIC_SETTINGS_KEY,
  );
  const merged = mergeObject(DEFAULT_DESKTOP_LYRIC_PERSISTED_SETTINGS, saved);
  return {
    ...merged,
    windowState: {
      ...DEFAULT_DESKTOP_LYRIC_PERSISTED_SETTINGS.windowState,
      ...(saved?.windowState ?? {}),
    },
  };
};

export const patchDesktopLyricPersistedSettings = (
  patch: Partial<DesktopLyricPersistedSettings>,
) => {
  getKvStorage().set(DESKTOP_LYRIC_SETTINGS_KEY, {
    ...getDesktopLyricPersistedSettings(),
    ...patch,
    windowState: {
      ...getDesktopLyricPersistedSettings().windowState,
      ...(patch.windowState ?? {}),
    },
  });
};
