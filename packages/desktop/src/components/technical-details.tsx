import type {
  AgentArtifactSummary,
  AgentExecutionSnapshot,
  ModelRuntimeStatus,
} from "@gardendesk/shared";
import { type CSSProperties, useEffect, useState } from "react";
import capabilities from "../../../workers/images/agent/capabilities.json" with { type: "json" };
import type { DesktopApi, PromptFolder } from "../api.js";
import { showCatalogFolder, showFolder } from "../desktop-actions.js";
import { t } from "../i18n/index.js";
import { showPromptFolder, usePromptLocations } from "../skills.js";
import type { TimelineItem } from "../state.js";
import type { AgentStep } from "../steps.js";
import { DebugSnapshotControls } from "./debug-snapshot-controls.js";
import { DrawerResizeHandle, useDrawerResize } from "./drawer-resize.js";
import { Icon } from "./icons.js";
import { ModelPlacementControls } from "./model-placement-controls.js";
import { StepList } from "./step-list.js";
import { selectAdjacentTab } from "./tab-keyboard.js";
import { sessionTitle } from "./technical-details-title.js";
import { TechnicalOverviewTable } from "./technical-overview-table.js";
import { TranscriptCopy } from "./transcript-copy.js";
import { WorkRecordExport } from "./work-record-export.js";

export { shouldFollowLog } from "./technical-logs.js";

function guestCapabilities(): string {
  const runtimes = Object.entries(capabilities.runtimes).map(
    ([name, version]) => `${name}: ${version}`,
  );
  return [
    `Source: ${capabilities.sourceMount.path} (${capabilities.sourceMount.mode}, live)`,
    `Workspace: ${capabilities.workspaceMount.path} (${capabilities.workspaceMount.maximumBytes} bytes)`,
    `Temporary runtime: ${capabilities.runtimeMount.path} (${capabilities.runtimeMount.maximumBytes} bytes, ephemeral)`,
    `Shell: ${capabilities.shell}`,
    "Runtimes:",
    ...runtimes,
    "Executables:",
    ...capabilities.executables,
  ].join("\n");
}

interface TechnicalDetailsProps {
  api: DesktopApi;
  artifacts: AgentArtifactSummary[];
  catalogPath: string;
  executions: AgentExecutionSnapshot[];
  folderId: string | null | undefined;
  model: ModelRuntimeStatus;
  setModel(model: ModelRuntimeStatus): void;
  open: boolean;
  sessionId: string | undefined;
  timeline: TimelineItem[];
  steps: AgentStep[];
  selectedStepId: string | undefined;
  thinkingByStep: Readonly<Record<string, string>>;
  thinkingStepId: string | undefined;
  nativeActionMessage?: string | undefined;
  contextUsedTokens?: number | null;
  contextAllocatedTokens?: number | null;
  onClose(): void;
  onSelectStep(stepId: string | undefined): void;
  setError(message: string | undefined): void;
}

function Overview({
  api,
  catalogPath,
  executions,
  folderId,
  model,
  setModel,
  nativeActionMessage,
  sessionId,
  setError,
  timeline,
  contextUsedTokens,
  contextAllocatedTokens,
  artifacts,
}: TechnicalDetailsProps) {
  const limits = timeline.find((item) => item.eventType === "run.started")?.text;
  const nativeActions = nativeActionMessage === undefined;
  const promptLocations = usePromptLocations(api);
  return (
    <div className="technical-details-scroll" role="tabpanel" id="technical-overview-panel">
      <article className="technical-details-item technical-overview">
        <TechnicalOverviewTable
          catalogPath={catalogPath}
          contextAllocatedTokens={contextAllocatedTokens}
          contextUsedTokens={contextUsedTokens}
          limits={limits}
          model={model}
          onOpenCatalogFolder={
            nativeActions && catalogPath !== ""
              ? () => void showCatalogFolder(api, setError)
              : undefined
          }
          onOpenPromptFolder={
            nativeActions
              ? (folder: PromptFolder) => void showPromptFolder(api, folder, setError)
              : undefined
          }
          onOpenSourceFolder={
            nativeActions && typeof folderId === "string"
              ? () => void showFolder(api, folderId, setError)
              : undefined
          }
          promptLocations={promptLocations}
          sessionId={sessionId}
        />
        <ModelPlacementControls api={api} model={model} setModel={setModel} setError={setError} />
        <p className="technical-limits">{t("technical.skillsNote")}</p>
        <details>
          <summary>{t("technical.showTools")}</summary>
          <pre>{guestCapabilities()}</pre>
        </details>
      </article>
      {sessionId === undefined ? null : (
        <Troubleshooting
          api={api}
          artifacts={artifacts}
          executions={executions}
          nativeActionMessage={nativeActionMessage}
          sessionId={sessionId}
          timeline={timeline}
        />
      )}
    </div>
  );
}

function Troubleshooting({
  api,
  artifacts,
  executions,
  nativeActionMessage,
  sessionId,
  timeline,
}: Pick<
  TechnicalDetailsProps,
  "api" | "artifacts" | "executions" | "nativeActionMessage" | "timeline"
> & { sessionId: string }) {
  return (
    <>
      <WorkRecordExport
        api={api}
        key={sessionId}
        nativeActionMessage={nativeActionMessage}
        sessionId={sessionId}
      />
      <article className="technical-details-item technical-overview">
        <p className="debug-snapshot-purpose">{t("technical.troubleshooting")}</p>
        <p className="technical-limits">{t("technical.troubleshootingNote")}</p>
        <TranscriptCopy
          artifacts={artifacts}
          executions={executions}
          nativeActionMessage={nativeActionMessage}
          sessionId={sessionId}
          timeline={timeline}
          title={sessionTitle(timeline, sessionId)}
        />
        <DebugSnapshotControls
          api={api}
          key={sessionId}
          nativeActionMessage={nativeActionMessage}
          sessionId={sessionId}
        />
      </article>
    </>
  );
}

function Steps({
  onSelectStep,
  selectedStepId,
  steps,
  thinkingByStep,
  thinkingStepId,
}: TechnicalDetailsProps) {
  return (
    <div className="technical-details-scroll" id="technical-steps-panel" role="tabpanel">
      <StepList
        onSelectStep={onSelectStep}
        selectedStepId={selectedStepId}
        steps={steps}
        thinkingByStep={thinkingByStep}
        thinkingStepId={thinkingStepId}
      />
    </div>
  );
}

type DrawerTab = "overview" | "steps";
const DRAWER_TABS = ["overview", "steps"] as const;

function DrawerTabs({ active, onSelect }: { active: DrawerTab; onSelect(tab: DrawerTab): void }) {
  return (
    <div aria-label={t("technical.sections")} className="drawer-tabs" role="tablist">
      {DRAWER_TABS.map((tab) => (
        <button
          aria-controls={`technical-${tab}-panel`}
          aria-selected={active === tab}
          key={tab}
          onClick={() => onSelect(tab)}
          onKeyDown={(event) => selectAdjacentTab(event, tab, DRAWER_TABS, onSelect)}
          role="tab"
          tabIndex={active === tab ? 0 : -1}
          type="button"
        >
          {tab === "overview" ? t("technical.overview") : t("technical.steps")}
        </button>
      ))}
    </div>
  );
}

export function TechnicalDetails(props: TechnicalDetailsProps) {
  const [tab, setTab] = useState<DrawerTab>(
    props.selectedStepId === undefined ? "overview" : "steps",
  );
  const resize = useDrawerResize();
  useEffect(() => {
    if (props.selectedStepId !== undefined) setTab("steps");
  }, [props.selectedStepId]);
  if (!props.open) return null;
  return (
    <aside
      aria-label={t("header.technicalDetails")}
      className="technical-details-drawer"
      style={
        resize.width === undefined
          ? undefined
          : ({ "--technical-details-width": `${resize.width}px` } as CSSProperties)
      }
    >
      <DrawerResizeHandle label={t("technical.resize")} resize={resize} />
      <header className="technical-details-header">
        <div>
          <h2>{t("header.technicalDetails")}</h2>
          <p>{t("technical.subtitle")}</p>
        </div>
        <button aria-label={t("technical.close")} onClick={props.onClose} type="button">
          <Icon name="close" />
        </button>
      </header>
      <DrawerTabs active={tab} onSelect={setTab} />
      {tab === "overview" ? <Overview {...props} /> : <Steps {...props} />}
    </aside>
  );
}
