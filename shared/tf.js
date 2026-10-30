// TF 간선(child → parent, p, q)을 루트 기준 누적 변환 목록으로 — backend/python/scene3d/tf_dump.py 와 같은 출력.
// rosbridge 로 /tf·/tf_static 을 받는 원격 백엔드용 (그 환경엔 파이썬 브리지가 못 돈다).

export const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

export const qrot = (q, v) => {
  const t = qmul(qmul(q, [v[0], v[1], v[2], 0]), [-q[0], -q[1], -q[2], q[3]]);
  return [t[0], t[1], t[2]];
};

// TFMessage 하나를 간선 맵에 얹는다 (child 이름 앞 '/' 는 뗀다)
export function addTransforms(edges, msg) {
  for (const t of (msg && msg.transforms) || []) {
    const tr = t.transform.translation, ro = t.transform.rotation;
    edges.set(t.child_frame_id.replace(/^\//, ''),
      { parent: t.header.frame_id.replace(/^\//, ''), p: [tr.x, tr.y, tr.z], q: [ro.x, ro.y, ro.z, ro.w] });
  }
}

// 간선 맵 → [{id, parent, p, q}] — p, q 는 루트 기준. 순환은 끊는다.
export function tfFrames(edges) {
  const world = (f, seen) => {
    const e = edges.get(f);
    if (!e || seen.has(f)) return { p: [0, 0, 0], q: [0, 0, 0, 1] };
    const w = world(e.parent, new Set([...seen, f]));
    const r = qrot(w.q, e.p);
    return { p: [w.p[0] + r[0], w.p[1] + r[1], w.p[2] + r[2]], q: qmul(w.q, e.q) };
  };
  return [...edges.keys()].map((id) => ({ id, parent: edges.get(id).parent, ...world(id, new Set()) }));
}
