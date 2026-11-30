// RTSP → WebRTC — mediamtx 를 띄워 RTSP 를 받게 하고, 브라우저의 WHEP offer 를 넘겨 answer 를 돌려준다.
// MSE(fMP4) 는 브라우저 버퍼 때문에 0.3~0.7초 늦었다. WebRTC 는 지터 버퍼 수십 ms.
// mediamtx 바이너리는 처음 쓸 때 GitHub 릴리스에서 ~/.rdash/mediamtx/<버전>/ 에 받아 둔다.
import { createHash } from 'crypto';
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { spawn, execFileSync } from 'child_process';
import { connect } from 'net';

const MTX_VERSION = 'v1.21.3';
const MTX_DIR = join(homedir(), '.rdash', 'mediamtx', MTX_VERSION);
const MTX_API = 'http://127.0.0.1:9997';
const MTX_WEBRTC = 'http://127.0.0.1:8889';
const MTX_START_TIMEOUT_MS = 5000;
const MTX_RTSP = '127.0.0.1:18554';
const DESCRIBE_TIMEOUT_MS = 3000;
// 브라우저 WebRTC 가 H.265 를 못 그리므로 H.264 로 바꿔 mediamtx 에 다시 넣는다
const TRANSCODE_ARGS = '-an -c:v libx264 -preset ultrafast -tune zerolatency -g 30 -bf 0 -pix_fmt yuv420p';
const TRANSCODE_START_TIMEOUT = '20s';   // ffmpeg 접속·분석·첫 키프레임까지
const MTX_CONFIG = `logLevel: warn
api: yes
apiAddress: 127.0.0.1:9997
rtsp: yes
rtspAddress: ${MTX_RTSP}
rtspTransports: [tcp]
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

// 예전 설정(rtsp: no)으로 이미 떠 있는 mediamtx 도 변환 경로를 받을 수 있게 한다
async function enableRtsp() {
  await fetch(`${MTX_API}/v3/config/global/patch`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rtsp: true, rtspAddress: MTX_RTSP, rtspTransports: ['tcp'] }),
  });
}

async function start() {
  if (await isApiUp()) {
    await enableRtsp();
    return;
  }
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

// DESCRIBE 만 보내 코덱을 본다 — SETUP 을 안 하므로 클라이언트 하나만 받는 카메라도 자리를 차지하지 않는다
function describeCodec(url) {
  return new Promise((resolve) => {
    const u = new URL(url);
    let port = 554;
    if (u.port) {
      port = Number(u.port);
    }
    let auth = '';
    if (u.username) {
      const cred = Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64');
      auth = `Authorization: Basic ${cred}\r\n`;
    }
    const sock = connect(port, u.hostname);
    let reply = '';
    const done = (codec) => { sock.destroy(); resolve(codec); };
    sock.setTimeout(DESCRIBE_TIMEOUT_MS, () => done(null));
    sock.on('error', () => done(null));
    sock.on('connect', () => sock.write(`DESCRIBE ${url} RTSP/1.0\r\nCSeq: 1\r\nAccept: application/sdp\r\n${auth}\r\n`));
    sock.on('data', (d) => {
      reply += d.toString();
      const m = reply.match(/a=rtpmap:\d+ (H26[45])\//i);
      if (m) done(m[1].toUpperCase());
    });
  });
}

// RTSP 주소마다 mediamtx 경로 하나 — 보는 사람이 있을 때만 RTSP 를 당긴다(sourceOnDemand).
// 전송은 mediamtx 기본(UDP 먼저, 안 오면 TCP). TCP 는 끊긴 줄 모르는 연결이 남으면 공유 파이프라인 RTSP 서버 전체를 막는다.
async function ensurePath(url) {
  const hash = createHash('sha1').update(url).digest('hex').slice(0, 12);
  let name = 'r' + hash;
  let conf = { source: url, sourceOnDemand: true };
  const is_h265 = (await describeCodec(url)) === 'H265';
  if (is_h265) {
    name = 't' + hash;
    conf = {
      runOnDemand: `ffmpeg -hide_banner -loglevel error -rtsp_transport tcp -analyzeduration 1000000 -i ${url} ${TRANSCODE_ARGS} -f rtsp -rtsp_transport tcp rtsp://${MTX_RTSP}/$MTX_PATH`,
      runOnDemandRestart: true,
      runOnDemandStartTimeout: TRANSCODE_START_TIMEOUT,
    };
  }
  const is_known = (await fetch(`${MTX_API}/v3/config/paths/get/${name}`)).ok;
  if (!is_known) {
    const res = await fetch(`${MTX_API}/v3/config/paths/add/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(conf),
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
