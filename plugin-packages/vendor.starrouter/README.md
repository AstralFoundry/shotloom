# Shotloom StarRouter 插件

1.7.0 修正 Gemini 3.1 Flash Image 的调用路径、MiniMax H3 系列的首尾帧和参考素材请求，以及 Speech 2.8 的 MP3 返回格式。Grok Imagine Image 新增图片编辑，旧 Quality 路由标为实际对应的 2.0 Low。GPT Image 2.6 的静态图片参数和 multipart 上传修复需要同时更新 Shotloom 宿主。

1.6.0 将「AI 拆图层」入口移交给创作工具「图层工作台」。本插件只提供模型级拆层能力、连接与执行协议，不再在工具栏或右键菜单显示拆层按钮；音频分轨保持不变。

1.4.0 新增 Seed Audio 1.5 音频分轨。选中音频或有声视频，点击「AI 音频分轨」。默认分离人声、背景音乐和音效，可自定义分轨要求并选择 WAV 或 MP3。提交会上传音频并可能产生费用。

1.2.0 新增图片节点「AI 拆图层」：Seedream 5.0 Pro (`doubao-seedream-5-0-pro-260628`) 和 Flash (`doubao-seedream-5-0-flash-260915`)。通过 StarRouter 的 `/volcengine/doubao/images/generations` 发送一张图片，启用 `layer_decomposition`。拆分要求留空可自动识别。运行会上传图片并可能按输出计费；不支持拆层时不会改用普通生图或自动重试。

1.3.0 将 Seedream 5.0 Pro 和 Flash 归入模型列表，文生图、图片编辑和拆图层共用模型开关。插件提供 22 个模型和独立的 `comfly/1849` 视频超分工具，共用一个连接和 API Key。本插件不随 Shotloom 默认发行。

HappyWan（`happywan`）支持文生视频、首帧、首尾帧和图像／视频／音频参考，使用 StarRouter 的 DashScope 透传接口。

## 安装

本地 `.shotloom-plugin` 包可在「插件中心 → 安装插件 → 文件或 URL」中选择安装，不需要 npm 账号。

以下 npm 安装方式在包发布后可用。在 Shotloom「插件中心 → 安装插件 → npm 包」中输入：

```text
@shotloom/shotloom-plugin-starrouter
```

安装包含可执行 runtime，检查插件信息后确认信任并安装。在插件设置中填写 StarRouter API Key 和接口地址（默认 `https://starrouter.io/v1`）。模型在生成节点中选择；选中视频节点后，可从画布工具条或右键菜单使用视频超分。

更新插件时会补入新模型，并更新仍使用前一版本默认值的模型字段。自定义模型字段、启用状态和已删除的模型保留。

需要 Shotloom `>=0.9.2, <1.0.0`。超分代码由桌面宿主运行，浏览器预览不支持执行该工具。视频输入最大 100 MiB，生成结果保存为新的关联视频节点，原视频保留。

请求协议由本插件自带，无需另装协议。包内不包含 API Key，凭据由 Shotloom 的用户设置保存。

## 本地校验与打包

在 Shotloom 仓库根目录运行：

```sh
npm run plugin -- validate plugin-packages/vendor.starrouter
npm run plugin -- pack plugin-packages/vendor.starrouter /tmp/starrouter.shotloom-plugin
```

## 发布 npm

需要具有 `@shotloom` scope 发布权限的 npm 账号。在本目录运行：

```sh
npm pack --dry-run
npm publish --access public --registry=https://registry.npmjs.org/
```

发布新版本时，同时更新 `package.json` 和 `manifest.json` 的版本。打包白名单仅包含 manifest、README、图标和 runtime。

## 图标

包内 `icon.png` 随插件分发。manifest 的 `icon` 和 npm 元数据的 `shotloomIcon` 都指向这张图片；应用无需预先内置品牌图标。
