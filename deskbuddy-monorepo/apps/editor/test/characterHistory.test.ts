import { beforeEach, describe, expect, it } from 'vitest';
import { createEmptyProject, validateProject } from '../src/lib';
import {
  createInitialEditorData,
  HISTORY_LIMIT,
  useEditorStore,
} from '../src/store/editorStore';

const getState = () => useEditorStore.getState();

function makeEdit(name: string): (current: ReturnType<typeof getState>['project']) => ReturnType<typeof getState>['project'] {
  return (current) => ({ ...current, name });
}

beforeEach(() => {
  useEditorStore.setState(createInitialEditorData());
});

describe('编辑器历史（撤销 / 重做）', () => {
  it('默认更新不写入历史，history:true 的离散编辑写入历史', () => {
    getState().setProject(createEmptyProject('工程', 1));
    getState().updateProject(makeEdit('无历史'));
    expect(getState().history.past).toHaveLength(0);

    getState().updateProject(makeEdit('有历史'), { history: true });
    expect(getState().history.past).toHaveLength(1);
    expect(getState().history.past[0]?.name).toBe('无历史');
  });

  it('撤销与重做恢复工程并重新计算校验', () => {
    getState().updateProject(makeEdit('A'), { history: true });
    getState().updateProject(makeEdit('B'), { history: true });
    expect(getState().project.name).toBe('B');

    getState().undo();
    expect(getState().project.name).toBe('A');
    expect(getState().history.future).toHaveLength(1);
    expect(getState().validationIssues).toEqual(validateProject(getState().project));

    getState().undo();
    expect(getState().project.name).toBe('Sylvie 演出工程');
    expect(getState().history.past).toHaveLength(0);

    getState().redo();
    expect(getState().project.name).toBe('A');
    getState().redo();
    expect(getState().project.name).toBe('B');
    expect(getState().history.future).toHaveLength(0);
  });

  it('事务内多次更新只在首次写入一次历史，结束事务后可整体撤销', () => {
    getState().setProject(createEmptyProject('拖拽前', 1));
    getState().beginHistoryTransaction();
    getState().updateProject(makeEdit('拖拽 1'));
    getState().updateProject(makeEdit('拖拽 2'));
    getState().updateProject(makeEdit('拖拽 3'));
    expect(getState().history.past).toHaveLength(1);
    expect(getState().history.past[0]?.name).toBe('拖拽前');
    getState().endHistoryTransaction();
    expect(getState().project.name).toBe('拖拽 3');

    getState().undo();
    expect(getState().project.name).toBe('拖拽前');

    getState().redo();
    expect(getState().project.name).toBe('拖拽 3');
  });

  it('新修改会清空重做栈，load 类 reset 会清空历史', () => {
    getState().updateProject(makeEdit('A'), { history: true });
    getState().updateProject(makeEdit('B'), { history: true });
    getState().undo();
    expect(getState().history.future).toHaveLength(1);
    getState().updateProject(makeEdit('C'), { history: true });
    expect(getState().history.future).toHaveLength(0);

    getState().setProject(createEmptyProject('新工程', 2));
    expect(getState().history.past).toHaveLength(0);
    expect(getState().history.future).toHaveLength(0);
  });

  it('历史栈长度不超过上限', () => {
    getState().setProject(createEmptyProject('0', 1));
    for (let i = 1; i <= HISTORY_LIMIT + 5; i += 1) {
      getState().updateProject(makeEdit(String(i)), { history: true });
    }
    expect(getState().history.past).toHaveLength(HISTORY_LIMIT);
  });

  it('角色模型选择不重置精灵表预览状态', () => {
    getState().setPreview({ zoom: 175, frameIndex: 2, playing: true, sourceId: 'src_main' });
    getState().select({ kind: 'mesh', id: 'mesh_a' });
    const state = getState();
    expect(state.selection).toEqual({ kind: 'mesh', id: 'mesh_a' });
    expect(state.preview.zoom).toBe(175);
    expect(state.preview.frameIndex).toBe(2);
    expect(state.preview.sourceId).toBe('src_main');
  });
});
