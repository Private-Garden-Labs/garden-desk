import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, lstat, mkdir, realpath, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { type ModelAsset, type ModelLoadProgress, ModelManifestSchema } from "@gardendesk/shared";
import catalog from "../../../../assets/models.json" with { type: "json" };
import { downloadModelFile } from "./model-download.js";

export interface StagedModel {
  path: string;
  byteLength: number;
  dispose(): Promise<void>;
}

export async function digest(
  path: string,
  signal?: AbortSignal,
  progress?: (bytes: number) => void,
): Promise<string> {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    signal?.throwIfAborted();
    hash.update(chunk);
    bytes += chunk.length;
    progress?.(bytes);
  }
  signal?.throwIfAborted();
  return hash.digest("hex");
}

async function cacheDirectory(parent: string, name: string) {
  const directory = join(parent, name);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if ((await realpath(directory)) !== directory) throw new Error("model_path_unsafe");
  return directory;
}

const assets = ModelManifestSchema.parse(catalog).models;

export class ModelResolver {
  loadProgress: ModelLoadProgress | undefined;
  private readonly verified = new Map<string, string>();

  private constructor(private readonly root: string) {}

  static async open(root: string) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const state = await lstat(root);
    const wrongOwner = process.getuid !== undefined && state.uid !== process.getuid();
    if (!state.isDirectory() || state.isSymbolicLink() || wrongOwner) {
      throw new Error("model_store_unsafe");
    }
    if ((state.mode & 0o777) !== 0o700) await chmod(root, 0o700);
    return new ModelResolver(await realpath(root));
  }

  async resolve(id: string, signal?: AbortSignal): Promise<StagedModel> {
    signal?.throwIfAborted();
    const model = assets.find((entry) => entry.id === id);
    if (!model || !["generation", "multimodal_projector", "embedding"].includes(model.role))
      throw new Error("missing_model");
    const group = model.companionFor ?? id;
    const family = assets.filter((entry) => entry.id === group || entry.companionFor === group);
    const version = createHash("sha256")
      .update(family.map((asset) => asset.sha256).join(""))
      .digest("hex");
    const directory = await cacheDirectory(this.root, version);
    const files = family.filter((entry) => entry.id === id || entry.companionFor === id);
    const byteLength = files.reduce((total, file) => total + file.byteLength, 0);
    let prepared = 0;
    const progress =
      model.role === "generation"
        ? (bytes: number) => {
            this.loadProgress = {
              phase: "preparing",
              percent: Math.max(
                this.loadProgress?.percent ?? 0,
                Math.floor((100 * (prepared + bytes)) / byteLength),
              ),
            };
          }
        : undefined;
    try {
      progress?.(0);
      for (const file of files) {
        signal?.throwIfAborted();
        await this.cacheFile(file, directory, signal, progress);
        prepared += file.byteLength;
      }
    } finally {
      if (progress) this.loadProgress = undefined;
    }
    return { path: join(directory, model.bundlePath), byteLength, async dispose() {} };
  }

  private async cacheFile(
    file: ModelAsset,
    root: string,
    signal?: AbortSignal,
    progress?: (bytes: number) => void,
  ) {
    const components = file.bundlePath.split("/");
    const name = basename(file.bundlePath);
    let directory = root;
    for (const component of components.slice(0, -1))
      directory = await cacheDirectory(directory, component);
    const path = join(directory, name);
    if (await this.useCachedFile(file, path, signal, progress)) return;
    try {
      await downloadModelFile(file, path, signal, progress);
    } catch (error) {
      if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM")
        throw error;
      if (await this.useCachedFile(file, path, signal, progress)) return;
      throw error;
    }
    const installed = await lstat(path, { bigint: true });
    this.verified.set(path, `${installed.ino}-${installed.ctimeNs}`);
  }

  private async useCachedFile(
    file: ModelAsset,
    path: string,
    signal?: AbortSignal,
    progress?: (bytes: number) => void,
  ) {
    const state = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (!state) return false;
    if (!state.isFile() || state.nlink !== 1n) throw new Error("model_path_unsafe");
    const stamp = `${state.ino}-${state.ctimeNs}`;
    if (this.verified.get(path) === stamp) return true;
    if (
      state.size === BigInt(file.byteLength) &&
      (state.mode & 0o222n) === 0n &&
      (await digest(path, signal, progress)) === file.sha256
    ) {
      this.verified.set(path, stamp);
      return true;
    }
    if (process.platform === "win32" && (state.mode & 0o222n) === 0n)
      await rm(path, { force: true });
    return false;
  }
}
