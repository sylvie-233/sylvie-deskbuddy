import type { PerformanceEvent } from './mood';

/** 外在任务阶段状态（由底座阶段信号驱动） */
export type PetState =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'searching'
  | 'success'
  | 'error'
  | 'waiting_confirm'
  | 'speaking';

/** 表现层可呈现情绪；内在心情 MoodLabel 经映射落到这些情绪上 */
export type PetEmotion =
  | 'neutral'
  | 'calm'
  | 'happy'
  | 'excited'
  | 'thinking'
  | 'focused'
  | 'confused'
  | 'surprised'
  | 'shy'
  | 'annoyed'
  | 'sad';

export type PetAction =
  | 'idle'
  | 'blink'
  | 'nod'
  | 'wave'
  | 'point'
  | 'search'
  | 'celebrate'
  | 'wait_confirm'
  | 'dance'
  | 'jump'
  | 'spin'
  | 'heart'
  | 'sleep'
  | 'stretch'
  | 'bow'
  | 'sing'
  | 'clap'
  | 'think'
  | 'shy'
  | 'angry'
  | 'cry'
  | 'eat'
  | 'salute'
  | 'sneeze'
  | 'pose'
  | 'backflip';

/** 角色表现建议：最终由本地状态机与演出编排器校验后决定是否播放 */
export interface PetStateHint {
  state: PetState;
  emotion?: PetEmotion;
  /** 角色动作名：内置动作或角色模型 Motion 的自定义 action */
  action?: string;
  intensity?: number;
}

/** 底座阶段信号：随一次交互流转（收到/思考/搜索/成功/失败/等待确认/待机） */
export interface PhaseSignal {
  state: PetState;
  event?: PerformanceEvent;
  emotion?: PetEmotion;
  /** 角色动作名：内置动作或角色模型 Motion 的自定义 action */
  action?: string;
  intensity?: number;
  /** 供台词模板填充的变量 */
  vars?: Record<string, string>;
  /** 强制覆盖当前演出（如错误/等待确认） */
  force?: boolean;
  /** 该信号对应的后台任务是否仍在进行，用于长任务进度提示 */
  longRunning?: boolean;
}
