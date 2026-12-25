# BoardView 课堂工作台 · 公开演示

在浏览器中体验课堂录像、板书对照、字幕或笔记导入，以及预设答疑的流式显示。导入的录像、字幕、板书截图和问题都留在浏览器。

演示使用 BoardView 原项目中的 `samples/blocked.mp4`。恢复画面直接取自已有 `result_D.mp4` 的板书侧，并转成浏览器可播放的 H.264。两段均为 226 帧，每秒 30 帧。静音课堂片段源自 [RIT AccessMath 第 1 讲第 3 段](https://www.cs.rit.edu/~accessmath/am_videos/lectures/Lecture_01/AccessMath_lecture_01_part_3.mp4)。

实时页面支持嵌入允许被嵌入的 HTTPS 页面。自定义视频恢复、外部实时字幕推送和真实 DeepSeek 问答使用 BoardView 服务器版。

## 本地预览

在本目录中运行 `python3 -m http.server 8787`，然后打开 `http://127.0.0.1:8787/`。

## GitHub Pages

将本目录中的内容直接放入仓库的发布分支。在仓库 Settings → Pages 中选择 Deploy from a branch，指定对应分支和发布目录。若仓库已有 GitHub Pages 首页，也可把这些文件放到现有发布目录下的 `boardview-demo/` 子目录，保留原站首页。

站点也支持在项目仓库的 URL 子路径下运行。详见 [GitHub Pages 发布设置](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)。
