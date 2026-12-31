import { describe, expect, it } from 'vitest';
import type { AtlasDocument } from '@deskbuddy/types';
import {
  buildPhaserAtlasData,
  eventScreenPosition,
  extractAssetName,
  isIdleAtlasAnimationName,
  normalizeAtlasKey,
  normalizePetActionName,
  normalizePlaceholderEffectName,
  normalizePlayableActionName,
  resolveAtlasImageUrl,
} from '../src/sceneUtils';

function makeDocument(overrides: Partial<AtlasDocument> = {}): AtlasDocument {
  return {
    meta: { image: 'pet.png', width: 512, height: 256, version: '2' },
    frames: [
      { name: 'idle_0', x: 0, y: 0, w: 100, h: 120 },
      { name: 'wave_0', x: 100, y: 0, w: 100, h: 120, anchor: { x: 0.5, y: 0.75 } },
    ],
    animations: [
      { name: 'idle', frames: ['idle_0'], fps: 8, loop: true, tags: { event: 'idle', mood: 'calm', minLevel: 'stranger' } },
      {
        name: 'wave',
        frames: ['wave_0'],
        fps: 12,
        loop: false,
        loopCount: 2,
        tags: { event: 'receive', mood: 'happy', minLevel: 'familiar', action: 'wave' },
      },
    ],
    ...overrides,
  };
}

describe('sceneUtils: 动作名归一化', () => {
  it('接受标准动作名与大小写变体', () => {
    expect(normalizePetActionName('wave')).toBe('wave');
    expect(normalizePetActionName('WAIT_CONFIRM')).toBe('wait_confirm');
    expect(normalizePetActionName('  nod  ')).toBe('nod');
  });

  it('normalizePlayableActionName 保留合法自定义动作名，非法名回退 idle', () => {
    expect(normalizePlayableActionName('look_around')).toBe('look_around');
    expect(normalizePlayableActionName('  Look_Around  ')).toBe('Look_Around');
    expect(normalizePlayableActionName('action:happy:look_around')).toBe('look_around');
    expect(normalizePlayableActionName('dancing')).toBe('dance');
    expect(normalizePlayableActionName('WAIT_CONFIRM')).toBe('wait_confirm');
    expect(normalizePlayableActionName('bad action!')).toBe('idle');
    expect(normalizePlayableActionName('x')).toBe('idle');
    expect(normalizePlayableActionName('')).toBe('idle');
    expect(normalizePlayableActionName(42)).toBe('idle');
  });

  it('解析带 mood 的资源键并取末段名称', () => {
    expect(extractAssetName('action:happy:wave')).toBe('wave');
    expect(normalizePetActionName('action:happy:wave')).toBe('wave');
    expect(normalizePetActionName('action:calm:celebrate')).toBe('celebrate');
  });

  it('把常见别名映射为标准动作', () => {
    expect(normalizePetActionName('search_icon')).toBe('search');
    expect(normalizePetActionName('searching')).toBe('search');
    expect(normalizePetActionName('wait')).toBe('wait_confirm');
    expect(normalizePetActionName('waiting')).toBe('wait_confirm');
    expect(normalizePetActionName('confirm')).toBe('wait_confirm');
    expect(normalizePetActionName('hello')).toBe('wave');
    expect(normalizePetActionName('jump')).toBe('jump');
    expect(normalizePetActionName('party')).toBe('celebrate');
    expect(normalizePetActionName('blink_eyes')).toBe('blink');
    expect(normalizePetActionName('dancing')).toBe('dance');
    expect(normalizePetActionName('spinning')).toBe('spin');
    expect(normalizePetActionName('love')).toBe('heart');
    expect(normalizePetActionName('yawn')).toBe('stretch');
    expect(normalizePetActionName('thanks')).toBe('bow');
    expect(normalizePetActionName('singing')).toBe('sing');
    expect(normalizePetActionName('clapping')).toBe('clap');
    expect(normalizePetActionName('ponder')).toBe('think');
    expect(normalizePetActionName('blush')).toBe('shy');
    expect(normalizePetActionName('stomp')).toBe('angry');
    expect(normalizePetActionName('crying')).toBe('cry');
    expect(normalizePetActionName('snack')).toBe('eat');
    expect(normalizePetActionName('sneeze')).toBe('sneeze');
    expect(normalizePetActionName('modeling')).toBe('pose');
    expect(normalizePetActionName('somersault')).toBe('backflip');
  });

  it('支持全部扩展动作名', () => {
    expect(normalizePetActionName('dance')).toBe('dance');
    expect(normalizePetActionName('spin')).toBe('spin');
    expect(normalizePetActionName('heart')).toBe('heart');
    expect(normalizePetActionName('sleep')).toBe('sleep');
    expect(normalizePetActionName('stretch')).toBe('stretch');
    expect(normalizePetActionName('bow')).toBe('bow');
    expect(normalizePetActionName('sing')).toBe('sing');
    expect(normalizePetActionName('clap')).toBe('clap');
    expect(normalizePetActionName('think')).toBe('think');
    expect(normalizePetActionName('shy')).toBe('shy');
    expect(normalizePetActionName('angry')).toBe('angry');
    expect(normalizePetActionName('cry')).toBe('cry');
    expect(normalizePetActionName('eat')).toBe('eat');
    expect(normalizePetActionName('salute')).toBe('salute');
    expect(normalizePetActionName('sneeze')).toBe('sneeze');
    expect(normalizePetActionName('pose')).toBe('pose');
    expect(normalizePetActionName('backflip')).toBe('backflip');
  });

  it('未知名称、空值与非法键回退为 idle', () => {
    expect(normalizePetActionName('moonwalk')).toBe('idle');
    expect(normalizePetActionName('')).toBe('idle');
    expect(normalizePetActionName('   ')).toBe('idle');
    expect(normalizePetActionName('::wave')).toBe('idle');
    expect(normalizePetActionName(undefined)).toBe('idle');
    expect(normalizePetActionName(null)).toBe('idle');
    expect(normalizePetActionName(42)).toBe('idle');
  });
});

describe('sceneUtils: 占位特效名归一化', () => {
  it('识别九类占位特效', () => {
    expect(normalizePlaceholderEffectName('sparkle')).toBe('sparkle');
    expect(normalizePlaceholderEffectName('stars')).toBe('stars');
    expect(normalizePlaceholderEffectName('heart')).toBe('heart');
    expect(normalizePlaceholderEffectName('confetti')).toBe('confetti');
    expect(normalizePlaceholderEffectName('question')).toBe('question');
    expect(normalizePlaceholderEffectName('exclamation')).toBe('exclamation');
    expect(normalizePlaceholderEffectName('sweat')).toBe('sweat');
    expect(normalizePlaceholderEffectName('music')).toBe('music');
    expect(normalizePlaceholderEffectName('dots')).toBe('dots');
  });

  it('识别资源键与常见别名', () => {
    expect(normalizePlaceholderEffectName('effect:happy:hearts')).toBe('heart');
    expect(normalizePlaceholderEffectName('effect:sad:exclaim')).toBe('exclamation');
    expect(normalizePlaceholderEffectName('effect:neutral:question')).toBe('question');
    expect(normalizePlaceholderEffectName('EFFECT:LOVE')).toBe('heart');
    expect(normalizePlaceholderEffectName('love')).toBe('heart');
    expect(normalizePlaceholderEffectName('star')).toBe('stars');
    expect(normalizePlaceholderEffectName('party')).toBe('confetti');
    expect(normalizePlaceholderEffectName('question_mark')).toBe('question');
    expect(normalizePlaceholderEffectName('alert')).toBe('exclamation');
    expect(normalizePlaceholderEffectName('sweatdrop')).toBe('sweat');
    expect(normalizePlaceholderEffectName('note')).toBe('music');
    expect(normalizePlaceholderEffectName('ellipsis')).toBe('dots');
  });

  it('未知特效与非字符串回退为 sparkle', () => {
    expect(normalizePlaceholderEffectName('fireworks')).toBe('sparkle');
    expect(normalizePlaceholderEffectName('')).toBe('sparkle');
    expect(normalizePlaceholderEffectName(undefined)).toBe('sparkle');
  });
});

describe('sceneUtils: 图集 idle 动画识别', () => {
  it('animation.name 大小写不敏感匹配 idle', () => {
    expect(isIdleAtlasAnimationName('idle')).toBe(true);
    expect(isIdleAtlasAnimationName('IDLE')).toBe(true);
    expect(isIdleAtlasAnimationName('  Idle  ')).toBe(true);
    expect(isIdleAtlasAnimationName('idle_loop')).toBe(false);
    expect(isIdleAtlasAnimationName('wave')).toBe(false);
    expect(isIdleAtlasAnimationName('')).toBe(false);
  });

  it('tags.action 的 token 含 idle 时识别为待机动画', () => {
    expect(isIdleAtlasAnimationName('stand', 'idle')).toBe(true);
    expect(isIdleAtlasAnimationName('stand', ' IDLE ')).toBe(true);
    expect(isIdleAtlasAnimationName('stand', 'action:idle')).toBe(true);
    expect(isIdleAtlasAnimationName('stand', 'idle-loop')).toBe(true);
    expect(isIdleAtlasAnimationName('stand', 'wave')).toBe(false);
    expect(isIdleAtlasAnimationName('stand', 'idleness')).toBe(false);
    expect(isIdleAtlasAnimationName('stand', '')).toBe(false);
    expect(isIdleAtlasAnimationName('stand', undefined)).toBe(false);
    expect(isIdleAtlasAnimationName(undefined, 'idle')).toBe(true);
  });
});

describe('sceneUtils: 图集地址与数据转换', () => {
  it('归一化图集键', () => {
    expect(normalizeAtlasKey(' custom-atlas ')).toBe('custom-atlas');
    expect(normalizeAtlasKey('')).toBe('deskbuddy-pet-atlas');
    expect(normalizeAtlasKey(undefined)).toBe('deskbuddy-pet-atlas');
  });

  it('解析绝对地址、协议相对地址与相对基址拼接', () => {
    expect(resolveAtlasImageUrl({ imageUrl: 'https://cdn.example.com/pet.png' })).toBe(
      'https://cdn.example.com/pet.png',
    );
    expect(resolveAtlasImageUrl({ imageUrl: '//cdn.example.com/pet.png', baseUrl: '/ignored' })).toBe(
      '//cdn.example.com/pet.png',
    );
    expect(resolveAtlasImageUrl({ imageUrl: '/assets/pet.png' })).toBe('/assets/pet.png');
    expect(
      resolveAtlasImageUrl({ imageUrl: 'pet.png', baseUrl: 'https://host/assets/' }),
    ).toBe('https://host/assets/pet.png');
    // 以 / 开头的根相对路径视为绝对路径，不拼接 baseUrl
    expect(resolveAtlasImageUrl({ imageUrl: '/pet.png', baseUrl: 'https://host/assets' })).toBe(
      '/pet.png',
    );
    expect(resolveAtlasImageUrl({ imageUrl: 'pet.png' })).toBe('pet.png');
  });

  it('imageUrl 为空时退回 document.meta.image', () => {
    const document = makeDocument();
    expect(resolveAtlasImageUrl({ imageUrl: '', document, baseUrl: 'https://host/' })).toBe(
      'https://host/pet.png',
    );
    expect(resolveAtlasImageUrl({ document })).toBe('pet.png');
    expect(resolveAtlasImageUrl({ imageUrl: '  ', document: null })).toBe('');
  });

  it('把 AtlasDocument 转换为 Phaser JSON Hash 结构', () => {
    const data = buildPhaserAtlasData(makeDocument());
    expect(data.frames).toEqual({
      idle_0: {
        frame: { x: 0, y: 0, w: 100, h: 120 },
        rotated: false,
        trimmed: false,
        sourceSize: { w: 100, h: 120 },
        spriteSourceSize: { x: 0, y: 0, w: 100, h: 120 },
      },
      wave_0: {
        frame: { x: 100, y: 0, w: 100, h: 120 },
        rotated: false,
        trimmed: false,
        sourceSize: { w: 100, h: 120 },
        spriteSourceSize: { x: 0, y: 0, w: 100, h: 120 },
        anchor: { x: 0.5, y: 0.75 },
      },
    });
    expect(data.meta).toEqual({
      app: 'deskbuddy',
      version: '2',
      image: 'pet.png',
      format: 'RGBA8888',
      size: { w: 512, h: 256 },
      scale: '1',
    });
  });

  it('跳过空名/非正尺寸帧并容忍缺失 meta', () => {
    const document = {
      meta: { image: '', width: 0, height: 0, version: '' },
      frames: [
        { name: '', x: 0, y: 0, w: 10, h: 10 },
        { name: 'zero_w', x: 0, y: 0, w: 0, h: 10 },
        { name: 'zero_h', x: 0, y: 0, w: 10, h: -1 },
        { name: 'ok', x: 5, y: 6, w: 10, h: 12 },
      ],
      animations: [],
    } as unknown as AtlasDocument;
    const data = buildPhaserAtlasData(document);
    expect(Object.keys(data.frames as Record<string, unknown>)).toEqual(['ok']);
    expect(data.meta).toEqual({
      app: 'deskbuddy',
      version: '1',
      image: '',
      format: 'RGBA8888',
      size: { w: 0, h: 0 },
      scale: '1',
    });
  });

  it('缺失 frames 的防御性处理返回空 frames', () => {
    const document = {
      meta: { image: 'x.png', width: 1, height: 1, version: '1' },
      animations: [],
    } as unknown as AtlasDocument;
    const data = buildPhaserAtlasData(document);
    expect(data.frames).toEqual({});
  });
});

describe('sceneUtils: 指针屏幕坐标提取', () => {
  it('优先读取 MouseEvent 的 screenX/screenY', () => {
    const event = { screenX: 420, screenY: 300, clientX: 10, clientY: 20 } as unknown as MouseEvent;
    expect(eventScreenPosition(event)).toEqual({ x: 420, y: 300 });
  });

  it('从 TouchEvent 的首个 touch 读取 screen 坐标', () => {
    const event = {
      touches: [{ screenX: 111, screenY: 222, clientX: 1, clientY: 2 }],
      changedTouches: [],
    } as unknown as TouchEvent;
    expect(eventScreenPosition(event)).toEqual({ x: 111, y: 222 });
    const changedOnly = {
      touches: [],
      changedTouches: [{ screenX: 333, screenY: 444 }],
    } as unknown as TouchEvent;
    expect(eventScreenPosition(changedOnly)).toEqual({ x: 333, y: 444 });
  });

  it('无 screen 坐标时退回 clientX/clientY', () => {
    const event = { clientX: 55, clientY: 66 } as unknown as PointerEvent;
    expect(eventScreenPosition(event)).toEqual({ x: 55, y: 66 });
  });

  it('空值或无法识别的对象返回 null', () => {
    expect(eventScreenPosition(null)).toBeNull();
    expect(eventScreenPosition(undefined)).toBeNull();
    expect(eventScreenPosition({} as unknown as Event)).toBeNull();
  });
});
