/**
 * 分层变形（类 Live2D 方向）预留数据结构。
 * v1 不参与导出与运行时，只占位图层/参数槽/关键帧结构，待正式美术与变形选型明确后启用。
 */

export type DeformLayerKind = 'body' | 'head' | 'eyes' | 'mouth' | 'hair' | 'hands' | 'other';

export interface DeformLayer {
  id: string;
  name: string;
  kind: DeformLayerKind;
  /** 图层遮挡顺序，数值越大越靠前 */
  zIndex: number;
  visible: boolean;
}

export type DeformParamKey = 'eyeOpen' | 'mouthOpen' | 'gazeX' | 'gazeY' | 'breath' | 'headTilt';

export interface DeformParamSlot {
  key: DeformParamKey;
  min: number;
  max: number;
  default: number;
  /** 可选绑定：关联图层或动画名 */
  binding?: {
    layerId?: string;
    animationName?: string;
  };
}

export type DeformEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';

export interface DeformKeyframe {
  timeMs: number;
  layerId?: string;
  param: string;
  value: number;
  easing: DeformEasing;
}

export interface DeformReservedConfig {
  enabled: false;
  layers: DeformLayer[];
  params: DeformParamSlot[];
  keyframes: DeformKeyframe[];
  note: string;
}

export const DEFORM_RESERVED_NOTE = '分层变形为 P2 预留，v1 不参与导出与运行时';

/** 创建一份全新的分层变形预留配置（每次返回独立副本） */
export function createDefaultDeformConfig(): DeformReservedConfig {
  return {
    enabled: false,
    layers: [],
    params: [
      { key: 'eyeOpen', min: 0, max: 1, default: 1 },
      { key: 'mouthOpen', min: 0, max: 1, default: 0 },
      { key: 'gazeX', min: -1, max: 1, default: 0 },
      { key: 'gazeY', min: -1, max: 1, default: 0 },
      { key: 'breath', min: 0, max: 1, default: 0 },
      { key: 'headTilt', min: -1, max: 1, default: 0 },
    ],
    keyframes: [],
    note: DEFORM_RESERVED_NOTE,
  };
}
