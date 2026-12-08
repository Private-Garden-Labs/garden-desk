import { dirname, join, resolve } from "node:path";
import {
  HOST_MEMORY_RESERVE_MIB,
  INFERENCE_PROFILE,
  LOCAL_RUNTIME_ID,
  type LocalRuntimeId,
  type ModelPlacement,
  runtimeModels,
} from "@gardendesk/shared";
import type { NativeWorkerLauncher } from "../native/launcher.js";
import { MacOsNativeWorkerLauncher } from "../native/macos.js";
import { WindowsNativeWorkerLauncher } from "../native/windows.js";

export interface ServerLaunch {
  modelPath: string;
  memoryBudgetBytes: number;
  contextTokens: number | "auto";
  placement?: ModelPlacement;
}

interface RuntimeOptions {
  workspace?: string;
  runtimePath?: string | undefined;
  helperPath?: string | undefined;
}
interface RuntimeAdapter {
  unavailable: string;
  defaultPlacement(memoryBudgetBytes: number): ModelPlacement;
  launcher(options: RuntimeOptions): Promise<NativeWorkerLauncher | undefined>;
  readPaths(target: string): string[];
  arguments(input: ServerLaunch, context: string, placement: ModelPlacement): string[];
  reportsGpuAllocation: boolean;
}

export const runtimeAdapters = {
  splash: {
    defaultPlacement: (memoryBudgetBytes) => ({
      expertsInRam: memoryBudgetBytes >= 36 * 1024 ** 3,
      ngramOnSsd: true,
    }),
    unavailable: "This runtime requires an Apple silicon Mac.",
    async launcher({ workspace, runtimePath }) {
      if (process.platform !== "darwin" || process.arch !== "arm64") return undefined;
      return new MacOsNativeWorkerLauncher(
        workspace ? [workspace] : [],
        runtimePath && resolve(runtimePath),
      );
    },
    readPaths(target) {
      const bundle = dirname(dirname(target));
      return [
        target,
        target.replace("-00001-of-00002.gguf", "-00002-of-00002.gguf"),
        join(bundle, "draft", "config.json"),
        join(bundle, "draft", "model.safetensors"),
        join(bundle, "vision", "mmproj.gguf"),
      ];
    },
    arguments: (input, context, placement) => [
      "--model",
      runtimeModels.splash.serverModel,
      "--expert-memory",
      placement.expertsInRam ? "off" : "auto",
      "--ple-memory",
      placement.ngramOnSsd ? "256M" : "off",
      "--max-memory",
      String(input.memoryBudgetBytes),
      "--max-context",
      context,
      "--max-concurrent-requests",
      "1",
      "--no-webui",
    ],
    reportsGpuAllocation: true,
  },
  basalt: {
    defaultPlacement: () => ({ expertsInRam: true, ngramOnSsd: true }),
    unavailable: "This Windows runtime requires an NVIDIA GPU with CUDA compute capability 12.0.",
    launcher: ({ helperPath, runtimePath }) =>
      WindowsNativeWorkerLauncher.detect(
        helperPath && resolve(helperPath),
        runtimePath && resolve(runtimePath),
      ),
    readPaths: (target) => [target],
    arguments: (input, context, placement) => [
      "--model",
      input.modelPath,
      "--gpu",
      "0",
      "--kv",
      "int8",
      "--max-context",
      context,
      "--kv-resident",
      context,
      "--max-running",
      "1",
      "--conversation-cache-mib",
      String(Math.min(6144, Math.floor(input.memoryBudgetBytes / (4 * 1024 ** 2)))),
      "--conversation-cache-slots",
      "2",
      "--conversation-cache-min-free-mib",
      String(HOST_MEMORY_RESERVE_MIB),
      "--prefill",
      "1024",
      "--mmap-experts",
      ...(placement.expertsInRam ? ["--resident-cpu-experts"] : []),
      "--expert-cache",
      "auto",
      "--ple-io",
      placement.ngramOnSsd ? "direct" : "ram",
      "--vision",
      "--grammar",
      "on",
      "--more-samplers",
      "on",
    ],
    reportsGpuAllocation: false,
  },
} satisfies Record<LocalRuntimeId, RuntimeAdapter>;

export const localRuntime: RuntimeAdapter = runtimeAdapters[LOCAL_RUNTIME_ID];

export function serverArguments(input: ServerLaunch, adapter: RuntimeAdapter = localRuntime) {
  const tokens =
    input.contextTokens === "auto" ? INFERENCE_PROFILE.defaultContextTokens : input.contextTokens;
  return adapter.arguments(
    input,
    String(tokens),
    input.placement ?? adapter.defaultPlacement(input.memoryBudgetBytes),
  );
}
