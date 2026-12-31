'use client';

/**
 * 浏览器侧图层图片导入辅助：读取图片文件为 dataUrl 并提取 RGBA 像素供自动网格使用。
 * 纯计算（alpha 边界/网格生成）在 lib/character/meshOps.ts，本文件只做 DOM 编解码。
 */
import type { PixelDataLike } from '../../lib';
import { sanitizeImageName, type LayerImportInput } from '../../lib';
import { decodeImage } from '../sprite/importImages';

const ACCEPTED_MIME = new Set(['image/png', 'image/webp', 'image/jpeg']);
const ACCEPTED_EXT = /\.(png|webp|jpe?g)$/i;
/** 与模型包单图上限保持一致（16 MiB） */
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;

export interface DecodedLayerPixels {
  width: number;
  height: number;
  pixels: PixelDataLike;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('读取图片失败'));
    };
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

/** 解码 dataUrl 并读取 RGBA 像素（使用 2D Canvas，dataUrl 同源无跨域问题） */
export async function decodeLayerPixels(dataUrl: string): Promise<DecodedLayerPixels> {
  const image = await decodeImage(dataUrl);
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  if (!(width > 0 && height > 0)) throw new Error('无法读取图片尺寸');
  if (width > 8192 || height > 8192) throw new Error('图片尺寸超过 8192 上限');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('当前环境不支持 Canvas 2D');
  context.drawImage(image, 0, 0);
  const imageData = context.getImageData(0, 0, width, height);
  return {
    width,
    height,
    pixels: { width, height, data: imageData.data },
  };
}

/** 校验并读取单个图片文件；失败抛出带中文说明的 Error */
export async function readLayerImageFile(file: File): Promise<LayerImportInput> {
  const typeOk = file.type ? ACCEPTED_MIME.has(file.type.toLowerCase()) : ACCEPTED_EXT.test(file.name);
  if (!typeOk) throw new Error(`「${file.name}」不是支持的图片格式（仅 PNG / WebP / JPG）`);
  if (file.size <= 0) throw new Error(`「${file.name}」是空文件`);
  if (file.size > MAX_IMAGE_BYTES) throw new Error(`「${file.name}」超过 16 MB 上限`);
  const dataUrl = await readFileAsDataUrl(file);
  if (!/^data:image\/(png|jpe?g|webp);/i.test(dataUrl)) {
    throw new Error(`「${file.name}」不是支持的图片格式（仅 PNG / WebP / JPG）`);
  }
  const decoded = await decodeLayerPixels(dataUrl);
  return {
    name: sanitizeImageName(file.name, 'layer'),
    dataUrl,
    width: decoded.width,
    height: decoded.height,
    pixels: decoded.pixels,
  };
}
