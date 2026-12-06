import type { ModelRuntimeStatus } from "@gardendesk/shared";
import { useState } from "react";
import type { DesktopApi } from "../api.js";
import { modelInUse } from "../desktop-model.js";
import { t } from "../i18n/index.js";

interface Props {
  api: DesktopApi;
  model: ModelRuntimeStatus;
  setModel(model: ModelRuntimeStatus): void;
  setError(message: string): void;
}

export function ModelPlacementControls({ api, model, setModel, setError }: Props) {
  const [pending, setPending] = useState(false);
  const placement = model.placement;
  if (placement === undefined) return null;

  async function update(operation: Promise<ModelRuntimeStatus>, error: string) {
    setPending(true);
    try {
      setModel(await operation);
    } catch {
      setError(error);
      await api
        .getModelStatus()
        .then(setModel)
        .catch(() => undefined);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="model-placement-controls">
      {(["expertsInRam", "ngramOnSsd"] as const).map((key) => (
        <label key={key}>
          {t(`technical.${key}`)}
          <button
            aria-checked={placement[key]}
            className="skill-switch"
            disabled={pending}
            onClick={() =>
              void update(
                api.setModelPlacement(key, !placement[key]),
                t("technical.placementFailed"),
              )
            }
            role="switch"
            type="button"
          >
            <span />
          </button>
        </label>
      ))}
      {placement.restartRequired && (
        <div className="debug-snapshot-controls">
          <button
            disabled={pending || modelInUse(model)}
            onClick={() => void update(api.restartModel(), t("technical.restartFailed"))}
            type="button"
          >
            {t("technical.restartModel")}
          </button>
        </div>
      )}
    </div>
  );
}
