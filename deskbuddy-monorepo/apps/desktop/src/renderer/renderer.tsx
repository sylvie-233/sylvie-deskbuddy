import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@deskbuddy/react/styles.css';
import './styles/global.css';
import { ChatWindow } from './windows/chat/ChatWindow';
import { PetWindow } from './windows/pet/PetWindow';
import { SettingsWindow } from './windows/settings/SettingsWindow';

type WindowKind = 'pet' | 'chat' | 'settings';

/** 读取主进程加载页面时附带的 `?window=` 参数，未知或缺失时回退到宠物窗。 */
function resolveWindowKind(): WindowKind {
  const raw = new URLSearchParams(window.location.search).get('window');
  if (raw === 'chat') return 'chat';
  if (raw === 'settings') return 'settings';
  return 'pet';
}

function App() {
  const kind = resolveWindowKind();

  if (kind === 'chat') {
    return <ChatWindow />;
  }
  if (kind === 'settings') {
    return <SettingsWindow />;
  }
  return <PetWindow />;
}

function bootstrap() {
  const kind = resolveWindowKind();

  // 只有宠物窗需要 html/body 完全透明；其余窗口保留 global.css 中的淡雅渐变背景。
  if (kind === 'pet') {
    document.body.classList.add('window-pet');
  }

  const container = document.getElementById('root');
  if (!container) {
    return;
  }

  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

bootstrap();
