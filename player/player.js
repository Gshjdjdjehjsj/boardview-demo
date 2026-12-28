// SPDX-License-Identifier: AGPL-3.0-only
// 板书重建在本机处理。输入帧在推理开始时冻结，重建只使用当前和过去的观测，显示有推理延迟。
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
  // The bundled whiteboard recording includes a calibration of its unmarked
  // surface. Never apply this camera reference to imports or to the webcam.
  let calibratedBlank = null, livePen = null;
  const focus = [418, 238, 212];
  const clips = {
    matrix: { name: '完整课堂', focus:[360,240,660], speed:1, file:'lecture',
      hint: '6 分钟原声长课 · 可拖动进度条。随时向右侧课程小助手提问，它会结合当前画面和已讲内容回答。' },
    regular: { name: '常规课堂', focus, speed:1, file:'matrix',
      hint: '常规短片 · 原速观看。看下排特写，试试隐藏、虚化教师，或按住空格对照真实笔迹。' },
    blocked: { name: '手势预补演示', focus, speed:0.25, file:'blocked',
      hint: '手势短片 · ¼ 速。留意 0 和 3 的临时红线及真迹校正。部分浏览器在 ¼ 速时静音，可切到 ½ 或 1 倍速。' },
  };
  const available = Object.keys(clips);
  let currentClip = null;
  const embedded = !!$('model');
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
  let lastKey = -100,
    detectorBusy = false,
    stats,
    callbackType = '',
    lastMedia = -1;
  let boardArea = null, corners = null;
  let w = 0,
    h = 0,
    busy = false,
    lastUI = 0;
  let soundOff = false;
  function sound() {
    video.muted = !!stream || soundOff;
    const silent = video.muted || video.volume === 0;
    $('mute').hidden = $('volume').hidden = !!stream;
    $('mute').title = silent ? '开启声音' : '静音';
    $('mute').setAttribute('aria-label', $('mute').title);
    $('mute').setAttribute('aria-pressed', String(silent));
    $('sound-waves').setAttribute('d',silent ? 'M16 9l6 6m0-6l-6 6' : 'M16 8q4 4 0 8M19 5q7 7 0 14');
  }
  $('volume').oninput = () => {
    video.volume = Number($('volume').value) / 100;
    soundOff = !video.volume;
    sound();
  };
  $('mute').onclick = () => {
    soundOff = !soundOff;
    if (video.volume === 0) { video.volume = 1; $('volume').value = 100; soundOff = false; }
    sound();
  };
  const recognize = localSpeechDecoder();
  let options = {mode:'local', language:'auto', token:'', proofread:true}, heard = [], speechStatus = '', speechError = '';
  const speech = new ClassroomSpeech(video, ({state,message,cue}) => {
    if (cue) heard.push(cue);
    speechStatus = message;
    if (state === 'error') speechError = message;
    document.dispatchEvent(new Event('boardview:speech'));
  });
  function resetSpeech() {
    speech.stop();
    heard = [];
    speechStatus = '';
    speechError = '';
  }
  function beginSpeech() {
    if (speech.session || !currentClip || options.mode === 'off' || options.mode === 'captions') return;
    speechError = '';
    speech.start({kind:currentClip.kind, stream, token:options.token,
      language: currentClip.matrix ? 'en' : options.language,
      transcribe: options.mode === 'local' ? recognize : undefined});
  }
  function setSpeech(next) {
    next = {proofread:true,...next};
    if (options.mode === next.mode && options.language === next.language && options.token === next.token) {
      options.proofread = next.proofread;
      return;
    }
    const lastMode = options.mode;
    options = {...next};
    // Keep prior microphone/streaming text when changing recognition language.
    const previous = heard;
    resetSpeech();
    if (stream && options.mode !== 'off') heard = previous;
    if (stream && (options.mode === 'off' || options.mode === 'captions')) {
      stream.getAudioTracks().forEach(track => track.stop());
    } else if (stream && ['off','captions'].includes(lastMode)) {
      speechError = '请重新打开摄像头以启用麦克风。';
    }
    if (playing && !speechError) beginSpeech();
  }
  function lessonAt(t) {
    const source = currentClip?.kind, kind=source==='regular'?'blocked':source, end = Math.max(0,t);
    const visible = c => c.end <= end;
    const off = options.mode === 'off';
    const live = off ? [] : heard.filter(visible);
    const checked = off ? [] : (lectureCues[kind] || []).filter(visible);
    const notes = off ? [] : (lectureNotes[kind] || []).filter(visible);
    const builtIn = !!lectureCues[kind] && (options.proofread || options.mode === 'captions');
    // Checked timestamps replace recognition errors in the two bundled clips.
    // Keep raw live recognition separate, so it can also be audited in the UI.
    return {cues:builtIn ? checked : live, notes:builtIn ? notes : [], live, builtIn, mode:options.mode,
      message:speechError || speechStatus, error:speechError};
  }
  function freezeJpeg(canvas) {
    if (!canvas) return null;
    const shot = document.createElement('canvas');
    const scale = Math.min(1,1280/canvas.width,900/canvas.height);
    shot.width = Math.round(canvas.width * scale);
    shot.height = Math.round(canvas.height * scale);
    context(shot).drawImage(canvas,0,0,shot.width,shot.height);
    for (const q of [.83,.67,.48,.31]) {
      const jpeg = shot.toDataURL('image/jpeg',q);
      if (jpeg.length < 550000) return jpeg;
    }
    throw Error('画面过大，请降低处理分辨率后再提问。');
  }
  function captureQuestion(includeImage = true, rawOnly = false) {
    if (seeking) throw Error('请等跳转完成后再提问。');
    if (!ready || !board?.frame) throw Error('请等课堂首帧加载完成后再提问。');
    const time = video.ended && Number.isFinite(video.duration) ? video.duration : Math.max(0,prevTime);
    if (rawOnly) return {time, rawImage:includeImage ? freezeJpeg(raw) : undefined};
    const clean = includeImage ? cleanBoard() : null;
    const boardMatches = includeImage && currentClip.matrix ?
      visualLookup(currentClip.kind, time, rctx.getImageData(0,0,w,h).data,
        bctx.getImageData(0,0,w,h).data,w,h) : [];
    return {time, boardMatches, image: includeImage ? freezeJpeg(clean) : undefined,
      rawImage: includeImage ? freezeJpeg(raw) : undefined};
  }
  function write(id, value) {
    const e = $(id);
    if (e.textContent !== value) e.textContent = value;
  }
  function updateStats(force = false) {
    if (!stats || !board) return;
    const now = performance.now();
    if (!force && now - lastUI < 170) return;
    lastUI = now;
    write('pending', stats.pending + ' 格');
    $('pendingStat').classList.toggle('waiting', stats.pending > 0);
    write('frames', stats.frames + ' 帧');
    write('calls', stats.calls + ' 次');
    write('area', Math.round(stats.lastVisit * 100) + '%');
  }

  function note(s = '', bad = false) {
    $('msg').hidden = !s;
    $('msg').textContent = s;
    $('msg').classList.toggle('bad', bad);
  }
  function bytes(id) {
    const source = $(id).textContent.trim();
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(source);
    const bin = atob(source), arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }
  async function readAsset(path, id) {
    if (embedded) return bytes(id);
    const response = await fetch(path);
    if (!response.ok) throw Error('无法读取 ' + path + '。');
    return new Uint8Array(await response.arrayBuffer());
  }
  const icon = (active) => {
    $('playIcon').setAttribute('href', active ? '#pause' : '#play');
    $('toggle').title = active ? '暂停' : '播放';
    $('toggle').setAttribute('aria-label', $('toggle').title);
  };
  function stamp(t) {
    const sec = Math.max(0, Math.floor(t * 10));
    const mm = String(Math.floor(sec / 600)).padStart(2, '0');
    const ss = String(Math.floor(sec / 10) % 60).padStart(2, '0');
    return mm + ':' + ss + (video.duration < 10 ? '.' + (sec % 10) : '');
  }
  // The range controls the same media element that drives audio, captions and
  // both canvas pairs. Only one worker owns the decoder. New requests retire
  // any old inference before it can publish a board or resume playback.
  const slider = $('seek');
  let seeking = null, dragging = false, archive = null;
  let shortStart = null, shortSheet = null, jumpedShort = false;
  function playableRange() {
    return !stream && Number.isFinite(video.duration) && video.duration > 0;
  }
  function showRange(t) {
    const total = video.duration;
    slider.disabled = !(ready || seeking) || !playableRange();
    slider.max = String(playableRange() ? total : 1);
    if (playableRange()) {
      slider.value = String(Math.min(total,Math.max(0,t)));
      slider.setAttribute('aria-valuetext', stamp(t)+' / '+stamp(total));
    } else slider.value = '0';
  }
  video.addEventListener('durationchange',()=>showRange(seeking?.target ?? Math.max(0,prevTime)));
  function clearPosition() {
    seeking = null;
    dragging = false;
    shortStart = null;
    shortSheet?.close?.();
    shortSheet = null;
    slider.disabled = true;
    slider.value = '0';
  }
  // Seeking into a hidden stroke needs the preceding hand movement. Use tiles
  // from that same input only, never the unmasked partner or a future frame.
  async function handSheet(kind,gen) {
    if (shortSheet || typeof createImageBitmap !== 'function') return shortSheet;
    if (!$(`warm-${kind}`)) return null;
    try {
      const image = await createImageBitmap(new Blob([bytes('warm-'+kind)],{type:'image/webp'}));
      if (gen !== token) { image.close?.(); return null; }
      shortSheet = image;
    } catch { /* A browser without WebP can still seek and resume tracking. */ }
    return shortSheet;
  }
  function warmHand(sheet,t) {
    const n=Math.min(226,Math.floor(t*30+1e-6));
    if (!sheet || !n || !shortStart || w<420) return;
    const x=Math.round(292*w/1280), y=Math.round(146*h/720);
    const cw=Math.round(248*w/1280), ch=Math.round(180*h/720);
    const patch=document.createElement('canvas');
    patch.width=cw; patch.height=ch;
    const g=context(patch,true);
    const rawFrame=shortStart.pixels.slice();
    // Sparse earlier observations recover previously exposed entries, then
    // consecutive samples re-establish the actual grip and pen trajectory.
    const start=Math.max(1,n-34);
    // Expand the exposure check to the writing area, since a jump skips
    // the pen positions that normally keep individual tiles under review.
    // Only RGB measurements from this clip may enter the observed layer.
    for (let v=Math.floor(h*165/720);v<h*260/720;v+=8)
      for(let u=Math.floor(w*348/1280);u<w*486/1280;u+=8)
        ink.tiles.set(v*w+u,t+ink.maxHold);
    for (let i=1; i<n; i++) {
      if(i<start && i%9!==0) continue;
      g.drawImage(sheet, (i%16)*248, Math.floor(i/16)*180, 248,180,0,0,cw,ch);
      const a=g.getImageData(0,0,cw,ch).data;
      for(let row=0;row<ch;row++)
        rawFrame.set(a.subarray(row*cw*4,(row+1)*cw*4),4*((y+row)*w+x));
      const s=i/30;
      if (i>=start) follow.update(rawFrame,board.mem,s,board.core);
      ink.update(rawFrame,board.mem,s,i>=start ? follow.point : null);
    }
  }
  // After a seek, the temporal gate has not yet seen enough frames to accept
  // every part of a tightly curved stroke. Inspect overlapping patches in
  // the short clips' writing area. Only a clear view with paper all around
  // may replace missing or quantized edges with the exact current RGB.
  function exposedInk(rawPixels) {
    if(!shortStart || !jumpedShort || board.roi || w<420) return;
    const s=w/1280, size=Math.max(4,Math.round(12*s)), pad=Math.round(8*s);
    const left=Math.floor(343*s),right=Math.ceil(496*s);
    const top=Math.floor(161*s),bottom=Math.ceil(264*s);
    const mem=board.mem;
    for(let y=top;y<bottom;y+=size) for(let x=left;x<right;x+=size) {
      let clear=true, light=0,total=0;
      for(let v=y-pad;clear && v<y+size+pad;v++) {
        for(let i=(v*w+x-pad)*4,stop=i+(size+2*pad)*4;i<stop;i+=4) {
          const r=rawPixels[i],g=rawPixels[i+1],b=rawPixels[i+2];
          if(r<64 || b>r+10 || (g<96 && (r-g<17 || g-b>18))) {
            clear=false;break;
          }
          total++;
          if(g>122) light++;
        }
      }
      if(!clear || light<total*.63) continue;
      for(let v=y;v<y+size;v++) {
        for(let k=v*w+x,stop=k+size;k<stop;k++) {
          const j=k*4, r=rawPixels[j],g=rawPixels[j+1],b=rawPixels[j+2];
          const seen=ink.observed.get(k);
          // Feather the light paper fringe, never the stroke core.
          const a=Math.max(0,Math.min(1,(141-g)/23,(r-g-11)/9));
          if(!a && !seen) continue;
          for(let c=j;c<j+3;c++) mem[c]+=a*(rawPixels[c]-mem[c]);
          if(seen) {seen.r=mem[j];seen.g=mem[j+1];seen.b=mem[j+2];}
        }
      }
    }
  }
  async function decodeAt(t,valid) {
    if(Math.abs(video.currentTime-t)>0.0001) video.currentTime=t;
    const deadline=performance.now()+7000;
    while(valid() && (video.seeking || video.readyState<2)) {
      if(video.error || performance.now()>deadline) throw Error('无法定位这一帧，请重新选择播放位置。');
      await later(12);
    }
  }
  async function seekLoop(job) {
    try {
      while(job===seeking && job.gen===token) {
        const {rev,target:t,final}=job;
        const valid=()=>job===seeking && job.gen===token && rev===job.rev;
        await decodeAt(t,valid);
        if(!valid()) continue;
        while((busy||detectorBusy) && valid()) await later(12);
        if(!valid()) continue;
        const sheet=final && shortStart && t>0 ? await handSheet(currentClip.kind,job.gen) : null;
        if(!valid()) continue;
        resetMemory();
        jumpedShort=!!shortStart && t>0;
        if (job.pin !== undefined) follow.pin=job.pin;
        if (board.blank && t>0 && $('board-history')) {
          archive ||= new BoardHistory(bytes('board-history'));
          archive.restore(board,t);
        } else if (shortStart && t>0 && shortStart.pixels.length===w*h*4) {
          board.update(shortStart.pixels,shortStart.mask,0);
          warmHand(sheet,t);
        }
        ictx.drawImage(video,0,0,w,h);
        rctx.drawImage(sampleCanvas,0,0);
        if(!final) {
          commit(null,t);
          // Dragging only needs a visual preview. The released position gets
          // a fresh person mask and is the only one sent to the assistant.
          await later(30);
          if(!valid()) continue;
          return false;
        }
        const ok=await infer(t);
        if(!valid()) continue;
        if(!ok) throw Error('这一帧暂时无法处理，请重新选择播放位置。');
        lastMedia=t;
        seeking=null;
        enable(true);
        progress(t);
        heard=heard.filter(c=>c.end<=t);
        speech.seek(t);
        if (t>0 || job.resume) beginSpeech();
        document.dispatchEvent(new CustomEvent('boardview:seek',{detail:{time:t}}));
        note();
        if(job.resume && t<video.duration && job.gen===token) await play();
        return true;
      }
      return false;
    } catch (err) {
      if(job===seeking && job.gen===token) {
        seeking=null;
        pause();
        speech.seek(Math.max(0,prevTime));
        enable(true);
        progress(Math.max(0,prevTime));
        note(err.message,true);
      }
      return false;
    } finally {
      job.task=null;
    }
  }
  function jump(value,final=true) {
    if ((!ready && !seeking) || !playableRange() || !Number.isFinite(value)) return Promise.resolve(false);
    const target=Math.max(0,Math.min(value,video.duration));
    if(!seeking) {
      seeking={gen:token,rev:0,resume:playing,pin:follow?.pin,task:null};
      speech.suspend();
      pause();
      enable(false);
      note();
    }
    const job=seeking;
    if(job.task && job.final===final && job.target===target) return job.task;
    job.rev++;
    job.target=target;
    job.final=final;
    seq++;
    progress(target);
    if (!job.task) job.task=seekLoop(job);
    return job.task;
  }
  slider.onpointerdown=()=>{dragging=true;};
  slider.oninput=()=>jump(Number(slider.value),!dragging);
  slider.onchange=()=>{dragging=false;return jump(Number(slider.value));};
  function endDrag() {
    dragging=false;
    if(seeking && !seeking.final) return jump(Number(slider.value));
  }
  slider.onpointerup=slider.onpointercancel=slider.onlostpointercapture=endDrag;
  slider.onblur=endDrag;
  window.addEventListener('pointerup',endDrag);
  window.addEventListener('pointercancel',endDrag);
  slider.onkeydown=e=>{
    if(slider.disabled) return;
    const step=video.duration<15 ? 1/30 : (e.shiftKey ? 1 : 5);
    const t=seeking?.target??Math.max(prevTime,0);
    const positions={ArrowLeft:t-step, ArrowRight:t+step,ArrowUp:t+step,ArrowDown:t-step,
      PageUp:t+video.duration/10,PageDown:t-video.duration/10,Home:0,End:video.duration};
    if (!Object.hasOwn(positions,e.key)) return;
    e.preventDefault();
    return jump(positions[e.key]);
  };
  function progress(t) {
    showRange(t);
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
  // Most browsers share the WASM array with ImageData. Some canvas
  // implementations copy it, so refresh their backing store before drawing.
  function frameBuffer(view) {
    const image = new ImageData(view, w, h);
    if (image.data.buffer === view.buffer && image.data.byteOffset === view.byteOffset)
      return () => image;
    return () => { image.data.set(view); return image; };
  }
  function render() {
    const percent = holding ? 100 : Number($('opacity').value);
    write('val', percent + '%');
    for (const b of document.querySelectorAll('[data-alpha]'))
      b.setAttribute('aria-pressed', String(Number(b.dataset.alpha) === percent && (percent !== 38 || $('soft').checked)));
    if (!board || !board.frame || !follow) return;
    octx.globalAlpha = 1;
    if (percent === 100) octx.drawImage(raw, 0, 0);
    else if (percent === 0) octx.putImageData(memImage(), 0, 0);
    else {
      board.core.compose(percent, $('soft').checked ? 1 : 0);
      octx.putImageData(preview(), 0, 0);
    }
    if (percent < 100) {
      if (livePen && !follow.manual && $('draft').checked)
        livePen.paint(octx, 1 - percent / 100);
      ink.paint(octx, $('draft').checked, 1 - percent / 100);
      if ($('pointer').checked) follow.paint(octx);
      if ($('stateLayer').value) board.drawStates(octx, $('stateLayer').value);
    }
    if ($('lens').checked) {
      if (follow.pin?.guided) {
        // The fixed-camera lecture moves from the left heading to the worked
        // example below it and then to the right column. These view centres
        // never seed the tracker. Clicking any pane cancels the preset.
        const phase = Math.min(1, Math.max(0,(prevTime - 50)/1.2));
        const pan = phase*phase*(3-2*phase);
        const [x,y,span] = prevTime < 103 ? [360,240+123*pan,660+40*pan] :
          prevTime < 185 ? [840,240,720] : prevTime < 248 ? [840,353,730] : [870,458,810];
        follow.pin = {x:x*w/1280, y:y*h/720, zoom:1280/span, guided:true};
      }
      focusRect = follow.region(follow.pin?.zoom || 4.75, rzoom.canvas.width / rzoom.canvas.height);
      rzoom.drawImage(raw, ...focusRect, 0, 0, rzoom.canvas.width, rzoom.canvas.height);
      ozoom.drawImage(result, ...focusRect, 0, 0, rzoom.canvas.width, rzoom.canvas.height);
    }
    $('follow').setAttribute('aria-pressed', String(!follow.pin));
    const visible = $('draft').checked && percent < 100;
    let label = '实拍板书', phase = 'idle';
    if (selecting) label = handMode ? (penOrigin ? '再点手部特征' : '先点落笔位置') : '请在原画点笔尖';
    else if (percent === 100) label = '原画对照';
    else if (visible && !follow.manual && livePen?.lines.length) {
      label = '手势预补中';
      phase = 'draft';
    } else if (visible && ink.smooth && ink.align.size) {
      label = '真迹校正中';
      phase = 'align';
    } else if (visible && ink.draft.size) {
      label = stats.hand && stats.contact ? '手势预补中' : '等待露出';
      phase = 'draft';
    } else if (ink.phase === 'seen') {
      label = '已看清笔迹';
      phase = 'seen';
    } else if (percent > 0) label = $('soft').checked ? '人物虚化' : '人物淡显';
    else if (follow.manual) label = '手动跟踪中';
    else if (stats.contact) label = '跟随书写';
    $('trailStatus').dataset.phase = phase;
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
      restartAfterChange();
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
    restartAfterChange();
  };
  let userSetSpeed = false;
  $('speed').onchange = () => {
    userSetSpeed = true;
    if (!stream) {
      video.playbackRate = Number($('speed').value);
      if (video.playbackRate < 0.5) note('部分浏览器在 ¼ 速时会暂停声音，可切回半速或原速。');
      else if ($('msg').textContent.includes('¼ 速')) note();
    }
  };
  for (const b of document.querySelectorAll('[data-alpha]'))
    b.onclick = () => {
      $('opacity').value = b.dataset.alpha;
      if (b.dataset.alpha === '38') $('soft').checked = true;
      render();
    };
  function resetMemory() {
    jumpedShort=false;
    corners = null;
    $('selectBoard').textContent = '框选板面';
    $('legend').hidden = $('stateLayer').value !== 'events';
    const rate = Math.min(1, Number($('size').value) / Math.max(video.videoWidth, video.videoHeight));
    w = Math.max(2, Math.round(video.videoWidth * rate));
    h = Math.max(2, Math.round(video.videoHeight * rate));
    for (const c of [raw, result, sampleCanvas, restored]) {
      c.width = w;
      c.height = h;
    }
    let roi = null;
    if (boardArea) {
      const [x, y, endX, endY] = boardArea.map((v, i) => Math.round(v * (i % 2 ? h : w)));
      roi = [x, y, endX - x, endY - y];
    }
    // The board archive checks erasures separately. InkDraft can show strong
    // camera evidence on the current frame before the archive accepts it.
    const calibrated = currentClip?.kind === 'matrix' && !!$('blank-board');
    const reference = calibrated ? (calibratedBlank ||= bytes('blank-board')) : null;
    board = new AdaptiveBoard(core, w, h, 3, roi, reference);
    livePen = board.blank ? new LivePen(w,h) : null;
    lastKey = -100;
    lastMedia = -1;
    playbackMs = 0;
    playbackStart = null;
    stats = window.boardStats = {
      clip: currentClip?.kind,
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
    $('frames').textContent = '0 帧';
    $('calls').textContent = '0 次';
    $('area').textContent = '—';
    memImage = frameBuffer(board.mem);
    preview = frameBuffer(new Uint8ClampedArray(core.memory.buffer, core.preview_ptr(), w * h * 4));
    ink = new InkDraft(w, h);
    ink.smooth = $('smooth').checked;
    follow = new FollowPen(w, h);
    const focus = clips[currentClip?.kind]?.focus;
    if (focus) {
      const [x, y, width] = focus;
      follow.pin = { x: x * w / 1280, y: y * h / 720, zoom: 1280 / width, guided: currentClip.kind === 'matrix' };
    }
    markState(false);
    stats.tracked = 0;
    $('speed').disabled = !!stream;
    video.playbackRate = stream ? 1 : Number($('speed').value);
    $('coverage').textContent = '正在建立板书记忆…';
    prevTime = -1;
    lastUI = 0;
    updateStats(true);
  }
  function enable(ok) {
    ready = ok;
    showRange(seeking?.target ?? Math.max(0,prevTime));
    $('stateLayer').disabled = !ok;
    $('selectBoard').disabled = !ok;
    $('fullBoard').disabled = $('selectBoard').disabled || !boardArea;
    $('size').disabled = !ok;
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
    clearPosition();
    boardArea = corners = null;
    currentClip = null;
    resetSpeech();
    document.dispatchEvent(new Event('boardview:reset'));
    pause();
    token++;
    seq++;
    dropStream();
    board = null;
    memImage = null;
    prevTime = lastMedia = -1;
    holding = false;
    ink = null;
    livePen = null;
    follow = null;
    markState(false);
    preview = null;
    $('hold').classList.remove('holding');
    write('coverage', '等待新画面');
    write('trailStatus', '等待画面');
    $('trailStatus').dataset.phase = 'idle';
    write('time', '00:00 / 00:00');
    $('progress').style.width = '0%';
    write('frames', '0 帧');
    write('calls', '0 次');
    write('area', '—');
    write('pending', '0 格');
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
      try {
        const met = commit(null, t, rctx);
        if (met.review && !detectorBusy && lastKey !== Infinity) refreshMask(t);
      } catch (e) {
        pause();
        note('更新失败，' + e.message, true);
        return;
      }
    }
    schedule();
  }
  video.addEventListener('ended', async () => {
    if(seeking || !ready || !video.ended) return;
    progress(video.duration);
    pause();
    if (stats && playbackMs > 0) stats.active_ms = playbackMs;
    // A recent detector result may still be in flight at the end of a short clip.
    // Recheck the last displayed image once without counting an extra playback frame.
    if (follow) {
      follow.cancel();
      livePen?.reset();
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
    track.reviews++;
    updateStats(true);
    try {
      const solids = mem.solidForeground();
      const mask = await model.detect(raw);
      if (gen === token && mem === board) {
        board.receive(mask, t, solids);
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
    const met = board.update(im.data, mask, t);
    stats.frames++;
    stats.sceneResets = board.core.resets();
    stats.lastVisit = met.visit ?? 1;
    stats.grid += stats.lastVisit;
    stats.pending = met.pending || 0;
    stats.maxPending = Math.max(stats.pending, stats.maxPending);
    if (t===0 && mask && (currentClip?.kind==='regular' || currentClip?.kind==='blocked'))
      shortStart={pixels:im.data.slice(),mask:mask.slice()};
    if (board.frame === 1) {
      rctx.drawImage(sampleCanvas, 0, 0);
      progress(t);
    }
    follow.update(im.data, board.mem, t, board.core);
    stats.tracked = follow.good;
    if (met.sceneChange) {
      ink.reset();
      follow.cancel();
      follow.det.last = null;
    } else if (!livePen || follow.manual) ink.update(im.data, board.mem, t, follow.point);
    exposedInk(im.data);
    const hand = livePen && !follow.manual ? livePen.update(im.data, board.blank, t, board.mem) : null;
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
    if (livePen && !follow.manual) {
      stats.hand = !!hand;
      stats.contact = !!hand?.contact;
      stats.gripOnly = !!hand;
      stats.point = hand ? [hand.x, hand.y] : null;
      stats.provisional = livePen.lines.length;
      stats.stage = stats.provisional ? 'draft' : stats.contact ? 'tracked' : 'idle';
    }
    prevTime = t;
    render();
    stats.ms += performance.now() - start;
    coverage(met);
    updateStats(board.frame === 1 || !playing);
    return met;
  }
  function coverage(met) {
    const text = board?.blank ? '空板已校准 · 实拍笔迹优先' : met.sceneChange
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
      const start = performance.now();
      track.calls++;
      const mask = await model.detect(sampleCanvas);
      track.ready++;
      track.wait += performance.now() - start;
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
    if(seeking) return;
    if (!stream && (video.ended || (playableRange() && prevTime>=video.duration))) return replay();
    const gen = token;
    try {
      await video.play();
      if (gen !== token || seeking) return;
      if (playbackStart === null) playbackStart = performance.now();
      playing = true;
      beginSpeech();
      icon(true);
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
    resetSpeech();
    prevTime = -1;
    document.dispatchEvent(new Event('boardview:reset'));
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
    const clip = clips[kind];
    const name = clip?.name ?? file?.name ?? '本地摄像头';
    const mode = kind === 'blocked' ? 'blocked' : 'regular';
    currentClip = { kind, mode, name, file: file || null, matrix: !!clip };
    for (const id of available)
      $(id).setAttribute('aria-pressed', String((clip ? kind : mode) === id));
    if (clip) {
      userSetSpeed = false;
      $('speed').value = String(clip.speed);
      $('draft').checked = $('smooth').checked = $('lens').checked = $('soft').checked = true;
      $('pointer').checked = false;
      $('screen').classList.remove('lenses-off');
      display(false);
    } else if (kind === 'file' && !userSetSpeed) $('speed').value = '1';
    $('opacity').value = '0';
    $('stateLayer').value = '';
    write('clipName', name);
    write('expl', clip?.hint ?? '常规课堂使用原始输入。请固定机位，先拍清板面。红线为临时估计，保存时只保留已确认的板书。');
    document.dispatchEvent(new CustomEvent('boardview:clip', { detail: currentClip }));
    note(kind === 'camera' ? '等待摄像头授权…' : '正在读取首帧，建立板书记忆…');
    try {
      if (kind === 'camera') {
        if (!navigator.mediaDevices?.getUserMedia)
          throw Error('当前浏览器未开放摄像头，请使用 Chrome 或 Edge，或打开本地视频。');
        const media = {
          audio: ['local','server'].includes(options.mode) && {echoCancellation:true, noiseSuppression:true},
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            facingMode: { ideal: 'environment' },
          },
        };
        let s;
        try { s = await navigator.mediaDevices.getUserMedia(media); }
        catch (e) {
          if (gen !== token || !media.audio) throw e;
          s = await navigator.mediaDevices.getUserMedia({video:media.video, audio:false});
        }
        if (gen !== token) {
          s.getTracks().forEach((tr) => tr.stop());
          return;
        }
        stream = s;
        sound();
        $('camText').textContent = '关摄像头';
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
        sound();
        if (clip && !embedded) video.src = './samples/' + clip.file + '.mp4';
        else {
          const source = clip ? new Blob([bytes(kind + 'Data')], { type: 'video/mp4' }) : file;
          localURL = URL.createObjectURL(source);
          video.src = localURL;
        }
        video.load();
      }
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
  $('size').onchange = restartAfterChange;
  function restartAfterChange() {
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
  for (const id of available) $(id).onclick = () => open(id);
  $('cam').onclick = () => {
    if (stream) {
      stop();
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
    if (e.code === 'Space' && !e.target.matches('select,input,button,summary') && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      if (!e.repeat) hold(true);
    }
  });
  addEventListener('keyup', (e) => {
    if (e.code === 'Space' && holding) hold(false);
  });
  addEventListener('blur', () => hold(false));
  function cleanBoard() {
    if (!ready || !board?.frame || !ink) return null;
    bctx.putImageData(memImage(), 0, 0);
    ink.paint(bctx, false);
    return restored;
  }
  $('save').onclick = () => {
    cleanBoard()?.toBlob((blob) => {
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
        readAsset('./assets/person.onnx', 'model').then(localPredictor),
        readAsset('./assets/board.wasm', 'kernel').then(bytes => AdaptiveBoard.load(bytes)),
      ]);
      for (const id of [...available, 'open', 'cam']) $(id).disabled = false;
      document.dispatchEvent(new Event('boardview:ready'));
      const standalone = embedded && window.parent === window && location.hash === '#player';
      if (standalone) soundOff = true;
      await open('matrix', undefined, standalone);
    } catch (e) {
      failed = true;
      note('板书模型载入失败。请刷新重试，或使用 Chrome / Edge 浏览器。' + e.message, true);
      console.error(e);
    }
  }
  window.boardViewPlayer = {
    pause: () => { if(seeking) seeking.resume=false; return stream ? stop() : pause(); },
    seek: seconds => jump(seconds),
    openFile: () => $('open').click(),
    openVideo: file => open('file', file),
    snapshot: () => freezeJpeg(cleanBoard()),
    captureQuestion, lessonAt, setSpeech,
    flushSpeech: time => speech.flush(time),
    get time() { return video.ended && Number.isFinite(video.duration) ? video.duration : Math.max(0, prevTime); },
    get clip() { return currentClip; },
    get canOpen() { return !!model; },
    get isReady() { return ready; },
  };
  if (window.parent !== window) $('open').hidden = true;
  else document.querySelector('.more').open = true;
  for (const id of [...available, 'open', 'cam']) $(id).disabled = true;
  init();
})();
