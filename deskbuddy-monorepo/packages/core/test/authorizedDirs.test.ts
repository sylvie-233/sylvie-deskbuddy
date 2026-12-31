import { describe, expect, it } from 'vitest';
import {
  authorizedDirKey,
  mergeAuthorizedDirs,
  pruneAuthorizedDirs,
  relativeAuthorizedSuffix,
} from '../src';

describe('authorizedDirKey', () => {
  it('normalizes slashes, drive letter case and trailing slashes', () => {
    expect(authorizedDirKey('c:\\Users\\me\\')).toBe('c:/users/me');
    expect(authorizedDirKey('C:/Users/ME')).toBe('c:/users/me');
    expect(authorizedDirKey('D:\\')).toBe('d:/');
    expect(authorizedDirKey('//Server/Share/Docs')).toBe('//server/share/docs');
    expect(authorizedDirKey('/home/me/')).toBe('/home/me');
    expect(authorizedDirKey(' /home/ME ')).toBe('/home/ME');
  });
});

describe('relativeAuthorizedSuffix', () => {
  it('computes suffixes for drive roots, nested dirs and UNC case-insensitively', () => {
    expect(relativeAuthorizedSuffix('C:/', 'C:/Users/me/AppData')).toBe('users/me/appdata');
    expect(relativeAuthorizedSuffix('C:\\Users\\Me', 'c:/users/me/docs')).toBe('docs');
    expect(relativeAuthorizedSuffix('C:/Users/Me', 'c:/users/me')).toBe('');
    expect(relativeAuthorizedSuffix('//Server/Share', '//server/share/AppData')).toBe('appdata');
    expect(relativeAuthorizedSuffix('/home/me', '/home/me/docs')).toBe('docs');
    expect(relativeAuthorizedSuffix('/', '/home/me')).toBe('home/me');
  });
});

describe('pruneAuthorizedDirs', () => {
  it('dedupes by normalized key and trims blank entries', () => {
    expect(pruneAuthorizedDirs([' C:\\ ', 'c:/', 'D:\\', '', '   '])).toEqual(['C:\\', 'D:\\']);
  });

  it('removes nested directories covered by a broader root but keeps siblings', () => {
    expect(
      pruneAuthorizedDirs(['C:/Work/me', 'C:/Work', 'D:/Work', 'D:/Work/sales', 'C:/Work2']),
    ).toEqual(['C:/Work', 'D:/Work', 'C:/Work2']);
    expect(pruneAuthorizedDirs(['C:/', 'C:/Users/me'])).toEqual(['C:/']);
    expect(pruneAuthorizedDirs(['C:/data', 'C:/data2'])).toEqual(['C:/data', 'C:/data2']);
    // 授权 C:\ 根后，根下所有普通目录（含 C:/data2）均被视为已覆盖
    expect(pruneAuthorizedDirs(['C:/', 'C:/data2'])).toEqual(['C:/']);
  });

  it('preserves hidden/system special-case roots in both orders', () => {
    expect(
      pruneAuthorizedDirs([
        'C:/Users/me/AppData/Local/MyApp',
        'C:/Users/me/.ssh',
        'C:/Windows/Temp/MyTool',
        'C:/',
      ]),
    ).toEqual([
      'C:/Users/me/AppData/Local/MyApp',
      'C:/Users/me/.ssh',
      'C:/Windows/Temp/MyTool',
      'C:/',
    ]);
    expect(
      pruneAuthorizedDirs([
        'C:/',
        'C:/Users/me/AppData/Local/MyApp',
        'C:/Users/me/Documents',
      ]),
    ).toEqual(['C:/', 'C:/Users/me/AppData/Local/MyApp']);
  });

  it('keeps non-absolute or malformed legacy entries untouched', () => {
    expect(pruneAuthorizedDirs(['relative/dir', 'C:/', 'C:/Users/me'])).toEqual([
      'relative/dir',
      'C:/',
    ]);
  });

  it('handles POSIX containment without case folding', () => {
    expect(pruneAuthorizedDirs(['/home/me/docs', '/home/me'])).toEqual(['/home/me']);
    expect(pruneAuthorizedDirs(['/home/me', '/home/ME'])).toEqual(['/home/me', '/home/ME']);
  });
});

describe('mergeAuthorizedDirs', () => {
  it('adds broad roots and supersedes nested normal roots', () => {
    expect(mergeAuthorizedDirs(['C:/Docs'], ['C:\\', 'D:\\'])).toEqual({
      dirs: ['C:\\', 'D:\\'],
      added: ['C:\\', 'D:\\'],
    });
    expect(mergeAuthorizedDirs(['D:/Work', 'C:/Docs'], ['C:/Docs/Sub'])).toEqual({
      dirs: ['D:/Work', 'C:/Docs'],
      added: [],
    });
    expect(mergeAuthorizedDirs(['/home/me/docs'], ['/home/me'])).toEqual({
      dirs: ['/home/me'],
      added: ['/home/me'],
    });
  });

  it('is idempotent and reports no additions for covered candidates', () => {
    const first = mergeAuthorizedDirs([], ['C:\\', 'D:\\']);
    expect(first).toEqual({ dirs: ['C:\\', 'D:\\'], added: ['C:\\', 'D:\\'] });
    const second = mergeAuthorizedDirs(first.dirs, ['C:\\', 'D:\\']);
    expect(second).toEqual({ dirs: ['C:\\', 'D:\\'], added: [] });
    expect(mergeAuthorizedDirs([], ['C:\\', 'c:/', 'D:\\', '  '])).toEqual({
      dirs: ['C:\\', 'D:\\'],
      added: ['C:\\', 'D:\\'],
    });
  });

  it('preserves hidden special-case roots when merging a broad root and when adding a special root', () => {
    expect(
      mergeAuthorizedDirs(
        ['C:/Users/me/AppData/Local/MyApp', 'C:/Docs'],
        ['C:/'],
      ),
    ).toEqual({
      dirs: ['C:/Users/me/AppData/Local/MyApp', 'C:/'],
      added: ['C:/'],
    });
    // 先有一键放开的 C:\，之后手动追加 AppData 下的特例根必须真正生效
    expect(
      mergeAuthorizedDirs(['C:\\'], ['C:\\Users\\me\\AppData\\Roaming\\MyApp']),
    ).toEqual({
      dirs: ['C:\\', 'C:\\Users\\me\\AppData\\Roaming\\MyApp'],
      added: ['C:\\Users\\me\\AppData\\Roaming\\MyApp'],
    });
    // 已有更深特例根时，重复添加同一特例根不再重复添加
    expect(
      mergeAuthorizedDirs(
        ['C:\\', 'C:\\Users\\me\\AppData\\Roaming\\MyApp'],
        ['C:\\Users\\me\\AppData\\Roaming\\MyApp'],
      ),
    ).toEqual({
      dirs: ['C:\\', 'C:\\Users\\me\\AppData\\Roaming\\MyApp'],
      added: [],
    });
  });

  it('cleans redundant existing entries even when no new candidate is added', () => {
    const result = mergeAuthorizedDirs(['C:/', 'C:/Users/me', 'D:/'], ['C:/']);
    expect(result).toEqual({ dirs: ['C:/', 'D:/'], added: [] });
  });
});
