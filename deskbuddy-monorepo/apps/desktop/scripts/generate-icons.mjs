// 生成应用图标（PNG / ICO）与系统托盘图标。
// 纯 Node 实现，无第三方依赖：超采样绘制 → 降采样 → 手写 PNG 编码 → 打包 ICO。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const assetsDir = resolve(root, 'assets');
mkdirSync(assetsDir, { recursive: true });

function clamp(v, lo = 0, hi = 1) {
  return v < lo ? lo : v > hi ? hi : v;
}

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [
    Number.parseInt(h.slice(0, 2), 16),
    Number.parseInt(h.slice(2, 4), 16),
    Number.parseInt(h.slice(4, 6), 16),
  ];
}

function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function inRoundedRect(u, v, l, t, r, b, radius) {
  if (u < l || u > r || v < t || v > b) return false;
  const cx = clamp(u, l + radius, r - radius);
  const cy = clamp(v, t + radius, b - radius);
  return (u - cx) ** 2 + (v - cy) ** 2 <= radius * radius;
}

function inEllipse(u, v, cx, cy, rx, ry) {
  return ((u - cx) / rx) ** 2 + ((v - cy) / ry) ** 2 <= 1;
}

function inTriangle(u, v, a, b, c) {
  const sign = (p1, p2, p3) => (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1]);
  const d1 = sign([u, v], a, b);
  const d2 = sign([u, v], b, c);
  const d3 = sign([u, v], c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/** 在归一化坐标 (u,v) 上对一个点采样，返回 [r,g,b,a(0..1)] 或 null */
function sample(u, v, { withBackground }) {
  if (withBackground) {
    const glyph = sampleCharacter(u, v);
    if (glyph) return glyph;
    if (inRoundedRect(u, v, 0.035, 0.035, 0.965, 0.965, 0.22)) {
      const top = hexToRgb('#8b5cf6');
      const bottom = hexToRgb('#f0abfc');
      const c = mix(top, bottom, clamp((v - 0.035) / 0.93));
      // 高光
      const glow = Math.exp(-(((u - 0.28) ** 2) / 0.04 + ((v - 0.22) ** 2) / 0.03));
      const lit = mix(c, [255, 255, 255], glow * 0.25);
      return [...lit, 1];
    }
    return null;
  }
  // 透明背景时把角色整体放大居中
  const k = 0.86;
  u = 0.5 + (u - 0.5) / k;
  v = 0.54 + (v - 0.54) / k;
  if (inEllipse(u, v, 0.5, 0.25, 0.2, 0.2)) {
    // 占位：让裁剪区域为空
  }
  return sampleCharacter(u, v);
}

function sampleCharacter(u, v) {
  // 左耳
  if (inTriangle(u, v, [0.2, 0.36], [0.29, 0.1], [0.46, 0.27])) {
    if (inTriangle(u, v, [0.255, 0.31], [0.3, 0.17], [0.4, 0.27])) {
      return [...hexToRgb('#f9a8d4'), 1];
    }
    return [...hexToRgb('#c4b5fd'), 1];
  }
  // 右耳
  if (inTriangle(u, v, [0.8, 0.36], [0.71, 0.1], [0.54, 0.27])) {
    if (inTriangle(u, v, [0.745, 0.31], [0.7, 0.17], [0.6, 0.27])) {
      return [...hexToRgb('#f9a8d4'), 1];
    }
    return [...hexToRgb('#c4b5fd'), 1];
  }
  // 刘海
  if (inEllipse(u, v, 0.5, 0.445, 0.3, 0.135)) {
    return [...hexToRgb('#c4b5fd'), 1];
  }
  // 脸
  if (inEllipse(u, v, 0.5, 0.585, 0.29, 0.26)) {
    // 腮红
    const blushL = inEllipse(u, v, 0.305, 0.675, 0.048, 0.03);
    const blushR = inEllipse(u, v, 0.695, 0.675, 0.048, 0.03);
    if (blushL || blushR) {
      return [...mix(hexToRgb('#fff1f2'), hexToRgb('#fb7185'), 0.55), 1];
    }
    // 眼睛
    const eyeL = inEllipse(u, v, 0.395, 0.6, 0.036, 0.05);
    const eyeR = inEllipse(u, v, 0.605, 0.6, 0.036, 0.05);
    if (eyeL || eyeR) {
      const hl =
        inEllipse(u, v, 0.384, 0.584, 0.012, 0.015) || inEllipse(u, v, 0.594, 0.584, 0.012, 0.015);
      const hl2 =
        inEllipse(u, v, 0.407, 0.618, 0.006, 0.007) || inEllipse(u, v, 0.617, 0.618, 0.006, 0.007);
      if (hl || hl2) return [255, 255, 255, 1];
      return [...hexToRgb('#312e81'), 1];
    }
    // 猫嘴
    if (inEllipse(u, v, 0.482, 0.69, 0.018, 0.015) || inEllipse(u, v, 0.518, 0.69, 0.018, 0.015)) {
      return [...hexToRgb('#9d174d'), 1];
    }
    return [...hexToRgb('#fff7f5'), 1];
  }
  // 头发外轮廓（仅在脸外侧露出）
  if (inEllipse(u, v, 0.5, 0.56, 0.335, 0.31)) {
    return [...hexToRgb('#a78bfa'), 1];
  }
  // 小星星装饰
  const sx = u - 0.82;
  const sy = v - 0.2;
  const star = Math.abs(sx) + Math.abs(sy) < 0.055 && Math.abs(sx * sx - sy * sy) < 0.0018;
  if (star) return [255, 251, 235, 1];
  return null;
}

function renderRgba(size, opts) {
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
          const s = sample(u, v, opts);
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

export function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(
      raw,
      y * (width * 4 + 1) + 1,
    );
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIco(images) {
  // images: [{ size, png }]
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + images.length * 16;
  for (const { size, png } of images) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += png.length;
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

const iconPng = encodePng(256, 256, renderRgba(256, { withBackground: true }));
writeFileSync(resolve(assetsDir, 'icon.png'), iconPng);

const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const icoImages = icoSizes.map((size) => ({
  size,
  png: encodePng(size, size, renderRgba(size, { withBackground: true })),
}));
writeFileSync(resolve(assetsDir, 'icon.ico'), buildIco(icoImages));

const trayPng = encodePng(32, 32, renderRgba(32, { withBackground: false }));
writeFileSync(resolve(assetsDir, 'tray.png'), trayPng);

console.log(
  `icons generated: icon.png (${iconPng.length}B), icon.ico (${buildIco(icoImages).length}B), tray.png (${trayPng.length}B)`,
);
