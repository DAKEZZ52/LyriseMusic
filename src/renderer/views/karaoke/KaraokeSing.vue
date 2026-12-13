<script setup lang="ts">
/**
 * K歌 · 演唱页
 * 倒计时 → 放伴奏 + 开录 → 逐行歌词高亮 → 结束即打分。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import Button from '@/components/ui/Button.vue';
import { useKaraokeStore } from '@/stores/karaoke';
import { useToastStore } from '@/stores/toast';
import { karaokePlayer } from '@/utils/karaokePlayer';
import { logger } from '@/utils/logger';

const router = useRouter();
const store = useKaraokeStore();
const toast = useToastStore();

const countdown = ref(3);
const recording = ref(false);
const finishing = ref(false);
const elapsed = ref(0);
const currentIndex = ref(-1);
const volume = ref(0.9);
const semitones = ref(0);
const shifting = ref(false);
const micError = ref('');
const speakerMode = ref(false);

const session = computed(() => store.session);
const lines = computed(() => session.value?.lines ?? []);
const duration = computed(() => karaokePlayer.getDuration() || session.value?.durationSec || 0);
const currentText = computed(() => lines.value[currentIndex.value]?.text || '');
const nextText = computed(() => lines.value[currentIndex.value + 1]?.text || '');

let rafId = 0;
let countdownTimer = 0;
let disposed = false;

const progressPercent = computed(() =>
  duration.value > 0 ? Math.min(100, (elapsed.value / duration.value) * 100) : 0,
);

function tick() {
  if (disposed) return;
  elapsed.value = karaokePlayer.getCurrentTime();
  const list = lines.value;
  let idx = -1;
  for (let i = 0; i < list.length; i++) {
    if (list[i].start <= elapsed.value) idx = i;
    else break;
  }
  currentIndex.value = idx;
  rafId = requestAnimationFrame(tick);
}

async function beginSinging() {
  try {
    await store.startTake();
    if (disposed) {
      void window.electron.karaoke.takeStop().catch(() => {});
      return;
    }
    recording.value = true;
  } catch (error) {
    micError.value = error instanceof Error ? error.message : '无法开始录音';
    logger.warn('Karaoke', '录音启动失败', error);
    return;
  }
  await karaokePlayer.play(0);
  rafId = requestAnimationFrame(tick);
}

function startCountdown() {
  countdown.value = 3;
  countdownTimer = window.setInterval(() => {
    countdown.value -= 1;
    if (countdown.value <= 0) {
      window.clearInterval(countdownTimer);
      countdownTimer = 0;
      void beginSinging();
    }
  }, 1000);
}

onMounted(async () => {
  const current = store.session;
  if (!current?.prepared) {
    void router.replace({ name: 'karaoke' });
    return;
  }
  try {
    await karaokePlayer.load(current.instrumentalPath);
    karaokePlayer.setVolume(volume.value);
    karaokePlayer.onEnded(() => void finish(true));
    startCountdown();
  } catch (error) {
    toast.warning(error instanceof Error ? error.message : '伴奏加载失败');
    void router.replace({ name: 'karaoke' });
  }
});

onUnmounted(() => {
  disposed = true;
  if (rafId) cancelAnimationFrame(rafId);
  if (countdownTimer) window.clearInterval(countdownTimer);
  karaokePlayer.onEnded(null);
  karaokePlayer.dispose();
  // 无条件停采集：倒计时刚结束、startTake 还在 await 时离开页面也要停，
  // 否则麦克风会一直开着，下次进来报「上一次录音还没结束」
  void window.electron.karaoke.takeStop().catch(() => {});
});

async function finish(auto = false) {
  if (finishing.value || !recording.value) return;
  finishing.value = true;
  karaokePlayer.pause();
  if (rafId) cancelAnimationFrame(rafId);
  try {
    const take = await store.stopTake();
    recording.value = false;
    if (!auto && take.durationMs < 1500) {
      toast.warning('录得太短了，再来一次吧');
      await router.replace({ name: 'karaoke' });
      return;
    }
    if (session.value) session.value.speakerRecording = speakerMode.value;
    const result = await store.score();
    if (!result) {
      toast.warning('打分失败');
      await router.replace({ name: 'karaoke' });
      return;
    }
    let workId: string | null = null;
    try {
      workId = await store.saveWork();
    } catch (error) {
      // 保存失败不能连分数一起丢：照样进结果页，用户还能重试导出
      toast.warning(
        error instanceof Error ? error.message : '作品保存失败，分数还在，可稍后重试导出',
      );
    }
    await router.replace({ name: 'karaoke-result', query: workId ? { work: workId } : {} });
  } catch (error) {
    toast.warning(error instanceof Error ? error.message : '结束演唱失败');
    await router.replace({ name: 'karaoke' });
  } finally {
    finishing.value = false;
  }
}

function onVolumeInput() {
  karaokePlayer.setVolume(volume.value);
}

async function retryMic() {
  micError.value = '';
  await beginSinging();
}

async function changeKey(next: number) {
  if (!session.value || shifting.value) return;
  const target = Math.max(-5, Math.min(5, next));
  if (target === semitones.value) return;
  shifting.value = true;
  const resumeAt = karaokePlayer.getCurrentTime();
  try {
    const { path } = await window.electron.karaoke.renderShifted(session.value.songKey, target);
    karaokePlayer.pause();
    await karaokePlayer.load(path);
    karaokePlayer.setVolume(volume.value);
    semitones.value = target;
    if (recording.value) await karaokePlayer.play(resumeAt);
  } catch (error) {
    toast.warning(error instanceof Error ? error.message : '换调失败');
  } finally {
    shifting.value = false;
  }
}

function timeLabel(sec: number) {
  const total = Math.max(0, Math.floor(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
</script>

<template>
  <div class="sing-page">
    <header class="sing-head">
      <button class="back" @click="router.replace({ name: 'karaoke' })">‹</button>
      <div class="song">
        <strong>{{ session?.title || 'K歌' }}</strong>
        <em>{{ session?.artist }}</em>
      </div>
      <div class="tools">
        <span class="key-shift">
          <button :disabled="shifting || semitones <= -5" @click="changeKey(semitones - 1)">
            ♭
          </button>
          <span>{{ semitones === 0 ? '原调' : `${semitones > 0 ? '+' : ''}${semitones}` }}</span>
          <button :disabled="shifting || semitones >= 5" @click="changeKey(semitones + 1)">
            ♯
          </button>
        </span>
        <span class="vol">
          🔊
          <input v-model.number="volume" type="range" min="0" max="100" @input="onVolumeInput" />
        </span>
        <Button variant="danger" :loading="finishing" :disabled="!recording" @click="finish(false)">
          结束演唱
        </Button>
      </div>
    </header>

    <section class="stage">
      <div v-if="countdown > 0" class="countdown">{{ countdown }}</div>
      <div v-else class="lyrics">
        <p class="line current">{{ currentText || '♪' }}</p>
        <p class="line next">{{ nextText }}</p>
      </div>

      <div v-if="micError" class="mic-error">
        {{ micError }}
        <span>检查系统麦克风权限，或到音频设置里换一个输入设备。</span>
        <button class="retry" @click="retryMic">重试</button>
      </div>

      <label class="speaker-mode">
        <input v-model="speakerMode" type="checkbox" :disabled="recording" />
        我在外放（分数仅供参考）
      </label>
    </section>

    <footer class="sing-foot">
      <span class="time">{{ timeLabel(elapsed) }}</span>
      <div class="bar"><i :style="{ width: `${progressPercent}%` }" /></div>
      <span class="time">{{ timeLabel(duration) }}</span>
    </footer>
  </div>
</template>

<style scoped>
.sing-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 18px 24px 22px;
  gap: 14px;
  background: radial-gradient(120% 90% at 50% 0%, #1a1f2b 0%, #10131a 52%, #0a0c11 100%);
  color: #e6e8ee;
}
.sing-head {
  display: flex;
  align-items: center;
  gap: 12px;
}
.back {
  width: 32px;
  height: 32px;
  border: 0;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.08);
  color: #cfd4de;
  font-size: 18px;
  cursor: pointer;
}
.song {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.song strong {
  font-size: 15px;
  color: #f2f4f8;
}
.song em {
  font-style: normal;
  font-size: 11.5px;
  color: #7b8291;
}
.tools {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
}
.key-shift {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #cfd4de;
}
.key-shift button {
  width: 24px;
  height: 24px;
  border-radius: 7px;
  border: 0;
  background: rgba(255, 255, 255, 0.08);
  color: #cfd4de;
  cursor: pointer;
}
.key-shift button:disabled {
  opacity: 0.35;
  cursor: default;
}
.vol {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.vol input {
  width: 72px;
}
.stage {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 18px;
  position: relative;
  user-select: none;
}
.countdown {
  font-size: 92px;
  font-weight: 900;
  color: #22c55e;
  text-shadow: 0 0 40px rgba(34, 197, 94, 0.35);
}
.lyrics {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  text-align: center;
  padding: 0 24px;
}
.line.current {
  font-size: 26px;
  font-weight: 800;
  color: #f4f6fa;
  line-height: 1.35;
}
.line.next {
  font-size: 15px;
  color: #6f7686;
}
.mic-error {
  display: flex;
  flex-direction: column;
  gap: 4px;
  align-items: center;
  font-size: 13px;
  color: #f87171;
}
.mic-error span {
  font-size: 11.5px;
  color: #9aa2b1;
}
.retry {
  margin-top: 6px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(255, 255, 255, 0.08);
  color: #e6e8ee;
  border-radius: 8px;
  padding: 4px 12px;
  font-size: 12px;
  cursor: pointer;
}

.speaker-mode {
  position: absolute;
  bottom: 4px;
  font-size: 11.5px;
  color: #8b93a2;
  display: flex;
  align-items: center;
  gap: 6px;
}
.sing-foot {
  display: flex;
  align-items: center;
  gap: 10px;
}
.time {
  font-size: 11.5px;
  color: #7b8291;
  min-width: 36px;
}
.bar {
  flex: 1;
  height: 4px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.12);
  overflow: hidden;
}
.bar i {
  display: block;
  height: 100%;
  background: #22c55e;
  border-radius: 2px;
}
</style>
