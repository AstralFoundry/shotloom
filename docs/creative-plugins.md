# 桌面创作插件

开发环境运行 `npm run creative:dev`，再运行 `npm run dev`。命令在 `tmp/creative-dev` 生成本机专用 Ed25519 密钥和带随机后缀的包目录。不要提交该目录或把开发私钥用于发布。桌面端在“插件中心 → 创作工具 → 从文件安装”选择 `.slc`，确认名称、权限、版本和来源。已安装的插件可离线使用。厂商插件仍使用原来的入口。

## 开发节点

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

## 独立发布

将正式签名私钥留在受控签名环境，设置 `SHOTLOOM_CREATIVE_SIGNING_KEY_FILE` 为密钥文件路径。每次发布使用新的版本号或空输出目录。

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

验证包默认输出到 `dist/creative`。冒烟测试在临时目录中使用独立密钥，并需要 `ffmpeg` 或 `FFMPEG_PATH`。生产主程序只需 `SHOTLOOM_CREATIVE_PUBLIC_KEY`（完整 SPKI PEM 文本，不是文件路径），在 GitHub Actions 设置同名仓库变量，执行 `npm run dist:electron`。主程序不自动发布插件。先在干净用户目录手动安装正式签名包并核对旧工程，再投放精简版宿主。

每个插件仅保留一个待发布版本。将 `.slc` 上传至同一 HTTPS 目录后最后上传 `catalog.bin`。通过构建变量 `SHOTLOOM_CREATIVE_CATALOG` 提供目录文件的完整 HTTPS 地址，不支持重定向。只在用户点击“获取在线目录”时联网，目录与包均使用同一公钥校验。

升级前备份工程。插件中心的回退仅切换插件文件，不回滚用户工程；卸载会移除本机插件和上一版本，不会移除画布节点。恢复时选择原插件的兼容签名包。
