import { dirname, join } from "node:path";
import {
  INFERENCE_PROFILE,
  type InferenceWorkerRequest,
  type InferenceWorkerResponse,
  InferenceWorkerResponseSchema,
  type ModelPlacement,
} from "@gardendesk/shared";
import { NativeWorkerLaunchError, type NativeWorkerLauncher } from "../native/launcher.js";
import { inspectServerImage, type VisionExecution } from "../vision/client.js";
import { recordDevelopmentHostFailure } from "./development-diagnostics.js";
import { waitForDevelopmentHostRecord } from "./development-host-record-wait.js";
import {
  type InferenceExecution,
  InferenceWorkerError,
  ResidentWorker,
} from "./resident-worker.js";
import { localRuntime, type ServerLaunch } from "./runtime-adapter.js";
import { chatBody, completeChat } from "./server-chat.js";
import { ServerError } from "./server-http.js";
import { startServer, trackContext } from "./server-runtime.js";

export { type InferenceExecution, InferenceWorkerError } from "./resident-worker.js";

type ModelRequest = Exclude<InferenceWorkerRequest, { operation: "probe" }>;
function boundedFailure(error: unknown): Error {
  if (
    error instanceof InferenceWorkerError ||
    error instanceof ServerError ||
    error instanceof NativeWorkerLaunchError
  )
    return error;
  if (error instanceof Error && error.message === "generation_token_limit") return error;
  return new ServerError("malformed_worker_message");
}
interface ResidentServer {
  handle: Awaited<ReturnType<typeof startServer>>;
  launch: ServerLaunch & { placement: ModelPlacement };
}

function interruption(signal: AbortSignal): InferenceWorkerError {
  const reason = signal.reason;
  const timeout =
    reason instanceof Error &&
    (reason.name === "TimeoutError" || ("code" in reason && reason.code === "timeout"));
  return new InferenceWorkerError(
    timeout ? "timeout" : "cancelled",
    timeout ? "Inference timed out." : "Inference cancelled.",
  );
}

export class InferenceWorkerClient {
  private resident: ResidentServer | undefined;
  private encoder: { path: string; worker: ResidentWorker } | undefined;
  private busy = false;
  constructor(
    private readonly launcher: NativeWorkerLauncher,
    private readonly workerEntryPath: string,
    private readonly getPlacement: (
      budget: number,
    ) => ModelPlacement = localRuntime.defaultPlacement,
  ) {}

  residentPlacement() {
    return this.resident?.launch.placement;
  }

  async restart(signal = AbortSignal.timeout(300_000)): Promise<boolean> {
    const current = this.resident;
    if (this.busy || !current) return false;
    this.busy = true;
    try {
      await this.dropServer();
      await this.start(
        { ...current.launch, placement: this.getPlacement(current.launch.memoryBudgetBytes) },
        signal,
      );
      return true;
    } finally {
      this.busy = false;
    }
  }

  async unload(): Promise<boolean> {
    if (this.busy) return false;
    const loaded = this.resident !== undefined || this.encoder !== undefined;
    await this.dropServer();
    await this.encoder?.worker.dispose();
    this.encoder = undefined;
    return loaded;
  }

  private async dropServer() {
    const current = this.resident;
    this.resident = undefined;
    await current?.handle.dispose();
  }

  private async start(launch: ResidentServer["launch"], signal: AbortSignal) {
    const handle = await startServer(this.launcher, this.workerEntryPath, launch, signal);
    const resident = { launch, handle };
    this.resident = resident;
    handle.process.once("close", () => {
      if (this.resident === resident) this.resident = undefined;
      void handle.dispose();
    });
    return resident;
  }

  private async embed(
    execution: InferenceExecution,
    request: Extract<ModelRequest, { operation: "embed" }>,
    signal: AbortSignal,
  ) {
    const path = execution.modelPath;
    if (!path) throw new ServerError("invalid_argument");
    if (this.encoder?.path !== path) {
      await this.encoder?.worker.dispose();
      const handle = await this.launcher.launch({
        workerEntryPath: this.workerEntryPath,
        modelPath: path,
        memoryBudgetBytes: execution.memoryBudgetBytes,
        readPaths: [path, join(dirname(path), "tokenizer.json")],
      });
      this.encoder = { path, worker: new ResidentWorker(handle) };
    }
    return this.encoder.worker.execute(request, signal);
  }

  async execute(execution: InferenceExecution): Promise<InferenceWorkerResponse> {
    const signal = AbortSignal.any([
      AbortSignal.timeout(execution.timeoutMs),
      ...(execution.signal === undefined ? [] : [execution.signal]),
    ]);
    if (signal.aborted) throw interruption(signal);
    const request = execution.request;
    if (request.operation === "probe") return await this.probe(execution, request, signal);
    if (this.busy) throw new InferenceWorkerError("worker_crash", "Inference worker is busy.");
    this.busy = true;
    try {
      if (request.operation === "embed") return await this.embed(execution, request, signal);
      const resident = await this.prepare(execution, request, signal);
      return await this.complete(execution, request, resident, signal);
    } catch (error) {
      const failure = signal.aborted ? interruption(signal) : boundedFailure(error);
      await this.releaseFailed(request.operation, failure);
      throw failure;
    } finally {
      this.busy = false;
    }
  }

  private async releaseFailed(operation: ModelRequest["operation"], failure: Error) {
    if (operation === "embed") {
      await this.encoder?.worker.dispose();
      this.encoder = undefined;
      return;
    }
    if (failure.message === "generation_token_limit") return;
    if (
      failure instanceof InferenceWorkerError &&
      failure.code === "cancelled" &&
      (await this.resident?.handle.confirmCancellation())
    )
      return;
    await this.dropServer();
  }

  private async probe(
    execution: InferenceExecution,
    request: Extract<InferenceWorkerRequest, { operation: "probe" }>,
    signal: AbortSignal,
  ) {
    const handle = await this.launcher.launch({
      workerEntryPath: this.workerEntryPath,
      memoryBudgetBytes: execution.memoryBudgetBytes,
    });
    const worker = new ResidentWorker(handle);
    try {
      if (signal.aborted) throw interruption(signal);
      return await worker.execute(request, signal);
    } finally {
      await worker.dispose();
    }
  }

  async inspect(input: VisionExecution): Promise<{ text: string }> {
    input.signal.throwIfAborted();
    if (this.busy) throw new InferenceWorkerError("worker_crash", "Inference worker is busy.");
    this.busy = true;
    try {
      const request = { operation: "chat", contextSize: "auto" } as const;
      const resident = await this.prepare(input, request, input.signal);
      return await inspectServerImage(resident.handle, input);
    } finally {
      this.busy = false;
    }
  }

  private async prepare(
    execution: Pick<InferenceExecution, "modelPath" | "memoryBudgetBytes">,
    request: Pick<ModelRequest, "operation" | "contextSize">,
    signal: AbortSignal,
  ): Promise<ResidentServer> {
    const modelPath = execution.modelPath;
    if (modelPath === undefined) throw new ServerError("invalid_argument");
    const current = this.resident;
    if (
      current?.launch.modelPath === modelPath &&
      current.launch.contextTokens === request.contextSize
    )
      return current;
    await this.dropServer();
    try {
      return await this.start(
        {
          modelPath,
          contextTokens: request.contextSize,
          memoryBudgetBytes: execution.memoryBudgetBytes,
          placement: this.getPlacement(execution.memoryBudgetBytes),
        },
        signal,
      );
    } catch (error) {
      if (
        signal.aborted ||
        error instanceof ServerError ||
        error instanceof NativeWorkerLaunchError
      )
        throw error;
      if (globalThis.__GARDEN_DESK_DEVELOPMENT_BUILD__ === true)
        await waitForDevelopmentHostRecord(
          recordDevelopmentHostFailure("worker_launch", request.operation, error),
        );
      throw new InferenceWorkerError("worker_crash", "Inference worker stopped.");
    }
  }

  private memory(budgetBytes: number, contextLimitTokens: number) {
    const gpu = this.launcher.gpu;
    return {
      budgetBytes,
      backend: gpu?.backend ?? "cpu",
      gpuMemoryKind: gpu?.memoryKind ?? "unified",
      selectedDeviceCount: gpu ? 1 : 0,
      ...(gpu?.detectedMemoryBytes === undefined
        ? {}
        : { detectedGpuMemoryBytes: gpu.detectedMemoryBytes }),
      contextLimitTokens,
      contextLimitReason: "certified_standard",
      sequenceCount: 1,
    };
  }

  private async complete(
    execution: InferenceExecution,
    request: Exclude<ModelRequest, { operation: "embed" }>,
    resident: ResidentServer,
    signal: AbortSignal,
  ) {
    const { handle } = resident;
    const base = {
      protocolVersion: 2,
      requestId: request.requestId,
      status: "ok",
      operation: request.operation,
      memory: {
        ...this.memory(
          execution.memoryBudgetBytes,
          request.contextSize === "auto"
            ? INFERENCE_PROFILE.defaultContextTokens
            : request.contextSize,
        ),
        ...handle.memory(),
      },
    };
    const tracking = new AbortController();
    const contextSignal = AbortSignal.any([signal, tracking.signal]);
    if (execution.onContext)
      void trackContext(handle, contextSignal, execution.onContext).catch(() => undefined);
    const result = await completeChat(
      handle,
      chatBody(request, execution),
      signal,
      execution,
    ).finally(() => tracking.abort());
    Object.assign(base.memory, await handle.readMemory(signal));
    if (request.operation === "chat")
      return InferenceWorkerResponseSchema.parse({ ...base, ...result });
    if (result.stopReason === "maxTokens") throw new Error("generation_token_limit");
    return InferenceWorkerResponseSchema.parse({
      ...base,
      value: JSON.parse(result.text),
      performance: result.performance,
    });
  }
}
