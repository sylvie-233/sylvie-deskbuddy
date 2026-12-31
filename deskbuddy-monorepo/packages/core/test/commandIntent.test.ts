import { describe, expect, it } from 'vitest';
import { detectPerformanceCommand, PET_ACTIONS } from '../src';

describe('detectPerformanceCommand: 表演短指令识别', () => {
  it('识别常见中文表演指令并返回动作、情绪、特效与台词', () => {
    expect(detectPerformanceCommand('跳个舞')).toMatchObject({
      kind: 'action',
      action: 'dance',
      emotion: 'excited',
      effect: 'music',
      label: '跳舞',
    });
    expect(detectPerformanceCommand('转个圈')?.action).toBe('spin');
    expect(detectPerformanceCommand('比个心')?.action).toBe('heart');
    expect(detectPerformanceCommand('比心')?.action).toBe('heart');
    expect(detectPerformanceCommand('挥挥手')?.action).toBe('wave');
    expect(detectPerformanceCommand('打个招呼')?.action).toBe('wave');
    expect(detectPerformanceCommand('跳一下')?.action).toBe('jump');
    expect(detectPerformanceCommand('蹦一下')?.action).toBe('jump');
    expect(detectPerformanceCommand('庆祝一下')?.action).toBe('celebrate');
    expect(detectPerformanceCommand('晚安')?.action).toBe('sleep');
    expect(detectPerformanceCommand('伸个懒腰')?.action).toBe('stretch');
    expect(detectPerformanceCommand('谢谢')?.action).toBe('bow');
    expect(detectPerformanceCommand('点点头')?.action).toBe('nod');
    expect(detectPerformanceCommand('拍拍手')?.action).toBe('clap');
    expect(detectPerformanceCommand('击个掌')?.action).toBe('clap');
    expect(detectPerformanceCommand('思考一下')?.action).toBe('think');
    expect(detectPerformanceCommand('害羞一下')?.action).toBe('shy');
    expect(detectPerformanceCommand('跺脚')?.action).toBe('angry');
    expect(detectPerformanceCommand('哭一下')?.action).toBe('cry');
    expect(detectPerformanceCommand('吃零食')?.action).toBe('eat');
    expect(detectPerformanceCommand('敬礼')?.action).toBe('salute');
    expect(detectPerformanceCommand('打喷嚏')?.action).toBe('sneeze');
    expect(detectPerformanceCommand('摆个pose')?.action).toBe('pose');
    expect(detectPerformanceCommand('翻跟头')?.action).toBe('backflip');
    expect(detectPerformanceCommand('指一下那边')?.action).toBe('point');
    expect(detectPerformanceCommand('眨眨眼')?.action).toBe('blink');
    expect(detectPerformanceCommand('唱首歌')?.action).toBe('sing');
    expect(detectPerformanceCommand('卖个萌')?.action).toBe('heart');
  });

  it('识别带请求标记的完整句子', () => {
    expect(detectPerformanceCommand('给我跳个舞吧')?.action).toBe('dance');
    expect(detectPerformanceCommand('你能转个圈吗')?.action).toBe('spin');
    expect(detectPerformanceCommand('想看你比心')?.action).toBe('heart');
    expect(detectPerformanceCommand('表演一下跳舞吧')?.action).toBe('dance');
    expect(detectPerformanceCommand('dance for me')?.action).toBe('dance');
    expect(detectPerformanceCommand('show me your heart')?.action).toBe('heart');
  });

  it('跳舞优先于跳跃，转圈与比心互不干扰', () => {
    expect(detectPerformanceCommand('跳一支舞')?.action).toBe('dance');
    expect(detectPerformanceCommand('跳起来')?.action).toBe('jump');
    expect(detectPerformanceCommand('旋转一圈')?.action).toBe('spin');
  });

  it('每个返回的动作都在核心动作枚举内，且台词非空', () => {
    for (const input of ['跳个舞', '唱首歌', '比心', '挥手', '转圈', '睡觉', '伸懒腰', '鞠躬', '点头', '庆祝', '拍拍手', '思考', '害羞', '生气', '哭', '吃零食', '敬礼', '打喷嚏', '摆pose', '翻跟头', '指一下', '眨眼']) {
      const intent = detectPerformanceCommand(input);
      expect(intent).not.toBeNull();
      expect(PET_ACTIONS).toContain(intent?.action);
      expect(intent?.line.length).toBeGreaterThan(0);
      expect(intent?.label.length).toBeGreaterThan(0);
    }
  });

  it('带任务关键词的请求不当作表演指令', () => {
    expect(detectPerformanceCommand('帮我找一下跳舞的视频')).toBeNull();
    expect(detectPerformanceCommand('总结一下这份文档')).toBeNull();
    expect(detectPerformanceCommand('搜索文件')).toBeNull();
    expect(detectPerformanceCommand('帮我写一个跳舞的小游戏')).toBeNull();
    expect(detectPerformanceCommand('记住我喜欢跳舞')).toBeNull();
    expect(detectPerformanceCommand('打开笔记')).toBeNull();
    expect(detectPerformanceCommand('翻译这段话')).toBeNull();
  });

  it('否定与中止表达不触发表演', () => {
    expect(detectPerformanceCommand('不要跳舞')).toBeNull();
    expect(detectPerformanceCommand('别跳了')).toBeNull();
    expect(detectPerformanceCommand('不用比心')).toBeNull();
    expect(detectPerformanceCommand('停止转圈')).toBeNull();
    expect(detectPerformanceCommand('不要再跳了')).toBeNull();
  });

  it('普通闲聊、空值与超长文本返回 null', () => {
    expect(detectPerformanceCommand('')).toBeNull();
    expect(detectPerformanceCommand('   ')).toBeNull();
    expect(detectPerformanceCommand('今天天气怎么样')).toBeNull();
    expect(detectPerformanceCommand('你好')).toBeNull();
    expect(detectPerformanceCommand('帮我规划一下明天的学习安排')).toBeNull();
    expect(detectPerformanceCommand(`跳舞${'呀'.repeat(40)}`)).toBeNull();
    expect(detectPerformanceCommand(undefined as unknown as string)).toBeNull();
  });

  it('泛化「表演」请求从候选动作中随机抽取', () => {
    const first = detectPerformanceCommand('表演一下', () => 0);
    expect(first?.action).toBe('dance');
    const middle = detectPerformanceCommand('露一手', () => 0.2);
    expect(PET_ACTIONS).toContain(middle?.action);
    const last = detectPerformanceCommand('来个动作', () => 0.999);
    expect(last?.action).toBe('backflip');
    // 随机函数异常时回退到第一个候选，不抛出
    expect(detectPerformanceCommand('展示才艺', () => Number.NaN)?.action).toBe('dance');
  });
});
