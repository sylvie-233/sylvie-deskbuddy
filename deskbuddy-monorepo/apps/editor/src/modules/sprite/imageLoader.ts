'use client';

import { useEffect, useState } from 'react';

const imageCache = new Map<string, HTMLImageElement>();
const pendingLoads = new Map<string, Promise<HTMLImageElement>>();

/** 取已解码完成的缓存图片；未加载或失败返回 null */
export function getCachedImage(src: string): HTMLImageElement | null {
  const image = imageCache.get(src);
  if (image && image.complete && image.naturalWidth > 0) return image;
  return null;
}

/** 按 dataUrl 加载并缓存 HTMLImageElement（同一 src 只发起一次请求） */
export function loadImage(src: string): Promise<HTMLImageElement> {
  if (typeof window === 'undefined' || typeof Image === 'undefined') {
    return Promise.reject(new Error('当前环境不支持图片加载'));
  }
  const cached = getCachedImage(src);
  if (cached) return Promise.resolve(cached);
  const pending = pendingLoads.get(src);
  if (pending) return pending;

  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      pendingLoads.delete(src);
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        imageCache.set(src, image);
        resolve(image);
      } else {
        reject(new Error('图片尺寸无效'));
      }
    };
    image.onerror = () => {
      pendingLoads.delete(src);
      reject(new Error('图片加载失败'));
    };
    image.src = src;
  });
  pendingLoads.set(src, promise);
  return promise;
}

/** React hook：响应式获取已加载图片，src 变化时重新加载；失败返回 null 由调用方展示占位 */
export function useLoadedImage(src: string | null | undefined): HTMLImageElement | null {
  const [state, setState] = useState<{ src: string; image: HTMLImageElement } | null>(null);

  useEffect(() => {
    if (!src) return;
    let cancelled = false;
    const cached = getCachedImage(src);
    if (cached) {
      setState({ src, image: cached });
      return;
    }
    loadImage(src)
      .then((image) => {
        if (!cancelled) setState({ src, image });
      })
      .catch(() => {
        // 加载失败保持占位，不写入缓存
      });
    return () => {
      cancelled = true;
    };
  }, [src]);

  if (!src || !state || state.src !== src) return null;
  return state.image;
}
