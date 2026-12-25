// SPDX-License-Identifier: AGPL-3.0-only
import { streamDemo } from './demo-service.js?v=classroom-output';

const $ = id => document.getElementById(id);
const video = $('video');
const demo = { url: './classroom-original.mp4', restored: './classroom-output.mp4', title: '线性代数 · 实录板书' };
const sampleNotes = '老师在白板上补写增广矩阵。竖线左边是未知数的系数，右边是常数。片末左侧矩阵表示 x = 1、y = 3。';
let record = { ...demo, file: null, view: 'original' };
let current = 'record';
let context = { notes: '', file: '', cues: [] };
let shownPage = '', attachment = null, request = null;

function stamp(seconds) {
  const s = Math.floor(Math.max(0, seconds));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function currentText() {
  const timed = current === 'record' && context.cues.length
    ? context.cues.filter(cue => cue.start <= video.currentTime && cue.end >= video.currentTime - 90)
      .slice(-12).map(cue => '[' + stamp(cue.start) + '] ' + cue.text).join('\n')
    : '';
  return [context.notes, timed, current === 'record' && !record.file ? sampleNotes : '']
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
  if (!isRecord) video.pause();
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

async function view(which) {
  const url = which === 'restored' ? record.restored : record.url;
  if (!url || which === record.view) return;
  const time = video.currentTime, active = !video.paused;
  record.view = which;
  $('video-view-label').textContent = which === 'restored' ? '恢复板书' : '原始画面';
  $('original-view').setAttribute('aria-pressed', String(which === 'original'));
  $('restore-view').setAttribute('aria-pressed', String(which === 'restored'));
  $('download-video').hidden = which !== 'restored';
  video.addEventListener('loadedmetadata', () => {
    if (video.src !== new URL(url, location.href).href) return;
    video.currentTime = Math.min(time, Math.max(0, video.duration - 0.1));
    if (active) video.play().catch(() => {});
  }, { once: true });
  video.src = url;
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
  if (video.readyState < 2 || !video.videoWidth) {
    $('ask-status').textContent = '请先播放到要提问的画面。';
    return;
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(1280, video.videoWidth);
  canvas.height = Math.round(video.videoHeight * canvas.width / video.videoWidth);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  showAttachment({ data: canvas.toDataURL('image/jpeg', 0.76), time: video.currentTime });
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
    question, notes: currentText(), sample: current === 'record' && !record.file,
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
$('open-video').onclick = () => $('video-file').click();
$('video-file').onchange = event => {
  const file = event.target.files[0];
  if (!file) return;
  for (const url of [record.url, record.restored]) if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
  record = { file, title: file.name, url: URL.createObjectURL(file), restored: null, view: 'original' };
  context = { notes: '', file: '', cues: [] };
  showAttachment(null);
  video.removeAttribute('poster');
  video.src = record.url;
  $('original-view').setAttribute('aria-pressed', 'true');
  $('restore-view').setAttribute('aria-pressed', 'false');
  $('restore-view').disabled = true;
  $('video-view-label').textContent = '原始画面';
  $('processing').textContent = '自定义录像恢复请使用服务器版';
  $('download-video').hidden = true;
  event.target.value = '';
  selectSource('record');
};
$('restore-view').onclick = () => view('restored');
$('original-view').onclick = () => view('original');
$('download-video').onclick = () => {
  if (!record.restored) return;
  const anchor = document.createElement('a');
  anchor.href = record.restored;
  anchor.download = 'BoardView-恢复板书.mp4';
  anchor.click();
};
$('play-overlay').onclick = () => video.play().catch(() => { $('processing').textContent = '浏览器无法播放这个文件。'; });
video.onplay = () => { $('play-overlay').hidden = true; };
video.onpause = () => { $('play-overlay').hidden = false; };
video.ontimeupdate = () => { if (current === 'record' && context.cues.length) showContext(); };
video.onerror = () => {
  $('processing').textContent = record.view === 'restored'
    ? '浏览器无法预览结果，可下载视频查看。' : '浏览器无法播放这段录像。';
  if (record.view === 'restored') $('download-video').hidden = false;
};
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
