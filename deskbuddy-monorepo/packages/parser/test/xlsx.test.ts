import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseDocument } from '../src/index';
import { columnIndexFromRef, resolveSheetTarget } from '../src/parsers/xlsxParser';
import {
  buildXlsx,
  buildZip,
  createTempDir,
  expectParseError,
  removeTempDir,
  writeBytesFixture,
} from './helpers';

const WORKBOOK_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="销售&amp;统计" sheetId="1" r:id="rId1"/>
    <sheet name="Sheet2" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

const RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;

const SHARED_STRINGS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="4" uniqueCount="4">
  <si><t>姓名</t></si>
  <si><r><t>张</t></r><r><t>三</t></r></si>
  <si><t xml:space="preserve">a &amp; b</t></si>
  <si><rPh sb="0" eb="1"><t>ふりがな</t></rPh><t>漢字</t></si>
</sst>`;

const SHEET1_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="b"><v>1</v></c><c r="D1" t="s"><v>1</v></c><c r="E1"/></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>李四</t></is></c><c r="B2"><v>42</v></c><c r="C2" t="b"><v>0</v></c><c r="D2" t="s"><v>2</v></c></row>
    <row r="3"><c r="A3" t="str"><f>CONCAT("A","B")</f><v>公式&amp;结果</v></c><c r="B3" t="s"><v>99</v></c></row>
    <row r="4"><c r="B4" t="inlineStr"><is><r><t>富</t></r><r><t>文本</t></r></is></c></row>
    <row r="5"/>
  </sheetData>
</worksheet>`;

const SHEET2_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>名称</t></is></c><c r="B1" t="inlineStr"><is><t>值</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>多行
值</t></is></c><c r="B2" t="d"><v>2026-01-01</v></c></row>
  </sheetData>
</worksheet>`;

const EXPECTED_TEXT = [
  '# Sheet: 销售&统计',
  '姓名\t\tTRUE\t张三',
  '李四\t42\tFALSE\ta & b',
  '公式&结果',
  '\t富文本',
  '',
  '# Sheet: Sheet2',
  '名称\t值',
  '多行 值\t2026-01-01',
].join('\n');

describe('XLSX 解析', () => {
  let tempDir: string;

  beforeAll(async () => {
    tempDir = await createTempDir();
  });

  afterAll(async () => {
    await removeTempDir(tempDir);
  });

  it('解析工作表、共享字符串（含富文本）、内联字符串、布尔、公式与列空缺', async () => {
    const bytes = buildXlsx({
      workbookXml: WORKBOOK_XML,
      relsXml: RELS_XML,
      sharedStringsXml: SHARED_STRINGS_XML,
      sheets: {
        'xl/worksheets/sheet1.xml': SHEET1_XML,
        'xl/worksheets/sheet2.xml': SHEET2_XML,
      },
    });
    const filePath = await writeBytesFixture(tempDir, 'sales.xlsx', bytes);
    const result = await parseDocument(filePath);

    expect(result.fileName).toBe('sales.xlsx');
    expect(result.extension).toBe('xlsx');
    expect(result.unsupported).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.text).toBe(EXPECTED_TEXT);
    expect(result.metadata.format).toBe('xlsx');
    expect(result.metadata.sheetCount).toBe(2);
    expect(result.metadata.sheets).toEqual([
      { name: '销售&统计', rowCount: 4, columnCount: 4 },
      { name: 'Sheet2', rowCount: 2, columnCount: 2 },
    ]);
    expect(result.metadata.charCount).toBe(EXPECTED_TEXT.length);
    expect(result.metadata.originalCharCount).toBe(EXPECTED_TEXT.length);
  });

  it('缺少 sharedStrings.xml 时优雅降级（共享字符串单元格为空）', async () => {
    const bytes = buildXlsx({
      workbookXml:
        '<workbook><sheets><sheet name="Only" sheetId="1" r:id="rId1"/></sheets></workbook>',
      relsXml:
        '<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      sheets: {
        'xl/worksheets/sheet1.xml':
          '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>inline</t></is></c></row></sheetData></worksheet>',
      },
    });
    const filePath = await writeBytesFixture(tempDir, 'no-shared.xlsx', bytes);
    const result = await parseDocument(filePath);

    expect(result.text).toBe('# Sheet: Only\n\tinline');
    expect(result.metadata.sheets).toEqual([{ name: 'Only', rowCount: 1, columnCount: 2 }]);
  });

  it('缺少 rels 时按工作表序号回退，单元格缺少引用时按顺序排列', async () => {
    const bytes = buildXlsx({
      workbookXml:
        '<workbook><sheets><sheet name="Fallback" sheetId="1" r:id="rId1"/></sheets></workbook>',
      sheets: {
        'xl/worksheets/sheet1.xml':
          '<worksheet><sheetData><row><c><v>1</v></c><c><v>2</v></c></row></sheetData></worksheet>',
      },
    });
    const filePath = await writeBytesFixture(tempDir, 'fallback.xlsx', bytes);
    const result = await parseDocument(filePath);

    expect(result.text).toBe('# Sheet: Fallback\n1\t2');
    expect(result.metadata.sheets).toEqual([{ name: 'Fallback', rowCount: 1, columnCount: 2 }]);
  });

  it('关系 Target 使用绝对路径 /xl/worksheets/... 时也能定位工作表', async () => {
    const bytes = buildXlsx({
      workbookXml:
        '<workbook><sheets><sheet name="Abs" sheetId="1" r:id="rId1"/></sheets></workbook>',
      relsXml:
        '<Relationships><Relationship Id="rId1" Type="worksheet" Target="/xl/worksheets/sheet1.xml"/></Relationships>',
      sheets: {
        'xl/worksheets/sheet1.xml':
          '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>ok</t></is></c></row></sheetData></worksheet>',
      },
    });
    const filePath = await writeBytesFixture(tempDir, 'absolute-target.xlsx', bytes);
    const result = await parseDocument(filePath);
    expect(result.text).toBe('# Sheet: Abs\nok');
  });

  it('单元格引用/关系路径辅助函数', () => {
    expect(columnIndexFromRef('A1')).toBe(0);
    expect(columnIndexFromRef('Z9')).toBe(25);
    expect(columnIndexFromRef('AA10')).toBe(26);
    expect(columnIndexFromRef('XFD1')).toBe(16383);
    expect(columnIndexFromRef('bad')).toBeNull();
    expect(columnIndexFromRef('ZZZZ1')).toBeNull();

    expect(resolveSheetTarget('worksheets/sheet1.xml')).toBe('xl/worksheets/sheet1.xml');
    expect(resolveSheetTarget('worksheets\\sheet1.xml')).toBe('xl/worksheets/sheet1.xml');
    expect(resolveSheetTarget('/xl/worksheets/sheet1.xml')).toBe('xl/worksheets/sheet1.xml');
    expect(resolveSheetTarget('xl/worksheets/sheet1.xml')).toBe('xl/worksheets/sheet1.xml');
  });

  it('按 maxChars 截断并保留格式特定元数据', async () => {
    const bytes = buildXlsx({
      workbookXml: '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      relsXml:
        '<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      sheets: {
        'xl/worksheets/sheet1.xml':
          '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>abcdefghij</t></is></c><c r="B1"><v>123</v></c></row></sheetData></worksheet>',
      },
    });
    const filePath = await writeBytesFixture(tempDir, 'truncate.xlsx', bytes);
    const fullText = '# Sheet: S\nabcdefghij\t123';
    const result = await parseDocument(filePath, { maxChars: 15 });

    expect(result.text).toBe(fullText.slice(0, 15));
    expect(result.truncated).toBe(true);
    expect(result.metadata.charCount).toBe(15);
    expect(result.metadata.originalCharCount).toBe(fullText.length);
    expect(result.metadata.sheets).toEqual([{ name: 'S', rowCount: 1, columnCount: 2 }]);
  });

  it('大写 .XLSX 扩展名同样可解析', async () => {
    const bytes = buildXlsx({
      workbookXml: '<workbook><sheets><sheet name="Upper" sheetId="1" r:id="rId1"/></sheets></workbook>',
      relsXml:
        '<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      sheets: {
        'xl/worksheets/sheet1.xml':
          '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>v</t></is></c></row></sheetData></worksheet>',
      },
    });
    const filePath = await writeBytesFixture(tempDir, 'UPPER.XLSX', bytes);
    const result = await parseDocument(filePath, { maxChars: 20000 });
    expect(result.extension).toBe('xlsx');
    expect(result.text).toBe('# Sheet: Upper\nv');
  });

  it('损坏的 XLSX（非 ZIP）抛出 DOC_PARSE_FAILED', async () => {
    const filePath = await writeBytesFixture(tempDir, 'broken.xlsx', new TextEncoder().encode('PK broken'));
    await expectParseError(parseDocument(filePath), {
      code: 'DOC_PARSE_FAILED',
      message: 'XLSX 解析失败',
    });
  });

  it('空文件抛出 DOC_PARSE_FAILED', async () => {
    const filePath = await writeBytesFixture(tempDir, 'empty.xlsx', new Uint8Array(0));
    await expectParseError(parseDocument(filePath), {
      code: 'DOC_PARSE_FAILED',
      message: 'XLSX 解析失败',
    });
  });

  it('缺少 workbook.xml 抛出 DOC_PARSE_FAILED', async () => {
    const bytes = buildZip({ 'xl/worksheets/sheet1.xml': '<worksheet/>' });
    const filePath = await writeBytesFixture(tempDir, 'no-workbook.xlsx', bytes);
    await expectParseError(parseDocument(filePath), {
      code: 'DOC_PARSE_FAILED',
      message: 'workbook.xml',
    });
  });

  it('workbook 中没有任何工作表抛出 DOC_PARSE_FAILED', async () => {
    const bytes = buildXlsx({
      workbookXml: '<workbook><sheets/></workbook>',
      sheets: {},
    });
    const filePath = await writeBytesFixture(tempDir, 'no-sheets.xlsx', bytes);
    await expectParseError(parseDocument(filePath), {
      code: 'DOC_PARSE_FAILED',
      message: '未找到工作表',
    });
  });

  it('有工作表定义但找不到任何工作表内容时抛出 DOC_PARSE_FAILED', async () => {
    const bytes = buildXlsx({
      workbookXml: '<workbook><sheets><sheet name="Ghost" sheetId="1" r:id="rId1"/></sheets></workbook>',
      sheets: {},
    });
    const filePath = await writeBytesFixture(tempDir, 'ghost-sheet.xlsx', bytes);
    await expectParseError(parseDocument(filePath), {
      code: 'DOC_PARSE_FAILED',
      message: '未找到工作表内容',
    });
  });
});
