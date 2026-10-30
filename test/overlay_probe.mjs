// 라이브 검증 — 이미지 위 포인트클라우드 겹치기에 쓰는 스트림 셋(cloudstream frame=1 · caminfostream · tfstream)이 오는지 본다.
//   실행: node test/overlay_probe.mjs [ws://localhost:8090/ws] [/radar/points] [/radar/camera_info]
import WebSocket from 'ws';

const url = process.argv[2] || 'ws://localhost:8090/ws';
const cloud = process.argv[3] || '/radar/points';
const caminfo = process.argv[4] || '/radar/camera_info';
const ws = new WebSocket(url);
const got = { cloudFrames: 0, cloudFrameId: null, caminfo: null, tf: null };
ws.on('open', () => {
  ws.send(JSON.stringify({ op: 'sub', id: 1, stream: 'cloudstream', params: { topic: cloud, frame: '1' } }));
  ws.send(JSON.stringify({ op: 'sub', id: 2, stream: 'caminfostream', params: { topic: caminfo } }));
  ws.send(JSON.stringify({ op: 'sub', id: 3, stream: 'tfstream', params: {} }));
});
ws.on('message', (d, isBinary) => {
  if (isBinary) {
    if (d.readUInt32LE(0) === 1) got.cloudFrames += 1;
    return;
  }
  const o = JSON.parse(d.toString());
  if (o.i === 1) got.cloudFrameId = JSON.parse(o.d).frame;
  if (o.i === 2) got.caminfo = JSON.parse(o.d);
  if (o.i === 3) got.tf = JSON.parse(o.d).frames;
});
setTimeout(() => {
  ws.close();
  console.log(JSON.stringify(got));
  const is_ok = got.cloudFrames > 0 && got.cloudFrameId !== null && got.caminfo && got.tf;
  process.exit(is_ok ? 0 : 1);
}, 6000);
