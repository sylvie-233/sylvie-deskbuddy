import { describe, expect, it } from 'vitest';
import { listQuickAuthorizeDirs } from '../src/main/quickAuthorize';

describe('listQuickAuthorizeDirs', () => {
  it('enumerates existing Windows drive roots from C to Z in order', () => {
    const existing = new Set(['C:\\', 'D:\\', 'F:\\']);
    const dirs = listQuickAuthorizeDirs({
      platform: 'win32',
      exists: (candidate) => existing.has(candidate),
    });
    expect(dirs).toEqual(['C:\\', 'D:\\', 'F:\\']);
  });

  it('skips A/B floppy drives and tolerates probe failures', () => {
    const probed: string[] = [];
    const dirs = listQuickAuthorizeDirs({
      platform: 'win32',
      exists: (candidate) => {
        probed.push(candidate);
        if (candidate === 'D:\\') throw new Error('device not ready');
        return candidate === 'C:\\' || candidate === 'E:\\';
      },
    });
    expect(dirs).toEqual(['C:\\', 'E:\\']);
    expect(probed[0]).toBe('C:\\');
    expect(probed).not.toContain('A:\\');
    expect(probed).not.toContain('B:\\');
  });

  it('returns the user home directory on non-Windows platforms', () => {
    expect(listQuickAuthorizeDirs({ platform: 'darwin', homeDir: '/Users/sylvie' })).toEqual([
      '/Users/sylvie',
    ]);
    expect(listQuickAuthorizeDirs({ platform: 'linux', homeDir: '  ' })).toEqual([]);
  });

  it('keeps a redirected home outside enumerated drives and prunes a home inside them', () => {
    const existing = new Set(['C:\\', 'C:\\Users\\sylvie', '\\\\server\\share\\sylvie']);
    expect(
      listQuickAuthorizeDirs({
        platform: 'win32',
        homeDir: 'C:\\Users\\sylvie',
        exists: (candidate) => existing.has(candidate),
      }),
    ).toEqual(['C:\\']);
    expect(
      listQuickAuthorizeDirs({
        platform: 'win32',
        homeDir: '\\\\server\\share\\sylvie',
        exists: (candidate) => existing.has(candidate),
      }),
    ).toEqual(['C:\\', '\\\\server\\share\\sylvie']);
  });
});
