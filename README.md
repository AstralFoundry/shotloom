<p align="center"><img src="./electron/build/icons/app.png" width="80" alt="Shotloom"></p>
<h1 align="center">织帧画布 Shotloom</h1>
<p align="center">一张画布，从第一句想法到成片。</p>
<p align="center">简体中文 · <a href="./README.en.md">English</a> · <a href="https://github.com/AstralFoundry/shotloom/releases">下载</a> · <a href="https://github.com/AstralFoundry/shotloom/issues">反馈</a></p>

![Shotloom 创作画布](./docs/images/creative-canvas-zh.png)

<p align="center"><sub>演示项目《一封邀请》：角色参考、创作简报、关键画面与短片在画布上连成一条线。</sub></p>

## 一张画布，四个工作台

**Shotloom** 是面向 AI 影像创作的桌面工作台。它把无限画布、AI 生成、3D 预演和视频剪辑放进同一个项目，让参考、剧本、分镜和素材始终留在片子里。

| 工作台 | 你可以做什么 |
| --- | --- |
| **无限画布** | 把文本、图片、视频和音频放在同一张画布上，用连线传递参考关系 |
| **Agent 与技能** | 让画布、文本和剪辑 Agent 通过真实工具推进剧本、分镜、素材与时间线 |
| **世界引擎** | 先搭场景、摆机位、看构图与动作节奏，再把结果回写到画布 |
| **剪辑台** | 在多轨时间线上整理素材，完成字幕、转场、画面与声音调整并导出成片 |

## 把整部片子摊开在画布上

参考素材、创作简报和生成节点并排放在同一张无限画布里。选中节点即可编写提示词、切换模型、调整参数；上游参考图通过连线自动进入下游输入，项目里的每个结果都能继续被引用和修改。

- 图片、视频和音频既可以作为素材，也可以作为后续生成的参考。
- 文本、图片、视频和音频生成共用项目上下文，结果自动保存回项目。
- 多选、自动布局、撤销与重做、分区与节点大纲，帮助整理不断扩展的创作内容。

![生成节点：提示词、模型与参考输入](./docs/images/generation-node-zh.png)

## 先看镜头，再继续制作

在真实天空、太阳与天气下搭建镜头场景：选择地表与远景，摆放角色、道具和灯光，在 3D、机位、俯视视图间切换，用时间轴检查构图、空间关系和动作节奏。

白膜、深度、法线与骨骼视图可直接和生成模型对位；构图、白膜、深度输出都能回写成画布节点。镜头场景是一份纯 JSON，随工程保存。

![世界引擎：邮筒前的等待](./docs/images/previs-world-zh.png)

## 在项目里直接成片

内置基于 OpenReel 的剪辑台：把素材放上多轨时间线，用播放器检查节奏，添加文字、字幕、图形、转场与效果，调整画面和声音后导出视频。剪辑与画布属于同一个项目，适合在素材生成、镜头替换和时间线调整之间反复迭代。

![视频剪辑台](./docs/images/video-editor-zh.png)

## 让角色与设定有序复用

将角色、场景和其他参考设定收进素材库，按名称、类型和用途筛选，再引用到画布。**创意设定集**把全局画风、色彩基线和制作规则统一收口，并随生成请求一起交给模型。

项目支持自动保存、版本记录和项目包导入导出，方便回看之前的画布状态或转移工程；界面支持简体中文与英文。

![素材库与创意设定集](./docs/images/asset-library-zh.png)

## 把制作方法沉淀下来

画布、文本和剪辑 Agent 面向各自的工作区，通过工具创建节点、编写剧本与分镜、批量生成素材、整理时间线。技能库存放可复用的制作方法，支持启用、导入、导出与新建；项目任务页集中查看生成任务的进度与结果。

![技能库：内置技能与 Agent 分配](./docs/images/skills-zh.png)

## 一个地方管理模型与工具

Shotloom 通过厂商插件接入 AI 服务。一个插件可以同时提供生成模型和画布工具，共用连接与 API Key，支持通过 npm、本地文件或 URL 安装，并在插件中心启用、停用或卸载。

- **生成模型**出现在文本、图片、视频和音频节点的模型列表中。
- **画布工具**根据选中的素材提供处理入口，实际能力由安装的插件决定。
- **自带 API Key**：在插件设置中填写凭据和接口地址，按需启用模型。

开发画布节点、工具条或后台任务，见[创作插件快速上手](./docs/creative-plugins.md)；接入模型和远程服务，见[厂商插件开发](./docs/provider-plugins.md)与[插件开发指南](./docs/plugin-development.md)。

![插件中心](./docs/images/plugins-zh.png)

## 从第一句想法到成片

1. **整理想法**：创建项目，把简报、剧本和参考素材放进画布。
2. **确定画面**：整理角色与场景设定，需要时用世界引擎预演构图和运镜。
3. **制作素材**：选择模型生成图片、视频或声音，在画布上比较和迭代。
4. **剪辑交付**：把素材放上时间线，调整节奏、字幕与声音，导出视频。

每一步都可以手动完成，也可以交给对应的 Agent 与技能推进。

## 三步开始

从 [Releases](https://github.com/AstralFoundry/shotloom/releases) 下载 macOS Apple Silicon 或 Windows x64 安装包。

1. 创建项目，导入参考素材或新建画布节点。
2. 在 **插件中心** 启用需要的厂商插件，打开设置填写 API Key 并选择可用模型。
3. 在生成节点选择模型并设置输入，或打开 Agent 开始创作。

无需接入生成模型，也可以使用画布整理素材和在世界引擎中搭建场景。AI 服务的模型权限、用量与费用由对应服务商决定。

## 源码运行

需要 Node.js ≥ 22.19.0、npm ≥ 10。

```bash
git clone https://github.com/AstralFoundry/shotloom.git
cd shotloom
npm ci
npm ci --prefix harness/host
npm ci --ignore-scripts --prefix creative-plugins/director/src
npm run dev
```

首次启动会准备所需资源，耗时较长。只预览网页界面可运行 `npm run dev:web`；完整功能请使用桌面版。

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 启动桌面开发环境 |
| `npm run dev:web` | 启动网页预览 |
| `npm run check` | 执行静态检查和产品测试 |
| `npm run verify:product` | 执行完整产品验证与构建 |
| `npm run build:desktop` | 构建桌面安装包 |

## 文档与贡献

- [代码结构导航](./docs/code-map.md)
- [插件使用说明](./docs/provider-plugins.md)
- [插件开发指南](./docs/plugin-development.md)
- [创作插件快速上手](./docs/creative-plugins.md)
- [工程约定](./docs/engineering.md)
- [分镜脚本、批量创作表与姿势库](./docs/canvas-suite.md)
- [提交问题与建议](https://github.com/AstralFoundry/shotloom/issues)

欢迎反馈问题、改进文档或提交代码。代码贡献请从 `develop` 创建分支，运行 `npm run verify:product` 后向 `develop` 提交 PR。反馈问题时，请附上系统、应用版本、复现步骤及相关截图或日志。

## 致谢

感谢 [所有贡献者](https://github.com/AstralFoundry/shotloom/graphs/contributors)，以及 [MA HE (@piomeer)](https://github.com/piomeer) 对 Windows 兼容性的改进。

Shotloom 的画布、三维与剪辑能力也受益于 [React Flow](https://github.com/xyflow/xyflow)、[Three.js](https://github.com/mrdoob/three.js) 和仓库中集成的 OpenReel 等项目。

## 许可证

Shotloom 原创代码采用 [MIT License](./LICENSE)，允许使用、修改、商用与分发，须保留版权和许可声明。第三方代码与素材遵循各自许可证，详见 [第三方声明](./THIRD_PARTY_NOTICES.md)。
