import {
  PET_EMOTIONS,
  PET_STATES,
  clamp,
  createAppError,
  isActionName,
  isPetEmotion,
  isPetState,
  isRecord,
  toAppError,
} from '@deskbuddy/core';
import type {
  DeskBuddyPlugin,
  ErrorCode,
  PetStateHint,
  PluginManifest,
  PluginResult,
  ToolDefinition,
} from '@deskbuddy/types';

const SET_PET_STATE_TOOL: ToolDefinition = {
  name: 'set_pet_state',
  description:
    '向宿主提交角色外在状态、情绪、动作与强度建议；当用户要求跳舞、转圈、比心、挥手、跳一下、庆祝、伸懒腰、鞠躬、点头、睡觉、卖萌等表演时，调用本工具并选择合适的 action/emotion 让角色实际演出；最终由宿主校验后决定是否播放',
  parameters: {
    type: 'object',
    properties: {
      state: {
        type: 'string',
        enum: [...PET_STATES],
        description: '角色外在状态',
      },
      emotion: {
        type: 'string',
        enum: [...PET_EMOTIONS],
        description: '可选角色情绪',
      },
      action: {
        type: 'string',
        description:
          '可选角色动作：内置动作如 dance 跳舞、sing 唱歌、jump 跳跃、spin 转圈、heart 比心、wave 挥手、clap 拍手、celebrate 庆祝、stretch 伸懒腰、bow 鞠躬、nod 点头、sleep 睡觉、shy 害羞、pose 摆造型、backflip 翻跟头、think 思考、cry 哭、angry 生气、eat 吃东西、salute 敬礼、sneeze 打喷嚏等；也支持当前角色模型 Motion 提供的自定义动作（见系统提示词中的可用角色动作目录）',
      },
      intensity: {
        type: 'number',
        description: '可选表现强度，范围 0~1；越界会被钳制到合法区间',
      },
    },
    required: ['state'],
    additionalProperties: false,
  },
};

export const petExpressionManifest: PluginManifest = {
  id: 'pet-expression',
  name: '角色表现建议',
  version: '0.1.0',
  description: '提交角色状态、情绪与动作建议，由宿主校验后驱动表现层',
  permissions: ['pet:expression'],
  tools: [SET_PET_STATE_TOOL],
  settings: [],
  cards: [],
  hooks: {},
  entry: './src/index.ts',
};

const ALLOWED_ARGS: ReadonlySet<string> = new Set(['state', 'emotion', 'action', 'intensity']);

function errorResult(tool: string, code: ErrorCode, message: string, data: unknown = null): PluginResult {
  const error = createAppError(code, message);
  return { ok: false, tool, data, message: error.message, error };
}

function fromError(tool: string, error: unknown): PluginResult {
  const appError = toAppError(error, 'PLUGIN_FAILED');
  return { ok: false, tool, data: null, message: appError.message, error: appError };
}

function normalizeArgs(args: unknown): Record<string, unknown> | null {
  if (args === undefined || args === null) return {};
  return isRecord(args) ? args : null;
}

export const petExpressionPlugin: DeskBuddyPlugin = {
  manifest: petExpressionManifest,
  async execute(toolName, args, context): Promise<PluginResult> {
    try {
      if (context.signal?.aborted) {
        return errorResult(toolName, 'CHAT_CANCELLED', '本轮对话已取消');
      }
      if (toolName !== 'set_pet_state') {
        return errorResult(toolName, 'PLUGIN_PARAM_INVALID', `未知工具：${toolName}`);
      }

      const normalized = normalizeArgs(args);
      if (normalized === null) {
        return errorResult(toolName, 'PLUGIN_PARAM_INVALID', '工具参数必须是对象');
      }

      const unexpected = Object.keys(normalized).find((key) => !ALLOWED_ARGS.has(key));
      if (unexpected !== undefined) {
        return errorResult(toolName, 'PLUGIN_PARAM_INVALID', `不支持的参数：${unexpected}`);
      }

      const state = normalized.state;
      if (!isPetState(state)) {
        return errorResult(toolName, 'PLUGIN_PARAM_INVALID', '角色状态不合法');
      }

      const hint: PetStateHint = { state };

      const emotion = normalized.emotion;
      if (emotion !== undefined) {
        if (!isPetEmotion(emotion)) {
          return errorResult(toolName, 'PLUGIN_PARAM_INVALID', '角色情绪不合法');
        }
        hint.emotion = emotion;
      }

      const action = normalized.action;
      if (action !== undefined) {
        if (!isActionName(action)) {
          return errorResult(toolName, 'PLUGIN_PARAM_INVALID', '角色动作不合法');
        }
        const services = context.services;
        if (
          services &&
          typeof services.isActionAvailable === 'function' &&
          !services.isActionAvailable(action)
        ) {
          return errorResult(toolName, 'PLUGIN_PARAM_INVALID', `未知角色动作：${action}`);
        }
        hint.action = action;
      }

      const rawIntensity = normalized.intensity;
      if (rawIntensity !== undefined) {
        if (typeof rawIntensity !== 'number' || !Number.isFinite(rawIntensity)) {
          return errorResult(toolName, 'PLUGIN_PARAM_INVALID', '表现强度必须为 0~1 的数字');
        }
        hint.intensity = clamp(rawIntensity, 0, 1);
      }

      const services = context.services;
      if (!services || typeof services.suggestPetState !== 'function') {
        return errorResult(toolName, 'PLUGIN_FAILED', '宿主未提供角色表现服务');
      }

      try {
        services.suggestPetState(hint);
      } catch (error) {
        return fromError(toolName, error);
      }

      return {
        ok: true,
        tool: toolName,
        data: { applied: true, hint },
        message: '已提交角色表现建议',
        state: hint,
      };
    } catch (error) {
      return fromError(toolName, error);
    }
  },
};

export default petExpressionPlugin;
