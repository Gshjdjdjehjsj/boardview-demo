// SPDX-License-Identifier: AGPL-3.0-only

function example({ question, notes, sample }) {
  if (sample && /增广|矩阵|方程/.test(question)) {
    return '增广矩阵把方程组的系数和等号右边的常数写在同一张表里。\n\n'
      + '样片最后左侧板书的两行是 [1, 0 | 1] 和 [0, 1 | 3]。'
      + '第一行表示 1x + 0y = 1，第二行表示 0x + 1y = 3，因此 x = 1、y = 3。';
  }
  if (sample && /推导|消元|步骤|为什么/.test(question)) {
    return '从片末左边的矩阵读起。先找到竖线，左边两列分别对应 x 和 y，右边是方程等号右侧的数。'
      + '\n\n第一行 [1, 0 | 1] 只剩下 x，读作 x = 1。第二行 [0, 1 | 3] 只剩下 y，读作 y = 3。';
  }
  if (notes && !sample) {
    return '已在本机载入课堂资料。这个公开演示使用预设的线性代数回复，服务器版可把你导入的资料交给 DeepSeek 回答。';
  }
  return '这是公开演示的示例答疑。试试「解释增广矩阵」或「拆解当前推导」，可以看到流式回复效果。';
}

export function streamDemo(payload, signal) {
  const encoder = new TextEncoder();
  const packets = [
    ...example(payload).match(/[\s\S]{1,4}/gu).map(text => ({ type: 'delta', text })),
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
        } else timer = setTimeout(next, 25);
      }
      next();
    },
    cancel: cleanup,
  });
  return new Response(body, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8' } });
}
