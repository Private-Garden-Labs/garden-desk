import { ModelRuntimeStatusSchema } from "@gardendesk/shared";
import type { DesktopApi } from "./api.js";
import { invokeDesktop } from "./development-errors.js";
import { record } from "./tauri-parse.js";

export const tauriModelApi: Pick<
  DesktopApi,
  "getModelStatus" | "setModelPlacement" | "restartModel" | "unloadModel"
> = {
  async getModelStatus() {
    return invokeDesktop("model_status", (value) => ModelRuntimeStatusSchema.parse(value));
  },
  async setModelPlacement(key, enabled) {
    return invokeDesktop("set_model_placement", (value) => ModelRuntimeStatusSchema.parse(value), {
      key,
      enabled,
    });
  },
  async restartModel() {
    return invokeDesktop("restart_model", (value) => ModelRuntimeStatusSchema.parse(value));
  },
  async unloadModel() {
    return invokeDesktop("unload_model", (value) => record(value).unloaded === true);
  },
};
