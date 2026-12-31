/**
 * @deskbuddy/phaser 公共入口
 *
 * - 纯逻辑（无 Phaser 依赖）：PerformanceRuntime、PetController、占位资源键/解析工具；
 * - Phaser 4 渲染：PlaceholderCharacter / PlaceholderEffectLayer、PetScene、createPetGame；
 * - 便捷重导出 @deskbuddy/core 的表演相关模型与契约类型。
 */

export * from './performanceRuntime';
export * from './petController';
export * from './sceneUtils';
export * from './placeholderScene';
export * from './petScene';
export * from './petGame';
export * from './characterModelRuntime';

// ── 重导出 @deskbuddy/core 的表演/状态模型 ──────────────────────────────
export {
  AssetFallback,
  BondModel,
  DEFAULT_PERFORMANCE_TUNING,
  LineBank,
  MoodModel,
  PET_ACTIONS,
  PET_EMOTIONS,
  PET_STATES,
  PERFORMANCE_EVENT_PRIORITY,
  PerformanceDirector,
  PerformancePool,
  PetStateMachine,
  createEventBus,
  createId,
  createInitialBond,
  loadPerformanceConfig,
  mergePerformanceTuning,
  petBus,
} from '@deskbuddy/core';
export type {
  BondUpdate,
  DirectedPerformanceScript,
} from '@deskbuddy/core';

// ── 重导出 @deskbuddy/types 的宠物契约类型 ──────────────────────────────
export type {
  AffinityLevel,
  AtlasAnimation,
  AtlasDocument,
  AtlasFrame,
  AtlasMeta,
  BondState,
  BubbleKind,
  BubbleMessage,
  MoodLabel,
  MoodState,
  PerformanceEvent,
  PerformanceScript,
  PerformanceTuning,
  PerformanceTuningOverride,
  PetAction,
  PetBondChangePayload,
  PetBusEventMap,
  PetBusEventName,
  PetDragPayload,
  PetEffectPayload,
  PetEmotion,
  PetMoodChangePayload,
  PetPerformancePayload,
  PetPositionPayload,
  PetReadyPayload,
  PetSpeakingPayload,
  PetState,
  PetStateChangePayload,
  PhaseSignal,
} from '@deskbuddy/types';
