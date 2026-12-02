/**
 * 托盘右键菜单。
 *
 * 布局照桌面版那样：
 *   当前歌名（不可点）
 *   ─────
 *   播放 / 上一首 / 下一首 / 播放模式（带图标）
 *   ─────
 *   音量 + 增减 + 静音
 *   ─────
 *   显示桌面歌词（勾选）/ 锁定歌词
 *   ─────
 *   选项设置 / 显示窗口 / 退出
 */
import { Menu, Tray, app, nativeImage, type MenuItemConstructorOptions } from 'electron';
import { statSync } from 'fs';
import { join } from 'path';
import { quitApplication } from './window';
import { DEFAULT_PLAYER_VOLUME, type PlayMode } from '../shared/playback';
import type { DesktopLyricSnapshot } from '../shared/desktopLyric';
import type { TrayCommand, TrayPlaybackPayload } from '../shared/tray';
import log from './logger';
import { resolveTrayIconPath } from './appIcons';
import { registerTrayMenuIpc, showTrayMenu, type TrayMenuState } from './trayMenuWindow';

interface TrayContext {
  getMainWindow: () => Electron.BrowserWindow | null;
  restoreWindow: () => void | Promise<void>;
  getDesktopLyricSnapshot: () => DesktopLyricSnapshot;
  toggleDesktopLyricLock: () => DesktopLyricSnapshot | Promise<DesktopLyricSnapshot>;
  /** 开关桌面歌词。菜单里那项要能直接打开/关掉。 */
  toggleDesktopLyric?: () => DesktopLyricSnapshot | Promise<DesktopLyricSnapshot>;
  /** 打开设置页。 */
  openSettings?: () => void | Promise<void>;
}

type TrayPlaybackState = Required<TrayPlaybackPayload>;

let appTray: Tray | null = null;
let trayContext: TrayContext | null = null;
let cachedTrayImage: { key: string; image: Electron.NativeImage } | null = null;
let appliedTrayImageKey: string | null = null;
let playbackState: TrayPlaybackState = {
  isPlaying: false,
  playMode: 'list',
  volume: DEFAULT_PLAYER_VOLUME,
  title: '',
  artist: '',
  lyricEnabled: false,
};

const playModeLabelMap: Record<PlayMode, string> = {
  sequential: '顺序播放',
  list: '列表循环',
  random: '随机播放',
  single: '单曲循环',
};

/* ── 菜单图标 ──
 * 16x16 白色线条图，放在 build/icons 下，打包时随 extraResources 一起进去。
 * 找不到就返回空，菜单项退化成纯文字，不会崩。
 */
const menuIconCache = new Map<string, Electron.NativeImage>();

const menuIcon = (name: string): Electron.NativeImage | undefined => {
  const cached = menuIconCache.get(name);
  if (cached) return cached;

  const dir = app.isPackaged
    ? join(process.resourcesPath, 'icons')
    : join(process.cwd(), 'build/icons');
  const path = join(dir, `menu_${name}.png`);

  try {
    const image = nativeImage.createFromPath(path);
    if (image.isEmpty()) return undefined;
    menuIconCache.set(name, image);
    return image;
  } catch {
    return undefined;
  }
};

const getTrayIconCacheKey = (iconPath: string) => {
  if (!iconPath) return `${process.platform}:empty`;
  try {
    const stats = statSync(iconPath);
    return `${process.platform}:${iconPath}:${stats.size}:${stats.mtimeMs}`;
  } catch {
    return `${process.platform}:${iconPath}:missing`;
  }
};

const clearTrayImageCache = () => {
  cachedTrayImage = null;
  appliedTrayImageKey = null;
};

const getTrayImage = () => {
  const iconPath = resolveTrayIconPath();
  const cacheKey = getTrayIconCacheKey(iconPath);
  if (cachedTrayImage?.key === cacheKey) return cachedTrayImage;

  try {
    const image = nativeImage.createFromPath(iconPath);
    if (image.isEmpty()) {
      log.warn('[Tray] Icon image is empty:', iconPath);
      cachedTrayImage = { key: cacheKey, image: nativeImage.createEmpty() };
      return cachedTrayImage;
    }
    const resized =
      process.platform === 'darwin' ? image.resize({ width: 18, height: 18 }) : image;
    cachedTrayImage = { key: cacheKey, image: resized };
    return cachedTrayImage;
  } catch (error) {
    log.warn('[Tray] Failed to load icon:', error);
    cachedTrayImage = { key: cacheKey, image: nativeImage.createEmpty() };
    return cachedTrayImage;
  }
};

const applyTrayImageIfNeeded = () => {
  if (!appTray) return;
  const iconPath = resolveTrayIconPath();
  const key = getTrayIconCacheKey(iconPath);
  if (appliedTrayImageKey === key) return;
  const { image } = getTrayImage();
  if (!image.isEmpty()) {
    appTray.setImage(image);
    appliedTrayImageKey = key;
  }
};

const forwardCommandToRenderer = (command: TrayCommand) => {
  const win = trayContext?.getMainWindow();
  if (!win || win.isDestroyed()) return;
  win.webContents.send('tray:command', command);
};

const setPlayModeFromTray = (mode: PlayMode) => {
  const win = trayContext?.getMainWindow();
  if (!win || win.isDestroyed()) return;
  win.webContents.send('tray:set-play-mode', mode);
};

const toggleDesktopLyricLockFromMenu = async () => {
  if (!trayContext) return;
  await trayContext.toggleDesktopLyricLock();
  rebuildTrayMenu();
};

const toggleDesktopLyricFromMenu = async () => {
  if (!trayContext?.toggleDesktopLyric) return;
  await trayContext.toggleDesktopLyric();
  rebuildTrayMenu();
};

const openSettingsFromMenu = () => {
  void Promise.resolve(trayContext?.openSettings?.());
};

/** 当前歌名。没有就显示「未在播放」，别留一行空白。 */
const currentTrackLabel = (): string => {
  const title = playbackState.title?.trim();
  const artist = playbackState.artist?.trim();
  if (!title) return '未在播放';
  return artist ? `${artist} - ${title}` : title;
};

const createPlaybackMenuItems = (): MenuItemConstructorOptions[] => [
  {
    label: playbackState.isPlaying ? '暂停' : '播放',
    icon: menuIcon(playbackState.isPlaying ? 'pause' : 'play'),
    click: () => forwardCommandToRenderer('togglePlayback'),
  },
  {
    label: '上一首',
    icon: menuIcon('prev'),
    click: () => forwardCommandToRenderer('previousTrack'),
  },
  {
    label: '下一首',
    icon: menuIcon('next'),
    click: () => forwardCommandToRenderer('nextTrack'),
  },
  {
    label: '播放模式',
    submenu: (Object.entries(playModeLabelMap) as Array<[PlayMode, string]>).map<MenuItemConstructorOptions>(
      ([mode, label]) => ({
        label,
        type: 'radio',
        checked: playbackState.playMode === mode,
        click: () => setPlayModeFromTray(mode),
      }),
    ),
  },
];

const createVolumeMenuItems = (): MenuItemConstructorOptions[] => [
  {
    label: `音量 ${Math.round(playbackState.volume)}%`,
    icon: menuIcon('volume'),
    enabled: false,
  },
  {
    label: '增大音量',
    click: () => forwardCommandToRenderer('volumeUp'),
  },
  {
    label: '减小音量',
    click: () => forwardCommandToRenderer('volumeDown'),
  },
  {
    label: '静音 / 取消静音',
    click: () => forwardCommandToRenderer('toggleMute'),
  },
];

const createDesktopLyricMenuItems = (): MenuItemConstructorOptions[] => {
  const snapshot = trayContext?.getDesktopLyricSnapshot();
  const opened = snapshot?.settings.enabled ?? playbackState.lyricEnabled ?? false;
  const locked = opened && (snapshot?.settings.locked ?? false);

  return [
    {
      label: '显示桌面歌词',
      icon: menuIcon('lyric'),
      type: 'checkbox',
      checked: opened,
      enabled: Boolean(trayContext?.toggleDesktopLyric),
      click: () => void toggleDesktopLyricFromMenu(),
    },
    {
      label: locked ? '解锁歌词' : '锁定歌词',
      icon: menuIcon('lock'),
      enabled: opened,
      click: () => void toggleDesktopLyricLockFromMenu(),
    },
  ];
};

/** 把主进程的状态整理成菜单窗口要的格式。 */
const buildMenuState = (): TrayMenuState => {
  const snapshot = trayContext?.getDesktopLyricSnapshot();
  return {
    title: playbackState.title ?? '',
    artist: playbackState.artist ?? '',
    isPlaying: playbackState.isPlaying,
    volume: Math.round(playbackState.volume),
    playMode: playModeLabelMap[playbackState.playMode] ?? '列表循环',
    lyricEnabled: snapshot?.settings.enabled ?? false,
    lyricLocked: snapshot?.settings.locked ?? false,
    loggedIn: true,
  };
};

/** 菜单窗口点了某一项。 */
const handleMenuAction = (action: string, value?: number) => {
  switch (action) {
    case 'toggle':
      forwardCommandToRenderer('togglePlayback');
      break;
    case 'prev':
      forwardCommandToRenderer('previousTrack');
      break;
    case 'next':
      forwardCommandToRenderer('nextTrack');
      break;
    case 'volume':
      if (typeof value === 'number') {
        const win = trayContext?.getMainWindow();
        win?.webContents.send('tray:set-volume', value);
        playbackState = { ...playbackState, volume: value };
      }
      break;
    case 'lyric':
      void toggleDesktopLyricFromMenu();
      break;
    case 'lock':
      void toggleDesktopLyricLockFromMenu();
      break;
    case 'mode': {
      // 依次切换，跟原来那个子菜单等价
      const order: PlayMode[] = ['list', 'single', 'random', 'sequential'];
      const idx = order.indexOf(playbackState.playMode);
      setPlayModeFromTray(order[(idx + 1) % order.length]);
      break;
    }
    case 'settings':
      void Promise.resolve(trayContext?.openSettings?.());
      break;
    case 'window':
      void trayContext?.restoreWindow();
      break;
    case 'quit':
      quitApplication();
      break;
    default:
      break;
  }
};

const createTrayMenu = () => {
  return Menu.buildFromTemplate([
    // 顶部：当前在播什么。不可点，纯粹当信息行。
    {
      label: currentTrackLabel(),
      enabled: false,
    },
    { type: 'separator' },
    ...createPlaybackMenuItems(),
    { type: 'separator' },
    ...createVolumeMenuItems(),
    { type: 'separator' },
    ...createDesktopLyricMenuItems(),
    { type: 'separator' },
    {
      label: '选项设置',
      icon: menuIcon('settings'),
      enabled: Boolean(trayContext?.openSettings),
      click: openSettingsFromMenu,
    },
    {
      label: '显示窗口',
      icon: menuIcon('window'),
      click: () => void trayContext?.restoreWindow(),
    },
    { type: 'separator' },
    {
      label: '退出',
      icon: menuIcon('quit'),
      click: () => quitApplication(),
    },
  ]);
};

export const createDockMenu = () =>
  Menu.buildFromTemplate([
    ...createPlaybackMenuItems(),
    { type: 'separator' },
    ...createDesktopLyricMenuItems(),
  ]);

const rebuildTrayMenu = () => {
  if (appTray) {
    applyTrayImageIfNeeded();
    appTray.setToolTip('Lyrise 音乐');
  }

  if (process.platform === 'darwin') {
    app.dock?.setMenu(createDockMenu());
  }
};

export const refreshTrayMenus = () => {
  rebuildTrayMenu();
};

let menuIpcRegistered = false;

export const initTray = (context: TrayContext) => {
  trayContext = context;
  if (!menuIpcRegistered) {
    registerTrayMenuIpc(handleMenuAction);
    menuIpcRegistered = true;
  }
  if (appTray) {
    rebuildTrayMenu();
    return appTray;
  }

  const trayImage = getTrayImage();
  appTray = new Tray(trayImage.image);
  appliedTrayImageKey = trayImage.key;
  appTray.setToolTip('Lyrise 音乐');

  appTray.on('click', () => {
    void trayContext?.restoreWindow();
  });

  appTray.on('right-click', () => {
    // 原生菜单塞不下横排播放控制和音量滑条，改弹自绘窗口
    showTrayMenu(buildMenuState(), appTray?.getBounds());
  });

  return appTray;
};

export const refreshTray = () => {
  if (!trayContext) return null;
  clearTrayImageCache();
  if (appTray) {
    destroyTray();
  }
  return initTray(trayContext);
};

export const destroyTray = () => {
  if (!appTray) return;
  appTray.destroy();
  appTray = null;
  clearTrayImageCache();
};

export const updateTrayPlaybackState = (nextState: Partial<TrayPlaybackState>) => {
  playbackState = {
    ...playbackState,
    ...nextState,
  };
  rebuildTrayMenu();
};
