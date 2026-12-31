import { describe, expect, it, vi } from 'vitest';
import {
  PET_EMOTIONS,
  PET_STATES,
  createAppError,
  createDefaultAppSettings,
} from '@deskbuddy/core';
import type {
  MemoryPort,
  PetStateHint,
  PluginContext,
  PluginHostServices,
} from '@deskbuddy/types';
import petExpressionPluginDefault, { petExpressionPlugin } from '../src/index';
import pluginJson from '../plugin.json';

const memoryStub: MemoryPort = {
  remember: async () => {
    throw new Error('not used');
  },
  recall: async () => [],
  forget: async () => false,
  list: async () => [],
  clear: async () => 0,
};

function makeServices(
  suggestPetState: (hint: PetStateHint) => void = () => undefined,
): PluginHostServices {
  return {
    getAppSettings: () => createDefaultAppSettings(),
    getAuthorizedDirs: () => [],
    openFile: async () => false,
    openFolder: async () => false,
    summarize: async () => '',
    suggestPetState,
    confirm: async () => ({ approved: true }),
    memory: memoryStub,
    paths: {
      userDataDir: '/tmp/userData',
      notesDir: '/tmp/userData/notes',
      todoDir: '/tmp/userData/todo',
      memoryDir: '/tmp/userData/memory',
      logsDir: '/tmp/userData/logs',
    },
    now: () => 1_700_000_000_000,
  };
}

function makeContext(overrides: Partial<PluginContext> = {}): PluginContext {
  return {
    pluginId: 'pet-expression',
    pluginSettings: {},
    appSettings: createDefaultAppSettings(),
    authorizedDirs: [],
    services: makeServices(),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    ...overrides,
  };
}

function makeContextWithServices(services: unknown): PluginContext {
  return makeContext({ services: services as PluginHostServices });
}

describe('pet-expression plugin manifest', () => {
  it('exports plugin and default and matches plugin.json', () => {
    expect(petExpressionPluginDefault).toBe(petExpressionPlugin);
    expect(petExpressionPlugin.manifest).toEqual(pluginJson);
    expect(petExpressionPlugin.manifest.id).toBe('pet-expression');
    expect(petExpressionPlugin.manifest.name).toBe('角色表现建议');
    expect(petExpressionPlugin.manifest.version).toBe('0.1.0');
    expect(petExpressionPlugin.manifest.permissions).toEqual(['pet:expression']);
    expect(petExpressionPlugin.manifest.cards).toEqual([]);
    expect(petExpressionPlugin.manifest.tools).toHaveLength(1);
  });

  it('declares set_pet_state schema with state/emotion enums, open string action, required state and closed object', () => {
    expect(petExpressionPlugin.manifest.tools[0]?.name).toBe('set_pet_state');
    const schema = petExpressionPlugin.manifest.tools[0]?.parameters;
    expect(schema?.type).toBe('object');
    expect(schema?.required).toEqual(['state']);
    expect(schema?.additionalProperties).toBe(false);
    expect(Object.keys(schema?.properties ?? {}).sort()).toEqual([
      'action',
      'emotion',
      'intensity',
      'state',
    ]);
    expect(schema?.properties?.state?.type).toBe('string');
    expect(schema?.properties?.state?.enum).toEqual([...PET_STATES]);
    expect(schema?.properties?.emotion?.enum).toEqual([...PET_EMOTIONS]);
    expect(schema?.properties?.action?.type).toBe('string');
    expect(schema?.properties?.action?.enum).toBeUndefined();
    expect(schema?.properties?.action?.description).toContain('自定义动作');
    expect(schema?.properties?.intensity?.type).toBe('number');
  });
});

describe('set_pet_state', () => {
  it('submits a minimal hint through services.suggestPetState', async () => {
    const suggestPetState = vi.fn<(hint: PetStateHint) => void>();
    const ctx = makeContext({ services: makeServices(suggestPetState) });
    const result = await petExpressionPlugin.execute('set_pet_state', { state: 'thinking' }, ctx);

    expect(result.ok).toBe(true);
    expect(result.tool).toBe('set_pet_state');
    expect(result.message).toBe('已提交角色表现建议');
    expect(result.data).toEqual({ applied: true, hint: { state: 'thinking' } });
    expect(result.state).toEqual({ state: 'thinking' });
    expect(suggestPetState).toHaveBeenCalledTimes(1);
    const submitted = suggestPetState.mock.calls[0]?.[0];
    expect(submitted).toEqual({ state: 'thinking' });
    expect(Object.keys(submitted ?? {}).sort()).toEqual(['state']);
  });

  it('passes emotion, action and intensity through unchanged', async () => {
    const suggestPetState = vi.fn<(hint: PetStateHint) => void>();
    const ctx = makeContext({ services: makeServices(suggestPetState) });
    const result = await petExpressionPlugin.execute(
      'set_pet_state',
      { state: 'success', emotion: 'happy', action: 'celebrate', intensity: 0.6 },
      ctx,
    );

    const expected: PetStateHint = {
      state: 'success',
      emotion: 'happy',
      action: 'celebrate',
      intensity: 0.6,
    };
    expect(result.ok).toBe(true);
    expect(suggestPetState).toHaveBeenCalledWith(expected);
    expect(result.data).toEqual({ applied: true, hint: expected });
    expect(result.state).toEqual(expected);
  });

  it('clamps intensity into the 0..1 range', async () => {
    const cases: Array<[number, number]> = [
      [2, 1],
      [1.5, 1],
      [1, 1],
      [0.25, 0.25],
      [0, 0],
      [-0.5, 0],
      [-100, 0],
    ];
    for (const [input, expected] of cases) {
      const suggestPetState = vi.fn<(hint: PetStateHint) => void>();
      const ctx = makeContext({ services: makeServices(suggestPetState) });
      const result = await petExpressionPlugin.execute(
        'set_pet_state',
        { state: 'listening', intensity: input },
        ctx,
      );
      expect(result.ok).toBe(true);
      expect(suggestPetState).toHaveBeenCalledWith({ state: 'listening', intensity: expected });
      expect(result.state).toEqual({ state: 'listening', intensity: expected });
    }
  });

  it('rejects invalid state, emotion, action, intensity and extra fields', async () => {
    const invalidCalls: unknown[] = [
      { state: 'dancing' },
      { state: 123 },
      {},
      { state: 'idle', emotion: 'angry' },
      { state: 'idle', emotion: 5 },
      { state: 'idle', action: 'bad action!' },
      { state: 'idle', action: null },
      { state: 'idle', intensity: '0.5' },
      { state: 'idle', intensity: Number.NaN },
      { state: 'idle', intensity: Number.POSITIVE_INFINITY },
      { state: 'idle', intensity: null },
      { state: 'idle', extra: true },
    ];
    for (const args of invalidCalls) {
      const suggestPetState = vi.fn<(hint: PetStateHint) => void>();
      const ctx = makeContext({ services: makeServices(suggestPetState) });
      const result = await petExpressionPlugin.execute('set_pet_state', args, ctx);
      expect(result.ok).toBe(false);
      expect(result.tool).toBe('set_pet_state');
      expect(result.error?.code).toBe('PLUGIN_PARAM_INVALID');
      expect(result.data).toBeNull();
      expect(suggestPetState).not.toHaveBeenCalled();
    }
  });

  it('accepts custom model actions and validates them through isActionAvailable', async () => {
    const suggestPetState = vi.fn<(hint: PetStateHint) => void>();
    const services = makeServices(suggestPetState);
    services.isActionAvailable = (action) => action === 'look_around';
    const ctx = makeContext({ services });

    const ok = await petExpressionPlugin.execute(
      'set_pet_state',
      { state: 'idle', action: 'look_around' },
      ctx,
    );
    expect(ok.ok).toBe(true);
    expect(suggestPetState).toHaveBeenCalledWith({ state: 'idle', action: 'look_around' });

    const rejected = await petExpressionPlugin.execute(
      'set_pet_state',
      { state: 'idle', action: 'fly' },
      ctx,
    );
    expect(rejected.ok).toBe(false);
    expect(rejected.error?.code).toBe('PLUGIN_PARAM_INVALID');
    expect(rejected.error?.message).toContain('未知角色动作：fly');
    expect(suggestPetState).toHaveBeenCalledTimes(1);
  });

  it('rejects non-object arguments', async () => {
    const suggestPetState = vi.fn<(hint: PetStateHint) => void>();
    const ctx = makeContext({ services: makeServices(suggestPetState) });
    for (const args of [42, 'idle', true, ['idle']]) {
      const result = await petExpressionPlugin.execute('set_pet_state', args, ctx);
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('PLUGIN_PARAM_INVALID');
      expect(result.data).toBeNull();
    }
    expect(suggestPetState).not.toHaveBeenCalled();
  });

  it('fails with PLUGIN_FAILED when suggestPetState service is missing', async () => {
    const base = makeServices();
    for (const broken of [
      { ...base, suggestPetState: undefined },
      { ...base, suggestPetState: null },
      { ...base, suggestPetState: 'not-a-function' },
      null,
    ]) {
      const ctx = makeContextWithServices(broken);
      const result = await petExpressionPlugin.execute('set_pet_state', { state: 'idle' }, ctx);
      expect(result.ok).toBe(false);
      expect(result.tool).toBe('set_pet_state');
      expect(result.error?.code).toBe('PLUGIN_FAILED');
      expect(result.message).toBe('宿主未提供角色表现服务');
      expect(result.data).toBeNull();
    }
  });

  it('maps thrown service errors into failure results', async () => {
    const throwing = makeContext({
      services: makeServices(() => {
        throw new Error('表现层暂不可用');
      }),
    });
    const plain = await petExpressionPlugin.execute('set_pet_state', { state: 'idle' }, throwing);
    expect(plain.ok).toBe(false);
    expect(plain.error?.code).toBe('PLUGIN_FAILED');
    expect(plain.message).toBe('表现层暂不可用');
    expect(plain.data).toBeNull();

    const coded = makeContext({
      services: makeServices(() => {
        throw createAppError('PERMISSION_DENIED', '缺少角色表现权限');
      }),
    });
    const denied = await petExpressionPlugin.execute('set_pet_state', { state: 'idle' }, coded);
    expect(denied.ok).toBe(false);
    expect(denied.error?.code).toBe('PERMISSION_DENIED');
    expect(denied.message).toBe('缺少角色表现权限');
  });
});

describe('common guards', () => {
  it('returns PLUGIN_PARAM_INVALID for unknown tools', async () => {
    const suggestPetState = vi.fn<(hint: PetStateHint) => void>();
    const ctx = makeContext({ services: makeServices(suggestPetState) });
    const result = await petExpressionPlugin.execute('move_pet', { x: 1 }, ctx);
    expect(result.ok).toBe(false);
    expect(result.tool).toBe('move_pet');
    expect(result.error?.code).toBe('PLUGIN_PARAM_INVALID');
    expect(result.data).toBeNull();
    expect(suggestPetState).not.toHaveBeenCalled();
  });

  it('returns CHAT_CANCELLED when signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const suggestPetState = vi.fn<(hint: PetStateHint) => void>();
    const ctx = makeContext({
      services: makeServices(suggestPetState),
      signal: controller.signal,
    });
    const result = await petExpressionPlugin.execute('set_pet_state', { state: 'idle' }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('CHAT_CANCELLED');
    expect(result.data).toBeNull();
    expect(suggestPetState).not.toHaveBeenCalled();
  });
});
