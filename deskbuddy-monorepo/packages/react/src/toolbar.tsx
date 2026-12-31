import {
  ChatIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  HideIcon,
  MicIcon,
  MicOffIcon,
  SettingsIcon,
  StopIcon,
} from './icons';

/** 宠物悬浮工具栏属性 */
export interface PetToolbarProps {
  chatOpen: boolean;
  onToggleChat: () => void;
  onOpenSettings: () => void;
  onHide: () => void;
  onToggleMic?: () => void;
  listening?: boolean;
  micAvailable?: boolean;
  ttsSpeaking?: boolean;
  onStopSpeaking?: () => void;
  /** 是否折叠为仅保留展开按钮 */
  collapsed?: boolean;
  /** 提供后显示折叠/展开按钮 */
  onToggleCollapsed?: () => void;
  className?: string;
}

function cx(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(' ');
}

/**
 * 胶囊形悬浮工具栏：聊天、语音、停止播报、设置与隐藏角色。
 * 每个按钮同时提供 title 与 aria-label。
 */
export function PetToolbar({
  chatOpen,
  onToggleChat,
  onOpenSettings,
  onHide,
  onToggleMic,
  listening = false,
  micAvailable,
  ttsSpeaking = false,
  onStopSpeaking,
  collapsed = false,
  onToggleCollapsed,
  className,
}: PetToolbarProps) {
  const chatLabel = chatOpen ? '收起聊天' : '打开聊天';
  const micDisabled = micAvailable === false;
  const micLabel = micDisabled
    ? '当前环境不支持语音输入'
    : listening
      ? '停止语音输入'
      : '开始语音输入';
  const statusText = listening ? '正在聆听' : ttsSpeaking ? '正在播报' : '';
  const showToggle = typeof onToggleCollapsed === 'function';
  const isCollapsed = collapsed && showToggle;
  const toggleLabel = isCollapsed ? '展开工具栏' : '收起工具栏';

  return (
    <div
      className={cx(
        'db-toolbar',
        isCollapsed && 'db-toolbar--collapsed',
        listening && 'db-toolbar--listening',
        ttsSpeaking && 'db-toolbar--speaking',
        className,
      )}
      role="toolbar"
      aria-label="角色工具栏"
    >
      {showToggle ? (
        <button
          type="button"
          className="db-toolbar__btn db-toolbar__btn--toggle"
          onClick={onToggleCollapsed}
          aria-label={toggleLabel}
          aria-expanded={!isCollapsed}
          title={toggleLabel}
        >
          {isCollapsed ? <ChevronLeftIcon size={18} /> : <ChevronRightIcon size={18} />}
        </button>
      ) : null}

      {!isCollapsed ? (
        <>
          <button
            type="button"
            className={cx('db-toolbar__btn', chatOpen && 'db-toolbar__btn--active')}
            onClick={onToggleChat}
            aria-label={chatLabel}
            aria-pressed={chatOpen}
            title={chatLabel}
          >
            <ChatIcon size={19} />
          </button>

          {onToggleMic ? (
            <button
              type="button"
              className={cx(
                'db-toolbar__btn',
                'db-toolbar__btn--mic',
                listening && 'db-toolbar__btn--active db-toolbar__btn--listening',
              )}
              onClick={onToggleMic}
              disabled={micDisabled}
              aria-label={micLabel}
              aria-pressed={listening}
              title={micLabel}
            >
              {micDisabled ? <MicOffIcon size={19} /> : <MicIcon size={19} />}
            </button>
          ) : null}

          {ttsSpeaking ? (
            <button
              type="button"
              className="db-toolbar__btn db-toolbar__btn--stop"
              onClick={onStopSpeaking}
              disabled={!onStopSpeaking}
              aria-label="停止语音播报"
              title="停止语音播报"
            >
              <StopIcon size={18} />
            </button>
          ) : null}

          <span className="db-toolbar__divider" aria-hidden="true" />

          <button
            type="button"
            className="db-toolbar__btn"
            onClick={onOpenSettings}
            aria-label="打开设置"
            title="设置"
          >
            <SettingsIcon size={19} />
          </button>

          <button
            type="button"
            className="db-toolbar__btn db-toolbar__btn--hide"
            onClick={onHide}
            aria-label="隐藏角色"
            title="隐藏角色"
          >
            <HideIcon size={19} />
          </button>
        </>
      ) : null}

      {statusText.length > 0 ? (
        <span className="db-sr-only" role="status">
          {statusText}
        </span>
      ) : null}
    </div>
  );
}
