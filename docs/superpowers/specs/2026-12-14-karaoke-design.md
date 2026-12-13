# K歌（独立页）设计稿

日期：2026-12-14
状态：待确认

## 1. 意图与为什么

用户想要「全民K歌那种」体验：选一首歌 → 放伴奏跟唱 → 录下自己的声音 → 打分 → 出作品可回放。

不是为了做社交，是让用户在自己电脑上唱得爽、看得见好坏。所以第一版做**单人练唱 + 打分 + 本地作品**，不进房间、不上云。

## 2. 目标 / 非目标 / 反目标

**目标**

- 选歌（在线搜索 + 本地文件）→ 演唱 → 得分 → 回放，全流程在一台机器上闭环
- 打分给到**逐句**：每句一个分数、一条音准曲线，唱错的行高亮
- 演唱时大字歌词逐字高亮，可升降调（-5~+5）、可随时暂停/重来

**非目标（第一版明确不做）**

- 云端作品库、分享链接、房间内轮流唱（歌房）
- 修音/电音/混响等效果器（只做原始人声 + 伴奏混音）
- 移动端

**反目标（做到也算失败）**

- 打分只能给一个总分，看不出哪句唱错
- 唱到一半卡顿、爆音、歌词与伴奏不同步
- 一首歌要等几分钟分离完才能开始（体验断档）

## 3. 约束（现有代码的既成事实）

| 能力 | 现状 | 复用方式 |
|---|---|---|
| 人声分离 | `separator:start`（PCM 进，内存两个 stem 出）+ `separator:save` 写 WAV | 直接产出伴奏 WAV；原唱 stem 用来算参考音高 |
| 解码 | `Separator.vue` 里已有 `getSourceBuffer` + `decodeResample`（重采样到 44100） | 抽成共用工具 |
| 录音 | `src/main/audioCapture.ts`（原生模块，`startCapture/snapshotCapture/stopCapture`，f32/s16） | 采集麦克风 PCM 用于打分与作品 |
| 歌词 | `LyricLine { time, text, characters[] }`，**逐字时间**已有 | 逐字高亮 + 按行切段打分 |
| 播放 | `Song.audioUrl` 支持绝对路径（本地音乐就是这么播的） | 伴奏/混音作为 local song 播放 |
| 升降调 | 播放器 `PitchSpeedPopover` 已在用 | 演唱页复用同一套半音控制 |
| 开关 | `remoteFlags` + 服务端 `features.*` | 第一版不加新开关（见 §10） |

## 4. 方案（三选一，已选定 2）

| 方案 | 说明 | 取舍 |
|---|---|---|
| 1 播放器内嵌 | 播放页加「K歌」按钮 | 改动最小，但没有作品库，不符合「全民那种」 |
| **2 独立 K歌 页** | 侧栏新增入口，独立列表/演唱/结果三屏 | **选定**：最接近全民，打分和作品都有地方放 |
| 3 房间歌房 | 小房间排队轮流唱 | 要动服务端队列与同步，第一版不做 |

## 5. 架构与数据流

```
选歌 ──► 准备（一次，可复用）
          ├─ 在线：取音频 URL → 主进程下载/解码 → separator.start → separator.save
          └─ 本地：读文件 → 解码/重采样 → separator.start → separator.save
        产物：<workspace>/karaoke/cache/<songKey>/instrumental.wav  (伴奏)
              <workspace>/karaoke/cache/<songKey>/vocals.wav        (参考原唱)
              <workspace>/karaoke/cache/<songKey>/meta.json         (时长/歌词/参考音高轨迹)

演唱 ──► 独立 WebAudio 播放 instrumental.wav（**不占用全局播放器**，见 §11-5）
          ├─ audioCapture.startCapture({ source:'input', deviceId })
          ├─ 歌词逐字高亮（rAF 对齐音频 currentTime）
          └─ 结束 → audioCapture.stopCapture() → take.pcm
                 → karaoke:score { takePcm, refContour, lines } → 分数与曲线
                 → 落盘 take.wav + result.json

结果 ──► 总分环 + 逐句条 + 音准曲线 + 高亮错句
          ├─ 回放：混合（instrumental + take）生成 mixed.wav 后作为 local song 播放
          ├─ 重唱 / 导出 / 删除
```

准备阶段跑在人声分离已有的队列里（`useSeparatorQueue`），所以多首歌排队、进度条都不用另写。缓存命中直接进演唱页。

## 6. 数据模型

作品根目录：`app.getPath('userData')/karaoke/`
```
cache/<songKey>/       伴奏+原唱+meta（可被清理，不算作品）
works/<workId>/        instrumental.wav, take.wav, mixed.wav(懒生成), result.json
```

`result.json`
```ts
interface KaraokeResult {
  id: string; songId: string; title: string; artist: string;
  createdAt: number;
  durationSec: number;
  /** take 相对伴奏起点的全局偏移（秒，正=人声晚）。混音与曲线都用它对齐。 */
  offsetSec: number;
  totalScore: number;           // 0-100，时长加权
  pitchScore: number;           // 音准分
  rhythmScore: number | null;   // 节奏分；无逐行歌词时为 null
  lines: KaraokeLineScore[];    // 逐句
}
interface KaraokeLineScore {
  index: number; start: number; end: number; text: string;
  score: number;                // 0-100
  bad: boolean;                 // score < 60，前端据此高亮
  curve: Array<{ t: number; user: number | null; ref: number | null }>; // 半音/音分级
}
```

## 7. IPC（新增 `karaoke:*`，走 `ipcRegistry`）

| 通道 | 入参 | 返回 |
|---|---|---|
| `karaoke:prepare` | `{ song: {id,title,artist,audioUrl,lyric?}, modelId }` | `{ songKey, instrumentalPath, durationSec, lines, refContour }` |
| `karaoke:score` | `{ songKey, takePcm: {data, sampleRate, channels}, lines }` | `KaraokeResult` |
| `karaoke:saveWork` | `{ songKey, result, takePcm }` | `{ workId, dir }` |
| `karaoke:listWorks` | – | `KaraokeWorkSummary[]` |
| `karaoke:deleteWork` | `{ workId }` | `boolean` |
| `karaoke:renderMix` | `{ workId, vocalGain, musicGain }` | `{ mixedPath }` |
| `karaoke:exportWork` | `{ workId, dir }` | `{ path }` |

主进程负责所有文件读写与路径校验（沿用 separator 的 `safeFileName` 与目录白名单），渲染层只拿路径与结构化数据。

## 8. 打分算法（第一版）

1. **参考音高**：对 `vocals.wav` 按 25ms 窗 / 10ms 跳做基频提取（YIN/自相关，范围 80–1000Hz），保留浊音帧（置信度阈值）。
2. **演唱音高**：对 `take.pcm` 用同一算法。
3. **按句切段**：句子边界取 `LyricLine.time` 到下一行 `time`（首尾各留 200ms 余量），只在该句内比较。
4. **全局偏移**：用 `vocals.wav`（原唱）与 take 的浊音能量包络做互相关，估出 `offsetSec`（±2s 内），写进结果；混音与逐句曲线都按它平移。**没有原唱 stem 时 offset 记 0**。
5. **对齐**：句内再以 ±300ms 做互相关找残余延迟，避免"整句晚半拍"被误判跑调。
6. **逐帧计分**：`|cents(user) - cents(ref)|`；≤50 满分，50–100 线性衰减，>100 记 0；只统计参考浊音帧。
7. **行分** = 有效帧平均（有效帧 <30% 视为"没唱"，行分 0 且标 `bad`）。
8. **总分** = 按行长加权平均；节奏分单独按句首进入时间偏差算（依赖逐行歌词，没有就不给）。

已知局限写在这里，不藏着：清唱换调/八度差会丢分（第一版不做八度折叠）、气声重的人分偏低。这些都是 v2 再调。

## 9. 界面（三屏）

**① K歌列表**
```
K歌                                    [ + 唱一首 ]
┌──────────────┬───────────────────────────────┐
│ 我的作品 12   │  ▶ 起风了        92 分  ⏵ 回放 │
│ 本周 +3       │  ▶ 后来          78 分  ⏵ 回放 │
│               │  ▶ 晴天          65 分  ⏵ 回放 │
└──────────────┴───────────────────────────────┘
```

**② 选歌 + 准备**：搜索框 / 本地文件；选中后显示「正在准备伴奏…（分离 43%）」，命中缓存直接秒进。

**③ 演唱页**
```
‹ 起风了 - 某某                      调 -1  🔉  ───●
┌──────────────────────────────────────────────┐
│              这一路上走走停停                  │  ← 当前行大字
│          ▓▓▓▓▓▓▓░░░░░░  （逐字高亮）           │
│              顺着少年漂流的痕迹                │  ← 下一行灰
├──────────────────────────────────────────────┤
│ 01:12 ───────●───────────────── 04:05         │
│                    [ 结束演唱 ]                │
└──────────────────────────────────────────────┘
```

**④ 结果页**
```
        92            总分
  音准 94 · 节奏 88
┌───────────────────────────────────────────┐
│ 第1句  ██████████ 95                       │
│ 第2句  ███░░░░░░░ 52  ← 高亮（唱错）        │
│ 第3句  ███████░░░ 78                       │
│ ……（点击某句 → 展开该句音准曲线，两条线）    │
└───────────────────────────────────────────┘
   [ 回放 ]  [ 重唱 ]  [ 导出 WAV ]  [ 删除 ]
```

## 10. 边界与失败处理

- **没有歌词**：允许唱、允许录、允许回放，但**不打分**（总分区显示"无逐行歌词，不评分"）。不做自动切句——那会把"分数可信"这事搞砸
- **分离人声为空**（纯音乐）：同上，不打分；`offsetSec` 记 0
- **外放串音**：第一版要求戴耳机。演唱前弹一次提示（"戴耳机才能准确打分，外放会把伴奏收进麦克风"），用户可选"仍然开始"，此时结果页标注"外放录制，分数仅供参考"
- **模型没下载**：引导去人声分离页下载（复用现有模型选择器）
- **长歌**：单次演唱上限 8 分钟；采集缓冲按 `maxBufferDurationMs` 限制，超限提前结束并提示
- **设备切换/权限拒绝**：演唱前先 `listInputDevices` 预检，无设备直接拦在准备页
- **中途切歌/离开页面**：先停止采集并丢弃本次 take，避免半成品作品
- **开关**：第一版不加 `karaoke` 远程开关（服务端 flags 需重新部署）；若后续要灰度和房间歌房，再加

## 11. 我做的决定（可推翻）

1. **作品先存本地**，不上云。云端要存储、配额、上传鉴权，且用户没提跨设备；接口留 `renderMix/exportWork`，将来接云只加上传层。
2. **混音在上传/回放前懒生成**，录制结束只存两条独立轨，避免每次录制都做一遍重编码。
3. **打分在主进程算**（拿到的是 Float32 PCM），渲染层只收分数与曲线，减少大数组跨进程与内存峰值。
4. **准备阶段复用分离缓存**：同一首歌第二次唱不再重新分离。
5. **伴奏用独立的 WebAudio 播放通道**，不塞进全局播放器。理由：全局播放器是主进程单例，用它放伴奏会改写 currentTrack、播放历史、桌面歌词和系统媒体会话，还会打断用户正在听的歌。独立通道在页面卸载时销毁，跟播放器互不干扰。
6. **无歌词不打分**，不搞自动切句。宁可说"这首歌不能评分"，也不给一个用户看不懂的分数。
7. **外放不阻断，但明确降级**：提示戴耳机，用户坚持外放就标注"分数仅供参考"，不在第一版做回声消除（要额外采系统声 + 自适应滤波，成本翻倍且效果不稳）。

## 12. 工作量与分期

- 第一期（可见可用）：准备/缓存 + 演唱页 + 录音 + 逐句打分 + 结果页 + 本地作品列表
- 第二期：导出 WAV、混音回放、删除/重命名、清理缓存
- 第三期（待定）：云端作品、房间歌房

第一期估：主进程 IPC 与打分 ~600 行，渲染三屏 ~900 行，共用工具与测试 ~200 行。
