import type { CharacterModelDocument, CharacterParameterDef } from '@deskbuddy/types';

export interface StandardParameterSpec {
  id: string;
  label: string;
  min: number;
  max: number;
  default: number;
}

/** 模型标准参数表（见 docs/Live2D式数据驱动角色与编辑器方案-v1.md 3.3） */
export const STANDARD_PARAMETERS: readonly StandardParameterSpec[] = [
  { id: 'headAngleX', label: '头部左右', min: -30, max: 30, default: 0 },
  { id: 'headAngleY', label: '头部上下', min: -30, max: 30, default: 0 },
  { id: 'headAngleZ', label: '头部倾斜', min: -30, max: 30, default: 0 },
  { id: 'eyeOpenLeft', label: '左眼开合', min: 0, max: 1, default: 1 },
  { id: 'eyeOpenRight', label: '右眼开合', min: 0, max: 1, default: 1 },
  { id: 'eyeBallX', label: '眼球左右', min: -1, max: 1, default: 0 },
  { id: 'eyeBallY', label: '眼球上下', min: -1, max: 1, default: 0 },
  { id: 'mouthOpen', label: '张嘴', min: 0, max: 1, default: 0 },
  { id: 'mouthForm', label: '嘴型', min: -1, max: 1, default: 0 },
  { id: 'bodyAngleX', label: '身体左右', min: -10, max: 10, default: 0 },
  { id: 'bodyAngleY', label: '身体上下', min: -10, max: 10, default: 0 },
  { id: 'bodyAngleZ', label: '身体旋转', min: -10, max: 10, default: 0 },
  { id: 'breath', label: '呼吸', min: 0, max: 1, default: 0 },
  { id: 'armLeft', label: '左臂', min: -1, max: 1, default: 0 },
  { id: 'armRight', label: '右臂', min: -1, max: 1, default: 0 },
  { id: 'hairSwayFront', label: '前发摆动', min: -1, max: 1, default: 0 },
  { id: 'hairSwaySide', label: '侧发摆动', min: -1, max: 1, default: 0 },
  { id: 'hairSwayBack', label: '后发摆动', min: -1, max: 1, default: 0 },
] as const;

export const STANDARD_PARAMETER_MAP: ReadonlyMap<string, StandardParameterSpec> = new Map(
  STANDARD_PARAMETERS.map((spec) => [spec.id, spec]),
);

/** 生成标准参数定义（编辑器/示例模型可复用） */
export function createStandardParameter(id: string): CharacterParameterDef | null {
  const spec = STANDARD_PARAMETER_MAP.get(id);
  if (!spec) return null;
  return {
    id: spec.id,
    label: spec.label,
    min: spec.min,
    max: spec.max,
    default: spec.default,
    standard: true,
  };
}

/** 返回文档中缺失的标准参数（用于诊断/编辑器提示） */
export function findMissingStandardParameters(document: CharacterModelDocument): string[] {
  const present = new Set(document.parameters.map((param) => param.id));
  return STANDARD_PARAMETERS.filter((spec) => !present.has(spec.id)).map((spec) => spec.id);
}
