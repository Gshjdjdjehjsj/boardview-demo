// SPDX-License-Identifier: AGPL-3.0-only
// Offline retrieval uses time-filtered class notes and verified image matches.
// General image understanding requires the configured multimodal service.
export function localAnswer(payload) {
  const answer = searchLesson(payload);
  const found = payload.boardMatches;
  if (!payload.rawImage || !Array.isArray(found) || !found.length) return answer;
  return answer + '\n\n当前画面匹配到' + found.slice(-3).join('、') + '。';
}

function searchLesson({question='', transcript=[], notes='', time, kind, live=false}) {
  const at = t => Math.floor(t/60) + ':' + String(Math.floor(t%60)).padStart(2,'0');
  const now = Number.isFinite(time) ? time : 0;
  const spoken = transcript.filter(c => c?.text && (live || c.end <= now));
  const points = (notes || '').split('\n').filter(Boolean);
  const matches = points.filter(s => /^【\d+:\d\d】/.test(s));
  const quoted = spoken.slice(-2).map(c => c.text).join(' ');
  const summary = /总结|回顾|从头|到现在|整节|梳理|全过程|主要内容|拆解|步骤|summary/i.test(question);
  const earlier = /开头|最早|最初|第一句|一开始|最开始/.test(question);
  if (/预补|手势|红线|遮挡|校正|两种模式|两个模式/.test(question)) {
    return '完整课堂适合从头听课和随堂提问。常规课堂短片展示自然遮挡下的板书恢复，手势预补演示会暂时遮住笔尖和新笔迹。\n\n看下方两格特写，握笔动作提供临时的红色估计线，笔迹重新露出后再用真迹校正。提问时附上的净板书会排除估计线。';
  }
  if (earlier && spoken.length)
    return '开头的讲课原文\n' + spoken.slice(0,3).map(c => '[' + at(c.start) + '] ' + c.text).join('\n');
  if (matches.length) {
    const key = /维度|几何|维数|平面|直线|点|空间|x\s*=\s*1/i.test(question) ? /几何|维|平面|直线|空间/
      : /线性|一次|次数|平方/.test(question) ? /线性|一次|次数|平方/
      : /矩阵|系数|竖线/.test(question) ? /矩阵|系数|竖线/ : null;
    const relevant = key && matches.filter(s => key.test(s));
    const result = summary ? matches : relevant?.length ? relevant.slice(-4) : matches.slice(-2);
    return (summary ? '从开头到 ' + at(now) + ' 的课堂要点' : '截至 ' + at(now) + '，相关讲解如下') +
      '\n' + result.join('\n') + (quoted ? '\n\n刚才的原话\n“' + quoted + '”' : '');
  }
  if (!spoken.length && !points.length) return kind === 'matrix' && now < 6
    ? '老师刚开始上课，还没有完整的讲课句子。等老师开口后再问，右侧会跟着播放时间更新。'
    : '当前还没有可检索的讲课内容。请先播放有声录像，或添加字幕和笔记。';
  if (summary && spoken.length) {
    const stride = Math.max(1, Math.ceil(spoken.length / 8));
    return '按时间回顾讲课原文\n' + spoken.filter((c,i) => i%stride === 0 || i === spoken.length-1)
      .map(c => '['+at(c.start)+'] '+c.text).join('\n');
  }
  const terms = question.toLowerCase().match(/[a-z0-9]{2,}|[\u4e00-\u9fa5]{2}/g) || [];
  const found = spoken.map(c => '[' + at(c.start) + '] ' + c.text).concat(points)
    .filter(s => terms.some(term => s.toLowerCase().includes(term)));
  return (found.length ? '找到这些相关内容\n' + found.slice(-6).join('\n') : '最近的讲课内容\n' + (quoted || points.slice(-3).join('\n')))
    + '\n\n本机可查找原文和课堂笔记。看图分析和自由追问需要启用联网答疑。';
}

export function streamDemo(payload, signal) {
  const encoder = new TextEncoder();
  const packets = [
    ...localAnswer(payload).match(/[\s\S]{1,12}/gu).map(text => ({ type: 'delta', text })),
    { type: 'done' },
  ];
  let timer, abort, index = 0;
  function cleanup() {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
  const body = new ReadableStream({
    start(controller) {
      abort = () => {
        cleanup();
        controller.error(signal.reason);
      };
      if (signal.aborted) return abort();
      signal.addEventListener('abort', abort, { once: true });
      function next() {
        controller.enqueue(encoder.encode(JSON.stringify(packets[index++]) + '\n'));
        if (index === packets.length) {
          cleanup();
          controller.close();
        } else timer = setTimeout(next, 12);
      }
      next();
    },
    cancel: cleanup,
  });
  return new Response(body, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8' } });
}
