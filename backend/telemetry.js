// rosbridge 클라이언트 · 텔레메트리 폴링 싱글톤 · 그래프 스냅샷 · echo.
import { RosbridgeClient, msgToYaml, looseJson } from '../shared/rosbridge.js';
import { cloudFrame } from '../shared/cloud.js';
import { addTransforms, tfFrames } from '../shared/tf.js';
import { be, VER } from './ros.js';
import { sse } from './http.js';

// 연결 두 개를 쓴다: rb 는 그래프/echo(rosapi 호출이 몰린다), rbCmd 는 publish/service/teleop.
// 한 소켓에 섞으면 rosapi backlog 뒤에 명령이 줄을 서서 조작이 몇 초씩 밀린다.
//
// 재연결 워치독은 없다. 예전엔 2 초마다 tcpOpen(9090) 을 찔러 재연결을 유도했는데, 그건 Node 내장(undici)
// WebSocket 이 최초 연결 거부 시 close 를 안 쏴서 자동 재시도가 멈추던 걸 때우려던 것이다. 지금은 ws 패키지를
// 쓰고(error→close 를 제대로 쏜다) RosbridgeClient 가 스스로 백오프 재시도한다 → 워치독은 죽은 땜빵이었다.
let rb = null, rbCmd = null;
export function rbEnsure() { if (!rb) { rb = new RosbridgeClient(be.url); rb.connect(); } return rb; }
export function rbCmdEnsure() { if (!rbCmd) { rbCmd = new RosbridgeClient(be.url); rbCmd.connect(); } return rbCmd; }
rbEnsure();      // 미리 연결 시작 — 연결 전/끊김 동안 rosbridge 필요 라우트는 503
rbCmdEnsure();
// rosbridge 대상 전환 — 프로세스를 내리지 않고 두 연결을 새 주소로 다시 붙인다. 구독은 RosbridgeClient 가 재연결 때 다시 보낸다.
export function rbRetarget(url) {
  for (const c of [rb, rbCmd]) {
    c.url = url;
    c._kill('대상 변경');
  }
  cacheNodes = []; cacheServices = []; cacheParams = []; cacheActions = []; cacheDetails = new Map();   // 이전 대상의 그래프가 남지 않게
  telemSnapshot = null;
}
export function useRb() { return !!(rb && rb.ready); }
export function useRbCmd() { return !!(rbCmd && rbCmd.ready); }
function rbUnavailable(res) { res.status(503).json({ error: `rosbridge unavailable: ${be.url}` }); return true; }
export function rbRequired(res) { return useRb() ? null : rbUnavailable(res); }
export function rbCmdRequired(res) { return useRbCmd() ? null : rbUnavailable(res); }
export async function rbTopicType(topic) {
  const r = await rbEnsure().call('/rosapi/topic_type', { topic });
  return (r && r.type) || '';
}

// 파라미터 rosapi 경유 — 백엔드 호스트에 ROS CLI 가 없어도(원격 rosbridge) 동작한다
export async function rbParamGet(name) {
  const r = await rbEnsure().call('/rosapi/get_param', { name, default: '' });
  const raw = String((r && r.value) || '');
  let v;
  try {
    v = JSON.parse(raw);
  } catch {
    return raw;
  }
  const is_plain_string = (typeof v === 'string');
  if (is_plain_string) {
    return v;
  }
  return JSON.stringify(v);
}
export async function rbParamSet(name, value) {
  let v = String(value);
  try {
    JSON.parse(v);
  } catch {
    v = JSON.stringify(v);
  }
  await rbCmdEnsure().call('/rosapi/set_param', { name, value: v });
}

// 폼 스켈레톤 rosapi 경유 — /rosapi/*_details 의 typedefs 를 기본값 객체로 펼친다
function fieldDefault(ft, typedefs, depth) {
  const is_numeric = /^(u?int|float|byte|char|double)/.test(ft);
  if (is_numeric) {
    return 0;
  }
  const is_bool = (ft === 'bool');
  if (is_bool) {
    return false;
  }
  const is_string = (ft === 'string');
  if (is_string) {
    return '';
  }
  return typedefSkel(ft, typedefs, depth + 1);
}
function typedefSkel(type, typedefs, depth) {
  if (depth > 8) {
    return {};
  }
  const is_stamp = (type === 'time' || type === 'duration');
  if (is_stamp) {
    return { secs: 0, nsecs: 0 };
  }
  const td = typedefs.find((t) => t.type === type);
  if (!td) {
    return {};
  }
  const obj = {};
  for (let i = 0; i < td.fieldnames.length; i++) {
    const is_array = (td.fieldarraylen[i] >= 0);
    if (is_array) {
      obj[td.fieldnames[i]] = [];
      continue;
    }
    obj[td.fieldnames[i]] = fieldDefault(td.fieldtypes[i], typedefs, depth);
  }
  return obj;
}
export async function rbProto(kind, name, type) {
  const is_service = (kind === 'service');
  let ty = type || '';
  if (!ty) {
    if (is_service) {
      const r = await rbEnsure().call('/rosapi/service_type', { service: name });
      ty = (r && r.type) || '';
    } else {
      const r = await rbEnsure().call('/rosapi/topic_type', { topic: name });
      ty = (r && r.type) || '';
    }
  }
  let d;
  if (is_service) {
    d = await rbEnsure().call('/rosapi/service_request_details', { type: ty });
  } else {
    d = await rbEnsure().call('/rosapi/message_details', { type: ty });
  }
  const typedefs = (d && d.typedefs) || [];
  let skel = {};
  if (typedefs.length > 0) {
    skel = typedefSkel(typedefs[0].type, typedefs, 0);
  }
  return { skel, type: ty };
}
// probe 서비스 콜 — filterByProbe 가 먹는 텍스트로 응답을 펴서 돌려준다
export async function rbProbe(name, request) {
  const v = await rbCmdEnsure().call(name, looseJson(request));
  if (!v) {
    return '';
  }
  return Object.values(v).map(String).join('\n');
}

// ── 텔레메트리 폴링 싱글톤 — SSE/WS 클라이언트 전원이 폴루프 1개·Hz 구독 하나를 공유(ref-count).
// muxEnsure/muxAdd(mux.js)와 같은 패턴: 첫 구독자가 폴루프 시작, 마지막이 나가면 정지+구독 전부 해제.
const telemClients = new Set();      // 구독 중인 send 콜백들
let telemIv = null, telemBusy = false;   // telemBusy: in-flight 가드 — 이전 틱이 안 끝났으면 이번 틱은 건너뜀(겹침/순서뒤바뀜 방지)
let telemCounts = {}, telemLast = {}, telemTrack = new Map();   // Hz 측정 상태(topic → unsub)
let telemTotal = {};                 // 측정 시작 후 누적 메시지 수 — 드문드문 오는 토픽은 Hz 가 늘 0 이라 이걸로 발행 여부를 본다
let telemTypes = {};                 // 최근 /rosapi/topics 타입 캐시(measure 변경 시 구독하려면 타입 필요)
let telemSnapshot = null;            // 마지막 정상 스냅샷 — 신규 클라이언트에게 1초 기다리지 않고 즉시 전달
let measure = new Set();             // 브라우저가 화면에 보여주는 토픽만(Hz 측정 대상) — POST /api/measure 로 갱신
// last-known-good 캐시 — rosapi 콜이 타임아웃(null)이어도 이전 값을 그대로 재사용(끊김 플리커 방지)
let cacheNodes = [], cacheServices = [], cacheParams = [], cacheActions = [], cacheDetails = new Map();   // node → node_details 응답 {publishing,subscribing}

export function getTelemSnapshot() { return telemSnapshot; }
export function setMeasure(topics) { measure = new Set(topics); measureSync(); }

function measureSync() {   // measure 집합에 맞춰 Hz 구독 갱신 — 틱마다 + /api/measure 갱신 시 즉시 호출
  for (const n of [...telemTrack.keys()]) if (!measure.has(n)) { telemTrack.get(n)(); telemTrack.delete(n); delete telemCounts[n]; delete telemLast[n]; delete telemTotal[n]; }
  for (const n of measure) if (!telemTrack.has(n) && telemTypes[n] && rb) { telemCounts[n] = 0; telemTrack.set(n, rb.subscribe(n, telemTypes[n], (msg) => { telemCounts[n] = (telemCounts[n] || 0) + 1; telemTotal[n] = (telemTotal[n] || 0) + 1; telemLast[n] = Date.now(); recordPub(n, msg); })); }
}
// ── 관찰자 효과 유령 토픽 ────────────────────────────────────────────────────
// ROS1 마스터는 "발행자든 구독자든 하나라도 있으면" 토픽을 목록에 유지한다. 그런데 rosbridge_suite 는
// 클라이언트가 unsubscribe 를 보내도, 심지어 웹소켓을 끊어도, 마스터에서 자기 구독 등록을 해제하지 않는다
// (생짜 websocket 으로 우리 코드를 배제하고 확인함 — rosbridge 쪽 동작이지 우리 버그가 아니다).
//
// 결과: RDash 가 Hz 를 재거나 echo 한 토픽은, 발행자가 전부 죽은 뒤에도 "구독자 = rosbridge" 때문에
// 마스터 목록에 영원히 남는다. 즉 우리가 쳐다봤다는 이유만으로 존재하는 토픽이 트리에 쌓인다.
//
// 그래서 "발행자 0 + 구독자가 RDash 자신뿐" 인 토픽은 스냅샷에서 뺀다. 이 조건이 정확히 유령만 고른다:
// mavros 처럼 진짜 노드가 구독 중인(발행자를 기다리는) 입력 토픽은 구독자에 그 노드가 있으므로 남는다.
// RDash 가 ROS 그래프에 남기는 자기 흔적. /rosapi_params 는 ROS2 rosapi 가 파라미터 서비스용으로 따로 띄우는 노드다.
const SELF_NODES = new Set(['/rosbridge_websocket', '/rosapi', '/rosapi_params']);
function isObserverGhost(topic, pub, sub) {
  if (pub && pub.length) return false;            // 발행자가 있으면 유령이 아니다
  if (!sub || !sub.length) return false;          // 아무도 안 붙은 토픽은 마스터가 알아서 지운다
  return sub.every((n) => SELF_NODES.has(n));     // 구독자가 우리뿐 → 우리가 보고 있어서 존재하는 것
}

// ── 파라미터 목록 ────────────────────────────────────────────────────────────
// 1 초 그래프 틱과 분리해 5 초마다 따로 갱신한다. 파라미터는 자주 안 바뀌고, ROS2 경로는 노드 수만큼
// 호출이 필요해 매 틱에 얹으면 낭비다.
//
// ROS1: /rosapi/get_param_names 가 마스터의 전역 파라미터를 한 번에 준다(빠르고 정확).
// ROS2: 같은 서비스가 **11 초 걸리고 빈 배열을 준다**(실측). 못 쓴다. 대신 노드마다
//       <node>/list_parameters(rcl_interfaces/srv/ListParameters)를 부른다 — 노드당 10~20ms.
//       이름은 rosapi 의 ROS2 관례대로 "노드:파라미터"(/turtlesim:background_r)로 합친다.
async function refreshParams() {
  if (!rb || !rb.ready) return;
  if (VER !== '2') {
    const o = await rb.call('/rosapi/get_param_names');
    if (o && o.names) cacheParams = o.names;
    return;
  }
  // 노드 목록을 스스로 구한다 — cacheNodes 는 "클라이언트가 붙어야 도는" 그래프 틱이 채우므로,
  // 여기서 그걸 기다리면 첫 클라이언트가 붙기 전까진 파라미터가 영영 안 채워진다(실제로 그랬다).
  let nodes = cacheNodes.filter((n) => !SELF_NODES.has(n));   // RDash 자신의 파라미터는 그래프가 아니다
  if (!nodes.length) {
    const nr = await rb.call('/rosapi/nodes');
    nodes = [...new Set(((nr && nr.nodes) || []))].filter((n) => !SELF_NODES.has(n));
  }
  if (!nodes.length) return;
  const res = await Promise.all(nodes.map((n) => rb.call(`${n}/list_parameters`, { prefixes: [], depth: 0 })));
  const out = [];
  nodes.forEach((n, i) => {
    const names = res[i] && res[i].result && res[i].result.names;
    if (names) for (const p of names) out.push(`${n}:${p}`);
  });
  if (out.length) cacheParams = out;   // 전부 실패했으면 직전 목록 유지
}
const kickParams = () => { refreshParams().catch(() => {}); };
setTimeout(kickParams, 1500);   // 5 초를 기다리지 않고 첫 목록을 바로 채운다
setInterval(kickParams, 5000);

// 그래프+Hz 스냅샷 — 토픽마다 publishers/subscribers 를 부르는 대신 /rosapi/node_details(노드당 1회)를 뒤집어 pub/sub 엣지 구성.
// 실패(null) 처리: topics 는 이번 틱 전체를 건너뛰도록 null 반환. nodes/services/node_details 는 마지막 정상 값을 재사용.
export async function rbGraphSnapshot(consume = false) {   // consume: 텔레메트리 틱만 true — 이 틱이 Hz 카운팅 창을 닫아야 하므로. /api/graph 의 일회성 조회는 카운트를 훔치면 안 됨.
  const tr = await rb.call('/rosapi/topics');
  if (!tr) return null;   // 타임아웃 — 이번 틱은 건너뜀(호출부에서 처리, 기존 화면 유지)
  const names = tr.topics || [];
  const types = {};
  names.forEach((n, i) => { types[n] = (tr.types || [])[i] || '?'; });
  telemTypes = types;
  measureSync();
  const [nodesR, svcR, actR] = await Promise.all([rb.call('/rosapi/nodes'), rb.call('/rosapi/services'), rb.call('/rosapi/action_servers')]);
  // ROS2 rosapi 는 노드를 중복해서 준다(["/rosapi","/rosapi_params","/rosapi","/rosapi_params"] 실측).
  // 중복을 안 지우면 노드 수가 부풀고 node_details 를 같은 노드에 두 번 부른다.
  if (nodesR && nodesR.nodes) cacheNodes = [...new Set(nodesR.nodes)];   // null 이면 이전 노드 목록 재사용
  if (svcR && svcR.services) cacheServices = [...new Set(svcR.services)];
  if (actR && actR.action_servers) cacheActions = [...new Set(actR.action_servers)];
  const details = await Promise.all(cacheNodes.map((nd) => rb.call('/rosapi/node_details', { node: nd })));
  const pubs = {}, subs = {};   // topic → [node, ...] (node_details 를 뒤집어 구성)
  cacheNodes.forEach((nd, i) => {
    const d = details[i];
    if (d) cacheDetails.set(nd, d);   // null 이면 이 노드의 이전 정상 detail 재사용(없으면 빈 값)
    const dd = d || cacheDetails.get(nd) || { publishing: [], subscribing: [] };
    for (const t of dd.publishing || []) (pubs[t] || (pubs[t] = [])).push(nd);
    for (const t of dd.subscribing || []) (subs[t] || (subs[t] = [])).push(nd);
  });
  const now = Date.now();
  const items = [];
  names.forEach((n) => {
    if (isObserverGhost(n, pubs[n], subs[n])) return;   // 우리가 보고 있어서 존재하는 토픽 — 숨긴다(아래 설명)
    const measured = measure.has(n);
    const hz = measured ? (telemCounts[n] || 0) : null;
    if (measured && consume) telemCounts[n] = 0;
    items.push({
      p: 'topics' + n, kind: 'topic', name: n, ty: types[n], hz, cnt: measured ? (telemTotal[n] || 0) : null, age: measured && telemLast[n] ? (now - telemLast[n]) / 1000 : null,
      pubs: (pubs[n] || []).slice().sort().map((x) => [x, null, null]), subs: (subs[n] || []).slice().sort().map((x) => [x, null, null]),
    });
  });
  for (const s of cacheServices) items.push({ p: 'services' + s, kind: 'service', name: s, server: [] });
  for (const nd of cacheNodes) items.push({ p: 'nodes' + nd, kind: 'node', name: nd });
  for (const a of cacheActions) items.push({ p: 'actions' + a, kind: 'action', name: a });   // ty 없음 — 타입은 /api/actiontype 으로 늦게 조회
  // 트리 경로는 ':' 를 '/' 로 바꿔 ROS2 파라미터가 노드별로 묶이게 한다(params/turtlesim/background_r).
  // name 은 원본 그대로 — /api/param/get1·/api/setparam1 이 그걸로 노드와 파라미터를 가른다.
  for (const pn of cacheParams) items.push({ p: 'params' + pn.replace(':', '/'), kind: 'param', name: pn });
  return { items };
}
async function telemTick() {   // setInterval 본체 — in-flight 가드로 겹쳐 돌지 않게
  if (telemBusy) return;
  telemBusy = true;
  try {
    if (!rb || !rb.ready) {   // 진짜 no-master 일 때만
      const msg = JSON.stringify({ nomaster: true });
      for (const send of telemClients) send(msg);
      return;
    }
    const snap = await rbGraphSnapshot(true);
    if (!snap) return;   // topics 타임아웃 — 아무것도 보내지 않음(브라우저는 기존 화면 유지)
    telemSnapshot = snap;
    const msg = JSON.stringify(snap);
    for (const send of telemClients) send(msg);
  } finally {
    telemBusy = false;
  }
}
export function rbTelemetry(res) {
  const send = sse(res);
  const off = rbTelemetryCore(send);
  res.on('close', off);
}
export function rbTelemetryCore(send) {
  rbEnsure();
  if (!telemClients.size) kickParams();   // 첫 클라이언트 — 5 초 주기를 기다리지 않고 파라미터를 바로 채운다
  telemClients.add(send);
  if (telemSnapshot) send(JSON.stringify(telemSnapshot));   // 신규 클라이언트: 1초 기다리지 않고 마지막 스냅샷 즉시 전달
  if (!telemIv) telemIv = setInterval(telemTick, 1000);      // 첫 구독자가 폴루프 시작
  return () => {
    telemClients.delete(send);
    if (!telemClients.size) {   // 마지막 클라이언트가 나가면 폴루프 정지 + Hz 구독 전부 해제
      clearInterval(telemIv);
      telemIv = null;
      for (const u of telemTrack.values()) u();
      telemTrack.clear();
      telemCounts = {};
      telemLast = {};
      telemTotal = {};
      measure.clear();   // 화면에 보는 사람이 없으므로 측정 대상도 비움 — 남아있으면 새 클라이언트 접속 시 아무도 안 보는 토픽까지 재구독됨
    }
  };
}
// type 을 명시하면 /rosapi/topic_type 조회를 건너뛰고 바로 구독한다 — 이 환경엔 그 서비스 자체가 없어
// (rbTopicType 은 늘 '') 액션의 숨은 _action/* 토픽처럼 그래프에 없는 토픽은 타입을 넘겨줘야만 echo 가 된다.
export function rbEchoOff(topic, send, type) {
  rbEnsure();
  if (type) { const off = rb.subscribe(topic, type, (msg) => send(JSON.stringify(msgToYaml(msg)))); return () => off(); }
  let off = () => {};
  rbTopicType(topic).then((t) => { off = rb.subscribe(topic, t, (msg) => send(JSON.stringify(msgToYaml(msg)))); });
  return () => off();
}
export function rbEcho(res, topic, type) {
  const send = sse(res);
  const off = rbEchoOff(topic, send, type);
  res.on('close', off);
}
// 발행 로그 — 발행자가 있는 토픽을 전부 구독해 메시지마다 한 줄({topic, text})을 보낸다. 로그 창이 열려 있을 때만 돈다.
// 영상·점군처럼 큰 타입은 빼고, 토픽당 PUBLOG_MIN_MS 에 한 줄로 거른다(드문 토픽은 전부 보이고 고속 토픽은 샘플만).
const PUBLOG_SKIP_TYPE = /Image|PointCloud|LaserScan|OccupancyGrid|CustomMsg|Mesh|MarkerArray/;
const PUBLOG_SKIP_TOPIC = new Set(['/rosout', '/rosout_agg']);   // 로그 창이 이미 따로 보여준다
const PUBLOG_MIN_MS = 1000;
const PUBLOG_MAX_CHARS = 400;
export function rbPubLogOff(send) {
  rbEnsure();
  const subs = new Map(), last = {};
  const sync = () => {   // 새로 생긴 토픽도 잡도록 스냅샷 주기마다 다시 훑는다
    const items = (telemSnapshot && telemSnapshot.items) || [];
    for (const it of items) {
      if (it.kind !== 'topic' || subs.has(it.name) || !(it.pubs || []).length) continue;
      if (PUBLOG_SKIP_TOPIC.has(it.name) || PUBLOG_SKIP_TYPE.test(it.ty || '')) continue;
      subs.set(it.name, rb.subscribe(it.name, it.ty, (msg) => {
        const now = Date.now();
        if (now - (last[it.name] || 0) < PUBLOG_MIN_MS) return;
        last[it.name] = now;
        send(JSON.stringify({ topic: it.name, text: JSON.stringify(msg).slice(0, PUBLOG_MAX_CHARS) }));
      }));
    }
  };
  sync();
  const iv = setInterval(sync, 2000);
  return () => { clearInterval(iv); for (const off of subs.values()) off(); };
}
// 발행 이력 — Hz 측정 구독(트리에 보이는 토픽)이 받은 메시지를 토픽마다 최근 PUBHIST_MAX 개 남긴다.
// 측정이 끝나도 이력은 지우지 않는다(트리를 접었다 펴도 남게). 백엔드를 재시작하면 사라진다.
// 메시지 객체를 그대로 쥐고 보낼 때만 직렬화한다 — 고속 토픽마다 매번 stringify 하지 않게. 큰 타입은 남기지 않는다.
const PUBHIST_MAX = 500;
const pubHist = new Map();        // topic → [{ t, msg }]
const pubHistViews = new Map();   // topic → Set(send) — 이력 창이 열린 토픽에 새 항목을 바로 보낸다
const histLine = (e) => JSON.stringify({ t: e.t, text: JSON.stringify(e.msg) });
function recordPub(topic, msg) {
  if (PUBLOG_SKIP_TYPE.test(telemTypes[topic] || '')) return;
  const e = { t: Date.now(), msg };
  let h = pubHist.get(topic);
  if (!h) { h = []; pubHist.set(topic, h); }
  h.push(e);
  if (h.length > PUBHIST_MAX) h.shift();
  for (const send of pubHistViews.get(topic) || []) send(histLine(e));
}
// 이력 창 — 쌓인 이력을 먼저 보내고 이후 새 메시지를 실시간으로. 트리에 안 보여 측정 중이 아닌 토픽은 창이 열린 동안 직접 구독해 남긴다.
export function rbPubHistOff(topic, send) {
  rbEnsure();
  for (const e of pubHist.get(topic) || []) send(histLine(e));
  let views = pubHistViews.get(topic);
  if (!views) { views = new Set(); pubHistViews.set(topic, views); }
  views.add(send);
  let off = () => {};
  rbTopicType(topic).then((t) => { off = rb.subscribe(topic, t, (msg) => { if (!telemTrack.has(topic)) recordPub(topic, msg); }); });
  return () => { off(); views.delete(send); };
}
// 클라우드 스트림(3D) — rosbridge 구독 → 바이너리 프레임(shared/cloud.js). PointCloud2·livox CustomMsg 를 메시지 모양으로 가린다.
// 보기용이라 throttle_rate 로 5Hz 상한, queue_length 1 로 밀린 프레임은 버린다(프레임당 수 MB JSON).
// sendTxt 를 주면 frame_id 가 바뀔 때마다 {"frame": id} 한 줄을 먼저 보낸다 — 이미지 위 겹치기가 TF 를 찾을 때 쓴다.
export function rbCloudOff(topic, sendBin, sendTxt = null) {
  rbEnsure();
  let frame = null;
  const off = rb.subscribe(topic, '', (msg) => {
    const id = (msg.header && msg.header.frame_id) || '';
    if (sendTxt && id !== frame) {
      frame = id;
      sendTxt(JSON.stringify({ frame: id.replace(/^\//, '') }));
    }
    const b = cloudFrame(msg);
    if (b) sendBin(b);
  }, { throttle_rate: 200, queue_length: 1 });
  return () => off();
}

// 압축 영상 — rosbridge 는 uint8[] 을 base64 로 주니 그대로 한 줄 (img_bridge.py 와 같은 출력). JPEG 만 보낸다.
export function rbImgOff(topic, send) {
  rbEnsure();
  const off = rb.subscribe(topic, 'sensor_msgs/CompressedImage', (msg) => {
    const is_jpeg = /jpe?g/i.test(msg.format || 'jpeg');
    if (is_jpeg && typeof msg.data === 'string') send(msg.data);
  }, { throttle_rate: 66, queue_length: 1 });
  return () => off();
}

// CameraInfo — caminfo_bridge.py 와 같은 JSON. ROS1 은 K/D, ROS2 는 k/d.
export function rbCamInfoOff(topic, send) {
  rbEnsure();
  const off = rb.subscribe(topic, 'sensor_msgs/CameraInfo', (m) => {
    send(JSON.stringify({ width: m.width, height: m.height, K: m.K || m.k || [], D: m.D || m.d || [],
      model: m.distortion_model || '', frame_id: ((m.header && m.header.frame_id) || '').replace(/^\//, '') }));
  }, { throttle_rate: 1000, queue_length: 1 });
  return () => off();
}

// TF — /tf·/tf_static 을 모아 0.2초마다 {"frames": [...]} (tf_dump.py 와 같은 출력). 바뀐 게 없으면 안 보낸다.
export function rbTfOff(send) {
  rbEnsure();
  const edges = new Map();
  let is_dirty = false;
  const on = (msg) => { addTransforms(edges, msg); is_dirty = true; };
  const offs = ['/tf', '/tf_static'].map((t) => rb.subscribe(t, 'tf2_msgs/TFMessage', on));
  const iv = setInterval(() => {
    if (!is_dirty || !edges.size) return;
    is_dirty = false;
    send(JSON.stringify({ frames: tfFrames(edges) }));
  }, 200);
  return () => { clearInterval(iv); offs.forEach((o) => o()); };
}
