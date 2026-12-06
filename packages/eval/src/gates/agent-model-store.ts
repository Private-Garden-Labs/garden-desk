import { ModelResolver } from "@gardendesk/core";
import { INFERENCE_PROFILE } from "@gardendesk/shared";

export const generationModelId = INFERENCE_PROFILE.modelId;
export const projectorModelId = INFERENCE_PROFILE.projectorId;

export async function prepareAgentModelStore(modelRoot: string): Promise<void> {
  await ModelResolver.open(modelRoot);
}
