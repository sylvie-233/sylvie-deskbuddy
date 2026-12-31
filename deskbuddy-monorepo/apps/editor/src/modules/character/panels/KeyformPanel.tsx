'use client';

import { Fragment, useEffect, useState } from 'react';
import type { CharacterBinding, CharacterParameterDef } from '@deskbuddy/types';
import {
  MAX_BINDINGS_PER_TARGET,
  buildBindingKeyUpdate,
  buildNewBinding,
  copyKeyformShape,
  countBindingCombos,
  findDefaultKeyformIndexForTarget,
  findKeyformIndexByValues,
  findKeyformTarget,
  formatBindingKeys,
  getTargetBindings,
  listKeyformTargets,
  parseBindingKeysInput,
  pasteKeyformShape,
  recordCurrentParametersAsKeyform,
  removeBindingAt,
  repairTargetKeyforms,
  resetKeyformShape,
  setTargetBindings,
  suggestBindingKeys,
  validateBindings,
  type KeyformTargetKind,
} from '../../../lib';
import { useCharacterUiStore } from '../../../store/characterUiStore';
import { useEditorStore } from '../../../store/editorStore';

interface TargetSelection {
  kind: KeyformTargetKind;
  id: string;
}

function formatNumber(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function valuesLabel(values: Record<string, number>): string {
  return Object.entries(values)
    .map(([parameter, value]) => `${parameter}=${formatNumber(value)}`)
    .join(', ');
}

interface BindingRowProps {
  binding: CharacterBinding;
  def: CharacterParameterDef | undefined;
  onCommit: (text: string) => string | null;
  onRemove: () => void;
}

function BindingRow({ binding, def, onCommit, onRemove }: BindingRowProps) {
  const [draft, setDraft] = useState(() => formatBindingKeys(binding.keys));
  const [error, setError] = useState<string | null>(null);

  const commit = () => {
    const nextError = onCommit(draft);
    setError(nextError);
    if (nextError === null) {
      const parsed = parseBindingKeysInput(draft);
      if (parsed.ok) setDraft(formatBindingKeys(parsed.keys));
    }
  };

  return (
    <li className="char-keyform-binding">
      <div className="char-keyform-binding__head">
        <span className="char-keyform-binding__name" title={def?.id ?? binding.parameter}>
          {def?.label || binding.parameter}
          <span className="char-tag">{binding.parameter}</span>
        </span>
        <button
          type="button"
          className="btn btn-xs btn-danger-text"
          onClick={onRemove}
          title="移除该参数绑定并清理对应关键形"
        >
          移除
        </button>
      </div>
      <div className="char-keyform-binding__keys">
        <input
          className="input"
          value={draft}
          spellCheck={false}
          aria-label={`${binding.parameter} 的关键列表`}
          onChange={(event) => {
            setDraft(event.target.value);
            setError(null);
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.currentTarget.blur();
            } else if (event.key === 'Escape') {
              setDraft(formatBindingKeys(binding.keys));
              setError(null);
              event.currentTarget.blur();
            }
          }}
        />
        <span className="char-keyform-binding__hint">
          {binding.keys.length} 个 key · 默认 {def ? formatNumber(def.default) : '?'} · 范围{' '}
          {def ? `[${formatNumber(def.min)}, ${formatNumber(def.max)}]` : '?'}
        </span>
      </div>
      {error ? (
        <p className="char-field__error" role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}

interface KeyformGridProps {
  bindings: CharacterBinding[];
  keyforms: ReadonlyArray<{ values: Record<string, number> }>;
  defaultIndex: number;
  activeIndex: number | null;
  onPick: (index: number, values: Record<string, number>) => void;
}

function KeyformGrid({ bindings, keyforms, defaultIndex, activeIndex, onPick }: KeyformGridProps) {
  const axis0 = bindings[0];
  if (!axis0) return null;
  const axis1 = bindings[1];
  const axis2 = bindings[2];

  const renderCell = (values: Record<string, number>, label?: string) => {
    const index = findKeyformIndexByValues(bindings, keyforms, values);
    const missing = index < 0;
    const isDefault = !missing && index === defaultIndex;
    const isActive = !missing && index === activeIndex;
    const classes = ['char-keyform-cell'];
    if (isActive) classes.push('is-active');
    if (isDefault) classes.push('is-default');
    if (missing) classes.push('is-missing');
    const text = missing ? '缺失' : (label ?? `#${index}`);
    return (
      <button
        key={valuesLabel(values)}
        type="button"
        className={classes.join(' ')}
        disabled={missing}
        title={missing ? `缺少关键形（${valuesLabel(values)}）` : `关键形 #${index}${isDefault ? '（默认）' : ''} · ${valuesLabel(values)}`}
        onClick={() => {
          if (!missing) onPick(index, values);
        }}
      >
        <span>{text}</span>
        {isDefault ? <span className="char-keyform-cell__badge">默</span> : null}
      </button>
    );
  };

  if (!axis1) {
    return (
      <div className="char-keyform-grid char-keyform-grid--1d" role="group" aria-label="关键形网格">
        {axis0.keys.map((key) =>
          renderCell({ [axis0.parameter]: key }, formatNumber(key)),
        )}
      </div>
    );
  }

  const columns = axis0.keys;
  const rows = [...axis1.keys].reverse();
  const gridTemplateColumns = `auto repeat(${columns.length}, minmax(44px, 1fr))`;

  const renderMatrix = (baseValues: Record<string, number>) => (
    <div className="char-keyform-matrix" style={{ gridTemplateColumns }}>
      <span className="char-keyform-axis-label char-keyform-axis-label--corner">行↓ 列→</span>
      {columns.map((key) => (
        <span key={`col-${key}`} className="char-keyform-axis-label" title={`${axis0.parameter}=${key}`}>
          {formatNumber(key)}
        </span>
      ))}
      {rows.map((rowKey) => (
        <Fragment key={`row-${rowKey}`}>
          <span className="char-keyform-axis-label" title={`${axis1.parameter}=${rowKey}`}>
            {formatNumber(rowKey)}
          </span>
          {columns.map((colKey) =>
            renderCell({ ...baseValues, [axis0.parameter]: colKey, [axis1.parameter]: rowKey }),
          )}
        </Fragment>
      ))}
    </div>
  );

  return (
    <div className="char-keyform-grid" role="group" aria-label="关键形网格">
      <p className="char-keyform-grid__caption">
        列：{axis0.parameter} 升序 · 行：{axis1.parameter} 降序
      </p>
      {axis2 ? (
        axis2.keys.map((key) => (
          <div key={`section-${key}`} className="char-keyform-section">
            <p className="char-keyform-section__title">
              {axis2.parameter} = {formatNumber(key)}
            </p>
            {renderMatrix({ [axis2.parameter]: key })}
          </div>
        ))
      ) : (
        renderMatrix({})
      )}
    </div>
  );
}

/** 参数分区：目标绑定（≤3 个参数）与关键形网格（2~5 个 key、笛卡尔积 ≤64）编辑 */
export default function KeyformPanel() {
  const project = useEditorStore((state) => state.project.characterModel);
  const selection = useEditorStore((state) => state.selection);
  const select = useEditorStore((state) => state.select);
  const updateProject = useEditorStore((state) => state.updateProject);
  const activeKeyform = useCharacterUiStore((state) => state.activeKeyform);
  const activateKeyform = useCharacterUiStore((state) => state.activateKeyform);
  const setActiveKeyform = useCharacterUiStore((state) => state.setActiveKeyform);
  const setSelectedVertices = useCharacterUiStore((state) => state.setSelectedVertices);
  const keyformClipboard = useCharacterUiStore((state) => state.keyformClipboard);
  const setKeyformClipboard = useCharacterUiStore((state) => state.setKeyformClipboard);
  const setStatusMessage = useCharacterUiStore((state) => state.setStatusMessage);

  const document = project.document;
  const targets = listKeyformTargets(document);
  const [target, setTarget] = useState<TargetSelection | null>(() =>
    selection.kind === 'mesh' || selection.kind === 'deformer'
      ? { kind: selection.kind, id: selection.id ?? '' }
      : null,
  );
  const [newBindingParameter, setNewBindingParameter] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);

  // 选中舞台对象时同步目标
  useEffect(() => {
    if ((selection.kind === 'mesh' || selection.kind === 'deformer') && selection.id) {
      setTarget({ kind: selection.kind, id: selection.id });
      setActionError(null);
    }
  }, [selection.kind, selection.id]);

  // 目标被删除后清空
  useEffect(() => {
    if (!target) return;
    if (!findKeyformTarget(document, target.kind, target.id)) {
      setTarget(null);
      setNewBindingParameter('');
      setActionError(null);
    }
  }, [document, target]);

  const currentTarget = target ? findKeyformTarget(document, target.kind, target.id) : undefined;
  const targetInfo = target
    ? targets.find((item) => item.kind === target.kind && item.id === target.id)
    : undefined;
  const bindings = currentTarget ? getTargetBindings(currentTarget) : [];
  const keyforms = currentTarget?.keyforms ?? [];
  const parameterMap = new Map(document.parameters.map((def) => [def.id, def]));
  const bindingsValidation = validateBindings(bindings, document.parameters);
  const defaultIndex = currentTarget ? findDefaultKeyformIndexForTarget(currentTarget, document.parameters) : -1;
  const activeForTarget =
    target && activeKeyform && activeKeyform.targetKind === target.kind && activeKeyform.targetId === target.id
      ? activeKeyform.index
      : null;
  const activeKeyformEntry =
    activeForTarget !== null && activeForTarget >= 0 && activeForTarget < keyforms.length
      ? keyforms[activeForTarget]
      : undefined;
  const combosCount = countBindingCombos(bindings);
  const boundIds = new Set(bindings.map((binding) => binding.parameter));
  const availableParameters = document.parameters.filter((def) => !boundIds.has(def.id));

  const chooseTarget = (value: string) => {
    if (!value) {
      setTarget(null);
      setNewBindingParameter('');
      setActionError(null);
      return;
    }
    const separator = value.indexOf(':');
    if (separator <= 0) return;
    const kind = value.slice(0, separator) as KeyformTargetKind;
    const id = value.slice(separator + 1);
    const next = { kind, id };
    if (!findKeyformTarget(document, kind, id)) return;
    setTarget(next);
    setNewBindingParameter('');
    setActionError(null);
    const currentActive = useCharacterUiStore.getState().activeKeyform;
    if (currentActive && (currentActive.targetKind !== kind || currentActive.targetId !== id)) {
      setActiveKeyform(null);
    }
    if (kind === 'mesh' || kind === 'deformer') {
      select({ kind, id });
      setSelectedVertices([]);
    }
  };

  const applyBindings = (nextBindings: CharacterBinding[], successText: string): string | null => {
    if (!target) return '请选择要编辑的 ArtMesh 或变形器';
    const latest = useEditorStore.getState().project.characterModel;
    const result = setTargetBindings(latest, target.kind, target.id, nextBindings);
    if (!result.ok) return result.error;
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setActiveKeyform(null);
    setActionError(null);
    setStatusMessage(
      result.warnings.length > 0 ? `${successText}：${result.warnings.join('；')}` : successText,
    );
    return null;
  };

  const handleAddBinding = (parameterId: string) => {
    setNewBindingParameter('');
    if (!parameterId || !currentTarget) return;
    const def = parameterMap.get(parameterId);
    if (!def) return;
    const built = buildNewBinding(def, bindings);
    if (!built.ok) {
      setActionError(built.error);
      return;
    }
    const error = applyBindings(
      built.bindings,
      `已绑定参数「${def.label || def.id}」(${def.id})，自动生成 ${countBindingCombos(built.bindings)} 个关键形`,
    );
    if (error) setActionError(error);
  };

  const handleRemoveBinding = (index: number) => {
    const binding = bindings[index];
    if (!binding) return;
    const error = applyBindings(
      removeBindingAt(bindings, index),
      `已移除参数「${binding.parameter}」的绑定`,
    );
    if (error) setActionError(error);
  };

  const handleCommitBindingKeys = (index: number, text: string): string | null => {
    const binding = bindings[index];
    if (!binding) return '绑定不存在';
    const parsed = parseBindingKeysInput(text);
    if (!parsed.ok) return parsed.error;
    if (parsed.keys.length === binding.keys.length && parsed.keys.every((key, cursor) => key === binding.keys[cursor])) {
      return null;
    }
    const error = applyBindings(
      buildBindingKeyUpdate(bindings, index, parsed.keys),
      `已更新参数「${binding.parameter}」的 key 列表（${parsed.keys.length} 个 key）`,
    );
    return error;
  };

  const handleRepair = () => {
    if (!target) return;
    const latest = useEditorStore.getState().project.characterModel;
    const result = repairTargetKeyforms(latest, target.kind, target.id);
    if (!result.ok) {
      setActionError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setActiveKeyform(null);
    setActionError(null);
    setStatusMessage(
      result.warnings.length > 0
        ? `关键形网格已重建：${result.warnings.join('；')}`
        : `关键形网格已重建（${result.keyformCount} 个）`,
    );
  };

  const handlePickKeyform = (index: number, values: Record<string, number>) => {
    if (!target) return;
    select({ kind: target.kind, id: target.id });
    setSelectedVertices([]);
    activateKeyform({ targetKind: target.kind, targetId: target.id, index }, values);
    setActionError(null);
  };

  const handleRecordCurrent = () => {
    if (!target) return;
    const latest = useEditorStore.getState().project.characterModel;
    const effective: Record<string, number> = {};
    for (const def of latest.document.parameters) effective[def.id] = def.default;
    Object.assign(effective, useCharacterUiStore.getState().parameterValues);
    const result = recordCurrentParametersAsKeyform(latest, target.kind, target.id, effective);
    if (!result.ok) {
      setActionError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    select({ kind: target.kind, id: target.id });
    setSelectedVertices([]);
    activateKeyform(
      { targetKind: target.kind, targetId: target.id, index: result.keyformIndex },
      result.values,
    );
    setActionError(null);
    setStatusMessage(
      result.addedKeys.length > 0
        ? `已为 ${result.addedKeys.join('、')} 新增 key，并定位到关键形 #${result.keyformIndex}（共 ${result.keyformCount} 个）`
        : `当前参数已匹配关键形 #${result.keyformIndex}，参数已同步`,
    );
  };

  const handleCopy = () => {
    if (!currentTarget || activeForTarget === null) return;
    const result = copyKeyformShape(currentTarget, activeForTarget);
    if (!result.ok) {
      setActionError(result.error);
      return;
    }
    const sourceLabel = `${targetInfo?.name ?? currentTarget.id} #${activeForTarget}`;
    setKeyformClipboard({ shape: result.shape, sourceLabel });
    setActionError(null);
    setStatusMessage(`已复制关键形 #${activeForTarget} 形状（${sourceLabel}）`);
  };

  const handlePaste = () => {
    if (!target || activeForTarget === null || !keyformClipboard) return;
    const latest = useEditorStore.getState().project.characterModel;
    const result = pasteKeyformShape(latest, target.kind, target.id, activeForTarget, keyformClipboard.shape);
    if (!result.ok) {
      setActionError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setActionError(null);
    setStatusMessage(
      result.defaultSynced
        ? `已粘贴到默认关键形 #${activeForTarget}，并同步静止数据`
        : `已粘贴剪贴板形状到关键形 #${activeForTarget}`,
    );
  };

  const handleReset = () => {
    if (!target || activeForTarget === null) return;
    const latest = useEditorStore.getState().project.characterModel;
    const result = resetKeyformShape(latest, target.kind, target.id, activeForTarget);
    if (!result.ok) {
      setActionError(result.error);
      return;
    }
    updateProject((state) => ({ ...state, characterModel: result.project }), { history: true });
    setActionError(null);
    setStatusMessage(
      activeForTarget === defaultIndex
        ? `已重置默认关键形 #${activeForTarget}（同步静止数据）`
        : `已重置关键形 #${activeForTarget} 为默认形状`,
    );
  };

  const hasMissingCells = bindings.length > 0 && keyforms.length !== combosCount;

  return (
    <div className="char-sidebar">
      <div className="char-card">
        <div className="char-card__head">
          <h3 className="char-card__title">绑定与关键形</h3>
        </div>
        {targets.length === 0 ? (
          <p className="char-muted">尚无 ArtMesh 或变形器。导入图层或创建变形器后可绑定参数并编辑关键形。</p>
        ) : (
          <>
            <label className="char-field">
              <span className="char-field__label">编辑目标（ArtMesh / 变形器）</span>
              <select
                className="select"
                value={target ? `${target.kind}:${target.id}` : ''}
                onChange={(event) => chooseTarget(event.target.value)}
              >
                <option value="">请选择目标…</option>
                {targets.map((item) => (
                  <option key={`${item.kind}:${item.id}`} value={`${item.kind}:${item.id}`}>
                    [{item.shapeKind === 'mesh' ? 'Mesh' : item.shapeKind === 'warp' ? 'Warp' : 'Rotation'}]{' '}
                    {item.name} ({item.id})
                  </option>
                ))}
              </select>
            </label>

            {!target || !currentTarget ? (
              <p className="char-muted">
                选择目标后可为它绑定 1~3 个参数（每个参数 2~5 个严格递增 key，组合数 ≤64），并编辑关键形。
              </p>
            ) : (
              <>
                <p className="char-muted">
                  绑定 {bindings.length}/{MAX_BINDINGS_PER_TARGET} 个参数 · 关键形 {keyforms.length}/
                  {combosCount || 0} 个{defaultIndex >= 0 ? ` · 默认 #${defaultIndex}` : ''}
                  {bindings.length > 0 && !bindingsValidation.ok ? ' · 绑定配置异常' : ''}
                </p>

                <div className="char-field">
                  <span className="char-field__label">参数绑定</span>
                  {bindings.length === 0 ? (
                    <p className="char-muted">尚未绑定参数。绑定后自动生成关键形网格。</p>
                  ) : (
                    <ul className="char-keyform-binding-list">
                      {bindings.map((binding, index) => (
                        <BindingRow
                          key={`${binding.parameter}:${binding.keys.join(',')}`}
                          binding={binding}
                          def={parameterMap.get(binding.parameter)}
                          onCommit={(text) => handleCommitBindingKeys(index, text)}
                          onRemove={() => handleRemoveBinding(index)}
                        />
                      ))}
                    </ul>
                  )}
                  {bindings.length < MAX_BINDINGS_PER_TARGET ? (
                    <select
                      className="select"
                      value={newBindingParameter}
                      disabled={availableParameters.length === 0}
                      aria-label="添加参数绑定"
                      onChange={(event) => handleAddBinding(event.target.value)}
                    >
                      <option value="">
                        {availableParameters.length === 0
                          ? '没有可绑定的参数（请先在参数列表添加参数）'
                          : '＋ 绑定参数…'}
                      </option>
                      {availableParameters.map((def) => (
                        <option key={def.id} value={def.id}>
                          {def.label || def.id} ({def.id}) · 建议 key{' '}
                          {suggestBindingKeys(def).map(formatNumber).join(' / ')}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="char-hint">已达到每个目标最多绑定 {MAX_BINDINGS_PER_TARGET} 个参数的上限。</p>
                  )}
                  {!bindingsValidation.ok ? (
                    <ul className="char-issue-list">
                      {bindingsValidation.errors.slice(0, 4).map((message, index) => (
                        <li key={`${message}-${index}`} className="char-issue is-error">
                          <span>{message}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>

                {bindings.length > 0 && bindingsValidation.ok ? (
                  <>
                    <div className="char-field">
                      <div className="char-card__head">
                        <span className="char-field__label">关键形网格（点击切换编辑）</span>
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost"
                          onClick={handleRepair}
                          title="按绑定组合补全缺失关键形（新组合从最近关键形克隆，默认组合同步静止形状）"
                        >
                          {hasMissingCells ? '补全缺失关键形' : '重建关键形网格'}
                        </button>
                      </div>
                      <KeyformGrid
                        bindings={bindings}
                        keyforms={keyforms}
                        defaultIndex={defaultIndex}
                        activeIndex={activeForTarget}
                        onPick={handlePickKeyform}
                      />
                      <p className="char-hint">
                        {activeKeyformEntry
                          ? `正在编辑关键形 #${activeForTarget}（${valuesLabel(activeKeyformEntry.values)}）${
                              activeForTarget === defaultIndex
                                ? '：默认关键形与静止形状同步，直接编辑顶点/静止数据。'
                                : '：在舞台上编辑顶点/控制点/变换。'
                            }`
                          : '未选择关键形：当前为多线性插值预览；点击网格单元格切换关键形并将参数同步为组合值。'}
                      </p>
                    </div>

                    <div className="char-mesh-actions">
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={handleRecordCurrent}
                        title="把当前参数值加入绑定 key（未满 5 个时）并定位到对应关键形"
                      >
                        记录当前姿态为关键形
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={handleCopy}
                        disabled={activeForTarget === null}
                        title="复制当前关键形形状到剪贴板"
                      >
                        复制关键形
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={handlePaste}
                        disabled={activeForTarget === null || !keyformClipboard}
                        title={keyformClipboard ? `粘贴「${keyformClipboard.sourceLabel}」的形状` : '请先复制一个关键形形状'}
                      >
                        粘贴形状
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-danger-text"
                        onClick={handleReset}
                        disabled={activeForTarget === null}
                        title="将当前关键形重置为默认形状"
                      >
                        重置关键形
                      </button>
                    </div>
                    {keyformClipboard ? (
                      <p className="char-hint">
                        剪贴板：{keyformClipboard.sourceLabel} 的形状（
                        {keyformClipboard.shape.kind === 'mesh'
                          ? `${keyformClipboard.shape.vertices.length / 2} 个顶点`
                          : keyformClipboard.shape.kind === 'warp'
                            ? `${keyformClipboard.shape.points.length / 2} 个控制点`
                            : '旋转变换'}
                        ）
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost"
                          onClick={() => setKeyformClipboard(null)}
                        >
                          清空
                        </button>
                      </p>
                    ) : null}
                  </>
                ) : null}
              </>
            )}

            {actionError ? (
              <p className="char-field__error" role="alert">
                {actionError}
              </p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
