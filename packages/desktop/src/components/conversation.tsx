import type {
  AgentArtifactSummary,
  AgentRunPerformance,
  AgentRunSummary,
  AttachmentSummary,
  CommandSummary,
  ModelLoadProgress,
} from "@gardendesk/shared";
import { useLayoutEffect, useRef } from "react";
import type { ArtifactSaveResult } from "../artifact-actions.js";
import { currentLocale, t } from "../i18n/index.js";
import en from "../i18n/locales/en.json";
import type { TimelineItem } from "../state.js";
import { EmptyConversation } from "./empty-conversation.js";
import { attachmentsByUserMessage } from "./message-attachments.js";
import { type OrderedEntry, TimelineEntries } from "./timeline-entries.js";

interface ConversationProps {
  artifacts: AgentArtifactSummary[];
  attachments?: AttachmentSummary[];
  commands?: CommandSummary[];
  folderFileNames?: string[];
  folderName?: string | undefined;
  ready: boolean;
  timeline: TimelineItem[];
  onSuggestion(text: string): void;
  onOpenAttachment?: ((attachmentId: string) => void) | undefined;
  onOpenArtifact?: ((artifact: AgentArtifactSummary) => Promise<void>) | undefined;
  onSaveArtifact?: ((artifact: AgentArtifactSummary) => Promise<ArtifactSaveResult>) | undefined;
  nativeActionMessage?: string | undefined;
  onSelectStep?: ((stepId: string | undefined) => void) | undefined;
  selectedStepId?: string | undefined;
  performance: AgentRunPerformance | null;
  runId: string | undefined;
  loadProgress?: ModelLoadProgress | undefined;
  thinkingByStep?: Readonly<Record<string, string>> | undefined;
  working?: boolean | undefined;
  activeRunState?: string | undefined;
  childRuns?: AgentRunSummary[];
  onOpenChild?: ((run: AgentRunSummary) => void) | undefined;
  hidden?: boolean;
}

const HIDDEN_CONVERSATION_EVENTS = new Set([
  "run.started",
  "assistant.completed",
  "question.asked",
  "question.answered",
]);

function showsInConversation(item: TimelineItem): boolean {
  return item.kind !== "activity" || !HIDDEN_CONVERSATION_EVENTS.has(item.eventType ?? "");
}

function conversationEntries(
  timeline: TimelineItem[],
  runId: string | undefined,
  progress?: ModelLoadProgress,
): OrderedEntry[] {
  const entries: OrderedEntry[] = timeline
    .filter(showsInConversation)
    .map((item, order) => ({ createdAt: item.createdAt, item, kind: "timeline", order }));
  if (progress) {
    const step = entries.findLast(
      ({ item }) => item.runId === runId && item.eventType === "inference.started",
    );
    if (step?.item.text === en["step.loadingModel"]) {
      const label = {
        preparing: "model.preparingFiles",
        loading: "step.loadingModel",
        warming: "model.warming",
      } as const;
      const percent = (progress.percent / 100).toLocaleString(currentLocale(), {
        style: "percent",
      });
      step.item = { ...step.item, text: `${t(label[progress.phase])} ${percent}` };
    }
  }
  return entries.sort(
    (left, right) => left.createdAt.localeCompare(right.createdAt) || left.order - right.order,
  );
}

export function isNearConversationBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
): boolean {
  return scrollHeight - scrollTop - clientHeight <= 48;
}

// biome-ignore lint/complexity/noExcessiveLinesPerFunction: one conversation composition boundary; entries and metrics live in timeline-entries.
export function Conversation({
  artifacts,
  attachments = [],
  commands = [],
  folderFileNames = [],
  folderName,
  ready,
  timeline,
  onSuggestion,
  onOpenAttachment = () => undefined,
  onOpenArtifact = async () => undefined,
  onSaveArtifact = async () => "failed",
  nativeActionMessage,
  onSelectStep = () => undefined,
  selectedStepId,
  performance,
  runId,
  loadProgress,
  thinkingByStep = {},
  activeRunState,
  working = activeRunState === "queued" || activeRunState === "running",
  childRuns = [],
  onOpenChild,
  hidden = false,
}: ConversationProps) {
  const entries = conversationEntries(timeline, runId, working ? loadProgress : undefined);
  const scrollContainer = useRef<HTMLElement>(null);
  const followsLatest = useRef(true);
  const savedScroll = useRef(0);
  const wasHidden = useRef(false);
  useLayoutEffect(() => {
    if (hidden) {
      wasHidden.current = true;
      return;
    }
    const container = scrollContainer.current;
    if (container === null) return;
    if (wasHidden.current) {
      container.scrollTop = savedScroll.current;
      wasHidden.current = false;
      return;
    }
    if (followsLatest.current) container.scrollTop = container.scrollHeight;
    savedScroll.current = container.scrollTop;
  });
  if (entries.length === 0) {
    return (
      <EmptyConversation
        attachmentNames={attachments.map((attachment) => attachment.name)}
        commands={commands}
        folderFileNames={folderFileNames}
        folderName={folderName}
        onSuggestion={onSuggestion}
        ready={ready}
      />
    );
  }
  const lastAssistantId = timeline.findLast((item) => item.kind === "assistant")?.id;
  return (
    <section
      aria-label={t("conversation.label")}
      aria-live="polite"
      className="conversation-scroll"
      hidden={hidden}
      onScroll={(event) => {
        if (hidden) return;
        const container = event.currentTarget;
        savedScroll.current = container.scrollTop;
        followsLatest.current = isNearConversationBottom(
          container.scrollTop,
          container.clientHeight,
          container.scrollHeight,
        );
      }}
      ref={scrollContainer}
    >
      <div className="timeline">
        <TimelineEntries
          artifacts={artifacts}
          childRuns={childRuns}
          onOpenChild={onOpenChild}
          attachmentsByMessage={attachmentsByUserMessage(timeline, attachments)}
          entries={entries}
          lastAssistantId={lastAssistantId}
          nativeActionMessage={nativeActionMessage}
          onOpenArtifact={onOpenArtifact}
          performance={performance}
          runId={runId}
          onOpenAttachment={onOpenAttachment}
          onSaveArtifact={onSaveArtifact}
          onSelectStep={onSelectStep}
          selectedStepId={selectedStepId}
          working={working}
          activeRunState={activeRunState}
          activeRunDurationMs={performance?.totalDurationMs}
          thinkingByStep={thinkingByStep}
        />
      </div>
    </section>
  );
}
