import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseDocument } from '../src/index';
import { extractDocxText, extractDocxTitle } from '../src/parsers/docxParser';
import {
  buildDocx,
  buildZip,
  createTempDir,
  expectParseError,
  removeTempDir,
  writeBytesFixture,
} from './helpers';

const DOCUMENT_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Hello &amp; &lt;DeskBuddy&gt; &#20013;&#x6587; &quot;quoted&quot; &apos;apos&apos;</w:t></w:r></w:p>
    <w:p><w:r><w:t>第一段</w:t></w:r><w:r><w:t xml:space="preserve"> 保留空格</w:t></w:r><w:tab/><w:r><w:t>Tab后</w:t></w:r><w:br/><w:r><w:t>换行后</w:t></w:r></w:p>
    <w:p/>
    <w:p><w:r><w:t>Third</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>姓名</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>年龄</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>张三</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>18</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p><w:r><w:t>End</w:t></w:r></w:p>
  </w:body>
</w:document>`;

const CORE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>DeskBuddy &amp; 测试标题</dc:title>
</cp:coreProperties>`;

describe('DOCX 解析', () => {
  let tempDir: string;

  beforeAll(async () => {
    tempDir = await createTempDir();
  });

  afterAll(async () => {
    await removeTempDir(tempDir);
  });

  it('从 document.xml 提取段落、实体、制表符/换行与表格', async () => {
    const filePath = await writeBytesFixture(
      tempDir,
      'report.docx',
      buildDocx(DOCUMENT_XML, CORE_XML),
    );
    const result = await parseDocument(filePath);

    const expected = [
      'Hello & <DeskBuddy> 中文 "quoted" \'apos\'',
      '第一段 保留空格\tTab后',
      '换行后',
      '',
      'Third',
      '姓名\t年龄',
      '张三\t18',
      'End',
    ].join('\n');

    expect(result.fileName).toBe('report.docx');
    expect(result.extension).toBe('docx');
    expect(result.unsupported).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.text).toBe(expected);
    expect(result.text).not.toContain('<w:');
    expect(result.text).not.toContain('&amp;');
    expect(result.metadata.format).toBe('docx');
    expect(result.metadata.title).toBe('DeskBuddy & 测试标题');
    expect(result.metadata.paragraphCount).toBe(9);
    expect(typeof result.metadata.wordCount).toBe('number');
    expect(result.metadata.wordCount as number).toBeGreaterThan(0);
    expect(result.metadata.charCount).toBe(expected.length);
    expect(result.metadata.originalCharCount).toBe(expected.length);
  });

  it('缺少 docProps/core.xml 时不设置 title', async () => {
    const filePath = await writeBytesFixture(tempDir, 'no-title.docx', buildDocx(DOCUMENT_XML));
    const result = await parseDocument(filePath);
    expect(result.metadata.title).toBeUndefined();
    expect('title' in result.metadata).toBe(false);
    expect(result.text.length).toBeGreaterThan(0);
  });

  it('extractDocxText 折叠过多空行，extractDocxTitle 处理空标题', () => {
    const xml =
      '<w:document><w:body><w:p><w:r><w:t>A</w:t></w:r></w:p><w:p/><w:p/><w:p/><w:p><w:r><w:t>B</w:t></w:r></w:p></w:body></w:document>';
    const parsed = extractDocxText(xml);
    expect(parsed.text).toBe('A\n\nB');
    expect(parsed.paragraphCount).toBe(5);

    expect(extractDocxTitle(undefined)).toBeUndefined();
    expect(extractDocxTitle('<cp:coreProperties><dc:title>  </dc:title></cp:coreProperties>')).toBeUndefined();
    expect(extractDocxTitle('<cp:coreProperties><dc:title>A &amp; B</dc:title></cp:coreProperties>')).toBe('A & B');
  });

  it('按 maxChars 截断并保留截断前长度', async () => {
    const xml =
      '<w:document><w:body><w:p><w:r><w:t>HelloWorldLongText</w:t></w:r></w:p></w:body></w:document>';
    const filePath = await writeBytesFixture(tempDir, 'short.docx', buildDocx(xml));
    const result = await parseDocument(filePath, { maxChars: 5 });

    expect(result.text).toBe('Hello');
    expect(result.truncated).toBe(true);
    expect(result.metadata.charCount).toBe(5);
    expect(result.metadata.originalCharCount).toBe('HelloWorldLongText'.length);
    expect(result.metadata.paragraphCount).toBe(1);
  });

  it('大写 .DOCX 扩展名同样可解析', async () => {
    const xml = '<w:document><w:body><w:p><w:r><w:t>Upper</w:t></w:r></w:p></w:body></w:document>';
    const filePath = await writeBytesFixture(tempDir, 'UPPER.DOCX', buildDocx(xml));
    const result = await parseDocument(filePath);
    expect(result.extension).toBe('docx');
    expect(result.text).toBe('Upper');
  });

  it('损坏的 DOCX（非 ZIP）抛出 DOC_PARSE_FAILED', async () => {
    const filePath = await writeBytesFixture(tempDir, 'broken.docx', new TextEncoder().encode('not a zip file'));
    await expectParseError(parseDocument(filePath), {
      code: 'DOC_PARSE_FAILED',
      message: 'DOCX 解析失败',
    });
  });

  it('空文件抛出 DOC_PARSE_FAILED', async () => {
    const filePath = await writeBytesFixture(tempDir, 'empty.docx', new Uint8Array(0));
    await expectParseError(parseDocument(filePath), {
      code: 'DOC_PARSE_FAILED',
      message: 'DOCX 解析失败',
    });
  });

  it('缺少 word/document.xml 抛出 DOC_PARSE_FAILED', async () => {
    const bytes = buildZip({ 'docProps/core.xml': '<cp:coreProperties/>' });
    const filePath = await writeBytesFixture(tempDir, 'no-document.docx', bytes);
    await expectParseError(parseDocument(filePath), {
      code: 'DOC_PARSE_FAILED',
      message: 'word/document.xml',
    });
  });

  it('文档正文为空时抛出 DOC_PARSE_FAILED', async () => {
    const emptyBody = await writeBytesFixture(
      tempDir,
      'empty-body.docx',
      buildDocx('<w:document xmlns:w="x"><w:body><w:p/></w:body></w:document>'),
    );
    await expectParseError(parseDocument(emptyBody), {
      code: 'DOC_PARSE_FAILED',
      message: '未提取到文本',
    });

    const emptyDocument = await writeBytesFixture(
      tempDir,
      'empty-document.docx',
      buildDocx('<w:document xmlns:w="x"><w:body></w:body></w:document>'),
    );
    await expectParseError(parseDocument(emptyDocument), {
      code: 'DOC_PARSE_FAILED',
      message: '正文为空',
    });

    const commentedOut = await writeBytesFixture(
      tempDir,
      'comment-only.docx',
      buildDocx('<w:document xmlns:w="x"><w:body><!-- <w:t>hidden</w:t> --></w:body></w:document>'),
    );
    await expectParseError(parseDocument(commentedOut), {
      code: 'DOC_PARSE_FAILED',
      message: '未提取到文本',
    });
  });
});
