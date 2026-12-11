<script setup lang="ts">
/**
 * 小房间 · 顶栏音量条
 *
 * 两根细滑杆：输出（你听到的）与麦克风（别人听到的）。
 *
 * 类名统一 rv- 前缀：播放器的 VolumePopover.vue 里有一份**没 scoped** 的样式，
 * 里面定义了全局的 `.vol-range { position: absolute; width: 100% }`，
 * 直接叫 .vol-range 会被它命中，滑杆变成绝对定位、宽度塌陷，跟头像叠在一起。
 * 与其去动那条全局样式（播放器弹层还在用），不如这边换一套独立类名。
 */
import { computed } from 'vue';
import { useMicGain } from '@/composables/useMicGain';
import Tooltip from '@/components/ui/Tooltip.vue';
import {
  applySpeakerOutputToAll,
  persistSpeakerOutput,
  speakerOutputMuted,
  speakerOutputVolume,
  writeChatroomAudioSettings,
} from '@/utils/chatroomAudioOutput';

const { adsMicVol } = useMicGain();

const micVolume = computed({
  get: () => adsMicVol.value,
  set: (value: number) => {
    adsMicVol.value = value;
  },
});

const outputVolume = computed({
  get: () => speakerOutputVolume.value,
  set: (value: number) => {
    speakerOutputVolume.value = value;
  },
});

const outputMuteLabel = computed(() => (speakerOutputMuted.value ? '取消静音' : '输出静音'));

/** 拖动时实时生效；松手才落盘（input 事件按像素触发，别每帧写一次 localStorage） */
function onOutputVolumeInput() {
  if (speakerOutputMuted.value) speakerOutputMuted.value = false;
  applySpeakerOutputToAll();
}

function toggleOutputMute() {
  speakerOutputMuted.value = !speakerOutputMuted.value;
  applySpeakerOutputToAll();
  persistSpeakerOutput();
}

function onMicVolumeChange() {
  writeChatroomAudioSettings({ micVol: micVolume.value });
}
</script>

<template>
  <div class="rv-root">
    <div class="rv-strip" :class="{ muted: speakerOutputMuted }">
      <Tooltip :content="outputMuteLabel">
        <template #trigger>
          <button class="rv-btn" :aria-label="outputMuteLabel" @click="toggleOutputMute">
            <svg class="rv-ico" viewBox="0 0 24 24">
              <path d="M3 10v4h4l5 4V6L7 10H3z" />
              <path v-if="speakerOutputMuted" d="M16 9l5 6M21 9l-5 6" />
              <path v-else d="M15.5 12a4.5 4.5 0 0 0-2-3.74v7.48A4.5 4.5 0 0 0 15.5 12z" />
            </svg>
          </button>
        </template>
      </Tooltip>
      <input
        v-model.number="outputVolume"
        class="rv-range"
        type="range"
        min="0"
        max="100"
        step="5"
        aria-label="输出音量"
        @input="onOutputVolumeInput"
        @change="persistSpeakerOutput"
      />
    </div>

    <div class="rv-strip mic">
      <Tooltip content="麦克风音量">
        <template #trigger>
          <svg class="rv-ico" viewBox="0 0 24 24">
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
          </svg>
        </template>
      </Tooltip>
      <input
        v-model.number="micVolume"
        class="rv-range"
        type="range"
        min="0"
        max="200"
        step="5"
        aria-label="麦克风音量"
        @change="onMicVolumeChange"
      />
    </div>
  </div>
</template>

<style scoped>
.rv-root {
  display: flex;
  align-items: center;
  gap: 14px;
  flex: 0 0 auto;
  margin-left: auto;
}

.rv-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
}

.rv-ico {
  display: block;
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
  color: #8f96a4;
}

.rv-btn {
  border: 0;
  background: transparent;
  padding: 0;
  display: flex;
  align-items: center;
  cursor: pointer;
}
.rv-btn:hover .rv-ico {
  color: #dfe3ea;
}
.rv-strip.muted .rv-ico {
  color: #e2645f;
}

.rv-range {
  display: block;
  position: static;
  flex: 0 0 64px;
  width: 64px;
  min-width: 64px;
  height: 3px;
  margin: 0;
  padding: 0;
  -webkit-appearance: none;
  appearance: none;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.18);
  outline: none;
  cursor: pointer;
}
.rv-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #d7dbe4;
  cursor: pointer;
}
.rv-strip.mic .rv-range::-webkit-slider-thumb {
  background: #22c55e;
}

/* 窄窗口先收起来，别把歌名和按钮挤没；音频设置面板里还有完整调节 */
@media (max-width: 760px) {
  .rv-root {
    display: none;
  }
}
</style>
