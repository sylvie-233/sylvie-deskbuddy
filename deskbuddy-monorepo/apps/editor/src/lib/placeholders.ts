import {
  ALLOWED_PLACEHOLDERS,
  PLACEHOLDER_DESCRIPTIONS,
  PLACEHOLDER_PATTERN,
  type AllowedPlaceholder,
} from './constants';

export interface PlaceholderDoc {
  name: string;
  description: string;
}

/** 台词模板可用占位符说明（供 UI 展示与占位校验共用） */
export const PLACEHOLDER_DOCS: PlaceholderDoc[] = ALLOWED_PLACEHOLDERS.map((name) => ({
  name,
  description: PLACEHOLDER_DESCRIPTIONS[name],
}));

const ALLOWED_SET: ReadonlySet<string> = new Set<string>(ALLOWED_PLACEHOLDERS);

function createPlaceholderRegex(): RegExp {
  return new RegExp(PLACEHOLDER_PATTERN.source, 'g');
}

function isAllowedPlaceholder(name: string): name is AllowedPlaceholder {
  return ALLOWED_SET.has(name);
}

/** 按出现顺序提取文本中所有占位符名（去重） */
export function extractPlaceholders(text: string): string[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  const regex = createPlaceholderRegex();
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const name = match[1];
    if (typeof name === 'string' && !seen.has(name)) {
      seen.add(name);
      result.push(name);
    }
  }
  return result;
}

export interface PlaceholderValidation {
  /** 合法的已定义占位符（按出现顺序去重） */
  valid: string[];
  /** 未定义的占位符（按出现顺序去重） */
  unknown: string[];
  /** 允许存在未使用的预定义占位符 */
  unusedOk: true;
}

/** 校验文本中的占位符是否均为允许的变量 */
export function validatePlaceholders(text: string): PlaceholderValidation {
  const valid: string[] = [];
  const unknown: string[] = [];
  for (const name of extractPlaceholders(text)) {
    if (isAllowedPlaceholder(name)) valid.push(name);
    else unknown.push(name);
  }
  return { valid, unknown, unusedOk: true };
}

/**
 * 渲染台词模板（与 core lineBank.renderLineTemplate 口径一致）：
 * - 任意 `{identifier}` 占位符：vars 中存在且有值则替换为字符串（数字转字符串）；
 * - 缺值 / undefined / null：使用 fallback ?? ''（core 无 fallback 时为空串），不保留字面量；
 * - 非法占位符由校验器报错（未知占位符为 error），渲染阶段不再静默保留 `{xxx}`；
 * - 非字符串输入返回空串。
 */
export function renderLineTemplate(
  text: string,
  vars: Record<string, string | number | undefined>,
  fallback?: string,
): string {
  if (typeof text !== 'string') return '';
  const replacement = fallback ?? '';
  return text.replace(createPlaceholderRegex(), (_match: string, rawName: string) => {
    const hasValue =
      vars !== null && typeof vars === 'object' && Object.prototype.hasOwnProperty.call(vars, rawName);
    if (!hasValue) {
      return replacement;
    }
    const value = vars[rawName];
    if (value === undefined || (value as unknown) === null) {
      return replacement;
    }
    return typeof value === 'number' ? String(value) : value;
  });
}
