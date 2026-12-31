# Shotloom 工程约定

本文收录只对开发者有意义的实现约定。`AGENTS.md` 只保留 Agent 行为规则，因为它会被拼进每个模型的系统提示词；这里的内容不会注入模型，改动前请先读本文。第一次读代码请先看 [代码结构导航](./code-map.md)。

## 代码格式

第一方 TS/JS/JSON 源码统一用 Prettier 格式化，配置在 `.prettierrc.json`（120 列、单引号、分号、尾逗号 `all`、LF），忽略范围在 `.prettierignore`。`npm run format` 改写整个范围，`npm run check:format` 只检查；后者是 `npm run check` 的一环。

- 自动化范围只包含第一方 `.ts` / `.tsx` / `.js` / `.jsx` / `.mjs` / `.cjs` / `.json`。上游引擎（`creative-plugins/editor/src`、`creative-plugins/director/src`）、构建产物和生成物、`tests/fixtures` 不格式化；CSS、Markdown、HTML、YAML 仍由各自的契约检查或手工约定维护。
- 很多测试会用 `readSource` 后直接匹配源码文本。格式变化后让断言接受空白与引号差异（`\s+`、`["']`），不要把代码改回旧排版；改源码格式后要重新跑全部 `node:test`。

## 状态引擎

`renderer/src/store/domainReactivity.ts` 与 zustand 各自只服务一类状态，新增第三种引擎必须先改这份契约：

- 领域与持久状态（工程、节点、任务、设置、Skill、模板、素材库）只用 domainReactivity：状态对象就地可变，改动合并成一次 revision 通知，界面用 `useSyncExternalStore(subscribeDomain, getDomainRevision)` 订阅。画布写入量密集，改成不可变快照会付出无收益的复制成本。
- 界面状态（窗口、浮层、会话运行态）只用 zustand，并且只允许出现在 `app/` 与 `vendor/`。`store/`、`services/`、`agent/`、`domain/` 里出现 zustand 依赖即视为把领域状态搬进界面引擎。
- 唯一登记例外：`store/notificationStore.ts`。提示条必须能被数据层触发，所以它住在 store 层，但仍然是界面状态。
- `app/store/` 不得引入 domainReactivity；`store/` 下的纯函数模块（节点、边、步骤等图数据访问器）不携带引擎，只读写 projectStore 的同一份可变对象。
- 以上边界由 `scripts/verify-module-discipline.mjs` 检查（`npm run check:layers`）。新增例外必须在该脚本的集合里显式登记并说明理由。

## 第三方源码目录

第三方引擎随创作插件维护：OpenReel 位于 `creative-plugins/editor/src/`，世界引擎位于 `creative-plugins/director/src/`，基于 open-ai-canvas `0dcf3f6`。宿主维护自己的 `domain/editor/RuntimeContract.ts`，不得从插件源码导入类型或实现。桌面主程序独立构建，`npm run creative:dev` 单独准备插件，`npm run creative:test` 检查跨端契约。需要内嵌引擎的 Web 版本使用 `npm run build:web`。

世界引擎的文档是一份纯 JSON 场景（`PrevisScene`）：镜头、机位、灯光、天空/天气/地面和关键帧都在其中，产品只保存与转交，不解释渲染。画布节点、整页工作区与后台恢复共用同一份协议；节点数据存在 `directorData.scene`（沿用历史字段名以兼容既有工程），节点类型标识仍为 `threeDDirector`。

引擎通过 `ready` 握手、`scene-changed` 同步每次提交后的完整场景，节点据此保存并驱动卡片；`captures` 回写构图/深度/法线/骨骼截图与白膜/深度视频，宿主用 `nodeActions.exportDirectorAsset` 落成节点；`add-canvas` 添加单张截图，`add-prompt` 添加上游编译的镜头提示词，`flush` 请求实际保存。操作携带 requestId，宿主完成后用 `result` 确认成功或报告错误，工作台不能在文件或节点创建前宣称交付成功。构图/白膜截图同时建立带截图输入和上游镜头提示词的视频生成节点。宿主通过 `init`、`scene`、`images` 下发数据，同 ID 的外部修订会更新打开的工作台，图片更新不重新采用旧场景。导出媒体不携带应用猜测的景别或剧情，模型需要据此编写下游提示词时必须自己读取真实画面。

画布节点卡片用上游的 PREVIS 布局：场景有对象时，嵌入 `card.html` 的迷你俯视视口（场景通过 `shotloom:previs-card` 下发，iframe 只渲染缩略图并禁用指针事件，点击仍由卡片打开工作台）；没有对象时显示「尚未生成预览」。这样卡片外观与参考项目一致，也不需要把 vendored 渲染器导入产品模块。

世界引擎的 3D 素材库属于引擎自身：导入的 glb/gltf 与截图产物写进 iframe 内的 IndexedDB（`host/files.ts`），场景文档只存 storageKey，因此仍是可移植的 JSON。引擎自带的程序化布景、天气与天空不依赖联网，也不需要 Polyfork 或云端登录；历史导演台的 Polyfork 在线模型服务随旧引擎一并移除。

上游人偶模型与 CC0 许可证随独立引擎发行，资源路径相对于 iframe。视频使用上游 FFmpeg.wasm 转码逻辑，worker、JS 和 WASM 均打入产物，按需加载，不依赖 CDN；白膜/深度视频输出真实 MP4，按镜头帧率和时长处理。底层存储写入失败必须报错，不能用仅当次会话有效的 blob URL 冒充持久素材。

## 官方 Harness 客户端隔离

Agent Host 发行资源由 `scripts/prepare-harness.mjs` 在临时目录准备后原子替换。依赖按锁文件中的 `dev` 标记排除纯开发包及其命令入口，保留生产依赖和许可证；不复制依赖的 JS 源码映射、类型声明及其他平台的 node-pty 预编译文件。只精简发行副本，不修改开发依赖目录；变更后运行资源装配测试和 `npm run harness:verify-package`。

`harness/host/client/` 直接复用官方 Harness 的 UI、状态、投影与 React 依赖，以 App 级单例运行时在 Shotloom 页面内挂载，使用 ShadowRoot 隔离样式，不使用 iframe。它不接管 Shotloom 领域状态，不导入 renderer/store，不将官方状态引擎扩散到产品模块。桌面客户端通过原生 IPC 与父进程私有管道连接 Host，不使用 Cookie 登录或浏览器认证跳转；原生调用边界、项目绑定、Tool Bridge 和工具权限校验继续生效。切换项目只切换会话，工具、Skill、模型配置内容未变时不得重复复制或挂载。产品导航和画布引用通过显式适配接口协作；renderer 内仍严格遵守以上两类状态引擎约定。

## Agent 工具的暴露与可见性

Agent 模型请求由官方 `dsh-llm-pi-ai` 适配器序列化。连接级 `providerConfigs.cacheRetention` 只保存 `short` / `long`；省略表示适配器默认值，不能把省略或 `none` 宣称为关闭服务端自动缓存。长期保留需要渠道和模型支持；OpenAI Responses 由适配器映射为 `prompt_cache_retention: "24h"`。会话 ID、缓存键及缓存 token 回执继续交给官方插件处理。聊天顶部的用量明细开关复用官方 `performance-usage` 设置，展示官方每轮及会话用量，不另建统计状态或推测命中。

工具可见性有四层判定，全部在 `renderer/src/agent/core/visibility.ts` 与 `renderer/src/services/harnessProductTools.ts` 里实现：

1. `agent/agents/definitions.ts` 的 tools 白名单（fail-closed，新工具默认对所有 Agent 不可见）。
2. 同一份定义的 effects 上限。
3. 工具自身的 `isAvailable`（用户设置、工作区状态）。
4. Skill 命名空间工具需对应 SKILL.md 已加载。

剪辑 Agent 的原生工具共 309 个，全量 schema 约 4.8 万 token。核心集在 `creative-plugins/editor/agent-core.json` 中声明，构建时生成插件工具目录 `creative-plugins/editor/ui/agent-tools.json` 随插件发布；其余工具由 `editor_find_tools` 按关键词在会话内解锁。新增原生工具时默认不进入核心集；只有基础剪辑轮次真正需要的能力才加进核心集声明。

`tests/agent-prompt-tool-references.test.mjs` 会校验提示词、契约与 Skill 里引用的工具名是否真实存在。改动提示词时先跑它。

能力与参数对人与 Agent 同权：新增或调整画布节点能力、生成参数、工作区设置或界面入口时，同一变更同步更新对应的 Agent 工具 schema 与 `agent-action-contract.json` 契约、共用 Skill 说明（`renderer/src/agent/content/skills/`）和界面文案/词条，并跑 `tests/agent-prompt-tool-references.test.mjs` 与 `tests/agent-action-schema.test.mjs`。不要让界面能调的参数在 Agent 侧缺失或只能传旧字段，也不要给 Agent 追加界面没有的隐藏开关。

## 技能脚本运行边界

技能可以通过 `scripts/` 或 `script/` 目录携带脚本（`.js/.mjs/.cjs/.py/.sh/.bash`，单个 ≤ 256 KiB、总量 ≤ 1 MiB），
随 `save_skill` 的 `scripts` 字段、技能 JSON 导入导出或随包技能目录保存；路径、参数与超时上限统一在
`shared/skillScripts.ts` 校验。Agent 只能通过 `skill_script_run` 运行已启用且属于当前角色的技能脚本：
每次运行默认先经官方 Harness 审批（确认原因由工具提供路径、运行器、参数数量与超时），技能开启
`autoRunScripts` 后才跳过逐次确认。执行在 Electron 主进程 `electron/core/skillScripts.ts` 完成：
独立临时目录、最小环境变量（不继承模型密钥或工程凭据）、`SHOTLOOM_OUTPUT_DIR` 产物回收（最多 20 个文件、
单个 2 MiB、合计 8 MiB）、stdout/stderr 各保留 64 KiB，结束后清理运行目录。技能脚本文件属于技能包数据资产，
不进入渲染进程模块图（`scripts/verify-module-discipline.mjs` 按目录豁免无类型 JS 检查）。

## 厂商插件与内部协议

厂商模型、工具能力、内部请求协议和默认连接只存在于 `plugin-packages/` 下的独立包中。默认发行包位于 `plugin-packages/defaults/<plugin-id>/`；StarRouter 位于 `plugin-packages/vendor.starrouter/`，通过 npm 按需安装，不登记进默认发行索引。每个目录提供 `manifest.json`、npm `package.json`、README，以及可选的 `runtime/`。`scripts/prepare-provider-plugins.mjs` 校验并生成可重复构建的 `.shotloom-plugin` 包与 SHA-256 索引，输出到桌面资源和浏览器静态资源；不要再向 renderer 配置目录增加厂商清单。`shotloom.yml` 的默认模型在构建时对照这些包校验。

正式版不携带厂商插件包、索引或插件源码，不自动安装厂商插件。全新安装的模型目录为空，升级保留用户已安装的插件和连接。只有开发环境读取预置包；代码插件执行仍需桌面宿主和用户信任。已卸载的包不得因重启而恢复。

`vendorMigration` 的旧连接与工具条入口合并仅对发行来源生效；旧包和 `legacyConnections` 保留给已冻结任务，凭据与目录迁移在同一 SQLite 事务内保存。`defaultConnections` 在首次安装时填充预设；手动升级为同插件的已有默认连接补入此前各已安装版本均未声明的模型。插件可通过 `vendorMigration.refreshModelDefaults` 在升级和回滚时同步仍等于切换前默认值的模型字段。连接设置、模型启用状态、用户覆盖的字段和删除记录保留。回滚时，当前版本不提供协议的模型不会出现在可选列表里，保存的配置仍保留。首次从旧内置目录迁移时，已保存的连接完整优先；旧禁用标记只迁移一次。历史任务通过冻结的操作契约和插件历史版本恢复；旧适配器身份通过包内 `legacyProviders` 的显式元数据兼容，不再加载旧厂商模型目录。历史目录只作为 `tests/fixtures/legacy-model-catalog/` 中的迁移证据，不进入发行包。

`domain/provider/plugins/ProviderPlugins.ts` 统一装配目录；任务保存实际插件 ID、版本和操作契约。每个厂商包使用 `kind: vendor`，普通模型和画布工具共用连接；模型只引用本包内部操作。连接只能覆盖模型能力参数，不能覆盖传输字段。旧协议包仅供迁移和历史任务恢复，不进入默认界面目录。插件多语言词条由包内 `manifest.i18n.messages` 提供，按插件作用域解析展示字段，不能依赖应用语言表新增厂商词条。Key 只存用户设置。包经 `electron/core/plugins.ts` 检查、解包和持久化，代码由独立 Node 进程执行。代码插件不是权限沙箱，不得宣称隔离了文件或网络权限。

插件开发、打包与索引格式见 [provider-plugins.md](./provider-plugins.md)。

媒体协议的路径占位符、独立结果查询、远程取消和缺省状态约束属于厂商传输契约，不用于推断 Agent 的制作意图或工作流。

## 桌面签名与测试版本

macOS 试包也必须有完整签名：`electron-package.mjs` 使用 `CSC_NAME` 指定的证书，未配置时显式使用 `-` 做临时签名；关闭证书自动发现不能代替签名。发行流程对所有 Mac 包执行深度严格签名验证。临时签名不等于 Developer ID 签名或 Apple 公证，不能宣称已通过 Gatekeeper 的分发信任检查。

插件兼容范围在 renderer 与 Electron 中均使用 semver 的 `includePrerelease` 选项，使兼容范围内的 `0.9.2-testxxxx` 等测试版本可加载插件；仍须保留范围上下界校验。

## 项目资产的所有权与自动清理

新媒体写入当前项目的 `assets/`，不再优先写入旧的 library/series 共享目录。通用资产库保留全局原件，加入项目或拖入画布时复制一份；同项目重复使用复用项目副本。新文件记录的 `projectAssetOwnerId` 标识所有者，项目副本不再发布到旧的跨画布共享清单。

删除节点后，把关联的项目文件登记到持久化的 `pendingAssetCleanup`。最后一个当前引用消失时移除素材与项目资产条目；撤销恢复节点时自动恢复条目。项目保存成功后才检查清理队列：其他节点、任务、剪辑、世界引擎场景文档、画布撤销/重做、历史版本、剪辑器独立数据库记录与未保存草稿均保护文件。确认无引用才移入系统回收站；读取失败、项目切换或回收失败均保留文件，后续保存自动重查。清理队列不进入历史版本，避免恢复旧版本时重新执行旧清理任务。

旧的共享引用和外部文件缺少项目独占所有权，不自动删除。原生清理还校验真实文件路径在当前项目 `assets/` 内，拒绝越界路径及通过符号链接指向外部的文件。

## Electron 数据存储

Electron 使用 Drizzle 表模型和领域 CRUD（`core/schema.ts`、`core/storage.ts`、`core/projectStorage.ts`），与 Harness 保持同一 ORM。业务读写不得拼接 SQL、表名或列名，也不得直接调用原生 prepare/exec。`core/sqliteOrm.ts` 适配 Electron 内置 node:sqlite，负责执行 ORM 生成的参数化查询；`core/db.ts` 管理连接和在线备份；固定的 DDL 与旧版本升级集中在 `core/migrations.ts`。保留既有表名、列名、JSON 编码与数据库版本，兼容 Tauri 数据文件。迁移和项目多表写入必须在同一事务中完成。

## 结构与卫生门禁

`npm run check` 除分层、样式、控件与测试架构检查外，还运行三项只降不升的门禁：

- `check:budget`（`scripts/structure-budget.mjs`）：基线在 `scripts/structure-budget.json`。预算项（存量 >1000 行产品源码文件白名单、读产品源码文本做断言的测试数、renderer 手写 CSS `!important` 总数、tests 下超大 JSON 夹具白名单、`JSON.stringify` 搜索筛选白名单）只许下降，`--update` 只能收紧、不能新增白名单或调高计数；新增 `*-lock.css` / `*-final.css`、绕过 `helpers/sourceContract.mjs` 直接读产品源码同样失败。修完下降后运行 `node scripts/structure-budget.mjs --update` 收紧基线。
- `check:hygiene`（`scripts/repo-hygiene-scan.mjs`）：扫描 git 跟踪文件中的凭据样式、本机绝对路径与不应入库的 `.env`/私钥文件；`tests/` 与 vendored `creative-plugins/` 的合成数据按目录豁免。
- `check:docs`（`scripts/audit-public-docs.mjs`）：README 与 `docs/` 下的本地链接/图片必须存在，不泄露本机路径或凭据，并确认 `THIRD_PARTY_NOTICES.md` 存在。

任务结论与错误归类统一在 `renderer/src/domain/tasks/TaskOutcome.ts` 与 `GenerationError.ts`：能否重试、能否按厂商任务 ID 找回、能否直接恢复由 `deriveTaskOutcome` 单点计算；失败类目随任务保存到 `errorCategory`，新任务用结构化 `failurePhase` 判定失败阶段，错误文案只用于旧任务兼容。

## 文档与交付约定

- 根 `README.md` 是中文准稿，`README.en.md` 保持同步；只保留定位、功能概览、快速开始与文档入口，专题细节放 `docs/`。
- README 的「最近更新」只保留最近三个正式版本，从新到旧；每版只写用户能直接感知的核心功能，最多三行并保留版本链接。
- 面向用户的教程与核心特性交付需同时提供：真实成片或完整演示、脱敏且不重叠的完整界面截图，以及可导入的同款示例工程（或等效的可复现步骤）；无法提供时如实说明缺哪一项。
- 公开文档、截图与示例不得包含本机路径、密钥、真实账号或内部日志编号；`node scripts/audit-public-docs.mjs` 与 `node scripts/repo-hygiene-scan.mjs` 会在 `npm run check` 中拦截。

