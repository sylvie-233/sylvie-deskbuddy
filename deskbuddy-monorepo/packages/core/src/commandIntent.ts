import type { PetAction, PetEmotion } from '@deskbuddy/types';
import type {
  PerformanceCommandContent,
  PerformanceCommandRule,
} from './performanceContent';

/** 用户短指令触发的角色表演意图（不经过模型即可直接演出） */
export interface PerformanceCommandIntent {
  kind: 'action';
  action: PetAction;
  emotion: PetEmotion;
  effect?: string;
  intensity?: number;
  /** 演出时气泡展示与语音朗读的台词 */
  line: string;
  /** 中文动作名（日志 / 调试 / 快捷指令展示） */
  label: string;
}

interface CommandDefinition extends PerformanceCommandIntent {
  id: string;
  pattern: RegExp;
}

/** 命中这些词说明用户在提任务需求，不按表演指令处理 */
const TASK_DISTRACTOR_PATTERN =
  /(文件|文档|总结|摘要|搜索|搜一下|搜一搜|查找|查一下|找一下|帮我找|打开|读取|笔记|待办|记忆|记住|忘记|忘掉|翻译|代码|程序|表格|邮件|天气|新闻|写一?[篇个份段]|解释|分析|整理|列出|名单|目录)/;

/** 否定或中止表达，不触发表演 */
const NEGATION_PATTERN = /(不要|不用|别(?!人)|不想|停止|停下|不许|不可以|别再)/;

/** 明确指向角色表演的请求标记（短句可直接触发） */
const REQUEST_MARKER_PATTERN =
  /(给我|你来|你给|你(?:能|会|去|快|来|先|再)?(?:跳|转|比|挥|招|伸|鞠|唱|拍|翻|敬|摆|哭|想|生|打|表演|做|来|点|眨|笑|卖|撒|喵)|来(?:一|个|段|支|下|点)|表演|展示|露一手|做一?个|帮我|想看你|要看你|能不能|可以.{0,6}吗|快|show|please|for me)/i;

/** 泛化「表演 / 露一手」请求，命中后从候选动作中随机抽取 */
const GENERIC_PERFORM_PATTERN =
  /(表演|展示|露一手|来个动作|做个动作|动一动|活动一下|才艺|绝活|有什么本领|会什么动作|你会干嘛|你会做什么)/;

const MAX_SHORT_COMMAND_LENGTH = 12;
const MAX_GENERIC_LENGTH = 20;
const MAX_COMMAND_LENGTH = 30;

/** 按优先级排列：更具体的指令在前（例如「跳舞」先于「跳」） */
const COMMAND_DEFINITIONS: readonly CommandDefinition[] = [
  {
    id: 'dance',
    kind: 'action',
    action: 'dance',
    label: '跳舞',
    emotion: 'excited',
    effect: 'music',
    intensity: 0.9,
    line: '好呀～看我的舞步！♪',
    pattern: /(跳(?:个|支|段|一支|一个|一段)?舞|舞一个|来(?:段|支|个)?舞|跳舞|扭一扭|dance|twist)/i,
  },
  {
    id: 'sing',
    kind: 'action',
    action: 'sing',
    label: '唱歌',
    emotion: 'happy',
    effect: 'music',
    intensity: 0.8,
    line: '啦啦啦～为你唱一首小星星！♪',
    pattern: /(唱(?:首|个|一首|首歌|歌)|唱歌|sing)/i,
  },
  {
    id: 'spin',
    kind: 'action',
    action: 'spin',
    label: '转圈',
    emotion: 'happy',
    effect: 'sparkle',
    intensity: 0.9,
    line: '转呀转～看我转个圈圈！',
    pattern: /(转(?:个|一|两)?圈|转圈圈|转一转|旋转|spin)/i,
  },
  {
    id: 'heart',
    kind: 'action',
    action: 'heart',
    label: '比心',
    emotion: 'shy',
    effect: 'heart',
    intensity: 1,
    line: '比心～biu！收到我的小心心了吗？',
    pattern: /(比(?:个|一个)?心|爱心|爱你|么么哒|亲亲|heart|love you)/i,
  },
  {
    id: 'act_cute',
    kind: 'action',
    action: 'heart',
    label: '撒娇',
    emotion: 'shy',
    effect: 'heart',
    intensity: 0.8,
    line: '喵～人家今天也很乖哦！',
    pattern: /(卖个?萌|撒娇|喵一个|喵喵|学猫叫)/i,
  },
  {
    id: 'wave',
    kind: 'action',
    action: 'wave',
    label: '挥手',
    emotion: 'happy',
    effect: 'sparkle',
    intensity: 0.8,
    line: '嗨嗨～我在这里呀！',
    pattern: /(挥(?:个|一下|一)?手|挥挥|招(?:个|一下|一)?手|招招手|打个招呼|打招呼|wave|say hi|say hello)/i,
  },
  {
    id: 'celebrate',
    kind: 'action',
    action: 'celebrate',
    label: '庆祝',
    emotion: 'excited',
    effect: 'confetti',
    intensity: 1,
    line: '好耶！一起庆祝一下吧！',
    pattern: /(庆祝|欢呼|恭喜|太棒了|好耶|撒花|celebrate|cheer|party)/i,
  },
  {
    id: 'jump',
    kind: 'action',
    action: 'jump',
    label: '跳跃',
    emotion: 'excited',
    effect: 'stars',
    intensity: 0.9,
    line: '嘿咻！跳起来啦～',
    pattern: /(跳(?:一?下|一?跳|个|起来|高)|蹦(?:一?下|一?个|蹦)?|跳跳|jump)/i,
  },
  {
    id: 'sleep',
    kind: 'action',
    action: 'sleep',
    label: '睡觉',
    emotion: 'calm',
    effect: 'dots',
    intensity: 0.7,
    line: '那我先眯一会儿…晚安，好梦～',
    pattern: /(睡觉|睡吧|去睡|困了|晚安|打盹|sleep|good night)/i,
  },
  {
    id: 'stretch',
    kind: 'action',
    action: 'stretch',
    label: '伸懒腰',
    emotion: 'calm',
    effect: 'sparkle',
    intensity: 0.8,
    line: '伸个懒腰～唔啊…舒服！',
    pattern: /(伸(?:个)?懒腰|懒腰|打哈欠|stretch|yawn)/i,
  },
  {
    id: 'bow',
    kind: 'action',
    action: 'bow',
    label: '鞠躬',
    emotion: 'happy',
    effect: 'sparkle',
    intensity: 0.8,
    line: '不客气呀～能帮到你我很开心！',
    pattern: /(鞠躬|行礼|道谢|谢啦|谢谢|bow)/i,
  },
  {
    id: 'nod',
    kind: 'action',
    action: 'nod',
    label: '点头',
    emotion: 'happy',
    effect: 'sparkle',
    intensity: 0.7,
    line: '嗯嗯！收到收到～',
    pattern: /(点头|点点头|nods?)/i,
  },
  {
    id: 'clap',
    kind: 'action',
    action: 'clap',
    label: '拍手',
    emotion: 'happy',
    effect: 'sparkle',
    intensity: 0.8,
    line: '拍拍手～真棒真棒！',
    pattern: /(拍(?:个|一下|一)?手|拍拍手|击(?:个|一下)?掌|鼓掌|clap|applause)/i,
  },
  {
    id: 'think',
    kind: 'action',
    action: 'think',
    label: '思考',
    emotion: 'thinking',
    effect: 'question',
    intensity: 0.7,
    line: '唔…让我认真想一想～',
    pattern: /(思考|想想|想一想|动脑筋|沉思|think|ponder)/i,
  },
  {
    id: 'shy',
    kind: 'action',
    action: 'shy',
    label: '害羞',
    emotion: 'shy',
    effect: 'heart',
    intensity: 0.8,
    line: '哎呀…被夸得有点不好意思啦～',
    pattern: /(害羞|不好意思|脸红|羞羞|shy|blush)/i,
  },
  {
    id: 'angry',
    kind: 'action',
    action: 'angry',
    label: '生气',
    emotion: 'annoyed',
    effect: 'exclamation',
    intensity: 0.85,
    line: '哼！我生气啦，快哄哄我嘛～',
    pattern: /(生气|跺脚|气鼓鼓|angry|stomp)/i,
  },
  {
    id: 'cry',
    kind: 'action',
    action: 'cry',
    label: '哭哭',
    emotion: 'sad',
    effect: 'sweat',
    intensity: 0.8,
    line: '呜呜…人家有点委屈嘛～',
    pattern: /(哭(?:了|一下|一场)?|哭哭|呜呜(?:呜)?|抹眼泪|装委屈|委屈一下|cry)/i,
  },
  {
    id: 'eat',
    kind: 'action',
    action: 'eat',
    label: '吃东西',
    emotion: 'happy',
    effect: 'sparkle',
    intensity: 0.8,
    line: '啊呜～好好吃！你也来一口？',
    pattern: /(吃(?:个|点|一下|东西|零食|饭|掉它)|吃东西|吃零食|干饭|eat|snack)/i,
  },
  {
    id: 'salute',
    kind: 'action',
    action: 'salute',
    label: '敬礼',
    emotion: 'focused',
    effect: 'sparkle',
    intensity: 0.8,
    line: '收到！保证完成任务！',
    pattern: /(敬礼|敬个礼|salute)/i,
  },
  {
    id: 'sneeze',
    kind: 'action',
    action: 'sneeze',
    label: '打喷嚏',
    emotion: 'surprised',
    effect: 'exclamation',
    intensity: 0.8,
    line: '阿嚏——！谁在念叨我呀？',
    pattern: /(打喷嚏|喷嚏|哈啾|阿嚏|sneeze)/i,
  },
  {
    id: 'pose',
    kind: 'action',
    action: 'pose',
    label: '摆造型',
    emotion: 'happy',
    effect: 'stars',
    intensity: 0.85,
    line: '看我摆个超酷的造型～',
    pattern: /(摆(?:个)?pose|摆造型|凹造型|耍帅|摆(?:个)?姿(?:势|态)?|拍照|pose|model)/i,
  },
  {
    id: 'backflip',
    kind: 'action',
    action: 'backflip',
    label: '翻跟头',
    emotion: 'excited',
    effect: 'stars',
    intensity: 0.95,
    line: '看我的后空翻！嘿——',
    pattern: /(翻跟头|后空翻|前空翻|空翻|翻个跟头|翻滚|backflip|somersault|flip)/i,
  },
  {
    id: 'point',
    kind: 'action',
    action: 'point',
    label: '指向',
    emotion: 'focused',
    effect: 'sparkle',
    intensity: 0.65,
    line: '看那边！发现好东西啦～',
    pattern: /(指(?:一下|一?指|那边|那里|向)|看那边|快看那边|point)/i,
  },
  {
    id: 'blink',
    kind: 'action',
    action: 'blink',
    label: '眨眼',
    emotion: 'shy',
    effect: 'sparkle',
    intensity: 0.7,
    line: '给你一个 wink～',
    pattern: /(眨(?:眨)?眼(?:睛)?|抛媚眼|放电|wink|blink)/i,
  },
];

/** 泛化「表演」指令的随机候选 */
const GENERIC_PERFORM_ACTIONS: readonly PetAction[] = [
  'dance',
  'spin',
  'wave',
  'heart',
  'celebrate',
  'jump',
  'sing',
  'clap',
  'shy',
  'pose',
  'backflip',
];

/** 内置表演指令内容（可序列化形态；正则以源码存储，按 i 标志编译） */
export const DEFAULT_COMMAND_CONTENT: PerformanceCommandContent = {
  rules: COMMAND_DEFINITIONS.map((definition): PerformanceCommandRule => ({
    id: definition.id,
    label: definition.label,
    action: definition.action,
    emotion: definition.emotion,
    line: definition.line,
    patterns: [definition.pattern.source],
    ...(definition.effect !== undefined ? { effect: definition.effect } : {}),
    ...(definition.intensity !== undefined ? { intensity: definition.intensity } : {}),
  })),
  genericActions: [...GENERIC_PERFORM_ACTIONS],
  taskDistractorPatterns: [TASK_DISTRACTOR_PATTERN.source],
  negationPatterns: [NEGATION_PATTERN.source],
  requestMarkerPatterns: [REQUEST_MARKER_PATTERN.source],
  genericPerformPatterns: [GENERIC_PERFORM_PATTERN.source],
  maxShortCommandLength: MAX_SHORT_COMMAND_LENGTH,
  maxGenericLength: MAX_GENERIC_LENGTH,
  maxCommandLength: MAX_COMMAND_LENGTH,
};

interface CompiledCommandRule {
  intent: PerformanceCommandIntent;
  patterns: RegExp[];
}

export interface CompiledCommandContent {
  rules: CompiledCommandRule[];
  genericActions: PetAction[];
  taskDistractor: RegExp[];
  negation: RegExp[];
  requestMarker: RegExp[];
  genericPerform: RegExp[];
  maxShortCommandLength: number;
  maxGenericLength: number;
  maxCommandLength: number;
}

function compilePatternList(sources: readonly string[] | undefined): RegExp[] {
  if (!Array.isArray(sources)) return [];
  const compiled: RegExp[] = [];
  for (const source of sources) {
    if (typeof source !== 'string' || source.length === 0) continue;
    try {
      compiled.push(new RegExp(source, 'i'));
    } catch {
      // 非法正则跳过（配置校验阶段会报错）
    }
  }
  return compiled;
}

function positiveLimit(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;
}

/** 把可序列化指令内容编译为正则集合（每次按当前内容编译，避免外部修改后读到旧缓存） */
export function compilePerformanceCommandContent(
  content: PerformanceCommandContent,
): CompiledCommandContent {
  const rules: CompiledCommandRule[] = [];
  if (Array.isArray(content.rules)) {
    for (const rule of content.rules) {
      const patterns = compilePatternList(rule.patterns);
      if (patterns.length === 0) continue;
      rules.push({
        intent: {
          kind: 'action',
          action: rule.action,
          emotion: rule.emotion,
          ...(rule.effect !== undefined ? { effect: rule.effect } : {}),
          ...(rule.intensity !== undefined ? { intensity: rule.intensity } : {}),
          line: rule.line,
          label: rule.label,
        },
        patterns,
      });
    }
  }
  const compiled: CompiledCommandContent = {
    rules,
    genericActions: Array.isArray(content.genericActions) ? [...content.genericActions] : [],
    taskDistractor: compilePatternList(content.taskDistractorPatterns),
    negation: compilePatternList(content.negationPatterns),
    requestMarker: compilePatternList(content.requestMarkerPatterns),
    genericPerform: compilePatternList(content.genericPerformPatterns),
    maxShortCommandLength: positiveLimit(content.maxShortCommandLength, MAX_SHORT_COMMAND_LENGTH),
    maxGenericLength: positiveLimit(content.maxGenericLength, MAX_GENERIC_LENGTH),
    maxCommandLength: positiveLimit(content.maxCommandLength, MAX_COMMAND_LENGTH),
  };
  return compiled;
}

function toIntent(intent: PerformanceCommandIntent): PerformanceCommandIntent {
  return {
    kind: 'action',
    action: intent.action,
    emotion: intent.emotion,
    ...(intent.effect !== undefined ? { effect: intent.effect } : {}),
    ...(intent.intensity !== undefined ? { intensity: intent.intensity } : {}),
    line: intent.line,
    label: intent.label,
  };
}

function matchesAny(patterns: readonly RegExp[], text: string): boolean {
  for (const pattern of patterns) {
    if (pattern.test(text)) return true;
  }
  return false;
}

function findByAction(compiled: CompiledCommandContent, action: PetAction): CompiledCommandRule | undefined {
  return compiled.rules.find((rule) => rule.intent.action === action) ?? compiled.rules[0];
}

function pickIndex(length: number, random: () => number): number {
  if (length <= 1) return 0;
  const value = random();
  const normalized = Number.isFinite(value) ? Math.min(0.999999, Math.max(0, value)) : 0;
  return Math.floor(normalized * length);
}

let defaultCompiled: CompiledCommandContent | null = null;

function getDefaultCompiled(): CompiledCommandContent {
  defaultCompiled ??= compilePerformanceCommandContent(DEFAULT_COMMAND_CONTENT);
  return defaultCompiled;
}

/**
 * 识别用户输入中的「表演动作」短指令。
 *
 * 判定规则（纯函数，便于单测）：
 * 1. 文本去空白后不超过 maxCommandLength（默认 30 字符）；命中任务关键词返回 null；
 * 2. 含否定/中止词返回 null；
 * 3. 短句（≤ maxShortCommandLength）或带明确请求标记时，按规则顺序匹配动作关键词；
 * 4. 泛化请求（「表演一下」「露一手」）随机抽取一个候选动作；
 * 5. 其余返回 null，交由模型正常对话。
 *
 * 传入 content 时使用外部配置（编辑器导出的 config/performance/content.json），
 * 缺省使用内置规则。
 */
export function detectPerformanceCommand(
  raw: string,
  random: () => number = Math.random,
  content?: PerformanceCommandContent,
): PerformanceCommandIntent | null {
  if (typeof raw !== 'string') return null;
  const compiled = content ? compilePerformanceCommandContent(content) : getDefaultCompiled();
  const compact = raw.replace(/\s+/g, '');
  if (compact.length === 0 || compact.length > compiled.maxCommandLength) return null;
  if (matchesAny(compiled.taskDistractor, compact)) return null;
  if (matchesAny(compiled.negation, compact)) return null;

  const looksLikeRequest =
    compact.length <= compiled.maxShortCommandLength || matchesAny(compiled.requestMarker, compact);
  if (!looksLikeRequest) return null;

  for (const rule of compiled.rules) {
    if (matchesAny(rule.patterns, compact)) {
      return toIntent(rule.intent);
    }
  }

  if (matchesAny(compiled.genericPerform, compact) && compact.length <= compiled.maxGenericLength) {
    const candidates = compiled.genericActions;
    if (candidates.length === 0) return null;
    const action = candidates[pickIndex(candidates.length, random)];
    if (action) {
      const rule = findByAction(compiled, action);
      if (rule) return toIntent(rule.intent);
    }
  }

  return null;
}
