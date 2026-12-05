import { randomUUID } from "node:crypto";
import { freemem } from "node:os";
import { resolve } from "node:path";
import {
  type AgentRunSnapshot,
  type AgentRunSummary,
  type AgentTrace,
  type AttachmentSummary,
  DEFAULT_THINKING_LEVEL,
  HOST_MEMORY_RESERVE_MIB,
  LOCAL_RUNTIME_ID,
  type SessionDraft,
  type ThinkingLevel,
} from "@gardendesk/shared";
import type { CodeAgentLauncher } from "@gardendesk/workers";
import type { AuditLog } from "../audit/log.js";
import { CommandLibrary } from "../commands/library.js";
import type { ConversationStore } from "../conversations/store.js";
import type { JobStore } from "../jobs/jobs.js";
import type { LawContext } from "../laws/law-library.js";
import type { InferenceService } from "../runtime/inference.js";
import type { ArtifactStore } from "../workspace/artifacts.js";
import type { DatabasePort } from "../workspace/database.js";
import { askRunQuestion, settleActiveQuestion } from "./agent-questions.js";
import { ArtifactMaterializer } from "./artifact-materialization.js";
import { prepareArtifacts } from "./artifact-results.js";
import { materializeAndAuditAttachment } from "./attachment-materialization.js";
import { AgentInputResolver } from "./inputs.js";
import { AGENT_WORKER_LIMITS } from "./limits.js";
import { MarkdownDefinitionLibrary } from "./markdown-definition-library.js";
import { runPrimaryAgent } from "./primary-run.js";
import { AgentRunCapacity } from "./run-capacity.js";
import { type ActiveRun, activeRunSnapshot, guestStartDuring } from "./service-active.js";
import { persistFailedRun, persistSuccessfulRun } from "./service-audit.js";
import { AgentImageInspector } from "./service-image.js";
import { agentHistory, inferenceRunContext } from "./service-results.js";
import { SessionSummaryQueue } from "./service-summary-queue.js";
import { AgentSessionManager } from "./session-manager.js";
import { SessionSummaryStore } from "./session-summary-store.js";
import type { AgentStore } from "./store.js";

type AgentRunOptions = { laws?: LawContext | undefined; replyLanguage?: string | undefined };

export class AgentService {
  private readonly active = new Map<string, ActiveRun>();
  private closed = false;
  private readonly artifactMaterializer: ArtifactMaterializer;
  private readonly sessions: AgentSessionManager;
  private readonly runCapacity: AgentRunCapacity;
  private readonly summaryQueue: SessionSummaryQueue;
  private readonly summaries: SessionSummaryStore;
  private readonly images: AgentImageInspector;
  // biome-ignore lint/complexity/useMaxParams: explicit ports keep security authorities visible at construction.
  constructor(
    private readonly database: DatabasePort,
    private readonly store: AgentStore,
    private readonly conversations: ConversationStore,
    private readonly jobs: JobStore,
    private readonly artifacts: ArtifactStore,
    private readonly inference: Partial<
      Pick<InferenceService, "chat" | "generate" | "inspectImage" | "modelStatus">
    >,
    launcher: CodeAgentLauncher,
    private readonly audit: AuditLog,
    guestCapacity = 1,
    private readonly definitions = new MarkdownDefinitionLibrary(resolve(process.cwd(), "prompts")),
    private readonly commands = new CommandLibrary(resolve(process.cwd(), "prompts/commands")),
  ) {
    this.artifactMaterializer = new ArtifactMaterializer(database, artifacts, audit);
    this.images = new AgentImageInspector(database, store, inference);
    this.summaries = new SessionSummaryStore(database);
    this.sessions = new AgentSessionManager(
      launcher,
      new AgentInputResolver(database, store),
      AGENT_WORKER_LIMITS,
      guestCapacity,
    );
    this.runCapacity = new AgentRunCapacity(
      Math.max(3, guestCapacity),
      () =>
        LOCAL_RUNTIME_ID === "basalt" &&
        freemem() < HOST_MEMORY_RESERVE_MIB * 1024 ** 2 + AGENT_WORKER_LIMITS.memoryBytes,
    );
    this.summaryQueue = new SessionSummaryQueue(
      inference,
      conversations,
      this.definitions,
      store,
      audit,
      this.summaries,
    );
  }
  private get persistencePorts() {
    const { audit, conversations, database, jobs, store } = this;
    return { audit, conversations, database, jobs, store };
  }
  saveDraft(sessionId: string, content: string): SessionDraft {
    return this.store.saveDraft(sessionId, content);
  }
  loadDraft(sessionId: string): SessionDraft | undefined {
    return this.store.loadDraft(sessionId);
  }
  async addAttachment(sessionId: string, path: string): Promise<AttachmentSummary> {
    if ([...this.active.values()].some((run) => run.sessionId === sessionId))
      throw new Error("agent_busy");
    const item = await this.store.addAttachment(sessionId, path);
    this.closeGuestLater(sessionId);
    this.audit.append({
      type: "attachment.added",
      outcome: "succeeded",
      metadata: { sessionId, attachmentId: item.id, byteLength: item.byteLength },
    });
    return item;
  }
  listAttachments(sessionId: string): AttachmentSummary[] {
    return this.store.listAttachments(sessionId);
  }
  async materializeAttachment(sessionId: string, attachmentId: string): Promise<string> {
    return await materializeAndAuditAttachment(this.store, this.audit, sessionId, attachmentId);
  }
  async materializeArtifact(sessionId: string, artifactId: string): Promise<string> {
    return await this.artifactMaterializer.materialize(sessionId, artifactId);
  }
  async recordArtifactOpen(sessionId: string, artifactId: string, outcome: "failed" | "succeeded") {
    this.artifactMaterializer.recordOpen(sessionId, artifactId, outcome);
  }
  async exportArtifact(sessionId: string, artifactId: string, destination: string): Promise<void> {
    await this.artifactMaterializer.export(sessionId, artifactId, destination);
  }
  async removeAttachment(sessionId: string, attachmentId: string): Promise<boolean> {
    if ([...this.active.values()].some((run) => run.sessionId === sessionId))
      throw new Error("agent_busy");
    const removed = this.store.removeAttachment(sessionId, attachmentId);
    if (removed) this.closeGuestLater(sessionId);
    this.audit.append({
      type: "attachment.removed",
      outcome: removed ? "succeeded" : "failed",
      metadata: { sessionId, attachmentId },
    });
    return removed;
  }
  private closeGuestLater(sessionId: string): void {
    void this.sessions.closeSession(sessionId).catch(() => {
      this.audit.append({ type: "agent.close_failed", outcome: "failed", metadata: { sessionId } });
    });
  }
  start(
    sessionId: string,
    task: string,
    thinking = DEFAULT_THINKING_LEVEL,
    options: AgentRunOptions = {},
  ): AgentRunSummary {
    if (this.closed) throw new Error("agent_service_closed");
    if ([...this.active.values()].some((run) => run.sessionId === sessionId))
      throw new Error("agent_busy");
    const run = this.database.transaction(() => {
      this.conversations.appendMessage(sessionId, "user", task);
      this.store.saveDraft(sessionId, "");
      const job = this.jobs.create("agent", randomUUID());
      return this.store.createRun(sessionId, job.id);
    })();
    const controller = new AbortController();
    const finished = Promise.resolve()
      .then(async () => await this.execute(run, { task, thinking, ...options }, controller.signal))
      .finally(() => {
        this.active.delete(run.jobId);
      });
    this.active.set(run.jobId, {
      controller,
      finished,
      runId: run.id,
      sessionId: run.sessionId,
      thinking: null,
      response: null,
    });
    return run;
  }
  snapshot(runId: string): AgentRunSnapshot {
    const snapshot = activeRunSnapshot(this.store, this.active.values(), runId);
    return {
      ...snapshot,
      sessionTitle: this.conversations.getTitle(snapshot.run.sessionId),
      guestStart: guestStartDuring(
        this.sessions.guestStartsFor(snapshot.run.sessionId),
        snapshot.run,
      ),
    };
  }
  settleQuestion = (runId: string, questionId: string, answers?: string[][]): boolean =>
    settleActiveQuestion(this.active, runId, questionId, answers);
  private updateActive(jobId: string, patch: Partial<ActiveRun>): void {
    const run = this.active.get(jobId);
    if (run !== undefined) Object.assign(run, patch);
  }
  listRuns(sessionId: string): AgentRunSummary[] {
    return this.store.listRuns(sessionId);
  }
  async trace(runId: string): Promise<AgentTrace> {
    return await this.store.trace.get(runId);
  }
  warmSession(sessionId: string): Promise<void> {
    if (this.closed) return Promise.reject(new Error("agent_service_closed"));
    if ([...this.active.values()].some((run) => run.sessionId === sessionId))
      return Promise.resolve();
    return this.sessions.warmSession(sessionId);
  }
  async closeSession(sessionId: string, deleteWorkspace = false): Promise<void> {
    const active = [...this.active.values()].find((run) => run.sessionId === sessionId);
    if (active !== undefined) {
      active.controller.abort(new DOMException("Session closed.", "AbortError"));
      await active.finished;
    }
    await this.summaryQueue.closeSession(sessionId);
    await this.sessions.closeSession(sessionId, deleteWorkspace);
  }
  cancel(jobId: string): boolean {
    const active = this.active.get(jobId);
    const cancelled = this.jobs.cancel(jobId) !== undefined;
    active?.controller.abort(new DOMException("Agent run cancelled.", "AbortError"));
    return cancelled;
  }
  // biome-ignore lint/complexity/noExcessiveLinesPerFunction: the run lifecycle stays linear so cleanup and terminal persistence remain paired.
  private async execute(
    run: AgentRunSummary,
    request: { task: string; thinking: ThinkingLevel } & AgentRunOptions,
    signal: AbortSignal,
  ): Promise<void> {
    const { task, thinking, laws, replyLanguage } = request;
    let releaseCapacity: (() => void) | undefined;
    let measuredContextTokens: number | undefined;
    try {
      await this.summaryQueue.waitFor(run.sessionId, signal);
      releaseCapacity = await this.runCapacity.acquire(signal);
      signal.throwIfAborted();
      this.database.transaction(() => {
        this.jobs.transition(run.jobId, "running");
        this.store.transitionRun(run.id, { state: "running" });
        this.store.appendEvent(
          run.id,
          "run.started",
          "Offline limits: live read-only source, 120 seconds per guest execution, 4 CPUs, 1 GiB memory, and a persistent 128 MiB workspace.",
        );
      })();
      const command = this.commands.resolve(task);
      if (command?.agent !== undefined) this.store.setRunAgent(run.id, command.agent);
      const messages = this.conversations.listMessages(run.sessionId);
      const anchored = this.summaries.load(run.sessionId);
      const chat = this.inference.chat?.bind(this.inference);
      if (chat === undefined) throw new Error("agent_chat_unavailable");
      const result = await runPrimaryAgent({
        reviewCommand: () => this.commands.resolve("/review"),
        ...(command === undefined ? {} : { command }),
        chat: async (...args) => {
          if (this.runCapacity.overLimit) {
            releaseCapacity?.();
            releaseCapacity = await this.runCapacity.acquire(signal);
          }
          return await chat(...args);
        },
        contextTokens: "auto",
        database: this.database,
        definitions: this.definitions,
        history: agentHistory(messages, anchored),
        inspectImage: this.images.forRun(run.sessionId, signal),
        jobs: this.jobs,
        ...(laws === undefined ? {} : { laws }),
        ...(await inferenceRunContext(this.inference)),
        onThinking: (thinking) => this.updateActive(run.jobId, { thinking }),
        onResponse: (response) => this.updateActive(run.jobId, { response }),
        onSessionTitle: (title) => this.conversations.setInitialTitle(run.sessionId, title),
        onContext: (contextUsedTokens, contextAllocatedTokens, measured) => {
          if (measured) measuredContextTokens = contextAllocatedTokens;
          this.store.setContext(run.id, contextUsedTokens, contextAllocatedTokens);
        },
        askQuestion: async (questions) => {
          releaseCapacity?.();
          releaseCapacity = undefined;
          try {
            return await askRunQuestion({
              active: this.active,
              store: this.store,
              run,
              signal,
              questions,
            });
          } finally {
            releaseCapacity = await this.runCapacity.acquire(signal);
          }
        },
        run,
        sessions: this.sessions,
        signal,
        store: this.store,
        task,
        thinking,
        ...(replyLanguage === undefined ? {} : { replyLanguage }),
      });
      this.updateActive(run.jobId, { thinking: null });
      const deliverables = await prepareArtifacts(
        result.artifacts,
        result.executions,
        this.artifacts,
        async (path) => await this.sessions.readWorkspaceFile(run.sessionId, path),
      );
      persistSuccessfulRun(this.persistencePorts, run, result, deliverables);
      if (command === undefined || command.workflow === "agent")
        this.summaryQueue.enqueue(run, signal, measuredContextTokens);
    } catch (error) {
      this.updateActive(run.jobId, { thinking: null, response: null });
      persistFailedRun(this.persistencePorts, run, signal, error);
    } finally {
      releaseCapacity?.();
    }
  }
  async close(): Promise<void> {
    this.closed = true;
    const active = [...this.active.values()];
    for (const run of active) run.controller.abort(new DOMException("Core closed.", "AbortError"));
    await Promise.all(active.map((run) => run.finished));
    await this.summaryQueue.close();
    await this.sessions.close();
  }
}
