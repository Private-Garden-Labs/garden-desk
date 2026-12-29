import type { ModelRuntimeStatus } from "@gardendesk/shared";
import { INFERENCE_PROFILE } from "@gardendesk/shared";
import { useEffect } from "react";
import type { DesktopApi } from "./api.js";
import { t } from "./i18n/index.js";

export const initialModelStatus: ModelRuntimeStatus = {
  modelId: INFERENCE_PROFILE.modelId,
  name: INFERENCE_PROFILE.name,
  state: "unloaded",
  thinkingSupported: true,
};

export function modelInUse(model: ModelRuntimeStatus) {
  return model.state === "busy" || model.state === "loading";
}

export async function unloadModel(
  api: DesktopApi,
  setModel: (model: ModelRuntimeStatus) => void,
  setError: (message: string) => void,
) {
  try {
    const unloaded = await api.unloadModel();
    if (!unloaded) setError(t("error.modelInUse"));
    setModel(await api.getModelStatus());
  } catch {
    setError(t("error.modelUnload"));
  }
}

export function useModelRefresh(
  api: DesktopApi,
  loaded: boolean,
  refreshing: boolean,
  setModel: (model: ModelRuntimeStatus) => void,
) {
  useEffect(() => {
    if (!loaded) return;
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      const status = await api.getModelStatus().catch(() => undefined);
      pending = false;
      if (active && status) setModel(status);
    };
    void refresh();
    const timer = refreshing ? window.setInterval(refresh, 700) : undefined;
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [api, loaded, refreshing, setModel]);
}
