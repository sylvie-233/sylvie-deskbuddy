import { SparkleIcon, ToolResultCard } from '@deskbuddy/react';
import type { PluginResult } from '@deskbuddy/types';
import { dispatchToolAction } from '../../lib/toolActions';
import type { ToolCardEntry } from '../../stores/chatStore';

export interface ChatToolCardProps {
  card: ToolCardEntry;
  sessionId: string | null;
}

/**
 * 对话流中的工具卡片：pending 时显示执行中占位，完成后交给 ToolResultCard 渲染，
 * 并将卡片上的文件/目录/摘要/待办/笔记回调统一接入 dispatchToolAction。
 */
export function ChatToolCard({ card, sessionId }: ChatToolCardProps) {
  const label = card.pluginName || card.pluginId || '工具';

  if (card.status === 'pending' || !card.result) {
    if (card.status === 'done' && !card.result) return null;
    return (
      <div
        className="chat-tool-card chat-tool-card--pending"
        data-call-id={card.callId}
        data-plugin-id={card.pluginId}
        data-tool={card.tool}
        role="status"
        aria-live="polite"
      >
        <SparkleIcon size={16} className="chat-tool-card__spinner" />
        <span className="chat-tool-card__pending-text">
          正在执行 {label} · {card.tool || '工具'}…
        </span>
      </div>
    );
  }

  const handleOpenFile = (path: string) => {
    void dispatchToolAction({ type: 'open_file', path }, card, sessionId);
  };

  const handleOpenFolder = (path: string) => {
    void dispatchToolAction({ type: 'open_folder', path }, card, sessionId);
  };

  const handleSummarize = (path: string) => {
    void dispatchToolAction({ type: 'summarize_document', path }, card, sessionId);
  };

  const handleInvokeTool = async (
    pluginId: string,
    tool: string,
    args: unknown,
  ): Promise<PluginResult | void> => {
    const outcome = await dispatchToolAction(
      { type: 'invoke', pluginId, tool, args },
      card,
      sessionId,
    );
    if (!outcome.ok) {
      // 抛出给 ToolResultCard 以便笔记保存等场景展示错误文案；待办卡片的 rejection 会被卡片层吞掉
      throw new Error(outcome.error?.message || '工具执行失败');
    }
    return outcome.result;
  };

  return (
    <div
      className="chat-tool-card"
      data-call-id={card.callId}
      data-plugin-id={card.pluginId}
      data-tool={card.tool}
    >
      <ToolResultCard
        pluginId={card.pluginId}
        tool={card.tool}
        result={card.result}
        onOpenFile={handleOpenFile}
        onOpenFolder={handleOpenFolder}
        onSummarize={handleSummarize}
        onInvokeTool={handleInvokeTool}
      />
    </div>
  );
}
