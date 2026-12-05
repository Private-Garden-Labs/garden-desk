import { randomUUID } from "node:crypto";
import type { AuditEventInput } from "@gardendesk/shared";
import { JobIdSchema, RequestIdSchema } from "@gardendesk/shared";
import type { ImageInferencePort, ImageInspectionInput } from "./inference.js";
import { recordInferenceAudit } from "./inference-audit.js";
import {
  InferenceFailure,
  inferenceAbortFailure,
  inferenceFailureCode,
} from "./inference-errors.js";
import type { ActiveInferenceExecution } from "./inference-timeout.js";
import type { ResidentModel } from "./model-preparation.js";
import type { ModelResolver } from "./models.js";
import type { ResourceScheduler } from "./scheduler.js";
import { SlotLimiter } from "./slot-limiter.js";

type AuditAppender = (event: AuditEventInput) => void;

export abstract class ImageInferenceController {
  protected readonly active = new Map<AbortController, Promise<void>>();
  protected readonly slots = new SlotLimiter(1);
  protected closed = false;

  protected constructor(
    protected readonly models: ModelResolver,
    protected readonly scheduler: ResourceScheduler,
    protected readonly audit: AuditAppender,
    private readonly imagePort?: ImageInferencePort,
  ) {}

  protected abstract prepareModel(
    modelId: string,
    operation: "chat",
    signal: AbortSignal,
  ): Promise<ResidentModel>;
  protected abstract releaseResident(): Promise<boolean>;

  protected startExecution(signal?: AbortSignal): ActiveInferenceExecution {
    if (this.closed) throw new InferenceFailure("cancelled", "Inference supervisor closed.");
    const lifecycle = new AbortController();
    const operationSignal = AbortSignal.any([
      lifecycle.signal,
      ...(signal === undefined ? [] : [signal]),
    ]);
    let finishExecution!: () => void;
    const finished = new Promise<void>((accept) => {
      finishExecution = () => accept();
    });
    this.active.set(lifecycle, finished);
    return {
      lifecycle,
      signal: operationSignal,
      startedAt: 0,
      timeoutMs: 0,
      finish: finishExecution,
    };
  }

  protected startTimedExecution(execution: ActiveInferenceExecution, timeoutMs: number): void {
    execution.signal.throwIfAborted();
    execution.signal = AbortSignal.any([execution.signal, AbortSignal.timeout(timeoutMs)]);
    execution.startedAt = Date.now();
    execution.timeoutMs = timeoutMs;
  }

  protected finishExecution(execution: ActiveInferenceExecution): void {
    this.active.delete(execution.lifecycle);
    execution.finish();
  }

  private async executeImageInspection(
    input: ImageInspectionInput,
    execution: ActiveInferenceExecution,
  ): Promise<string> {
    if (this.imagePort === undefined)
      throw new InferenceFailure("unsupported", "image_inference_not_packaged");
    const resident = await this.prepareModel(input.modelId, "chat", execution.signal);
    try {
      const projector = await this.models.resolve(input.projectorModelId, execution.signal);
      try {
        this.startTimedExecution(execution, 300_000);
        const result = await this.imagePort.inspect({
          imagePath: input.imagePath,
          memoryBudgetBytes: resident.lease.memoryBudgetBytes,
          modelPath: resident.stagedModel.path,
          projectorPath: projector.path,
          prompt: input.prompt,
          signal: execution.signal,
        });
        return result.text;
      } finally {
        await projector.dispose();
      }
    } catch (error) {
      await this.releaseResident();
      throw error;
    }
  }

  async inspectImage(input: ImageInspectionInput, signal?: AbortSignal): Promise<string> {
    const execution = this.startExecution(signal);
    const requestId = RequestIdSchema.parse(randomUUID());
    const jobId = JobIdSchema.parse(randomUUID());
    try {
      return await this.slots.runExclusive(async () => {
        const response = await this.executeImageInspection(input, execution);
        recordInferenceAudit(this.audit, {
          operation: "vision",
          requestId,
          jobId,
          outcome: "succeeded",
        });
        return response;
      }, execution.signal);
    } catch (error) {
      const failure = execution.signal.aborted ? inferenceAbortFailure(execution.signal) : error;
      recordInferenceAudit(this.audit, {
        operation: "vision",
        requestId,
        jobId,
        outcome: "failed",
        code: inferenceFailureCode(failure),
      });
      throw failure;
    } finally {
      this.finishExecution(execution);
    }
  }
}
