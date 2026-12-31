import type { AffinityLevel, MoodLabel, PetAction, PetEmotion } from '@deskbuddy/types';

/** 一天中的时段，用于待机主动演出挑选更应景的台词 */
export type TimeOfDay = 'morning' | 'noon' | 'afternoon' | 'evening' | 'night';

/** 待机时角色主动表演的一段内容：台词 + 动作 + 情绪 + 特效 */
export interface AmbientPerformance {
  id: string;
  text: string;
  action: PetAction;
  emotion: PetEmotion;
  effect?: string;
  /** 最低关系阶段要求，缺省对所有阶段开放 */
  minLevel?: AffinityLevel;
  /** 限定心情（缺省不限） */
  moods?: readonly MoodLabel[];
  /** 限定时段（缺省不限） */
  times?: readonly TimeOfDay[];
  /** 抽取权重，缺省 1 */
  weight?: number;
}

/** 点击角色时的回应：一句短台词，可附带小动作与特效 */
export interface ClickResponse {
  id: string;
  text: string;
  action?: PetAction;
  emotion?: PetEmotion;
  effect?: string;
  minLevel?: AffinityLevel;
}

export interface AmbientPickContext {
  mood?: MoodLabel;
  bondLevel?: AffinityLevel;
  timeOfDay?: TimeOfDay;
  /** 最近已播放的 id（去重，避免短时间重复） */
  recentIds?: readonly string[];
  random?: () => number;
}

export interface ClickPickContext {
  bondLevel?: AffinityLevel;
  recentIds?: readonly string[];
  random?: () => number;
}

const LEVEL_RANK: Record<AffinityLevel, number> = {
  stranger: 0,
  familiar: 1,
  trusted: 2,
  close: 3,
};

/** 根据时间戳或 Date 判断时段 */
export function timeOfDayFor(input: Date | number = new Date()): TimeOfDay {
  const date = input instanceof Date ? input : new Date(input);
  const hour = date.getHours();
  if (!Number.isFinite(hour)) return 'afternoon';
  if (hour >= 5 && hour < 11) return 'morning';
  if (hour >= 11 && hour < 14) return 'noon';
  if (hour >= 14 && hour < 18) return 'afternoon';
  if (hour >= 18 && hour < 23) return 'evening';
  return 'night';
}

/** 待机主动演出库（按心情 / 关系 / 时段筛选，权重随机） */
export const AMBIENT_PERFORMANCES: readonly AmbientPerformance[] = [
  {
    id: 'ambient_morning_greet',
    text: '早上好呀～今天也要元气满满！',
    action: 'wave',
    emotion: 'happy',
    effect: 'sparkle',
    times: ['morning'],
    weight: 1.4,
  },
  {
    id: 'ambient_morning_stretch',
    text: '伸个懒腰～精神满满继续出发！',
    action: 'stretch',
    emotion: 'excited',
    effect: 'sparkle',
    times: ['morning'],
    weight: 1.2,
  },
  {
    id: 'ambient_water',
    text: '今天也要记得多喝水哦～',
    action: 'nod',
    emotion: 'calm',
    effect: 'heart',
    times: ['morning', 'noon', 'afternoon'],
  },
  {
    id: 'ambient_break_shoulders',
    text: '要不要起来活动一下肩膀？我陪你～',
    action: 'stretch',
    emotion: 'calm',
    effect: 'sparkle',
  },
  {
    id: 'ambient_spin_relax',
    text: '转个圈圈放松一下吧～',
    action: 'spin',
    emotion: 'happy',
    effect: 'sparkle',
  },
  {
    id: 'ambient_new_dance',
    text: '偷偷告诉你，我今天学会新舞步啦！',
    action: 'dance',
    emotion: 'excited',
    effect: 'music',
    weight: 1.3,
  },
  {
    id: 'ambient_company',
    text: '陪在你身边，感觉真安心～',
    action: 'heart',
    emotion: 'calm',
    effect: 'heart',
    minLevel: 'familiar',
    weight: 1.2,
  },
  {
    id: 'ambient_quiet_work',
    text: '嘻嘻，又在认真忙呀～',
    action: 'nod',
    emotion: 'happy',
    effect: 'sparkle',
  },
  {
    id: 'ambient_cheer_heart',
    text: '我来给你比个心，加油！',
    action: 'heart',
    emotion: 'happy',
    effect: 'heart',
    weight: 1.3,
  },
  {
    id: 'ambient_lunch_rest',
    text: '午安～要不要小睡一会儿？',
    action: 'sleep',
    emotion: 'calm',
    effect: 'dots',
    times: ['noon'],
    weight: 1.2,
  },
  {
    id: 'ambient_afternoon_tea',
    text: '有点想喝奶茶了…你想喝什么口味呀？',
    action: 'point',
    emotion: 'thinking',
    effect: 'dots',
    times: ['noon', 'afternoon'],
  },
  {
    id: 'ambient_rest_evening',
    text: '工作辛苦啦，稍微歇一歇好不好？',
    action: 'heart',
    emotion: 'calm',
    effect: 'heart',
    times: ['afternoon', 'evening'],
  },
  {
    id: 'ambient_music_hum',
    text: '要不要听我哼首歌？♪',
    action: 'dance',
    emotion: 'excited',
    effect: 'music',
    weight: 1.2,
  },
  {
    id: 'ambient_daze',
    text: '唔…有点发呆，你在做什么呀？',
    action: 'blink',
    emotion: 'thinking',
    effect: 'dots',
  },
  {
    id: 'ambient_guess',
    text: '嗯哼～猜猜我现在在想什么？',
    action: 'point',
    emotion: 'happy',
    effect: 'question',
  },
  {
    id: 'ambient_evening_greet',
    text: '晚上好～今天过得开心吗？',
    action: 'wave',
    emotion: 'happy',
    effect: 'sparkle',
    times: ['evening'],
    weight: 1.3,
  },
  {
    id: 'ambient_evening_story',
    text: '今天有什么开心的事，可以讲给我听吗？',
    action: 'nod',
    emotion: 'happy',
    effect: 'sparkle',
    times: ['evening'],
    minLevel: 'familiar',
  },
  {
    id: 'ambient_good_weather',
    text: '听说明天会是个好天气呢！',
    action: 'jump',
    emotion: 'excited',
    effect: 'stars',
    times: ['evening'],
  },
  {
    id: 'ambient_night_guard',
    text: '夜深啦，早点休息哦，我会守着你的～',
    action: 'sleep',
    emotion: 'calm',
    effect: 'dots',
    times: ['night'],
    weight: 1.3,
  },
  {
    id: 'ambient_night_soft',
    text: '这么晚还在忙呀…记得早点睡哦。',
    action: 'heart',
    emotion: 'calm',
    effect: 'heart',
    times: ['night'],
    minLevel: 'familiar',
  },
  {
    id: 'ambient_dont_overwork',
    text: '不许太累哦，我会心疼的！',
    action: 'heart',
    emotion: 'shy',
    effect: 'heart',
    minLevel: 'familiar',
    weight: 1.2,
  },
  {
    id: 'ambient_love_you',
    text: '今天也超级喜欢你！',
    action: 'heart',
    emotion: 'shy',
    effect: 'heart',
    minLevel: 'trusted',
    weight: 1.3,
  },
  {
    id: 'ambient_always_here',
    text: '有什么想做的就告诉我吧，我一直都在呢！',
    action: 'wave',
    emotion: 'happy',
    effect: 'sparkle',
    minLevel: 'familiar',
  },
  {
    id: 'ambient_caught_lazy',
    text: '呀，被你发现我在偷懒啦…',
    action: 'stretch',
    emotion: 'shy',
    effect: 'sparkle',
    minLevel: 'familiar',
  },
  {
    id: 'ambient_spin_practice',
    text: '我在练习转圈圈，转得稳不稳呀？',
    action: 'spin',
    emotion: 'happy',
    effect: 'sparkle',
    minLevel: 'familiar',
  },
  {
    id: 'ambient_comfort_sad',
    text: '没关系的，慢慢来就好～',
    action: 'nod',
    emotion: 'calm',
    effect: 'sparkle',
    moods: ['sad', 'annoyed', 'confused', 'surprised'],
    weight: 1.4,
  },
  {
    id: 'ambient_comfort_pat',
    text: '摸摸头～一切都会好起来的！',
    action: 'heart',
    emotion: 'happy',
    effect: 'heart',
    moods: ['sad', 'annoyed'],
    weight: 1.5,
  },
  {
    id: 'ambient_shake_off',
    text: '跳一跳，把烦恼都甩掉吧～',
    action: 'jump',
    emotion: 'excited',
    effect: 'stars',
    moods: ['sad', 'annoyed', 'confused'],
    weight: 1.3,
  },
  {
    id: 'ambient_energetic_celebrate',
    text: '加油加油！我看好你哟～',
    action: 'celebrate',
    emotion: 'excited',
    effect: 'confetti',
    moods: ['happy', 'excited', 'calm', 'neutral'],
    minLevel: 'familiar',
  },
  {
    id: 'ambient_respect_bow',
    text: '谢谢你一直陪着我～',
    action: 'bow',
    emotion: 'happy',
    effect: 'sparkle',
    minLevel: 'trusted',
    moods: ['calm', 'happy', 'shy', 'neutral'],
  },  {
    id: 'ambient_hum',
    text: '哼着小曲儿陪你干活，效率翻倍～♪',
    action: 'sing',
    emotion: 'happy',
    effect: 'music',
    times: ['morning', 'noon', 'afternoon'],
  },
  {
    id: 'ambient_self_clap',
    text: '完成一个小目标，拍拍手鼓励一下自己！',
    action: 'clap',
    emotion: 'happy',
    effect: 'sparkle',
  },
  {
    id: 'ambient_think_next',
    text: '接下来要做什么呢…让我帮你想想～',
    action: 'think',
    emotion: 'thinking',
    effect: 'question',
  },
  {
    id: 'ambient_shy_moment',
    text: '突然被自己萌到了…嘿嘿，不许笑我！',
    action: 'shy',
    emotion: 'shy',
    effect: 'heart',
    minLevel: 'familiar',
  },
  {
    id: 'ambient_snack',
    text: '有点想吃小饼干了…啊呜一口！',
    action: 'eat',
    emotion: 'happy',
    effect: 'sparkle',
    times: ['afternoon', 'evening'],
  },
  {
    id: 'ambient_pose_cool',
    text: '来，给你摆个超酷的造型！',
    action: 'pose',
    emotion: 'excited',
    effect: 'stars',
    minLevel: 'familiar',
  },
  {
    id: 'ambient_sneeze',
    text: '阿嚏！是不是你在偷偷想我呀？',
    action: 'sneeze',
    emotion: 'surprised',
    effect: 'exclamation',
  },
  {
    id: 'ambient_standby',
    text: '报告！Sylvie 随时待命！',
    action: 'salute',
    emotion: 'focused',
    effect: 'sparkle',
    minLevel: 'familiar',
  },
  {
    id: 'ambient_flip',
    text: '精力满满！来个后空翻庆祝一下～',
    action: 'backflip',
    emotion: 'excited',
    effect: 'stars',
    minLevel: 'trusted',
  },
  {
    id: 'ambient_playful_angry',
    text: '哼！你再不理我，我就要跺脚啦！',
    action: 'angry',
    emotion: 'annoyed',
    effect: 'exclamation',
    minLevel: 'close',
  },
];

/** 点击角色时的回应库 */
export const CLICK_RESPONSES: readonly ClickResponse[] = [
  { id: 'click_here', text: '我在呢～', action: 'wave', emotion: 'happy', effect: 'sparkle' },
  { id: 'click_what', text: '怎么啦？', action: 'nod', emotion: 'neutral' },
  { id: 'click_hm', text: '嗯嗯？', action: 'nod', emotion: 'surprised' },
  { id: 'click_heart', text: '陪你一起～', action: 'heart', emotion: 'happy', effect: 'heart' },
  { id: 'click_found', text: '嘻嘻，被你发现啦～', action: 'spin', emotion: 'happy', effect: 'sparkle' },
  { id: 'click_poke', text: '戳我干嘛呀～', action: 'wave', emotion: 'shy', effect: 'heart' },
  { id: 'click_happy', text: '今天也要开开心心哦！', action: 'jump', emotion: 'excited', effect: 'stars' },
  { id: 'click_eyes', text: '要不要休息一下眼睛？', action: 'point', emotion: 'calm', effect: 'sparkle' },
  { id: 'click_company', text: '我在认真陪着你呢～', action: 'nod', emotion: 'calm' },
  { id: 'click_dance', text: '嘿咻！再戳我就跳舞给你看！', action: 'dance', emotion: 'excited', effect: 'music' },
  { id: 'click_listen', text: '有什么心事都可以跟我说哦～', action: 'heart', emotion: 'calm', effect: 'heart', minLevel: 'familiar' },
  { id: 'click_love', text: '最喜欢你啦～', action: 'heart', emotion: 'shy', effect: 'heart', minLevel: 'trusted' },
  { id: 'click_clap', text: '嘿嘿，来击个掌！', action: 'clap', emotion: 'happy', effect: 'sparkle' },
  { id: 'click_salute', text: '收到！随时听候差遣～', action: 'salute', emotion: 'focused', effect: 'sparkle' },
  { id: 'click_think', text: '唔？要我想想吗？', action: 'think', emotion: 'thinking', effect: 'question' },
  { id: 'click_shy', text: '别一直戳我啦…会害羞的！', action: 'shy', emotion: 'shy', effect: 'heart', minLevel: 'familiar' },
  { id: 'click_sneeze', text: '阿嚏！你是不是偷偷想我？', action: 'sneeze', emotion: 'surprised', effect: 'exclamation' },
];

function normalizeRandom(random: (() => number) | undefined): number {
  const value = random ? random() : Math.random();
  if (!Number.isFinite(value)) return 0;
  return Math.min(0.999999, Math.max(0, value));
}

function meetsLevel(required: AffinityLevel | undefined, actual: AffinityLevel): boolean {
  if (!required) return true;
  return LEVEL_RANK[actual] >= LEVEL_RANK[required];
}

function weightedPick<T extends { id: string }>(
  candidates: readonly T[],
  weightOf: (item: T) => number,
  recent: ReadonlySet<string>,
  random: () => number,
): T | null {
  if (candidates.length === 0) return null;
  const fresh = candidates.filter((item) => !recent.has(item.id));
  const pool = fresh.length > 0 ? fresh : candidates;
  let total = 0;
  for (const item of pool) {
    total += Math.max(0, weightOf(item));
  }
  if (total <= 0) {
    return pool[Math.floor(normalizeRandom(random) * pool.length)] ?? null;
  }
  let threshold = normalizeRandom(random) * total;
  for (const item of pool) {
    threshold -= Math.max(0, weightOf(item));
    if (threshold < 0) return item;
  }
  return pool[pool.length - 1] ?? null;
}

/**
 * 挑选一段待机主动演出。
 * 先按关系阶段 / 心情 / 时段过滤，再避开 recentIds，按权重随机抽取。
 */
export function pickAmbientPerformance(context: AmbientPickContext = {}): AmbientPerformance | null {
  const level = context.bondLevel ?? 'stranger';
  const recent = new Set(context.recentIds ?? []);
  const candidates = AMBIENT_PERFORMANCES.filter((item) => {
    if (!meetsLevel(item.minLevel, level)) return false;
    if (item.times && context.timeOfDay && !item.times.includes(context.timeOfDay)) return false;
    if (item.moods && context.mood && !item.moods.includes(context.mood)) return false;
    return true;
  });
  return weightedPick(candidates, (item) => item.weight ?? 1, recent, context.random ?? Math.random);
}

/** 挑选一次点击回应 */
export function pickClickResponse(context: ClickPickContext = {}): ClickResponse | null {
  const level = context.bondLevel ?? 'stranger';
  const recent = new Set(context.recentIds ?? []);
  const candidates = CLICK_RESPONSES.filter((item) => meetsLevel(item.minLevel, level));
  return weightedPick(candidates, () => 1, recent, context.random ?? Math.random);
}
