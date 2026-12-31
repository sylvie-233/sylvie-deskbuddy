import type { EditorProject } from '../lib';

/** 工程是否已有任何可编辑内容（用于新建工程前的丢失确认） */
export function projectHasContent(project: EditorProject): boolean {
  const character = project.characterModel;
  const hasCharacterContent =
    character.images.length > 0 ||
    character.document.artMeshes.length > 0 ||
    character.document.deformers.length > 0 ||
    character.document.parameters.length > 0 ||
    character.document.motions.length > 0 ||
    character.document.expressions.length > 0 ||
    character.document.physics.length > 0;
  return (
    hasCharacterContent ||
    project.sources.length > 0 ||
    project.frames.length > 0 ||
    project.animations.length > 0 ||
    project.candidates.length > 0 ||
    project.lineTemplates.length > 0
  );
}

/** 将 unknown 异常转换为可展示的中文消息 */
export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === 'string' && error.trim().length > 0) return error;
  return '未知错误';
}

/** 清理文件名中的非法字符（Windows / POSIX 通用） */
export function sanitizeFileName(raw: string, fallback = 'Sylvie-工程'): string {
  const withoutControl = Array.from(raw)
    .filter((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return code >= 0x20 && code !== 0x7f;
    })
    .join('');
  const cleaned = withoutControl
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  return cleaned.length > 0 ? cleaned : fallback;
}

/** 工程保存文件名：<工程名>.dbproj.json */
export function projectFileName(project: EditorProject): string {
  return `${sanitizeFileName(project.name)}.dbproj.json`;
}
