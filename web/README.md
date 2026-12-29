# Shotloom 首页

独立的产品首页。近黑底、深灰面板、Inter + Noto Sans SC，三份文件加 `assets/`，不依赖仓库其他目录，也不需要构建。

```bash
# 仓库根目录
python3 -m http.server 8765 --directory web
# 或直接打开 web/index.html
```

- `index.html`：结构与中英文文案（切换只改 `data-en` 与 `data-src-zh / data-src-en`）
- `styles.css`：全部样式；动效 token（时长、缓动、按压缩放）集中在 `:root`，`.no-motion` 与 `prefers-reduced-motion` 会统一关闭
- `main.js`：语言切换、入场动画与数字滚动、演示短片播放器、灯箱翻页（支持视频与退出动画）、自适应问答、复制命令行
- `assets/`：图标、中英文界面截图（深色主题）、演示短片与封面、成片截帧

页面：首屏（演示短片）→ 三个功能面板（画布、技能库、剪辑台）→ 成片展示墙 → 为什么选择与数据 → 制作流程 → 下载与源码运行。
