'use client';

import { useEffect, useState } from 'react';
import { CHARACTER_ID_PATTERN } from '@deskbuddy/core';
import type { CharacterCanvas } from '@deskbuddy/types';
import { useEditorStore } from '../../../store/editorStore';

const CANVAS_MAX_SIZE = 4096;

interface DraftState {
  modelId: string;
  name: string;
  width: string;
  height: string;
  originX: string;
  originY: string;
}

function toDraft(doc: {
  modelId: string;
  name: string;
  canvas: CharacterCanvas;
}): DraftState {
  return {
    modelId: doc.modelId,
    name: doc.name,
    width: String(doc.canvas.width),
    height: String(doc.canvas.height),
    originX: String(doc.canvas.originX),
    originY: String(doc.canvas.originY),
  };
}

/** 模型基础属性：modelId / 显示名 / 画布尺寸与原点 */
export default function ModelSettingsCard() {
  const document = useEditorStore((state) => state.project.characterModel.document);
  const updateProject = useEditorStore((state) => state.updateProject);
  const beginHistoryTransaction = useEditorStore((state) => state.beginHistoryTransaction);
  const endHistoryTransaction = useEditorStore((state) => state.endHistoryTransaction);

  const [draft, setDraft] = useState<DraftState>(() => toDraft(document));
  const [idError, setIdError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(toDraft(document));
    setIdError(null);
  }, [document]);

  const updateDocument = (updater: (current: typeof document) => typeof document) => {
    updateProject((project) => ({
      ...project,
      characterModel: {
        ...project.characterModel,
        document: updater(project.characterModel.document),
      },
    }));
  };

  const commitId = () => {
    const trimmed = draft.modelId.trim();
    if (!CHARACTER_ID_PATTERN.test(trimmed)) {
      setIdError('模型 ID 需以字母开头，仅含字母、数字、下划线与连字符（1–32 字符）');
      return;
    }
    if (trimmed !== document.modelId) {
      updateDocument((current) => ({ ...current, modelId: trimmed }));
    }
    setIdError(null);
  };

  const commitName = () => {
    const trimmed = draft.name.trim() || '未命名角色';
    if (trimmed !== document.name) {
      updateDocument((current) => ({ ...current, name: trimmed }));
    }
    setDraft((prev) => ({ ...prev, name: trimmed }));
  };

  const commitNumber = (key: 'width' | 'height' | 'originX' | 'originY') => {
    const raw = Number(draft[key]);
    if (!Number.isFinite(raw)) {
      setDraft(toDraft(document));
      return;
    }
    if (key === 'width' || key === 'height') {
      const value = Math.min(CANVAS_MAX_SIZE, Math.max(1, Math.round(raw)));
      if (value !== document.canvas[key]) {
        updateDocument((current) => {
          const canvas = { ...current.canvas, [key]: value };
          canvas.originX = Math.min(Math.max(0, canvas.originX), canvas.width);
          canvas.originY = Math.min(Math.max(0, canvas.originY), canvas.height);
          return { ...current, canvas };
        });
      }
      setDraft((prev) => ({ ...prev, [key]: String(value) }));
      return;
    }
    const limit = key === 'originX' ? document.canvas.width : document.canvas.height;
    const value = Math.min(limit, Math.max(0, Math.round(raw * 100) / 100));
    if (value !== document.canvas[key]) {
      updateDocument((current) => ({ ...current, canvas: { ...current.canvas, [key]: value } }));
    }
    setDraft((prev) => ({ ...prev, [key]: String(value) }));
  };

  const handleFocus = () => beginHistoryTransaction();
  const handleBlur = () => endHistoryTransaction();

  return (
    <section className="char-card" aria-label="模型属性">
      <div className="char-card__head">
        <h3 className="char-card__title">模型属性</h3>
      </div>
      <div className="char-form">
        <label className="char-field">
          <span className="char-field__label">模型 ID（modelId）</span>
          <input
            className="input"
            value={draft.modelId}
            spellCheck={false}
            onFocus={handleFocus}
            onBlur={() => {
              commitId();
              handleBlur();
            }}
            onChange={(event) => setDraft((prev) => ({ ...prev, modelId: event.target.value }))}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
          />
        </label>
        {idError ? <p className="char-field__error">{idError}</p> : null}
        <label className="char-field">
          <span className="char-field__label">显示名称</span>
          <input
            className="input"
            value={draft.name}
            onFocus={handleFocus}
            onBlur={() => {
              commitName();
              handleBlur();
            }}
            onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
          />
        </label>
        <div className="char-field-grid">
          <label className="char-field">
            <span className="char-field__label">画布宽</span>
            <input
              className="input"
              type="number"
              min={1}
              max={CANVAS_MAX_SIZE}
              value={draft.width}
              onFocus={handleFocus}
              onBlur={() => {
                commitNumber('width');
                handleBlur();
              }}
              onChange={(event) => setDraft((prev) => ({ ...prev, width: event.target.value }))}
            />
          </label>
          <label className="char-field">
            <span className="char-field__label">画布高</span>
            <input
              className="input"
              type="number"
              min={1}
              max={CANVAS_MAX_SIZE}
              value={draft.height}
              onFocus={handleFocus}
              onBlur={() => {
                commitNumber('height');
                handleBlur();
              }}
              onChange={(event) => setDraft((prev) => ({ ...prev, height: event.target.value }))}
            />
          </label>
          <label className="char-field">
            <span className="char-field__label">原点 X</span>
            <input
              className="input"
              type="number"
              step={0.5}
              value={draft.originX}
              onFocus={handleFocus}
              onBlur={() => {
                commitNumber('originX');
                handleBlur();
              }}
              onChange={(event) => setDraft((prev) => ({ ...prev, originX: event.target.value }))}
            />
          </label>
          <label className="char-field">
            <span className="char-field__label">原点 Y（向上）</span>
            <input
              className="input"
              type="number"
              step={0.5}
              value={draft.originY}
              onFocus={handleFocus}
              onBlur={() => {
                commitNumber('originY');
                handleBlur();
              }}
              onChange={(event) => setDraft((prev) => ({ ...prev, originY: event.target.value }))}
            />
          </label>
        </div>
        <p className="char-hint">
          模型坐标系 y 向上、原点位于画布（originX, originY）；与桌面端渲染口径一致。
        </p>
      </div>
    </section>
  );
}
