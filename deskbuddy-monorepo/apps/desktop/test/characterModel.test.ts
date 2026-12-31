import { describe, expect, it, vi } from 'vitest';
import type { CharacterModelDocument, CharacterModelPayload } from '@deskbuddy/types';
import {
  characterModelAvailableActions,
  characterModelSignature,
  isValidCharacterModelPayload,
  logCharacterModelActionWarnings,
  logCharacterModelDiagnostics,
} from '../src/renderer/lib/characterModel';

type ReadyPayload = CharacterModelPayload & { document: CharacterModelDocument };

function makePayload(overrides: Partial<CharacterModelPayload> = {}): ReadyPayload {
  return {
    loadedFrom: 'userData/models/demo',
    status: 'ready',
    document: {
      modelId: 'demo',
      canvas: { width: 300, height: 340, originX: 150, originY: 177 },
      images: [{ name: 'body', width: 300, height: 340 }],
      artMeshes: [
        {
          id: 'body',
          image: 'body',
          vertices: [-100, -150, 100, -150, 100, 150, -100, 150],
          uv: [0, 0, 1, 0, 1, 1, 0, 1],
          indices: [0, 1, 2, 0, 2, 3],
          zIndex: 0,
        },
      ],
      deformers: [],
      parameters: [],
      motions: [],
      expressions: [],
    } as unknown as CharacterModelDocument,
    images: { body: 'data:image/png;base64,AAAA' },
    errors: [],
    warnings: [],
    ...overrides,
  } as ReadyPayload;
}

describe('角色模型载荷校验', () => {
  it('合法 ready 载荷通过', () => {
    expect(isValidCharacterModelPayload(makePayload())).toBe(true);
  });

  it('空值、非 ready、缺失图片 data URL 均失败', () => {
    expect(isValidCharacterModelPayload(null)).toBe(false);
    expect(isValidCharacterModelPayload(undefined)).toBe(false);
    expect(isValidCharacterModelPayload(makePayload({ status: 'invalid' }))).toBe(false);
    expect(isValidCharacterModelPayload(makePayload({ images: {} }))).toBe(false);
    const badImage = makePayload({ images: { body: 'not-a-data-url' } });
    expect(isValidCharacterModelPayload(badImage)).toBe(false);
  });

  it('modelId 为空、canvas 非法、artMeshes 引用未知图片均失败', () => {
    const base = makePayload();
    const emptyId = { ...base, document: { ...base.document, modelId: '  ' } };
    expect(isValidCharacterModelPayload(emptyId as CharacterModelPayload)).toBe(false);
    const badCanvas = {
      ...base,
      document: { ...base.document, canvas: { ...base.document.canvas, width: 0 } },
    };
    expect(isValidCharacterModelPayload(badCanvas as CharacterModelPayload)).toBe(false);
    const badMesh = {
      ...base,
      document: {
        ...base.document,
        artMeshes: [{ ...base.document.artMeshes[0], image: 'missing' }],
      },
    };
    expect(isValidCharacterModelPayload(badMesh as CharacterModelPayload)).toBe(false);
  });
});

describe('角色模型内容签名', () => {
  it('同一载荷签名稳定，无效载荷为 none', () => {
    const payload = makePayload();
    expect(characterModelSignature(payload)).toBe(characterModelSignature(makePayload()));
    expect(characterModelSignature(payload)).not.toBe('none');
    expect(characterModelSignature(null)).toBe('none');
    expect(characterModelSignature(makePayload({ status: 'invalid' }))).toBe('none');
  });

  it('图片内容、model.json 或来源目录变化时签名变化', () => {
    const base = characterModelSignature(makePayload());
    expect(
      characterModelSignature(makePayload({ images: { body: 'data:image/png;base64,BBBB' } })),
    ).not.toBe(base);
    expect(characterModelSignature(makePayload({ loadedFrom: 'other/path' }))).not.toBe(base);
    const changedDoc = makePayload();
    const document = {
      ...changedDoc.document,
      modelId: 'demo-2',
    } as unknown as CharacterModelPayload['document'];
    expect(characterModelSignature({ ...changedDoc, document })).not.toBe(base);
  });

  it('图片顺序不影响签名', () => {
    const payload = makePayload();
    const document = {
      ...payload.document,
      images: [...payload.document.images, { name: 'extra', width: 10, height: 10 }],
    } as unknown as CharacterModelPayload['document'];
    const withExtra: CharacterModelPayload = {
      ...payload,
      document,
      images: {
        extra: 'data:image/png;base64,CCCC',
        body: 'data:image/png;base64,AAAA',
      },
    };
    const reordered: CharacterModelPayload = {
      ...withExtra,
      images: {
        body: 'data:image/png;base64,AAAA',
        extra: 'data:image/png;base64,CCCC',
      },
    };
    expect(characterModelSignature(withExtra)).toBe(characterModelSignature(reordered));
  });
});

describe('角色模型诊断日志', () => {
  it('ready 输出 modelId 信息与告警，invalid 输出错误，空载荷静默', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      logCharacterModelDiagnostics(null);
      expect(info).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();

      logCharacterModelDiagnostics(makePayload({ warnings: ['w1'] }));
      expect(warn).toHaveBeenCalledWith('[PetWindow] 角色模型校验警告：', 'w1');
      expect(info).toHaveBeenCalledWith('[PetWindow] 角色模型已加载：demo');

      logCharacterModelDiagnostics(
        makePayload({
          status: 'invalid',
          document: null,
          images: {},
          errors: ['e1'],
        }),
      );
      expect(warn).toHaveBeenCalledWith(
        '[PetWindow] 角色模型不可用，回退图集/程序化占位角色：',
        'userData/models/demo',
      );
      expect(warn).toHaveBeenCalledWith('[PetWindow] 角色模型校验错误：', 'e1');
    } finally {
      info.mockRestore();
      warn.mockRestore();
    }
  });
});

describe('角色模型动态动作', () => {
  function withMotions(
    motions: Array<{ id: string; name?: string; action: string }>,
  ): ReadyPayload {
    const payload = makePayload();
    return {
      ...payload,
      document: { ...payload.document, motions } as unknown as CharacterModelDocument,
    } as ReadyPayload;
  }

  it('有模型时返回模型 Motion 动作集合，无模型/无效载荷回退内置 26 动作', () => {
    const model = withMotions([
      { id: 'm-look', name: '四处张望', action: 'look_around' },
      { id: 'm-dance', action: 'dance' },
    ]);
    expect(characterModelAvailableActions(model)).toEqual(['look_around', 'dance']);
    expect(characterModelAvailableActions(null)).toHaveLength(26);
    expect(characterModelAvailableActions(makePayload({ status: 'invalid' }))).toHaveLength(26);
    // 合法模型但无 Motion：模型模式不回退内置动作
    expect(characterModelAvailableActions(withMotions([]))).toEqual([]);
  });

  it('候选池动作告警：仅模型模式检查，缺失动作逐条 console.warn 并返回', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const model = withMotions([
      { id: 'm-look', action: 'look_around' },
      { id: 'm-dance', action: 'dance' },
    ]);
    const candidates = [
      { id: 'c1', action: 'look_around' },
      { id: 'c2', action: 'wave' },
      { id: 'c3', action: 'fly' },
    ];
    const unavailable = logCharacterModelActionWarnings(model, candidates);
    expect(unavailable).toEqual([
      { candidateId: 'c2', action: 'wave' },
      { candidateId: 'c3', action: 'fly' },
    ]);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[0]?.[0])).toContain('wave');
    expect(String(warn.mock.calls[0]?.[0])).toContain('c2');

    warn.mockClear();
    expect(logCharacterModelActionWarnings(null, candidates)).toEqual([]);
    expect(logCharacterModelActionWarnings(withMotions([]), candidates)).toHaveLength(3);
    expect(warn).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });
});
