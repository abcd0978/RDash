/* RDash 웹 프론트엔드 — 부트스트랩. 스트림 연결, 툴바/키보드/그래프 팬줌 바인딩, Views 조립. */

import './lib/theme.js';
import { $, el, api } from './lib/dom.js';
import { openStream } from './lib/stream.js';
import { state } from './lib/state.js';
import { ensureClock } from './lib/clock.js';
import { closeModal, getActiveModal } from './lib/modal.js';
import { render, tick, paint, gview, applyGView, clearGraphHi } from './views/graph.js';
import { Views } from './views/index.js';
import { renderValActs } from './panels/value.js';


Promise.all([api('/api/ver'), api('/api/rosbridge')]).then(([o, r]) => {
  state.ver = o.ver;
  const host = (r.url.match(/^wss?:\/\/([^:/]+)/) || [])[1] || 'localhost';
  $('#verlbl').textContent = 'ROS' + state.ver + ' · ' + host;
});

// ── 텔레메트리 (WS 멀티플렉스) ───────────────────────────────────────────────
openStream('/events', (d) => { try { const o = JSON.parse(d); if (o.items) { state.items = o.items; render(); ensureClock(); } } catch (_) { /* */ } });

// ── 툴바 + 키보드 ─────────────────────────────────────────────────────────────
// 헤더에는 분류 버튼만 두고, 누르면 그 분류의 기능이 단축키와 함께 펼쳐진다
const GROUPS = [
  ['보기', [['I', '🖼 Cam', () => Views.image()], ['V', '📺 RTSP', () => Views.rtsp()], ['C', '🧊 3D', () => Views.cloud()], ['M', '🗺 Map', () => Views.map()], ['t', 'TF', () => Views.tftree()], ['E', '📈 PlotLab', () => Views.plotlab()]]],
  ['상태', [['O', '개요', () => Views.overview()], ['H', '🩺 Doctor', () => Views.doctor()], ['v', '진단', () => Views.diag()], ['P', '📊 프로세스', () => Views.procmon()], ['L', '로그', () => Views.log()]]],
  ['기록', [['K', '📌 Baseline', () => Views.baseline()], ['A', '🔴 Trigger', () => Views.trigger()], ['b', '북마크', () => Views.bookmarks()]]],
  ['조작', [['g', '🎮 Teleop', () => Views.teleop()], ['J', 'Jobs', () => Views.jobs()], ['D', '📦 deb 설치', () => Views.deploy()]]],
  ['설정', [['W', '⚙ 오버레이', () => Views.overlays()], ['R', '🔌 rosbridge', () => Views.rosbridge()]]],
];
const TOOLS = GROUPS.flatMap(([, items]) => items);
let menu = null;
const closeMenu = () => {
  if (menu) {
    menu.remove();
    menu = null;
  }
};
const openMenu = (btn, items) => {
  closeMenu();
  const r = btn.getBoundingClientRect();
  menu = el('div', { class: 'tbmenu', style: `left:${r.left}px;top:${r.bottom + 2}px` },
    ...items.map(([k, label, fn]) => el('button', { onclick: () => { closeMenu(); fn(); } }, el('span', {}, label), el('kbd', {}, k))));
  document.body.append(menu);
};
const tb = $('#toolbar');
GROUPS.forEach(([name, items]) => {
  const b = el('button', { title: items.map(([k, label]) => `${label} (${k})`).join('\n') }, name + ' ▾');
  b.onclick = (e) => {
    e.stopPropagation();
    const is_open = menu && menu.dataset.group === name;
    closeMenu();
    if (!is_open) {
      openMenu(b, items);
      menu.dataset.group = name;
    }
  };
  tb.append(b);
});
document.addEventListener('mousedown', (e) => {
  const is_inside = menu && menu.contains(e.target);
  if (!is_inside && !(e.target.closest && e.target.closest('#toolbar'))) closeMenu();
});

window.addEventListener('keydown', (e) => {
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
  if (e.key === 'Escape') {
    closeMenu();
    if (getActiveModal()) {
      closeModal();
    } else {
      clearGraphHi();
    }
    return;
  }
  const t = TOOLS.find((x) => x[0] === e.key);
  if (t) { t[2](); return; }
  if (!state.selItem) return;
  if (e.key === 'm' && state.selItem.kind === 'topic') Views.msgdef(state.selItem);
  else if (e.key === 'Q' && state.selItem.kind === 'topic') Views.qos(state.selItem);
  else if (e.key === 'c') Views.connections(state.selItem);
  else if (e.key === 'o' && state.selItem.kind === 'node') Views.params(state.selItem);
  else if (e.key === 'x') renderValActs();
});

window.addEventListener('resize', paint);

// 그래프 줌(휠, 커서 기준)/팬(빈 곳 드래그) — 노드 드래그는 stopPropagation 으로 분리.
(function graphNav() {
  const svg = $('#graph');
  if (!svg) return;
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rc = svg.getBoundingClientRect(), mx = e.clientX - rc.left, my = e.clientY - rc.top, f = e.deltaY < 0 ? 1.12 : 1 / 1.12, ns = Math.max(0.3, Math.min(4, gview.s * f)), k = ns / gview.s;
    gview.ox = mx - (mx - gview.ox) * k;
    gview.oy = my - (my - gview.oy) * k;
    gview.s = ns;
    applyGView();
  }, { passive: false });
  let pan = null;
  svg.addEventListener('mousedown', (e) => { pan = { x: e.clientX, y: e.clientY }; svg.style.cursor = 'grabbing'; });
  window.addEventListener('mouseup', () => { if (pan) { pan = null; svg.style.cursor = ''; } });
  svg.addEventListener('mousemove', (e) => { if (!pan) return; gview.ox += e.clientX - pan.x; gview.oy += e.clientY - pan.y; pan = { x: e.clientX, y: e.clientY }; applyGView(); });
})();

// 좌·우 패널 접기/펴기.
for (const [id, cls, open, shut] of [['#togleft', 'hide-left', '◀', '▶'], ['#togright', 'hide-right', '▶', '◀']]) {
  const b = $(id);
  b.onclick = () => {
    const is_hidden = $('#app').classList.toggle(cls);
    if (is_hidden) {
      b.textContent = shut;
    } else {
      b.textContent = open;
    }
  };
}

requestAnimationFrame(tick);

window.RD = { closeModal, Views };
