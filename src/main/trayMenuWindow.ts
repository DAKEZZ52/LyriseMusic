/**
 * 托盘右键菜单（自绘）。
 *
 * 为什么不用 Electron 原生 Menu：原生菜单只能纵向列表，塞不下
 * 横排播放控制、音量滑条这些。酷狗那种样式必须自己画。
 *
 * 做法：一个无边框透明窗口，加载内联 HTML，复用现有 preload 的
 * trayMenu API 跟主进程通信。失焦自动关。
 */
import { BrowserWindow, screen, ipcMain } from 'electron';
import log from './logger';

let menuWindow: BrowserWindow | null = null;

const WIDTH = 200;
/** 量不到内容高度时的兜底值，够放下全部菜单项。 */
const MENU_FALLBACK_HEIGHT = 440;

/** 把界面上的状态塞进 HTML。主进程是唯一数据源，页面只负责画。 */
export interface TrayMenuState {
  title: string;
  artist: string;
  isPlaying: boolean;
  volume: number;
  playMode: string;
  lyricEnabled: boolean;
  lyricLocked: boolean;
  loggedIn: boolean;
}

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const buildHtml = (state: TrayMenuState) => {
  const track = state.title
    ? state.artist
      ? `${state.artist} - ${state.title}`
      : state.title
    : '未在播放';

  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  /* 注意别给 html/body 设 height: 100%——那样 body 高度会跟着窗口走，
     主进程量 scrollHeight 时拿到的永远是窗口高度，高度自适应就废了。 */
  html, body {
    background: #ffffff;
    font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
    user-select: none;
  }
  .menu {
    background: #ffffff;
    padding: 3px 0 5px;
    min-height: 100%;
  }
  .controls {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 46px;
    padding: 12px 0 6px;
  }
  .controls button {
    border: 0; background: transparent; cursor: pointer;
    width: 26px; height: 26px; border-radius: 7px;
    display: flex; align-items: center; justify-content: center;
    color: #333;
  }
  .controls button:hover { background: rgba(0,0,0,.06); }
  .controls svg { width: 17px; height: 17px; fill: currentColor; }
  .controls .main svg { width: 21px; height: 21px; }

  /* 歌名长了缩起来。CSS 的 text-overflow / line-clamp 在这个 data: 窗口里
     都不生效，改成 JS 量宽度后二分截断，稳。 */
  .track {
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    text-align: center;
    font-size: 11.5px;
    color: #888;
    padding: 2px 16px 10px;
    white-space: nowrap;
    overflow: hidden;
  }

  .row {
    display: flex; align-items: center; gap: 12px;
    padding: 9px 16px;
    font-size: 13px; color: #222;
    cursor: pointer;
  }
  .row:hover { background: #f0f0f2; }
  .row.disabled { color: #bbb; cursor: default; }
  .row.disabled:hover { background: transparent; }
  .row .ico { width: 18px; height: 18px; flex: none; opacity: .72; display: flex; align-items: center; justify-content: center; }
  .row .ico svg { width: 16px; height: 16px; fill: currentColor; }
  .row .label { flex: 1; }
  .row .hint { font-size: 11.5px; color: #999; }
  .row .check { width: 13px; text-align: center; color: #22a06b; font-size: 12px; }

  /* 音量跟酷狗一样压成一行：图标 + 滑条，不占两行 */
  .vol {
    display: flex; align-items: center; gap: 12px;
    padding: 8px 16px 12px;
  }
  .vol .ico { width: 17px; height: 17px; flex: none; opacity: .72; display: flex; align-items: center; justify-content: center; }
  .vol .ico svg { width: 17px; height: 17px; fill: currentColor; }
  input[type=range] {
    -webkit-appearance: none; flex: 1; height: 3px;
    border-radius: 2px; background: #d8d8dc; outline: none;
  }
  input[type=range]::-webkit-slider-thumb {
    -webkit-appearance: none; width: 11px; height: 11px;
    border-radius: 50%; background: #333; cursor: pointer;
  }
  .sep { height: 1px; background: #ececee; margin: 6px 0; }
</style></head><body>
<div class="menu">
  <div class="controls">
    <button data-act="prev" title="上一首">
      <svg viewBox="0 0 24 24"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>
    </button>
    <button class="main" data-act="toggle" title="播放/暂停">
      ${
        state.isPlaying
          ? '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zm8 0h4v16h-4z"/></svg>'
          : '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>'
      }
    </button>
    <button data-act="next" title="下一首">
      <svg viewBox="0 0 24 24"><path d="M6 18l8.5-6L6 6zm9-12h2v12h-2z"/></svg>
    </button>
  </div>

  <div class="track">${escapeHtml(track)}</div>

  <div class="vol">
    <span class="ico"><svg viewBox="0 0 24 24"><path d="M3 10v4h4l5 4V6L7 10H3zm12.5 2a4.5 4.5 0 0 0-2-3.74v7.48A4.5 4.5 0 0 0 15.5 12z"/></svg></span>
    <input id="vol" type="range" min="0" max="100" value="${state.volume}">
  </div>

  <div class="row" data-act="lyric">
    <span class="ico"><svg viewBox="0 0 24 24"><path d="M4 5h16v2H4zm0 4h12v2H4zm0 4h16v2H4zm0 4h10v2H4z"/></svg></span>
    <span class="label">显示桌面歌词</span>
    <span class="check">${state.lyricEnabled ? '✓' : ''}</span>
  </div>
  <div class="row ${state.lyricEnabled ? '' : 'disabled'}" data-act="lock">
    <span class="ico"><svg viewBox="0 0 24 24"><path d="M12 2a5 5 0 0 0-5 5v3H6a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1h-1V7a5 5 0 0 0-5-5zm-3 8V7a3 3 0 0 1 6 0v3H9z"/></svg></span>
    <span class="label">${state.lyricLocked ? '解锁歌词' : '锁定歌词'}</span>
  </div>

  <div class="sep"></div>

  <div class="row" data-act="mode">
    <span class="ico"><svg viewBox="0 0 24 24"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/></svg></span>
    <span class="label">播放模式</span>
    <span class="hint">${escapeHtml(state.playMode)}</span>
  </div>
  <div class="row" data-act="settings">
    <span class="ico"><svg viewBox="0 0 24 24"><path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm9 4l-2-1.2.3-2.3-2.2-1.3-1.7 1.6-2.4-.7L12 5l-1 2.1-2.4.7-1.7-1.6-2.2 1.3.3 2.3L3 12l2 1.2-.3 2.3 2.2 1.3 1.7-1.6 2.4.7L12 19l1-2.1 2.4-.7 1.7 1.6 2.2-1.3-.3-2.3z"/></svg></span>
    <span class="label">选项设置</span>
  </div>
  <div class="row" data-act="window">
    <span class="ico"><svg viewBox="0 0 24 24"><path d="M3 5h18v14H3V5zm2 2v2h14V7H5z"/></svg></span>
    <span class="label">显示窗口</span>
  </div>

  <div class="sep"></div>

  <div class="row" data-act="quit">
    <span class="ico"><svg viewBox="0 0 24 24"><path d="M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5v-2H5V5h5V3zm7.6 8l-2.3-2.3 1.4-1.4L21.4 12l-4.7 4.7-1.4-1.4 2.3-2.3H9v-2h8.6z"/></svg></span>
    <span class="label">退出</span>
  </div>
</div>
<script>
  const send = (act, value) => window.electron?.trayMenu?.action(act, value);

  document.querySelectorAll('[data-act]').forEach((el) => {
    el.addEventListener('click', () => {
      if (el.classList.contains('disabled')) return;
      send(el.dataset.act);
    });
  });

  // 歌名超长就按实际像素宽度二分截断，末尾补 ...
  // CSS 的 text-overflow / line-clamp 在这个 data: 窗口里都不生效
  (() => {
    const el = document.querySelector('.track');
    if (!el) return;
    const full = el.textContent || '';
    if (!full || el.scrollWidth <= el.clientWidth) return;
    let lo = 0;
    let hi = full.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      el.textContent = full.slice(0, mid) + '...';
      if (el.scrollWidth <= el.clientWidth) lo = mid;
      else hi = mid - 1;
    }
    el.textContent = full.slice(0, Math.max(1, lo)) + '...';
  })();

  const vol = document.getElementById('vol');
  let volTimer = null;
  vol.addEventListener('input', () => {
    const v = Number(vol.value);
    if (volTimer) clearTimeout(volTimer);
    volTimer = setTimeout(() => send('volume', v), 60);
  });
</script>
</body></html>`;
};

/**
 * 量真实高度再定位。
 *
 * 底边贴工作区底部（workArea 已排除任务栏），高度不够就往上长。
 * 测不到就退回到一个够用的固定高度，别让最后一行被切掉。
 */
const measureAndPlace = async (
  win: BrowserWindow,
  place: {
    work: Electron.Rectangle;
    anchor: { x: number; y: number };
  },
): Promise<void> => {
  let height = MENU_FALLBACK_HEIGHT;
  try {
    const measured = (await win.webContents.executeJavaScript(
      'Math.ceil(Math.max(document.body.scrollHeight, document.body.getBoundingClientRect().height))',
    )) as number;
    if (Number.isFinite(measured) && measured > 120) height = Math.ceil(measured);
  } catch {
    // 量不到就用兜底值
  }

  if (win.isDestroyed()) return;

  height = Math.min(height, place.work.height - 16);

  // 底边贴工作区底部（等于任务栏上沿），高度变了从下往上长
  const y = place.work.y + place.work.height - height - 2;

  // 水平：以托盘图标为中心，夹在屏幕内
  const rawX = place.anchor.x - Math.round(WIDTH / 2);
  const x = Math.max(
    place.work.x + 8,
    Math.min(rawX, place.work.x + place.work.width - WIDTH - 8),
  );

  win.setBounds({ x, y, width: WIDTH, height });

  log.info('[TrayMenu] placed', { height, x, y, trayTop: place.anchor.y });
  win.show();
  win.focus();
};

/** 关掉菜单窗口。 */
export const closeTrayMenu = () => {
  if (!menuWindow) return;
  if (!menuWindow.isDestroyed()) menuWindow.close();
  menuWindow = null;
};

/**
 * 在光标附近弹出菜单。
 *
 * 位置算法：贴着鼠标右下角，超出屏幕就往回收。
 */
export const showTrayMenu = (state: TrayMenuState, trayBounds?: Electron.Rectangle) => {
  closeTrayMenu();

  const cursor = screen.getCursorScreenPoint();
  // 有托盘坐标就按托盘算，跟原生菜单一样贴着图标弹
  const anchor = trayBounds
    ? { x: trayBounds.x + Math.round(trayBounds.width / 2), y: trayBounds.y }
    : cursor;
  const display = screen.getDisplayNearestPoint(anchor);
  const work = display.workArea;

  // 水平：以托盘图标为中心，夹在屏幕内
  const rawX = anchor.x - Math.round(WIDTH / 2);
  const x = Math.max(work.x + 8, Math.min(rawX, work.x + work.width - WIDTH - 8));

  // 垂直：托盘在屏幕下半部分（任务栏在下面）就往上展开，
  // 上沿贴着托盘顶部；否则退回到挂在工作区底部。
  // trayBounds.y 在 Windows 上不可靠（受 DPI 和任务栏高度影响，实测差 100px），
  // 垂直方向干脆用工作区底边——workArea 已经扣掉了任务栏，底边就是任务栏上沿。
  const initY = work.y + work.height - MENU_FALLBACK_HEIGHT - 2;

  menuWindow = new BrowserWindow({
    width: WIDTH,
    height: MENU_FALLBACK_HEIGHT,
    x,
    y: initY,
    frame: false,
    // 之前用 transparent: true，Windows 下的分层合成把 .menu 的白底吃掉了，
    // 结果是文字直接压在桌面上。改成不透明窗口 + 系统圆角更稳。
    transparent: false,
    backgroundColor: '#ffffff',
    roundedCorners: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    hasShadow: false,
    webPreferences: {
      preload: require('path').join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  menuWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildHtml(state))}`);

  // 高度按内容实测。
  //
  // ready-to-show 那会儿布局可能还没算完，量出来偏小，窗口就会把
  // 最后一行（退出）切掉一半。所以等一小会儿再量，并且给个下限。
  const placeCtx = { work, anchor };

  menuWindow.once('ready-to-show', () => {
    const win = menuWindow;
    if (!win || win.isDestroyed()) return;

    setTimeout(() => {
      if (!win.isDestroyed()) void measureAndPlace(win, placeCtx);
    }, 60);
  });

  // 点到别处就收起来
  menuWindow.on('blur', () => closeTrayMenu());
  menuWindow.on('closed', () => {
    menuWindow = null;
  });

  log.info('[TrayMenu] shown');
};

/** 主进程侧的动作处理。由 tray.ts 注入，避免循环依赖。 */
export const registerTrayMenuIpc = (handler: (action: string, value?: number) => void) => {
  ipcMain.on('tray-menu:action', (_event, action: string, value?: number) => {
    if (action === 'volume') {
      handler(action, typeof value === 'number' ? value : undefined);
      return;
    }
    // 除音量外点完就关
    closeTrayMenu();
    handler(action);
  });
};
