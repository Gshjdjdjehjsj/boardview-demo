// SPDX-License-Identifier: AGPL-3.0-only
import { streamDemo } from './demo-service.js?v=four-panels';

const $ = id => document.getElementById(id);
const frame = $('board-player');
const sampleNotes = '老师在白板上补写增广矩阵。竖线左边是未知数的系数，右边是常数。片末左侧矩阵表示 x = 1、y = 3。';
let record = { title: '线性代数 · 实录板书', matrix: true };
let current = 'record';
let context = { notes: '', file: '', cues: [] };
let shownPage = '', attachment = null, request = null;
let sourceVideo, playerLayout;

function connectPlayer() {
  const player = frame.contentDocument;
  if (!player?.getElementById('input') || sourceVideo === player.getElementById('input')) return;
  sourceVideo = player.getElementById('input');
  $('open-video').disabled = false;
  player.addEventListener('boardview:clip', ({ detail }) => {
    record = detail;
    context = { notes: '', file: '', cues: [] };
    showAttachment(null);
    if (current === 'record') $('source-name').textContent = record.title;
    showContext();
  });
  sourceVideo.addEventListener('timeupdate', () => { if (current === 'record' && context.cues.length) showContext(); });
  sourceVideo.addEventListener('play', () => {
    if (current === 'live') frame.contentWindow.boardViewPlayer.pause();
  });
  playerLayout?.disconnect();
  playerLayout = new ResizeObserver(() => {
    const height = Math.ceil(player.body.getBoundingClientRect().height);
    if (height > 0) frame.style.height = height + 'px';
  });
  playerLayout.observe(player.body);
}

function stamp(seconds) {
  const s = Math.floor(Math.max(0, seconds));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function currentText() {
  const time = sourceVideo?.currentTime || 0;
  const timed = current === 'record' && context.cues.length
    ? context.cues.filter(cue => cue.start <= time && cue.end >= time - 90)
      .slice(-12).map(cue => '[' + stamp(cue.start) + '] ' + cue.text).join('\n')
    : '';
  return [context.notes, timed, current === 'record' && record.matrix ? sampleNotes : '']
    .filter(Boolean).join('\n').slice(-4800);
}

function showContext() {
  $('context-content').textContent = currentText() || '导入字幕，或写下老师刚才讲的关键步骤。';
  const hint = $('context-hint');
  hint.textContent = context.file ? '字幕来源 · ' + context.file
    : '';
  hint.hidden = !hint.textContent;
}

function selectSource(next) {
  if (current !== next) showAttachment(null);
  current = next;
  const isRecord = current === 'record';
  $('record-tab').setAttribute('aria-pressed', String(isRecord));
  $('live-tab').setAttribute('aria-pressed', String(!isRecord));
  $('record-screen').hidden = !isRecord;
  $('live-screen').hidden = isRecord;
  $('source-name').textContent = isRecord ? record.title : '外部课堂';
  $('snapshot').disabled = !isRecord;
  if (!isRecord) frame.contentWindow?.boardViewPlayer?.pause();
  showContext();
}

function applyLivePage(input) {
  const raw = input.trim();
  let url = '';
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password)
        throw Error();
      if (location.protocol === 'https:' && parsed.protocol !== 'https:')
        throw Error();
      url = parsed.href;
    } catch {
      $('live-status').textContent = '请输入有效的课堂页面链接，HTTPS 网站需要接入 HTTPS 页面。';
      return false;
    }
  }
  if (shownPage === url) return true;
  shownPage = url;
  const frame = $('live-frame');
  const open = $('open-live');
  frame.hidden = !url;
  open.hidden = !url;
  $('live-placeholder').hidden = Boolean(url);
  if (url) {
    frame.src = url;
    open.href = url;
  } else {
    frame.removeAttribute('src');
    open.removeAttribute('href');
  }
  return true;
}

function parseTime(value) {
  const fields = value.trim().replace(',', '.').split(':').map(Number);
  return fields.reduce((sum, n) => sum * 60 + n, 0);
}

function parseSubtitles(raw) {
  const cues = [];
  const clean = raw.replace(/\r/g, '').replace(/^\uFEFF/, '');
  for (const block of clean.split(/\n\s*\n/)) {
    const lines = block.split('\n');
    const index = lines.findIndex(line => line.includes('-->'));
    if (index < 0) continue;
    const [a, b] = lines[index].split('-->').map(piece => piece.trim().split(/\s+/)[0]);
    const start = parseTime(a), end = parseTime(b);
    const text = lines.slice(index + 1).join(' ').replace(/<[^>]*>/g, '').trim();
    if (text && Number.isFinite(start) && Number.isFinite(end) && end >= start && start >= 0)
      cues.push({ start, end, text });
  }
  return cues.sort((a, b) => a.start - b.start);
}

function showAttachment(image) {
  attachment = image;
  $('attachment').hidden = !image;
  if (image) {
    $('attachment-image').src = image.data;
    $('attachment-name').textContent = '已附上 ' + stamp(image.time) + ' 的画面';
  } else $('attachment-image').removeAttribute('src');
}

function capture() {
  if (current !== 'record') return;
  const board = frame.contentDocument?.getElementById('result');
  if (!board || !frame.contentWindow?.boardViewPlayer?.isReady) {
    $('ask-status').textContent = '板书画面准备好后即可截图。';
    return;
  }
  showAttachment({ data: board.toDataURL('image/jpeg', 0.76), time: sourceVideo?.currentTime || 0 });
  $('ask-status').textContent = '截图仅用于界面演示，保留在当前浏览器。';
}

function message(role, text) {
  $('welcome').hidden = true;
  const item = document.createElement('div');
  item.className = 'message ' + role;
  const label = document.createElement('span');
  label.className = 'message-name';
  label.textContent = role === 'user' ? '你' : '示例回复';
  const body = document.createElement('p');
  body.className = 'message-text';
  body.textContent = text;
  item.append(label, body);
  $('messages').append(item);
  scrollChat();
  return body;
}

function scrollChat() {
  const list = $('chat-scroll');
  list.scrollTop = list.scrollHeight;
}

function setAsking(on) {
  $('send').hidden = on;
  $('stop').hidden = !on;
}

async function sendQuestion(event) {
  event.preventDefault();
  const input = $('question'), question = input.value.trim();
  if (!question || request) return;
  const controller = new AbortController();
  request = controller;
  setAsking(true);
  const shot = attachment;
  const payload = {
    question, notes: currentText(), sample: current === 'record' && record.matrix,
  };
  input.value = '';
  showAttachment(null);
  message('user', question + (shot ? '\n[板书截图 ' + stamp(shot.time) + ']' : ''));
  const body = message('assistant', '正在查看课堂资料…');
  $('ask-status').textContent = '正在展示示例回复…';
  let answer = '', ended = false;
  try {
    const response = streamDemo(payload, controller.signal);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          if (!line) continue;
          const item = JSON.parse(line);
          if (item.type === 'error') throw Error(item.text);
          if (item.type === 'done') ended = true;
          if (item.type === 'delta') {
            answer += item.text;
            body.textContent = answer;
            scrollChat();
          }
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (!ended || !answer.trim()) throw Error('回答未完整返回。');
    if (request === controller) $('ask-status').textContent = '示例展示完成。';
  } catch (err) {
    const reason = controller.signal.aborted ? '已停止回答。' : err.message;
    body.textContent = answer ? answer + '\n\n' + reason : reason;
    if (request === controller) $('ask-status').textContent = reason;
  } finally {
    if (request === controller) {
      request = null;
      setAsking(false);
    }
    scrollChat();
  }
}

$('record-tab').onclick = () => selectSource('record');
$('live-tab').onclick = () => selectSource('live');
$('load-live').onclick = () => { if (applyLivePage($('live-url').value)) $('live-status').textContent = shownPage ? '页面空白时可在新标签打开' : '公开演示支持嵌入课堂页面'; };
$('open-video').onclick = () => {
  selectSource('record');
  frame.contentWindow?.boardViewPlayer?.openFile();
};
frame.addEventListener('load', connectPlayer);
if (frame.contentWindow?.boardViewPlayer) connectPlayer();
$('add-context').onclick = () => {
  $('notes').value = context.notes;
  $('sub-file').value = '';
  $('context-dialog').showModal();
};
$('context-form').onsubmit = async event => {
  const action = event.submitter?.value;
  if (action === 'cancel') return;
  event.preventDefault();
  if (action === 'clear') context = { notes: '', cues: [], file: '' };
  else {
    const file = $('sub-file').files[0];
    let notes = $('notes').value.trim();
    if (file?.size > 1024 * 1024) {
      $('notes').setCustomValidity('字幕文件需要小于 1 MB。');
      $('notes').reportValidity();
      $('notes').setCustomValidity('');
      return;
    }
    if (file) {
      const text = await file.text();
      const cues = parseSubtitles(text);
      if (!cues.length) notes = [notes, text.trim()].filter(Boolean).join('\n').slice(0, 4800);
      context = { notes, cues, file: file.name };
    } else context.notes = notes;
  }
  $('context-dialog').close();
  showContext();
};
$('settings-button').onclick = () => $('settings').showModal();
$('settings-provider').textContent = '当前版本 · GitHub Pages 公开演示';
for (const button of document.querySelectorAll('[data-prompt]')) {
  button.onclick = () => { $('question').value = button.dataset.prompt; $('question').focus(); };
}
$('question-form').onsubmit = sendQuestion;
$('snapshot').onclick = capture;
$('remove-image').onclick = () => showAttachment(null);
$('stop').onclick = () => request?.abort();
$('clear-chat').onclick = () => {
  request?.abort();
  request = null;
  showAttachment(null);
  $('messages').replaceChildren();
  $('welcome').hidden = false;
  $('ask-status').textContent = '可以开始新的问题。';
  setAsking(false);
};

selectSource('record');
