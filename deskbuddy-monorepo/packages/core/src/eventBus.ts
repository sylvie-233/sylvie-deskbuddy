import type { PetBusEventMap } from '@deskbuddy/types';

export type EventHandler<TPayload> = (payload: TPayload) => void;
export type Unsubscribe = () => void;

/**
 * 强类型事件总线：事件名与载荷类型由事件表 TMap 约束。
 * 监听器按注册顺序同步调用；派发时对监听器集合做快照，允许处理函数内取消订阅。
 */
export class TypedEventBus<TMap extends Record<string, unknown>> {
  private readonly handlers = new Map<keyof TMap, Set<(payload: unknown) => void>>();

  on<K extends keyof TMap>(event: K, handler: EventHandler<TMap[K]>): Unsubscribe {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set<(payload: unknown) => void>();
      this.handlers.set(event, set);
    }
    const wrapped = handler as (payload: unknown) => void;
    set.add(wrapped);
    return () => {
      this.off(event, handler);
    };
  }

  once<K extends keyof TMap>(event: K, handler: EventHandler<TMap[K]>): Unsubscribe {
    const unsubscribe = this.on(event, (payload) => {
      unsubscribe();
      handler(payload);
    });
    return unsubscribe;
  }

  off<K extends keyof TMap>(event: K, handler: EventHandler<TMap[K]>): void {
    const set = this.handlers.get(event);
    if (!set) return;
    set.delete(handler as (payload: unknown) => void);
    if (set.size === 0) {
      this.handlers.delete(event);
    }
  }

  emit<K extends keyof TMap>(event: K, payload: TMap[K]): void {
    const set = this.handlers.get(event);
    if (!set || set.size === 0) return;
    const snapshot = Array.from(set);
    for (const listener of snapshot) {
      if (set.has(listener)) {
        listener(payload);
      }
    }
  }

  clear(): void {
    this.handlers.clear();
  }

  listenerCount(event: keyof TMap): number {
    return this.handlers.get(event)?.size ?? 0;
  }
}

/** 事件总线工厂 */
export function createEventBus<TMap extends Record<string, unknown>>(): TypedEventBus<TMap> {
  return new TypedEventBus<TMap>();
}

/** 将 interface 事件表映射为满足 Record<string, unknown> 约束的类型 */
export type EventMapShape<TMap> = { [K in keyof TMap]: TMap[K] };

/** React 与 Phaser 之间共享的 petBus 单例 */
export const petBus: TypedEventBus<EventMapShape<PetBusEventMap>> = createEventBus<EventMapShape<PetBusEventMap>>();
