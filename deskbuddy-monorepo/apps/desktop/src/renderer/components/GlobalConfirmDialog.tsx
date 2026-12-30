import { useEffect } from 'react';
import { ConfirmDialog } from '@deskbuddy/react';
import {
  attachConfirmBridge,
  selectActiveConfirm,
  useConfirmStore,
} from '../stores/confirmStore';

/**
 * 全局确认弹窗：订阅主进程广播的确认请求，在宠物窗与对话窗中保持一致展示。
 * 确认结果交由 confirmStore 处理；IPC 返回 false 或异常时仅提示，不抛出。
 */
export function GlobalConfirmDialog() {
  const request = useConfirmStore(selectActiveConfirm);
  const busy = useConfirmStore((state) => state.busy);
  const error = useConfirmStore((state) => state.error);
  const approve = useConfirmStore((state) => state.approve);
  const reject = useConfirmStore((state) => state.reject);
  const dismissError = useConfirmStore((state) => state.dismissError);

  useEffect(() => attachConfirmBridge(), []);

  useEffect(() => {
    if (!error) return undefined;
    const timer = setTimeout(() => {
      useConfirmStore.getState().dismissError();
    }, 6000);
    return () => {
      clearTimeout(timer);
    };
  }, [error]);

  return (
    <>
      <ConfirmDialog
        request={request}
        busy={busy}
        onApprove={(remember) => {
          void approve(remember);
        }}
        onReject={() => {
          void reject();
        }}
      />
      {error ? (
        <div className="confirm-error-notice" role="alert">
          <span className="confirm-error-notice__text">{error}</span>
          <button
            type="button"
            className="confirm-error-notice__close"
            onClick={dismissError}
          >
            知道了
          </button>
        </div>
      ) : null}
    </>
  );
}

export default GlobalConfirmDialog;
