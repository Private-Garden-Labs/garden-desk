import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  DEFAULT_MODEL_PLACEMENT,
  INFERENCE_PROFILE,
  type ModelPlacement,
} from "@gardendesk/shared";
import type { NativeWorkerHandle, NativeWorkerLauncher } from "../native/launcher.js";
import { ServerError, serverFailure, serverRequest } from "./server-http.js";

export interface SplashLaunch {
  modelPath: string;
  memoryBudgetBytes: number;
  contextTokens: number | "auto";
  placement?: ModelPlacement;
}

export function serverArguments(input: SplashLaunch): string[] {
  const placement = input.placement ?? DEFAULT_MODEL_PLACEMENT;
  return [
    "--model",
    INFERENCE_PROFILE.serverModel,
    "--expert-memory",
    placement.expertsInRam ? "off" : "auto",
    "--ple-memory",
    placement.ngramOnSsd ? "256M" : "off",
    "--max-memory",
    String(input.memoryBudgetBytes),
    ...(input.contextTokens === "auto" ? [] : ["--max-context", String(input.contextTokens)]),
    "--max-concurrent-requests",
    "1",
    "--no-webui",
  ];
}

interface SplashStatus {
  ready: boolean;
  maximum_context_tokens: number;
  memory_actual: { allocated_bytes: number };
}

async function readStatus(handle: NativeWorkerHandle, signal: AbortSignal) {
  const status = (await serverRequest(handle, "/status", undefined, { signal })) as SplashStatus;
  if (
    !status.ready ||
    !Number.isSafeInteger(status.maximum_context_tokens) ||
    status.maximum_context_tokens < 1 ||
    !Number.isSafeInteger(status.memory_actual?.allocated_bytes)
  )
    throw new ServerError("malformed_worker_message");
  return {
    gpuMemoryBytes: status.memory_actual.allocated_bytes,
    contextSizeTokens: Math.min(
      INFERENCE_PROFILE.maximumContextTokens,
      status.maximum_context_tokens,
    ),
  };
}

export async function startServer(
  launcher: NativeWorkerLauncher,
  entryPath: string,
  input: SplashLaunch,
  signal: AbortSignal,
) {
  const target = resolve(input.modelPath);
  const bundle = dirname(dirname(target));
  const handle = await launcher.launch({
    workerEntryPath: entryPath,
    memoryBudgetBytes: input.memoryBudgetBytes,
    modelPath: target,
    readPaths: [
      target,
      target.replace("-00001-of-00002.gguf", "-00002-of-00002.gguf"),
      join(bundle, "draft", "config.json"),
      join(bundle, "draft", "model.safetensors"),
      join(bundle, "vision", "mmproj.gguf"),
    ],
    serverArguments: serverArguments(input),
  });
  return waitForServer(handle, signal);
}

async function waitForServer(handle: NativeWorkerHandle, signal: AbortSignal) {
  let stopped = handle.process.exitCode != null;
  let output = "";
  const record = (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-8192);
  };
  const stop = () => {
    stopped = true;
  };
  handle.process.stderr.on("data", record);
  handle.process.stdout.on("data", record);
  handle.process.once("error", stop);
  handle.process.once("close", stop);
  try {
    while (true) {
      signal.throwIfAborted();
      if (stopped) throw serverFailure(output);
      try {
        const memory = await readStatus(handle, signal);
        return Object.assign(handle, {
          memory: () => memory,
          readMemory: (current: AbortSignal) => readStatus(handle, current),
        });
      } catch (error) {
        if (!waitingForSocket(error)) throw error;
      }
      await delay(100, undefined, { signal });
    }
  } catch (error) {
    await handle.dispose();
    throw error;
  } finally {
    handle.process.stdout.off("data", record).resume();
    handle.process.stderr.off("data", record).resume();
  }
}

function waitingForSocket(error: unknown) {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ECONNREFUSED";
}
