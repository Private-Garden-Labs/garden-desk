// biome-ignore lint/style/noRestrictedImports: This helper reads private diagnostic permissions.
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "vitest";

export async function assertPrivateDiagnosticTree(path: string): Promise<void> {
  const state = await lstat(path);
  expect(state.mode & 0o077).toBe(0);
  if (!state.isDirectory()) return;
  for (const name of await readdir(path)) await assertPrivateDiagnosticTree(join(path, name));
}
