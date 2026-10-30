/* rtsp — 도킹형 플로팅 RTSP 플레이어. 백엔드 fMP4 remux → MSE. 드래그/리사이즈, PiP·팝업 분리, 설정 저장.
   포인트클라우드 겹치기: 설정에서 클라우드·CameraInfo 토픽을 고르면 TF 로 카메라 frame 에 옮겨 영상 위에 찍는다. */
import { el } from '../lib/dom.js';
import { toast } from '../lib/modal.js';
import { openStream, decodeCloud, isCloudType } from '../lib/stream.js';
import { state } from '../lib/state.js';
import { projectCloud, poseOf, isLinked, rangeColor } from '../lib/project.js';

const OVERLAY_MS = 100;   // 겹치기 다시 그리는 주기

const CFG = 'rdash.rtsp.cfg';
let panel = null;   // 싱글톤 — 뷰 전환해도 상주

function load() {
  try { return JSON.parse(localStorage.getItem(CFG)) || {}; } catch (_) { return {}; }
}
function save(c) {
  try { localStorage.setItem(CFG, JSON.stringify(c)); } catch (_) { /* */ }
}

export function rtsp() {
  if (panel) { panel.style.display = ''; return; }   // 이미 있으면 다시 보이기만
  panel = build();
  document.body.append(panel);
}

function build() {
  const cfg = Object.assign({ url: 'rtsp://100.88.16.17:8554/scan', presets: [], x: 0, y: 0, w: 420, h: 260, lowLatency: true }, load());

  // ── MSE 재생 엔진 — 지정한 video 엘리먼트에 스트림을 붙인다(도킹/팝업이 각자 video 소유) ──
  const video = el('video', { autoplay: true, muted: true, playsinline: true, style: 'width:100%;height:100%;background:#000;object-fit:contain;display:block' });
  // PiP 진입 시 도킹 패널을 숨긴다 — 패널을 닫아 video 가 사라지면 PiP 도 멈추므로 아예 못 닫게.
  // 이탈 시 다시 보이고, 멈췄으면 재생 재개.
  const keepPlaying = () => { if (video.paused) video.play().catch(() => {}); };
  video.addEventListener('enterpictureinpicture', () => { if (panel) panel.style.display = 'none'; setTimeout(keepPlaying, 100); });
  video.addEventListener('leavepictureinpicture', () => { if (panel) panel.style.display = ''; setTimeout(keepPlaying, 100); });
  let target = video;   // 현재 재생 대상 (도킹 video 또는 팝업 video)
  let stream = null, ms = null, sb = null, queue = [];
  const flush = () => { if (!sb || sb.updating || !queue.length) return; try { sb.appendBuffer(queue.shift()); } catch (_) { queue = []; } };
  const stop = () => {
    if (stream) { stream.close(); stream = null; }
    try { if (ms && ms.readyState === 'open') ms.endOfStream(); } catch (_) { /* */ }
    sb = null; queue = [];
  };
  const play = (u, vid) => {
    stop();
    if (vid) target = vid;
    u = (u || cfg.url || '').trim();
    if (!u) { toast('RTSP 주소를 입력하세요', 'err'); return; }
    cfg.url = u; save(cfg);
    setStatus('연결 중…');
    ms = new MediaSource();
    target.src = URL.createObjectURL(ms);
    ms.addEventListener('sourceopen', () => {
      try { sb = ms.addSourceBuffer('video/mp4; codecs="avc1.42E01F"'); } catch (e) { setStatus('코덱 오류: ' + e.message); return; }
      sb.mode = 'sequence';
      sb.addEventListener('updateend', () => {
        flush();
        if (!target.buffered.length || target.paused) return;
        const end = target.buffered.end(target.buffered.length - 1);
        const lag = end - target.currentTime;
        // 저지연 — 뒤처진 만큼 재생속도로 따라잡고, 크게 밀렸을 때만 점프(잦은 seek 은 PiP 등 별도 렌더를 방해)
        if (cfg.lowLatency) {
          if (lag > 1.5) { target.currentTime = end - 0.25; target.playbackRate = 1; }
          else if (lag > 0.6) target.playbackRate = 1.1;
          else if (lag < 0.35) target.playbackRate = 1;
          setStatus(`지연 ${lag.toFixed(1)}s`);
        } else if (target.playbackRate !== 1) target.playbackRate = 1;
        const old = target.currentTime - 20;
        if (!sb.updating && target.buffered.start(0) < old) { try { sb.remove(0, old); } catch (_) { /* */ } }
      });
      let first = true;
      stream = openStream('/rtsp?url=' + encodeURIComponent(u), (data) => {
        if (!(data instanceof ArrayBuffer)) return;
        if (first) { first = false; setStatus(''); }
        queue.push(new Uint8Array(data, 4));
        flush();
      });
    }, { once: true });
    target.play().catch(() => {});
  };

  // ── 헤더 (드래그 핸들 + 버튼) ──
  const title = el('span', { style: 'flex:1;font-size:12px;color:var(--dim);cursor:move;user-select:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, '📺 RTSP');
  const status = el('span', { style: 'font-size:11px;color:var(--accent)' });
  const setStatus = (t) => { status.textContent = t; };
  const btn = (label, ttl, fn) => el('button', { title: ttl, onclick: fn, style: 'background:none;border:0;color:var(--fg);cursor:pointer;font-size:13px;padding:0 4px' }, label);

  const header = el('div', { style: 'display:flex;align-items:center;gap:2px;padding:4px 6px;background:var(--panel);border-bottom:1px solid var(--line)' },
    title, status,
    btn('⚙', '설정', () => toggleCfg()),
    btn('⧉', 'PiP (다른 앱 위에)', () => { try { video.requestPictureInPicture(); } catch (_) { toast('PiP 미지원 브라우저', 'err'); } }),
    btn('⊞', '새 창으로', () => popOut()),
    btn('✕', '닫기', () => { stop(); stopOverlay(); panel.remove(); panel = null; }));

  // ── 설정 패널 ──
  const urlInput = el('input', { value: cfg.url, placeholder: 'rtsp://…', style: 'flex:1;min-width:0;font-size:12px' });
  urlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); play(urlInput.value); } });
  const presetSel = el('select', { style: 'font-size:11px;max-width:120px', onchange: () => { if (presetSel.value) { urlInput.value = presetSel.value; play(presetSel.value); } } });
  const refreshPresets = () => {
    presetSel.innerHTML = '';
    presetSel.append(el('option', { value: '' }, '프리셋…'));
    (cfg.presets || []).forEach((p) => presetSel.append(el('option', { value: p }, p)));
  };
  refreshPresets();
  const lowLat = el('input', { type: 'checkbox' });
  lowLat.checked = cfg.lowLatency;
  lowLat.onchange = () => { cfg.lowLatency = lowLat.checked; save(cfg); };

  const cfgPanel = el('div', { style: 'display:none;padding:6px;background:var(--card);border-bottom:1px solid var(--line);font-size:11px' },
    el('div', { style: 'display:flex;gap:4px;margin-bottom:4px' },
      urlInput,
      el('button', { class: 'act', style: 'font-size:11px', onclick: () => play(urlInput.value) }, '▶'),
      el('button', { title: '이 주소를 프리셋에 저장', style: 'font-size:11px', onclick: () => { const u = urlInput.value.trim(); if (u && !cfg.presets.includes(u)) { cfg.presets.push(u); save(cfg); refreshPresets(); toast('프리셋 저장', 'ok'); } } }, '＋')),
    el('div', { style: 'display:flex;align-items:center;gap:6px' },
      presetSel,
      el('button', { title: '선택 프리셋 삭제', style: 'font-size:11px', onclick: () => { const v = presetSel.value; if (v) { cfg.presets = cfg.presets.filter((p) => p !== v); save(cfg); refreshPresets(); } } }, '－'),
      el('label', { style: 'margin-left:auto;display:flex;align-items:center;gap:3px;cursor:pointer' }, lowLat, '저지연')));
  // ── 포인트클라우드 겹치기 설정 — 토픽 목록은 설정을 열 때 새로 채운다 ──
  const cloudSel = el('select', { style: 'font-size:11px;max-width:150px', onchange: () => { cfg.cloud = cloudSel.value; save(cfg); subOverlay(); } });
  const camSel = el('select', { style: 'font-size:11px;max-width:150px', onchange: () => { cfg.caminfo = camSel.value; save(cfg); subOverlay(); } });
  const fillSel = (sel, label, is_match, value) => {
    sel.innerHTML = '';
    sel.append(el('option', { value: '' }, label));
    state.items.filter((i) => i.kind === 'topic' && is_match(i.ty)).forEach((i) => sel.append(el('option', { value: i.name }, i.name)));
    sel.value = value || '';
  };
  cfgPanel.append(el('div', { style: 'display:flex;align-items:center;gap:4px;margin-top:4px' }, '겹치기', cloudSel, camSel));
  const toggleCfg = () => {
    fillSel(cloudSel, '(포인트클라우드 끔)', isCloudType, cfg.cloud);
    fillSel(camSel, '(CameraInfo)', (ty) => /CameraInfo/.test(ty || ''), cfg.caminfo);
    cfgPanel.style.display = cfgPanel.style.display === 'none' ? '' : 'none';
  };

  // ── 비디오 영역 + 겹치기 캔버스 + 리사이즈 핸들 ──
  const ov = el('canvas', { style: 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;background:transparent;border:0;border-radius:0' });   // 전역 canvas 배경이 영상을 덮지 않게
  const vidWrap = el('div', { style: 'position:relative;flex:1;min-height:0;background:#000' }, video, ov);
  let cloud = null, cloudFrame = '', cam = null, tfFrames = {}, ovStreams = [], ovTimer = null;
  const drawOverlay = () => {
    const W = vidWrap.clientWidth, H = vidWrap.clientHeight, vw = video.videoWidth, vh = video.videoHeight;
    ov.width = W;
    ov.height = H;
    const c = ov.getContext('2d');
    if (!cloud || !cam || !cam.K || cam.K.length !== 9 || !vw) return;
    const camFrame = cam.frame_id || '';
    if (!isLinked(tfFrames, cloudFrame, camFrame)) {
      c.fillStyle = '#e2c85a';
      c.font = '12px monospace';
      c.fillText(`TF 없음: ${cloudFrame || '?'} → ${camFrame || '?'}`, 8, 16);
      return;
    }
    // 영상은 object-fit:contain — 화면에 줄어든 배율과 여백, CameraInfo 해상도와 스트림 해상도 차이를 함께 맞춘다
    const s = Math.min(W / vw, H / vh), ox = (W - vw * s) / 2, oy = (H - vh * s) / 2;
    const kx = vw / (cam.width || vw) * s, ky = vh / (cam.height || vh) * s;
    for (const p of projectCloud(cloud, poseOf(tfFrames, cloudFrame), poseOf(tfFrames, camFrame), cam.K)) {
      c.fillStyle = rangeColor(p.d);
      c.beginPath();
      c.arc(ox + p.u * kx, oy + p.v * ky, 3, 0, 7);
      c.fill();
    }
  };
  const stopOverlay = () => {
    ovStreams.forEach((x) => x.close());
    ovStreams = [];
    clearInterval(ovTimer);
    ovTimer = null;
    cloud = null;
    cam = null;
    ov.getContext('2d').clearRect(0, 0, ov.width, ov.height);
  };
  const subOverlay = () => {
    stopOverlay();
    if (!cfg.cloud || !cfg.caminfo) return;
    ovStreams.push(openStream('/cloudstream?frame=1&topic=' + encodeURIComponent(cfg.cloud), (d) => {
      if (typeof d === 'string') {
        try { cloudFrame = JSON.parse(d).frame || ''; } catch (_) { /* */ }
        return;
      }
      cloud = decodeCloud(d).arr;
    }));
    ovStreams.push(openStream('/caminfostream?topic=' + encodeURIComponent(cfg.caminfo), (d) => { try { cam = JSON.parse(d); } catch (_) { /* */ } }));
    ovStreams.push(openStream('/tfstream', (d) => { try { tfFrames = Object.fromEntries(JSON.parse(d).frames.map((f) => [f.id, f])); } catch (_) { /* */ } }));
    ovTimer = setInterval(drawOverlay, OVERLAY_MS);
  };
  const resize = el('div', { style: 'position:absolute;right:0;bottom:0;width:14px;height:14px;cursor:nwse-resize;background:linear-gradient(135deg,transparent 50%,var(--dim) 50%)' });
  vidWrap.append(resize);

  const p = el('div', { style: `position:fixed;z-index:9000;display:flex;flex-direction:column;background:var(--bg);border:1px solid var(--line);border-radius:6px;box-shadow:0 6px 24px rgba(0,0,0,.4);overflow:hidden;left:${cfg.x || (window.innerWidth - cfg.w - 20)}px;top:${cfg.y || (window.innerHeight - cfg.h - 20)}px;width:${cfg.w}px;height:${cfg.h}px` },
    header, cfgPanel, vidWrap);

  // ── 드래그 이동 ──
  drag(title, p, (x, y) => { cfg.x = x; cfg.y = y; save(cfg); });
  // ── 리사이즈 ──
  resizeDrag(resize, p, (w, h) => { cfg.w = w; cfg.h = h; save(cfg); });

  play(cfg.url);
  subOverlay();
  return p;

  // ── 새 창(팝업)으로 분리 → 닫으면 rdash 로 복귀 (video 를 옮기지 않고 각 창에 새 video + 재연결) ──
  function popOut() {
    const win = window.open('', 'rtsp_' + Date.now(), `width=${cfg.w + 20},height=${cfg.h + 40}`);
    if (!win) { toast('팝업 차단됨 — 브라우저에서 이 사이트 팝업 허용', 'err'); return; }
    win.document.title = 'RTSP — ' + cfg.url;
    win.document.body.style.cssText = 'margin:0;background:#000;overflow:hidden';
    const pv = win.document.createElement('video');
    pv.autoplay = true; pv.muted = true; pv.playsInline = true; pv.controls = true;
    pv.style.cssText = 'width:100vw;height:100vh;object-fit:contain;background:#000';
    win.document.body.append(pv);
    p.style.display = 'none';
    play(cfg.url, pv);   // 팝업 video 로 재연결
    // 팝업이 닫혔는지 부모에서 폴링 — beforeunload 는 window.open 자식에서 불안정
    const poll = setInterval(() => {
      if (win.closed) { clearInterval(poll); if (panel) { p.style.display = ''; play(cfg.url, video); } }
    }, 500);
  }
}

function drag(handle, elm, onEnd) {
  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY, ox = elm.offsetLeft, oy = elm.offsetTop;
    const mv = (ev) => { elm.style.left = ox + (ev.clientX - sx) + 'px'; elm.style.top = oy + (ev.clientY - sy) + 'px'; };
    const up = () => { document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up); onEnd(elm.offsetLeft, elm.offsetTop); };
    document.addEventListener('mousemove', mv); document.addEventListener('mouseup', up);
  });
}

function resizeDrag(handle, elm, onEnd) {
  handle.addEventListener('mousedown', (e) => {
    e.preventDefault(); e.stopPropagation();
    const sx = e.clientX, sy = e.clientY, ow = elm.offsetWidth, oh = elm.offsetHeight;
    const mv = (ev) => { elm.style.width = Math.max(220, ow + (ev.clientX - sx)) + 'px'; elm.style.height = Math.max(160, oh + (ev.clientY - sy)) + 'px'; };
    const up = () => { document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up); onEnd(elm.offsetWidth, elm.offsetHeight); };
    document.addEventListener('mousemove', mv); document.addEventListener('mouseup', up);
  });
}
