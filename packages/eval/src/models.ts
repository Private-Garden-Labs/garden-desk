import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { type ModelAsset, type ModelManifest, ModelManifestSchema } from "@gardendesk/shared";

export async function readCanonicalModelManifest(): Promise<ModelManifest> {
  const path = join(process.cwd(), "assets", "models.json");
  return ModelManifestSchema.parse(JSON.parse(await readFile(path, "utf8")));
}

export function verifyModelBytes(model: ModelAsset, bytes: Uint8Array): void {
  if (bytes.byteLength !== model.byteLength) throw new Error("Model byte length mismatch.");
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== model.sha256) throw new Error("Model SHA-256 mismatch.");
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function verifyModelFile(model: ModelAsset, path: string): Promise<void> {
  const details = await stat(path);
  if (details.size !== model.byteLength) throw new Error("Model byte length mismatch.");
  if ((await hashFile(path)) !== model.sha256) throw new Error("Model SHA-256 mismatch.");
}
