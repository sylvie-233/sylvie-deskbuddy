import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseDocument } from '../src/index';
import { parseCsvRows } from '../src/parsers/csvParser';
import { createTempDir, removeTempDir, writeTextFixture } from './helpers';

describe('CSV 解析', () => {
  let tempDir: string;

  beforeAll(async () => {
    tempDir = await createTempDir();
  });

  afterAll(async () => {
    await removeTempDir(tempDir);
  });

  it('parseCsvRows 处理引号字段、转义引号、逗号/制表符/换行与 CRLF，并跳过空行', () => {
    const source = 'a,b,c\r\n"x, y","tab\there","line1\r\nline2"\r\n\r\n"he said ""hi""","",plain\r\n';
    expect(parseCsvRows(source)).toEqual([
      ['a', 'b', 'c'],
      ['x, y', 'tab\there', 'line1\r\nline2'],
      ['he said "hi"', '', 'plain'],
    ]);
  });

  it('parseCsvRows 容错未闭合引号，保留剩余内容为同一字段', () => {
    expect(parseCsvRows('a,"unclosed\nstill')).toEqual([['a', 'unclosed\nstill']]);
    expect(parseCsvRows('a\tb,c')).toEqual([['a\tb', 'c']]);
  });

  it('解析 CSV：BOM、CRLF、中文、引号内逗号与换行、转义引号', async () => {
    const content =
      '\uFEFF姓名,备注,城市\r\n"张三","你好, 世界","北京"\r\n"李四","他说""欢迎""\r\n第二行","上海"\r\n';
    const filePath = await writeTextFixture(tempDir, 'people.csv', content);
    const result = await parseDocument(filePath);

    expect(result.fileName).toBe('people.csv');
    expect(result.extension).toBe('csv');
    expect(result.unsupported).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.metadata.format).toBe('csv');
    expect(result.metadata.encoding).toBe('utf-8');
    expect(result.metadata.headers).toEqual(['姓名', '备注', '城市']);
    expect(result.metadata.rowCount).toBe(2);
    expect(result.metadata.columnCount).toBe(3);
    expect(result.text).toBe(
      ['姓名\t备注\t城市', '张三\t你好, 世界\t北京', '李四\t他说"欢迎" 第二行\t上海'].join('\n'),
    );
    expect(result.metadata.charCount).toBe(result.text.length);
    expect(result.metadata.originalCharCount).toBe(result.text.length);
  });

  it('列数不齐时按最大列数补齐，裁剪每行尾部空列', async () => {
    const content = 'a,b,c\n1,2,\n3,4,5,6\n';
    const filePath = await writeTextFixture(tempDir, 'ragged.csv', content);
    const result = await parseDocument(filePath);

    expect(result.metadata.headers).toEqual(['a', 'b', 'c']);
    expect(result.metadata.rowCount).toBe(2);
    expect(result.metadata.columnCount).toBe(4);
    expect(result.text).toBe(['a\tb\tc', '1\t2', '3\t4\t5\t6'].join('\n'));
  });

  it('空 CSV 返回空文本与零计数元数据', async () => {
    const filePath = await writeTextFixture(tempDir, 'empty.csv', '');
    const result = await parseDocument(filePath);
    expect(result.text).toBe('');
    expect(result.truncated).toBe(false);
    expect(result.metadata.format).toBe('csv');
    expect(result.metadata.rowCount).toBe(0);
    expect(result.metadata.columnCount).toBe(0);
    expect(result.metadata.headers).toEqual([]);
    expect(result.metadata.charCount).toBe(0);
    expect(result.metadata.originalCharCount).toBe(0);

    const blankPath = await writeTextFixture(tempDir, 'blank.csv', '\r\n\n');
    const blank = await parseDocument(blankPath);
    expect(blank.text).toBe('');
    expect(blank.metadata.rowCount).toBe(0);
  });

  it('CSV 输出受 maxChars 截断并保留截断前字符数', async () => {
    const filePath = await writeTextFixture(tempDir, 'truncate.csv', 'name,value\nalpha,1\nbeta,2\n');
    const fullText = 'name\tvalue\nalpha\t1\nbeta\t2';
    const result = await parseDocument(filePath, { maxChars: 8 });

    expect(result.text).toBe(fullText.slice(0, 8));
    expect(result.truncated).toBe(true);
    expect(result.metadata.charCount).toBe(8);
    expect(result.metadata.originalCharCount).toBe(fullText.length);
    // 格式特定计数基于完整表格，不受文本截断影响
    expect(result.metadata.rowCount).toBe(2);
    expect(result.metadata.columnCount).toBe(2);
  });

  it('大写 .CSV 扩展名同样可解析', async () => {
    const filePath = await writeTextFixture(tempDir, 'DATA.CSV', 'k,v\nA,1');
    const result = await parseDocument(filePath);
    expect(result.extension).toBe('csv');
    expect(result.text).toBe('k\tv\nA\t1');
  });
});
