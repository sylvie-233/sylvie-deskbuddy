import type { ChatMessage, FileMeta } from '@deskbuddy/types';
import { describe, expect, it } from 'vitest';
import {
  countMessageChars,
  matchesFileFilter,
  normalizeExtensions,
  sortFileMeta,
  sortFileResults,
  truncateHistory,
  truncateText,
} from '../src';

function file(partial: Partial<FileMeta> & { name: string }): FileMeta {
  return {
    path: `C:/docs/${partial.name}`,
    extension: partial.name.includes('.') ? (partial.name.split('.').pop() ?? '') : '',
    size: 100,
    modifiedAt: 1000,
    isDirectory: false,
    ...partial,
  };
}

describe('normalizeExtensions', () => {
  it('lowercases, trims, strips dots, dedupes and drops empty', () => {
    expect(normalizeExtensions([' .TXT ', 'md', 'txt', '..PDF', '', '   ', 'Md'])).toEqual(['txt', 'md', 'pdf']);
    expect(normalizeExtensions()).toEqual([]);
    expect(normalizeExtensions(['.md', '..md'])).toEqual(['md']);
  });
});

describe('matchesFileFilter', () => {
  const report = file({ name: 'Quarterly Report.PDF', extension: '.PDF', size: 500, modifiedAt: 5000 });

  it('never matches directories', () => {
    const dir = file({ name: 'Report', isDirectory: true });
    expect(matchesFileFilter(dir, { query: 'report' })).toBe(false);
    expect(matchesFileFilter(dir, {})).toBe(false);
  });

  it('matches query tokens case-insensitively and requires all tokens', () => {
    expect(matchesFileFilter(report, {})).toBe(true);
    expect(matchesFileFilter(report, { query: '  ' })).toBe(true);
    expect(matchesFileFilter(report, { query: 'quarterly pdf' })).toBe(true);
    expect(matchesFileFilter(report, { query: 'REPORT quarterly' })).toBe(true);
    expect(matchesFileFilter(report, { query: 'quarterly invoice' })).toBe(false);
  });

  it('matches normalized extensions', () => {
    expect(matchesFileFilter(report, { extensions: ['pdf'] })).toBe(true);
    expect(matchesFileFilter(report, { extensions: ['.PDF', 'docx'] })).toBe(true);
    expect(matchesFileFilter(report, { extensions: ['docx'] })).toBe(false);
    expect(matchesFileFilter(report, { extensions: [] })).toBe(true);
  });

  it('matches inclusive time and size ranges', () => {
    expect(matchesFileFilter(report, { timeRange: { from: 5000, to: 5000 } })).toBe(true);
    expect(matchesFileFilter(report, { timeRange: { from: 5001 } })).toBe(false);
    expect(matchesFileFilter(report, { timeRange: { to: 4999 } })).toBe(false);
    expect(matchesFileFilter(report, { sizeRange: { min: 500, max: 500 } })).toBe(true);
    expect(matchesFileFilter(report, { sizeRange: { min: 501 } })).toBe(false);
    expect(matchesFileFilter(report, { sizeRange: { max: 499 } })).toBe(false);
  });

  it('combines all filters', () => {
    const filter = { query: 'report', extensions: ['pdf'], timeRange: { from: 4000 }, sizeRange: { max: 1000 } };
    expect(matchesFileFilter(report, filter)).toBe(true);
    expect(matchesFileFilter(report, { ...filter, query: 'report annual' })).toBe(false);
  });
});

describe('sortFileMeta / sortFileResults', () => {
  const a = file({ name: 'alpha.txt', modifiedAt: 300, size: 10 });
  const b = file({ name: 'Beta.txt', modifiedAt: 200, size: 30 });
  const c = file({ name: 'beta.txt', modifiedAt: 200, size: 20 });
  const d = file({ name: 'delta.txt', modifiedAt: 100, size: 30 });

  it('sorts by modified desc by default with name tie-break and does not mutate input', () => {
    const input = [a, b, c, d];
    const sorted = sortFileMeta(input);
    expect(sorted.map((item) => item.name)).toEqual(['alpha.txt', 'Beta.txt', 'beta.txt', 'delta.txt']);
    expect(input.map((item) => item.name)).toEqual(['alpha.txt', 'Beta.txt', 'beta.txt', 'delta.txt']);
    expect(sortFileResults(input)[0]?.name).toBe('alpha.txt');
  });

  it('supports modified_asc, name_asc and size_desc', () => {
    expect(sortFileMeta([a, b, c, d], 'modified_asc').map((item) => item.name)).toEqual([
      'delta.txt',
      'Beta.txt',
      'beta.txt',
      'alpha.txt',
    ]);
    expect(sortFileMeta([b, a, d], 'name_asc').map((item) => item.name)).toEqual([
      'alpha.txt',
      'Beta.txt',
      'delta.txt',
    ]);
    expect(sortFileMeta([a, b, c, d], 'size_desc').map((item) => item.name)).toEqual([
      'Beta.txt',
      'delta.txt',
      'beta.txt',
      'alpha.txt',
    ]);
    expect(sortFileMeta([], 'name_asc')).toEqual([]);
  });
});

describe('text helpers', () => {
  it('truncateText handles boundaries and non-positive limits', () => {
    expect(truncateText('hello', 10)).toEqual({ text: 'hello', truncated: false });
    expect(truncateText('hello', 5)).toEqual({ text: 'hello', truncated: false });
    expect(truncateText('hello world', 5)).toEqual({ text: 'hello', truncated: true });
    expect(truncateText('hello', 0)).toEqual({ text: '', truncated: true });
    expect(truncateText('hello', -3)).toEqual({ text: '', truncated: true });
    expect(truncateText('', 0)).toEqual({ text: '', truncated: false });
  });

  function msg(role: ChatMessage['role'], content: string, id = `m-${role}`): ChatMessage {
    return { id, role, content, createdAt: 1 };
  }

  it('countMessageChars sums content lengths', () => {
    expect(countMessageChars([])).toBe(0);
    expect(countMessageChars([msg('user', 'abc'), msg('assistant', 'de')])).toBe(5);
  });

  it('truncateHistory keeps recent non-system messages without mutating input', () => {
    const messages = [
      msg('system', 'SYS'),
      msg('user', 'u1', '1'),
      msg('assistant', 'a1', '2'),
      msg('user', 'u2', '3'),
      msg('assistant', 'a2', '4'),
    ];
    const snapshot = messages.map((item) => ({ ...item }));
    const result = truncateHistory(messages, { maxCount: 2 });
    expect(result.map((item) => item.id)).toEqual(['3', '4']);
    expect(result.every((item) => item.role !== 'system')).toBe(true);
    expect(messages).toEqual(snapshot);

    expect(truncateHistory(messages, { maxCount: 0 })).toEqual([]);
    expect(truncateHistory([msg('system', 'only sys')])).toEqual([]);
    expect(truncateHistory([])).toEqual([]);
  });

  it('truncateHistory drops oldest messages until char budget fits', () => {
    const messages = [msg('user', '12345', '1'), msg('assistant', '12345', '2'), msg('user', '12345', '3')];
    const result = truncateHistory(messages, { maxCount: 10, maxChars: 11 });
    expect(result.map((item) => item.id)).toEqual(['2', '3']);
    expect(countMessageChars(result)).toBeLessThanOrEqual(11);
  });

  it('truncateHistory keeps the newest message and trims it when it alone exceeds budget', () => {
    const messages = [msg('user', 'old', '1'), msg('assistant', 'abcdefghij', '2')];
    const result = truncateHistory(messages, { maxChars: 4 });
    expect(result).toHaveLength(1);
    expect(result[0]?.id).toBe('2');
    expect(result[0]?.content).toBe('abcd');
    expect(messages[1]?.content).toBe('abcdefghij');
  });

  it('truncateHistory respects default count limit', () => {
    const many = Array.from({ length: 30 }, (_item, index) => msg('user', 'x', `m${index}`));
    const result = truncateHistory(many);
    expect(result).toHaveLength(20);
    expect(result[0]?.id).toBe('m10');
    expect(result[19]?.id).toBe('m29');
  });
});
