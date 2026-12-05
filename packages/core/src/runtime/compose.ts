import { fileURLToPath } from "node:url";
import {
  INFERENCE_PROFILE,
  type InferenceProfile,
  InferenceProfileSchema,
} from "@gardendesk/shared";
import { InferenceWorkerClient, LocalVisionClient, localRuntime } from "@gardendesk/workers";
import type { AuditLog } from "../audit/log.js";
import type { WorkspaceScope } from "../workspace/scope.js";
import { resolveAgentSessionCapacity, resolveInferenceHardwarePolicy } from "./hardware.js";
import { ModelPlacementSettings } from "./model-placement.js";
import { ModelResolver } from "./models.js";
import { ResourceScheduler } from "./scheduler.js";
import { InferenceSupervisor } from "./supervisor.js";

interface InferenceCompositionOptions {
  modelStoreDir: string;
  profile: InferenceProfile;
  workerEntryPath?: string;
  inferenceRuntimePath?: string;
  inferenceHelperPath?: string;
}

function unavailableResult(message: string) {
  return {
    service: unavailableInference(message),
    available: false,
    agentSessionCapacity: 0,
  } as const;
}

export function unavailableInference(message?: string) {
  const unsupported = async (): Promise<never> => {
    throw Object.assign(new Error("inference_not_packaged"), { code: "unsupported" });
  };
  return {
    generate: unsupported,
    chat: unsupported,
    embed: unsupported,
    inspectImage: unsupported,
    async modelStatus() {
      return {
        modelId: INFERENCE_PROFILE.modelId,
        name: INFERENCE_PROFILE.name,
        state: message === undefined ? ("unloaded" as const) : ("unsupported" as const),
        thinkingSupported: true,
        ...(message === undefined ? {} : { message }),
      };
    },
    setModelPlacement: unsupported,
    restartModel: unsupported,
    unloadModel: async () => false,
    async close() {},
  };
}

export async function createInferenceService(
  options: InferenceCompositionOptions,
  scope: WorkspaceScope,
  audit: AuditLog,
) {
  const profile = InferenceProfileSchema.parse(options.profile);
  const policy = resolveInferenceHardwarePolicy(profile);
  if (!policy.supported) return unavailableResult(policy.message);
  const agentSessionCapacity = resolveAgentSessionCapacity(policy.memoryBudgetBytes);
  if (agentSessionCapacity === 0)
    return unavailableResult("This computer does not have enough memory to run Garden Desk.");
  const modelResolver = await ModelResolver.open(options.modelStoreDir);
  const workerEntryPath =
    options.workerEntryPath ??
    fileURLToPath(new URL("../../../workers/dist/inference/worker.js", import.meta.url));
  const placement = await ModelPlacementSettings.open(
    scope,
    localRuntime.defaultPlacement(policy.memoryBudgetBytes),
  );
  const launcher = await localRuntime.launcher({
    workspace: scope.root,
    helperPath: options.inferenceHelperPath,
    runtimePath: options.inferenceRuntimePath,
  });
  if (!launcher) return unavailableResult(localRuntime.unavailable);
  const vision = new LocalVisionClient(launcher, workerEntryPath, placement.get);
  return {
    service: new InferenceSupervisor(
      new InferenceWorkerClient(launcher, workerEntryPath, placement.get),
      modelResolver,
      new ResourceScheduler(policy.memoryBudgetBytes),
      (event) => audit.append(event),
      vision,
      placement,
    ),
    available: true,
    agentSessionCapacity,
  } as const;
}
