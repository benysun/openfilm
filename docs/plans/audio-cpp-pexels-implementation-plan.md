# audio.cpp、Pexels 代理与自有密钥 HTTP 支持实施计划

> 日期：2026-12-16  
> 适用范围：`E:\workspace\openfilm`  
> 前置分析：`docs/analysis/audio-cpp-pexels-codebase-analysis.md`  
> 状态：待实施；当前仅保存调研与方案，尚未修改业务代码。

## 1. 目标与边界

### 1.1 必须完成的需求

1. **audio.cpp HTTP 集成**：在“服务”设置中为“配音、音乐生成、音效生成、换音色、语音转写”增加本地 `audio.cpp` 配置：
   - 配置项：audio.cpp 服务 URL。
   - 保存 URL 后读取 `/v1/models` 模型列表。
   - 分别选择：配音（tts）、换音色（vc）、音乐生成（gen）、音效生成（gen）、语音转写（asr）模型。
   - 五个能力真正通过 audio.cpp HTTP 接口执行，并产出可播放/可用的结果。
2. **自有密钥允许 HTTP**：“智能体 → 自有密钥”不再强制 HTTPS，允许 `http://` 和 `https://` 地址。
3. **Pexels 代理**：在“服务”设置中为“图片搜索”和“视频搜索”增加集成 `pexels-scraper` 代理（例如本地部署的代理服务）：
   - 配置项：服务 URL、验证 Header 名称、验证 Header 值。
   - 图片搜索走代理的 `/photos/search`，视频搜索走 `/videos/search`，并适配其响应结构。

### 1.2 非目标

- 不修改 audio.cpp 或 pexels-scraper 本身。
- 不替换或删除现有官方 Pexels Key 集成（provider `pexels`），新代理作为独立 provider 并存。
- 不实现 audio.cpp 的 `align`、`sep`、`s2s` 模型配置。
- 不支持用 `rvc-vc` 的 `voice_ref` 实现客户端任意目标音色克隆；RVC 的目标音色仍由 `voice_id` 或服务端本地模型决定。
- ASR 时间戳/说话人分离不在本次必需范围；如后续需要，再单独扩展 `/v1/audio/transcriptions/details` 或 `/v1/tasks/run`。
- 不在仓库、文档、日志中保存用户示例 URL 之外的令牌明文；密钥只通过设置页写入本机配置。

### 1.3 默认值与安全边界

- 用户给出的 `audio.cpp` 地址（`http://172.22.22.222:8080/`）、Pexels 代理地址和 Header 令牌仅作为验收示例；不得写死在代码或测试夹具中，实际值由设置页配置并持久化到用户目录。
- 允许用户配置任意 `http://` / `https://` URL（桌面 Studio 的本地服务/局域网服务场景），但拒绝其他协议（`file:`、`ftp:` 等）。
- 新 provider 的令牌不得通过任何 GET 接口、错误消息或日志回传完整值；设置页只显示“已保存”或末 4 位提示。
- 复用现有设置存储与密钥封装机制，不新增明文配置文件保存令牌。

---

## 2. 已确认的外部契约（实现时以此为准）

### 2.1 audio.cpp

#### 模型发现

- `GET {base}/v1/models` 返回 `{ data: [...] }`；每项至少包含：
  `id`、`family`、`task`、`mode`、`device`、`loaded`、`configured`、`path`。
- 本地实例的 10 个模型（验收夹具）：
  - `breeze-clone`（`breeze_tts` / `clon`）
  - `qwen3-clone`（`qwen3_tts` / `clon`）
  - `qwen3-custom`（`qwen3_tts` / `tts`）
  - `song`（`yue2` / `gen`）
  - `music`（`stable_audio` / `gen`）
  - `stt`（`qwen3_asr` / `asr`）
  - `alignment`（`qwen3_forced_aligner` / `align`）
  - `mbr-vs`（`mel_band_roformer` / `sep`）
  - `sas-s2s`（`sam_audio` / `s2s`）
  - `rvc-vc`（`rvc` / `vc`，已安装）
- 可选使用 `?include_spec=true` 获取模型规格中的 `tasks` 能力，用于更准确地区分音乐/音效；不可用时回退到 `family` 规则。

#### 请求路由

| OpenFilm verb | audio.cpp 端点 | 请求格式 |
|---|---|---|
| `tts` | `POST /v1/audio/speech` | JSON |
| `sts`（换音色） | `POST /v1/tasks/run` | JSON，嵌套 `{ model, request }` |
| `music` / `sfx` | `POST /v1/tasks/run` | JSON，嵌套 `{ model, request }` |
| `asr` | `POST /v1/audio/transcriptions` | `multipart/form-data` |

#### TTS / 克隆（`/v1/audio/speech`）

- 必填：`model`、`input`。
- 常用顶层字段：`voice`、`voice_ref`、`reference_text`、`language`、`options`、`instruct`/`instructions`、`speed`、`seed`。
- `voice_ref` 支持服务端本地路径字符串、`{ "type": "path", "path": "..." }`、`{ "type": "base64", "data": "<base64>" }`。内联 base64 解码后上限 5 MiB（`5 * 1024 * 1024` 字节）。远程客户端只能使用 base64 形式。
- `instruct` 与 `instructions` 互斥；不要发送 `null` 字段。
- 返回：
  - 默认离线模式返回 WAV 二进制（`audio/wav`）；
  - 设置 `response_format` 为 `json`/`b64_json` 时返回 `{ audio: "<base64 WAV>", format: "wav", timing: ... }`。
- 克隆参考音频通过 `voice_ref` 内联传入，不需要在 audio.cpp 侧先创建持久音色。

#### VC / 音乐 / 音效（`/v1/tasks/run`）

- 统一嵌套格式：
  ```json
  {
    "model": "<selected-model-id>",
    "request": { "...": "..." }
  }
  ```
- `TaskRequest` 可用字段包括：`text`、`audio`（服务端本地路径）、`audio_base64`（WAV base64 或 data URI，仅任务接口可用）、`language`、`voice_id`、`voice_ref`、`lyrics`、`duration_sec`、`options`、`seed` 等。
- 约束：
  - `audio` 与 `audio_base64` 不能同时提供；远程客户端使用 `audio_base64`。
  - 模型专属参数放入 `request.options`；不要同时用快捷字段和 `options` 重复表达同一参数（可能冲突）。
  - 不要把 OpenFilm 本地路径传给 audio.cpp 当作服务端路径。
- 返回 `TaskResult`：必含 `timing`，可选：
  - `audio`（base64 PCM16 WAV）、`sample_rate`、`channels`
  - `named_audio_outputs: [{ id, audio, sample_rate, channels }]`
  - `text`、`language`、`words[]`、`segments[]`、`speaker_turns[]` 等。
  - 只有实际产出的输出字段存在。

各模型族的 `model_specs` 差异：

- **rvc（vc）**：
  - `request.audio_base64` 传待转换的 WAV。
  - `options.voice_id` 枚举：`default` / `manthos` / `chocola` / `fraise`，默认 `default`。
  - 其他可选参数：`semitone_shift`、`pitch_filter_radius`、`output_sample_rate`、`rms_mix_rate`、`unvoiced_protection`、`pitch_extractor`、`voice_model_path`、`pitch_file`、`retrieval_index_file`、`retrieval_blend`、`speaker_id`、`audio_pad_duration_sec`、`split_query_sec`、`split_center_sec`、`split_threshold_sec`。
  - `voice_model_path`、`pitch_file`、`retrieval_index_file` 是服务端本地路径，Web 客户端不得依赖。
- **stable_audio（gen，音乐/音效/edit）**：
  - `options` 支持：`prompt`（`text` 为空时的回退）、`negative_prompt`、`duration_sec`（正浮点，默认 120）、`batch_size`、`num_inference_steps`（默认 8）、`guidance_scale`、`seed`、`sampler_mode` 等。
  - 音乐/音效均通过 `gen` 模型出现；OpenFilm 请求不要把提示词同时写进 `text` 和 `options.prompt`。
- **yue2（gen，仅音乐）**：
  - `options.style` 为必填字符串（风格/标签）。
  - `options.lyrics` 可选；字面 `"null"` 表示无歌词。
  - 支持 `options.cot`（`off`/`melody`/`full`，默认 `full`）、`stop_after`、`guidance_scale`、`seed`、`num_inference_steps` 等。
  - **不支持**统一 `duration_sec`；不要向 yue2 强行传时长。
- **moss_soundeffect（gen，仅音效）**：
  - `options.duration_sec`：0.1–30，默认 10。
  - 其他：`num_steps`（默认 100）、`guidance_scale`（默认 4）、`sigma_shift`（默认 5）、`seed`、`negative_prompt`、`append_duration_suffix`（默认 `true`）。
- **qwen3_tts / breeze_tts**：
  - 任务 `tts`/`clon`/`design`；克隆能力为 `speaker_reference`。
  - 支持 `reference_text`、`instruct`、`language`、`seed` 等，具体随模型。
- **qwen3_asr（asr）**：
  - `options` 有 `language`、`word_timestamps`/`vad_chunking`/`partial_results` 等能力开关；本方案只使用 multipart 路由明确支持的字段。

#### ASR（`/v1/audio/transcriptions/details` 仅备查）

- 主端点：`POST /v1/audio/transcriptions`，`multipart/form-data`：
  - 必填 `model`、`file`（非空 WAV 文件）。
  - 可选字段仅使用 `language`、`prompt`（以及兼容的 `stream`/`busy_timeout_ms` 如确有必要）。
  - 不要把 `options`、`response_format`、`timestamp_granularities[]` 等塞进 multipart，它们在该路由不会生效。
- 返回 `/v1/audio/transcriptions/details` 之外的普通转写结果：`{ "text": "...", "timing": ... }`。

#### 错误格式

- 统一错误 envelope：
  ```json
  { "error": { "message": "可读原因", "type": "invalid_request_error | server_busy | insufficient_memory | forbidden | not_found | server_error" } }
  ```
- 客户端必须把该 `message` 转成用户可读错误，不能直接把 response 文本或请求体 dump 给用户。

### 2.2 Pexels 代理（pexels-scraper）

- 路由：
  - `GET {base}/photos/search`
  - `GET {base}/videos/search`
  - 也兼容挂载在 `/pexels/photos/search`、`/pexels/videos/search` 的形式；默认用前者。
  - `GET {base}/health`（用于连通性检查，但不验证认证 Header）。
- 查询参数：`query`（必填）、`page`（从 1 开始）、`orientation`、`size` 等；默认 24 条/页；**没有**稳定的 `per_page` 参数。需要更多结果时按 `page` 翻页，并设页数上限。
- 响应顶层：
  ```json
  { "data": [ { "id": "...", "type": "photo|video", "attributes": { ... } } ], "meta": {}, "pagination": {} }
  ```
- 图片 `attributes` 关键字段：
  - `id`、`title`、`width`、`height`
  - `image`: `{ small, medium, large, download, download_link }`
  - `user`: `{ first_name, last_name, ... }`；没有顶层 `photographer` 字段时用 `user` 拼接作者名。
- 视频 `attributes` 关键字段：
  - `id`、`title`、`width`、`height`、`duration`、`fps`
  - `user`: `{ first_name, last_name, ... }`
  - `video`: `{ src, preview_src, thumbnail, download, download_link, video_files: [ { file_type, width, height, fps, link, download_link } ] }`
- README 还展示了扁平结构（如 `image.large`/`image.original`、`photographer.name`、`video.files[]`、`video.duration_seconds`）；适配层要做回退兼容，优先支持实际嵌套结构。
- 认证：由用户配置 Header 名称与值；例如 `X-Auth-Token: <token>`，不使用官方 Pexels 的 `Authorization` Key 约定。

### 2.3 工程内已确认的接入点

- Provider 契约与工具：`packages/openfilm/studio/server/providers/contract.mjs`、`providers/common.mjs`；现有 `plugins/pexels/pexels.mjs` 可参考 `call`、`foundPictures`、`foundClips`、`landing` 用法。
- 内置 provider 注册与路由：`packages/openfilm/studio/server/providers/index.mjs`（KERNEL、provider 组装、`providersRoute`）。
- 设置存储：`packages/openfilm/studio/server/keys.mjs`（用户目录持久化及密钥封装；provider 密钥按 provider id 存放）。
- 设置界面：`packages/openfilm/studio/ui/src/components/settings/ModelsSection.tsx`（服务分区）、`ComfyUI.tsx`（自托管服务配置卡片参考）、`AgentsSection.tsx`（自有密钥表单）、`lib/` 下 hooks、`i18n/` 文案、`provider-marks.ts`。
- 自有密钥校验：`apps/desktop/src/agent-roster.mjs` 的 `keyAddress()`（当前只允许 HTTPS 或本机 HTTP）及 `saveOwnModel()` 错误返回，测试位于 `apps/desktop/src/agent-roster.test.mjs`。

---

## 3. 总体设计

### 3.1 Provider 划分

| Provider id | 定位 | Verbs | 配置/密钥 |
|---|---|---|---|
| `audio-cpp` | 用户自建 audio.cpp HTTP 服务 | `tts`、`sts`、`music`、`sfx`、`asr` | URL + 五个模型选择，无密钥 |
| `pexels-proxy` | 用户自建 Pexels 搜索代理 | `image-search`、`video-search` | URL、Header 名称、Header 值（密钥） |

两个 provider 都作为内建 provider 注册在 `providers/index.mjs` 中，通过各自设置卡片管理；不新建动态插件包。

### 3.2 配置持久化

- **audio.cpp**：新配置文件 `studioHome()/audio-cpp.json`，不保存明文密钥：
  ```json
  {
    "url": "http://172.22.22.222:8080",
    "selection": { "tts": null, "vc": null, "music": null, "sfx": null, "asr": null },
    "modelsCache": { "at": 0, "models": [] }
  }
  ```
  - `url` 去掉尾部 `/` 后保存；只接受 `http:` / `https:` 且主机名非空。
  - `selection` 保存模型 id；`modelsCache` 仅用于页面快速打开/离线展示，不作为执行依据；实际执行前以最新 `/v1/models` 或上次成功刷新结果校验所选模型是否存在。
- **Pexels 代理**：新配置文件 `studioHome()/pexels-proxy.json`：
  ```json
  { "url": "https://ps.letus.pub:1443", "headerName": "X-Auth-Token" }
  ```
  - Header 值**不写入此文件**；使用现有 `keys.mjs` 的 provider 密钥存取方式，以 provider id `pexels-proxy` 存入加密/封装的密钥存储。
  - 如 `keys.mjs` 暂无通用的“按 provider id 写入/清除单个 key”辅助函数，则新增最小函数并补测试，复用现有封装，不把令牌写入普通 JSON。

### 3.3 模型分类规则（audio.cpp）

从 `/v1/models` 拉取后，统一生成候选列表，供 5 个选择器使用：

- `vc`（换音色）：`task === "vc"` 或 `family === "rvc"`。
- `asr`（语音转写）：`task === "asr"`。
- `tts`（配音）：`task === "tts"` 或 `task === "clon"`，或 family 属于 `qwen3_tts` / `breeze_tts`；排除上面已归入 `vc`/`asr` 的模型。
- `music` / `sfx`：来源为 `task === "gen"` 的模型，再用可用信息细分：
  1. 如果 `/v1/models?include_spec=true` 返回了可读的 `tasks` / 能力列表，则包含 `music`/`edit` 的进入音乐候选，包含 `sfx` 的进入音效候选。
  2. 若无规格信息，则按 family 规则：
     - `music`：family 为 `yue2`、`stable_audio`；
     - `sfx`：family 为 `moss_soundeffect`、`stable_audio`；
     - 未知 family 的 `gen` 模型同时进入两个候选，并在 UI 标注“未声明细分能力，请确认服务端支持”。
  3. `include_spec` 请求失败不能让整个模型读取失败，静默回退。
- `align`、`sep`、`s2s` 等非目标任务模型不进入任何候选项，也不展示为可选配置。
- 对本地示例的期望分类：`vc = [rvc-vc]`，`asr = [stt]`，`tts = [breeze-clone, qwen3-clone, qwen3-custom]`，`music = [song, music]`（若 stable_audio 声明仅部分任务则按声明），`sfx = [music]`（若安装 moss 则还含 moss）。

### 3.4 设置服务端 API 设计

沿用现有 provider 配置路由风格（参考 `comfyuiRoute`），在 `providersRoute` 中挂载：

#### audio.cpp

- `GET /api/providers/audio-cpp`
  - 返回卡片状态（不抛 500）：
    ```json
    {
      "url": "http://172.22.22.222:8080",
      "reachable": true,
      "error": null,
      "models": [ { "id": "rvc-vc", "family": "rvc", "task": "vc", "loaded": true, "configured": true } ],
      "candidates": { "tts": [], "vc": [], "music": [], "sfx": [], "asr": [] },
      "selection": { "tts": "qwen3-custom", "vc": "rvc-vc", "music": null, "sfx": null, "asr": "stt" }
    }
    ```
  - 已配置 URL 时实时探测 `/v1/models`（必要时带 `include_spec=true`）；探测失败保留旧缓存模型并在 `error` 中给出可读信息，不覆盖用户已保存的选择；不自动清除配置。
  - URL 为空时返回未配置状态，不发起请求。
- `PUT /api/providers/audio-cpp`
  - 请求：`{ "url": "http://host:8080/" }`。
  - 校验/规范化 URL；保存后立即请求模型列表：
    - 成功：更新缓存，尽量保留仍存在的旧选择，不存在则置空；返回完整卡片状态。
    - 模型读取失败：仍保存 URL（便于用户改地址后重试/查看错误），返回 `reachable: false` 与 `error`。
  - 必须通过 `changed()` 刷新 provider 目录/状态。
- `PUT /api/providers/audio-cpp/selection`
  - 请求：`{ "selection": { "tts": "qwen3-custom", "vc": "rvc-vc", "music": "song", "sfx": "music", "asr": "stt" } }`；未选项允许 `null` / 缺省。
  - 服务端校验：每个非空 id 必须存在于对应候选列表，否则 400 并给出字段名；`tts`、`vc`、`music`、`sfx`、`asr` 之外的键忽略或拒绝（选择拒绝未知键）。
  - 保存并返回最新卡片状态，调用 `changed()`。

#### Pexels 代理

- `GET /api/providers/pexels-proxy`
  - 返回：`{ url, headerName, keyConfigured: true, keyHint: "…a951", ready: true }`（`keyHint` 仅为末 4 位；未配置时 `keyConfigured: false`、`keyHint: ""`）。
  - 不返回令牌；不在 GET 中主动依赖外网探测。
- `PUT /api/providers/pexels-proxy`
  - 请求：`{ "url": "...", "headerName": "X-Auth-Token", "headerValue": "<新值或空>" }`。
  - 校验：
    - URL 仅允许 `http:` / `https:`，规范化去尾斜杠。
    - Header 名称必须非空且符合 HTTP token 语法（无空格、冒号、换行等）；禁止 CR/LF/控制字符。
    - Header 值禁止 CR/LF/控制字符；若已有已保存密钥且 `headerValue` 为空/未传，则保留旧值；若尚无密钥则必填，否则 400。
  - 保存配置与非敏感字段，必要时更新密钥存储。
  - 保存后主动探测一次：`GET {url}/photos/search?query=test&page=1`，带上配置的 Header；2xx 视为 `reachable: true`，401/403 转为“认证失败”可读错误；其他错误/超时记录 `reachable: false` 与简短 `error`，但**配置仍保存成功**并返回 200 卡片状态（UI 同时显示保存成功与探测失败原因）。
  - 调用 `changed()`。
- `POST /api/providers/pexels-proxy/test`
  - 无请求体或空体；使用已保存的 URL/Header 值做同样的探测；不修改配置；返回 `{ reachable, error }`。
  - 用于页面上的“测试连接”按钮，避免用户为测试而重复提交密钥。
- 注意：探测请求不得记录请求头或完整 URL 查询中的敏感信息（当前无敏感 query）；错误消息不要回显 Header 值。

### 3.5 provider 执行设计

#### 3.5.1 `audio-cpp` provider（`providers/audio-cpp.mjs`）

- **provider 元数据**：
  - `id: 'audio-cpp'`
  - `name` 建议 `audio.cpp`（展示名）
  - `verbs: ['tts', 'sts', 'music', 'sfx', 'asr']`
  - `models`：按 verb 动态生成——只包含当前对应槽位已选且有效的单个模型：
    - `tts` ← selection.tts
    - `sts` ← selection.vc
    - `music` ← selection.music
    - `sfx` ← selection.sfx
    - `asr` ← selection.asr
  - 某槽位未选或模型失效：该 verb 不出现在可用模型列表；执行时返回可读错误，提示到“服务 → audio.cpp”选择模型。
  - 不声明 `clones`（`clones` 保持缺失/false）：`get.mjs` 对 `sts` 的 `my:` 私有声音会在入口拒绝，避免误以为支持任意参考音频克隆。TTS 克隆通过宿主传入的 `voice-sample` 走 `voice_ref`，不需要 provider `clones`。
- **通用 HTTP 辅助**：
  - 统一拼接 base URL、解析 `/v1/models`、请求 JSON/二进制/multipart、解析错误 envelope。
  - 每次请求传递 `ctx.signal`，并设置超时（建议常量：TTS 300s、ASR 300s、VC/音乐/音效 1800s，可按 CPU 性能后续调整）。超时/取消转换为明确错误，不泄漏堆栈。
  - 检查响应 `content-type`，`audio/*` 直接读字节；JSON 中若有 `error` 优先解析为错误。
  - 响应体上限保护（例如音频/base64 最大 256 MiB），超出报错。
- **模型刷新/选择读取**：
  - provider 每次构建或 `refresh()` 时读取 audio.cpp 配置与缓存；需要保证 `changed()` 后新建/更新的 provider 使用最新配置。若现有框架会缓存 provider 实例，则实现 `refresh()` 重新加载配置，并沿用 ComfyUI 的刷新模式。
  - 不在每次执行前强制远端刷新模型列表（避免增加延迟）；执行失败返回 404/模型不存在时，可提示用户刷新模型配置。
- **TTS（`run('tts', args, ctx)`）**：
  - 输入：`needed(args, 'text')` → `input`；输出路径通过 `landing('audio/vo', args.out, 'wav')` 约束（与现有 TTS provider 一致，具体 helper 以现有实现为准）。
  - 基础请求：
    ```json
    { "model": "<selection.tts>", "input": "<text>" }
    ```
  - 按现有 TTS 参数映射：若支持/传入则带 `language`、`seed`、`speed`；不要发送未定义字段或 `null`。
  - 若存在 `args['voice-sample']`（宿主处理 `my:` 后提供）：
    - 用 `ctx.read(args['voice-sample'])` 读取参考音频；必要时复用工程已有的音频转 WAV helper 保证是 WAV；
    - 校验原始字节 ≤ 5 MiB（超过直接报错，不截断）；
    - 设置 `request.voice_ref = { type: 'base64', data: Buffer.from(bytes).toString('base64') }`；
    - 如 args 有 `reference_text` 则带入；如 args 有 `voice` 且不是 `my:` 可带入，否则不要同时传冲突的本地音色名。
    - 若宿主传入 `my:` 却没有样本，返回明确错误（不应发生，但防御）。
  - 若 `args.voice` 是普通服务端音色名（非 `my:`），可传 `voice`；若是 `my:` 且无样本则报错。
  - 返回处理：
    - 2xx 且 `content-type` 为音频：将二进制写入输出 WAV 文件。
    - 2xx JSON：读取 `audio` base64 解码写入 WAV；校验解码后以 `RIFF` 开头（至少是有效 WAV）。
    - 错误/空音频：报“audio.cpp 未返回音频”。
  - 返回 OpenFilm `RunResult`（遵循现有 provider 的 `files`/`receipt` 结构；用现有 TTS provider 对齐字段）。
- **换音色（`run('sts', args, ctx)`）**：
  - 输入源：`needed(args, 'src')`；使用现有音频处理 helper 转成 WAV 后读取字节，base64 编码；WAV 过大时给出明确上限提示（建议 64 MiB 原始 WAV 上限，常量可调）。
  - 目标音色：
    - 若 `args.voice` 为空 → `options.voice_id = 'default'`。
    - 若 `args.voice` 为 `default` / `manthos` / `chocola` / `fraise` → 使用该值。
    - 若 `args.voice` 以 `my:` 开头或不在枚举内 → 400 类错误，提示 RVC 仅支持服务端已安装音色，不能使用私有参考音频作为目标音色。
  - 请求体：
    ```json
    {
      "model": "<selection.vc>",
      "request": {
        "audio_base64": "<base64 WAV>",
        "options": { "voice_id": "<chosen>" }
      }
    }
    ```
  - 如未来扩展其他 rvc 选项，只允许从显式白名单映射，不转发服务端本地路径参数字段；本迭代至少支持 `voice_id`，如现有 `sts` 参数有明确的变调/音高字段可映射到 `options.semitone_shift`（否则不发明新参数）。
  - 解析 `TaskResult`：取 `audio`，否则取 `named_audio_outputs` 中第一个含 `audio` 的输出；base64 解码写入输出 WAV（`landing('audio/vo', args.out, 'wav')` 或现有 `sts` 输出约定）。缺音频报错。
- **音乐（`run('music', ...)`）与音效（`run('sfx', ...)`）**：
  - 输入：`needed(args, 'prompt')`；输出使用 `landing(verb === 'music' ? 'audio/music' : 'audio/sfx', args.out, 'wav')`（与现有实现对齐）。
  - 根据所选模型的 `family` 构造 `request`（以模型规格为准，不重复传 prompt）：
    - `stable_audio`：
      - `request.text = prompt`；
      - `options`：存在时长且 > 0 时传 `duration_sec`；如 args 有 `negativePrompt`/`seed` 等明确对应参数则传 `negative_prompt`/`seed`；不传未定义字段。
    - `yue2`：
      - `request.options.style = prompt`；
      - 如 args 有歌词参数（若现有 OpenFilm 参数支持）则 `options.lyrics`；
      - 不传 `duration_sec`；不要额外传 `text`（除非规格验证需要，默认只传 style）。
    - `moss_soundeffect`：
      - `request.text = prompt`；
      - `options.duration_sec`（默认由模型决定，不强制写死 10；若有 args.sec 则传并校验 0.1–30；也可让服务端默认）。
    - 其他/未知 family：发送最小合法 `{ text: prompt }`（若 req 需要可选时长且显式提供则放 `options.duration_sec`），展示服务端返回错误，不猜测专有字段。
  - 说明：时长在 OpenFilm 侧来自 `args.sec`（现有 provider 用 `number(args.sec)`），只在模型规格支持的 family 下写入 `options.duration_sec`；对 yue2 忽略/不发送时长，并在 receipt/日志体现未发送，不要静默声称已遵守时长。
  - 解析 `TaskResult` 与 VC 相同，写 WAV；若输出多个 `named_audio_outputs`，本次至少保存主 `audio`/第一个输出，不丢失错误信息；无输出报错。
- **语音转写（`run('asr', args, ctx)`）**：
  - 输入：`needed(args, 'src')`；复用现有 ASR 的 WAV 准备 helper（如 `speechUpload(src, ctx)` 返回 `{ blob, name, size }`），确保上传 WAV。
  - 使用 `FormData`：`model`、`file`（带 WAV 文件名与类型）、若 args 有 `language` 则加 `language`、若 args 有 `prompt` 则加 `prompt`。不要添加 `options` 等无效字段。
  - 解析 JSON `text`（并保留可用的 timing 到 receipt/日志如需要）；按现有 ASR provider 的返回格式返回文本结果。
  - 错误 envelope（含 `server_busy`、`insufficient_memory`）转成可读错误。
- **测试生成**：`models` 与 `ready()` 应可被 `providers/index` / `catalog` 正常读取；不要求 audio.cpp 在测试时真实在线。

#### 3.5.2 `pexels-proxy` provider（`providers/pexels-proxy.mjs`）

- **元数据**：
  - `id: 'pexels-proxy'`
  - `name`：`Pexels Proxy`（中文界面可显示“Pexels 代理”）
  - `verbs: ['image-search', 'video-search']`
  - `models`：镜像现有 Pexels 结构：
    ```js
    { 'image-search': [{ id: 'photos', name: 'Photos' }], 'video-search': [{ id: 'videos', name: 'Videos' }] }
    ```
  - 不设置官方 `env` / 固定 `keysUrl` / `billingUrl`（或设为空/自定义说明），避免误用官方 Pexels Key 环境变量；配置来自新设置卡片。
- **配置读取**：
  - URL 与 Header 名称来自 `studioHome()/pexels-proxy.json`；Header 值通过密钥存储记录读取。
  - 未配置或缺少密钥时 `ready()` 为 false，执行时返回明确配置错误。
- **HTTP 调用**：
  - 统一请求辅助函数拼接 base URL + 路径，设置 Header `{ [headerName]: token }`（只包含这一个认证头，另加 `Accept: application/json`）；使用现有 `call`/`ctx` 网络封装以共享取消和错误处理；不要把 key 放入 query。
  - 搜索：
    - `image-search`：`GET {base}/photos/search`；`query=prompt`；`orientation` 若 args 提供则转发；按 `page` 翻页收集足够命中（`n` 默认 1，取 `n+2` 作为候选，最多向上取整并在页数上限内，如最多 5 页）；不要发送 `per_page`，除非确认服务端 schema 支持。
    - `video-search`：`GET {base}/videos/search`；同样 `query`、`orientation`、`page`。
    - 响应顶层可能为 `{data:...}`；容错读取 `body.data`，并以 `body.results` 作为旧版兼容。
  - 响应规范化（核心函数导出给单测）：
    - 提取 `item = raw?.attributes ?? raw`；允许一部分条目是已扁平结构。
    - 图片 hits：
      - URL 依次尝试 `image.large` → `image.original` → `image.download_link`（若为图片直链）→ `image.medium` → `src.large2x` → `src.original`；缺 URL 丢弃。
      - `page`：`link` / `url` / `page`，否则回退 `https://www.pexels.com/photo/${id}/`（有 id 时）。
      - `credit`：优先 `photographer.name`；否则拼接 `user.first_name + user.last_name` / `user.name`；没有则 `unknown`。文案如 `Photo by {name} on Pexels`。
    - 视频 hits：
      - 文件列表依次取 `video?.video_files` → `video?.files` → `item.video_files`；筛选 `text(file.link) && /mp4/i.test(file.file_type || 'video/mp4')` 且有 width > 0；按 width 距 `1920` 的绝对差排序取最近者（沿用现有 Pexels 的 `CLIP_WIDTH = 1920`）。
      - URL：所选 file 的 `link`；没有合法 mp4 文件时丢弃。
      - `dur`：`item.duration` / `video.duration_seconds` / `item.duration_seconds` 的正数，否则 `null`。
      - `w`/`h`：文件宽高，缺失时回退 item 宽高或 null。
      - `page`：`link` / `url`，否则回退 `https://www.pexels.com/video/${id}/`。
      - `credit`：同图片的作者解析逻辑，文案 `Video by {name} on Pexels`。
    - 用 `foundPictures({ service: 'Pexels Proxy', provider: 'pexels-proxy', args, hits, notes: [] }, ctx)` 和 `foundClips(...)` 返回；`landing('image', args.out, 'jpg')` / `landing('video', args.out, 'mp4')` 与现有 Pexels 保持一致。
- **错误处理**：
  - 非 2xx：读取 `{error}` 或 `{detail}`/`{message}` 得到简短可读原因；401/403 提示认证 Header/值不正确；不要回显 token 或完整请求头。
  - 解析失败/空结果：返回清楚错误或空结果（按 `foundPictures`/`foundClips` 现有行为；搜索无结果不是 500，但不得崩溃）。

### 3.6 前端设置界面

#### 3.6.1 audio.cpp 卡片

- 新组件：`packages/openfilm/studio/ui/src/components/settings/AudioCpp.tsx`。
- 新 Hook/客户端：`packages/openfilm/studio/ui/src/lib/audio-cpp.ts`（类型、fetch 封装、状态刷新）。
- 在 `ModelsSection.tsx` 的服务设置分区渲染卡片（与 ComfyUI 卡片同级，复用 Card、输入框、按钮、错误提示、加载态、DialogIdentity/图标风格；新增 provider mark 按需加入 `provider-marks.ts`）。
- 交互流程：
  1. 卡片显示“服务地址 / URL”输入框，保存/读取模型按钮。
  2. 用户输入 URL（允许 `http://` 与 `https://`，尾斜杠自动规范），点击保存后调用 `PUT /api/providers/audio-cpp`；加载中禁用按钮。
  3. 成功后自动展示模型列表与 5 个下拉选择器；读取失败显示错误且可重试，不清空已输入 URL。
  4. 下拉项只包含各候选分类；每项展示模型 id 及 `family · task` 标签，帮助区分音乐/音效和 TTS/克隆；候选为空时显示引导文字（如“读取模型后将列出可用项”或“该服务未发现此类模型”）。
  5. 选择器：配音(tts)、换音色(vc)、音乐生成(gen)、音效生成(gen)、语音转写(asr)。变更即调用 `PUT /api/providers/audio-cpp/selection`（或统一保存按钮；建议变更即保存并显示保存状态），失败回滚到服务端返回状态并提示。
  6. 展示各槽位就绪状态/缺失提示；不要求服务器在线时也允许保存 URL。
- 文案全部走 i18n（至少中文 + 现有英文资源），不硬编码中文字符串（遵循工程现有 i18n key 模式）。

#### 3.6.2 Pexels 代理卡片

- 新组件：`packages/openfilm/studio/ui/src/components/settings/PexelsProxy.tsx`。
- 新 Hook/客户端：`packages/openfilm/studio/ui/src/lib/pexels-proxy.ts`。
- 在 `ModelsSection.tsx` 的“图片搜索/视频搜索”相关服务区域显示卡片；新增 provider mark/图标如需要。
- 表单字段：
  - 服务地址/URL（默认空；placeholder 可提示部署地址格式，但不预填真实令牌或私有地址）。
  - 验证 Header 名称（初值默认 `X-Auth-Token`，可编辑）。
  - 验证 Header 值（`type="password"`，不显示已保存值；未配置时必填，已配置时 placeholder 显示“已保存（留空保持不变）”；仅显示末 4 位提示）。
  - 保存按钮：`PUT /api/providers/pexels-proxy`，携带 `{url, headerName, headerValue}`（已配置且未改值时传空字符串）；保存后展示服务端返回的连接状态/错误。
  - 测试连接按钮：`POST /api/providers/pexels-proxy/test`，展示成功或失败原因；测试过程不禁用永久，仅加载态。
  - 保存成功后刷新 provider 目录/服务状态（通过响应或上层刷新机制，使“图片搜索/视频搜索”里可选择该 provider/模型）。
- 不提供“读取完整密钥”的入口；不把密钥写进 React state 持久层或 URL；提交后清空输入框为“已保存”状态。

#### 3.6.3 自有密钥 HTTP

- 不新增 UI 字段；保持现有 URL 输入和保存按钮，只更新可能的错误/帮助文案中“必须 https”的表述为止。
- 若当前文案有“仅支持 https”，同步改为“支持 http/https（http 会明文传输密钥，请仅用于可信网络）”，保留安全提示而不阻止保存。

### 3.7 自有密钥校验修改

- 文件：`apps/desktop/src/agent-roster.mjs`。
- `keyAddress()`：
  - 允许 `protocol === 'http:' || protocol === 'https:'` 且主机名非空；
  - 不再检查 localhost/127/::1 白名单；
  - 仍拒绝其他协议、空主机、非法 URL；其余 URL 规范化逻辑保持不变。
- `saveOwnModel()`：
  - 移除仅允许本机 HTTP 的限制；错误消息改为“地址需以 http:// 或 https:// 开头”之类（对应 i18n/英文资源按现有文案方式）。
  - 探测外部模型列表/保存逻辑保持不变；HTTP 地址应能实际保存并触发探测失败/成功的正常路径。
- 测试：`apps/desktop/src/agent-roster.test.mjs`：
  - 更新原先断言 `http://example.com/v1` 被拒的用例为接受；
  - 增加/保留：`https://example.com/v1` 接受、`http://192.168.1.10:11434/v1` 接受、`http://localhost:11434/v1` 接受、`ftp://...` 拒绝、空/非法 URL 拒绝、缺协议拒绝。
  - 如保存函数会触发网络探测，使用现有 mock 方式避免真实网络。
- 搜索并更新任何限定 HTTPS 的注释/文案/文档（`AgentsSection.tsx` 或 i18n 中的帮助文本）；不要放宽请求头/模型名等其他校验。

---

## 4. 实施顺序与文件清单

建议按以下任务顺序实施，每步完成后运行相关单测/类型检查。

### 任务 1：准备与持久化基础设施

- [ ] 阅读 `providers/index.mjs`、`keys.mjs`、`contract.mjs`、`comfyui.mjs` 当前实现，确认：
  - 内建 provider 生命周期与 `refresh()` / `changed()` 语义；
  - 设置卡片如何获得 provider 可用状态并刷新；
  - `keys.mjs` 是否可直接写入 provider key；不够则补最小 helper + 测试；
  - `studioHome()` 与 JSON 配置文件的读写惯例（原子写、容错损坏文件）。
- [ ] 新增/复用通用小工具：URL 规范化（http/https）、模型缓存读写、Header 名称/值校验（模块内导出以便单测）。
- 文件：
  - 修改 `packages/openfilm/studio/server/keys.mjs`（仅在需要时）
  - 可能修改 `packages/openfilm/studio/server/providers/common.mjs`（仅在确有通用价值时；避免过度抽象）
  - 测试：对应 `*.test.mjs`

### 任务 2：audio.cpp 服务端配置与模型 API

- [ ] 新建 `packages/openfilm/studio/server/providers/audio-cpp.mjs`：
  - 配置读写、URL 规范化、`/v1/models` 探测与分类；
  - 导出纯函数：`classifyModels(models, specs?)`、`normalizeUrl()`、`buildCardState()`、`validateSelection()`，便于单元测试。
- [ ] 实现 3 个 HTTP 路由（卡片 GET、URL PUT、selection PUT），挂在 `providersRoute`；确保 `changed()` 被调用。
- [ ] 修改 `providers/index.mjs` 注册 `audio-cpp` provider（KERNEL/内置组装、目录状态与默认模型展示）；
- [ ] 按需修改 `providers/catalog.mjs` 使设置页能发现新 provider/模型元数据（先检查现有逻辑是否需要显式白名单）。
- [ ] 单测（新建 `providers/audio-cpp.test.mjs` 或按项目现有测试组织）：
  - 用 10 模型夹具测试分类与候选；`include_spec` 可用/失败两种路径；
  - URL 保存、尾斜杠、协议校验、模型读取失败时保存 URL；
  - selection 校验、保留有效选择、清空失效选择；
  - 未配置/缺少选择时 `ready()`/models 的正确降级，不崩溃。

### 任务 3：audio.cpp provider 执行

- [ ] 在 `audio-cpp.mjs` 实现 `run(verb, args, ctx)` 的 TTS/VC/音乐/音效/ASR 分支及公共 HTTP/错误解析辅助函数。
- [ ] 对齐现有 `RunResult`/输出落地方式：参考 `providers/elevenlabs.mjs` 等 TTS/ASR provider 与 `plugins/pexels/pexels.mjs` 的 `landing`、`found*` 用法，确保产物路径、`files`/`receipt`/媒体索引可识别。
- [ ] 音频准备复用现有 helper（WAV 转换/上传）；如没有可复用函数，再在模块内实现最小 ffmpeg/已存在工具调用，优先复用不新增依赖。
- [ ] 单测：
  - TTS：请求 JSON 形状（`model`/`input` 顶层、无 `null`）、`voice_ref` base64 仅在样本存在时发送、5 MiB 限制、音频二进制与 JSON base64 两种响应、错误 envelope；
  - VC：`/v1/tasks/run` 嵌套 `audio_base64` + `options.voice_id`；`my:`/未知音色报错；`TaskResult` audio/named_audio_outputs 解析；缺音频报错；
  - music/sfx：`stable_audio`、`yue2`、`moss_soundeffect` 的请求体差异（尤其 yue2 的 `style`、不传 duration）；时长只对支持 family 传出；主/备输出解析；
  - ASR：multipart 只包含 `model`/`file`/可选 `language`/`prompt`，WAV 文件名/类型正确，解析 `{text}`；
  - HTTP 错误/超时/取消不泄漏堆栈和敏感信息。
- 注意：测试不要依赖真实 `172.22.22.222`，用本地 stub server 或可注入 fetch/ctx。

### 任务 4：audio.cpp 设置界面

- [ ] 新建 `packages/openfilm/studio/ui/src/lib/audio-cpp.ts`（类型、`getAudioCpp`/`saveAudioCppUrl`/`saveAudioCppSelection` 等）。
- [ ] 新建 `packages/openfilm/studio/ui/src/components/settings/AudioCpp.tsx`：URL 输入、保存并读取模型、5 个选择器、错误/加载/空状态；选择变更保存；复用现有设置组件样式与对话框规范。
- [ ] 修改 `ModelsSection.tsx` 挂载卡片；按需更新 `provider-marks.ts` 和 `i18n` 中英文 key。
- [ ] 前端测试（按 `studio/ui/src/components/*.test.ts`、`lib/*.test.ts` 现有模式）：
  - 初始未配置、保存加载、模型列表/分类渲染、选择保存、失败回滚/错误展示、密码/URL 不做非法拼接；主要覆盖 Hook 请求与状态，组件如可配 jsdom 则覆盖关键交互。

### 任务 5：自有密钥允许 HTTP

- [ ] 修改 `apps/desktop/src/agent-roster.mjs`（`keyAddress`、`saveOwnModel` 错误文案/注释）。
- [ ] 更新 `apps/desktop/src/agent-roster.test.mjs` 并运行；搜索并更新 UI/i18n 中“HTTPS only”限制文案（只改说明，不增加拦截）。
- [ ] 手动检查 `saveOwnModel` 的探测失败/成功路径：HTTP 非本机地址不再在保存前被拒绝。

### 任务 6：Pexels 代理配置 API 与 provider

- [ ] 新建 `packages/openfilm/studio/server/providers/pexels-proxy.mjs`：
  - 配置读写（URL、Header 名称）、从密钥存储读写 token；
  - GET 卡片、PUT 保存、POST test 探测路由；密钥不回传；
  - provider 定义（verbs/models/ready/run）；
  - 导出规范化函数 `normalizePhotoHit` / `normalizeVideoHit` / `parseProxySearch` 供测试。
- [ ] `providers/index.mjs` 注册 provider 与路由；`changed()` 刷新目录/状态；检查卡片的 provider 选择与现有官方 `pexels` 并存，不覆盖其配置。
- [ ] 单测（`providers/pexels-proxy.test.mjs`）：
  - 配置校验：URL 协议、Header 名 token 语法/CRLF 拒绝、Header 值 CRLF 拒绝；已有密钥时留空保留；首次无值报错；
  - 密钥只存密钥存储，GET 不含 token；`keyHint` 末 4 位；401/403 转可读错误；
  - 探测请求带配置 Header，请求 URL 为 `/photos/search?query=test&page=1`；
  - 用实际嵌套 fixture（图片/视频各一）与 README 扁平 fixture 测试规范化：URL 选择、作者/credit、page、视频 1920 最近 MP4、缺字段跳过、duration 解析、分页调用与上限；
  - `image-search`/`video-search` 的结果通过 `foundPictures`/`foundClips` 返回成功结构；
  - 官方 Pexels provider 的既有测试不回归。

### 任务 7：Pexels 代理设置界面

- [ ] 新建 `packages/openfilm/studio/ui/src/lib/pexels-proxy.ts` 与 `components/settings/PexelsProxy.tsx`；
- [ ] 在 `ModelsSection.tsx` 挂载，位于图片搜索/视频搜索相关服务区；新增图标/ProviderMark（如需要）；更新 i18n（中英文）。
- [ ] 交互：URL / Header 名称 / Header 值（密码框，已保存显示留空提示与末 4 位）、保存、测试连接、状态/错误显示；保存成功后让界面刷新 provider 可用状态。
- [ ] 测试：Hook/表单请求体（首次带值、之后留空保留）、不显示完整密钥、保存/测试失败错误展示、成功状态更新。

### 任务 8：文档与回归验证

- [ ] 更新（如需）用户向/开发向文档中的设置说明；确认 `docs/analysis/audio-cpp-pexels-codebase-analysis.md` 已同步准确接口事实且不含真实令牌。
- [ ] 运行完整测试与类型检查（见下）。
- [ ] 按验收清单在真实服务上完成人工验证（如环境可达），记录结果但不把令牌提交到仓库。

---

## 5. 测试与验证

### 5.1 自动化

- 定向测试：对新增/修改的测试文件先运行（按工程现有脚本/Node test 命令）。
- 全量：根目录运行 `pnpm test`；类型检查运行 `pnpm typecheck`（以根 `package.json` 脚本为准）。
- 测试原则：
  - 不访问真实 audio.cpp/Pexels 代理；所有网络调用用本地 stub、依赖注入或测试 fetch。
  - 夹具使用从公开仓库/fixtures 与用户本地 audio.cpp `/v1/models` 复制的最小型样例；**不得放入真实令牌或私有部署地址作为默认值**。
  - 所有新增纯函数有直接单测；provider 执行路径覆盖成功、非 2xx、空结果、超时/取消关键分支。

### 5.2 人工验收清单

#### audio.cpp

1. 打开“服务”设置，看到 audio.cpp 卡片；填入 `http://172.22.22.222:8080/` 保存后能成功列出模型（至少 10 个中的目标模型与分类正确，`rvc-vc` 出现在换音色候选）。
2. 五个选择器分别选择：配音 `qwen3-custom`（或克隆模型）、换音色 `rvc-vc`、音乐 `song` 或 `music`、音效 `music`、语音转写 `stt`；刷新/重开页面选择保留。
3. 用 Studio 或 `openfilm media get` 分别执行五种请求，确认：
   - TTS 输出 WAV 可播放；带参考样本的克隆能成功或给出可读限制错误（取决于实例模型）；
   - VC 输出 WAV，`my:` 私有声音被拒绝且有明确提示；普通 RVC `voice_id` 成功；
   - 音乐/音效输出可播放 WAV，参数符合所选模型（yue2 不传时长）；
   - ASR 返回正确文本；错误服务地址/未选模型有可读提示。
4. 修改 URL 后重新读取模型，失效旧选择被清空或 UI 明确提示；模型服务不可达时不崩溃。

#### 自有密钥

5. 配置非本机 `http://<lan-host>:<port>/v1` 的自有密钥模型，保存不再被“必须 https”拦截；能正常保存并尝试探测；`https://` 仍正常；`ftp://`/非法地址仍被拒绝。

#### Pexels 代理

6. 在“服务”设置填写代理 URL、Header 名称 `X-Auth-Token`、Header 值（用户提供的令牌，通过界面输入）；保存后连接测试成功。
7. “图片搜索”和“视频搜索”中可选中 Pexels 代理；搜索能返回图片/视频并写入媒体库，credit 与来源页正确；返回的视频选择接近 1080p 的 MP4。
8. 错误令牌或错误 Header 名称给出认证失败提示且不泄漏令牌；不填新值保存时保留已保存密钥；官方 Pexels provider 及其 Key 配置不受影响。

---

## 6. 关键决策与理由

1. **独立 provider 而非扩展官方 Pexels**：代理的认证方式和响应结构与官方 Pexels API 不同，独立 `pexels-proxy` 可避免破坏已有 Key 用户；两者通过设置并存。
2. **audio.cpp 按 verb 分流**：五个能力不是统一端点：TTS 走 `/v1/audio/speech`，VC/音乐/音效走 `/v1/tasks/run`，ASR 走 multipart `/v1/audio/transcriptions`。
3. **RVC 不声明 `clones`**：规格表明 `rvc-vc` 的目标音色由 `voice_id` 或服务端本地模型决定，不支持任意客户端参考音频；错误在入口/执行处显式提示，避免隐性错误。
4. **音乐/音效候选按 `gen` + family/spec 细分**：单看 `task === "gen"` 无法区分 `song` 与 `music`；`include_spec` 可用时优先真实能力，不可用时 family 回退，未知则双列并提示用户确认。
5. **Pexels 代理令牌独立加密保存**：令牌不能落入普通配置 JSON，也不能经 GET/日志泄漏；卡片只给末 4 位提示，符合现有密钥系统设计。
6. **Pexels 适配层做双结构兼容**：实际部署版本返回 `data[].attributes` 嵌套结构，README 存在扁平示例；容错解析可降低代理升级/版本差异风险。
7. **不把真实 URL/令牌写死**：所有外部服务地址和令牌由设置页管理；测试夹具不含生产密钥。

---

## 7. 风险与后续事项

- **长耗时任务**：本地 CPU 的 VC、音乐、音效生成可能远超普通 HTTP 超时；需给足超时并尊重取消信号，避免用户界面永久等待。若服务端支持进度/流式，可作为后续扩展。
- **大文件传输**：`audio_base64` 与 multipart 会膨胀内存；需设置尺寸上限与清晰报错，避免无边界读入。参考音频 5 MiB 是 audio.cpp 明确限制。
- **模型规格版本差异**：`model_specs`/`/v1/models?include_spec=true` 的字段可能随 audio.cpp 升级变化；请求构造应以规格与实际返回为准，未知 family 只发送最小安全字段并把服务端错误透传给用户。
- **Pexels 代理抓取耗时/限流**：代理可能较慢或返回 403/429；探测只发最小 `query=test&page=1`，分页有上限，错误可重试且不阻塞设置保存。
- **纯 HTTP 传输密钥风险**：需求要求放宽到 HTTP；应在 UI/文档保留明文传输风险提示，不改变这一功能能力，也不放松 Header 注入与其他校验。
- **会话/路由测试方式**：需要先确认仓库现有 provider 路由测试结构（可能没有独立 HTTP 测试脚手架），若测试成本高，可把路由 handler 抽成可注入依赖的纯函数做单测，再做最小集成测试。

---

## 8. 完成定义

- 三项需求均有代码实现、对应单测与必要的 UI 文案（中英文）。
- `pnpm test` 与 `pnpm typecheck` 通过（或明确记录环境阻塞项）。
- 按第 5.2 节人工验收（可连接的 audio.cpp 与 Pexels 代理环境）无阻塞性失败。
- 仓库中不新增任何真实令牌/私有地址硬编码；分析文档与实际接口契约一致。
