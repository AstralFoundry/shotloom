# Shotloom 代码结构导航

这份文档回答三个问题：一个功能落在哪一层、一次请求怎么穿过各层、要改东西从哪里下手。它不重复规则本身——必须遵守的工程约定在 [engineering.md](./engineering.md)，Agent 的行为规则在仓库根目录的 `AGENTS.md`。

读完这一页，建议按文末的「第一次读代码的顺序」打开对应文件。

## 先记住三件事

1. **工程只有一份领域状态。** `renderer/src/store/` 里的 `projectStore` 是当前工程的唯一真相；界面状态（路由、侧栏、浮层）才放进 `app/store/` 的 zustand store。不要再引入第三种状态引擎。
2. **渲染进程不直接碰 Node / Electron。** preload 只暴露 `window.shotloomDesktop`，`renderer/src/desktop/*` 是它的薄封装；日常业务只调用 `services/desktopApi.ts` 这一个门面，它把命令转发给主进程的 `electron/ipc/commands`。只有 Harness 集成这类需要直接控制 Host 的模块会显式使用 `desktop/core` 的 `invoke`。Web 预览时同一门面换成浏览器替身。
3. **厂商差异在插件里。** 模型请求格式、画布工具属于 `plugin-packages/`；剪辑、世界引擎、图层工作台等创作工具属于 `creative-plugins/`。宿主代码里不写某一家厂商的分支。

几个容易混淆的命名：

- `store/` 是领域状态，`app/store/` 是界面状态（zustand）；二者不是同一层的两个目录。
- `services/` 编排有副作用的用例，`domain/` 只放可独立测试的规则和类型。
- `agent/` 是产品侧的 Agent **定义与工具**；真正跑模型循环、管会话的是 `harness/host` 的官方运行时。
- `shared/` 放跨 renderer / electron / scripts 的纯契约，不是共享 UI 组件目录；通用组件在 `app/components/`。
- `app/views/` 是路由页面，`app/adapters/` 是为这些页面准备数据与控制器的接线层，不是 HTTP API 层。

## 仓库顶层

| 路径 | 是什么 | 什么时候看 |
| --- | --- | --- |
| `renderer/src/` | 工作台前端的全部源码：React 界面 + 领域逻辑 + Agent 工具定义 | 大部分界面和业务改动 |
| `renderer/styles/` | 按界面区域拆分的 CSS；`main.tsx` 的导入顺序就是层叠顺序 | 改样式、设计令牌 |
| `renderer/public/` | 静态资源与**生成产物**（例如 `harness/`） | 一般不改，改生成脚本 |
| `electron/` | 桌面主进程：窗口、IPC、SQLite、文件、模型网关、插件运行时、导出 | 原生能力与数据落盘 |
| `harness/host/` | 独立 npm 包装配的官方 DeepSeek Harness Host（服务端会话 + 嵌入的客户端 UI） | Agent 运行时、聊天面板 |
| `shared/` | renderer / electron / scripts 共用的纯契约：插件能力、图标、i18n、迁移校验 | 前后端共用的类型与校验 |
| `creative-plugins/` | 创作插件（color、layers、pets）、独立引擎（editor = OpenReel、director = 世界引擎）、SDK | 插件开发与引擎桥接 |
| `plugin-packages/` | 厂商模型插件包：`defaults/` 与按需安装的 `vendor.starrouter/`；每包有 `manifest.json`、`package.json`、可选 `runtime/` | 模型/协议/画布工具接入 |
| `scripts/` | 资源准备（`prepare-*`）、构建打包、代码/清单生成、分层与契约检查（`verify-*`） | 改构建流程、查门禁 |
| `tests/` | `node:test` 测试；公共装配在 `tests/helpers/` | 改行为前先看有没有对应契约测试 |
| `docs/` | 工程约定、插件协议、画布套件等专题文档 | 见各文件开头 |
| `dist/`、`output/`、`tmp/`、`vendor/` | 构建/调试产物和本地依赖副本，不是业务代码入口 | 不要在这里改代码 |

各专题的权威文档：插件协议 [provider-plugins.md](./provider-plugins.md)、插件作者指南 [plugin-development.md](./plugin-development.md)、创作插件 [creative-plugins.md](./creative-plugins.md)、画布套件 [canvas-suite.md](./canvas-suite.md)。

## 渲染进程的分层

```
main.tsx
  └─ app/ReactWorkbench.tsx          组装整个应用：订阅领域状态、加载全局数据、按路由渲染页面
       ├─ app/views/*                  页面级组件（创建、任务、素材、技能、插件、设置…）
       ├─ app/canvas/*                 画布界面：WorkflowCanvas、节点组件、节点工具条
       ├─ app/editor/*                 剪辑工作台（挂载 OpenReel 运行时）
       ├─ app/agent-chat/*             Agent 聊天面板与宠物
       ├─ app/agent-session/*         挂载官方 Harness 客户端、产品工具桥
       └─ app/adapters/*               视图数据与控制器：把 store/service 接到页面

被上面引用的下层：
  services/      用例编排：调 store、调桌面桥、调插件、解析模型响应
  store/         领域与持久状态（domainReactivity）；projectStore 是根
  agent/         Agent 定义白名单、工具注册/执行、prompt / contract / skill 内容
  domain/        纯领域规则与类型（图、生成契约、Provider 适配器、任务、快照策略…）
  utils/         无状态的共享工具函数
  config/        生成/静态配置        i18n/  多语言    desktop/  preload 桥的薄封装
```

| 层 | 放什么 | 不要放什么 |
| --- | --- | --- |
| `app/` | React 组件、DOM 交互、界面 store（zustand）、`*-adapters` | 直接写数据库/文件；绕过 `desktopApi` 调原生 |
| `services/` | 跨功能用例、IO 编排、响应解析、桥接官方 Harness | React、DOM、zustand |
| `store/` | 领域状态与读写它的纯函数闭包：project / task / asset / settings / history | UI 状态（唯一例外 `notificationStore.ts`，它必须能被数据层触发） |
| `domain/` | 可独立测试的规则、类型、纯算式：生成参数编译、节点契约、Provider 适配器 | 状态、React、随机 IO |
| `utils/`、`config/`、`i18n/` | 纯函数、静态配置、词典 | 状态与向后依赖 |
| `desktop/` | `window.shotloomDesktop` 的调用、通道/事件/窗口/对话框的薄封装 | 业务语义 |

依赖只能按 `scripts/verify-module-discipline.mjs` 里的 `LAYERS` 白名单走（例如 `store` 可以依赖 `domain`，`domain` 不能依赖 `store`/`app`）。粗方向是 `app → 业务层 → domain/utils`；完整白名单以脚本为准，`npm run check:layers` 会验证。

### 两种状态，别混用

- **领域状态**：`renderer/src/store/domainReactivity.ts` 的 `reactive()` 对象就地修改，改动合并成一次 revision 通知；`ReactWorkbench` 用 `useSyncExternalStore(subscribeDomain, getDomainRevision)` 订阅，整棵树重算视图数据。数据量最大的是画布，所以这里不用不可变快照。
- **界面状态**：只在 `app/store/` 用 zustand，例如 `appStore.ts`（路由、侧栏、当前工程摘要）、`overlayStore.ts`（媒体浮层）。`store/notificationStore.ts` 是唯一登记在数据层的界面状态例外。

几个会反复遇到的 store：

| 模块 | 职责 |
| --- | --- |
| `store/projectStore.ts` | 当前工程的装载、切换、自动保存队列、会话恢复、最近工程；`store.project` 里的 `nodes`、`edges`、`tasks` 就是工程数据 |
| `store/nodeStore.ts` | 增删选节点、读取选中节点、生成节点的默认配置 |
| `store/taskStore.ts` | 生成任务的生命周期：`runNode`、取消、重试、恢复轮询、写回结果 |
| `store/canvasHistoryStore.ts`、`canvasGraphStore.ts`、`canvasEdgeStore.ts` | 画布撤销/重做、边与连接校验、节点的图级操作 |
| `store/settingsStore.ts` | 应用设置与模型连接凭据状态（持久化走主进程 SQLite） |
| `store/assetStore.ts`、`localAssetLibraryStore.ts` | 项目素材与全局素材库 |
| `store/skillsStore.ts`、`recipesStore.ts` | 全局 Skill 与模板 |
| `store/productionPlanStore.ts`、`agentBatchStore.ts` | 制作计划、Agent 批量任务 |

**写入路径**：任何对 `store.project` 的修改，最后都调用 `touchProject()`；它把改动合并后交给 `LatestSaveQueue`，定时调用 `desktopApi.project.save()` → IPC `project_save` → `electron/core/projectStorage.ts` 写 SQLite。不要自己另开一个保存定时器，也不要绕过队列直接写盘。

## 启动时发生什么

1. `renderer/index.html` 加载 `renderer/src/main.tsx`：导入全部样式，包上 `AntdProvider`，渲染 `ReactWorkbench`。
2. `app/ReactWorkbench.tsx` 是组装根：挂载主题、注册窗口关闭守卫、启动 Harness 集成，`loadAppSettings` / `loadGlobalSkills` / `loadGlobalRecipes` / `loadRecentProjects` / `initializeResourceLibraries`，然后 `loadBoundWindowProject`，并每 5 秒 `resumeRemoteTasks()` 恢复未完成的远程任务。领域 revision 变化时它重算 `canvasViewData()` 等视图数据，按路由渲染 `app/views/*`。
3. `app/AppShell.tsx` 提供顶栏、侧栏与内容区；当前路由存在 zustand 的 `app/store/appStore.ts`。
4. 桌面端由 `electron/main.ts` 启动：注册自定义协议与窗口、导入所有 `electron/ipc/commands/*.ts`（导入即执行 `defineCommand(...)` 注册通道）、恢复上次窗口工程。`electron/preload.ts` 只暴露 `window.shotloomDesktop` 一个对象。
5. `renderer/src/desktop/*` 是 preload 的薄封装（`invoke` / `listen` / `Channel` / 窗口与对话框），业务层默认只认 `services/desktopApi.ts`。桌面实现由 `services/electronApi.ts` 的 `createElectronApi` 提供；浏览器预览由 `desktopApi.ts` 里的 `createBrowserFallback`（配合 `browserFileStorage`、`browserProviderPlugins`）用 localStorage 等价模拟。

## 四条主要链路

### 1. 画布：组件 → 控制器 → store

- 页面入口是 `app/views/CreationView.tsx`，画布宿主是 `app/canvas/WorkflowCanvas.tsx`（React Flow）。`app/canvas/nodeRegistry.ts` 把 `node.type` 映射到组件：`CanvasNodes.tsx`（基础/文本节点）、`GenerationNode.tsx`（生成节点）、`BatchTableNode.tsx`、`StoryboardScriptNode.tsx`、`PrevisWorldNode.tsx`、`ClipStudioNode.tsx`、`CreativeNode.tsx` 等。
- 页面拿到的数据与控制器来自 `app/adapters/canvasAdapter.ts` 导出的 `canvasViewData`、`canvasController`、`nodeActions`、`canvasCommands`；画布专属的较小子控制器在 `app/adapters/canvas/*.ts`（媒体、裁剪、蒙版、图层、调色、剪辑动作…）。
- 节点的**数据契约**在 `domain/graph/`：节点类型枚举 `NodeType.ts`、默认尺寸 `CanvasNodeDimensions.ts`、生成输入/输出契约 `GenerationNodeContract.ts` / `GenerationInputContract.ts`、分镜与批量表的纯逻辑等。生成参数如何编译成请求在 `domain/graph/generationPayload.ts`。
- 改动最终落在 `store/`（`nodeStore`、`canvasGraphStore`、`canvasHistoryStore` 等），修改的是 `store.project` 的同一份对象，然后 `touchProject()`。

### 2. 生成：从节点到模型再回到节点

1. 任一入口（节点按钮、批量表、分镜、Agent 工具）最终调用 `store/taskStore.ts` 的 `runNode(node, options)`。
2. `runNode` 检查模型凭据与上游就绪状态，用 `domain/graph/generationPayload.ts` 编译 `requestPayload`，在 `store.project.tasks` 里创建任务并写入提交编号（`domain/tasks/Submission.ts`）。任务状态枚举在 `domain/tasks/TaskStatus.ts`。
3. `startRemoteTask` → `services/modelTaskService.ts` 的 `submitRemoteGenerationTask` / `pollRemoteGenerationTask` / `cancelRemoteGenerationTask`。它按模型的 `modelContract` 从 `domain/provider/adapters/` 取适配器：声明式请求走 `declarative.ts`，包内代码走 `ModuleProviderAdapter.ts`。
4. 声明式适配器的 HTTP 最终经由 `desktopApi.model.*` → `electron/core/gateway.ts` 出网；带 `processingContract` 的画布工具调用走 `services/pluginActionService.ts` → `electron/core/plugins.ts` 的独立 Node 宿主。
5. 结果通过 `services/generatedResultArchive.ts` 归档，`taskStore` 把文件写回节点；中断的任务由 `resumeRemoteTasks` 轮询找回。任务核对规则在 `domain/tasks/taskStateReconciliation.ts`。

### 3. Agent：官方 Harness 执行，产品工具执行

- 聊天面板：`app/agent-chat/HarnessChatPanel.tsx` 把**预构建的官方客户端**挂进 ShadowRoot；加载逻辑在 `app/agent-session/harnessClient.ts`（`renderer/public/harness/client.js`，由 `scripts/prepare-harness.mjs` 从 `harness/host/client` 构建并复制）。
- 接线：`app/agent-session/harnessIntegration.ts` 启动原生 Host、监听 `harness://tool-request`。Host 进程由 `electron/core/harness.ts` 启动（`harness/host/dist/main.js`），官方 loop、会话与状态留在 Host；它不认识 Shotloom 的 store。
- 产品工具：`services/harnessProductTools.ts` 负责会话绑定、工具目录下发与执行，实际实现在 `agent/tools/*.ts`，统一通过 `agent/core/toolRegistry.ts` 注册与校验。
- 工具对谁可见由四层共同决定（都在 `agent/agents/definitions.ts`、`agent/core/visibility.ts` 与 `services/harnessProductTools.ts`）：Agent 白名单 → effects 上限 → 工具自身 `isAvailable` → Skill 命名空间是否已加载。**新增工具必须显式加入某个 Agent 的 `tools` 白名单**，否则对所有 Agent 不可见。
- 提示词、契约、内置 Skill 都在 `agent/content/`；改完后跑 `node --test tests/agent-prompt-tool-references.test.mjs` 校验引用的工具名真实存在。

### 4. 插件：厂商能力与创作能力分开

**厂商插件**（模型、协议、画布工具）：

- 源码在 `plugin-packages/defaults/<plugin-id>/`（`manifest.json`、`package.json`、README、可选 `runtime/`）。`scripts/prepare-provider-plugins.mjs` 校验并生成 `.shotloom-plugin` 包与 SHA-256 索引，输出到 `electron/resources/provider-plugins/` 和 `renderer/public/provider-plugins/`（都是生成产物）。
- 渲染进程的目录与校验在 `domain/provider/plugins/ProviderPlugins.ts`、`PluginCapabilities.ts`，`store/providerPluginStore.ts` 持有已安装/启用的目录；`domain/provider/ModelAvailability.ts` 与 `domain/catalog/ModelCatalog.ts` 提供可选模型。
- 主进程的安装、解包、校验与代码宿主在 `electron/core/plugins.ts`；出网在 `electron/core/gateway.ts`。声明式请求模板见 `domain/provider/adapters/declarative.ts` 与 [provider-plugins.md](./provider-plugins.md)。

**创作插件**（iframe 工具与引擎）：

- 每个 `creative-plugins/<id>/manifest.json` 声明入口、权限、画布节点类型、能力。`ui/` 是插件界面，`sdk/` 是提供给插件的公共 SDK；`editor/` 与 `director/` 带完整的上游引擎源码，由 `scripts/prepare-openreel.mjs`、`prepare-previs-world.mjs` 构建到各自的 `build/`。
- 宿主一侧：`store/creativePluginStore.ts`（目录）、`services/creativePluginHost.ts`（能力宿主：存储、媒体、模型网关、导出）、`app/adapters/creativeWorkspaceBridge.ts` 与 `previsBridge.ts`（消息协议）、`app/canvas/CreativeNode.tsx` / `PrevisWorldNode.tsx`（节点界面）。主进程对应 `electron/core/creativeRegistry.ts`、`creativeArchive.ts`、`creativeDelivery.ts`、`ipc/commands/creative.ts`。
- 插件只能通过声明的桥协议与宿主通信，不要从插件源码导入产品模块，也不要在产品模块里导入插件源码。详见 [creative-plugins.md](./creative-plugins.md)。

## Electron 主进程

| 路径 | 职责 |
| --- | --- |
| `electron/main.ts` | 应用生命周期、窗口与自定义协议、导入命令模块、启动恢复/更新/Harness |
| `electron/preload.ts` | 唯一暴露给页面的原生桥 `window.shotloomDesktop` |
| `electron/ipc/registry.ts` | `defineCommand` 注册表、受信 sender 校验、`shotloom:command` 分发、事件广播 |
| `electron/ipc/commands/*.ts` | 按领域分组的 IPC 通道：files、project、settings、generation、media、plugins、creative、harness、openreel、videoExport、clipboard、recovery、diagnostics |
| `electron/core/schema.ts`、`migrations.ts`、`db.ts`、`sqliteOrm.ts` | Drizzle 表模型、固定 DDL 与迁移、连接与在线备份；`storage.ts`（应用级 SQLite）与 `projectStorage.ts`（项目级数据库、快照）是领域 CRUD 入口 |
| `electron/core/gateway.ts`、`proxy.ts`、`plugins.ts` | 模型出网与流式转发、厂商插件安装校验和独立 Node 宿主 |
| `electron/core/harness.ts`、`openreel.ts`、`media.ts`、`videoExport.ts`、`updater.ts`、`creative*.ts` | Harness 进程与桥、剪辑/媒体/导出、更新、创作插件注册表与归档 |

业务读写不得拼 SQL 或直接调原生 `prepare/exec`：表结构与存取集中在上面两个 storage 模块（`npm run check:storage` 会检查）。新增一个 IPC，需要同时在 `electron/ipc/commands` 注册、在 `renderer/src/services/electronApi.ts` 的通道类型与实现里接线，并尽量经 `desktopApi` 暴露；只做浏览器预览的功能还要补浏览器替身。

## 数据、文案与样式

- **工程数据**：一个工程一个目录，项目数据库记录整体工程（节点、边、任务等都在 `project.nodes` / `project.edges` / `project.tasks`），保存由项目内的 `LatestSaveQueue` 串行执行，另有快照与恢复。相关文件：`store/projectStore.ts`、`store/projectNormalization.ts`、`services/projectSnapshotService.ts`、`electron/core/projectStorage.ts`。
- **应用数据**：设置、最近工程、全局 Skill/模板、剪贴板等存在 `app.sqlite`，入口是 `electron/core/storage.ts`；`store/settingsStore.ts` 等只通过 `desktopApi` 读写。
- **国际化**：文案在 `renderer/src/i18n/locales/zh-CN.json` 与 `en-US.json`，代码里用 `t(key)`；改词条后运行 `npm run check:i18n`（会用到生成的 `message-parameters.d.ts`）。完整约定在 `renderer/src/i18n/README.md`。插件自己的词条放在插件清单的 `i18n.messages`，不要往应用词典里加厂商文案。
- **样式**：`renderer/styles.css` 只放全局基础层，其余按界面区域放在 `renderer/styles/*.css`；`renderer/src/main.tsx` 的导入顺序就是层叠顺序。设计令牌与样式契约由 `npm run check:styles`、`npm run check:ui` 检查。
- **配置默认值**：`shotloom.yml` 经 `npm run config:generate` 生成 `renderer/src/config/shotloom-defaults.generated.json`，不要手改生成文件。

## 哪些是生成物，不要手改

| 生成物 | 生产者 |
| --- | --- |
| `renderer/src/config/shotloom-defaults.generated.json` | `scripts/generate-shotloom-defaults.mjs`（`npm run config:generate`） |
| `renderer/src/i18n/message-parameters.d.ts` | `scripts/generate-i18n-types.mjs` |
| `renderer/public/harness/`、`electron/resources/agent-host/` | `scripts/prepare-harness.mjs` |
| `creative-plugins/editor/build/` | `scripts/prepare-openreel.mjs` |
| `creative-plugins/director/build/` | `scripts/prepare-previs-world.mjs` |
| `electron/resources/provider-plugins/`、`renderer/public/provider-plugins/` | `scripts/prepare-provider-plugins.mjs` |
| `creative-plugins/editor/ui/agent-tools.json`（插件工具目录） | 构建/准备脚本按 `agent-core.json` 生成 |

## 改一个功能，从哪里下手

| 想做的事 | 先看 / 要改 |
| --- | --- |
| 加页面或路由 | `app/views/*` 新组件，`app/store/appStore.ts` 的 `AppRoute`，`app/constants/navigation.ts` 的导航项，`app/ReactWorkbench.tsx` 的路由分支；文案进 `i18n/locales/*.json` |
| 加/改画布节点类型 | `domain/graph/NodeType.ts`、`CanvasNodeDimensions.ts`（如适用）→ `app/canvas/` 组件 → `app/canvas/nodeRegistry.ts` 注册 → `app/adapters/canvasAdapter.ts` 的 `nodeActions` / `canvasController`；需要 Agent 创建时再改 `agent/tools` 与 `agent/agents/definitions.ts` |
| 改生成参数或请求 | 参数编译 `domain/graph/generationPayload.ts`；适配器 `domain/provider/adapters/`；协议模板在 `plugin-packages/*/manifest.json`，别在宿主里按厂商写分支 |
| 改任务状态、重试、恢复 | `store/taskStore.ts`、`domain/tasks/*`、`services/modelTaskService.ts`、`services/generatedResultArchive.ts` |
| 加一个 Agent 工具 | 在 `agent/tools/` 实现并注册（入口在 `services/harnessProductTools.ts`）→ 把工具 id 加进 `agent/agents/definitions.ts` 对应 Agent 的白名单 → 需要用户可见文案时补 i18n → 跑 `tests/agent-prompt-tool-references.test.mjs` 和 `tests/harness-product-tools.test.mjs` |
| 加一个原生能力（IPC） | `electron/ipc/commands/*.ts` 用 `defineCommand` 注册 → `renderer/src/services/electronApi.ts` 的通道类型与实现 → `desktopApi` →（Web 预览需要）浏览器替身；主进程实现放 `electron/core/` |
| 加/改厂商插件 | `plugin-packages/` 下的插件包；字段与校验见 [provider-plugins.md](./provider-plugins.md)，对照 `shared/pluginCapabilities.ts` 等共享校验；`npm run prepare:plugins` 重新生成分发产物 |
| 加/改创作插件 | `creative-plugins/<id>/manifest.json` 与 `ui/`；宿主桥在 `services/creativePluginHost.ts`、`app/adapters/*Bridge.ts` |
| 改数据表或持久化 | `electron/core/schema.ts` → `migrations.ts`（固定 DDL/升级）→ `storage.ts` / `projectStorage.ts`；同时补 `tests/electron-storage-orm.test.mjs` 这类契约测试 |
| 改界面文案 | `renderer/src/i18n/locales/zh-CN.json` 与 `en-US.json`，再 `npm run check:i18n` |
| 改主题 / 样式 | `renderer/styles/tokens.css` 与对应区域 CSS；先跑 `npm run check:styles` |

## 第一次读代码的顺序

1. `renderer/src/main.tsx` → `app/ReactWorkbench.tsx`（先看组件前半段的启动 effect 和渲染分支）→ `app/AppShell.tsx`。
2. `app/views/CreationView.tsx` → `app/canvas/WorkflowCanvas.tsx` → `app/canvas/nodeRegistry.ts` → `app/canvas/GenerationNode.tsx`。
3. `app/adapters/canvasAdapter.ts`：只看导出的 `canvasViewData`、`canvasController`、`nodeActions`、`canvasCommands` 各是什么，再按需点进实现。
4. `store/domainReactivity.ts` → `store/projectStore.ts` 的 `touchProject` / `saveProject` → `store/nodeStore.ts`。
5. `store/taskStore.ts` 的 `runNode` → `services/modelTaskService.ts` → `domain/graph/generationPayload.ts`。
6. `app/agent-session/harnessIntegration.ts` → `services/harnessProductTools.ts` → `agent/agents/definitions.ts` → `agent/core/toolRegistry.ts`。
7. 需要原生能力时再看 `electron/main.ts` → `electron/ipc/registry.ts` → 对应 `ipc/commands/*.ts` → `electron/core/*`。

## 改代码前值得知道的约束

- `npm run check` 依次跑配置检查、两套 typecheck、i18n、存储、分层、样式、UI、测试架构、格式检查和全部 `node:test`；`npm run verify:product` 还会跑 Harness 测试、构建和打包校验。改动范围小时可以只跑相关测试，但合并前跑全套。格式由 `.prettierrc.json` 决定，`npm run format` 改写、`npm run check:format` 检查，范围与例外见 [engineering.md 的「代码格式」](./engineering.md#代码格式)。
- 很多测试通过 `readSource(...)` 直接读**指定源文件的文本**来锁定契约（例如“某个按钮必须在这个文件里、某段代码必须匹配这个正则”）。移动或拆分代码时，要一起更新这些测试断言的路径/内容，不能只让 `tsc` 通过。
- `tests/helpers/rendererSsr.mjs` 用 Vite SSR 加载渲染进程模块做行为测试；测试不要各写一套读文件/起 SSR 的装配（`npm run check:tests` 会拦）。
- `scripts/verify-module-discipline.mjs` 还禁止 `renderer/src` 里出现未纳入类型的 `.js/.jsx/.mjs` 源文件、未登记的顶层目录、绕过 `desktopApi` 的传输导入等；遇到检查失败，按报错里指出的缺加入口即可，不要绕过。
- 大文件不是天然的问题，它们分别集中在天然边界上：`WorkflowCanvas.tsx` 是画布宿主、`canvasAdapter.ts` 是画布控制器边界、`electronApi.ts` 是原生命令门面、`projectStore.ts` / `taskStore.ts` 是工程与任务生命周期。拆分前先确认它不是所有模块的循环依赖中心，并记得上面的源码文本断言。
- Agent 的语义判断（意图、任务拆分、质量评估）写在 prompt/contract/skill 里，代码只强制权限、成本、删除/覆盖、数据真实性等客观边界。详见根目录 `AGENTS.md`。
