import { ModelPlacementSchema, type RpcRequest } from "@gardendesk/shared";
import type { GardenDeskCore } from "../facade.js";
import { failure, success } from "./responses.js";

export async function dispatchModelMethod(core: GardenDeskCore, request: RpcRequest) {
  switch (request.method) {
    case "model.status":
      return success(request, await core.modelStatus());
    case "model.setPlacement": {
      const key = ModelPlacementSchema.keyof().safeParse(request.params.key);
      const { enabled } = request.params;
      if (!key.success || typeof enabled !== "boolean")
        return failure(request, "invalid_request", "Invalid model placement.");
      return success(request, await core.setModelPlacement(key.data, enabled));
    }
    case "model.restart":
      return success(request, await core.restartModel());
    case "model.unload":
      return success(request, { unloaded: await core.unloadModel() });
    default:
      return failure(request, "unsupported", "Unknown model method.");
  }
}
