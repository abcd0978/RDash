// RTSP → WebRTC — mediamtx 를 띄워 RTSP 를 받게 하고, 브라우저의 WHEP offer 를 넘겨 answer 를 돌려준다.
// MSE(fMP4) 는 브라우저 버퍼 때문에 0.3~0.7초 늦었다. WebRTC 는 지터 버퍼 수십 ms.
// mediamtx 바이너리는 처음 쓸 때 GitHub 릴리스에서 ~/.rdash/mediamtx/<버전>/ 에 받아 둔다.
import { createHash } from 'crypto';
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { spawn, execFileSync } from 'child_process';

const MTX_VERSION = 'v1.21.3';
const MTX_DIR = join(homedir(), '.rdash', 'mediamtx', MTX_VERSION);
const MTX_API = 'http://127.0.0.1:9997';
const MTX_WEBRTC = 'http://127.0.0.1:8889';
const MTX_START_TIMEOUT_MS = 5000;
const MTX_CONFIG = `logLevel: warn
api: yes
apiAddress: 127.0.0.1:9997
rtsp: no
rtmp: no
hls: no
srt: no
moq: no
webrtc: yes
webrtcAddress: 127.0.0.1:8889
webrtcLocalUDPAddress: :8189
paths: {}
`;
const OS_NAMES = { win32: 'windows', linux: 'linux', darwin: 'darwin' };
const ARCH_NAMES = { x64: 'amd64', arm64: 'arm64' };

let starting = null;   // mediamtx 기동 Promise — 동시에 여러 요청이 와도 한 번만 띄운다

function binPath() {
  const is_windows = (process.platform === 'win32');
  if (is_windows) {
    return join(MTX_DIR, 'mediamtx.exe');
  }
  return join(MTX_DIR, 'mediamtx');
}

async function download() {
  const os = OS_NAMES[process.platform], arch = ARCH_NAMES[process.arch];
  if (!os || !arch) throw new Error(`mediamtx 를 받을 수 없는 플랫폼: ${process.platform}/${process.arch}`);
  let ext = 'tar.gz', tar = 'tar';
  if (os === 'windows') {
    ext = 'zip';
    tar = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');   // Git 의 GNU tar 는 zip 을 못 풀고 C: 를 호스트로 읽는다
  }
  const name = `mediamtx_${MTX_VERSION}_${os}_${arch}.${ext}`;
  const res = await fetch(`https://github.com/bluenviron/mediamtx/releases/download/${MTX_VERSION}/${name}`);
  if (!res.ok) throw new Error(`mediamtx 다운로드 실패: HTTP ${res.status}`);
  mkdirSync(MTX_DIR, { recursive: true });
  const archive = join(MTX_DIR, name);
  writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
  execFileSync(tar, ['-xf', name], { cwd: MTX_DIR });
  unlinkSync(archive);
}

async function isApiUp() {
  try {
    return (await fetch(`${MTX_API}/v3/paths/list`)).ok;
  } catch {
    return false;
  }
}

async function start() {
  if (await isApiUp()) return;
  if (!existsSync(binPath())) await download();
  writeFileSync(join(MTX_DIR, 'rdash.yml'), MTX_CONFIG);
  const child = spawn(binPath(), ['rdash.yml'], { cwd: MTX_DIR, stdio: 'ignore' });
  process.on('exit', () => { try { child.kill(); } catch { /* */ } });
  const deadline = Date.now() + MTX_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await isApiUp()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('mediamtx 가 뜨지 않았습니다');
}

// RTSP 주소마다 mediamtx 경로 하나 — 보는 사람이 있을 때만 RTSP 를 당긴다(sourceOnDemand).
// 전송은 mediamtx 기본(UDP 먼저, 안 오면 TCP). TCP 는 끊긴 줄 모르는 연결이 남으면 공유 파이프라인 RTSP 서버 전체를 막는다.
async function ensurePath(url) {
  const name = 'r' + createHash('sha1').update(url).digest('hex').slice(0, 12);
  const is_known = (await fetch(`${MTX_API}/v3/config/paths/get/${name}`)).ok;
  if (!is_known) {
    const res = await fetch(`${MTX_API}/v3/config/paths/add/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: url, sourceOnDemand: true }),
    });
    if (!res.ok) throw new Error(`mediamtx 경로 추가 실패: ${await res.text()}`);
  }
  return name;
}

export async function whep(url, offerSdp) {
  if (!starting) starting = start().catch((e) => { starting = null; throw e; });
  await starting;
  const name = await ensurePath(url);
  const res = await fetch(`${MTX_WEBRTC}/${name}/whep`, { method: 'POST', headers: { 'Content-Type': 'application/sdp' }, body: offerSdp });
  if (!res.ok) throw new Error(`WHEP 실패: HTTP ${res.status} ${await res.text()}`);
  return res.text();
}
