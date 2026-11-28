// How open each point of the still scene is to the room round it: in a corner, under a shelf,
// where a chair's leg meets the floor or books stand side by side, less of the room's light gets
// in, and the point is darker for it (ambient occlusion). Worked out from what was kept of the
// scene (its depth and normals: scene.wgsl's fsKeep) only when that changes, as the eye moves;
// relight.wgsl then dims the light by it, frame after frame, for nothing.

@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var keptNormal: texture_2d<f32>;
@group(0) @binding(2) var keptDepth: texture_depth_2d;
@group(0) @binding(3) var rough: texture_2d<f32>;

const REACH: f32 = 0.32; // m: how far round a point what closes it in is looked for
const SAMPLES: i32 = 12;
const STRENGTH: f32 = 1.5;
// (The camera's near plane over the span to its far one: see camera.ts.)
const NEAR_SHARE: f32 = 1.92e-4;

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4<f32> {
  let p = vec2<f32>(f32((vi << 1u) & 2u), f32(vi & 2u));
  return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
}

// A 4 x 4 ordered pattern (0..1): each pixel of a block looks round itself at a different turn,
// and softening over a block (fsSoften) then evens the grain out exactly.
fn turn4(pix: vec2<f32>) -> f32 {
  var m = array<f32, 16>(0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  let i = (u32(pix.y) & 3u) * 4u + (u32(pix.x) & 3u);
  return (m[i] + 0.5) / 16.0;
}

// Where in the world the surface seen at a pixel is.
fn worldAt(pix: vec2<f32>, depth: f32) -> vec3<f32> {
  let ndc = vec2<f32>(pix.x / F.resolution.x * 2.0 - 1.0, 1.0 - pix.y / F.resolution.y * 2.0);
  let w = F.invViewProj * vec4<f32>(ndc, depth, 1.0);
  return w.xyz / w.w;
}

// How open the point at this pixel is (1: nothing near it; toward 0: closed in on every side):
// the surfaces seen round it, within REACH, that rise above its own, each counted by how high it
// stands over the point's horizon.
@fragment
fn fsOcclusion(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let pix = vec2<i32>(pos.xy);
  let depth = textureLoad(keptDepth, pix, 0);
  let kept = textureLoad(keptNormal, pix, 0).xyz;
  // (The sky, and what gives its own light, has no surface to shade.)
  if (depth >= 1.0 || dot(kept, kept) < 0.25) { return vec4<f32>(1.0); }
  let P = worldAt(pos.xy, depth);
  // Which way the surface faces, from how it lies against its neighbours in the picture (of each
  // pair, the one nearer it in depth: not across an edge). Not the normal it is lit by, which
  // relief tilts, and which leaves and blades of grass borrow from elsewhere.
  let last = vec2<i32>(textureDimensions(keptDepth)) - 1;
  let left = textureLoad(keptDepth, clamp(pix + vec2<i32>(-1, 0), vec2<i32>(0), last), 0);
  let right = textureLoad(keptDepth, clamp(pix + vec2<i32>(1, 0), vec2<i32>(0), last), 0);
  let above = textureLoad(keptDepth, clamp(pix + vec2<i32>(0, -1), vec2<i32>(0), last), 0);
  let below = textureLoad(keptDepth, clamp(pix + vec2<i32>(0, 1), vec2<i32>(0), last), 0);
  let across = select(worldAt(pos.xy + vec2<f32>(1.0, 0.0), right) - P, P - worldAt(pos.xy - vec2<f32>(1.0, 0.0), left), abs(left - depth) < abs(right - depth));
  let down = select(worldAt(pos.xy + vec2<f32>(0.0, 1.0), below) - P, P - worldAt(pos.xy - vec2<f32>(0.0, 1.0), above), abs(above - depth) < abs(below - depth));
  var N = cross(across, down);
  if (dot(N, N) < 1e-20) { return vec4<f32>(1.0); }
  N = normalize(N);
  if (dot(N, F.camPos - P) < 0.0) { N = -N; }
  // REACH on the screen, in pixels (the projection's scale is the length of its second row).
  let zoom = length(vec3<f32>(F.viewProj[0][1], F.viewProj[1][1], F.viewProj[2][1]));
  let reach = min(REACH * 0.5 * F.resolution.y * zoom / distance(P, F.camPos), 0.2 * F.resolution.y);
  if (reach < 2.0) { return vec4<f32>(1.0); }
  let spin = turn4(pos.xy) * 6.2832;
  var shut = 0.0;
  for (var k = 0; k < SAMPLES; k++) {
    let a = spin + f32(k) * 2.39996;
    let q = pos.xy + vec2<f32>(cos(a), sin(a)) * (reach * sqrt((f32(k) + 0.5) / f32(SAMPLES)));
    if (q.x < 0.0 || q.y < 0.0 || q.x >= F.resolution.x || q.y >= F.resolution.y) { continue; }
    let d = textureLoad(keptDepth, vec2<i32>(q), 0);
    if (d >= 1.0) { continue; }
    let v = worldAt(floor(q) + 0.5, d) - P;
    let far = dot(v, v);
    shut += max(dot(v, N) * inverseSqrt(far + 1e-8) - 0.12, 0.0) * max(1.0 - far / (REACH * REACH), 0.0);
  }
  return vec4<f32>(clamp(1.0 - STRENGTH * shut / f32(SAMPLES), 0.0, 1.0));
}

// The same, evened out over each block of 4 x 4 pixels (but not across an edge, onto something
// nearer or further away).
@fragment
fn fsSoften(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let pix = vec2<i32>(pos.xy);
  let size = vec2<i32>(textureDimensions(rough));
  let depth = textureLoad(keptDepth, pix, 0);
  if (depth >= 1.0) { return vec4<f32>(1.0); }
  let away = 1.0 / (1.0 - depth + NEAR_SHARE);
  var sum = 0.0;
  var weight = 0.0;
  for (var j = -2; j < 2; j++) {
    for (var i = -2; i < 2; i++) {
      let q = clamp(pix + vec2<i32>(i, j), vec2<i32>(0), size - 1);
      let there = 1.0 / (1.0 - textureLoad(keptDepth, q, 0) + NEAR_SHARE);
      let w = step(abs(there - away), 0.05 * away);
      sum += w * textureLoad(rough, q, 0).r;
      weight += w;
    }
  }
  return vec4<f32>(sum / max(weight, 1.0));
}
