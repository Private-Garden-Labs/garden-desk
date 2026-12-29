import type {
  AgentArtifactSummary,
  AgentRunPerformance,
  AttachmentSummary,
} from "@gardendesk/shared";
import { useEffect, useRef, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math-extended";
import type { ArtifactSaveResult } from "../artifact-actions.js";
import { t } from "../i18n/index.js";
import { rehypeLawCitations } from "../law-citations.js";
import { openCitation, useCitationIndex } from "../side-panel.js";
import type { TimelineItem } from "../state.js";
import { stableStreamingMarkdown } from "../streaming-markdown.js";
import { thinkingLabel } from "./effort-control.js";
import { GeneratedFiles } from "./generated-files.js";
import { Icon } from "./icons.js";
import { copyUserMessage, UserMessage } from "./user-message.js";

function formatDuration(milliseconds: number): string {
  if (milliseconds < 1_000) return `${milliseconds}ms`;
  if (milliseconds < 60_000) return `${(milliseconds / 1_000).toFixed(1)}s`;
  const minutes = Math.floor(milliseconds / 60_000);
  return `${minutes}m ${Math.round((milliseconds % 60_000) / 1_000)}s`;
}
function ResponseMetrics({ performance }: { performance: AgentRunPerformance }) {
  return (
    <div className="response-metrics">
      <span>
        <strong>{performance.promptTokensPerSecond.toFixed(1)}</strong> {t("metrics.prompt")}
      </span>
      <span>
        <strong>{performance.tokensPerSecond.toFixed(1)}</strong> {t("metrics.generation")}
      </span>
      <span>
        <strong>{formatDuration(performance.totalDurationMs)}</strong> {t("metrics.total")}
      </span>
      {performance.thinking === undefined ? null : (
        <span>
          <strong>{thinkingLabel(performance.thinking)}</strong> {t("metrics.effort")}
        </span>
      )}
    </div>
  );
}

// biome-ignore-start lint/a11y/noNoninteractiveTabindex: Overflowing response content needs a keyboard scroll target.
const assistantMarkdownComponents: Components = {
  cite({ children, node }) {
    const citation = String(node?.properties.dataCitation ?? "");
    return (
      <button className="law-citation" onClick={() => openCitation(citation)} type="button">
        {children}
      </button>
    );
  },
  pre({ children }) {
    return (
      <section aria-label={t("response.code")}>
        <pre tabIndex={0}>{children}</pre>
      </section>
    );
  },
  table({ children }) {
    return (
      <section aria-label={t("response.table")} className="assistant-table-scroll" tabIndex={0}>
        <table>{children}</table>
      </section>
    );
  },
};
// biome-ignore-end lint/a11y/noNoninteractiveTabindex: Overflowing response content needs a keyboard scroll target.

function AssistantResponse({ children, streaming }: { children: string; streaming: boolean }) {
  const citations = useCitationIndex();
  return (
    <div className={`assistant-markdown${streaming ? " assistant-markdown-streaming" : ""}`}>
      <Markdown
        components={assistantMarkdownComponents}
        disallowedElements={["a", "img"]}
        rehypePlugins={[
          rehypeLawCitations(citations),
          [rehypeKatex, { output: "mathml", trust: false, maxSize: 10 }],
        ]}
        remarkPlugins={[remarkGfm, [remarkMath, { singleDollarTextMath: false }]]}
        remarkRehypeOptions={{
          handlers: {
            inlineMath(_state, node) {
              const display = children.startsWith("$$", node.position.start.offset);
              return {
                type: "element",
                tagName: "code",
                properties: { className: [display ? "math-display" : "math-inline"] },
                children: [{ type: "text", value: node.value }],
              };
            },
          },
        }}
        skipHtml
        unwrapDisallowed
      >
        {streaming ? stableStreamingMarkdown(children) : children}
      </Markdown>
    </div>
  );
}

function ResponseCopyButton({ text }: { text: string }) {
  const [copyState, setCopyState] = useState<"copied" | "failed" | "idle">("idle");
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      if (resetTimer.current !== undefined) clearTimeout(resetTimer.current);
    },
    [],
  );
  const copy = async () => {
    try {
      await copyUserMessage(text);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
    if (resetTimer.current !== undefined) clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setCopyState("idle"), 2_000);
  };
  const label = t(`copy.${copyState === "idle" ? "copy" : copyState}`);
  return (
    <button
      aria-label={t("copy.response", { label })}
      className="response-copy"
      onClick={copy}
      title={label}
      type="button"
    >
      <Icon name={copyState === "copied" ? "copy-check" : "copy"} />
      <span aria-live="polite">{copyState === "idle" ? "" : label}</span>
    </button>
  );
}

export function TimelineMessage({
  attachments,
  item,
  artifacts,
  nativeActionMessage,
  onOpenArtifact,
  onOpenAttachment,
  onSaveArtifact,
  showMetrics,
  performance,
}: {
  attachments: AttachmentSummary[];
  artifacts: AgentArtifactSummary[];
  item: TimelineItem;
  nativeActionMessage: string | undefined;
  onOpenArtifact(item: AgentArtifactSummary): Promise<void>;
  onOpenAttachment(attachmentId: string): void;
  onSaveArtifact(item: AgentArtifactSummary): Promise<ArtifactSaveResult>;
  performance: AgentRunPerformance | null;
  showMetrics: boolean;
}) {
  if (item.kind === "user") {
    return (
      <UserMessage attachments={attachments} item={item} onOpenAttachment={onOpenAttachment} />
    );
  }
  const copyable = item.kind === "assistant" && item.streaming !== true;
  const metrics = showMetrics && performance !== null;
  return (
    <article className={`timeline-item timeline-${item.kind}`}>
      <AssistantResponse streaming={item.streaming === true}>{item.text}</AssistantResponse>
      <GeneratedFiles
        artifacts={artifacts}
        disabledReason={nativeActionMessage}
        onOpen={onOpenArtifact}
        onSave={onSaveArtifact}
      />
      {copyable || metrics ? (
        <footer className="response-footer">
          {metrics ? <ResponseMetrics performance={performance} /> : null}
          {copyable ? <ResponseCopyButton text={item.text} /> : null}
        </footer>
      ) : null}
    </article>
  );
}
