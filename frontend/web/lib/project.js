// 포인트클라우드를 카메라 영상 위로 — TF(루트 기준 pose)로 카메라 광학 좌표계로 옮긴 뒤 CameraInfo K 로 투영한다.
// 왜곡(D)은 무시한다. 카메라 frame 은 광학 좌표계(z 앞, x 오른쪽, y 아래)라고 본다 — ROS CameraInfo 규약.

const qrot = (q, v) => {
  const [x, y, z, w] = q, [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
};
const IDENTITY = { p: [0, 0, 0], q: [0, 0, 0, 1] };
const MIN_DEPTH = 0.05;   // m, 카메라 바로 앞·뒤 점은 버린다

// frames(tfstream 의 {id: {p, q}}) 에서 루트 기준 pose. 목록에 없으면 루트(항등)로 본다.
export const poseOf = (frames, id) => frames[id] || IDENTITY;

// 두 frame 이 같은 TF 트리에 걸려 있나 — 같거나, 하나라도 다른 frame 의 자식으로 등록돼 있어야 관계를 안다.
export const isLinked = (frames, a, b) => a === b || Boolean(frames[a] || frames[b]);

// arr: Float32Array stride 4 (x, y, z, c), 클라우드 frame 기준 → [{u, v, d}] (픽셀, 카메라까지 거리 m)
export function projectCloud(arr, cloudPose, camPose, K) {
  const fx = K[0], cx = K[2], fy = K[4], cy = K[5];
  const inv = [-camPose.q[0], -camPose.q[1], -camPose.q[2], camPose.q[3]];
  const out = [];
  for (let i = 0; i + 2 < arr.length; i += 4) {
    const w = qrot(cloudPose.q, [arr[i], arr[i + 1], arr[i + 2]]);
    const c = qrot(inv, [w[0] + cloudPose.p[0] - camPose.p[0], w[1] + cloudPose.p[1] - camPose.p[1], w[2] + cloudPose.p[2] - camPose.p[2]]);
    if (c[2] < MIN_DEPTH) continue;
    out.push({ u: fx * c[0] / c[2] + cx, v: fy * c[1] / c[2] + cy, d: Math.hypot(c[0], c[1], c[2]) });
  }
  return out;
}

// 거리 → 색 (가까움 파랑 → 멂 빨강, maxD 에서 끝)
export function rangeColor(d, maxD = 5) {
  const t = Math.max(0, Math.min(1, d / maxD));
  const ch = (o) => Math.round(255 * Math.max(0, Math.min(1, 1.5 - Math.abs(4 * t - o))));
  return `rgb(${ch(3)},${ch(2)},${ch(1)})`;
}
