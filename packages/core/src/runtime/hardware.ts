import { availableParallelism, cpus, totalmem } from "node:os";
import {
  HOST_MEMORY_RESERVE_MIB,
  INFERENCE_PROFILE,
  type InferenceProfile,
} from "@gardendesk/shared";
import { AGENT_WORKER_LIMITS } from "../agent/limits.js";

export type InferenceHardwarePolicy =
  | { supported: true; memoryBudgetBytes: number }
  | { supported: false; message: string };

export function resolveInferenceHardwarePolicy(
  _profile: InferenceProfile,
  platform: NodeJS.Platform = process.platform,
  totalMemoryBytes: number = totalmem(),
  cpuModel: string = cpus()[0]?.model ?? "",
): InferenceHardwarePolicy {
  if (platform === "win32") {
    return { supported: true, memoryBudgetBytes: Math.floor(totalMemoryBytes * 0.75) };
  }
  if (platform !== "darwin") {
    return { supported: false, message: "This operating system is not supported." };
  }
  const chip = /^Apple M(\d+)/u.exec(cpuModel);
  if (!chip || Number(chip[1]) < 3)
    return { supported: false, message: "Garden Desk requires a Mac with an M3 or later chip." };
  if (totalMemoryBytes < INFERENCE_PROFILE.minimumMacMemoryBytes) {
    return {
      supported: false,
      message: "Garden Desk requires a Mac with at least 24 GB of memory.",
    };
  }
  return {
    supported: true,
    memoryBudgetBytes: Math.floor(totalMemoryBytes * 0.75),
  };
}

export function resolveAgentSessionCapacity(
  inferenceHostMemoryBytes: number,
  totalMemoryBytes: number = totalmem(),
  hostParallelism: number = availableParallelism(),
): number {
  const hostReserveBytes = HOST_MEMORY_RESERVE_MIB * 1024 ** 2;
  const guestBudgetBytes = totalMemoryBytes - inferenceHostMemoryBytes - hostReserveBytes;
  const memorySessions = Math.floor(guestBudgetBytes / AGENT_WORKER_LIMITS.memoryBytes);
  const cpuSessions = Math.floor(hostParallelism / AGENT_WORKER_LIMITS.cpuCount);
  return Math.max(0, Math.min(memorySessions, cpuSessions));
}
