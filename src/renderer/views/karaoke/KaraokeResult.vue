<script setup lang="ts">
/**
 * K歌 · 结果页
 * 总分、逐句条、点开看该句音准双曲线；错句高亮；回放 / 重唱 / 导出 / 删除。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Button from '@/components/ui/Button.vue';
import { useKaraokeStore } from '@/stores/karaoke';
import { useToastStore } from '@/stores/toast';
import { karaokePlayer } from '@/utils/karaokePlayer';
import type { KaraokeResult } from '../../../shared/karaoke';

const route = useRoute();
const router = useRouter();
const store = useKaraokeStore();
const toast = useToastStore();

const result = ref<KaraokeResult | null>(null);
const expanded = ref<number | null>(null);
const playing = ref(false);
const busy = ref(false);

const workId = computed(() => String(route.query.work || ''));

onMounted(async () => {
  if (store.lastResult && (!workId.value || store.lastResult.id === workId.value)) {
    result.value = store.lastResult;
    return;
  }
  if (!workId.value) {
    void router.replace({ name: 'karaoke' });
    return;
  }
  result.value = await window.electron.karaoke.readWork(workId.value);
});

onUnmounted(() => {
  karaokePlayer.dispose();
});

function curvePath(
  points: Array<{ t: number; user: number | null }>,
  width: number,
  height: number,
) {
  const valid = points.filter((p) => p.user !== null);
  if (valid.length < 2) return '';
  const values = valid.map((p) => p.user as number);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(100, max - min);
  const stepX = width / Math.max(1, points.length - 1);
  return points
    .map((p, index) => {
      if (p.user === null) return '';
      const y = height - ((p.user - min) / span) * height;
      return `${index === 0 ? 'M' : 'L'}${(index * stepX).toFixed(1)},${y.toFixed(1)}`;
    })
    .filter(Boolean)
    .join(' ');
}

const refPath = (lineIndex: number) => {
  const line = result.value?.lines.find((l) => l.index === lineIndex);
  if (!line) return '';
  const refPoints = line.curve.map((p) => ({ t: p.t, user: p.ref }));
  return curvePath(refPoints, 100, 40);
};

const userPath = (lineIndex: number) => {
  const line = result.value?.lines.find((l) => l.index === lineIndex);
  if (!line) return '';
  return curvePath(line.curve, 100, 40);
};

async function togglePlay() {
  if (playing.value) {
    karaokePlayer.pause();
    playing.value = false;
    return;
  }
  busy.value = true;
  try {
    const id = result.value?.id || workId.value;
    const { mixedPath } = await window.electron.karaoke.renderMix(id);
    await karaokePlayer.load(mixedPath);
    karaokePlayer.onEnded(() => {
      playing.value = false;
    });
    await karaokePlayer.play(0);
    playing.value = true;
  } catch (error) {
    toast.warning(error instanceof Error ? error.message : '回放失败');
  } finally {
    busy.value = false;
  }
}

async function retry() {
  karaokePlayer.dispose();
  store.reset();
  await router.replace({ name: 'karaoke' });
}

async function exportWork() {
  busy.value = true;
  try {
    const { path } = await window.electron.karaoke.exportWork(result.value?.id || workId.value);
    if (path) toast.success('已导出');
  } catch (error) {
    toast.warning(error instanceof Error ? error.message : '导出失败');
  } finally {
    busy.value = false;
  }
}

async function removeWork() {
  const id = result.value?.id || workId.value;
  if (!id) return;
  busy.value = true;
  try {
    await store.deleteWork(id);
    await router.replace({ name: 'karaoke' });
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div v-if="result" class="result-page">
    <header class="head">
      <button class="back" @click="router.replace({ name: 'karaoke' })">‹</button>
      <div class="song">
        <strong>{{ result.title }}</strong>
        <em>{{ result.artist || '未知歌手' }}</em>
      </div>
      <div class="actions">
        <Button variant="outline" :loading="busy" @click="togglePlay">
          {{ playing ? '暂停' : '回放' }}
        </Button>
        <Button variant="outline" :disabled="busy" @click="exportWork">导出</Button>
        <Button variant="ghost" @click="retry">重唱</Button>
        <Button variant="ghost" @click="removeWork">删除</Button>
      </div>
    </header>

    <section class="summary">
      <div class="total">{{ result.scored ? result.totalScore : '—' }}</div>
      <div class="sub">
        <template v-if="result.scored">
          <span>音准 {{ result.pitchScore }}</span>
          <span v-if="result.rhythmScore !== null">节奏 {{ result.rhythmScore }}</span>
          <span v-else class="muted">无逐行歌词，未评节奏</span>
        </template>
        <span v-else class="muted">不评分：这首歌缺少逐行歌词或原唱，只保留录音</span>
        <span v-if="result.speakerRecording" class="muted">外放录制，分数仅供参考</span>
      </div>
    </section>

    <section v-if="result.lines.length" class="lines">
      <button
        v-for="line in result.lines"
        :key="line.index"
        class="line-row"
        :class="{ bad: line.bad }"
        @click="expanded = expanded === line.index ? null : line.index"
      >
        <span class="text">{{ line.text }}</span>
        <span class="meter">
          <i :style="{ width: `${line.score}%` }" />
        </span>
        <span class="score">{{ line.score }}</span>
        <span v-if="line.bad" class="tag">唱错</span>
        <svg
          v-if="expanded === line.index && line.curve.length"
          class="curve"
          viewBox="0 0 100 40"
          preserveAspectRatio="none"
        >
          <path :d="refPath(line.index)" class="curve-ref" fill="none" />
          <path :d="userPath(line.index)" class="curve-user" fill="none" />
        </svg>
      </button>
    </section>
    <section v-else class="lines empty">这首歌没有逐行歌词，只录了音。</section>
  </div>
</template>

<style scoped>
.result-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  height: 100%;
  padding: 20px 24px;
  overflow-y: auto;
}
.head {
  display: flex;
  align-items: center;
  gap: 12px;
}
.back {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: var(--control-bg);
  color: var(--text-main);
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
  color: var(--text-main);
}
.song em {
  font-style: normal;
  font-size: 11.5px;
  color: var(--text-secondary);
}
.actions {
  display: flex;
  gap: 8px;
  flex: none;
}
.summary {
  display: flex;
  align-items: baseline;
  gap: 14px;
  padding: 6px 2px 2px;
}
.total {
  font-size: 52px;
  font-weight: 900;
  color: var(--text-main);
  line-height: 1;
}
.sub {
  display: flex;
  gap: 12px;
  font-size: 12.5px;
  color: var(--text-secondary);
}
.sub .muted {
  opacity: 0.7;
}
.lines {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.lines.empty {
  padding: 30px 0;
  text-align: center;
  color: var(--text-secondary);
  font-size: 13px;
}
.line-row {
  display: grid;
  grid-template-columns: 1fr 120px 40px auto;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card-base);
  cursor: pointer;
  text-align: left;
}
.line-row.bad {
  border-color: color-mix(in srgb, #ef4444 45%, transparent);
  background: color-mix(in srgb, #ef4444 8%, var(--surface-card-base));
}
.line-row .text {
  font-size: 12.5px;
  color: var(--text-main);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.meter {
  height: 6px;
  border-radius: 3px;
  background: var(--control-muted-bg);
  overflow: hidden;
}
.meter i {
  display: block;
  height: 100%;
  background: #22c55e;
}
.line-row.bad .meter i {
  background: #ef4444;
}
.score {
  font-size: 12px;
  color: var(--text-secondary);
  text-align: right;
}
.tag {
  font-size: 10.5px;
  color: #ef4444;
  border: 1px solid color-mix(in srgb, #ef4444 40%, transparent);
  border-radius: 6px;
  padding: 1px 6px;
}
.curve {
  grid-column: 1 / -1;
  width: 100%;
  height: 44px;
  margin-top: 6px;
}
.curve-ref {
  stroke: var(--text-secondary);
  stroke-width: 1;
  opacity: 0.55;
}
.curve-user {
  stroke: #22c55e;
  stroke-width: 1.4;
}
</style>
