// 이미지 위 포인트클라우드 겹치기 — TF 누적(shared/tf.js)과 투영(frontend/web/lib/project.js).
//   실행: node test/test_project.mjs
import assert from 'assert';
import { addTransforms, tfFrames } from '../shared/tf.js';
import { projectCloud, poseOf, isLinked, rangeColor } from '../frontend/web/lib/project.js';

// radar(x 앞·y 왼쪽·z 위) 위 0.15 m 에 광학 camera(z 앞·x 오른쪽·y 아래) — static_transform_publisher 0 0 0.15 -1.5708 0 -1.5708
const h = 0.5;
const edges = new Map();
addTransforms(edges, { transforms: [{ header: { frame_id: '/radar' }, child_frame_id: 'camera',
  transform: { translation: { x: 0, y: 0, z: 0.15 }, rotation: { x: -h, y: h, z: -h, w: h } } }] });
const frames = Object.fromEntries(tfFrames(edges).map((f) => [f.id, f]));
assert.deepStrictEqual(Object.keys(frames), ['camera']);
assert.strictEqual(frames.camera.parent, 'radar');
assert.ok(isLinked(frames, 'radar', 'camera'));
assert.ok(!isLinked(frames, 'lidar', 'camera_2'));

const K = [600, 0, 480, 0, 600, 270, 0, 0, 1];
const pts = new Float32Array([
  2, 0, 0.15, 0,      // 카메라 높이 정면 2 m → 영상 중앙
  2, 0.5, 0.15, 0,    // 왼쪽 → 중앙보다 왼쪽(u 작음)
  2, 0, 0.65, 0,      // 위 → 중앙보다 위(v 작음)
  -1, 0, 0, 0,        // 뒤 → 버림
]);
const out = projectCloud(pts, poseOf(frames, 'radar'), poseOf(frames, 'camera'), K);
assert.strictEqual(out.length, 3);
const near = (a, b) => Math.abs(a - b) < 1e-3;
assert.ok(near(out[0].u, 480) && near(out[0].v, 270), JSON.stringify(out[0]));
assert.ok(near(out[0].d, 2));
assert.ok(near(out[1].u, 480 - 600 * 0.5 / 2) && near(out[1].v, 270), JSON.stringify(out[1]));
assert.ok(near(out[2].u, 480) && near(out[2].v, 270 - 600 * 0.5 / 2), JSON.stringify(out[2]));

assert.strictEqual(rangeColor(0), 'rgb(0,0,128)');
assert.strictEqual(rangeColor(99), 'rgb(128,0,0)');
console.log('test_project ok');
