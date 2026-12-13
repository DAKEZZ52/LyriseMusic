/**
 * LyriseMusic - K歌路径校验
 * 文件：paths.ts
 * 描述：所有从渲染层传进来的路径，必须先确认落在指定根目录内，避免读写越界。
 */
import path from 'node:path';

/**
 * 把 target 解析成绝对路径，并确认它在 root 之内；否则抛错。
 * 用 path.relative 判断，避免 `startsWith` 被 `/root-evil` 这类前缀绕过。
 */
export function ensureInside(root: string, target: string): string {
  const rootAbs = path.resolve(root);
  const targetAbs = path.resolve(target);
  const rel = path.relative(rootAbs, targetAbs);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('路径越界');
  }
  return targetAbs;
}
