<script setup lang="ts">
/**
 * 小房间 · 音频设置面板
 *
 * 从原来 1600 行的 ChatRoom.vue 里抽出来，单独一个组件：
 *   - 输入设备（麦克风）选择 + 麦克风音量
 *   - 输出设备（扬声器）选择 + 输出音量 + 静音
 *   - 选择结果存 localStorage，下次进房自动套用
 *
 * 麦克风的增益链和开关麦统一走 useMicGain 单例，
 * 跟悬浮窗共用同一条轨道，不会打架。
 */
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { useMicGain } from '@/composables/useMicGain';
import Tooltip from '@/components/ui/Tooltip.vue';
import { CHATROOM_AUDIO_SETTINGS_KEY, applySpeakerOutput } from '@/utils/chatroomAudioOutput';
import { logger } from '@/utils/logger';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();

const { adsMicId, adsMicVol, adsMuted, adsMicOn, adsChangeMic } = useMicGain();

const mics = ref<any[]>([]);
const speakers = ref<any[]>([]);
const speakerId = ref('');
const speakerVol = ref(85);
const speakerMuted = ref(false);

const ADS_KEY = CHATROOM_AUDIO_SETTINGS_KEY;

/**
 * 把当前音量/静音/输出设备套到房间里现有的音频元素上。
 * 先落盘再套：新轨道 attach 时由 livekitClient 自己按 localStorage 套一遍，
 * 两边读的是同一份设置，避免「设置里静音了、新进来的人还有声音」。
 */
function applySpeakerVolume() {
  save();
  document
    .querySelectorAll('audio.lk-voice-audio')
    .forEach((el) => applySpeakerOutput(el as HTMLAudioElement));
}

function changeSpeaker(_id: string) {
  applySpeakerVolume();
}

function save() {
  try {
    localStorage.setItem(
      ADS_KEY,
      JSON.stringify({
        micId: adsMicId.value,
        speakerId: speakerId.value,
        micVol: adsMicVol.value,
        speakerVol: speakerVol.value,
        speakerMuted: speakerMuted.value,
      }),
    );
  } catch (e) {
    logger.debug('AudioSettings', '保存音频设备设置失败', e);
  }
}

function restore() {
  try {
    const raw = localStorage.getItem(ADS_KEY);
    if (!raw) return;
    const o = JSON.parse(raw);
    if (o?.micId) adsMicId.value = o.micId;
    if (o?.speakerId) speakerId.value = o.speakerId;
    if (typeof o?.micVol === 'number') adsMicVol.value = o.micVol;
    if (typeof o?.speakerVol === 'number') speakerVol.value = o.speakerVol;
    if (typeof o?.speakerMuted === 'boolean') speakerMuted.value = o.speakerMuted;
    setTimeout(() => applySpeakerVolume(), 0);
  } catch (e) {
    logger.debug('AudioSettings', '恢复音频设备设置失败', e);
  }
}

/** 设备 label 尾部常带硬件 ID，显示时去掉；虚拟声卡加个标记。 */
function displayLabel(d: any, fallback = '输入设备'): string {
  const raw = d?.label || fallback;
  return raw.replace(/\s*\((?:[0-9a-f]{8}|[0-9a-f]{4}:[0-9a-f]{4})\)\s*$/i, '');
}

function isVirtual(label: string): boolean {
  const l = (label || '').toLowerCase();
  return [
    '总线',
    'virtual',
    'vrec',
    'playback',
    'cable',
    'voicemeeter',
    'stereo mix',
    '立体声混音',
    'loopback',
    '混音',
    'vb-audio',
  ].some((k) => l.includes(k));
}

async function loadDevices() {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t: any) => t.stop());
  } catch (e) {
    logger.debug('AudioSettings', '申请麦克风权限失败，设备列表可能不完整', e);
  }

  try {
    const ds = await navigator.mediaDevices.enumerateDevices();
    // Windows 会多出「Default -」「Communications -」这类角色条目，
    // 跟真实设备是同一个硬件，留着只会让人选错，过滤掉。
    const dropRoleStub = (arr: any[]) => {
      const real = arr.filter(
        (d: any) => !/^(Default|Communications)\s*-/i.test((d.label || '').trim()),
      );
      return real.length ? real : arr;
    };
    const dedupe = (arr: any[]) => {
      const seen = new Set<string>();
      return arr.filter((d: any) => {
        const key = displayLabel(d).trim().toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    };

    mics.value = dropRoleStub(dedupe(ds.filter((d: any) => d.kind === 'audioinput')));
    speakers.value = dropRoleStub(dedupe(ds.filter((d: any) => d.kind === 'audiooutput')));

    const hasMic = mics.value.some((d: any) => d.deviceId === adsMicId.value);
    const hasSpk = speakers.value.some((d: any) => d.deviceId === speakerId.value);
    if (!hasMic && mics.value[0]) adsMicId.value = mics.value[0].deviceId;
    if (!hasSpk && speakers.value[0]) speakerId.value = speakers.value[0].deviceId;
  } catch (e) {
    logger.warn('AudioSettings', '枚举音频设备失败', e);
  }
}

const micLabel = computed(() => {
  const d = mics.value.find((x: any) => x.deviceId === adsMicId.value);
  return d ? displayLabel(d, '麦克风') : '麦克风';
});

const speakerLabel = computed(() => {
  const d = speakers.value.find((x: any) => x.deviceId === speakerId.value);
  return d ? displayLabel(d, '扬声器') : '扬声器';
});

function toggleSpeakerMute() {
  speakerMuted.value = !speakerMuted.value;
  applySpeakerVolume();
  save();
}

watch(adsMicId, (id) => {
  if (!id) return;
  void adsChangeMic(id);
  save();
});
watch(speakerId, (id) => {
  if (!id) return;
  changeSpeaker(id);
  save();
});
watch(speakerVol, () => {
  applySpeakerVolume();
  save();
});
watch(adsMicVol, () => save());

const onDeviceChange = () => void loadDevices();

onMounted(() => {
  restore();
  void loadDevices();
  navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange);
});

onUnmounted(() => {
  navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange);
});
</script>

<template>
  <div v-if="props.open" class="mask" @click.self="emit('close')">
    <div class="panel">
      <header class="head">
        <span>音频设置</span>
        <button class="x" @click="emit('close')">×</button>
      </header>

      <div class="body">
        <!-- 输入 -->
        <section>
          <div class="label">麦克风</div>
          <div class="row-inline">
            <Tooltip :content="micLabel" overflow-only>
              <template #trigger>
                <span class="cur">{{ micLabel }}</span>
              </template>
            </Tooltip>
            <span class="state" :class="{ on: adsMicOn && !adsMuted }">
              {{ adsMicOn && !adsMuted ? '开麦中' : '已闭麦' }}
            </span>
          </div>
          <select
            class="sel"
            :value="adsMicId"
            @change="adsMicId = ($event.target as HTMLSelectElement).value"
          >
            <option v-for="d in mics" :key="d.deviceId" :value="d.deviceId">
              {{ isVirtual(d.label) ? '🔌 ' : '' }}{{ displayLabel(d) }}
            </option>
          </select>

          <div class="vol-row">
            <span class="vol-label">输入音量</span>
            <input v-model.number="adsMicVol" type="range" min="0" max="200" step="5" class="rng" />
            <span class="vol-val">{{ adsMicVol }}%</span>
          </div>
        </section>

        <div class="sep"></div>

        <!-- 输出 -->
        <section>
          <div class="label">扬声器</div>
          <div class="row-inline">
            <Tooltip :content="speakerLabel" overflow-only>
              <template #trigger>
                <span class="cur">{{ speakerLabel }}</span>
              </template>
            </Tooltip>
            <button class="mini" @click="toggleSpeakerMute">
              {{ speakerMuted ? '取消静音' : '静音' }}
            </button>
          </div>
          <select
            class="sel"
            :value="speakerId"
            @change="speakerId = ($event.target as HTMLSelectElement).value"
          >
            <option v-for="d in speakers" :key="d.deviceId" :value="d.deviceId">
              {{ isVirtual(d.label) ? '🔌 ' : '' }}{{ displayLabel(d) }}
            </option>
          </select>

          <div class="vol-row">
            <span class="vol-label">输出音量</span>
            <input
              v-model.number="speakerVol"
              type="range"
              min="0"
              max="100"
              step="5"
              class="rng"
            />
            <span class="vol-val">{{ speakerMuted ? 0 : speakerVol }}%</span>
          </div>
        </section>

        <p class="tips">输入音量走增益链，跟悬浮窗共用同一条轨道；输出音量只影响你听到的声音。</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 颜色一律走 style.css 的令牌：这里以前写死 #fff / #1d1d1f，
   深色模式下就成了「白底 + 浅字」，标题和选项全都看不清。 */
.mask {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: var(--surface-overlay-bg);
  display: flex;
  align-items: center;
  justify-content: center;
}
.panel {
  width: 360px;
  max-height: 76vh;
  background: var(--surface-dialog-base);
  color: var(--text-main);
  border: 1px solid var(--border-subtle);
  border-radius: 14px;
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.24);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.head {
  display: flex;
  align-items: center;
  padding: 14px 16px 10px;
  font-size: 14.5px;
  font-weight: 600;
  color: var(--text-main);
}
.head .x {
  margin-left: auto;
  border: 0;
  background: transparent;
  font-size: 18px;
  color: var(--text-secondary);
  cursor: pointer;
  line-height: 1;
}
.head .x:hover {
  color: var(--text-main);
}
.body {
  padding: 4px 16px 16px;
  overflow-y: auto;
}
.label {
  font-size: 12px;
  color: var(--text-secondary);
  margin: 8px 0 6px;
}
.row-inline {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.cur {
  flex: 1;
  font-size: 13px;
  color: var(--text-main);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.state {
  font-size: 11px;
  color: var(--text-secondary);
  background: var(--control-muted-bg);
  padding: 2px 8px;
  border-radius: 8px;
}
.state.on {
  color: #22c55e;
  background: color-mix(in srgb, #22c55e 16%, transparent);
}
.mini {
  border: 1px solid var(--control-border);
  background: var(--control-bg);
  border-radius: 8px;
  padding: 3px 10px;
  font-size: 11.5px;
  color: var(--text-main);
  cursor: pointer;
}
.mini:hover {
  background: var(--control-hover-bg);
}
.sel {
  width: 100%;
  height: 32px;
  border-radius: 9px;
  border: 1px solid var(--control-border);
  background: var(--control-bg);
  color: var(--text-main);
  font-size: 12.5px;
  padding: 0 8px;
  outline: none;
}
/* 原生下拉在深色模式下默认还是白底黑字，展开时刺眼，跟一下主题 */
.sel option {
  background: var(--surface-dialog-base);
  color: var(--text-main);
}
.vol-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
}
.vol-label {
  font-size: 12px;
  color: var(--text-secondary);
  flex: none;
}
.rng {
  flex: 1;
  accent-color: var(--color-primary);
}
.vol-val {
  font-size: 11.5px;
  color: var(--text-secondary);
  min-width: 34px;
  text-align: right;
}
.sep {
  height: 1px;
  background: var(--border-subtle);
  margin: 14px 0 4px;
}
.tips {
  margin-top: 14px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-secondary);
  opacity: 0.72;
}
</style>
