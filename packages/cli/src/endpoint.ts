import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";

export function daemonEndpoint(workspaceDir: string): string {
  const workspaceRoot = realpathSync.native(resolve(workspaceDir));
  return join(workspaceRoot, ".garden-desk", "core.sock");
}
