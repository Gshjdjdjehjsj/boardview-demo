// SPDX-License-Identifier: AGPL-3.0-only
// 仅在本机处理。输入帧在推理开始时冻结，重建只使用当前和过去的观测，显示有推理延迟。
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id),
    video = $('input'),
    raw = $('raw'),
    result = $('result');
  const sampleCanvas = document.createElement('canvas'),
    restored = document.createElement('canvas');
  const context = (c, read = false) => c.getContext('2d', { alpha: false, willReadFrequently: read });
  const rctx = context(raw, true),
    octx = context(result),
    ictx = context(sampleCanvas, true),
    bctx = context(restored);
  const clips = {
    blocked: ['../classroom-original.mp4', '遮住笔头 · 0 和 3'],
    matrix: ['./samples/matrix.mp4', '自然遮挡 · 0 和 3'],
    gesture: ['./samples/gesture.mp4', '模拟遮挡 · 0 和 3'],
    lesson: ['./samples/lesson.mp4', 'AccessMath · 第 1 讲'],
    demo: ['./samples/write.mp4', '红笔 · AccessMath'],
  };
  let model = null,
    core = null,
    board = null,
    memImage = null,
    localURL = '',
    stream = null;
  let token = 0,
    seq = 0,
    playing = false,
    holding = false,
    loopId = 0,
    prevTime = -1,
    ready = false,
    failed = false;
  let playbackStart = null,
    playbackMs = 0;
  let mode = 'adaptive',
    lastKey = -100,
    detectorBusy = false,
    stats,
    callbackType = '',
    lastMedia = -1;
  const policies = ['adaptive', 'relaxed', 'symmetric', 'temporal'];
  let boardArea = null, corners = null;
  let lastRate = 0,
    ticks = 0,
    w = 0,
    h = 0,
    busy = false,
    lastUI = 0;
  function write(id, value) {
    const e = $(id);
    if (e.textContent !== value) e.textContent = value;
  }
  function updateStats(force = false) {
    if (!stats || !board) return;
    const now = performance.now();
    if (!force && now - lastUI < 170) return;
    lastUI = now;
    const adaptive = mode === 'adaptive';
    $('pendingStat').hidden = !adaptive;
    $('reviewState').hidden = !adaptive;
    if (adaptive) {
      const cls =
        lastKey === Infinity
          ? 'disabled'
          : detectorBusy
            ? 'reviewing'
            : stats.pending
              ? 'pending'
              : 'active';
      $('reviewState').dataset.state = cls;
      write(
        'reviewText',
        cls === 'disabled'
          ? '复核不可用'
          : cls === 'reviewing'
            ? '正在复核'
            : cls === 'pending'
              ? '暂存旧字'
              : '追踪板书',
      );
      write('pending', stats.pending + ' 格');
      $('pendingStat').classList.toggle('waiting', stats.pending > 0);
    }
    write('frames', stats.frames + ' 帧');
    write('calls', stats.calls + ' 次');
    write('area', mode === 'full' ? '全幅' : Math.round(stats.lastVisit * 100) + '%');
  }

  function note(s = '', bad = false) {
    $('msg').hidden = !s;
    $('msg').textContent = s;
    $('msg').classList.toggle('bad', bad);
  }
  async function readAsset(path) {
    const response = await fetch(path);
    if (!response.ok) throw Error('无法读取 ' + path + '。');
    return new Uint8Array(await response.arrayBuffer());
  }
  const icon = (active) => {
    $('playIcon').setAttribute('href', active ? '#pause' : '#play');
    $('toggle').title = active ? '暂停' : '播放';
    $('toggle').setAttribute('aria-label', $('toggle').title);
  };
  const stamp = (t) =>
    [Math.floor(t / 60), Math.floor(t % 60)].map((i) => String(i).padStart(2, '0')).join(':');
  function progress(t) {
    const total = video.duration;
    $('progress').style.width = stream
      ? '100%'
      : (isFinite(total) && total > 0 ? Math.min(100, (t * 100) / total) : 0) + '%';
    $('time').textContent = stream
      ? '摄像头  ' + stamp(t)
      : stamp(t) + ' / ' + (isFinite(total) ? stamp(total) : '--:--');
  }
  let penOrigin = null,
    handMode = false,
    ink = null,
    follow = null,
    selecting = false,
    preview = null,
    focusRect = null;
  const rzoom = context($('rawLoupe')),
    ozoom = context($('resultLoupe'));
  function markState(active) {
    selecting = active;
    if (!active) {
      handMode = false;
      penOrigin = null;
    }
    $('byHand').setAttribute('aria-pressed', String(handMode));
    write('byHand', handMode ? '取消选点' : '按手势补一笔');
    $('screen').classList.toggle('target', active);
    $('mark').setAttribute('aria-pressed', String(active || !!follow?.manual));
    write('mark', active && !handMode ? '取消选点' : follow?.manual ? '停止跟踪' : '手动跟一笔');
  }
  function render() {
    const percent = holding ? 100 : Number($('opacity').value);
    write('val', percent + '%');
    write(
      'modeLabel',
      percent === 100
        ? '原始画面'
        : percent === 0
          ? '还原板书'
          : mode === 'adaptive' && $('soft').checked
            ? '虚化人物'
            : '半透明对照',
    );
    for (const b of document.querySelectorAll('[data-alpha]'))
      b.classList.toggle('on', Number(b.dataset.alpha) === percent);
    if (!board || !board.frame || !follow) return;
    octx.globalAlpha = 1;
    if (percent === 100) octx.drawImage(raw, 0, 0);
    else if (percent === 0) octx.putImageData(memImage, 0, 0);
    else if (mode === 'adaptive') {
      board.core.compose(percent, $('soft').checked ? 1 : 0);
      octx.putImageData(preview, 0, 0);
    } else {
      octx.putImageData(memImage, 0, 0);
      octx.globalAlpha = percent / 100;
      octx.drawImage(raw, 0, 0);
      octx.globalAlpha = 1;
    }
    if (percent < 100) {
      ink.paint(octx, $('draft').checked, 1 - percent / 100);
      if ($('pointer').checked) follow.paint(octx);
      if (mode === 'adaptive' && $('stateLayer').value) board.drawStates(octx, $('stateLayer').value);
    }
    if ($('lens').checked) {
      focusRect = follow.region(4.75);
      rzoom.drawImage(raw, ...focusRect, 0, 0, 880, 200);
      ozoom.drawImage(result, ...focusRect, 0, 0, 880, 200);
    }
    $('follow').setAttribute('aria-pressed', String(!follow.pin));
    const visible = $('draft').checked && percent < 100;
    const label = selecting
      ? handMode
        ? penOrigin
          ? '再点手部特征'
          : '先点落笔位置'
        : '请在原画点笔尖'
      : percent === 100
        ? '原画对照'
        : !visible
          ? '仅实拍笔迹'
          : $('smooth').checked && ink.phase === 'align'
            ? '原位校正中'
            : ink.draft.size
              ? follow.point?.hand && follow.point.contact
                ? follow.point.marker
                  ? '手势预补中'
                  : '仅凭手势预补'
                : '保留估计'
              : follow.manual
                ? '手动跟踪中'
                : follow.point?.contact
                  ? '跟随书写'
                  : follow.pin
                    ? '固定区域'
                    : '显示实拍板书';
    $('trailStatus').dataset.phase = visible ? ink.phase : 'idle';
    write('trailStatus', label);
    if ($('mark').getAttribute('aria-pressed') !== String(selecting || follow.manual))
      markState(selecting);
  }
  function aim(e, zoom, original) {
    if (!ready || !follow) return;
    const c = e.currentTarget,
      b = c.getBoundingClientRect(),
      k = Math.min(b.width / c.width, b.height / c.height);
    const nx = (e.clientX - b.left - (b.width - c.width * k) * 0.5) / (c.width * k);
    const ny = (e.clientY - b.top - (b.height - c.height * k) * 0.5) / (c.height * k);
    if (nx < 0 || ny < 0 || nx > 1 || ny > 1) return;
    const [l, r, rw, rh] = zoom ? focusRect : [0, 0, w, h];
    const x = l + nx * rw,
      y = r + ny * rh;
    if (corners) {
      if (!original || zoom) return;
      if (!corners.length) {
        corners = [nx, ny];
        note('在左侧原画点击板面对角，应用后重新处理。');
        return;
      }
      const [ax, ay] = corners;
      if (Math.abs(ax - nx) * w < 8 || Math.abs(ay - ny) * h < 8) {
        note('区域太小，请重新点击对角。');
        return;
      }
      boardArea = [Math.min(ax, nx), Math.min(ay, ny), Math.max(ax, nx), Math.max(ay, ny)];
      $('stateLayer').value = 'events';
      $('strategy').onchange();
      return;
    }
    if (selecting) {
      if (!original) {
        note('请在原始画面或它的特写上点一下笔尖。');
        return;
      }
      if (handMode && !penOrigin) {
        penOrigin = { x, y };
        note('现在点手部容易跟踪的位置，如指节边缘。再按播放，红线将从刚才选的落笔位置画起。');
        render();
        return;
      }
      const from = penOrigin || { x, y };
      const ok = follow.start(
        rctx.getImageData(0, 0, w, h).data,
        from.x,
        from.y,
        handMode ? { x, y } : null,
      );
      if (!ok) {
        note('选定位置细节不足，请重新选在笔尖或手指边缘。');
        return;
      }
      ink.seed(follow.point);
      follow.cx = from.x;
      follow.cy = from.y;
      if (Number($('opacity').value) === 100) $('opacity').value = 20;
      $('draft').checked = true;
      markState(false);
      note();
    } else {
      follow.pin = { x, y };
      $('lens').checked = true;
      $('screen').classList.remove('lenses-off');
    }
    render();
  }
  for (const name of ['raw', 'result', 'rawLoupe', 'resultLoupe']) {
    $(name).addEventListener('click', (e) => aim(e, name.endsWith('Loupe'), name.startsWith('raw')));
  }
  $('byHand').onclick = () => {
    if (!ready || !follow) return;
    if (handMode) {
      markState(false);
      note();
      render();
      return;
    }
    if (!stream) pause();
    follow.cancel();
    display(false);
    handMode = true;
    penOrigin = null;
    markState(true);
    note('在左侧原画或特写里先点估计的落笔位置，再点一个看得清的手部特征。');
    render();
  };
  $('mark').onclick = () => {
    if (!follow || !ready) return;
    if (selecting || follow.manual) {
      follow.cancel();
      markState(false);
      note();
    } else {
      display(false);
      markState(true);
    }
    render();
  };
  $('follow').onclick = () => {
    if (!follow) return;
    follow.pin = null;
    follow.cancel();
    markState(false);
    $('lens').checked = true;
    $('screen').classList.remove('lenses-off');
    note();
    render();
  };
  $('lens').onchange = () => {
    $('screen').classList.toggle('lenses-off', !$('lens').checked);
    render();
  };
  $('smooth').onchange = () => {
    if (ink) ink.smooth = $('smooth').checked;
    render();
  };
  $('pointer').onchange = $('draft').onchange = $('soft').onchange = render;
  $('stateLayer').onchange = () => {
    $('legend').hidden = $('stateLayer').value !== 'events';
    render();
  };
  $('selectBoard').onclick = () => {
    if (corners) {
      corners = null;
      $('selectBoard').textContent = '框选板面';
      note();
      return;
    }
    if (!stream) pause();
    markState(false);
    corners = [];
    $('selectBoard').textContent = '取消框选';
    note('在左侧原画依次点击板面的两个对角。');
  };
  $('fullBoard').onclick = () => {
    boardArea = null;
    $('strategy').onchange();
  };
  $('speed').onchange = () => {
    if (!stream) video.playbackRate = Number($('speed').value);
  };
  for (const b of document.querySelectorAll('[data-alpha]'))
    b.onclick = () => {
      $('opacity').value = b.dataset.alpha;
      render();
    };
  function resetMemory() {
    const strategy = $('strategy').value;
    const policy = policies.indexOf(strategy);
    mode = policy >= 0 ? 'adaptive' : strategy;
    corners = null;
    $('selectBoard').textContent = '框选板面';
    $('legend').hidden = policy < 0 || $('stateLayer').value !== 'events';
    const rate = Math.min(1, Number($('size').value) / Math.max(video.videoWidth, video.videoHeight));
    w = Math.max(2, Math.round(video.videoWidth * rate));
    h = Math.max(2, Math.round(video.videoHeight * rate));
    for (const c of [raw, result, sampleCanvas, restored]) {
      c.width = w;
      c.height = h;
    }
    let roi = null;
    if (policy >= 2 && boardArea) {
      const [x, y, endX, endY] = boardArea.map((v, i) => Math.round(v * (i % 2 ? h : w)));
      roi = [x, y, endX - x, endY - y];
    }
    board =
      mode === 'adaptive'
        ? new AdaptiveBoard(core, w, h, policy, roi)
        : mode === 'full'
          ? new BoardMemory(w, h)
          : new FastBoard(w, h);
    lastKey = -100;
    lastMedia = -1;
    playbackMs = 0;
    playbackStart = null;
    stats = window.boardStats = {
      mode,
      strategy,
      roi,
      w,
      h,
      frames: 0,
      calls: 0,
      ready: 0,
      ms: 0,
      grid: 0,
      wait: 0,
      pending: 0,
      maxPending: 0,
      reviews: 0,
      lastVisit: 0,
    };
    $('policy').textContent = {
      adaptive: '细笔画先显示，核实擦除后再清除旧字',
      relaxed: '仅放宽大面积变化的保护阈值',
      symmetric: '局部新增、擦除均等待 120 毫秒',
      temporal: '局部新增等 120 毫秒，擦除等 350 毫秒并复核',
      classic: '纯画面差分需要首帧完整、无遮挡',
      full: '每次分析都要等待人物分割完成',
      fast: '局部更新板书，定时检测人物',
    }[strategy];
    $('frames').textContent = '0 帧';
    $('calls').textContent = '0 次';
    $('area').textContent = '—';
    memImage = new ImageData(board.mem, w, h);
    preview =
      mode === 'adaptive'
        ? new ImageData(new Uint8ClampedArray(core.memory.buffer, core.preview_ptr(), w * h * 4), w, h)
        : null;
    ink = new InkDraft(w, h);
    ink.smooth = $('smooth').checked;
    follow = new FollowPen(w, h);
    markState(false);
    stats.tracked = 0;
    $('speed').disabled = !!stream;
    video.playbackRate = stream ? 1 : Number($('speed').value);
    $('soft').disabled = mode !== 'adaptive';
    $('coverage').textContent = '正在建立板书记忆…';
    $('readout').textContent = '分析首帧…';
    lastRate = performance.now();
    ticks = 0;
    prevTime = -1;
    lastUI = 0;
    updateStats(true);
  }
  function enable(ok) {
    ready = ok;
    $('stateLayer').disabled = !ok || mode !== 'adaptive';
    $('selectBoard').disabled = !ok || policies.indexOf($('strategy').value) < 2;
    $('fullBoard').disabled = $('selectBoard').disabled || !boardArea;
    $('strategy').disabled = $('size').disabled = !ok;
    $('hold').disabled = !ok;
    for (const id of ['toggle', 'replay', 'save', 'clear', 'mark', 'follow', 'byHand'])
      $(id).disabled = !ok;
    $('replay').disabled = !!stream || !ok;
  }
  function pause() {
    if (playbackStart !== null) {
      playbackMs += performance.now() - playbackStart;
      playbackStart = null;
    }
    playing = false;
    video.pause();
    icon(false);
    if (loopId) {
      if (callbackType === 'video') video.cancelVideoFrameCallback(loopId);
      else cancelAnimationFrame(loopId);
    }
    loopId = 0;
    updateStats(true);
  }
  function dropStream() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    $('camText').textContent = '开摄像头';
  }
  function stop() {
    boardArea = corners = null;
    pause();
    token++;
    seq++;
    dropStream();
    board = null;
    memImage = null;
    lastMedia = -1;
    holding = false;
    ink = null;
    follow = null;
    markState(false);
    preview = null;
    $('hold').classList.remove('holding');
    $('reviewState').hidden = true;
    write('coverage', '等待新画面');
    write('frames', '0 帧');
    write('calls', '0 次');
    write('area', '—');
    write('pending', '0 格');
    write('readout', '准备中');
    for (const c of [rctx, octx, rzoom, ozoom]) c.clearRect(0, 0, c.canvas.width, c.canvas.height);
    video.removeAttribute('src');
    video.load();
    if (localURL) URL.revokeObjectURL(localURL);
    localURL = '';
    enable(false);
  }
  function schedule() {
    if (!playing || loopId || !board) return;
    if (video.requestVideoFrameCallback) {
      callbackType = 'video';
      loopId = video.requestVideoFrameCallback((now, meta) => tick(meta.mediaTime));
    } else {
      callbackType = 'animation';
      loopId = requestAnimationFrame(() => tick(video.currentTime));
    }
  }
  function tick(t) {
    loopId = 0;
    if (!playing || !board) return;
    if (video.readyState >= 2 && Math.abs(t - lastMedia) > (callbackType === 'video' ? 0.0001 : 0.031)) {
      lastMedia = t;
      rctx.drawImage(video, 0, 0, w, h);
      progress(t);
      if (mode === 'full') {
        if (holding || Number($('opacity').value) > 0) render();
        if (!busy) infer(t);
      } else {
        try {
          const met = commit(null, t, rctx);
          // 没有排队的历史帧。检测线程空闲时才把本次评估的画面交给它。
          const request = mode === 'adaptive' ? met.review : mode === 'fast' && t - lastKey >= 0.749;
          if (request && !detectorBusy && lastKey !== Infinity) refreshMask(t);
        } catch (e) {
          pause();
          note('更新失败，' + e.message, true);
          return;
        }
      }
    }
    schedule();
  }
  video.addEventListener('ended', async () => {
    progress(video.duration);
    pause();
    if (stats && playbackMs > 0) {
      stats.active_ms = playbackMs;
      $('readout').textContent =
        '分析均速 ' + ((1000 * stats.frames) / playbackMs).toFixed(1) + ' 帧/秒';
    }
    // A recent detector result may still be in flight at the end of a short clip.
    // Recheck the last displayed image once without counting an extra playback frame.
    if (follow) {
      follow.cancel();
      ink.draft.clear();
      ink.align.clear();
      ink.phase = 'idle';
      stats.provisional = stats.aligning = 0;
      stats.hand = stats.gripOnly = stats.contact = false;
      stats.point = null;
      stats.stage = 'idle';
      markState(false);
      render();
    }
    if (
      mode === 'adaptive' &&
      board &&
      stats &&
      (stats.pending || board.core.known_permille() < 1000 || detectorBusy)
    ) {
      const gen = token,
        mem = board,
        id = seq,
        track = stats,
        begin = performance.now();
      const valid = () => gen === token && id === seq && mem === board && video.ended;
      track.finishing = true;
      while (detectorBusy && valid()) await later(15);
      if (valid() && lastKey !== Infinity && lastKey < lastMedia) await refreshMask(lastMedia);
      if (valid() && lastKey === lastMedia) {
        const met = mem.finish();
        track.pending = met.pending;
        coverage(met);
        render();
        updateStats(true);
      }
      track.finishing = false;
      track.finish_ms = performance.now() - begin;
    }
  });
  async function refreshMask(t) {
    // 只允许一个在途检测。延迟返回的旧位置还要由当下的画面差分确认。
    const gen = token,
      mem = board,
      track = stats,
      begin = performance.now();
    detectorBusy = true;
    lastKey = t;
    track.calls++;
    if (mode === 'adaptive') track.reviews++;
    updateStats(true);
    try {
      const mask = await model.detect(raw);
      if (gen === token && mem === board) {
        board.receive(mask, t);
        track.ready++;
        track.wait += performance.now() - begin;
      }
    } catch (e) {
      if (gen === token && mem === board) {
        lastKey = Infinity;
        note('后台人物分割不可用，继续使用画面差分。', true);
      }
    } finally {
      detectorBusy = false;
      if (gen === token && mem === board) updateStats(true);
    }
  }
  function commit(mask, t, frameSource = ictx) {
    const start = performance.now();
    const im = frameSource.getImageData(0, 0, w, h);
    const met = mode === 'full' ? board.update(im.data, mask, 16) : board.update(im.data, mask, t);
    stats.frames++;
    if (mode === 'adaptive') stats.sceneResets = board.core.resets();
    stats.lastVisit = met.visit ?? 1;
    stats.grid += stats.lastVisit;
    stats.pending = met.pending || 0;
    stats.maxPending = Math.max(stats.pending, stats.maxPending);
    if (board.frame === 1) {
      rctx.drawImage(sampleCanvas, 0, 0);
      progress(t);
    }
    follow.update(im.data, board.mem, t, mode === 'adaptive' ? board.core : null);
    stats.tracked = follow.good;
    if (met.sceneChange) {
      ink.reset();
      follow.cancel();
      follow.det.last = null;
    } else ink.update(im.data, board.mem, t, follow.point);
    if (ink.lifted && follow.manual) follow.cancel();
    stats.provisional = ink.draft.size;
    stats.observed = ink.observed.size;
    stats.aligning = ink.align.size;
    stats.corrected = ink.count.shifted;
    stats.drafted = ink.count.painted;
    stats.stage = ink.phase;
    stats.hand = !!(follow.point?.t === t && follow.point.hand);
    stats.gripOnly = stats.hand && !follow.point.marker;
    stats.contact = !!(follow.point?.t === t && follow.point.contact);
    stats.point = follow.point?.t === t ? [follow.point.x, follow.point.y] : null;
    prevTime = t;
    render();
    const ms = performance.now();
    stats.ms += ms - start;
    ticks++;
    if (ms - lastRate > 850 || board.frame === 1) {
      $('readout').textContent =
        board.frame === 1 ? '第 1 帧' : ((ticks * 1000) / (ms - lastRate)).toFixed(1) + ' 帧/秒';
      lastRate = ms;
      ticks = 0;
    }
    coverage(met);
    updateStats(board.frame === 1 || !playing);
    return met;
  }
  function coverage(met) {
    const text = met.sceneChange
      ? '画面有大范围变化，镜头移动后请重置记忆。'
      : met.known < 1
        ? '斜纹区尚未看清 · 已观测 ' + Math.min(99.9, met.known * 100).toFixed(1) + '%'
        : '已观测完整板面';
    if ($('coverage').textContent !== text) $('coverage').textContent = text;
  }
  async function infer(t = video.currentTime) {
    if (busy || !board || video.readyState < 2) return false;
    const job = ++seq,
      gen = token,
      track = stats;
    busy = true;
    try {
      ictx.drawImage(video, 0, 0, w, h);
      let mask = null;
      if (mode !== 'classic') {
        const start = performance.now();
        track.calls++;
        mask = await model.detect(sampleCanvas);
        track.ready++;
        track.wait += performance.now() - start;
      }
      if (job !== seq || gen !== token) return false;
      if (board.frame === 0) lastMedia = t;
      lastKey = t;
      commit(mask, t);
      return true;
    } catch (e) {
      if (gen === token) {
        pause();
        enable(false);
        note('处理失败，' + e.message, true);
        console.error(e);
      }
      return false;
    } finally {
      busy = false;
    }
  }
  const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function first(gen) {
    while ((busy || detectorBusy) && token === gen) await later(15);
    if (token !== gen) return false;
    try {
      resetMemory();
    } catch (e) {
      note('初始化失败。' + e.message, true);
      return false;
    }
    if (!(await infer()) || token !== gen) return false;
    enable(true);
    note();
    return true;
  }
  async function play() {
    if (video.ended && !stream) return replay();
    const gen = token;
    try {
      await video.play();
      if (gen !== token) return;
      if (playbackStart === null) playbackStart = performance.now();
      playing = true;
      icon(true);
      lastRate = performance.now();
      ticks = 0;
      schedule();
    } catch (e) {
      if (gen === token) note('请点击播放按钮继续。');
    }
  }
  async function replay() {
    if (stream || !ready) return;
    pause();
    enable(false);
    seq++;
    const gen = token;
    const done = new Promise((resolve) => video.addEventListener('seeked', resolve, { once: true }));
    video.currentTime = 0;
    await Promise.race([done, later(3000)]);
    if (gen !== token) return;
    if (await first(gen)) await play();
  }
  function awaitFrame(gen) {
    return new Promise((resolve, reject) => {
      let n = 0;
      const check = () => {
        if (gen !== token) {
          resolve();
          return;
        }
        if (video.error || n++ > 350) {
          reject(Error('视频无法解码。请使用 H.264 编码的 MP4 或 WebM 视频。'));
          return;
        }
        if (video.readyState >= 2 && video.videoWidth) {
          resolve();
          return;
        }
        setTimeout(check, 50);
      };
      check();
    });
  }
  async function open(kind, file, autoplay = true) {
    if (!model) {
      note(failed ? '模型尚未加载，请重新打开文件。' : '模型正在初始化，请稍候。', failed);
      return;
    }
    stop();
    const gen = token;
    $('credit').hidden = kind === 'file' || kind === 'camera';
    const matrix = ['gesture', 'matrix', 'blocked'].includes(kind);
    for (const id of ['gesture', 'matrix', 'blocked', 'demo'])
      $(id).classList.toggle('blind', kind === id);
    if (matrix) $('speed').value = '0.25';
    else if (kind !== 'camera' && kind !== 'file') $('speed').value = '1';
    write(
      'expl',
      kind === 'gesture'
        ? '模拟遮挡 0 和 3，保留手部动作。点「原片对照」看自然遮挡。'
        : kind === 'blocked'
          ? '深色块同时遮住笔头与新笔迹。预补只靠先前定位和当前手部位移。'
          : kind === 'matrix'
            ? '同一段实拍，保留自然露出的笔画。首秒为先前拍到的白板。'
            : '真迹优先，红线是临时估计。保存时排除预补和蓝线。',
    );
    note(kind === 'camera' ? '等待摄像头授权…' : '正在读取首帧，建立板书记忆…');
    try {
      let name;
      if (kind === 'camera') {
        if (!navigator.mediaDevices?.getUserMedia)
          throw Error('当前浏览器未开放摄像头，请使用 Chrome 或 Edge，或打开本地视频。');
        const s = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            facingMode: { ideal: 'environment' },
          },
        });
        if (gen !== token) {
          s.getTracks().forEach((tr) => tr.stop());
          return;
        }
        stream = s;
        $('camText').textContent = '关摄像头';
        name = '本地摄像头';
        video.srcObject = stream;
        await video.play();
        if (gen !== token) return;
        s.getVideoTracks()[0].onended = () => {
          if (gen === token) {
            stop();
            note('摄像头已断开。');
          }
        };
      } else {
        if (clips[kind]) {
          const [url, title] = clips[kind];
          video.src = url;
          name = title;
        } else {
          localURL = URL.createObjectURL(file);
          video.src = localURL;
          name = file.name;
        }
        video.load();
      }
      $('clipName').textContent = name;
      document.dispatchEvent(new CustomEvent('boardview:clip', { detail: { title: name, matrix } }));
      await awaitFrame(gen);
      if (gen !== token) return;

      if (await first(gen)) {
        if (autoplay) await play();
        else note();
      }
    } catch (e) {
      if (gen !== token) return;
      stop();
      note(
        kind === 'camera' ? '没有取得摄像头画面。请检查权限和设备占用，或先打开本地视频。' : e.message,
        true,
      );
    }
  }
  $('toggle').onclick = () => {
    if (ready) {
      if (playing) pause();
      else {
        note();
        play();
      }
    }
  };
  $('replay').onclick = replay;
  $('size').onchange = $('strategy').onchange = () => {
    if (!ready) return;
    if (!stream) replay();
    else $('clear').click();
  };
  $('clear').onclick = async () => {
    if (!ready) return;
    const resume = playing;
    pause();
    enable(false);
    seq++;
    if ((await first(token)) && resume) play();
  };
  $('open').onclick = () => {
    if (model) $('file').click();
    else note(failed ? '模型载入失败，请刷新重试。' : '模型正在初始化，请稍候。', failed);
  };
  $('file').onchange = (e) => {
    const f = e.target.files[0];
    if (f) open('file', f);
    e.target.value = '';
  };
  $('gesture').onclick = () => open('gesture');
  $('matrix').onclick = () => open('matrix');
  $('blocked').onclick = () => open('blocked');
  $('lesson').onclick = () => open('lesson');
  $('demo').onclick = () => open('demo');
  $('cam').onclick = () => {
    if (stream) {
      stop();
      $('readout').textContent = '已停止';
      note('摄像头已关闭，可打开视频或重新开始。');
    } else open('camera');
  };
  $('opacity').oninput = render;
  function display(single) {
    $('both').setAttribute('aria-pressed', String(!single));
    $('single').setAttribute('aria-pressed', String(single));
    $('screen').classList.toggle('single', single);
  }
  $('both').onclick = () => display(false);
  $('single').onclick = () => display(true);
  if (!document.fullscreenEnabled) $('fs').hidden = true;
  $('fs').onclick = () =>
    document.fullscreenElement ? document.exitFullscreen() : $('screen').requestFullscreen();
  let trial = null,
    timer = 0,
    trialLast = 28,
    holds = handHolds,
    trialRequest = 0;
  function stopTrial() {
    clearTimeout(timer);
    timer = 0;
    write('trialPlay', trial?.test.frame === trialLast ? '重播' : '继续');
  }
  function showStep(i, run = false) {
    if (!trial) return;
    stopTrial();
    i = Math.max(0, Math.min(i, trialLast));
    trial.at(i);
    $('trialStep').value = i;
    if (run && i < trialLast) {
      timer = setTimeout(() => showStep(i + 1, true), (holds[i] * 1000) / 30);
      write('trialPlay', '暂停');
    } else stopTrial();
  }
  async function trialMode(hand) {
    stopTrial();
    trial = null;
    const task = ++trialRequest;
    holds = hand ? handHolds : coveredHolds;
    trialLast = holds.length - 1;
    $('trialStep').max = trialLast;
    write('experiment', hand ? '人工遮挡对照' : '返回只看手');
    write(
      'trialHint',
      hand
        ? '实拍原画保留可见的左弧。预测只使用手部小框，轨迹在收笔时固定。'
        : '对照实验中，g 的下弯被人为盖住。只有本页使用此遮挡，实际播放器直接处理原片。',
    );
    try {
      const result = await (hand ? loadHandTrial : loadCovered)($('trialFrame'));
      if (task !== trialRequest || !$('trial').open) return;
      trial = result;
      showStep(0, true);
    } catch (e) {
      write('trialHint', '无法加载实验，请使用Chrome 或 Edge。' + e.message);
    }
  }
  $('blind').onclick = () => {
    pause();
    $('trial').showModal();
    trialMode(true);
  };
  $('experiment').onclick = () => trialMode(holds !== handHolds);
  $('trial').onclose = stopTrial;
  $('closeTrial').onclick = () => $('trial').close();
  $('trialPlay').onclick = () => {
    if (timer) stopTrial();
    else if (trial) showStep(trial.test.frame === trialLast ? 0 : trial.test.frame, true);
  };
  $('backOne').onclick = () => {
    if (trial) showStep(trial.test.frame - 1);
  };
  $('nextOne').onclick = () => {
    if (trial) showStep(trial.test.frame + 1);
  };
  $('trialStep').oninput = () => showStep(Number($('trialStep').value));
  function hold(b) {
    holding = b;
    $('hold').classList.toggle('holding', b);
    render();
  }
  $('hold').onpointerdown = (e) => {
    e.preventDefault();
    $('hold').setPointerCapture(e.pointerId);
    hold(true);
  };
  $('hold').onlostpointercapture = $('hold').onpointerup = $('hold').onpointercancel = () => hold(false);
  $('hold').oncontextmenu = (e) => e.preventDefault();
  addEventListener('keydown', (e) => {
    if (e.code === 'Space' && e.target.tagName !== 'SELECT' && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      if (!e.repeat) hold(true);
    }
  });
  addEventListener('keyup', (e) => {
    if (e.code === 'Space') hold(false);
  });
  addEventListener('blur', () => hold(false));
  $('save').onclick = () => {
    if (!board || !board.frame) return;
    bctx.putImageData(memImage, 0, 0);
    ink.paint(bctx, false);
    restored.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob),
        a = document.createElement('a');
      a.href = url;
      a.download = 'Board-' + Date.now() + '.png';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }, 'image/png');
  };
  $('helpBtn').onclick = () => $('helpDialog').showModal();
  $('close').onclick = () => $('helpDialog').close();
  $('docClose').onclick = () => $('doc').close();
  for (const [id, src] of [
    ['license', 'licenseText'],
    ['third', 'ort-notices'],
  ])
    $(id).onclick = (e) => {
      e.preventDefault();
      $('docTitle').textContent = $(id).textContent;
      $('docText').textContent = $(src).textContent;
      $('doc').showModal();
    };
  addEventListener('dragover', (e) => {
    e.preventDefault();
    $('drag').hidden = false;
  });
  addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) $('drag').hidden = true;
  });
  addEventListener('drop', (e) => {
    e.preventDefault();
    $('drag').hidden = true;
    const file = e.dataTransfer.files[0];
    if (file) open('file', file);
  });
  addEventListener('pagehide', () => {
    if (stream) stop();
    else pause();
  });
  async function init() {
    try {
      [model, core] = await Promise.all([
        readAsset('./assets/person.onnx').then(localPredictor),
        readAsset('./assets/board.wasm').then(bytes => AdaptiveBoard.load(bytes)),
      ]);
      await open('blocked', undefined, false);
    } catch (e) {
      failed = true;
      note('板书模型载入失败。请刷新重试，或使用 Chrome / Edge 浏览器。' + e.message, true);
      console.error(e);
    }
  }
  window.boardViewPlayer = {
    pause: () => stream ? stop() : pause(),
    openFile: () => $('open').click(),
    get isReady() { return ready; },
  };
  if (window.parent !== window) {
    $('open').hidden = true;
    $('clipName').hidden = true;
  }
  init();
})();
