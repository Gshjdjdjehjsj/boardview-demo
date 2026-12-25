# BoardView 课堂工作台 · 公开演示

四窗板书播放器来自原项目 `BoardView.html`。上排是主画面和优化画面，下排是同步放大的主特写和优化特写。播放、笔尖跟随、手势预补和 D 模式的分别确认在浏览器中执行。可以导入本地录像，或点击样片按钮切换实录素材。

右侧随堂答疑支持课堂笔记、字幕和板书截图，公开版以预设答案展示流式回复。导入的录像和课堂资料保留在浏览器。实时页面支持嵌入允许被嵌入的 HTTPS 页面。实时字幕推送和真实 DeepSeek 问答使用 BoardView 服务器版。

## 源码与素材

`player/` 包含原项目播放器、板书处理脚本和模型。页面端将原有的样片和模型拆为静态资源，四个绘制画布和恢复算法来自同一份原播放器。WASM 的 C 源码位于 `player/core/`，编译入口是 `player/tools/build_wasm.py`，模型来源见 `player/source/`。演示中的实拍课堂样片来自 [RIT AccessMath 第 1 讲](https://www.cs.rit.edu/~accessmath/am_videos/lectures/Lecture_01/)。

## 本地预览

在本目录中运行 `python3 -m http.server 8787`，然后打开 `http://127.0.0.1:8787/`。建议使用桌面 Chrome 或 Edge 体验浏览器内的模型推理。

## GitHub Pages

站点使用相对路径，可直接从仓库的发布分支运行。详见 [GitHub Pages 发布设置](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)。
