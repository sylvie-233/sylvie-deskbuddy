/** 默认返回文本上限（对应技术规范「v1 单请求正文上限 20000 字符」） */
export const DEFAULT_MAX_CHARS = 20_000;

/** 单个输入文件大小上限：5MB，超出直接判定「文件过大」 */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** 解析阶段安全上限：防止压缩包炸弹/超大表格一次性撑爆内存 */
export const MAX_EXTRACTED_CHARS = 2_000_000;

/** 压缩包内单个 XML 条目的解压后大小上限 */
export const MAX_XML_ENTRY_BYTES = 64 * 1024 * 1024;

/** 压缩包内需要读取的条目解压后总大小上限 */
export const MAX_UNZIPPED_TOTAL_BYTES = 128 * 1024 * 1024;

/** Excel 工作表最大列数（XFD 列） */
export const MAX_EXCEL_COLUMNS = 16_384;

/** 当前实际支持解析的扩展名（P0 + P1），不含 P2 预留的 pptx */
export const SUPPORTED_EXTENSIONS: readonly string[] = Object.freeze([
  'txt',
  'md',
  'markdown',
  'pdf',
  'docx',
  'xlsx',
  'csv',
]);

/** P2 预留的 pptx 扩展名：可识别但不支持解析 */
export const PPTX_RESERVED: readonly string[] = Object.freeze(['pptx']);

/** 解析 pptx 时给出的明确提示 */
export const PPTX_UNSUPPORTED_MESSAGE = 'PPTX 暂不支持，将在后续版本开放';
