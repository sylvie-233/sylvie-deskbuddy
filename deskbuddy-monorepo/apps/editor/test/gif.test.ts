import { describe, expect, it } from 'vitest';
import {
  GIF_PALETTE_BLUE_LEVELS,
  GIF_PALETTE_COLOR_COUNT,
  GIF_PALETTE_GREEN_LEVELS,
  GIF_PALETTE_RED_LEVELS,
  GIF_TRANSPARENT_INDEX,
  buildGifPalette,
  encodeGifFrames,
  quantizeToPalette,
  type GifFrame,
  type GifOptions,
} from '../src/lib/gif';

interface ParsedFrame {
  packed: number;
  delay: number;
  transparentIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  minCodeSize: number;
  indices: number[];
  compressedLength: number;
}

interface ParsedGif {
  signature: string;
  width: number;
  height: number;
  packed: number;
  backgroundIndex: number;
  aspect: number;
  gct: Uint8Array;
  appExtensions: Array<{ identifier: string; loop?: number }>;
  frames: ParsedFrame[];
  trailer: number;
  byteLength: number;
}

function readUint16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

/** 独立实现的 LZW 解码器（按标准 GIF 解码器码长增长时机） */
function decodeGifLzw(data: Uint8Array, minCodeSize: number, expectedCount: number): number[] {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = endCode + 1;
  let dictionary = new Map<number, number[]>();
  let previous: number[] | null = null;
  const output: number[] = [];
  let bitPosition = 0;

  const readCode = (): number | null => {
    if (bitPosition + codeSize > data.length * 8) return null;
    let code = 0;
    for (let bit = 0; bit < codeSize; bit += 1) {
      const byteIndex = Math.floor(bitPosition / 8);
      const bitIndex = bitPosition % 8;
      const value = ((data[byteIndex] ?? 0) >> bitIndex) & 1;
      code |= value << bit;
      bitPosition += 1;
    }
    return code;
  };

  while (true) {
    const code = readCode();
    if (code === null) break;
    if (code === clearCode) {
      dictionary = new Map();
      codeSize = minCodeSize + 1;
      nextCode = endCode + 1;
      previous = null;
      continue;
    }
    if (code === endCode) break;

    let entry: number[];
    if (code < clearCode) {
      entry = [code];
    } else {
      const existing = dictionary.get(code);
      if (existing !== undefined) {
        entry = existing;
      } else if (code === nextCode && previous !== null) {
        entry = [...previous, previous[0] ?? 0];
      } else {
        throw new Error(`非法 LZW 码 ${code}（nextCode=${nextCode}, codeSize=${codeSize}）`);
      }
    }

    for (const value of entry) output.push(value);

    if (previous !== null && nextCode <= 4095) {
      dictionary.set(nextCode, [...previous, entry[0] ?? 0]);
      nextCode += 1;
      if (nextCode === 1 << codeSize && codeSize < 12) {
        codeSize += 1;
      }
    }
    previous = entry;
  }
  return output.slice(0, expectedCount);
}

function parseGif(bytes: Uint8Array, decode = true): ParsedGif {
  const readAscii = (offset: number, length: number): string =>
    Array.from(bytes.slice(offset, offset + length))
      .map((value) => String.fromCharCode(value))
      .join('');
  const signature = readAscii(0, 6);
  expect(signature).toBe('GIF89a');
  const width = readUint16(bytes, 6);
  const height = readUint16(bytes, 8);
  const packed = bytes[10] ?? 0;
  const backgroundIndex = bytes[11] ?? 0;
  const aspect = bytes[12] ?? 0;
  let position = 13;
  const gctLength = 3 * (1 << ((packed & 0x07) + 1));
  const gct = bytes.slice(position, position + gctLength);
  position += gctLength;

  const appExtensions: ParsedGif['appExtensions'] = [];
  const frames: ParsedFrame[] = [];

  const readSubBlocks = (): Uint8Array => {
    const chunks: number[] = [];
    while (true) {
      const size = bytes[position] ?? 0;
      position += 1;
      if (size === 0) break;
      for (let i = 0; i < size; i += 1) chunks.push(bytes[position + i] ?? 0);
      position += size;
    }
    return Uint8Array.from(chunks);
  };

  while (position < bytes.length) {
    const marker = bytes[position] ?? 0;
    if (marker === 0x3b) {
      return {
        signature,
        width,
        height,
        packed,
        backgroundIndex,
        aspect,
        gct,
        appExtensions,
        frames,
        trailer: marker,
        byteLength: bytes.length,
      };
    }
    if (marker === 0x21) {
      const label = bytes[position + 1] ?? 0;
      position += 2;
      if (label === 0xf9) {
        const block = readSubBlocks();
        expect(block).toHaveLength(4);
        const next: ParsedFrame = {
          packed: block[0] ?? 0,
          delay: (block[1] ?? 0) | ((block[2] ?? 0) << 8),
          transparentIndex: block[3] ?? 0,
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          minCodeSize: 0,
          indices: [],
          compressedLength: 0,
        };
        frames.push(next);
      } else if (label === 0xff) {
        // 应用扩展：首个子块是 11 字节标识符，随后是数据子块，全部共享末尾 0x00 终止符
        const identifierLength = bytes[position] ?? 0;
        position += 1;
        const identifier = readAscii(position, identifierLength);
        position += identifierLength;
        const data = readSubBlocks();
        if (identifier === 'NETSCAPE2.0' && data.length === 3 && data[0] === 1) {
          appExtensions.push({ identifier, loop: (data[1] ?? 0) | ((data[2] ?? 0) << 8) });
        } else {
          appExtensions.push({ identifier });
        }
      } else {
        readSubBlocks();
      }
      continue;
    }
    if (marker === 0x2c) {
      const frame = frames[frames.length - 1];
      if (!frame) throw new Error('图像分隔符前缺少图形控制扩展');
      frame.x = readUint16(bytes, position + 1);
      frame.y = readUint16(bytes, position + 3);
      frame.width = readUint16(bytes, position + 5);
      frame.height = readUint16(bytes, position + 7);
      const imagePacked = bytes[position + 9] ?? 0;
      expect(imagePacked).toBe(0);
      position += 10;
      frame.minCodeSize = bytes[position] ?? 0;
      position += 1;
      const compressed = readSubBlocks();
      frame.compressedLength = compressed.length;
      if (decode) {
        frame.indices = decodeGifLzw(compressed, frame.minCodeSize, frame.width * frame.height);
      }
      continue;
    }
    throw new Error(`未知 GIF 标记 0x${marker.toString(16)}（位置 ${position}）`);
  }
  throw new Error('GIF 缺少结束标记');
}

function makeFrame(width: number, height: number, pixels: ReadonlyArray<readonly [number, number, number, number]>): GifFrame {
  const data = new Uint8ClampedArray(width * height * 4);
  pixels.forEach((pixel, index) => {
    data[index * 4] = pixel[0];
    data[index * 4 + 1] = pixel[1];
    data[index * 4 + 2] = pixel[2];
    data[index * 4 + 3] = pixel[3];
  });
  return { width, height, data };
}

function solidPixels(count: number, rgba: readonly [number, number, number, number]): Array<[number, number, number, number]> {
  return Array.from({ length: count }, () => [rgba[0], rgba[1], rgba[2], rgba[3]]);
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('gif 调色板与量化', () => {
  it('调色板为 256 项 × 3 字节，使用 252 色网格且索引 252..255 保留为黑色', () => {
    expect(GIF_PALETTE_RED_LEVELS).toBe(6);
    expect(GIF_PALETTE_GREEN_LEVELS).toBe(7);
    expect(GIF_PALETTE_BLUE_LEVELS).toBe(6);
    expect(GIF_PALETTE_COLOR_COUNT).toBe(252);
    expect(GIF_TRANSPARENT_INDEX).toBe(255);

    const palette = buildGifPalette();
    expect(palette).toHaveLength(768);
    expect(Array.from(palette.slice(0, 3))).toEqual([0, 0, 0]);
    for (let index = 252; index < 256; index += 1) {
      expect(Array.from(palette.slice(index * 3, index * 3 + 3))).toEqual([0, 0, 0]);
    }
    // 索引 251 为纯白
    expect(Array.from(palette.slice(251 * 3, 251 * 3 + 3))).toEqual([255, 255, 255]);
    // 索引 1 为蓝色通道第一级
    expect(Array.from(palette.slice(3, 6))).toEqual([0, 0, Math.round(255 / 5)]);
    // 确定性
    expect(buildGifPalette()).toEqual(palette);
  });

  it('quantizeToPalette 对关键颜色映射正确并夹取越界/非法通道', () => {
    expect(quantizeToPalette(255, 0, 0)).toBe(210);
    expect(quantizeToPalette(0, 255, 0)).toBe(36);
    expect(quantizeToPalette(0, 0, 255)).toBe(5);
    expect(quantizeToPalette(255, 255, 255)).toBe(251);
    expect(quantizeToPalette(0, 0, 0)).toBe(0);
    expect(quantizeToPalette(128, 128, 128)).toBe(147);
    expect(quantizeToPalette(-100, 500, Number.NaN)).toBe(36);
    expect(quantizeToPalette(Number.POSITIVE_INFINITY, -1, -1)).toBe(0);

    const palette = buildGifPalette();
    const redIndex = quantizeToPalette(255, 0, 0);
    expect(Array.from(palette.slice(redIndex * 3, redIndex * 3 + 3))).toEqual([255, 0, 0]);
    const grayIndex = quantizeToPalette(128, 128, 128);
    expect(Array.from(palette.slice(grayIndex * 3, grayIndex * 3 + 3))).toEqual([153, 128, 153]);
    for (const [r, g, b] of [
      [0, 0, 0],
      [255, 255, 255],
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
      [128, 128, 128],
    ] as const) {
      expect(quantizeToPalette(r, g, b)).toBeLessThan(GIF_PALETTE_COLOR_COUNT);
      expect(quantizeToPalette(r, g, b)).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('gif 文件结构', () => {
  it('编码出 GIF89a 头、逻辑屏幕描述符、全局调色板、GCE、图像描述符与结束标记', () => {
    const frame = makeFrame(2, 1, [
      [255, 0, 0, 255],
      [0, 255, 0, 255],
    ]);
    const bytes = encodeGifFrames([frame], { delayMs: 120, loop: 0 });
    const parsed = parseGif(bytes);
    expect(parsed.width).toBe(2);
    expect(parsed.height).toBe(1);
    expect(parsed.packed).toBe(0xf7);
    expect(parsed.backgroundIndex).toBe(0);
    expect(parsed.aspect).toBe(0);
    expect(parsed.gct).toEqual(buildGifPalette());
    expect(parsed.appExtensions).toEqual([{ identifier: 'NETSCAPE2.0', loop: 0 }]);
    expect(parsed.trailer).toBe(0x3b);
    expect(parsed.frames).toHaveLength(1);
    const parsedFrame = parsed.frames[0];
    expect(parsedFrame).toMatchObject({
      packed: 0x09,
      delay: 12,
      transparentIndex: 255,
      x: 0,
      y: 0,
      width: 2,
      height: 1,
      minCodeSize: 8,
    });
    expect(parsedFrame?.indices).toEqual([quantizeToPalette(255, 0, 0), quantizeToPalette(0, 255, 0)]);
    // 结构字节：头部 6 + LSD 7 + GCT 768 + NETSCAPE 19 + GCE 8 + 图像描述符 10 + minCodeSize 1
    // + LZW 子块（长度字节 + 数据 + 0x00）+ trailer 1
    const lzw = parsedFrame?.compressedLength ?? 0;
    expect(bytes.length).toBe(6 + 7 + 768 + 19 + 8 + 10 + 1 + (lzw <= 255 ? 1 + lzw + 1 : -1) + 1);
    expect(bytes[bytes.length - 1]).toBe(0x3b);
  });

  it('多个帧各自写入 GCE 与图像描述符，延迟换算为厘秒并支持循环次数', () => {
    const frames = [
      makeFrame(1, 1, [[255, 0, 0, 255]]),
      makeFrame(1, 1, [[0, 0, 255, 255]]),
      makeFrame(1, 1, [[255, 255, 255, 255]]),
    ];
    const bytes = encodeGifFrames(frames, { delayMs: 99, loop: 3 });
    const parsed = parseGif(bytes);
    expect(parsed.frames).toHaveLength(3);
    expect(parsed.frames.map((frame) => frame.delay)).toEqual([10, 10, 10]);
    expect(parsed.frames.map((frame) => frame.indices[0])).toEqual([
      quantizeToPalette(255, 0, 0),
      quantizeToPalette(0, 0, 255),
      quantizeToPalette(255, 255, 255),
    ]);
    expect(parsed.appExtensions).toEqual([{ identifier: 'NETSCAPE2.0', loop: 3 }]);

    // 结构上应有 3 个图像分隔符 0x2c（位于每帧描述符处）
    const parsedNoLoopDefaultDelay = parseGif(encodeGifFrames(frames));
    expect(parsedNoLoopDefaultDelay.appExtensions).toEqual([]);
    expect(parsedNoLoopDefaultDelay.frames.map((frame) => frame.delay)).toEqual([10, 10, 10]);

    const timed = parseGif(encodeGifFrames(frames, { delayMs: 250 }));
    expect(timed.frames.map((frame) => frame.delay)).toEqual([25, 25, 25]);

    const clamped = parseGif(encodeGifFrames(frames, { delayMs: 1_000_000_000, loop: 70000 }));
    expect(clamped.frames.map((frame) => frame.delay)).toEqual([65535, 65535, 65535]);
    expect(clamped.appExtensions).toEqual([{ identifier: 'NETSCAPE2.0', loop: 65535 }]);

    const zeroDelay = parseGif(encodeGifFrames(frames, { delayMs: 0, loop: 0 }));
    expect(zeroDelay.frames.map((frame) => frame.delay)).toEqual([0, 0, 0]);
  });

  it('透明通道默认启用（alpha < 128 映射为 255），显式 false 时按 RGB 量化且清除透明标志', () => {
    const frame = makeFrame(4, 1, [
      [255, 0, 0, 255],
      [0, 255, 0, 127],
      [0, 255, 0, 128],
      [0, 0, 255, 0],
    ]);
    const transparentDefault = parseGif(encodeGifFrames([frame]));
    expect(transparentDefault.frames[0]?.packed).toBe(0x09);
    expect(transparentDefault.frames[0]?.transparentIndex).toBe(255);
    expect(transparentDefault.frames[0]?.indices).toEqual([
      quantizeToPalette(255, 0, 0),
      255,
      quantizeToPalette(0, 255, 0),
      255,
    ]);

    const opaque = parseGif(encodeGifFrames([frame], { transparent: false }));
    expect(opaque.frames[0]?.packed).toBe(0x08);
    expect(opaque.frames[0]?.transparentIndex).toBe(0);
    expect(opaque.frames[0]?.indices).toEqual([
      quantizeToPalette(255, 0, 0),
      quantizeToPalette(0, 255, 0),
      quantizeToPalette(0, 255, 0),
      quantizeToPalette(0, 0, 255),
    ]);
  });

  it('相同输入与选项输出字节完全一致', () => {
    const build = (): GifFrame[] => [
      makeFrame(3, 2, [
        [10, 20, 30, 255],
        [200, 100, 50, 255],
        [0, 0, 0, 0],
        [255, 255, 255, 255],
        [12, 34, 56, 200],
        [99, 88, 77, 255],
      ]),
    ];
    const options: GifOptions = { delayMs: 80, loop: 2 };
    expect(encodeGifFrames(build(), options)).toEqual(encodeGifFrames(build(), options));
    expect(encodeGifFrames(build(), options)).not.toEqual(encodeGifFrames(build(), { ...options, delayMs: 90 }));
  });

  it('非法尺寸、帧数、像素长度、延迟与循环参数抛错', () => {
    const valid = makeFrame(1, 1, [[0, 0, 0, 255]]);
    expect(() => encodeGifFrames([])).toThrow(/至少需要一帧/);
    expect(() => encodeGifFrames([{ ...valid, width: 0 }])).toThrow(/正整数/);
    expect(() => encodeGifFrames([{ ...valid, width: 1.5 }])).toThrow(/正整数/);
    expect(() => encodeGifFrames([{ ...valid, width: 70000, height: 1 }])).toThrow(/不能超过/);
    expect(() =>
      encodeGifFrames([
        valid,
        { width: 2, height: 1, data: new Uint8ClampedArray(2 * 4) },
      ]),
    ).toThrow(/相同尺寸/);
    expect(() => encodeGifFrames([{ width: 2, height: 2, data: new Uint8ClampedArray(8) }])).toThrow(/像素数据不足/);
    expect(() => encodeGifFrames([valid], { delayMs: -1 })).toThrow(/delayMs/);
    expect(() => encodeGifFrames([valid], { delayMs: Number.NaN })).toThrow(/delayMs/);
    expect(() => encodeGifFrames([valid], { loop: -1 })).toThrow(/loop/);
    expect(() => encodeGifFrames([valid], { loop: 1.5 })).toThrow(/loop/);
    expect(() => encodeGifFrames([valid], { loop: Number.NaN })).toThrow(/loop/);
  });
});

describe('gif LZW 编码可被独立解码器还原', () => {
  it('简单多色帧与透明像素可无损解码', () => {
    const frame = makeFrame(4, 2, [
      [255, 0, 0, 255],
      [255, 0, 0, 255],
      [0, 255, 0, 255],
      [0, 0, 0, 0],
      [0, 255, 0, 255],
      [0, 0, 255, 255],
      [255, 255, 255, 255],
      [0, 0, 0, 0],
    ]);
    const parsed = parseGif(encodeGifFrames([frame]));
    expect(parsed.frames[0]?.indices).toEqual([
      quantizeToPalette(255, 0, 0),
      quantizeToPalette(255, 0, 0),
      quantizeToPalette(0, 255, 0),
      255,
      quantizeToPalette(0, 255, 0),
      quantizeToPalette(0, 0, 255),
      quantizeToPalette(255, 255, 255),
      255,
    ]);
  });

  it('重复数据会触发码表增长，解码结果与输入索引一致', () => {
    // 单色 64×64 像素：高频重复，码表快速增长但不会填满
    const frame = makeFrame(64, 64, solidPixels(64 * 64, [128, 128, 128, 255]));
    const parsed = parseGif(encodeGifFrames([frame]));
    const expected = quantizeToPalette(128, 128, 128);
    const indices = parsed.frames[0]?.indices ?? [];
    expect(indices).toHaveLength(64 * 64);
    expect(indices.every((value) => value === expected)).toBe(true);
    // 压缩后显著小于原始 4096 字节索引
    expect(parsed.frames[0]?.compressedLength).toBeLessThan(150);
  });

  it('多帧随机噪声填满 4096 码表并触发 clear 重置后仍可正确解码', () => {
    const width = 128;
    const height = 64;
    const random = mulberry32(0x12345678);
    const pixels: Array<[number, number, number, number]> = [];
    for (let i = 0; i < width * height; i += 1) {
      pixels.push([
        Math.floor(random() * 256),
        Math.floor(random() * 256),
        Math.floor(random() * 256),
        i % 17 === 0 ? 0 : 255,
      ]);
    }
    const frameA = makeFrame(width, height, pixels);
    const frameB = makeFrame(
      width,
      height,
      pixels.map((pixel, index) => [pixel[2], pixel[0], pixel[1], index % 5 === 0 ? 0 : pixel[3]]),
    );
    const parsed = parseGif(encodeGifFrames([frameA, frameB], { delayMs: 60, loop: 0 }));
    expect(parsed.frames).toHaveLength(2);
    // 噪声数据码表必然被填满并重置
    expect(parsed.frames[0]?.compressedLength).toBeGreaterThan(4096);

    const expectedA = pixels.map(([r, g, b, a]) => (a < 128 ? 255 : quantizeToPalette(r, g, b)));
    const expectedB = pixels.map(([r, g, b, a], index) => {
      const alphaB = index % 5 === 0 ? 0 : a;
      return alphaB < 128 ? 255 : quantizeToPalette(b, r, g);
    });
    expect(parsed.frames[0]?.indices).toEqual(expectedA);
    expect(parsed.frames[1]?.indices).toEqual(expectedB);
  });

  it('宽度参数不被 255 子块长度边界破坏（单块与跨块子块均可解码）', () => {
    // 300×40 渐变 + 重复图案：LZW 字节超过 255，需拆成多个子块
    const width = 300;
    const height = 40;
    const pixels: Array<[number, number, number, number]> = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        pixels.push([(x * 3) % 256, (y * 7) % 256, (x ^ y) % 256, x % 11 === 0 ? 0 : 255]);
      }
    }
    const frame = makeFrame(width, height, pixels);
    const bytes = encodeGifFrames([frame], { transparent: true });
    const parsed = parseGif(bytes);
    const expected = pixels.map(([r, g, b, a]) => (a < 128 ? 255 : quantizeToPalette(r, g, b)));
    expect(parsed.frames[0]?.indices).toEqual(expected);
    expect(parsed.frames[0]?.compressedLength).toBeGreaterThan(255);
  });
});
