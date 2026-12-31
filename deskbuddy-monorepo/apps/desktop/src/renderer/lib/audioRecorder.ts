import { DEEPSEEK_ASR_MAX_DURATION_MS, createAppError } from '@deskbuddy/speech';
import type { DeepSeekAudioRecorder, DeepSeekRecordedAudio } from '@deskbuddy/speech';

/** DeepSeek ASR 推荐采样率：16 kHz 单声道 16 位 PCM（120 秒约 3.84 MiB，低于 8 MiB 上限） */
export const DEEPSEEK_ASR_SAMPLE_RATE = 16000;

const DEFAULT_BUFFER_SIZE = 4096;

type AudioContextCtor = new () => AudioContext;

function resolveAudioContextCtor(): AudioContextCtor | null {
  if (typeof AudioContext !== 'undefined') return AudioContext;
  const legacy = (globalThis as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
  return typeof legacy === 'function' ? legacy : null;
}

/** 当前渲染环境是否支持麦克风采集（getUserMedia + Web Audio） */
export function hasAudioCaptureSupport(): boolean {
  try {
    if (typeof navigator === 'undefined') return false;
    const media = navigator.mediaDevices;
    if (!media || typeof media.getUserMedia !== 'function') return false;
    return resolveAudioContextCtor() !== null;
  } catch {
    return false;
  }
}

/** 线性插值重采样（任意输入采样率 → 目标采样率） */
export function resamplePcm(
  input: Float32Array,
  inputRate: number,
  outputRate: number,
): Float32Array {
  if (input.length === 0) return new Float32Array(0);
  if (!Number.isFinite(inputRate) || inputRate <= 0 || inputRate === outputRate) {
    return input.slice();
  }
  const ratio = inputRate / outputRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const output = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const position = i * ratio;
    const left = Math.floor(position);
    const right = Math.min(input.length - 1, left + 1);
    const fraction = position - left;
    const a = input[left] ?? 0;
    const b = input[right] ?? 0;
    output[i] = a * (1 - fraction) + b * fraction;
  }
  return output;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

/** 将 [-1, 1] 浮点单声道采样编码为 16 位 PCM WAV（RIFF 头 + 小端 PCM 数据） */
export function encodePcm16Wav(samples: Float32Array, sampleRate: number): Uint8Array {
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < samples.length; i += 1) {
    const raw = samples[i] ?? 0;
    const clamped = Math.max(-1, Math.min(1, raw));
    const value = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(44 + i * 2, value, true);
  }
  return new Uint8Array(buffer);
}

/**
 * 基于 Web Audio 的麦克风录音器：
 * - start() 获取麦克风并开始采集单声道浮点 PCM；
 * - 超过 120 秒后停止采集（保留已录部分），避免超过 DeepSeek ASR 时长上限；
 * - stop() 重采样为 16 kHz 并编码为 WAV 返回；cancel() 丢弃数据并释放设备。
 */
export class PcmWavRecorder implements DeepSeekAudioRecorder {
  private readonly maxDurationMs: number;
  private readonly bufferSize: number;
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private zeroGain: GainNode | null = null;
  private chunks: Float32Array[] = [];
  private sampleCount = 0;
  private sampleRate = DEEPSEEK_ASR_SAMPLE_RATE;
  private recording = false;

  constructor(options: { maxDurationMs?: number; bufferSize?: number } = {}) {
    this.maxDurationMs =
      typeof options.maxDurationMs === 'number' &&
      Number.isFinite(options.maxDurationMs) &&
      options.maxDurationMs > 0
        ? options.maxDurationMs
        : DEEPSEEK_ASR_MAX_DURATION_MS;
    this.bufferSize =
      typeof options.bufferSize === 'number' &&
      Number.isFinite(options.bufferSize) &&
      options.bufferSize >= 256
        ? Math.floor(options.bufferSize)
        : DEFAULT_BUFFER_SIZE;
  }

  async start(): Promise<void> {
    if (this.recording) await this.cancel();
    if (!hasAudioCaptureSupport()) {
      throw createAppError('INTERNAL_ERROR', '当前环境不支持麦克风录音', false);
    }
    const Ctor = resolveAudioContextCtor();
    if (!Ctor) {
      throw createAppError('INTERNAL_ERROR', '当前环境不支持音频采集', false);
    }

    // 权限被拒/设备缺失等错误（DOMException）由 DeepSeekAsrProvider.mapRecorderError 统一映射
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    let context: AudioContext | null = null;
    try {
      context = new Ctor();
      if (context.state === 'suspended') {
        try {
          await context.resume();
        } catch {
          // 某些环境下无法恢复，仍尝试启动节点
        }
      }
      const source = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(this.bufferSize, 1, 1);
      const zeroGain = context.createGain();
      // 静音输出，避免把麦克风声音回放到扬声器（部分平台需要连接到 destination 才会触发处理回调）
      zeroGain.gain.value = 0;

      this.chunks = [];
      this.sampleCount = 0;
      this.sampleRate = context.sampleRate > 0 ? context.sampleRate : 48000;
      const maxSamples = Math.floor((this.maxDurationMs / 1000) * this.sampleRate);

      processor.onaudioprocess = (event: AudioProcessingEvent): void => {
        if (!this.recording) return;
        const input = event.inputBuffer.getChannelData(0);
        const remaining = maxSamples - this.sampleCount;
        if (remaining <= 0) return;
        const length = Math.min(input.length, remaining);
        const copy = new Float32Array(length);
        copy.set(input.subarray(0, length));
        this.chunks.push(copy);
        this.sampleCount += length;
      };

      source.connect(processor);
      processor.connect(zeroGain);
      zeroGain.connect(context.destination);

      this.stream = stream;
      this.context = context;
      this.source = source;
      this.processor = processor;
      this.zeroGain = zeroGain;
      this.recording = true;
    } catch (error) {
      try {
        stream.getTracks().forEach((track) => track.stop());
      } catch {
        // 忽略释放失败
      }
      if (context) {
        try {
          await context.close();
        } catch {
          // 忽略关闭失败
        }
      }
      throw error;
    }
  }

  private teardown(): void {
    const processor = this.processor;
    if (processor) {
      try {
        processor.onaudioprocess = null;
      } catch {
        // 忽略
      }
      try {
        processor.disconnect();
      } catch {
        // 忽略
      }
    }
    try {
      this.source?.disconnect();
    } catch {
      // 忽略
    }
    try {
      this.zeroGain?.disconnect();
    } catch {
      // 忽略
    }
    try {
      this.stream?.getTracks().forEach((track) => track.stop());
    } catch {
      // 忽略
    }
    const context = this.context;
    if (context) {
      try {
        void context.close().catch(() => undefined);
      } catch {
        // 忽略
      }
    }
    this.processor = null;
    this.source = null;
    this.zeroGain = null;
    this.stream = null;
    this.context = null;
  }

  async stop(): Promise<DeepSeekRecordedAudio | null> {
    if (!this.recording) return null;
    this.recording = false;
    this.teardown();

    const total = this.sampleCount;
    const sourceRate = this.sampleRate;
    if (total <= 0) {
      this.chunks = [];
      return null;
    }
    const merged = new Float32Array(total);
    let offset = 0;
    for (const chunk of this.chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    this.chunks = [];
    this.sampleCount = 0;

    const resampled = resamplePcm(merged, sourceRate, DEEPSEEK_ASR_SAMPLE_RATE);
    const wav = encodePcm16Wav(resampled, DEEPSEEK_ASR_SAMPLE_RATE);
    return {
      data: wav,
      mimeType: 'audio/wav',
      fileName: 'speech.wav',
      durationMs: Math.round((total / sourceRate) * 1000),
    };
  }

  async cancel(): Promise<void> {
    const wasRecording = this.recording;
    this.recording = false;
    this.chunks = [];
    this.sampleCount = 0;
    if (wasRecording || this.context || this.stream) this.teardown();
  }
}
