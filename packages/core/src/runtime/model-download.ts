import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, rename, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import type { ModelAsset } from "@gardendesk/shared";

function isModelHost(url: URL) {
  return url.protocol === "https:" && /(^|\.)(huggingface\.co|hf\.co)$/u.test(url.hostname);
}

async function fetchModelBody(model: ModelAsset, signal?: AbortSignal) {
  const { repository, revision, file } = model.source;
  let url = new URL(`https://huggingface.co/${repository}/resolve/${revision}/${file}`);
  for (let redirects = 0; redirects <= 5; redirects++) {
    if (!isModelHost(url)) {
      throw new Error("model_source_unsafe");
    }
    const response = await fetch(url, { redirect: "manual", signal: signal ?? null });
    if (response.status === 200 && response.body) return response.body;
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) break;
    url = new URL(location, url);
  }
  throw new Error("model_download_failed");
}

async function* verifiedBytes(
  bytes: AsyncIterable<Uint8Array>,
  model: ModelAsset,
  progress?: (bytes: number) => void,
) {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of bytes) {
    size += chunk.length;
    if (size > model.byteLength) throw new Error("model_integrity_failed");
    hash.update(chunk);
    progress?.(size);
    yield chunk;
  }
  if (size !== model.byteLength || hash.digest("hex") !== model.sha256) {
    throw new Error("model_integrity_failed");
  }
}

export async function downloadModelFile(
  model: ModelAsset,
  destination: string,
  signal?: AbortSignal,
  progress?: (bytes: number) => void,
) {
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    const body = await fetchModelBody(model, signal);
    const output = createWriteStream(temporary, { flags: "wx", mode: 0o600 });
    await pipeline(verifiedBytes(body, model, progress), output, { signal });
    await chmod(temporary, 0o400);
    signal?.throwIfAborted();
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}
