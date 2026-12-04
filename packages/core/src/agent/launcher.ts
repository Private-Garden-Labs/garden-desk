import { MacOsMicroVmLauncher } from "@gardendesk/workers";

export function createCodeAgentLauncher(
  helperPath: string,
  imageRoot: string | undefined,
  workspaceRoot: string,
) {
  return new MacOsMicroVmLauncher(helperPath, imageRoot, workspaceRoot);
}
