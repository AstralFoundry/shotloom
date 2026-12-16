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

编辑 `manifest.json` 声明入口和最小权限，页面、脚本及资源放进 `ui/`。入口路径以 `ui/` 为根。不要手工创建 `ui/sdk.js`，不要放入密钥。每次修改后递增清单 `version`，重新执行 `creative:local` 并安装新包；没有热更新。自定义插件不自动加入内置示例构建或主程序安装包。

若 `connect()` 一直等待，请确认页面通过宿主加载而不是直接打开 HTML。自测脚手架运行 `node --test tests/creative-scaffold.test.mjs`。

## 构建仓库示例

开发环境运行 `npm run creative:dev`，再运行 `npm run dev`。命令在 `tmp/creative-dev` 生成独立的插件包目录。桌面端在“插件中心 → 创作工具 → 从文件安装”选择 `.slc`，确认名称、权限、版本和来源。已安装的插件可离线使用。厂商插件仍使用原来的入口。

## 开发节点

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

参考 `creative-plugins/color/manifest.json`，纯工具条插件可设置 `entries: {}`，在 `contributes.toolbar` 声明 `target`（image、video、audio）、`title`、`entry` 和可选 `icon`，资源路径相对插件包根目录。使用 `sdk: 1` 时入口可导入 `./sdk.js`。`sdk.assets.inputs()` 返回当前本地素材的 `bytes`、`mime` 和名称，不提供本地路径。`sdk.ui.theme` 提供主题，`sdk.assets.publish()` 可输出 PNG 到新节点，`sdk.ui.close()` 关闭面板。

`target: "canvas"` 在画布顶部显示入口。`surface` 可选 `modal`（默认）、`left`、`right` 或 `workspace`，分别打开弹窗、左右抽屉或全屏面板。顶部工具读取当前选中的本地素材，无素材时返回空数组。切换所选节点或停用插件会关闭面板。

## 通用 SDK 扩展

参考 `creative-plugins/color`。在 `contributes.contextMenu` 声明右键入口，字段与工具条相同，目标为 `image`、`video` 或 `audio`。可仅注册右键菜单，或与工具条共用同一 HTML。

`assets.create` 允许 `await sdk.assets.publish(blobOrDataUrl)` 创建新素材并返回 `{ nodeId }`。支持 PNG、JPEG、WebP、WAV、MP3、Ogg 音频、WebM 音视频和 MP4 视频。编码后的完整 data URL 上限 128 MiB；宿主校验格式标识，不做转码。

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
const { task } = await connect();
try {
  task.progress(0.1);
  await task.complete(await render(task.input));
} catch (error) { task.fail(error); }
```

`render` 由插件实现，返回单个 Blob 或 data URL。`sdk.tasks.list()` 查询当前工程、插件版本、节点的任务，返回 `id`、`status`、`progress` 和可选的 `output`（节点 ID）或 `error`。`sdk.tasks.cancel(id)` 仅能取消 `running`，进入 `saving` 后不可撤回。

关闭面板不影响运行。切换工程、移除源节点、停用或更换插件会终止运行中的任务。每个窗口最多同时处理 8 个任务，运行超时 30 分钟，结束记录留存 5 分钟；关闭窗口后不恢复。

## 剪辑与导演台布局

这两个原生适配器使用插件包的 `entries.layout` 和 `entries.styles`。`layout.json` 中的 `$states` 定义各组件实例独立的临时状态：`initial` 为初值，`events` 将事件映射到目标状态或按当前状态查找目标。修改默认视图、切换规则、模板排列和样式后重新打包插件即可，不会改变工程数据格式。

模板通过 `$控件名.属性` 引用宿主绑定，不执行脚本。新增宿主操作仍需扩展适配器。普通新插件使用上述 SDK 和独立 HTML 入口，无需接入原生布局。

## 独立发布

官方插件统一使用 npm 分发。先按下方命令生成 `.slc`，然后运行 `npm run plugins:npm`。命令将 `dist/creative` 下的创作插件和仓库厂商包分别打成 `.tgz`，输出在新的 `dist/npm-plugins/release-*` 目录，不自动上传。检查文件清单和版本后，逐包执行 `npm publish <归档路径> --access public --registry=https://registry.npmjs.org/`。已发布的版本无需重复上传。

创作包名为 `@shotloom/shotloom-creative-<名称>`，只包含 npm 元数据和 `plugin.slc`。目前桌面端仍通过「从文件安装」导入解包后的 `plugin.slc`，不运行 npm 安装脚本。厂商包保持原有 npm 安装方式。仅本地演练可指定开发包目录：`npm run plugins:npm -- tmp/creative-dev/packages-实际后缀`，不要上传演练产物。

无需生成密钥。新格式 SLC2 校验索引和资源内容，但不认证发布者。旧版 SLC1 可读取；旧客户端需要升级才能安装 SLC2。每次发布使用新的版本号或空输出目录。

```sh
npm run prepare:openreel
npm run prepare:previs-world
npm run creative:pack -- creative-plugins/editor/manifest.json renderer/public/openreel
npm run creative:pack -- creative-plugins/director/manifest.json renderer/public/previs-world-app
npm run creative:pack -- creative-plugins/layers/manifest.json creative-plugins/layers/ui
npm run creative:pack -- creative-plugins/color/manifest.json creative-plugins/color/ui
npm run creative:catalog
npm run creative:smoke
```

验证包默认输出到 `dist/creative`。冒烟测试需要 `ffmpeg` 或 `FFMPEG_PATH`。主程序不自动发布插件。先在干净用户目录手动安装插件包并核对旧工程，再投放精简版宿主。

每个插件仅保留一个待发布版本。将 `.slc` 上传至同一 HTTPS 目录后最后上传 `catalog.bin`。通过构建变量 `SHOTLOOM_CREATIVE_CATALOG` 提供目录文件的完整 HTTPS 地址，不支持重定向。只在用户点击“获取在线目录”时联网，新目录使用 SHA-512 校验和，旧目录需重新生成。

升级前备份工程。插件中心的回退仅切换插件文件，不回滚用户工程；卸载会移除本机插件和上一版本，不会移除画布节点。恢复时选择原插件的兼容版本。
