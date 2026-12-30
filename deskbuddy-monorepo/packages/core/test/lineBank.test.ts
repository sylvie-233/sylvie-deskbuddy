import type { LineTemplate } from '@deskbuddy/types';
import { describe, expect, it } from 'vitest';
import { LineBank, renderLineTemplate } from '../src';

function tpl(partial: Partial<LineTemplate> & { id: string }): LineTemplate {
  return {
    eventType: 'success',
    mood: 'happy',
    minLevel: 'stranger',
    text: `text-${partial.id}`,
    ...partial,
  };
}

describe('renderLineTemplate', () => {
  it('replaces known variables and blanks unknown ones', () => {
    expect(renderLineTemplate('你好 {name}，找到 {count} 个文件', { name: 'Sylvie', count: '3' })).toBe(
      '你好 Sylvie，找到 3 个文件',
    );
    expect(renderLineTemplate('{name}/{unknown}/{count}', { name: 'A' })).toBe('A//');
    expect(renderLineTemplate('无占位符')).toBe('无占位符');
    expect(renderLineTemplate('{name}{name}', { name: 'x' })).toBe('xx');
    expect(renderLineTemplate('')).toBe('');
  });
});

describe('LineBank', () => {
  it('returns null when no template exists for the event', () => {
    const bank = new LineBank([]);
    expect(bank.size).toBe(0);
    expect(bank.select({ eventType: 'success', mood: 'happy', level: 'stranger' })).toBeNull();
    const single = new LineBank([tpl({ id: 'only-success', eventType: 'success' })]);
    expect(single.select({ eventType: 'error', mood: 'sad', level: 'close' })).toBeNull();
  });

  it('prefers exact event+mood, then neutral, then any mood', () => {
    const bank = new LineBank(
      [
        tpl({ id: 'happy', eventType: 'success', mood: 'happy', text: '开心 {name}' }),
        tpl({ id: 'neutral', eventType: 'success', mood: 'neutral', text: '中性' }),
        tpl({ id: 'sad', eventType: 'success', mood: 'sad', text: '难过' }),
      ],
      { random: () => 0 },
    );
    const exact = bank.select({ eventType: 'success', mood: 'happy', level: 'stranger', vars: { name: 'S' } });
    expect(exact?.template.id).toBe('happy');
    expect(exact?.text).toBe('开心 S');
    expect(exact?.usedFallback).toBe(false);

    const neutralFallback = bank.select({ eventType: 'success', mood: 'excited', level: 'stranger' });
    expect(neutralFallback?.template.id).toBe('neutral');
    expect(neutralFallback?.usedFallback).toBe(true);

    // sad 直接命中 sad 模板
    expect(bank.select({ eventType: 'success', mood: 'sad', level: 'stranger' })?.template.id).toBe('sad');

    // 无 neutral 时回退到任意心情
    const noNeutral = new LineBank([tpl({ id: 'any', eventType: 'success', mood: 'sad', text: '任意' })], {
      random: () => 0,
    });
    const anyResult = noNeutral.select({ eventType: 'success', mood: 'happy', level: 'stranger' });
    expect(anyResult?.template.id).toBe('any');
    expect(anyResult?.usedFallback).toBe(true);
  });

  it('filters by affinity level and picks the highest eligible minLevel tier', () => {
    const bank = new LineBank(
      [
        tpl({ id: 'stranger', minLevel: 'stranger' }),
        tpl({ id: 'familiar', minLevel: 'familiar' }),
        tpl({ id: 'trusted', minLevel: 'trusted' }),
        tpl({ id: 'close', minLevel: 'close' }),
      ],
      { random: () => 0 },
    );
    expect(bank.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.template.id).toBe('stranger');
    expect(bank.select({ eventType: 'success', mood: 'happy', level: 'familiar' })?.template.id).toBe('familiar');
    expect(bank.select({ eventType: 'success', mood: 'happy', level: 'trusted' })?.template.id).toBe('trusted');
    expect(bank.select({ eventType: 'success', mood: 'happy', level: 'close' })?.template.id).toBe('close');
  });

  it('skips an ineligible exact-mood tier and falls back to neutral at the current level', () => {
    const bank = new LineBank(
      [
        tpl({ id: 'happy-close', mood: 'happy', minLevel: 'close' }),
        tpl({ id: 'neutral-familiar', mood: 'neutral', minLevel: 'familiar' }),
        tpl({ id: 'neutral-stranger', mood: 'neutral', minLevel: 'stranger' }),
      ],
      { random: () => 0 },
    );
    const atFamiliar = bank.select({ eventType: 'success', mood: 'happy', level: 'familiar' });
    expect(atFamiliar?.template.id).toBe('neutral-familiar');
    expect(atFamiliar?.usedFallback).toBe(true);
    const atTrusted = bank.select({ eventType: 'success', mood: 'happy', level: 'trusted' });
    expect(atTrusted?.template.id).toBe('neutral-familiar');
  });

  it('uses explicit templateId when eligible and matching event', () => {
    const bank = new LineBank(
      [
        tpl({ id: 't1', minLevel: 'stranger' }),
        tpl({ id: 't2', minLevel: 'stranger' }),
        tpl({ id: 'close-only', minLevel: 'close' }),
        tpl({ id: 'err', eventType: 'error', mood: 'sad', minLevel: 'stranger' }),
      ],
      { random: () => 0.99 },
    );
    const explicit = bank.select({
      eventType: 'success',
      mood: 'happy',
      level: 'stranger',
      templateId: 't2',
      vars: { name: 'N' },
    });
    expect(explicit?.template.id).toBe('t2');
    expect(explicit?.text).toBe('text-t2');
    expect(explicit?.usedFallback).toBe(false);

    // 阶段不足：不直接使用，回退到常规选择（random 0.99 选 t2，但最近使用 t2 避免连续重复 → t1）
    const locked = bank.select({ eventType: 'success', mood: 'happy', level: 'stranger', templateId: 'close-only' });
    expect(locked?.template.id).toBe('t1');

    // 事件不匹配：忽略显式 id
    const wrongEvent = bank.select({ eventType: 'success', mood: 'happy', level: 'close', templateId: 'err' });
    expect(wrongEvent?.template.id).toBe('close-only');
  });

  it('avoids repeating the most recent template within the same event', () => {
    const bank = new LineBank(
      [
        tpl({ id: 'a', minLevel: 'stranger' }),
        tpl({ id: 'b', minLevel: 'stranger' }),
        tpl({ id: 'c', minLevel: 'stranger' }),
      ],
      { random: () => 0 },
    );
    expect(bank.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.template.id).toBe('a');
    expect(bank.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.template.id).toBe('b');
    expect(bank.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.template.id).toBe('a');
    bank.resetHistory();
    expect(bank.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.template.id).toBe('a');
  });

  it('reuses the only available template when every candidate was recently used', () => {
    const bank = new LineBank([tpl({ id: 'solo' })], { random: () => 0 });
    expect(bank.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.template.id).toBe('solo');
    expect(bank.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.template.id).toBe('solo');
  });

  it('tracks anti-repeat history per event and honors maxHistory', () => {
    const bank = new LineBank(
      [
        tpl({ id: 'a', minLevel: 'stranger' }),
        tpl({ id: 'b', minLevel: 'stranger' }),
        tpl({ id: 'c', minLevel: 'stranger' }),
      ],
      { random: () => 0, maxHistory: 2 },
    );
    expect(bank.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.template.id).toBe('a');
    expect(bank.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.template.id).toBe('b');
    expect(bank.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.template.id).toBe('c');
    expect(bank.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.template.id).toBe('a');

    // 另一事件的模板不受 success 历史影响
    const separate = new LineBank(
      [
        tpl({ id: 's1', eventType: 'success', minLevel: 'stranger' }),
        tpl({ id: 's2', eventType: 'success', minLevel: 'stranger' }),
        tpl({ id: 'e1', eventType: 'error', mood: 'neutral', minLevel: 'stranger' }),
        tpl({ id: 'e2', eventType: 'error', mood: 'neutral', minLevel: 'stranger' }),
      ],
      { random: () => 0 },
    );
    expect(separate.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.template.id).toBe('s1');
    expect(separate.select({ eventType: 'error', mood: 'sad', level: 'stranger' })?.template.id).toBe('e1');
    expect(separate.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.template.id).toBe('s2');
  });

  it('handles broken random injection deterministically', () => {
    const candidates = [tpl({ id: 'x' }), tpl({ id: 'y' })];
    const throwing = new LineBank(candidates, {
      random: () => {
        throw new Error('rng failure');
      },
    });
    expect(throwing.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.template.id).toBe('x');
    const nan = new LineBank(candidates, { random: () => Number.NaN });
    expect(nan.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.template.id).toBe('x');
    const high = new LineBank(candidates, { random: () => 0.999 });
    expect(high.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.template.id).toBe('y');
  });

  it('isolates templates from external mutation and supports setTemplates', () => {
    const source = tpl({ id: 'src', tags: ['one'] });
    const bank = new LineBank([source]);
    source.tags?.push('mutated');
    source.text = 'changed';
    const copy = bank.getTemplates();
    expect(copy[0]?.text).toBe('text-src');
    expect(copy[0]?.tags).toEqual(['one']);
    const selected = bank.select({ eventType: 'success', mood: 'happy', level: 'stranger' });
    expect(selected?.template.text).toBe('text-src');
    selected?.template.tags?.push('evil');
    expect(bank.getTemplates()[0]?.tags).toEqual(['one']);

    bank.setTemplates([tpl({ id: 'new', text: '新模板' })]);
    expect(bank.size).toBe(1);
    expect(bank.select({ eventType: 'success', mood: 'happy', level: 'stranger' })?.text).toBe('新模板');
    bank.setTemplates([]);
    expect(bank.size).toBe(0);
  });
});
