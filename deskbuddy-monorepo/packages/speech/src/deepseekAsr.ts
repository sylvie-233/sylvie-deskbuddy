import type { AppError } from '@deskbuddy/types';
import { mapSpeechError, createAppError } from './errors';
import type {
  AsrProvider,
  AsrStartOptions,
  SpeechTranscriptResult,
} from './types';

const DEFAULT_ID = 'deepseek-asr';

export const DEEPSEEK_ASR_UNAVAILABLE_MESSAGE = 'DeepSeek 语音识别不可用，请检查 API Key 与麦克风权限';

/** 录音结果：16 位 PCM WAV（或 Ogg Opus）整段音频 */
export interface DeepSeekRecordedAudio {
  data: Uint8Array;
  mimeType: string;
  fileName?: string;
  durationMs?: number;
}

/** 渲染层麦克风录音器抽象（主进程/测试可注入实现） */
export interface DeepSeekAudioRecorder {
  start(): Promise<void>;
  stop(): Promise<DeepSeekRecordedAudio | null>;
  cancel(): Promise<void>;
}

export interface DeepSeekTranscribeInput {
  audio: Uint8Array;
  mimeType?: string;
  fileName?: string;
}

export interface DeepSeekTranscribeOutput {
  text: string;
  durationMs?: number;
  requestId?: string;
}

export interface DeepSeekAsrProviderOptions {
  readonly id?: string;
  readonly recorder: DeepSeekAudioRecorder;
  /** 转写传输实现：渲染层经 IPC 由主进程调用 DeepSeek，测试可直接注入 */
  readonly transcribe: (input: DeepSeekTranscribeInput) => Promise<DeepSeekTranscribeOutput>;
  /** 环境可用性（例如已配置 API Key 且麦克风 API 可用），默认 true */
  readonly isAvailable?: () => boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function errorName(error: unknown): string {
  if (!isRecord(error)) return '';
  const name = error.name;
  return typeof name === 'string' ? name.trim() : '';
}

function errorDetail(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message.trim();
  if (typeof error === 'string' && error.trim().length > 0) return error.trim();
  if (isRecord(error) && typeof error.message === 'string' && error.message.trim().length > 0) {
    return error.message.trim();
  }
  return '';
}

/** 识别提供方已抛出 AppError（带合法 code）时保留其语义 */
function hasAppErrorCode(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const code = error.code;
  if (typeof code !== 'string') return false;
  const mapped = mapSpeechError(error);
  return mapped.code === code;
}

/** 将麦克风/录音器异常映射为统一 AppError（区分权限、设备缺失与占用） */
export function mapRecorderError(error: unknown): AppError {
  if (hasAppErrorCode(error)) return mapSpeechError(error);
  const name = errorName(error);
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return createAppError('PERMISSION_DENIED', '麦克风权限被拒绝，请在系统设置中允许访问', false);
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return createAppError('INTERNAL_ERROR', '未检测到可用的麦克风设备', true);
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return createAppError('INTERNAL_ERROR', '麦克风被其他程序占用或无法读取，请关闭占用后重试', true);
  }
  if (name === 'AbortError') {
    return createAppError('INTERNAL_ERROR', '麦克风启动被中断，请重试', true);
  }
  const detail = errorDetail(error);
  return createAppError(
    'INTERNAL_ERROR',
    detail ? `无法开始录音：${detail}` : '无法开始录音，请检查麦克风设备',
    true,
  );
}

/**
 * 基于 DeepSeek ASR 的语音识别提供方（非流式整段转写）：
 * - start() 启动录音；stop() 停止录音并上传音频，返回最终文本；
 * - 最长 120 秒、8 MiB 由录音器与主进程分别兜底校验；
 * - cancel() 丢弃本次录音或等待中的转写结果。
 */
export class DeepSeekAsrProvider implements AsrProvider {
  readonly id: string;
  private readonly recorder: DeepSeekAudioRecorder;
  private readonly transcribe: (input: DeepSeekTranscribeInput) => Promise<DeepSeekTranscribeOutput>;
  private readonly isAvailableFn: (() => boolean) | undefined;
  private recording = false;
  /** 每次 start/stop/cancel 递增；用于丢弃被取消会话的迟到结果 */
  private session = 0;

  constructor(options: DeepSeekAsrProviderOptions) {
    this.id = options.id?.trim() || DEFAULT_ID;
    this.recorder = options.recorder;
    this.transcribe = options.transcribe;
    this.isAvailableFn = options.isAvailable;
  }

  isAvailable(): boolean {
    if (!this.isAvailableFn) return true;
    try {
      return this.isAvailableFn() === true;
    } catch {
      return false;
    }
  }

  async start(_options?: AsrStartOptions): Promise<void> {
    if (!this.isAvailable()) {
      throw createAppError('INTERNAL_ERROR', DEEPSEEK_ASR_UNAVAILABLE_MESSAGE, false);
    }
    // 重复 start：先结束旧会话，保证同一时间只有一次录音
    if (this.recording) {
      this.session += 1;
      this.recording = false;
      try {
        await this.recorder.cancel();
      } catch {
        // 旧会话清理失败不影响新会话
      }
    }
    try {
      await this.recorder.start();
    } catch (error) {
      throw mapRecorderError(error);
    }
    this.recording = true;
  }

  async stop(): Promise<SpeechTranscriptResult | null> {
    if (!this.recording) return null;
    this.recording = false;
    const session = ++this.session;

    let recorded: DeepSeekRecordedAudio | null;
    try {
      recorded = await this.recorder.stop();
    } catch (error) {
      throw mapRecorderError(error);
    }
    if (session !== this.session) return null;
    if (!recorded || !(recorded.data instanceof Uint8Array) || recorded.data.byteLength === 0) {
      throw createAppError('INTERNAL_ERROR', '未录制到有效音频，请重试', true);
    }

    let result: DeepSeekTranscribeOutput;
    try {
      result = await this.transcribe({
        audio: recorded.data,
        mimeType: recorded.mimeType || 'audio/wav',
        fileName: recorded.fileName || 'speech.wav',
      });
    } catch (error) {
      throw mapSpeechError(error);
    }
    if (session !== this.session) return null;

    const text = typeof result?.text === 'string' ? result.text.trim() : '';
    if (text.length === 0) {
      throw createAppError('INTERNAL_ERROR', '未检测到语音内容，请靠近麦克风后重试', true);
    }
    const transcript: SpeechTranscriptResult = { text, isFinal: true };
    const durationMs = recorded.durationMs ?? result.durationMs;
    if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0) {
      transcript.durationMs = Math.round(durationMs);
    }
    return transcript;
  }

  async cancel(): Promise<void> {
    this.session += 1;
    const wasRecording = this.recording;
    this.recording = false;
    if (!wasRecording) return;
    try {
      await this.recorder.cancel();
    } catch {
      // 取消失败不向上抛出
    }
  }
}
