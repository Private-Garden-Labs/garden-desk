import { freemem } from "node:os";
import { HOST_MEMORY_RESERVE_MIB, LOCAL_RUNTIME_ID } from "@gardendesk/shared";
import { AGENT_WORKER_LIMITS } from "./limits.js";

function hostMemoryIsLow(): boolean {
  return (
    LOCAL_RUNTIME_ID === "basalt" &&
    freemem() < HOST_MEMORY_RESERVE_MIB * 1024 ** 2 + AGENT_WORKER_LIMITS.memoryBytes
  );
}

interface Waiter {
  active: boolean;
  accept(release: () => void): void;
  reject(error: unknown): void;
  signal: AbortSignal;
  cancelled(): void;
}

export class AgentRunCapacity {
  private inUse = 0;
  private readonly waiters: Waiter[] = [];

  constructor(
    private readonly maximum: number,
    private readonly memoryIsLow = hostMemoryIsLow,
  ) {
    if (!Number.isSafeInteger(maximum) || maximum < 1) throw new Error("invalid_agent_capacity");
  }

  acquire(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    return new Promise((accept, reject) => {
      const waiter: Waiter = {
        active: true,
        accept,
        reject,
        signal,
        cancelled: () => {
          if (!waiter.active) return;
          waiter.active = false;
          signal.removeEventListener("abort", waiter.cancelled);
          reject(signal.reason);
        },
      };
      this.waiters.push(waiter);
      signal.addEventListener("abort", waiter.cancelled, { once: true });
      this.admitWaiters();
    });
  }

  private get limit(): number {
    return this.memoryIsLow() ? 1 : this.maximum;
  }

  get overLimit(): boolean {
    return this.inUse > this.limit;
  }

  private admitWaiters(): void {
    const limit = this.limit;
    while (this.inUse < limit && this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      if (waiter === undefined || !waiter.active) continue;
      waiter.active = false;
      waiter.signal.removeEventListener("abort", waiter.cancelled);
      this.inUse += 1;
      waiter.accept(this.releaseLease());
    }
  }

  private releaseLease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.inUse -= 1;
      this.admitWaiters();
    };
  }
}
