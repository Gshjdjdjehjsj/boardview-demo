// SPDX-License-Identifier: AGPL-3.0-only

function example({ question, notes, sample }) {
  if (sample && /增广|矩阵|方程/.test(question)) {
    return '增广矩阵把方程组的系数和等号右边的常数写在同一张表里。\n\n'
      + '样片里的两行分别是 [1, 1 | 3] 和 [1, −1 | 1]，竖线右边就是常数项。'
      + '用第二行减第一行，得到 [0, −2 | −2]，所以 y = 1，代回第一行得 x = 2。';
  }
  if (sample && /推导|消元|步骤|为什么/.test(question)) {
    return '先把两个方程的系数排成两行。第二行减第一行后，x 的系数变成 0，剩下 −2y = −2。'
      + '\n\n求出 y = 1 后，再用第一行的 x + y = 3 求得 x = 2。画面中的 R2 − R1 就是第二行减第一行。';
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
