import type { AuditEventInput, InferenceWorkerRequest, ModelPlacement } from "@gardendesk/shared";
import type { InferenceDiagnosticOperation } from "@gardendesk/workers";
import type {
  ChatInput,
  EmbeddingInput,
  GenerationInput,
  GenerationRequestIdentity,
  ImageInferencePort,
  InferencePort,
  InferenceService,
  InferenceStreamCallbacks,
} from "./inference.js";
import { recordInferenceAudit } from "./inference-audit.js";
import {
  InferenceFailure,
  inferenceAbortFailure,
  inferenceFailureCode,
  inferenceFailurePreservesResident,
} from "./inference-errors.js";
import { type ActiveInferenceExecution, inferenceTimeoutMs } from "./inference-timeout.js";
import type { ModelPlacementSettings } from "./model-placement.js";
import {
  type ResidentModel,
  releaseResidentModel,
  stageResidentModel,
} from "./model-preparation.js";
import {
  DEFAULT_MODEL_ID,
  generationMeasurements,
  lastKnownContext,
  modelRuntimeStatus,
  overallLoadProgress,
} from "./model-status.js";
import type { ModelResolver } from "./models.js";
import type { ResourceScheduler } from "./scheduler.js";
import { AsyncSerial } from "./serial.js";
import { ImageInferenceController } from "./supervisor-image.js";
import {
  createChatWorkerRequest,
  createEmbedWorkerRequest,
  createGenerateWorkerRequest,
  expectChatResponse,
  expectEmbedResponse,
  expectGenerateResponse,
} from "./supervisor-requests.js";

type AuditAppender = (event: AuditEventInput) => void;
type ResourceLease = ReturnType<ResourceScheduler["reserve"]>;
type StagedModel = Awaited<ReturnType<ModelResolver["resolve"]>>;
export class InferenceSupervisor extends ImageInferenceController implements InferenceService {
  private readonly residency = new AsyncSerial();
  private measurements: Parameters<typeof modelRuntimeStatus>[2] = {};
  private resident: ResidentModel | undefined;
  private encoder: ResidentModel | undefined;
  // biome-ignore lint/complexity/useMaxParams: explicit ports keep inference authorities visible.
  constructor(
    private readonly port: InferencePort,
    models: ModelResolver,
    scheduler: ResourceScheduler,
    audit: AuditAppender,
    imagePort?: ImageInferencePort,
    private readonly placement?: ModelPlacementSettings,
  ) {
    super(models, scheduler, audit, imagePort);
  }
  private async execute(
    request: InferenceWorkerRequest,
    execution: ActiveInferenceExecution,
    lease: ResourceLease,
    options: InferenceStreamCallbacks & { stagedModel?: StagedModel },
  ) {
    const { stagedModel: model, ...streams } = options;
    const response = await this.port.execute({
      request,
      ...(model === undefined ? {} : { modelPath: model.path, modelByteLength: model.byteLength }),
      memoryBudgetBytes: lease.memoryBudgetBytes,
      timeoutMs: Math.max(1, execution.timeoutMs - (Date.now() - execution.startedAt)),
      signal: execution.signal,
      ...streams,
    });
    if (response.status === "error") {
      throw new InferenceFailure(response.error.code, response.error.message);
    }
    if (response.operation !== request.operation) {
      throw new InferenceFailure(
        "malformed_worker_message",
        "Inference response operation mismatch.",
      );
    }
    if (response.operation === "generate" || response.operation === "chat") {
      this.measurements = generationMeasurements(response.memory);
      if (response.memory.sequenceCount !== undefined)
        this.slots.setCapacity(response.memory.sequenceCount);
    }
    recordInferenceAudit(this.audit, {
      operation: request.operation,
      requestId: request.requestId,
      jobId: request.jobId,
      outcome: "succeeded",
    });
    return response;
  }
  protected async prepareModel(
    modelId: string,
    operation: InferenceDiagnosticOperation,
    signal: AbortSignal,
  ) {
    const ports = { models: this.models, scheduler: this.scheduler };
    if (operation === "embed") {
      this.encoder ??= await stageResidentModel(ports, modelId, operation, signal);
      return this.encoder;
    }
    if (this.resident?.modelId === modelId && this.resident.operation === operation) {
      return this.resident;
    }
    if (this.resident !== undefined) await this.releaseResident();
    this.resident = await stageResidentModel(ports, modelId, operation, signal);
    return this.resident;
  }
  protected async releaseResident(): Promise<boolean> {
    const { resident, encoder } = this;
    this.resident = undefined;
    this.encoder = undefined;
    this.measurements = lastKnownContext(this.measurements);
    const unloaded = await this.port.unload();
    await releaseResidentModel(encoder);
    if (resident === undefined) return unloaded;
    await releaseResidentModel(resident);
    return true;
  }
  private async resources(request: InferenceWorkerRequest, signal: AbortSignal) {
    if (request.operation === "probe") {
      return { lease: this.scheduler.reserve(request.operation), stagedModel: undefined };
    }
    // Serialize preparation while generation stays parallel across resident context sequences.
    const resident = await this.residency.run(
      () => this.prepareModel(request.modelId, request.operation, signal),
      signal,
    );
    return { lease: resident.lease, stagedModel: resident.stagedModel };
  }
  private async executeOne(
    request: InferenceWorkerRequest,
    execution: ActiveInferenceExecution,
    streams: InferenceStreamCallbacks = {},
  ) {
    let resourcesPrepared = false;
    let lease: ResourceLease | undefined;
    try {
      const resources = await this.resources(request, execution.signal);
      lease = resources.lease;
      resourcesPrepared = true;
      this.startTimedExecution(execution, inferenceTimeoutMs(request));
      const response = await this.execute(request, execution, resources.lease, {
        ...(resources.stagedModel === undefined ? {} : { stagedModel: resources.stagedModel }),
        ...streams,
      });
      return { response, lease: resources.lease };
    } catch (error) {
      if (
        resourcesPrepared &&
        request.operation !== "probe" &&
        !inferenceFailurePreservesResident(error, request.operation)
      ) {
        await this.releaseResident();
      }
      if (request.operation === "probe") lease?.release();
      throw error;
    }
  }
  private async run(
    request: InferenceWorkerRequest,
    options: InferenceStreamCallbacks & {
      signal?: AbortSignal;
      priority?: "primary" | "secondary";
    } = {},
  ) {
    const { signal, priority = "primary", ...streams } = options;
    const execution = this.startExecution(signal);
    let lease: ResourceLease | undefined;
    try {
      const result = await this.slots.run(
        async () => await this.executeOne(request, execution, streams),
        { signal: execution.signal, priority },
      );
      lease = result.lease;
      return result.response;
    } catch (error) {
      const failure = execution.signal.aborted ? inferenceAbortFailure(execution.signal) : error;
      recordInferenceAudit(this.audit, {
        operation: request.operation,
        requestId: request.requestId,
        jobId: request.jobId,
        outcome: "failed",
        code: inferenceFailureCode(failure),
      });
      throw failure;
    } finally {
      if (request.operation === "probe") lease?.release();
      this.finishExecution(execution);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const active = [...this.active.entries()];
    for (const [controller] of active) {
      controller.abort(new InferenceFailure("cancelled", "Inference supervisor closed."));
    }
    await Promise.all(active.map(([, finished]) => finished));
    await this.releaseResident();
  }

  async modelStatus() {
    const resident = this.port.residentPlacement?.();
    const loaded = (this.port.residentPlacement ? resident : this.resident) !== undefined;
    const loadProgress = overallLoadProgress(this.port.loadProgress ?? this.models.loadProgress);
    return {
      ...modelRuntimeStatus(this.active.size > 0, loaded, this.measurements),
      ...(loadProgress && { state: "loading" as const, loadProgress }),
      ...(this.placement === undefined ? {} : { placement: this.placement.status(resident) }),
    };
  }

  async setModelPlacement(key: keyof ModelPlacement, enabled: boolean) {
    if (!this.placement)
      throw new InferenceFailure("unsupported", "Model placement is unavailable.");
    await this.placement.set(key, enabled);
    return this.modelStatus();
  }

  async restartModel() {
    if (this.active.size > 0) throw new InferenceFailure("workspace_busy", "The model is in use.");
    const execution = this.startExecution();
    try {
      await this.slots.runExclusive(async () => {
        if (!this.placement?.status(this.port.residentPlacement?.()).restartRequired) return;
        this.startTimedExecution(execution, 300_000);
        try {
          if (!(await this.port.restart?.(execution.signal)))
            throw new InferenceFailure("worker_crash", "The model could not restart.");
          this.measurements = lastKnownContext(this.measurements);
        } catch (error) {
          await this.releaseResident();
          throw error;
        }
      }, execution.signal);
    } finally {
      this.finishExecution(execution);
    }
    return this.modelStatus();
  }

  async unloadModel(): Promise<boolean> {
    if (this.active.size > 0) return false;
    const unloaded = await this.releaseResident();
    this.audit({
      type: "inference.model_unloaded",
      outcome: unloaded ? "succeeded" : "failed",
      metadata: { modelId: DEFAULT_MODEL_ID },
    });
    return unloaded;
  }

  async generate(
    input: GenerationInput,
    signal?: AbortSignal,
    onThinkingDelta?: (text: string) => void,
    identity?: GenerationRequestIdentity,
  ) {
    const response = await this.run(createGenerateWorkerRequest(input, identity), {
      ...(signal === undefined ? {} : { signal }),
      ...(onThinkingDelta === undefined ? {} : { onThinkingDelta }),
    });
    return expectGenerateResponse(response);
  }

  async chat(
    input: ChatInput,
    signal?: AbortSignal,
    streams?: InferenceStreamCallbacks,
    identity?: GenerationRequestIdentity,
  ) {
    const response = await this.run(createChatWorkerRequest(input, identity), {
      ...(signal === undefined ? {} : { signal }),
      ...streams,
      priority: identity?.priority ?? "primary",
    });
    return expectChatResponse(response);
  }

  async embed(input: EmbeddingInput, signal?: AbortSignal) {
    const response = await this.run(createEmbedWorkerRequest(input), {
      ...(signal === undefined ? {} : { signal }),
    });
    return expectEmbedResponse(response);
  }
}
