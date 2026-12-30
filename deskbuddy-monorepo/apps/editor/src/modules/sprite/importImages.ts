/** 浏览器端原画导入：File -> dataUrl + 自然尺寸（不参与 SSR） */
import type { SpriteSource } from '../../lib';
import { createId } from '../../lib';

const IMAGE_EXTENSION_PATTERN = /\.(png|webp|jpe?g|gif|bmp|avif)$/i;

function stripImageExtension(fileName: string): string {
  return fileName.replace(IMAGE_EXTENSION_PATTERN, '').trim();
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('读取文件失败：结果不是 data URL'));
    };
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

export function decodeImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片解码失败'));
    image.src = src;
  });
}

/** 将单个图片文件读取为 SpriteSource；失败时抛出带中文说明的 Error */
export async function importImageFile(file: File): Promise<SpriteSource> {
  if (file.size === 0) throw new Error('文件为空');
  const dataUrl = await readFileAsDataUrl(file);
  const image = await decodeImage(dataUrl);
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  if (!(width > 0 && height > 0)) throw new Error('无法读取图片尺寸');
  return {
    id: createId('src'),
    name: stripImageExtension(file.name) || '原画',
    width,
    height,
    dataUrl,
  };
}
