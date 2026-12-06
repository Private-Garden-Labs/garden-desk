import { resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as delay } from "node:timers/promises";
import { INFERENCE_PROFILE, type ModelLoadProgress } from "@gardendesk/shared";
import type { NativeWorkerHandle, NativeWorkerLauncher } from "../native/launcher.js";
import { localRuntime, type ServerLaunch, serverArguments } from "./runtime-adapter.js";
import { ServerError, serverFailure, serverRequest } from "./server-http.js";

interface ServerStatus {
  ready: boolean;
  requests: { cancelled: number };
  active_requests: Array<{ prompt_tokens: number; generated_tokens: number }>;
  transport: { pending: number; restarts: number; status_stale: boolean };
  maximum_context_tokens: number;
  memory_actual?: { allocated_bytes: number };
}

async function readStatus(handle: NativeWorkerHandle, signal: AbortSignal) {
  const status = (await serverRequest(handle, "/status", undefined, { signal })) as ServerStatus;
  if (
    !status.ready ||
    !Number.isSafeInteger(status.maximum_context_tokens) ||
    status.maximum_context_tokens < 1 ||
    ((localRuntime.reportsGpuAllocation || status.memory_actual !== undefined) &&
      !Number.isSafeInteger(status.memory_actual?.allocated_bytes))
  )
    throw new ServerError("malformed_worker_message");
  return status;
}

function allocation(status: ServerStatus) {
  return {
    ...(status.memory_actual ? { gpuMemoryBytes: status.memory_actual.allocated_bytes } : {}),
    contextSizeTokens: Math.min(
      INFERENCE_PROFILE.maximumContextTokens,
      status.maximum_context_tokens,
    ),
  };
}

export async function trackContext(
  handle: NativeWorkerHandle,
  signal: AbortSignal,
  onContext: (used: number, allocated: number) => void,
) {
  let lastUsed = -1;
  while (!signal.aborted) {
    await delay(700, undefined, { signal });
    const status = await readStatus(handle, signal);
    const active = status.active_requests[0];
    if (!active || status.transport.status_stale || signal.aborted) continue;
    const used = active.prompt_tokens + active.generated_tokens;
    if (used === lastUsed) continue;
    lastUsed = used;
    onContext(used, allocation(status).contextSizeTokens);
  }
}

async function confirmCancellation(
  before: ServerStatus,
  read: (signal: AbortSignal) => Promise<ServerStatus>,
) {
  if (
    before.transport?.status_stale !== false ||
    !Number.isSafeInteger(before.transport.restarts) ||
    !Number.isSafeInteger(before.requests?.cancelled)
  )
    return false;
  const signal = AbortSignal.timeout(2_000);
  try {
    while (true) {
      const current = await read(signal);
      if (current.transport.restarts !== before.transport.restarts) return false;
      if (
        current.transport.status_stale === false &&
        current.transport.pending === 0 &&
        current.requests.cancelled === before.requests.cancelled + 1
      )
        return true;
      await delay(100, undefined, { signal });
    }
  } catch {
    return false;
  }
}

type ReportProgress = (progress: ModelLoadProgress | undefined) => void;

function progressPercent(line: string, pattern: RegExp) {
  const match = pattern.exec(line);
  if (!match) return undefined;
  const done = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isSafeInteger(total) || total < 1 || done > total) return undefined;
  return Math.floor((100 * done) / total);
}

function watchStartupProgress(handle: NativeWorkerHandle, report?: ReportProgress) {
  if (!report) return undefined;
  const weights = handle.engineDiagnostics;
  const phase = weights ? "loading" : "warming";
  const stream = weights ?? handle.process.stdout;
  const pattern = weights
    ? /^basalt load: weights (\d+) (\d+)$/u
    : /^\d{2}:\d{2}:\d{2} Warming up · (\d+) of (\d+) steps$/u;
  const decoder = new StringDecoder("utf8");
  let pending = "";
  const read = (chunk: Buffer) => {
    const lines = (pending + decoder.write(chunk)).split(/\r?\n/u);
    pending = (lines.pop() ?? "").slice(-128);
    for (const line of lines) {
      const percent = progressPercent(line, pattern);
      if (percent !== undefined) report({ phase, percent });
    }
  };
  stream.on("data", read);
  return () => stream.off("data", read);
}

export async function startServer(
  launcher: NativeWorkerLauncher,
  entryPath: string,
  input: ServerLaunch & { onLoadProgress?: ReportProgress },
  signal: AbortSignal,
) {
  input.onLoadProgress?.({ phase: "loading", percent: 0 });
  try {
    const target = resolve(input.modelPath);
    const handle = await launcher.launch({
      workerEntryPath: entryPath,
      memoryBudgetBytes: input.memoryBudgetBytes,
      modelPath: target,
      readPaths: localRuntime.readPaths(target),
      serverArguments: serverArguments({ ...input, modelPath: target }),
    });
    return await waitForServer(handle, signal, input.onLoadProgress);
  } finally {
    input.onLoadProgress?.(undefined);
  }
}

function residentServer(handle: NativeWorkerHandle, initial: ServerStatus) {
  let status = initial;
  const refresh = async (signal: AbortSignal) => {
    status = await readStatus(handle, signal);
    return status;
  };
  return Object.assign(handle, {
    memory: () => allocation(status),
    readMemory: async (signal: AbortSignal) => allocation(await refresh(signal)),
    confirmCancellation: () => confirmCancellation(status, refresh),
  });
}

async function waitForServer(
  handle: NativeWorkerHandle,
  signal: AbortSignal,
  report?: ReportProgress,
) {
  let stopped = handle.process.exitCode != null;
  let output = "";
  const record = (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-8192);
  };
  const stop = () => {
    stopped = true;
  };
  handle.process.stderr.on("data", record);
  const diagnostics = handle.engineDiagnostics ?? handle.process.stdout;
  const stopProgress = watchStartupProgress(handle, report);
  diagnostics.on("data", record);
  handle.process.once("error", stop);
  handle.process.once("close", stop);
  try {
    while (true) {
      signal.throwIfAborted();
      if (stopped) throw serverFailure(output);
      const status = await startupStatus(handle, signal);
      if (status) return residentServer(handle, status);
      await delay(100, undefined, { signal });
    }
  } catch (error) {
    await handle.dispose();
    throw error;
  } finally {
    stopProgress?.();
    diagnostics.off("data", record).resume();
    handle.process.stderr.off("data", record).resume();
  }
}

async function startupStatus(handle: NativeWorkerHandle, signal: AbortSignal) {
  if (handle.ready && !(await handle.ready())) return undefined;
  try {
    return await readStatus(handle, signal);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ECONNREFUSED") throw error;
    return undefined;
  }
}
