# OpenFilm 工程分析与外部服务接入调研

> 日期：2026-12-16  
> 范围：为 audio.cpp（HTTP）与 Pexels 视频/图片搜索代理接入所做的代码与接口调研。  
> 说明：本文中的源码行号基于调研时的当前工作区；代码变更后请以最新源码为准。当前尚未修改任何业务代码。

## 1. 工程总览

- 工程根目录：`E:\workspace\openfilm`
- 技术栈：Node.js / ESM / TypeScript / React，Studio 服务端使用 `.mjs`，前端位于 `packages/openfilm/studio/ui`。
- 服务端能力集中在 `packages/openfilm/studio/server`，其中：
  - `providers/`：模型/媒体服务适配层。
  - `get.mjs`：统一的 `openfilm media get` 执行管线（参数校验、模型选择、语音路由、结果落盘）。
  - `providers/index.mjs`：内置 provider 注册、可用 provider 选择、默认模型与服务状态。
  - `providers/catalog.mjs`：向设置页面输出可选模型目录。
  - `providers/common.mjs`：provider 公共工具（`serviceUrl`、`call`、`foundPictures`、`foundClips`、`sampleVoice` 等）。
  - `providers/contract.mjs` / `door.mjs`：provider 契约与隔离调用包装。
- 可扩展 provider 位于插件目录 `plugins/*`，如 `plugins/pexels/pexels.mjs`、`plugins/elevenlabs/elevenlabs.mjs`。
- 设置界面组件位于 `packages/openfilm/studio/ui/src/components/settings/`，前端请求封装和 hooks 位于 `packages/openfilm/studio/ui/src/lib/`。
- 现有 Pexels 集成支持用户自有 API Key，走官方 `https://api.pexels.com`。本项目需要新增的是用户自建的 Pexels 代理（`pexels-scraper` 风格接口）。

## 2. Provider 接入机制

### 2.1 注册与调用链

1. 设置页修改服务配置。
2. `providers/index.mjs` 读取设置并组装有线 provider（带密钥/配置）与本地/内建 provider。
3. `get.mjs` 根据 verb（`tts`、`sts`、`music`、`sfx`、`asr`、`image-search`、`video-search`）选择 provider 与模型，调用 `provider.run(verb, args, ctx)`。
4. provider 返回统一的 `RunResult`（`files`、`index`、`receipt`、`cost` 等），由 `get.mjs` 落盘并写入媒体索引。

参考源码：

- `packages/openfilm/studio/server/providers/contract.mjs`：`Provider`、`RunResult`、`RunContext`、模型类型定义。
- `packages/openfilm/studio/server/providers/index.mjs`：`KERNEL`、provider 选择和 `runOfKey` 等逻辑。
- `packages/openfilm/studio/server/providers/comfyui.mjs:642-746`：自托管服务作为参考实现，含 provider 定义、`cardState()`、`comfyuiRoute()` 路由模式。
- `packages/openfilm/studio/server/get.mjs:400-463, 481-501`：媒体请求与 provider / model 选择，语音样本（`voice-sample`）处理。

### 2.2 Provider 关键契约

- `id` / `name`：唯一标识与展示名。
- `verbs`：支持的 verb 列表。
- `models`：按 verb 分组的模型列表，模型项至少含 `id`、`name`，可选 `spec`、`clones`、`dialogue` 等。
- `refresh()`：刷新配置/模型列表，配置变更后由上层重新调用。
- `ready()`：服务是否已可用（已配置且模型可用）。
- `run(verb, args, ctx)`：实际执行入口。
- `clones`：是否支持用户声音克隆。`get.mjs:452` 对 `sts` 的私有声音（`my:` 音色）会检查 `provider.clones`，不支持时应明确拒绝。
- `ctx.read(path)`：读取输入文件；对 ASR 等场景由宿主提供合适格式音频。
- `ctx.signal`：取消信号，HTTP 调用需传递。

### 2.3 设置页面与 API 模式

可参考 ComfyUI 的设置交互：

- 后端路由：`GET /api/providers/comfyui` 返回卡片状态，`PUT` 保存地址，子路径管理资源，变更后调用 `changed()` 刷新 provider 状态。
- 前端组件：`packages/openfilm/studio/ui/src/components/settings/ComfyUI.tsx` 使用 `Card`、`DialogIdentity`、`SettingsButton` 等现有设置组件，`useComfyUI` 位于 `packages/openfilm/studio/ui/src/lib/comfyui.ts`。
- 服务分类入口：`packages/openfilm/studio/ui/src/components/settings/ModelsSection.tsx`（服务与模型设置分区）。
- 智能体设置：`packages/openfilm/studio/ui/src/components/settings/AgentsSection.tsx`（自有密钥与 Agent 配置相关入口）。

接入时应沿用现有 `ProviderMark`、设置卡片、提示文案和多语言体系（具体 i18n 资源位置以现有设置组件用法为准）。

## 3. audio.cpp 接口调研（本地实例）

- 用户提供的服务地址：`http://172.22.22.222:8080/`
- 文档来源：
  - `https://github.com/0xShug0/audio.cpp/blob/main/app/server/README.md`
  - `https://github.com/0xShug0/audio.cpp/tree/main/model_specs`
  - 服务自带 `/openapi.json` 与 `app/server/server_contract.json`（调研时以实际服务返回为准）

### 3.1 模型发现

`GET /v1/models` 返回 `data` 数组，每个模型包含：

- `id`、`object`、`owned_by`
- `family`：模型族，如 `rvc`、`qwen3_tts`、`breeze_tts`、`stable_audio`、`yue2`、`moss_soundeffect`、`qwen3_asr` 等
- `task`：任务类型，如 `tts`、`clon`、`vc`、`gen`、`asr`、`align`、`sep`、`s2s`
- `mode`、`device`、`loaded`、`configured`、`path`

调研时实际读取到的模型（10 个）：

| id | family | task | 说明 |
|---|---|---|---|
| `breeze-clone` | `breeze_tts` | `clon` | 语音克隆类 TTS |
| `qwen3-clone` | `qwen3_tts` | `clon` | 语音克隆类 TTS |
| `qwen3-custom` | `qwen3_tts` | `tts` | 普通 TTS |
| `song` | `yue2` | `gen` | 音乐生成 |
| `music` | `stable_audio` | `gen` | 音乐/音效生成 |
| `stt` | `qwen3_asr` | `asr` | 语音转写 |
| `alignment` | `qwen3_forced_aligner` | `align` | 对齐，非本项目配置对象 |
| `mbr-vs` | `mel_band_roformer` | `sep` | 源分离，非本项目配置对象 |
| `sas-s2s` | `sam_audio` | `s2s` | 非本项目配置对象 |
| `rvc-vc` | `rvc` | `vc` | 换音色；用户已确认安装 |

`GET /v1/models?include_params=true` 会附带模型声明的参数；`include_spec=true` 可返回完整模型规格，可用于配置页展示能力与参数校验。

### 3.2 语音合成（TTS / 克隆）

- 端点：`POST /v1/audio/speech`
- `Content-Type：application/json`
- 必填：`model`、`input`
- 可选：`voice`、`voice_ref`、`reference_text`、`language`、`options`、`instruct`/`instructions`、`speed`、`seed` 等（具体随模型族不同）。
- 返回：
  - 默认离线模式返回 WAV 二进制（`audio/wav`）；
  - `response_format` 为 `json`/`b64_json` 时返回 JSON，含 `audio`（base64 WAV）、`format`、`timing`。
- 模型差异（来自 `model_specs`）：
  - `qwen3_tts`：任务 `tts` / `clone` / `design`；克隆相关参数包括 `reference_text`、`x_vector_only_mode`、`text_conditioning_mode` 等。
  - `breeze_tts`：任务 `tts` / `clone` / `design`；支持 `instruct`、`reference_text` 等。
  - 克隆模型使用 `voice_ref` 引用参考音频。`voice_ref` 支持服务端本地路径字符串、`{ "type": "path", "path": "..." }` 或 `{ "type": "base64", "data": "<base64>" }`；内联 base64 解码后上限 5 MiB。
  - 因此 OpenFilm 的 `--voice-sample`（本地 WAV）可由服务端读取后转为 base64 `voice_ref` 传入，无需在 audio.cpp 侧先创建持久音色。

### 3.3 换音色（VC）

- 端点：`POST /v1/tasks/run`，采用嵌套请求体：
  ```json
  {
    "model": "rvc-vc",
    "request": {
      "audio_base64": "<WAV base64 或 data URI>",
      "options": { "voice_id": "default" }
    }
  }
  ```
- 说明：
  - `audio` 字段是 audio.cpp 服务端本地文件路径，OpenFilm 作为远程客户端不能使用；应使用 `audio_base64` 传源音频。
  - `voice_id` 可选值为 `default` / `manthos` / `chocola` / `fraise`（默认 `default`），具体可用性取决于 audio.cpp 侧安装情况。
  - 其余可选参数：`semitone_shift`、`pitch_filter_radius`、`output_sample_rate`、`rms_mix_rate`、`unvoiced_protection`、`pitch_extractor`、`voice_model_path`、`pitch_file`、`retrieval_index_file`、`retrieval_blend`、`speaker_id`、`audio_pad_duration_sec`、`split_query_sec`、`split_center_sec`、`split_threshold_sec` 等。
  - `voice_model_path`、`pitch_file`、`retrieval_index_file` 是 audio.cpp 服务端本地路径，远程 Web 客户端不能安全地依赖这些字段。
  - 用户已安装 `rvc-vc`，因此配置页的“换音色(vc)模型”至少应能选择到它。
  - 该模型规格不含“用客户端参考音频直接指定任意目标音色”的能力；目标音色通过 `voice_id` 或服务端本地模型决定。若 OpenFilm 传入 `sts --voice my:<私有声音>`，当前 provider 不应宣称支持该克隆音色（不要设置 `clones` 为 `true`，除非后续明确支持并实现目标音色映射）。
- 任务返回结构：`TaskResult` 含 `timing`、`audio`（base64 PCM16 WAV）、`sample_rate`、`channels`、可选的 `named_audio_outputs`、`artifacts` 等。

### 3.4 音乐生成（gen）与音效生成（gen）

- 端点：`POST /v1/tasks/run`，请求体：
  ```json
  {
    "model": "<音乐或音效模型 id>",
    "request": {
      "text": "<提示词>",
      "duration_sec": 10,
      "options": { }
    }
  }
  ```
- 不同模型族参数不同：
  - `stable_audio`：任务 `music` / `sfx` / `edit`；支持 `prompt`、`negative_prompt`、`duration_sec`（默认 120）、`batch_size`、`num_inference_steps`、`guidance_scale`、`seed` 等；`music`/`sfx` 对应模型 id 以实际 `/v1/models` 为准。
  - `yue2`：任务仅 `music`；`style` 是必填字符串，`lyrics` 可选，支持 `cot`、`stop_after` 等；没有统一 `duration_sec` 约束时不要强行传时长。
  - `moss_soundeffect`：任务仅 `sfx`；支持 `duration_sec`（0.1–30，默认 10）、`num_steps`（默认 100）、`guidance_scale`（默认 4）、`sigma_shift`、`seed`、`negative_prompt`、`append_duration_suffix`。
- 结果：`TaskResult.audio`（base64 WAV）及各可选输出；应处理空结果与错误 envelope。
- 音乐生成和音效生成在 audio.cpp 中都以任务 `gen` 出现；配置页需要依据 `family` / `task` / 规格能力区分候选模型，不能只看 `task === "gen"`。

### 3.5 语音转写（ASR）

- 主端点：`POST /v1/audio/transcriptions`，`multipart/form-data`
- 必填：`model`、`file`（WAV 文件）
- 可选：`language`、`prompt`、`stream`、`busy_timeout_ms`
- 返回：JSON `{ "text": "...", "timing": ... }`
- 带时间戳/说话人细粒度结果的端点：`POST /v1/audio/transcriptions/details`
- 注意：
  - 该端点只保证消费 `model`、`file`、`language`、`prompt` 等 multipart 字段；`options`、`response_format`、`timestamp_granularities[]` 等不能通过此 multipart 路由生效。
  - `qwen3_asr` 模型规格支持 `word_timestamps`、`vad_chunking`、`partial_results` 及 `return_timestamps` 等参数；若需要时间戳，应使用 `/v1/audio/transcriptions/details` 或后续评估 `/v1/tasks/run`，而非在 multipart 中盲目附加字段。
  - 服务端仅接受 WAV 或依赖可选解码前端；OpenFilm 侧应保证上传 WAV。

### 3.6 错误与限制

- 错误响应统一为：`{ "error": { "message": "...", "type": "..." } }`，type 包括 `invalid_request_error`、`server_busy`、`insufficient_memory`、`forbidden`、`not_found`、`server_error`。
- 客户端应：
  - 限制请求体与 base64 音频大小（源音频与内联参考音频尤其注意 5 MiB 参考音频限制）。
  - 超时处理、取消（AbortSignal）与可读错误提示。
  - 配置地址兼容尾斜杠、HTTP/HTTPS 和局域网 IP；配置页需允许测试连接并展示可用模型列表。

## 4. Pexels 代理接口调研

- 目标服务：本地部署的 `pexels-scraper`（https://github.com/omkarcloud/pexels-scraper）代理。
- 用户提供的示例地址：`https://ps.letus.pub:1443`
- 认证方式（用户提供）：支持自定义验证 Header 名称和 Header 值；调研时使用的示例 Header 为 `X-Auth-Token`，具体密钥由用户在设置页填写，不写入仓库或文档。
- 返回结构调研（以 `omkarcloud/pexels-scraper` 当前 `master` 源码与 fixtures 为准）：
  - 接口：`GET /photos/search`、`GET /videos/search`（同时挂载在 `/pexels/...` 下）、`GET /health`；查询参数包括 `query`、`page`、`orientation`、`size` 等，默认每页 24 条，没有稳定的 `per_page` 参数。
  - 顶层结构：`{ "data": [ { "id", "type", "attributes": { ... } } ], "meta": ..., "pagination": ... }`，不是官方 Pexels API 的 `photos[]` / `videos[]`。
  - 图片项（`attributes`）：`id`、`title`、`width`、`height`、`image { small, medium, large, download, download_link }`、`user { first_name, last_name, ... }`；README 另给出一层扁平示例：`id`、`title`、`link`、`image { large, original }`、`download_link`、`photographer { name, link }`。
  - 视频项（`attributes`）：`id`、`title`、`width`、`height`、`duration`、`fps`、`user { first_name, last_name, ... }`、`video { src, preview_src, thumbnail { ... }, download_link, video_files[] }`；`video_files[]` 含 `file_type`、`width`、`height`、`fps`、`link`、`download_link`。README 的扁平示例则为 `id`、`link`、`title`、`video { files[], duration_seconds, thumbnail }`。
  - 适配层必须同时兼容实际嵌套结构和 README 扁平结构，并做缺字段回退；认证通过调用方配置的 Header 发送，不使用 Pexels 官方 `Authorization` Key 约定。
- 与 OpenFilm 代码现状的差异：
  - 现有 `plugins/pexels/pexels.mjs` 调用官方 Pexels API：
    - 图片：`GET /v1/search`，读取 `body.photos[]`（`src.large2x` / `src.original`、`url`、`photographer`）。
    - 视频：`GET /v1/videos/search`，读取 `body.videos[]`（`video_files[]`、`url`、`duration`、`user.name`）。
  - 现有代码通过 `foundPictures` / `foundClips` 统一生成媒体结果，并写入 `from` 元数据（provider、sourceUrl、credit），设置页以 `Image` / `Video` 搜索方式呈现。
  - Pexels 代理的响应结构、字段名和搜索查询参数与官方 API 不同，因此不能简单替换 base URL；应新增独立 provider 或适配层，把代理响应规范化为 `foundPictures` / `foundClips` 所需的 hits。

## 5. 相关设置与约束

- “智能体”设置中的“自有密钥”目前要求 HTTPS URL 校验；需求是允许 HTTP 或 HTTPS。修改范围应限定为 URL 校验，不应放宽其他安全相关校验（如密钥泄露提示、请求头注入校验等）。
- 设置值持久化必须沿用工程已有设置存储机制，避免在代码中硬编码用户示例令牌或内网地址。
- 新增 provider 需要同时考虑：
  - 设置页配置项渲染与保存；
  - 服务端配置读取、provider 注册与 `ready()` 状态；
  - 模型选择器默认值/已选值失效时的回退；
  - 任务执行、结果落盘与错误传播；
  - 现有服务和原有 Pexels Key 集成的兼容性（不能破坏已有用法）。

## 6. 调研结论与风险

1. audio.cpp 的五个能力并不是统一的一组 HTTP 端点：TTS/克隆走 `/v1/audio/speech`，VC/音乐/音效走 `/v1/tasks/run`，ASR 走 `/v1/audio/transcriptions`。适配层应按 verb 分流。
2. `gen` 是音乐和音效共用的任务名，必须结合模型族/模型规格区分音乐和音效候选，并在调用参数上做差异化处理。
3. 克隆与换音色能力边界不同：TTS 克隆能用 `voice_ref` 内联参考音频；`rvc-vc` 仅支持其 `voice_id` / 服务端本地模型，不支持客户端任意目标音频的私有声音克隆。实现时应在能力声明和错误提示中明确这一点。
4. ASR 的 multipart 路由不支持通用 `options` 和时间戳参数，应优先只发送文档确认的字段；若后续需要时间戳，单独扩展 `/details`。
5. Pexels 代理响应需要独立适配，并建议保留现有官方 Pexels 集成作为可选 provider，新增代理集成而非覆盖。
6. audio.cpp 地址、模型选择、Pexels 代理地址与认证 Header 都应由用户配置，不应写入仓库。
