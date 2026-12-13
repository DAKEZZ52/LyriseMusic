/**
 * LyriseMusic - 人声分离服务
 * 文件：service.ts
 * 描述：把「加载模型 → 推理 → 暂存波形」从 IPC 层抽出来，供 separator IPC 与 K歌 复用。
 */
import log from 'electron-log';
import { MODEL_LIST, isModelDownloaded, loadSession } from './model';
import { separate } from './mdxSeparator';
import type { SeparatorPcmInput, SeparatorProgress, SeparatorResult } from '../../shared/separator';
import type { InferenceSession } from 'onnxruntime-node';

/** 已加载的推理会话缓存（按 modelId）。 */
const sessionCache = new Map<string, InferenceSession>();

/** 分离出的两条轨（还在内存里，未落盘）。 */
export interface Stems {
  baseName: string;
  sampleRate: number;
  vocals: Float32Array[];
  instrumental: Float32Array[];
  /** 变调半音数（0 = 原调） */
  keyShift: number;
}

interface PendingStems {
  id: string;
  stems: Stems;
}

let pendingStems: PendingStems | null = null;
let pendingSeq = 0;

/** 清理文件名中的非法字符。 */
export function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'audio';
}

export type SeparatorProgressFn = (stage: SeparatorProgress['stage'], percent: number) => void;

export interface SeparatePcmPayload {
  modelId: string;
  input: SeparatorPcmInput;
}

/**
 * 跑一次分离：校验模型 → 加载会话 → 推理 → 暂存波形。
 * 与原先 IPC handler 的行为一致，只是把进度回调改成参数。
 */
export async function separatePcm(
  payload: SeparatePcmPayload,
  onProgress: SeparatorProgressFn = () => {},
): Promise<{ result: SeparatorResult; stems: Stems }> {
  const spec = MODEL_LIST.find((s) => s.id === payload.modelId);
  if (!spec) throw new Error('未找到所选模型');
  if (!isModelDownloaded(spec)) throw new Error('请先在分离模型处下载模型');

  const { input } = payload;
  if (!input || !Array.isArray(input.data) || input.data.length === 0) {
    throw new Error('音频数据为空');
  }

  const data: Float32Array[] = input.data.map((channel) =>
    Float32Array.from(channel as ArrayLike<number>),
  );
  if (data.length === 0 || data[0].length === 0) throw new Error('音频数据为空');

  let session = sessionCache.get(spec.id);
  if (!session) {
    session = await loadSession(spec);
    sessionCache.set(spec.id, session);
  }

  const result = await separate(data, spec, session, (p) => onProgress('separate', p));

  pendingSeq += 1;
  const cacheId = `separator-${pendingSeq}`;
  const keyShiftRaw = Number(input?.keyShift ?? 0);
  const stems: Stems = {
    baseName: safeFileName(input.baseName),
    sampleRate: input.sampleRate,
    vocals: result.vocals,
    instrumental: result.instrumental,
    keyShift: Number.isFinite(keyShiftRaw) ? keyShiftRaw : 0,
  };
  pendingStems = { id: cacheId, stems };

  const durationSec = input.sampleRate > 0 ? data[0].length / input.sampleRate : 0;
  return {
    result: {
      cacheId,
      baseName: stems.baseName,
      sampleRate: stems.sampleRate,
      durationSec,
    } satisfies SeparatorResult,
    stems,
  };
}

/** 取回最近一次分离的波形（separator:save 用）。 */
export function getPendingStems(cacheId: string): Stems | null {
  if (!pendingStems || pendingStems.id !== cacheId) return null;
  return pendingStems.stems;
}

/** 释放暂存的波形，避免长会话一直占内存。 */
export function clearPendingStems(): void {
  pendingStems = null;
  log.debug('[Separator] pending stems cleared');
}
