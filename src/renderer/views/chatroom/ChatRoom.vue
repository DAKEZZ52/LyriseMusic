<script setup lang="ts">
/**
 * 小房间 · 房间页
 *
 * 精简版：进房即加入语音，自己开关麦，文字消息自由发。
 * 没有麦位/座位概念——之前那套（申请上麦、麦位框、声波皮肤）都去掉了。
 */
import { ref, computed, onMounted, nextTick, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useChatRoomStore } from '@/stores/chatRoom';
import { useMicGain } from '@/composables/useMicGain';
import {
  applySpeakerOutputToAll,
  persistSpeakerOutput,
  speakerOutputMuted,
  speakerOutputVolume,
  writeChatroomAudioSettings,
} from '@/utils/chatroomAudioOutput';
import type { RoomMember } from '@/utils/livekitClient';
import AudioSettings from './components/AudioSettings.vue';
import Tooltip from '@/components/ui/Tooltip.vue';

const router = useRouter();
const store = useChatRoomStore();

const draft = ref('');
const listEl = ref<HTMLElement | null>(null);
const micBusy = ref(false);
const menuFor = ref<string>(''); // 当前展开操作菜单的成员 identity
const showAudio = ref(false);
const showEmoji = ref(false);

/** 常用表情。不做分类，够用就行。 */
const EMOJIS = [
  '😀',
  '😄',
  '😁',
  '😆',
  '😅',
  '😂',
  '🤣',
  '😊',
  '😍',
  '🥰',
  '😘',
  '😎',
  '🤔',
  '😴',
  '😭',
  '😡',
  '👍',
  '👎',
  '👏',
  '🙏',
  '💪',
  '🤝',
  '❤️',
  '🔥',
  '🎵',
  '🎧',
  '🌙',
  '☕',
  '🍺',
  '✨',
  '💯',
  '🎉',
];

/** 我自己的头像。store 里有就用 store 的，否则读本地缓存。 */
const myAvatar = computed(
  () => store.myAvatar || localStorage.getItem('chatroom_avatarImage') || '',
);

// 列表页已经 joinRoom 过一次，这里只读状态；query 里也没有 id
const roomId = computed(() => store.currentRoomId || '');
// 房间名直接用 join 返回的。纯数字也是合法名字（比如就叫「2」），
// 不能自作主张去列表里换个名字显示。
const roomName = computed(() => (store.currentRoomName || '').trim() || '小房间');
const members = computed<RoomMember[]>(() => store.members || []);
/**
 * 消息列表。
 *
 * 系统消息里的「加入/离开了房间」要去重：LiveKit 网络抖一下就会
 * 断线重连，服务端每次都给广播一条，不清的话聊天区全是同一个人的
 * 进出记录。这里按内容去重——同一个人在一次会话里只提示一次。
 * 重新进房时 store.messages 会被清空，所以下次进来还会再提示。
 */
const messages = computed(() => {
  const list = store.sortedMessages || [];
  const seen = new Set<string>();
  return list.filter((m) => {
    if (m.type !== 'system') return true;
    if (!/(加入了房间|离开了房间)/.test(m.content)) return true;
    if (seen.has(m.content)) return false;
    seen.add(m.content);
    return true;
  });
});
const micOn = computed(() => store.isMicEnabled && !store.isMuted);
const myIdentity = computed(() => store.myIdentity || '');

/* ── 顶栏两根音量条：输出（你听到的）与麦克风（别人听到的） ── */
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
/** 拖的时候实时生效，松手才落盘（input 每像素都触发，别写成每帧存一次） */
function onOutputVolumeInput() {
  // 静音状态下拖音量条，等于「我调了音量，取消静音」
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
const outputMuteLabel = computed(() => (speakerOutputMuted.value ? '已静音' : '输出音量'));

/** 头像为空时用名字首字兜底。 */
const initial = (name?: string) => (name || '?').trim().slice(0, 1).toUpperCase();

/**
 * 按名字算一个稳定的色相，给没设头像的人生成彩色首字头像。
 * 同一个人每次进来颜色都一样，不会闪来闪去。
 */
function avatarColor(name?: string): string {
  const s = name || '?';
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
  return `hsl(${h}, 58%, 52%)`;
}

const canModerate = (m: RoomMember) =>
  (store.isOwner || store.isSuperAdmin) && !m.isLocal && m.identity !== store.ownerIdentity;

onMounted(async () => {
  if (!store.isLoggedIn) {
    void router.replace({ name: 'chatroom-list' });
    return;
  }
  if (!roomId.value) {
    // 没有房间上下文（直接输地址进来的），退回列表
    void router.replace({ name: 'chatroom-list' });
    return;
  }
  // 列表页已经 join 过，这里不重复加入，只补拉一次历史消息
  await store.fetchMessages();
  scrollToBottom(true);
});

// 离开房间页不退房。
//
// 小房间是常驻的：收起后靠 ChatRoomFloating 的悬浮卡片跟到别的页面，
// 卡片上能开麦、能回房。真退房只有三条路——「返回」按钮、悬浮卡片的退出、
// 登出（store.logout 里会先 leaveRoom）。
//
// 以前在 onUnmounted 里按路由名退房，于是点自己的头像进个人中心
// （chatroom-profile）、切回房间列表（chatroom-list）、甚至组件被 HMR
// 或父级重渲染重建一次，都会退房，回来还得重新进，服务端还刷一对
// 「离开了房间 / 加入了房间」。

watch(
  () => messages.value.length,
  () => scrollToBottom(),
);

function scrollToBottom(force = false) {
  void nextTick(() => {
    const el = listEl.value;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (force || nearBottom) el.scrollTop = el.scrollHeight;
  });
}

async function toggleMic() {
  if (micBusy.value) return;
  micBusy.value = true;
  try {
    await store.toggleMicrophone();
  } finally {
    micBusy.value = false;
  }
}

async function send() {
  const text = draft.value.trim();
  if (!text) return;
  draft.value = '';
  await store.sendMessage(text);
  scrollToBottom(true);
}

async function leave() {
  await store.leaveRoom();
  void router.replace({ name: 'chatroom-list' });
}

function goProfile() {
  void router.push('/main/chatroom/profile');
}

function insertEmoji(e: string) {
  draft.value += e;
}

function toggleMenu(identity: string) {
  menuFor.value = menuFor.value === identity ? '' : identity;
}

async function kick(m: RoomMember) {
  menuFor.value = '';
  await store.kickParticipant(m.identity);
}

async function mute(m: RoomMember) {
  menuFor.value = '';
  // 禁言走服务端 /ban（撤 canPublish），线上没有独立的 /mute 路由
  await store.muteParticipant(m.identity, !m.isMuted);
}

function timeLabel(ts: number) {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}
</script>

<template>
  <div class="room">
    <!-- 顶部 -->
    <header class="topbar">
      <Tooltip content="返回">
        <template #trigger>
          <button class="icon-btn" @click="leave">
            <svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6" /></svg>
          </button>
        </template>
      </Tooltip>
      <div class="titles">
        <div class="name">{{ roomName }}</div>
        <div class="sub">{{ members.length }} 人在线</div>
      </div>

      <!-- 右侧操作区整体不参与压缩：标题让位，按钮和滑杆保持原宽 -->
      <div class="topbar-actions">
      <!-- 音量：左边是输出（你听到的），右边是麦克风（别人听到的） -->
      <div class="vol-strip" :class="{ muted: speakerOutputMuted }">
        <Tooltip :content="outputMuteLabel">
          <template #trigger>
            <button class="vol-btn" :aria-label="outputMuteLabel" @click="toggleOutputMute">
              <svg class="vol-ico" viewBox="0 0 24 24">
                <path d="M3 10v4h4l5 4V6L7 10H3z" />
                <path v-if="speakerOutputMuted" d="M16 9l5 6M21 9l-5 6" />
                <path v-else d="M15.5 12a4.5 4.5 0 0 0-2-3.74v7.48A4.5 4.5 0 0 0 15.5 12z" />
              </svg>
            </button>
          </template>
        </Tooltip>
        <input
          v-model.number="outputVolume"
          class="vol-range"
          type="range"
          min="0"
          max="100"
          step="5"
          aria-label="输出音量"
          @input="onOutputVolumeInput"
          @change="persistSpeakerOutput"
        />
      </div>
      <div class="vol-strip mic">
        <Tooltip content="麦克风音量">
          <template #trigger>
            <svg class="vol-ico" viewBox="0 0 24 24">
              <rect x="9" y="3" width="6" height="11" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
            </svg>
          </template>
        </Tooltip>
        <input
          v-model.number="micVolume"
          class="vol-range"
          type="range"
          min="0"
          max="200"
          step="5"
          aria-label="麦克风音量"
          @change="onMicVolumeChange"
        />
      </div>
      <!-- 个人中心：点头像进去改资料 -->
      <Tooltip content="个人中心">
        <template #trigger>
          <button class="my-avatar" @click="goProfile">
            <img v-if="myAvatar" :src="myAvatar" alt="" />
            <span v-else class="initial" :style="{ background: avatarColor(store.myName) }">
              {{ initial(store.myName) }}
            </span>
          </button>
        </template>
      </Tooltip>

      <Tooltip content="音频设置">
        <template #trigger>
          <button class="icon-btn" @click="showAudio = true">
            <!-- 均衡器：三条竖杆，比波形更像「设置」 -->
            <svg viewBox="0 0 24 24">
              <path d="M6 20V10M12 20V4M18 20V14" />
              <circle cx="6" cy="8" r="1.6" />
              <circle cx="12" cy="16" r="1.6" />
              <circle cx="18" cy="12" r="1.6" />
            </svg>
          </button>
        </template>
      </Tooltip>
      <Tooltip :content="micOn ? '关闭麦克风' : '打开麦克风'">
        <template #trigger>
          <button
            class="mic-btn"
            :class="{ on: micOn }"
            :disabled="micBusy || !store.isConnected"
            @click="toggleMic"
          >
            <svg v-if="micOn" viewBox="0 0 24 24">
              <!-- 胶囊实心，比空心轮廓清楚得多 -->
              <path
                d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3z"
                fill="currentColor"
                stroke="none"
              />
              <path
                d="M19 12a7 7 0 0 1-14 0M12 19v3"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              />
            </svg>
            <svg v-else viewBox="0 0 24 24">
              <path
                d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3z"
                fill="currentColor"
                stroke="none"
              />
              <path
                d="M19 12a7 7 0 0 1-14 0M12 19v3"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              />
              <!-- 斜杠压在最上层，表示静音 -->
              <path d="M4 4l16 16" fill="none" stroke="currentColor" stroke-width="2.4" />
            </svg>
          </button>
        </template>
      </Tooltip>
      </div>
    </header>

    <!-- 成员横条 -->
    <div class="members">
      <div
        v-for="m in members"
        :key="m.identity"
        class="member"
        :class="{ speaking: m.isSpeaking, me: m.isLocal }"
        @click="canModerate(m) && toggleMenu(m.identity)"
      >
        <div class="avatar">
          <img
            v-if="m.avatar || store.memberAvatars[m.identity]"
            :src="m.avatar || store.memberAvatars[m.identity]"
            alt=""
          />
          <span v-else class="initial" :style="{ background: avatarColor(m.name) }">
            {{ initial(m.name) }}
          </span>
          <!-- 麦克风状态：开麦绿、闭麦红，比一个点直观 -->
          <i class="mic-badge" :class="{ off: m.isMuted }">
            <svg viewBox="0 0 24 24">
              <path
                d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3z"
                fill="currentColor"
                stroke="none"
              />
              <path
                v-if="m.isMuted"
                d="M4 4l16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="3"
              />
            </svg>
          </i>
        </div>
        <div class="mname">
          {{ m.name }}
          <em v-if="m.isOwner">房主</em>
        </div>

        <div v-if="menuFor === m.identity" class="ops" @click.stop>
          <button @click="mute(m)">{{ m.isMuted ? '解除禁言' : '禁言' }}</button>
          <button class="danger" @click="kick(m)">移出</button>
        </div>
      </div>
    </div>

    <!-- 消息区 -->
    <div ref="listEl" class="messages">
      <div v-if="!store.isConnected" class="hint">正在连接房间…</div>
      <div
        v-for="msg in messages"
        :key="msg.id"
        class="msg"
        :class="{ system: msg.type === 'system', mine: msg.senderIdentity === myIdentity }"
      >
        <template v-if="msg.type === 'system'">
          <span class="sys-text">{{ msg.content }}</span>
        </template>
        <template v-else>
          <div class="avatar sm">
            <img
              v-if="store.memberAvatars[msg.senderIdentity]"
              :src="store.memberAvatars[msg.senderIdentity]"
              alt=""
            />
            <span v-else class="initial" :style="{ background: avatarColor(msg.senderName) }">
              {{ initial(msg.senderName) }}
            </span>
          </div>
          <div class="body">
            <div class="meta">
              <span class="nick">{{ msg.senderName }}</span>
              <span class="time">{{ timeLabel(msg.timestamp) }}</span>
            </div>
            <p class="text">{{ msg.content }}</p>
          </div>
        </template>
      </div>
      <div v-if="messages.length === 0 && store.isConnected" class="empty">
        还没有人说话，来一句吧
      </div>
    </div>

    <!-- 表情面板 -->
    <div v-if="showEmoji" class="emoji-panel">
      <button v-for="e in EMOJIS" :key="e" class="emoji" @click="insertEmoji(e)">
        {{ e }}
      </button>
    </div>

    <!-- 输入栏 -->
    <footer class="composer">
      <Tooltip content="表情">
        <template #trigger>
          <button class="emoji-btn" :class="{ on: showEmoji }" @click="showEmoji = !showEmoji">
            <svg viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="9" />
              <path d="M8.5 14.5a4.2 4.2 0 0 0 7 0" />
              <circle cx="9" cy="10" r="1" fill="currentColor" stroke="none" />
              <circle cx="15" cy="10" r="1" fill="currentColor" stroke="none" />
            </svg>
          </button>
        </template>
      </Tooltip>
      <input
        v-model="draft"
        class="input"
        type="text"
        placeholder="说点什么…"
        maxlength="500"
        @keyup.enter="send"
      />
      <button class="send" :disabled="!draft.trim()" @click="send">发送</button>
    </footer>

    <AudioSettings :open="showAudio" @close="showAudio = false" />
  </div>
</template>

<style scoped>
/* 父容器是 MainLayout 里的「flex-1 min-h-0」内容区，
   用 100vh 会连播放器条一起算进去，输入框被挤到屏幕外。 */
.room {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  height: 100%;
  overflow: hidden;
  background: #f7f7f9;
  color: #1d1d1f;
}

/* 顶部 */
/* 注意：右侧那几个按钮必须 flex: none，否则 titles 的 flex:1 会把它们压没 */
.topbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 14px 12px;
  background: #fff;
  border-bottom: 1px solid #ececee;
  overflow: hidden;
}
.icon-btn,
.mic-btn {
  border: 0;
  background: transparent;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}
.icon-btn {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  flex: none;
}
.icon-btn:hover {
  background: #f0f0f2;
}
.icon-btn svg,
.mic-btn svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.titles {
  flex: 1;
  min-width: 0;
  overflow: hidden;
}
.titles .name {
  font-size: 15px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.titles .sub {
  font-size: 11.5px;
  color: #8a8a98;
  margin-top: 2px;
}

/* 顶栏音量条：图标 + 细滑杆，够用又不抢地方 */
.topbar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 0 0 auto;
  margin-left: auto;
}
.vol-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
}
.vol-strip .vol-ico {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
  color: #8f96a4;
}
.vol-btn {
  border: 0;
  background: transparent;
  padding: 0;
  display: flex;
  align-items: center;
  cursor: pointer;
}
.vol-btn:hover .vol-ico {
  color: #dfe3ea;
}
.vol-strip.muted .vol-ico {
  color: #e2645f;
}
.vol-range {
  -webkit-appearance: none;
  appearance: none;
  width: 64px;
  flex: 0 0 64px;
  height: 3px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.16);
  outline: none;
  cursor: pointer;
}
.vol-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #d7dbe4;
  cursor: pointer;
}
.vol-strip.mic .vol-range::-webkit-slider-thumb {
  background: #22c55e;
}
/* 窄窗口先把音量条收起来，别把歌名/按钮挤没了；设置面板里还有 */
@media (max-width: 760px) {
  .vol-strip {
    display: none;
  }
}
.mic-btn {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  background: #ececef;
  color: #3a3a3f;
  flex: none;
  transition:
    background 0.18s,
    color 0.18s;
}
.mic-btn.on {
  background: #22c55e;
  color: #fff;
}
.mic-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

/* 成员 */
.members {
  display: flex;
  gap: 14px;
  padding: 12px 16px;
  overflow-x: auto;
  background: #fff;
  border-bottom: 1px solid #ececee;
}
.members::-webkit-scrollbar {
  height: 0;
}
.member {
  position: relative;
  flex: none;
  width: 56px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
.avatar {
  position: relative;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  /* 注意别加 overflow:hidden——麦克风徽标要凸到圆外面，
     裁切交给下面的 img / .initial 自己做 */
  background: #e8e8ec;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  font-weight: 600;
  color: #888;
  border: 2px solid transparent;
  transition: border-color 0.15s;
}
.avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 50%;
}
.member.speaking .avatar {
  border-color: #22c55e;
}
/* 说话时外圈两道波纹往外扩，静止时看不到 */
.member.speaking .avatar::after,
.member.speaking .avatar::before {
  content: '';
  position: absolute;
  inset: -2px;
  border-radius: 50%;
  border: 2px solid rgba(34, 197, 94, 0.75);
  animation: speak-ripple 1.1s ease-out infinite;
  pointer-events: none;
}
.member.speaking .avatar::before {
  animation-delay: 0.55s;
}
@keyframes speak-ripple {
  0% {
    transform: scale(1);
    opacity: 0.85;
  }
  100% {
    transform: scale(1.55);
    opacity: 0;
  }
}
/* 头像右下角的麦克风状态徽标 */
/* 徽标骑在头像右下角边缘，一半在里一半在外 */
.avatar .mic-badge {
  position: absolute;
  right: -5px;
  bottom: -5px;
  width: 18px;
  height: 18px;
  box-sizing: border-box;
  border-radius: 50%;
  background: #22c55e;
  border: 2px solid #fff;
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 2;
}
.avatar .mic-badge.off {
  background: #ef4444;
}
.avatar .mic-badge svg {
  width: 9px;
  height: 9px;
  display: block;
}
.mname {
  font-size: 11px;
  color: #666;
  max-width: 56px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: center;
}
.mname em {
  font-style: normal;
  color: #f59e0b;
  font-size: 10px;
  margin-left: 2px;
}

/* 操作菜单 */
.ops {
  position: absolute;
  top: 52px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 20;
  background: #fff;
  border-radius: 10px;
  box-shadow: 0 6px 22px rgba(0, 0, 0, 0.16);
  padding: 4px;
  display: flex;
  flex-direction: column;
  min-width: 96px;
}
.ops button {
  border: 0;
  background: transparent;
  text-align: left;
  padding: 7px 12px;
  font-size: 12.5px;
  color: #333;
  border-radius: 7px;
  cursor: pointer;
}
.ops button:hover {
  background: #f0f0f2;
}
.ops button.danger {
  color: #e5484d;
}

/* 消息 */
.messages {
  flex: 1;
  overflow-y: auto;
  padding: 14px 16px 8px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.hint,
.empty {
  text-align: center;
  font-size: 12.5px;
  color: #a0a0ac;
  padding: 24px 0;
}
.msg {
  display: flex;
  gap: 10px;
}
.msg.mine {
  flex-direction: row-reverse;
}
.avatar.sm {
  width: 32px;
  height: 32px;
  font-size: 13px;
  flex: none;
}
.body {
  max-width: 68%;
}
.msg.mine .body {
  text-align: right;
}
.meta {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 3px;
}
.msg.mine .meta {
  flex-direction: row-reverse;
}
.nick {
  font-size: 12px;
  color: #6d6d7a;
}
.time {
  font-size: 10.5px;
  color: #b0b0ba;
}
.text {
  display: inline-block;
  font-size: 13.5px;
  line-height: 1.5;
  padding: 8px 12px;
  border-radius: 12px;
  background: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
  word-break: break-word;
  text-align: left;
}
.msg.mine .text {
  background: #dcf7e5;
}
.system {
  justify-content: center;
}
.sys-text {
  font-size: 11.5px;
  color: #a0a0ac;
  background: rgba(0, 0, 0, 0.04);
  padding: 3px 10px;
  border-radius: 10px;
}

/* 输入栏 */
.composer {
  display: flex;
  gap: 10px;
  padding: 10px 16px 14px;
  background: #fff;
  border-top: 1px solid #ececee;
}
.input {
  flex: 1;
  height: 38px;
  padding: 0 14px;
  border-radius: 19px;
  border: 1px solid #e4e4e9;
  background: #f7f7f9;
  font-size: 13.5px;
  outline: none;
}
.input:focus {
  border-color: #c9c9d2;
  background: #fff;
}
.send {
  height: 38px;
  padding: 0 18px;
  border-radius: 19px;
  border: 0;
  background: #1d1d1f;
  color: #fff;
  font-size: 13.5px;
  cursor: pointer;
}
.send:disabled {
  background: #d8d8de;
  cursor: default;
}

/* 个人中心头像 */
.my-avatar {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  overflow: hidden;
  border: 0;
  padding: 0;
  background: #e8e8ec;
  color: #888;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
}
.my-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.my-avatar:hover {
  box-shadow: 0 0 0 2px rgba(0, 0, 0, 0.08);
}

/* 表情 */
.emoji-panel {
  display: grid;
  grid-template-columns: repeat(8, 1fr);
  gap: 2px;
  padding: 8px 14px 10px;
  background: #fff;
  border-top: 1px solid #ececee;
  max-height: 168px;
  overflow-y: auto;
}
.emoji {
  border: 0;
  background: transparent;
  font-size: 19px;
  line-height: 1;
  padding: 6px 0;
  border-radius: 8px;
  cursor: pointer;
}
.emoji:hover {
  background: #f0f0f2;
}
.emoji-btn {
  width: 34px;
  height: 34px;
  flex: none;
  border: 0;
  background: transparent;
  border-radius: 50%;
  color: #888;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  align-self: center;
}
.emoji-btn svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
}
.emoji-btn.on {
  color: #1d1d1f;
  background: #f0f0f2;
}

/* 无头像时的彩色首字：按名字 hash 出色，同一个人颜色固定 */
.initial {
  width: 100%;
  height: 100%;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  font-weight: 600;
  letter-spacing: 0.5px;
}

/* ═══════════════════════════════════════
   深色主题
   ═══════════════════════════════════════
   浅色在白底上没层次，小房间长时间待着也刺眼。
   统一用深灰蓝底 + 半透明层，说话/在线的绿色作为唯一强调色。
*/

.room {
  background: radial-gradient(120% 80% at 50% 0%, #1a1f2b 0%, #10131a 46%, #0a0c11 100%);
  color: #e6e8ee;
}

/* 顶栏：半透明 + 毛玻璃 */
.topbar {
  background: rgba(16, 19, 26, 0.72);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}
.titles .name {
  color: #f2f4f8;
}
.titles .sub {
  color: #7b8291;
}

.icon-btn {
  color: #a4abba;
}
.icon-btn:hover {
  background: rgba(255, 255, 255, 0.08);
}

.mic-btn {
  background: rgba(255, 255, 255, 0.1);
  color: #b7bdc9;
}
.mic-btn.on {
  background: linear-gradient(135deg, #22c55e, #15a34a);
  color: #fff;
  box-shadow: 0 0 18px rgba(34, 197, 94, 0.45);
}

.my-avatar {
  background: rgba(255, 255, 255, 0.1);
  color: #cfd4de;
}

/* 成员条 */
.members {
  background: rgba(255, 255, 255, 0.025);
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}
.avatar {
  background: rgba(255, 255, 255, 0.1);
  color: #b7bdc9;
}
.member.speaking .avatar {
  border-color: #22c55e;
  box-shadow: 0 0 14px rgba(34, 197, 94, 0.55);
}
.mname {
  color: #98a0af;
}
.mname em {
  color: #f5b942;
}

/* 成员操作菜单 */
.ops {
  background: #232833;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.55);
  border: 1px solid rgba(255, 255, 255, 0.08);
}
.ops button {
  color: #d3d8e2;
}
.ops button:hover {
  background: rgba(255, 255, 255, 0.08);
}
.ops button.danger {
  color: #ff6b6b;
}

/* 消息区 */
.messages {
  background: transparent;
}
.hint,
.empty {
  color: #666d7b;
}

.sys-text {
  background: rgba(255, 255, 255, 0.055);
  color: #828a99;
}

.nick {
  color: #8f97a6;
}
.time {
  color: #5a616e;
}

.text {
  background: rgba(255, 255, 255, 0.08);
  color: #e9ecf2;
  box-shadow: none;
  backdrop-filter: blur(6px);
}
.msg.mine .text {
  background: linear-gradient(135deg, #1a8f55, #12734a);
  color: #f4fff9;
}

/* 输入区 */
.composer {
  background: rgba(16, 19, 26, 0.85);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}
.input {
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.08);
  color: #e9ecf2;
}
.input::placeholder {
  color: #6a7280;
}
.input:focus {
  border-color: rgba(34, 197, 94, 0.5);
  background: rgba(255, 255, 255, 0.1);
}
.send {
  background: linear-gradient(135deg, #22c55e, #15a34a);
  color: #fff;
}
.send:disabled {
  background: rgba(255, 255, 255, 0.1);
  color: #6a7280;
}
.emoji-btn {
  color: #8f97a6;
}
.emoji-btn.on {
  color: #e9ecf2;
  background: rgba(255, 255, 255, 0.1);
}
.emoji-panel {
  background: rgba(22, 26, 34, 0.98);
  border-top: 1px solid rgba(255, 255, 255, 0.07);
}
.emoji:hover {
  background: rgba(255, 255, 255, 0.08);
}
</style>
