// 生成示例角色模型包（config/demo-model）：纯 Node 绘制占位分层贴图 + 手写 model.json。
// 用途：E2E（复制到临时 userData/models）、手工演示（复制到 userData/models 或设 DESKBUDDY_MODEL_DIR）。
// 运行：node apps/desktop/scripts/generate-demo-model.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(here, '..');
const outDir = resolve(desktopDir, 'config', 'demo-model');
const texturesDir = resolve(outDir, 'textures');
mkdirSync(texturesDir, { recursive: true });

const clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
const hexToRgb = (hex) => {
  const h = hex.replace('#', '');
  return [
    Number.parseInt(h.slice(0, 2), 16),
    Number.parseInt(h.slice(2, 4), 16),
    Number.parseInt(h.slice(4, 6), 16),
  ];
};
const mix = (a, b, t) => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const inEllipse = (u, v, cx, cy, rx, ry) => ((u - cx) / rx) ** 2 + ((v - cy) / ry) ** 2 <= 1;
const inRoundedRect = (u, v, l, t, r, b, radius) => {
  if (u < l || u > r || v < t || v > b) return false;
  const cx = clamp(u, l + radius, r - radius);
  const cy = clamp(v, t + radius, b - radius);
  return (u - cx) ** 2 + (v - cy) ** 2 <= radius * radius;
};

const PALETTE = {
  hair: hexToRgb('#a78bfa'),
  hairDark: hexToRgb('#7c3aed'),
  hairLight: hexToRgb('#c4b5fd'),
  body: hexToRgb('#93c5fd'),
  bodyLight: hexToRgb('#dbeafe'),
  bodyDark: hexToRgb('#3b82f6'),
  skin: hexToRgb('#fff1e6'),
  skinEdge: hexToRgb('#fbcfe8'),
  blush: hexToRgb('#fb7185'),
  eye: hexToRgb('#312e81'),
  mouth: hexToRgb('#9d174d'),
  tongue: hexToRgb('#fb7185'),
};

function sampleBody(u, v) {
  // 身体：圆润躯干 + 肚皮高光 + 描边
  const outer = inRoundedRect(u, v, 0.14, 0.06, 0.86, 0.96, 0.34);
  if (!outer) return null;
  const inner = inRoundedRect(u, v, 0.18, 0.1, 0.82, 0.92, 0.3);
  if (!inner) return [...PALETTE.bodyDark, 1];
  if (inEllipse(u, v, 0.5, 0.62, 0.22, 0.2)) {
    return [...mix(PALETTE.bodyLight, [255, 255, 255], 0.35), 1];
  }
  return [...mix(PALETTE.body, PALETTE.bodyLight, clamp((0.5 - v) * 0.4 + 0.25)), 1];
}

function sampleFace(u, v) {
  // 脸：暖色椭圆 + 腮红 + 细描边
  if (!inEllipse(u, v, 0.5, 0.5, 0.45, 0.46)) return null;
  if (!inEllipse(u, v, 0.5, 0.5, 0.43, 0.44)) return [...PALETTE.skinEdge, 1];
  // 腮红
  if (inEllipse(u, v, 0.28, 0.62, 0.09, 0.055) || inEllipse(u, v, 0.72, 0.62, 0.09, 0.055)) {
    return [...mix(PALETTE.skin, PALETTE.blush, 0.42), 1];
  }
  return [...PALETTE.skin, 1];
}

function sampleHair(u, v) {
  // 头发：顶部发盖 + 两侧垂发，带高光
  const cap = inEllipse(u, v, 0.5, 0.42, 0.44, 0.36);
  const leftLock = inRoundedRect(u, v, 0.08, 0.4, 0.24, 0.94, 0.1);
  const rightLock = inRoundedRect(u, v, 0.76, 0.4, 0.92, 0.94, 0.1);
  if (!cap && !leftLock && !rightLock) return null;
  const edge = inEllipse(u, v, 0.5, 0.42, 0.42, 0.34) || inRoundedRect(u, v, 0.1, 0.4, 0.22, 0.92, 0.08) || inRoundedRect(u, v, 0.78, 0.4, 0.9, 0.92, 0.08);
  if (!edge) return [...PALETTE.hairDark, 1];
  if (inEllipse(u, v, 0.36, 0.27, 0.1, 0.08)) {
    return [...PALETTE.hairLight, 1];
  }
  return [...PALETTE.hair, 1];
}

function sampleEyes(u, v) {
  // 左右各一只眼（贴图左半 / 右半），高光让眨眼前后都可辨认
  const centers = [0.25, 0.75];
  for (const cx of centers) {
    if (!inEllipse(u, v, cx, 0.5, 0.17, 0.2)) continue;
    if (inEllipse(u, v, cx - 0.05, 0.42, 0.05, 0.06)) return [255, 255, 255, 1];
    if (inEllipse(u, v, cx + 0.05, 0.58, 0.025, 0.03)) return [...PALETTE.hairLight, 1];
    return [...PALETTE.eye, 1];
  }
  return null;
}

function sampleMouth(u, v) {
  // 嘴：深色椭圆口腔 + 舌头
  if (!inEllipse(u, v, 0.5, 0.5, 0.3, 0.26)) return null;
  if (inEllipse(u, v, 0.5, 0.62, 0.16, 0.11)) return [...PALETTE.tongue, 1];
  return [...PALETTE.mouth, 1];
}

function renderRgba(size, sample) {
  const ss = 4;
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const u = (x + (sx + 0.5) / ss) / size;
          const v = (y + (sy + 0.5) / ss) / size;
          const s = sample(u, v);
          if (s) {
            r += s[0] * s[3];
            g += s[1] * s[3];
            b += s[2] * s[3];
            a += s[3];
          }
        }
      }
      const n = ss * ss;
      const alpha = a / n;
      const i = (y * size + x) * 4;
      if (alpha > 0) {
        out[i] = Math.round(r / a);
        out[i + 1] = Math.round(g / a);
        out[i + 2] = Math.round(b / a);
      }
      out[i + 3] = Math.round(clamp(alpha, 0, 1) * 255);
    }
  }
  return out;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(
      raw,
      y * (width * 4 + 1) + 1,
    );
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const TEXTURE_SIZE = 256;

const textures = [
  ['body.png', sampleBody],
  ['face.png', sampleFace],
  ['hair.png', sampleHair],
  ['eyes.png', sampleEyes],
  ['mouth.png', sampleMouth],
];

for (const [fileName, sample] of textures) {
  const rgba = renderRgba(TEXTURE_SIZE, sample);
  writeFileSync(resolve(texturesDir, fileName), encodePng(TEXTURE_SIZE, TEXTURE_SIZE, rgba));
}

const modelDocument = {
  formatVersion: '1.0.0',
  modelId: 'demo',
  name: '示例角色（分层占位）',
  version: '1.0.0',
  notes: '由 scripts/generate-demo-model.mjs 生成的示例模型包，用于演示分层网格、自定义动作 look_around、口型与眨眼。',
  canvas: { width: 300, height: 340, originX: 150, originY: 177 },
  images: textures.map(([fileName]) => ({
    name: fileName.replace(/\.png$/u, ''),
    file: `textures/${fileName}`,
    width: TEXTURE_SIZE,
    height: TEXTURE_SIZE,
  })),
  parameters: [
    { id: 'headAngleX', label: '头部左右', min: -30, max: 30, default: 0, standard: true },
    { id: 'eyeOpenLeft', label: '左眼开合', min: 0, max: 1, default: 1, standard: true },
    { id: 'eyeOpenRight', label: '右眼开合', min: 0, max: 1, default: 1, standard: true },
    { id: 'mouthOpen', label: '张嘴', min: 0, max: 1, default: 0, standard: true },
    { id: 'mouthForm', label: '嘴型', min: -1, max: 1, default: 0, standard: true },
    { id: 'breath', label: '呼吸', min: 0, max: 1, default: 0, standard: true },
    { id: 'hairSwayFront', label: '前发摆动', min: -1, max: 1, default: 0, standard: true },
  ],
  deformers: [
    {
      id: 'warp_head',
      name: '头部网格变形',
      type: 'warp',
      parent: null,
      bounds: { x: -50, y: 70, width: 100, height: 88 },
      cols: 2,
      rows: 2,
      bindings: [{ parameter: 'headAngleX', keys: [-30, 0, 30] }],
      keyforms: [
        { values: { headAngleX: -30 }, points: [-66, 70, 36, 74, -64, 156, 38, 152] },
        { values: { headAngleX: 0 }, points: [-50, 70, 50, 70, -50, 158, 50, 158] },
        { values: { headAngleX: 30 }, points: [-36, 74, 66, 70, -38, 152, 64, 156] },
      ],
    },
    {
      id: 'rot_hair',
      name: '后发摆动',
      type: 'rotation',
      parent: null,
      pivot: { x: 0, y: 150 },
      restTransform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
      bindings: [{ parameter: 'hairSwayFront', keys: [-1, 0, 1] }],
      keyforms: [
        { values: { hairSwayFront: -1 }, transform: { rotation: -14 } },
        { values: { hairSwayFront: 0 }, transform: { rotation: 0 } },
        { values: { hairSwayFront: 1 }, transform: { rotation: 14 } },
      ],
    },
  ],
  artMeshes: [
    {
      id: 'hair_mesh',
      name: '后发',
      image: 'hair',
      zIndex: 5,
      opacity: 1,
      blendMode: 'normal',
      parent: 'rot_hair',
      vertices: [-42, 98, 42, 98, 42, 172, -42, 172],
      uv: [0, 0, 1, 0, 1, 1, 0, 1],
      indices: [0, 1, 2, 0, 2, 3],
    },
    {
      id: 'body_mesh',
      name: '身体',
      image: 'body',
      zIndex: 10,
      opacity: 1,
      blendMode: 'normal',
      parent: null,
      vertices: [-48, 0, 48, 0, 48, 82, -48, 82],
      uv: [0, 0, 1, 0, 1, 1, 0, 1],
      indices: [0, 1, 2, 0, 2, 3],
      bindings: [{ parameter: 'breath', keys: [0, 1] }],
      keyforms: [
        { values: { breath: 0 }, vertices: [-48, 0, 48, 0, 48, 82, -48, 82] },
        { values: { breath: 1 }, vertices: [-49, 0, 49, 0, 48, 85, -48, 85] },
      ],
    },
    {
      id: 'face_mesh',
      name: '脸',
      image: 'face',
      zIndex: 12,
      opacity: 1,
      blendMode: 'normal',
      parent: 'warp_head',
      vertices: [-42, 80, 42, 80, 42, 152, -42, 152],
      uv: [0, 0, 1, 0, 1, 1, 0, 1],
      indices: [0, 1, 2, 0, 2, 3],
    },
    {
      id: 'eye_left_mesh',
      name: '左眼',
      image: 'eyes',
      zIndex: 14,
      opacity: 1,
      blendMode: 'normal',
      parent: 'warp_head',
      vertices: [-28, 122, -12, 122, -12, 136, -28, 136],
      uv: [0, 0, 0.5, 0, 0.5, 1, 0, 1],
      indices: [0, 1, 2, 0, 2, 3],
      bindings: [{ parameter: 'eyeOpenLeft', keys: [0, 1] }],
      keyforms: [
        { values: { eyeOpenLeft: 0 }, vertices: [-28, 128.2, -12, 128.2, -12, 129.8, -28, 129.8] },
        { values: { eyeOpenLeft: 1 }, vertices: [-28, 122, -12, 122, -12, 136, -28, 136] },
      ],
    },
    {
      id: 'eye_right_mesh',
      name: '右眼',
      image: 'eyes',
      zIndex: 14,
      opacity: 1,
      blendMode: 'normal',
      parent: 'warp_head',
      vertices: [12, 122, 28, 122, 28, 136, 12, 136],
      uv: [0.5, 0, 1, 0, 1, 1, 0.5, 1],
      indices: [0, 1, 2, 0, 2, 3],
      bindings: [{ parameter: 'eyeOpenRight', keys: [0, 1] }],
      keyforms: [
        { values: { eyeOpenRight: 0 }, vertices: [12, 128.2, 28, 128.2, 28, 129.8, 12, 129.8] },
        { values: { eyeOpenRight: 1 }, vertices: [12, 122, 28, 122, 28, 136, 12, 136] },
      ],
    },
    {
      id: 'mouth_mesh',
      name: '嘴',
      image: 'mouth',
      zIndex: 15,
      opacity: 1,
      blendMode: 'normal',
      parent: 'warp_head',
      vertices: [-11, 97, 11, 97, 11, 109, -11, 109],
      uv: [0, 0, 1, 0, 1, 1, 0, 1],
      indices: [0, 1, 2, 0, 2, 3],
      bindings: [{ parameter: 'mouthOpen', keys: [0, 1] }],
      keyforms: [
        { values: { mouthOpen: 0 }, vertices: [-11, 97, 11, 97, 11, 109, -11, 109] },
        { values: { mouthOpen: 1 }, vertices: [-11, 93, 11, 93, 11, 113, -11, 113] },
      ],
    },
  ],
  expressions: [
    {
      id: 'happy',
      name: '微笑',
      emotion: 'happy',
      parameters: { mouthForm: 0.8, eyeOpenLeft: 0.35, eyeOpenRight: 0.35 },
      fadeInMs: 150,
      fadeOutMs: 200,
    },
    {
      id: 'surprised',
      name: '惊讶',
      emotion: 'surprised',
      parameters: { eyeOpenLeft: 1, eyeOpenRight: 1, mouthOpen: 0.7, mouthForm: 0 },
      fadeInMs: 100,
      fadeOutMs: 180,
    },
  ],
  motions: [
    {
      id: 'idle',
      name: '待机呼吸',
      action: 'idle',
      durationMs: 3000,
      loop: true,
      loopCount: 0,
      fadeInMs: 200,
      fadeOutMs: 300,
      tracks: [
        {
          parameter: 'breath',
          keys: [
            { t: 0, value: 0, easing: 'easeInOut' },
            { t: 1500, value: 1, easing: 'easeInOut' },
            { t: 3000, value: 0, easing: 'easeInOut' },
          ],
        },
      ],
    },
    {
      id: 'look_around',
      name: '左右张望',
      action: 'look_around',
      durationMs: 1600,
      loop: false,
      fadeInMs: 120,
      fadeOutMs: 220,
      events: [{ timeMs: 400, type: 'effect', effect: 'sparkle' }],
      tracks: [
        {
          parameter: 'headAngleX',
          keys: [
            { t: 0, value: 0, easing: 'easeInOut' },
            { t: 600, value: -25, easing: 'easeInOut' },
            { t: 1100, value: 25, easing: 'easeInOut' },
            { t: 1600, value: 0, easing: 'easeInOut' },
          ],
        },
        {
          parameter: 'mouthOpen',
          mode: 'add',
          keys: [
            { t: 0, value: 0 },
            { t: 300, value: 0.2 },
            { t: 1600, value: 0 },
          ],
        },
      ],
    },
    {
      id: 'wave',
      name: '挥手',
      action: 'wave',
      durationMs: 900,
      loop: false,
      fadeInMs: 100,
      fadeOutMs: 160,
      tracks: [
        {
          parameter: 'breath',
          keys: [
            { t: 0, value: 0 },
            { t: 450, value: 1, easing: 'easeInOut' },
            { t: 900, value: 0, easing: 'easeInOut' },
          ],
        },
      ],
    },
  ],
  physics: [
    {
      id: 'hair_sway',
      name: '头发惯性',
      inputs: [{ parameter: 'headAngleX', weight: 1 }],
      output: 'hairSwayFront',
      stiffness: 6,
      damping: 2.2,
      gravity: 0,
      wind: 0,
      maxSpeed: 4,
    },
  ],
  defaults: {
    idleMotionId: 'idle',
    autoBlink: true,
    blinkMinIntervalMs: 1500,
    blinkMaxIntervalMs: 2000,
    blinkDurationMs: 180,
  },
};

writeFileSync(resolve(outDir, 'model.json'), `${JSON.stringify(modelDocument, null, 2)}\n`, 'utf8');

console.log(`已生成示例模型包：${outDir}`);
for (const [fileName] of textures) {
  console.log(`  textures/${fileName}`);
}
