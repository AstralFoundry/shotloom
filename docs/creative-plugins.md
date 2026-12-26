# 桌面创作插件

## 快速上手

使用 Node.js 24，在仓库根目录安装项目依赖后执行：

```sh
npm run creative:new -- my-tool toolbar
npm run creative:local -- creative-plugins/my-tool
npm run dev
```

第二条命令只打包指定目录，自动注入 SDK、打包并校验完整性。复制终端输出的 `target` 路径，在开发版「插件中心 → 创作工具 → 从文件安装」选择该文件。打开画布顶部的 `my-tool`，输入文字，确认下方实时显示，再关闭面板。停用插件后入口应消失。

| 模板 | 创建命令 | 验收方式 |
| --- | --- | --- |
| `toolbar`（默认） | `npm run creative:new -- my-tool` | 无额外权限，画布顶部打开表单 |
| `node` | `npm run creative:new -- my-note node` | 添加节点，保存备注，重开工程确认内容 |
| `task` | `npm run creative:new -- my-color task` | 右键本地图片调色，提交后关闭面板，检查关联图片 |

名称以小写字母开头，只能包含小写字母、数字和连字符，最多 64 个字符。已有目录不会被覆盖。`task` 从调色示例复制独立源码；替换 `ui/panel.js` 和 `ui/task.js` 即可更换交互与算法。

编辑 `manifest.json` 声明入口和最小权限，页面、脚本及资源放进 `ui/`。可用权限为 `assets.read`、`assets.create`、`project.storage`、`agent.tools`、`native.export`、`models.read`、`models.invoke`。入口路径以 `ui/` 为根。不要手工创建 `ui/sdk.js`，不要放入密钥。发布更新时递增清单 `version`。自定义插件不自动加入内置示例构建或主程序安装包。

## 隔离开发与调试

### 不克隆宿主源码

插件维护者运行 `npm run creative:kit`，在 `dist/creative-kit` 执行 `npm pack`，把生成的 SDK `.tgz` 交给作者（或发布到 npm）。作者仅需 Node.js 24 和该 SDK，在独立目录中运行：

```sh
npm init -y
npm install --save-dev /path/to/shotloom-plugin-sdk-1.1.0.tgz
npm exec -- shotloom-plugin init studio.contact-sheet
npm exec -- shotloom-plugin check studio.contact-sheet/manifest.json
npm exec -- shotloom-plugin pack studio.contact-sheet/manifest.json
```

`check` 使用与宿主相同的包校验，并检查 SDK 是否认识所有必需能力。`pack` 注入 SDK，输出 `.slc`，不要在 `ui/` 手工放入 `sdk.js`。模板随附类型声明。把 `.slc` 导入「插件中心 → 创作工具 → 从文件安装」。调试正式版时，从终端以 `SHOTLOOM_PLUGIN_DEBUG=1` 启动 App 可在「视图」菜单开启开发者工具；选择插件 frame 查看控制台。此开关不放宽插件沙箱。

### 仓库开发模式

在已完成开发环境准备的仓库执行 `npm run creative:watch -- creative-plugins/my-tool`。该命令启动独立开发窗口，插件与工程数据位于 `tmp/creative-dev/watch-*`。仅对可信本地代码使用，开发预览自动加载插件，不弹安装确认。修改插件目录或 SDK 后自动重建并刷新注册表，无需升级版本。节点会重新挂载，工具面板需要重新打开。构建失败时保留上次成功的包。终端输出包摘要和错误；在开发者工具选择 `shotloom-plugin://` 对应的 frame 查看插件日志。

若 `connect()` 一直等待，请确认页面通过宿主加载而不是直接打开 HTML。自测脚手架运行 `node --test tests/creative-scaffold.test.mjs`。

## 构建仓库示例

开发环境运行 `npm run creative:dev`，再运行 `npm run dev`。命令在 `tmp/creative-dev` 生成独立的插件包目录。桌面端在“插件中心 → 创作工具 → 从文件安装”选择 `.slc`，确认名称、权限、版本和来源。已安装的插件可离线使用。厂商插件仍使用原来的入口。

## 开发节点

`contributes.nodes` 中的节点默认不授权 Agent 操作。需要授权时声明 `agentTools: ["rename"]`，每个方法都必须已在 `agent.tools` 注册。旧版 `entries.node` 仍可使用插件声明的全部操作。

清单可用 `canvasNodeTypes` 为内核已有画布节点类型提供运行界面，例如 `["clipStudio"]`。宿主按这个声明查找插件，不再维护插件 ID 名单；申请 `entries.layout` 和 `entries.styles` 的插件必须包含至少一个有效绑定。新的通用节点不需要该字段，直接在 `contributes.nodes` 中声明即可。

单个插件可在 `contributes.nodes` 声明多个画布节点。`id` 在插件内部唯一，工程按插件 ID 和节点 ID 恢复，不要在更新时修改已有 ID。`entries.node` 是可选的旧版默认入口。

```json
{
  "entries": {},
  "contributes": {
    "nodes": [
      { "id": "note", "title": "便签", "entry": "note.html", "width": 360, "height": 240 },
      { "id": "board", "title": "看板", "entry": "board.html", "width": 720, "height": 480 }
    ]
  }
}
```

在 `manifest.json` 声明 `"icon": "icon.svg"` 或 `"icon": "icon.png"`，图标放在清单同级目录，不超过 32 KiB。打包时自动嵌入插件、npm 元数据和在线目录。缺少图标时显示通用图标。

参考 `creative-plugins/layers`。清单的 `id` 是稳定标识，`version` 是包版本，`api` 是宿主协议版本，`schema` 是项目数据结构版本。不要因为修复布局而修改 `schema`。当前不支持跨结构版本自动转换，编辑前应先恢复兼容版本。

`sdk: 1` 会在打包时将 `creative-plugins/sdk/index.js` 复制为入口旁的 `sdk.js`。节点入口使用外部模块脚本，不能依赖内联脚本或远程 CDN。

```js
import { connect } from './sdk.js';
const sdk = await connect();
const { state, revision } = await sdk.project.load();
const inputs = await sdk.assets.inputs();
const nextRevision = await sdk.project.save({ ...state, selected: inputs[0]?.id ?? null }, revision);
```

`project.storage` 用于当前节点的 JSON 状态。串行保存，每次使用上一次成功返回的版本；遇到冲突重新读取，不要覆盖其他编辑。`assets.read` 返回已连接的内嵌图片，可用 `sdk.assets.onChange` 订阅输入变化。`assets.create` 允许 `sdk.assets.publish(canvas.toDataURL())` 发布 PNG，成功返回画布节点 ID。不要把图片字节写进工程状态。

## 自定义工具条

工具条入口可选 `shortcut: "Mod+Alt+K"`，最后一位为大写英文字母。Mod 为 Command 或 Ctrl，按物理键位匹配。仅已挂载的画布工具和当前选中节点的工具响应。输入文字、长按重复、弹窗或菜单可见时不触发。多个可用工具绑定同一快捷键时均不触发，仍可点击工具按钮。

参考 `creative-plugins/color/manifest.json`，纯工具条插件可设置 `entries: {}`，在 `contributes.toolbar` 声明 `target`（image、video、audio）、`title`、`entry` 和可选 `icon`，资源路径相对插件包根目录。使用 `sdk: 1` 时入口可导入 `./sdk.js`。`sdk.assets.inputs()` 返回当前本地素材的 `bytes`、`mime` 和名称，不提供本地路径。`sdk.ui.theme` 提供主题，`sdk.assets.publish()` 可输出 PNG 到新节点，`sdk.ui.close()` 关闭面板。

节点的插件工具条入口默认显示，并与内置工具一样出现在「编辑工具栏」中，可收起、重新添加和调整顺序；收起后仍可从节点工具条的「更多」菜单打开。

`target: "canvas"` 在画布顶部显示入口。`surface` 可选 `modal`（默认）、`left`、`right` 或 `workspace`，分别打开弹窗、左右抽屉或全屏面板；弹窗可在贡献上声明可选 `width`、`height`（像素）调整尺寸。顶部工具读取当前选中的本地素材，无素材时返回空数组。切换所选节点或停用插件会关闭面板。

## 通用 SDK 扩展

### 能力协商

```json
{
  "api": 2,
  "capabilities": {
    "required": ["tasks.start", "tasks.receipt"],
    "optional": ["tasks.section"]
  }
}
```

`api: 2` 用于强依赖新契约的包：不识别 API 2 的宿主不会安装它；支持 API 2 的宿主会在安装前检查必需能力、对应权限和任务入口。只想使用可选能力的插件可保留 `api: 1`。声明本身不会授权；使用前检查 `sdk.capabilities.has(name)`，用 `list()` 查看当前会话实际开放的能力（旧宿主返回空列表）。节点、面板、任务页的能力范围见 `shared/creativeCapabilities.ts`；可用的模型和连接仍应通过 `sdk.models.list()` 查询。SDK 调用失败时 `error.code` 可用于区分 `PERMISSION_DENIED`、`UNSUPPORTED`、`SESSION_UNAVAILABLE`、`OPERATION_FAILED`、`REQUEST_TIMEOUT`。

### 多选素材与结果回执

画布顶部工具可用 `assets.selection()` 读取用户多选的本地媒体，不接受插件传入任意节点 ID。由顶部入口启动的任务使用提交时捕获的授权节点集合；读取时跳过已删除或丢失引用的素材，不跟随之后的用户选择。`assets.inputs()` 保持原先上下文行为。

任务上下文支持 `tasks.receipt` 时，`await task.complete*()` 成功返回 `{ taskId, output?, group? }`，意味着媒体已保存且节点已在当前工程注册；失败则会抛错。旧宿主仍使用发送即返回的旧协议，不应将其视为成功回执。单个媒体结果也能回填到任务占位分组。`section.failureLabel` 可定制失败标题，宿主默认使用「任务失败」。

节点或面板可以调用 `await sdk.assets.publishGroup('结果', [imageBlob, audioBlob])`，回执包含 `sectionId` 和 `nodeIds`。后台任务使用 `await task.completeGroup('结果', items)`，通过 `sdk.tasks.list()` 的 `group` 获取回执。整组数据 URL 合计上限 128 MiB。全部文件保存后才创建画布分组；写入失败时，已经写入磁盘的文件可能仍保留。

图层结果使用 `await sdk.assets.publishLayers('拆层结果', layers)`：每项为 `{ dataUrl, name, zIndex, description? }` 的整图 PNG，按 `zIndex` 从低到高归档为一个画布分组，并保留图层名称、坐标等 `imageLayer` 元数据。任务页对应 `await task.completeLayers('拆层结果', layers)`。整组数据 URL 同样受 128 MiB 上限约束，写入失败时保留已落盘文件。

### 模型调用

申请 `models.read` 可读取当前可用的拆分规划与生图/拆层模型；申请 `models.invoke` 才能发起调用。模型能力由已启用的厂商插件和连接提供，密钥只在宿主使用。调用把当前节点图片作为参考图，不自动创建画布节点，也不修改工程；成功返回 data URL，可能产生模型费用。

| 能力 | 所需权限 | 接口 |
|---|---|---|
| 读取模型目录 | `models.read` | `sdk.models.list()`，返回 `planners`、`images` 和 `layers` |
| 规划或生图 | `models.invoke` | `sdk.models.text({ model, prompt })`、`sdk.models.image({ model, prompt })`；可传 `parameters` 和 `requestId` |
| 原生拆层模型 | `models.invoke` | `sdk.models.layerDecompose({ key, connectionId, prompt? })`，来自 `list().layers` |
| 取消调用 | `models.invoke` | `sdk.models.cancel(requestId)` |

`models.text` 返回 `{ text }`；`models.image` 与 `models.layerDecompose` 返回 `{ files: [{ dataUrl, mime, name, metadata? }] }`。原生拆层结果的 `metadata.layer` 保留模型返回的名称、层级和坐标；缺失的字段不会推测。调用取消或页面/工程失效时，宿主中止进行中的请求。

参考 `creative-plugins/color`。在 `contributes.contextMenu` 声明右键入口，字段与工具条相同，目标为 `image`、`video` 或 `audio`。可仅注册右键菜单，或与工具条共用同一 HTML。

`assets.create` 允许 `await sdk.assets.publish(blobOrDataUrl)` 创建新素材并返回 `{ nodeId }`。支持 PNG、JPEG、WebP、WAV、MP3、Ogg 音频、WebM 音视频和 MP4 视频。编码后的完整 data URL 上限 128 MiB；宿主校验格式标识，不做转码。

### 节点存储、素材与原生导出

节点和工具条页面通过通用 SDK 使用宿主能力，宿主不需要为每个插件单独编写接口：

| 能力 | 所需权限 | 接口 |
|---|---|---|
| 节点键值存储 | `project.storage` | `sdk.storage.get(key)`、`set(key, value)`、`delete(key)`，值按 JSON 持久化 |
| 读取素材 | `assets.read` | `sdk.media.listIncoming()`、`sdk.media.read(candidate)`，返回字节，不暴露本地路径 |
| 写入素材 | `assets.create` | `sdk.media.fetch(url)` 下载到工程、`sdk.media.saveFile(filename, bytes)` 保存输出文件 |
| 原生导出 | `native.export` | `sdk.nativeExport.start(settings)` 取得任务，`write(jobId, 'frame' \| 'audio', bytes, position)`，`finish(jobId)` 返回真实文件回执，`cancel(jobId)` |

每次调用都会重新校验插件权限、当前工程和会话；切换工程、移除节点或停用插件后，旧会话的调用会被拒绝。剪辑插件接入的存储、素材和原生导出都走这组能力，旧宿主没有该通道时退回旧的专用端口。

`sdk.ui.form(root, fields, onChange)` 在插件页面中生成有标签的控件，支持 `text`、`number`、`range`、`checkbox`、`select`。每项需要唯一 `name`，下拉项使用 `options: [{ label, value }]`。

```js
const form = sdk.ui.form(document.querySelector('form'), [
  { name: 'brightness', label: '亮度', type: 'range', min: 0, max: 200, value: 100, unit: '%' },
], preview);
preview(form.read());
```

声明 `entries.task: "task.html"` 并申请 `assets.create` 后，面板或节点调用 `const id = await sdk.tasks.start(input)`。输入通过结构化克隆传递，任务页不直接读取工程。任务页的外部模块使用：

```js
import { connect } from './sdk.js';
const { task, models, assets, storage } = await connect();
try {
  task.progress(0.1);
  await task.complete(await render(task.input));
} catch (error) { task.fail(error); }
```

任务页同样可以使用 `models` 调用模型，使用 `assets.inputs()` 读取任务来源图片，或用 `storage.get/set/delete` 按 `task.id` 保存规划等可重放的中间状态；长耗时拆层结果通过 `task.completeLayers(title, layers)` 一次归档。模型调用需要清单声明 `models.read`/`models.invoke`，`assets.inputs` 需要 `assets.read`，`storage` 需要 `project.storage`。宿主同时处理旧版进度/完成消息和页面发起的请求，取消任务时中止进行中的模型调用。

`render` 由插件实现，返回单个 Blob 或 data URL。长耗时任务可以用 `task.completeGroup` 或 `task.completeLayers` 一次发布多个结果。`sdk.tasks.list()` 查询当前工程、插件版本、节点的任务，返回 `id`、`status`、`progress` 和可选的 `output`（节点 ID）或 `error`。`sdk.tasks.cancel(id)` 仅能取消 `running`，进入 `saving` 后不可撤回。

任务输入可以带 `section: { title, label? }`。宿主会在任务启动时先在画布上创建自动布局分组并显示 `label` 加载状态（默认「任务运行中」），`completeGroup` 或 `completeLayers` 发布结果时直接填入该分组并清除加载状态；任务失败时在同一分组内显示失败信息，取消时移除占位分组。`section` 随任务输入保存，恢复任务时会复用原分组；原分组已被删除时会重新创建。

关闭面板不影响运行。切换工程、移除源节点、停用或更换插件会终止运行中的任务。每个窗口最多同时处理 8 个任务，运行超时 30 分钟，结束记录留存 5 分钟。

运行中的任务输入保存在本机 IndexedDB，不要传入密钥。关闭窗口或崩溃后，重新打开相同目录和 ID 的工程画布，且相同摘要的插件已启用时，宿主以原 `task.id` 和输入重新执行可重试的任务，进度从零开始。`task.attempt` 首次为 0，最多自动恢复 3 次。在后台任务中的模型调用发出前，宿主先持久化阻止自动重放的标记；如果该任务中断，保留失败提示并要求用户确认后手动重跑，不假定上游没收到请求。它不会查询或接管原来的远端任务。插件仍需为其它不可逆操作自行去重。记录超过 7 天后在下次扫描时清理。取消、失败或进入保存阶段会移除记录；保存中断不会自动重试，以免重复创建素材。

### 工作区桥接协议

场景工作区类插件（如 3D 导演台）在 `manifest.json` 声明 `workspaceBridge`，宿主按清单中的前缀与消息后缀收发状态、截图和提示词回写。宿主不再写死插件消息名；没有声明的旧插件仍使用导演台的兼容默认协议。

```json
"workspaceBridge": {
  "prefix": "shotloom:previs",
  "messages": {
    "session": "init", "state": "scene", "images": "images", "ready": "ready",
    "stateChanged": "scene-changed", "captures": "captures", "addCanvas": "add-canvas",
    "addPrompt": "add-prompt", "flush": "flush", "close": "close", "error": "error",
    "result": "result", "agentFrame": "agent-frame", "agentFrameResult": "agent-frame-result",
    "card": "card", "cardReady": "card-ready"
  }
}
```

消息类型为 `<prefix>-<messages 中的后缀>`，所有消息必须来自当前插件窗口，操作回执通过 `result` 返回。`state` / `stateChanged` 携带节点保存的场景文档，`captures` 与 `addCanvas` 携带真实导出的媒体，`addPrompt` 创建提示词节点。清单校验要求 16 个消息名齐全、前缀带命名空间分隔符且后缀不重复。桥接层在 [creativeWorkspaceBridge.ts](../renderer/src/app/adapters/creativeWorkspaceBridge.ts) 中统一负责来源校验与投递。

### Agent 工具目录

需要向对话提供专属工具的插件，在 `manifest.json` 声明 `entries.agentTools: "agent-tools.json"` 并申请 `agent.tools` 权限。宿主只负责对话与节点的绑定、节点状态冲突检查、画布历史和工具可见性；工具的行为、参数和描述由插件实现。内置剪辑与导演台也使用这份目录，因此工具实现随插件包发布，不留在宿主代码里。

```json
{
  "tools": [{
    "id": "previs_scene_read",
    "agent": "director-primary",
    "method": "previs_scene_read",
    "transport": "page",
    "title": "读取世界场景",
    "description": "读取当前世界引擎节点的真实场景、revision、对象和镜头 ID。",
    "inputSchema": { "type": "object", "properties": {} },
    "effect": "read",
    "nodeType": "threeDDirector",
    "stripBinaryPayloads": true,
    "state": { "path": "directorData.scene", "historyLabel": "agent.role.director" }
  }]
}
```

`agent` 对应绑定的 Agent，`transport` 为 `page`（独立工具页）或 `session`（当前打开的工作区窗口）。`session` 工具只在绑定的工作区已挂载时可用，执行时由插件页面通过 MessagePort 回复结果。宿主只向插件暴露该工具 `capabilities` 列表内的通用能力，例如 `node.capture`、`node.export`、`media.candidates`、`media.payload` 和 `media.frame`；插件通过 `{ type: "host-call", id, method, args }` 调用，宿主以 `{ type: "host-result", id, ok, result | error }` 返回。插件调用结束后回复 `{ ok: true, result, state? }`。

`page` 工具可以声明 `state.path`，宿主在调用前读取该节点路径并交给插件，返回顶层 `state` 时再检查路径是否仍为同一版本，然后写回、记录一次画布历史。路径已被其他操作修改时返回 `state.conflictCode`（默认 `AGENT_STATE_CONFLICT`）。`readOnlyWhen: { input, equals }` 让 `project_write` 工具在特定输入下按只读执行；`locked` 工具在通过 `unlocksTools` 工具拿到解锁列表后对本会话开放，`unlockedTools` 字段不会返回给模型。清单打包与加载都会校验目录结构。

参考 `creative-plugins/director/ui/agent-tools.json`（页面工具）和 `creative-plugins/editor/ui/agent-tools.json`（工作区工具，由 `scripts/prepare-openreel-agent.mjs` 从 OpenReel 工具注册表生成）。

### Agent 宠物

内置动画宠物形象不随主程序发行。`creative-plugins/pets` 通过清单的 `agentPets` 字段声明 `pets` 目录（`id`、`name`、封面 `poster` 和 `idle`/`thinking`/`working`/`completed` 四段 WebM 的插件内相对路径），并把媒体文件放在插件包内。宿主只从已启用的 `shotloom.pets` 插件读取形象，通过 `shotloom-plugin://<digest>/...` 提供封面与动画；插件未安装或停用时设置页提示到插件中心安装。打包与加载都会校验目录结构、路径和对应媒体资源，用户仍可另外导入 ZIP 自定义形象。

## 剪辑与导演台布局

这两个原生适配器使用插件包的 `entries.layout` 和 `entries.styles`。`layout.json` 中的 `$states` 定义各组件实例独立的临时状态：`initial` 为初值，`events` 将事件映射到目标状态或按当前状态查找目标。修改默认视图、切换规则、模板排列和样式后重新打包插件即可，不会改变工程数据格式。

模板通过 `$控件名.属性` 引用宿主绑定，不执行脚本。新增宿主操作仍需扩展适配器。普通新插件使用上述 SDK 和独立 HTML 入口，无需接入原生布局。

## 独立发布

独立发布指**不重新构建或升级兼容的 App，就能安装或更新插件**，不代表插件能给旧 App 添加宿主接口。构建时注入的 `sdk.js` 是客户端，不会替旧 App 实现消息处理。插件界面、提示词、流程编排和结果处理应随插件包更新；授权素材读写、模型调用和画布任务等宿主能力通过公开 SDK 使用。

以图层工作台为例：从 `2.1.0` 起，插件使用创作 API 2，并将 `tasks.section` 和 `tasks.receipt` 声明为必需能力。用户确认「开始拆分」后，宿主先显示画布占位；任务页通过 `assets.inputs()` 读取来源图，通过 `task.completeLayers()` 将结果写回原分组并等待保存回执。不支持 API 2 的桌面版不能安装此版本。

从 `2.1.1` 起，原生拆层和回退模式都先让用户选定的视觉规划模型分析原图。原生拆层接收整份图层规划；回退模式按同一份规划逐层处理。视觉规划失败时不发起拆层或生图请求。

从 `2.1.2` 起，支持 `tasks.imageOutputs` 的宿主在规划完成后按顺序为任务保留输出节点。任务可用 `reserveImageOutputs(titles)` 预建占位，然后用 `writeLayer(index, layer)` 原位回填、用 `failImageOutput(index, error)` 标记单项失败，最后用 `finishImageOutputs()` 获取已完成节点的回执。原生拆层仍用 `completeLayers()` 批量回填，宿主按实际数量调整占位。旧宿主不提供该能力时，插件保持分区占位和整批归档流程。从 `2.1.6` 起，`reserveImageOutputs(titles, prompts)` 可同时为每张占位写入提示词；占位是普通图片节点，失败时错误写入节点本身，补全提示词后可直接重试生成。

独立更新验收：固定一个受支持的正式版 App，不重编译宿主，只导入新版 `.slc`，从图片工具栏启动拆层并核对任务结束后的画布结果。仅通过 `creative:watch` 或当前分支的冒烟测试，不能证明已经安装的旧版 App 可用。

清单可通过 `"shotloom": ">=0.9.2 <1.0.0"` 声明宿主版本范围。安装、启动恢复与回退都会检查该范围。不兼容的更新不会覆盖当前版本；启动时如当前包不兼容，会尝试读取兼容的上一版。未声明范围的旧插件按原有 API 版本规则处理。

第三方发布使用自己的 npm 作用域。例如 `studio.notes` 对应 `@studio/shotloom-creative-notes`。清单 ID 的两段均使用小写字母开头，后续允许小写字母、数字和连字符，每段最多 64 字符。npm 包需要包含关键词 `shotloom-creative`，市场按此关键词分页发现插件，核对作用域和 ID 后再展示。索引更新前可以从文件安装。

官方插件统一使用 npm 分发。先按下方命令生成 `.slc`，然后运行 `npm run plugins:npm`。命令将 `dist/creative` 下的创作插件和仓库厂商包分别打成 `.tgz`，输出在新的 `dist/npm-plugins/release-*` 目录，不自动上传。检查文件清单和版本后，逐包执行 `npm publish <归档路径> --access public --registry=https://registry.npmjs.org/`。已发布的版本无需重复上传。

创作包名为 `@shotloom/shotloom-creative-<名称>`，只包含 npm 元数据和 `plugin.slc`。目前桌面端仍通过「从文件安装」导入解包后的 `plugin.slc`，不运行 npm 安装脚本。厂商包保持原有 npm 安装方式。仅本地演练可指定开发包目录：`npm run plugins:npm -- tmp/creative-dev/packages-实际后缀`，不要上传演练产物。

无需生成密钥。新格式 SLC2 校验索引和资源内容，但不认证发布者。旧版 SLC1 可读取；旧客户端需要升级才能安装 SLC2。每次发布使用新的版本号或空输出目录。

```sh
npm run prepare:openreel
npm run prepare:previs-world
npm run creative:pack -- creative-plugins/editor/manifest.json --auto
npm run creative:pack -- creative-plugins/director/manifest.json --auto
npm run creative:pack -- creative-plugins/layers/manifest.json creative-plugins/layers/ui
npm run creative:pack -- creative-plugins/color/manifest.json creative-plugins/color/ui
npm run creative:pack -- creative-plugins/pets/manifest.json creative-plugins/pets/ui
npm run creative:catalog
npm run creative:smoke
```

验证包默认输出到 `dist/creative`。冒烟测试需要 `ffmpeg` 或 `FFMPEG_PATH`。主程序不自动发布插件。先在干净用户目录手动安装插件包并核对旧工程，再投放精简版宿主。

每个插件仅保留一个待发布版本。将 `.slc` 上传至同一 HTTPS 目录后最后上传 `catalog.bin`。通过构建变量 `SHOTLOOM_CREATIVE_CATALOG` 提供目录文件的完整 HTTPS 地址，不支持重定向。只在用户点击“获取在线目录”时联网，新目录使用 SHA-512 校验和，旧目录需重新生成。

升级前备份工程。插件中心的回退仅切换插件文件，不回滚用户工程；卸载会移除本机插件和上一版本，不会移除画布节点。恢复时选择原插件的兼容版本。
