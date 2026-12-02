import type { PlayMode } from './playback';

export type TrayCommand =
  | 'togglePlayback'
  | 'previousTrack'
  | 'nextTrack'
  | 'volumeUp'
  | 'volumeDown'
  | 'toggleMute';

export type TrayPlaybackPayload = {
  isPlaying?: boolean;
  playMode?: PlayMode;
  volume?: number;
  /** 当前歌名，托盘菜单顶部要显示「歌手 - 歌名」。 */
  title?: string;
  /** 当前歌手。 */
  artist?: string;
  /** 桌面歌词是否显示，菜单里要勾选。 */
  lyricEnabled?: boolean;
};
