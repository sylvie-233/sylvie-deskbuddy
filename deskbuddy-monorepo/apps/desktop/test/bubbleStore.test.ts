import { beforeEach, describe, expect, it } from 'vitest';
import { useBubbleStore } from '../src/renderer/stores/bubbleStore';

describe('useBubbleStore', () => {
  beforeEach(() => {
    useBubbleStore.getState().clear();
  });

  it('保留逐字显示字段并支持增量更新', () => {
    const id = useBubbleStore
      .getState()
      .push({ text: '你好世界', kind: 'line', revealing: true, revealChars: 0, pinned: true });
    expect(id).not.toBe('');

    const initial = useBubbleStore.getState().bubbles[0];
    expect(initial).toMatchObject({
      text: '你好世界',
      kind: 'line',
      revealing: true,
      revealChars: 0,
      pinned: true,
    });

    useBubbleStore.getState().update(id, { revealChars: 2 });
    expect(useBubbleStore.getState().bubbles[0]?.revealChars).toBe(2);

    useBubbleStore.getState().update(id, { revealing: false, revealChars: 4 });
    expect(useBubbleStore.getState().bubbles[0]).toMatchObject({
      revealing: false,
      revealChars: 4,
    });
  });

  it('忽略非法逐字显示进度并保持其他字段不变', () => {
    const id = useBubbleStore.getState().push({ text: '台词', kind: 'line', revealChars: 1 });
    useBubbleStore.getState().update(id, { revealChars: -1 });
    useBubbleStore.getState().update(id, { revealChars: Number.NaN });
    useBubbleStore.getState().update(id, { revealChars: Number.POSITIVE_INFINITY });
    expect(useBubbleStore.getState().bubbles[0]?.revealChars).toBe(1);

    useBubbleStore.getState().update(id, { revealChars: 2.9, revealing: true });
    expect(useBubbleStore.getState().bubbles[0]).toMatchObject({
      revealChars: 2,
      revealing: true,
    });
  });
});
