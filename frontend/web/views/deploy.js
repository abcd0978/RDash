/* 드론 deb 설치 — PC 의 .deb 를 골라 보드에 ssh 로 올리고 dpkg -i, 설치 로그를 바로 보여준다. */
import { $, el, api } from '../lib/dom.js';
import { openModal, toast } from '../lib/modal.js';

const DEFAULT_USER = 'alux';
const POLL_MS = 1000;

export function deploy() {
  const host = el('input', { placeholder: '드론 IP', style: 'width:140px' });
  const user = el('input', { value: DEFAULT_USER, style: 'width:90px' });
  const pass = el('input', { type: 'password', placeholder: '비밀번호', style: 'width:110px' });
  const file = el('input', { type: 'file', accept: '.deb' });
  const out = el('pre', { class: 'out', style: 'color:var(--dim);max-height:320px;overflow:auto;overflow-wrap:anywhere' });
  const btn = el('button', { class: 'act' }, '설치');
  api('/api/rosbridge').then((r) => {
    host.value = (r.url.match(/^wss?:\/\/([^:/]+)/) || [])[1] || '';
  });
  const watch = (id) => {
    const iv = setInterval(async () => {
      const is_closed = !$('#modal').classList.contains('on');
      if (is_closed) {
        clearInterval(iv);
        return;
      }
      const r = await api('/api/jobs');
      const job = (r.jobs || []).find((j) => j.id === id);
      if (!job) {
        return;
      }
      out.textContent = job.log.join('\n');
      out.scrollTop = out.scrollHeight;
      const is_finished = job.status !== 'run';
      if (is_finished) {
        clearInterval(iv);
        btn.disabled = false;
        toast(job.status === 'done' ? '설치 완료' : '설치 실패 — 로그를 확인하세요', job.status === 'done' ? 'ok' : 'err');
      }
    }, POLL_MS);
  };
  btn.onclick = async () => {
    const f = file.files[0];
    if (!f) {
      toast('.deb 파일을 고르세요', 'warn');
      return;
    }
    btn.disabled = true;
    out.textContent = `${f.name} 보내는 중…`;
    const r = await fetch('/api/deploy-deb', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Host': host.value.trim(),
        'X-User': encodeURIComponent(user.value),
        'X-Pass': encodeURIComponent(pass.value),
        'X-Name': encodeURIComponent(f.name),
      },
      body: f,
    }).then((x) => x.json());
    if (r.error) {
      out.textContent = r.error;
      btn.disabled = false;
      return;
    }
    watch(r.id);
  };
  openModal('📦 드론 deb 설치', el('div', {},
    el('div', { class: 'hint', style: 'margin-bottom:8px;line-height:1.5' }, '고른 .deb 를 드론에 올리고 sudo dpkg -i 로 설치합니다. 비밀번호는 저장하지 않습니다.'),
    el('div', { class: 'actbtns' }, host, user, pass),
    el('div', { class: 'actbtns', style: 'margin-top:6px' }, file, btn),
    out));
}
