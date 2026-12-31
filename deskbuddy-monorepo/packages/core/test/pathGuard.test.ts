import { describe, expect, it } from 'vitest';
import {
  isAbsolutePath,
  isCaseInsensitivePath,
  isHiddenOrSystemPath,
  isPathInside,
  normalizePath,
  sanitizeFileName,
  validatePathAccess,
} from '../src';

describe('normalizePath', () => {
  it('normalizes windows, posix, unc paths and dot segments', () => {
    expect(normalizePath('')).toBe('');
    expect(normalizePath('C:\\Users\\Me\\Docs\\..\\File.txt')).toBe('C:/Users/Me/File.txt');
    expect(normalizePath('c:/')).toBe('C:/');
    expect(normalizePath('C:\\')).toBe('C:/');
    expect(normalizePath('C:\\a\\\\b\\.\\c')).toBe('C:/a/b/c');
    expect(normalizePath('/a//b/./c/../d/')).toBe('/a/b/d');
    expect(normalizePath('/')).toBe('/');
    expect(normalizePath('/../../etc/passwd')).toBe('/etc/passwd');
    expect(normalizePath('a/../../b')).toBe('../b');
    expect(normalizePath('a/b/..')).toBe('a');
    expect(normalizePath('./')).toBe('.');
    expect(normalizePath('//server/share/a/../b')).toBe('//server/share/b');
    expect(normalizePath('/home//user/./project/')).toBe('/home/user/project');
  });
});

describe('absolute & case detection', () => {
  it('detects absolute and windows-style paths', () => {
    expect(isAbsolutePath('/home/me')).toBe(true);
    expect(isAbsolutePath('\\server\\share')).toBe(true);
    expect(isAbsolutePath('C:/data')).toBe(true);
    expect(isAbsolutePath('c:data')).toBe(true);
    expect(isAbsolutePath('docs/a.txt')).toBe(false);
    expect(isAbsolutePath('')).toBe(false);
    expect(isCaseInsensitivePath('C:/Data')).toBe(true);
    expect(isCaseInsensitivePath('c:\\data')).toBe(true);
    expect(isCaseInsensitivePath('//server/share')).toBe(true);
    expect(isCaseInsensitivePath('\\\\server\\share')).toBe(true);
    expect(isCaseInsensitivePath('/home/me')).toBe(false);
    expect(isCaseInsensitivePath('')).toBe(false);
  });
});

describe('isPathInside', () => {
  it('uses segment-prefix comparison and is case-insensitive for drive paths', () => {
    expect(isPathInside('C:/data', 'C:/data')).toBe(true);
    expect(isPathInside('C:/data', 'C:/DATA/notes/a.txt')).toBe(true);
    expect(isPathInside('C:/data', 'C:\\Data\\sub\\..\\a.txt')).toBe(true);
    expect(isPathInside('C:/data', 'C:/data2/a.txt')).toBe(false);
    expect(isPathInside('C:/data', 'C:/data/../secret/a.txt')).toBe(false);
    expect(isPathInside('C:/data/', 'C:/data/a.txt')).toBe(true);
    expect(isPathInside('/home/me', '/home/me/docs/a.txt')).toBe(true);
    expect(isPathInside('/home/me', '/home/me2/a.txt')).toBe(false);
    expect(isPathInside('/home/me', '/home/ME/docs', { caseInsensitive: true })).toBe(true);
    expect(isPathInside('/home/me', '/home/ME/docs')).toBe(false);
    expect(isPathInside('C:/data', 'C:/DATA/a', { caseInsensitive: false })).toBe(false);
    expect(isPathInside('/', '/anything/here')).toBe(true);
    expect(isPathInside('C:/', 'C:/Users/me/a.txt')).toBe(true);
    expect(isPathInside('C:/', 'C:/')).toBe(true);
    expect(isPathInside('C:/', 'D:/Users/me/a.txt')).toBe(false);
    expect(isPathInside('C:\\', 'C:/Work/a.txt')).toBe(true);
    expect(isPathInside('', 'C:/data')).toBe(false);
  });
});

describe('isHiddenOrSystemPath', () => {
  it('detects dot segments and system directories', () => {
    expect(isHiddenOrSystemPath('C:/Users/me/.git/config')).toBe(true);
    expect(isHiddenOrSystemPath('C:/Users/me/project/.env')).toBe(true);
    expect(isHiddenOrSystemPath('C:/Users/me/AppData/Roaming/app/data.json')).toBe(true);
    expect(isHiddenOrSystemPath('C:/Windows/System32/drivers/etc/hosts')).toBe(true);
    expect(isHiddenOrSystemPath('C:/Program Files/App/data')).toBe(true);
    expect(isHiddenOrSystemPath('C:/$Recycle.Bin/S-1')).toBe(true);
    expect(isHiddenOrSystemPath('C:/Users/me/Documents/report.docx')).toBe(false);
    expect(isHiddenOrSystemPath('C:/data/node_modules/pkg/index.js')).toBe(false);
    expect(isHiddenOrSystemPath('C:/')).toBe(false);
    expect(isHiddenOrSystemPath('')).toBe(false);
  });
});

describe('validatePathAccess', () => {
  const roots = ['C:/Users/me/Documents', 'C:/Work'];

  it('rejects null bytes, empty, relative and unauthorized paths', () => {
    const nul = validatePathAccess('C:/Users/me/Documents/a\0b.txt', roots);
    expect(nul.allowed).toBe(false);
    expect(nul.reason).toBe('null_byte');
    const empty = validatePathAccess('   ', roots);
    expect(empty.allowed).toBe(false);
    expect(empty.reason).toBe('empty');
    const relative = validatePathAccess('Documents/a.txt', roots);
    expect(relative.allowed).toBe(false);
    expect(relative.reason).toBe('not_absolute');
    const outside = validatePathAccess('C:/Users/me/Desktop/a.txt', roots);
    expect(outside.allowed).toBe(false);
    expect(outside.reason).toBe('not_authorized');
    expect(validatePathAccess('C:/Users/me/Documents2/a.txt', roots).reason).toBe('not_authorized');
    expect(validatePathAccess('C:/Work/../secret/a.txt', roots).reason).toBe('not_authorized');
    expect(validatePathAccess('C:/Users/me/Documents/a.txt', []).reason).toBe('not_authorized');
  });

  it('allows paths within an authorized root and reports normalized path/root', () => {
    const ok = validatePathAccess('C:\\Users\\me\\Documents\\notes\\..\\report.docx', roots);
    expect(ok.allowed).toBe(true);
    expect(ok.reason).toBeUndefined();
    expect(ok.normalizedPath).toBe('C:/Users/me/Documents/report.docx');
    expect(ok.matchedRoot).toBe('C:/Users/me/Documents');

    const driveRootChild = validatePathAccess('C:/Users/me/Documents/a.txt', ['C:/']);
    expect(driveRootChild.allowed).toBe(true);
    expect(driveRootChild.matchedRoot).toBe('C:/');
    expect(validatePathAccess('C:/', ['C:/']).allowed).toBe(true);
    expect(validatePathAccess('C:/Windows/win.ini', ['C:/']).reason).toBe('hidden_or_system');
    expect(validatePathAccess('C:/Users/me/.secret/a.txt', ['C:/']).reason).toBe('hidden_or_system');
    expect(validatePathAccess('C:/Users/me/AppData/Roaming/x', ['C:/']).reason).toBe('hidden_or_system');
    expect(validatePathAccess('C:/PerfLogs/p.txt', ['C:/']).reason).toBe('hidden_or_system');
    expect(validatePathAccess('C:/pagefile.sys', ['C:/']).reason).toBe('hidden_or_system');
    expect(validatePathAccess('C:/Users/me/Documents and Settings/x', ['C:/']).reason).toBe('hidden_or_system');
    expect(validatePathAccess('C:/Users/me/ntuser.dat', ['C:/']).reason).toBe('hidden_or_system');
    expect(validatePathAccess('C:/Users/me/Documents/a.txt', ['C:/']).allowed).toBe(true);
    // 盘符根与更具体授权根并存时仍选择最深匹配根
    expect(validatePathAccess('C:/Work/proj/a.txt', ['C:/', 'C:/Work']).matchedRoot).toBe('C:/Work');

    const rootItself = validatePathAccess('C:/Work', roots);
    expect(rootItself.allowed).toBe(true);
    expect(rootItself.matchedRoot).toBe('C:/Work');

    const lowerCase = validatePathAccess('c:/work/sub/file.txt', roots);
    expect(lowerCase.allowed).toBe(true);
    expect(lowerCase.matchedRoot).toBe('C:/Work');

    const nested = validatePathAccess('C:/Work/proj/a.txt', ['C:/Work', 'C:/Work/proj']);
    expect(nested.allowed).toBe(true);
    expect(nested.matchedRoot).toBe('C:/Work/proj');
  });

  it('checks hidden/system names only in the suffix after the matched root', () => {
    const hidden = validatePathAccess('C:/Users/me/Documents/.secret/a.txt', roots);
    expect(hidden.allowed).toBe(false);
    expect(hidden.reason).toBe('hidden_or_system');
    expect(hidden.matchedRoot).toBe('C:/Users/me/Documents');

    const system = validatePathAccess('C:/Work/Windows/win.ini', roots);
    expect(system.allowed).toBe(false);
    expect(system.reason).toBe('hidden_or_system');

    const allowedHidden = validatePathAccess('C:/Users/me/Documents/.secret/a.txt', roots, { allowHidden: true });
    expect(allowedHidden.allowed).toBe(true);

    // 授权根自身位于 AppData 下：根与根内普通文件允许访问
    const appRoot = ['C:/Users/me/AppData/Roaming/DeskBuddy'];
    const inside = validatePathAccess('C:/Users/me/AppData/Roaming/DeskBuddy/data/a.json', appRoot);
    expect(inside.allowed).toBe(true);
    const root = validatePathAccess('C:/Users/me/AppData/Roaming/DeskBuddy', appRoot);
    expect(root.allowed).toBe(true);
    const hiddenInside = validatePathAccess('C:/Users/me/AppData/Roaming/DeskBuddy/.cache/a.json', appRoot);
    expect(hiddenInside.allowed).toBe(false);
    expect(hiddenInside.reason).toBe('hidden_or_system');
  });

  it('supports explicit case-sensitive option', () => {
    const rootsCs = ['C:/Data'];
    expect(validatePathAccess('c:/data/a.txt', rootsCs, { caseInsensitive: false }).allowed).toBe(false);
    expect(validatePathAccess('C:/Data/a.txt', rootsCs, { caseInsensitive: false }).allowed).toBe(true);
  });
});

describe('sanitizeFileName', () => {
  it('strips illegal and control characters, trailing dots and reserved names', () => {
    expect(sanitizeFileName('a<b>c:d"e/f\\g|h?i*j.txt')).toBe('abcdefghij.txt');
    expect(sanitizeFileName('  report...  ')).toBe('report');
    expect(sanitizeFileName('bad\u0007name.txt')).toBe('badname.txt');
    expect(sanitizeFileName('CON.txt')).toBe('_CON.txt');
    expect(sanitizeFileName('nul')).toBe('_nul');
    expect(sanitizeFileName('com1.log')).toBe('_com1.log');
    expect(sanitizeFileName('CONSOLE.txt')).toBe('CONSOLE.txt');
    expect(sanitizeFileName('   ')).toBe('untitled');
    expect(sanitizeFileName('???', '')).toBe('untitled');
    expect(sanitizeFileName('???', 'file')).toBe('file');
    const long = sanitizeFileName('a'.repeat(120));
    expect(long).toHaveLength(80);
    expect(sanitizeFileName('my notes.md')).toBe('my notes.md');
  });
});
