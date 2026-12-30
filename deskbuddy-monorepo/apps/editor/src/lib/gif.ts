/**
 * 无依赖的最小 GIF89a 编码器（纯逻辑，可在 Node / 浏览器中运行）：
 * - 单一全局调色板：6×7×6 = 252 色网格 + 4 个保留黑色；
 * - 透明色索引 255（alpha < 128 的像素在 transparent !== false 时视为透明）；
 * - LZW（min code size 8，clear=256，end=257，最多 12 位码，码表满 4096 时发 clear 重置）；
 * - 每帧 Graphic Control Extension：disposal method 2、延迟（厘秒）、透明标志；
 * - 可选 NETSCAPE2.0 循环扩展（loop 0 表示无限循环）。
 */

export interface GifFrame {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

export interface GifOptions {
  /** 每帧延迟（毫秒），默认 100ms（写入 GIF 时换算为厘秒，四舍五入） */
  delayMs?: number;
  /** 循环次数；0 表示无限循环。未提供时不写入 NETSCAPE2.0 扩展 */
  loop?: number;
  /** 是否启用透明色（默认 true；显式 false 时忽略 alpha 通道） */
  transparent?: boolean;
}

export const GIF_PALETTE_RED_LEVELS = 6;
export const GIF_PALETTE_GREEN_LEVELS = 7;
export const GIF_PALETTE_BLUE_LEVELS = 6;
/** 实际用于量化的颜色数量：6 × 7 × 6 = 252，索引 0..251 */
export const GIF_PALETTE_COLOR_COUNT =
  GIF_PALETTE_RED_LEVELS * GIF_PALETTE_GREEN_LEVELS * GIF_PALETTE_BLUE_LEVELS;
/** 透明色索引（252..255 保留，255 用作透明） */
export const GIF_TRANSPARENT_INDEX = 255;
export const GIF_MIN_CODE_SIZE = 8;
const GIF_MAX_CODE = 4095;
const GIF_MAX_DIMENSION = 65535;

function channelLevelValue(index: number, levels: number): number {
  if (levels <= 1) return 0;
  return Math.round((index * 255) / (levels - 1));
}

function clampChannel(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(255, Math.max(0, value));
}

function quantizeChannel(value: number, levels: number): number {
  if (levels <= 1) return 0;
  return Math.round((clampChannel(value) / 255) * (levels - 1));
}

/** 将 RGB 量化到 6×7×6 调色板索引（0..251），结果确定可复现 */
export function quantizeToPalette(r: number, g: number, b: number): number {
  const ri = quantizeChannel(r, GIF_PALETTE_RED_LEVELS);
  const gi = quantizeChannel(g, GIF_PALETTE_GREEN_LEVELS);
  const bi = quantizeChannel(b, GIF_PALETTE_BLUE_LEVELS);
  return ri * (GIF_PALETTE_GREEN_LEVELS * GIF_PALETTE_BLUE_LEVELS) + gi * GIF_PALETTE_BLUE_LEVELS + bi;
}

/** 构造 256 项 GIF 全局调色板（768 字节）；252..255 填充黑色 */
export function buildGifPalette(): Uint8Array {
  const palette = new Uint8Array(256 * 3);
  for (let ri = 0; ri < GIF_PALETTE_RED_LEVELS; ri += 1) {
    for (let gi = 0; gi < GIF_PALETTE_GREEN_LEVELS; gi += 1) {
      for (let bi = 0; bi < GIF_PALETTE_BLUE_LEVELS; bi += 1) {
        const index =
          ri * (GIF_PALETTE_GREEN_LEVELS * GIF_PALETTE_BLUE_LEVELS) + gi * GIF_PALETTE_BLUE_LEVELS + bi;
        const offset = index * 3;
        palette[offset] = channelLevelValue(ri, GIF_PALETTE_RED_LEVELS);
        palette[offset + 1] = channelLevelValue(gi, GIF_PALETTE_GREEN_LEVELS);
        palette[offset + 2] = channelLevelValue(bi, GIF_PALETTE_BLUE_LEVELS);
      }
    }
  }
  return palette;
}

class LsbBitWriter {
  private readonly bytes: number[] = [];
  private bitBuffer = 0;
  private bitCount = 0;

  writeBits(value: number, bits: number): void {
    const mask = (1 << bits) - 1;
    this.bitBuffer |= (value & mask) << this.bitCount;
    this.bitCount += bits;
    while (this.bitCount >= 8) {
      this.bytes.push(this.bitBuffer & 0xff);
      this.bitBuffer >>>= 8;
      this.bitCount -= 8;
    }
  }

  finish(): Uint8Array {
    if (this.bitCount > 0) {
      this.bytes.push(this.bitBuffer & 0xff);
      this.bitBuffer = 0;
      this.bitCount = 0;
    }
    return Uint8Array.from(this.bytes);
  }
}

/**
 * GIF LZW 编码（不包含子块分块与 0x00 终止符，只输出压缩字节流）。
 * 码长增长时机与标准解码器严格对齐：
 * - 正常循环内：分配新码后若 nextCode > (1 << codeSize) 则码长 +1（等价于下一轮输出前增长）；
 * - 末尾：发出最后一个前缀码后，模拟解码器为最后一段补一个词条并可能增长码长，再发 END。
 */
function gifLzwEncode(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  const writer = new LsbBitWriter();
  let codeSize = minCodeSize + 1;
  let nextCode = endCode + 1;
  const dictionary = new Map<number, number>();

  writer.writeBits(clearCode, codeSize);
  if (indices.length === 0) {
    writer.writeBits(endCode, codeSize);
    return writer.finish();
  }

  let prefix = indices[0] ?? 0;
  for (let i = 1; i < indices.length; i += 1) {
    const nextByte = indices[i] ?? 0;
    const key = prefix * 256 + nextByte;
    const existing = dictionary.get(key);
    if (existing !== undefined) {
      prefix = existing;
      continue;
    }

    writer.writeBits(prefix, codeSize);
    if (nextCode <= GIF_MAX_CODE) {
      dictionary.set(key, nextCode);
      nextCode += 1;
      if (nextCode > 1 << codeSize && codeSize < 12) {
        codeSize += 1;
      }
    } else {
      writer.writeBits(clearCode, codeSize);
      dictionary.clear();
      nextCode = endCode + 1;
      codeSize = minCodeSize + 1;
    }
    prefix = nextByte;
  }

  writer.writeBits(prefix, codeSize);
  // 解码器读到最后一个前缀码后仍会补一条词条，可能令码长 +1；END 必须用与之一致的码长发
  if (nextCode === 1 << codeSize && codeSize < 12) {
    codeSize += 1;
  }
  writer.writeBits(endCode, codeSize);
  return writer.finish();
}

function appendUint16(target: number[], value: number): void {
  target.push(value & 0xff, (value >>> 8) & 0xff);
}

function appendAscii(target: number[], text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    target.push(text.charCodeAt(i) & 0xff);
  }
}

function appendSubBlocks(target: number[], data: Uint8Array): void {
  let offset = 0;
  while (offset < data.length) {
    const length = Math.min(255, data.length - offset);
    target.push(length);
    for (let i = 0; i < length; i += 1) {
      target.push(data[offset + i] ?? 0);
    }
    offset += length;
  }
  target.push(0x00);
}

function validateFrames(frames: readonly GifFrame[]): { width: number; height: number } {
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new Error('GIF 至少需要一帧');
  }
  const first = frames[0];
  if (!first) throw new Error('GIF 至少需要一帧');
  const { width, height } = first;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error('GIF 帧宽高必须是正整数');
  }
  if (width > GIF_MAX_DIMENSION || height > GIF_MAX_DIMENSION) {
    throw new Error(`GIF 帧尺寸不能超过 ${GIF_MAX_DIMENSION}px`);
  }
  for (let index = 0; index < frames.length; index += 1) {
    const frame = frames[index];
    if (!frame) throw new Error(`GIF 第 ${index + 1} 帧缺失`);
    if (frame.width !== width || frame.height !== height) {
      throw new Error('GIF 所有帧必须具有相同尺寸');
    }
    const required = width * height * 4;
    if (!frame.data || frame.data.length < required) {
      throw new Error(`GIF 第 ${index + 1} 帧像素数据不足（需要 ${required} 字节 RGBA）`);
    }
  }
  return { width, height };
}

/**
 * 将若干等尺寸 RGBA 帧编码为 GIF89a 字节流。
 * 相同输入与选项输出完全一致。
 */
export function encodeGifFrames(frames: readonly GifFrame[], options: GifOptions = {}): Uint8Array {
  const { width, height } = validateFrames(frames);

  const delayMs = options.delayMs ?? 100;
  if (!Number.isFinite(delayMs) || delayMs < 0) {
    throw new Error('delayMs 必须是非负有限数字');
  }
  const delayCentiseconds = Math.min(65535, Math.round(delayMs / 10));

  let loopCount: number | undefined;
  if (options.loop !== undefined) {
    if (!Number.isFinite(options.loop) || !Number.isInteger(options.loop) || options.loop < 0) {
      throw new Error('loop 必须是非负整数（0 表示无限循环）');
    }
    loopCount = Math.min(65535, options.loop);
  }

  const transparent = options.transparent !== false;
  const palette = buildGifPalette();
  const out: number[] = [];

  // Header
  appendAscii(out, 'GIF89a');

  // Logical Screen Descriptor
  appendUint16(out, width);
  appendUint16(out, height);
  // GCT flag=1, color resolution=7, sort=0, GCT size=7 (256 entries) => 0xF7
  out.push(0xf7, 0x00, 0x00);

  // Global Color Table
  for (let i = 0; i < palette.length; i += 1) {
    out.push(palette[i] ?? 0);
  }

  // NETSCAPE2.0 looping extension
  if (loopCount !== undefined) {
    out.push(0x21, 0xff, 0x0b);
    appendAscii(out, 'NETSCAPE2.0');
    out.push(0x03, 0x01);
    appendUint16(out, loopCount);
    out.push(0x00);
  }

  for (const frame of frames) {
    // Graphic Control Extension
    out.push(0x21, 0xf9, 0x04);
    // disposal method 2 (restore to background) << 2 = 0x08；透明标志位 0x01
    out.push(transparent ? 0x09 : 0x08);
    appendUint16(out, delayCentiseconds);
    out.push(transparent ? GIF_TRANSPARENT_INDEX : 0x00);
    out.push(0x00);

    // Image Descriptor
    out.push(0x2c);
    appendUint16(out, 0);
    appendUint16(out, 0);
    appendUint16(out, width);
    appendUint16(out, height);
    out.push(0x00); // 无局部调色板、非隔行

    // 量化索引
    const pixelCount = width * height;
    const indices = new Uint8Array(pixelCount);
    const data = frame.data;
    for (let pixel = 0; pixel < pixelCount; pixel += 1) {
      const offset = pixel * 4;
      const r = data[offset] ?? 0;
      const g = data[offset + 1] ?? 0;
      const b = data[offset + 2] ?? 0;
      const alpha = data[offset + 3] ?? 255;
      if (transparent && alpha < 128) {
        indices[pixel] = GIF_TRANSPARENT_INDEX;
      } else {
        indices[pixel] = quantizeToPalette(r, g, b);
      }
    }

    // LZW 最小码长 + 压缩数据子块
    out.push(GIF_MIN_CODE_SIZE);
    const lzw = gifLzwEncode(indices, GIF_MIN_CODE_SIZE);
    appendSubBlocks(out, lzw);
  }

  // Trailer
  out.push(0x3b);
  return Uint8Array.from(out);
}
