import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  archiveMatches,
  archiveRoot,
  inferenceRoot,
  runtimeArchives,
  stageRuntime,
} from "./package-image-resources.js";
import { nativeRuntimePackages } from "./src/runtime-package-contract.js";

const [platform] = nativeRuntimePackages();
const platformArgument = process.argv.indexOf("--platform");
if (!platform || (platformArgument >= 0 && process.argv[platformArgument + 1] !== platform)) {
  throw new Error("Splash requires Apple silicon and macOS 26.4 or later.");
}
await mkdir(archiveRoot, { recursive: true });
const temporaryRoot = await mkdtemp(join(inferenceRoot, ".splash-"));
try {
  for (const asset of runtimeArchives) {
    const cached = join(archiveRoot, asset.archive);
    if (await archiveMatches(asset, cached)) continue;
    const download = join(temporaryRoot, asset.archive);
    const response = await fetch(asset.url, { signal: AbortSignal.timeout(600_000) });
    if (!response.ok || response.body === null)
      throw new Error(`inference_download_failed_${response.status}`);
    await pipeline(
      response.body as unknown as AsyncIterable<Uint8Array>,
      createWriteStream(download, { mode: 0o600 }),
    );
    if (!(await archiveMatches(asset, download)))
      throw new Error("inference_archive_integrity_failed");
    await rename(download, cached);
  }
  const staged = join(temporaryRoot, "runtime");
  await stageRuntime(staged);
  const destination = join(inferenceRoot, platform);
  await rm(destination, { recursive: true, force: true });
  await rename(staged, destination);
  console.log(JSON.stringify({ destination, platform }));
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
