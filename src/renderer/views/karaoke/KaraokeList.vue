<script setup lang="ts">
/**
 * K歌 · 列表页
 * 作品列表 + 两个入口：唱当前播放的歌 / 选本地文件。
 */
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import Button from '@/components/ui/Button.vue';
import Tooltip from '@/components/ui/Tooltip.vue';
import { useKaraokeStore } from '@/stores/karaoke';
import { usePlayerStore } from '@/stores/player';
import { usePlaylistStore } from '@/stores/playlist';
import { useToastStore } from '@/stores/toast';

const router = useRouter();
const store = useKaraokeStore();
const player = usePlayerStore();
const playlist = usePlaylistStore();
const toast = useToastStore();
const fileInput = ref<HTMLInputElement | null>(null);
const busy = ref(false);

const works = computed(() => store.works);

onMounted(() => {
  void store.fetchWorks();
});

const currentSong = () => {
  const id = player.currentTrackId;
  const fromQueue = (playlist.activeQueue?.songs ?? []).find((s) => s.id === id);
  return fromQueue || player.currentTrackSnapshot || null;
};

async function singCurrent() {
  const song = currentSong();
  if (!song) {
    toast.warning('先在播放器里放一首歌，再来唱');
    return;
  }
  busy.value = true;
  try {
    await store.prepareSong({
      id: song.id,
      title: song.title || song.name,
      artist: song.artist,
      audioUrl: song.audioUrl,
      hash: song.hash,
      duration: song.duration,
    });
    await router.push({ name: 'karaoke-sing' });
  } catch (error) {
    toast.warning(error instanceof Error ? error.message : '准备伴奏失败');
  } finally {
    busy.value = false;
  }
}

function pickLocalFile() {
  fileInput.value?.click();
}

async function onLocalFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  busy.value = true;
  try {
    const url = URL.createObjectURL(file);
    await store.prepareSong({
      id: `local:${file.name}`,
      title: file.name.replace(/\.[^.]+$/, ''),
      artist: '本地文件',
      audioUrl: url,
    });
    URL.revokeObjectURL(url);
    await router.push({ name: 'karaoke-sing' });
  } catch (error) {
    toast.warning(error instanceof Error ? error.message : '准备伴奏失败');
  } finally {
    busy.value = false;
  }
}

async function openWork(id: string) {
  await router.push({ name: 'karaoke-result', query: { work: id } });
}

function scoreClass(score: number) {
  if (score >= 85) return 'good';
  if (score >= 60) return 'ok';
  return 'bad';
}
</script>

<template>
  <div class="karaoke-page">
    <header class="page-head">
      <div class="title-block">
        <h1>K歌</h1>
        <p>录一段自己的声音，看看唱得怎么样</p>
      </div>
      <div class="actions">
        <Button variant="primary" :loading="busy" @click="singCurrent">唱当前播放</Button>
        <Button variant="outline" :disabled="busy" @click="pickLocalFile">选本地文件</Button>
        <Button variant="ghost" @click="store.fetchWorks()">刷新</Button>
      </div>
      <input ref="fileInput" type="file" accept="audio/*" hidden @change="onLocalFile" />
    </header>

    <section class="works">
      <div v-if="store.worksLoading" class="empty">正在加载作品…</div>
      <div v-else-if="!works.length" class="empty">
        还没有作品。放一首歌，点「唱当前播放」开始。
      </div>
      <button v-for="w in works" :key="w.id" class="work-card" @click="openWork(w.id)">
        <span class="score" :class="w.scored ? scoreClass(w.totalScore) : ''">
          {{ w.scored ? w.totalScore : '—' }}
        </span>
        <span class="meta">
          <strong>{{ w.title }}</strong>
          <em>{{ w.artist || '未知歌手' }}</em>
        </span>
        <Tooltip :content="w.hasMix ? '回放混音' : '回放（将先生成混音）'">
          <template #trigger>
            <span class="play">⏵</span>
          </template>
        </Tooltip>
      </button>
    </section>
  </div>
</template>

<style scoped>
.karaoke-page {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 22px 24px;
  height: 100%;
  overflow-y: auto;
}
.page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
}
.title-block h1 {
  font-size: 22px;
  font-weight: 800;
  color: var(--text-main);
}
.title-block p {
  margin-top: 4px;
  font-size: 12.5px;
  color: var(--text-secondary);
}
.actions {
  display: flex;
  gap: 8px;
  flex: none;
}
.works {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 10px;
}
.empty {
  grid-column: 1 / -1;
  padding: 40px 0;
  text-align: center;
  font-size: 13px;
  color: var(--text-secondary);
}
.work-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 14px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card-base);
  cursor: pointer;
  text-align: left;
  transition: background 0.15s ease;
}
.work-card:hover {
  background: var(--control-hover-bg);
}
.score {
  width: 42px;
  height: 42px;
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 15px;
  font-weight: 800;
  flex: none;
  color: var(--text-main);
  background: var(--control-muted-bg);
}
.score.good {
  color: #22c55e;
  background: color-mix(in srgb, #22c55e 14%, transparent);
}
.score.ok {
  color: #f59e0b;
  background: color-mix(in srgb, #f59e0b 14%, transparent);
}
.score.bad {
  color: #ef4444;
  background: color-mix(in srgb, #ef4444 14%, transparent);
}
.meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.meta strong {
  font-size: 13.5px;
  color: var(--text-main);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.meta em {
  font-style: normal;
  font-size: 11.5px;
  color: var(--text-secondary);
}
.play {
  font-size: 15px;
  color: var(--text-secondary);
}
</style>
