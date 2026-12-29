import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import runtimeManifest from "../../assets/inference-runtime.json" with { type: "json" };

import basalt from "../../assets/windows-basalt-runtime.json" with { type: "json" };

interface DependencyOrigin {
  file: string;
  sha256: string;
  url: string;
}

interface NoticePackage {
  installedBytes?: Record<string, number | string>;
  license: string;
  name: string;
  notice?: string;
  patches?: DependencyOrigin & { series?: string[]; set?: string };
  purpose: string;
  runtimeBytes?: Record<string, number | string>;
  source?: DependencyOrigin;
  version: string;
}

interface GuestManifest {
  contents: NoticePackage[];
}

export async function hashFile(path: string): Promise<string> {
  const digest = createHash("sha256");
  await new Promise<void>((accept, reject) => {
    const input = createReadStream(path);
    input.on("data", (chunk) => digest.update(chunk));
    input.once("error", reject);
    input.once("end", accept);
  });
  return digest.digest("hex");
}

async function files(root: string, directory = root): Promise<string[]> {
  const output: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) output.push(...(await files(root, path)));
    else if (entry.isFile()) output.push(path);
  }
  return output;
}

const splash = runtimeManifest.platforms["macos-arm64"];
const macPackages = [
  {
    name: "Splash",
    version: runtimeManifest.revision,
    license: "Apache-2.0",
    notice: "See inference/macos-arm64/LICENSE and inference/macos-arm64/THIRD_PARTY_NOTICES.",
    source: {
      file: splash.archive,
      sha256: splash.sha256,
      url: splash.url,
    },
  },
  ...splash.wheels.map((wheel) => ({
    name: wheel.name,
    version: wheel.version,
    license: wheel.license,
    source: { file: wheel.archive, sha256: wheel.sha256, url: wheel.url },
  })),
];
const windowsPackages = [
  {
    name: "Basalt",
    version: basalt.revision,
    license: "MIT",
    notice: "See inference/windows-basalt-x64/LICENSE and THIRD_PARTY_LICENSES.",
  },
  {
    name: "NVIDIA CUDA Runtime and cuBLAS",
    version: "13",
    license: "LicenseRef-NVIDIA-CUDA",
    notice: "See inference/windows-basalt-x64/cuda-runtime-LICENSE.txt.",
  },
  ...basalt.archives.map((asset) => ({
    name: asset.package,
    version: asset.version,
    license: asset.license,
    source: { file: asset.archive, sha256: asset.sha256, url: asset.url },
  })),
];
const hostPackages = [
  { name: "Node.js", version: "24.22.0", license: "MIT" },
  ...(process.platform === "win32" ? windowsPackages : macPackages),
  { name: "React", version: "19.3.1", license: "MIT" },
  { name: "Tauri", version: "2.12.4", license: "Apache-2.0 OR MIT" },
];

function spdxComment(item: NoticePackage): string {
  return JSON.stringify({
    purpose: item.purpose,
    ...(item.notice === undefined ? {} : { notice: item.notice }),
    ...(item.installedBytes === undefined ? {} : { installedBytes: item.installedBytes }),
    ...(item.runtimeBytes === undefined ? {} : { runtimeBytes: item.runtimeBytes }),
    ...(item.patches === undefined ? {} : { patches: item.patches }),
  });
}

function spdxPackage(item: NoticePackage, index: number) {
  return {
    SPDXID: `SPDXRef-Package-${index + 1}`,
    name: item.name,
    versionInfo: item.version,
    downloadLocation: item.source?.url ?? "NOASSERTION",
    ...(item.source === undefined
      ? {}
      : {
          packageFileName: item.source.file,
          checksums: [{ algorithm: "SHA256", checksumValue: item.source.sha256 }],
        }),
    filesAnalyzed: false,
    licenseConcluded: "NOASSERTION",
    licenseDeclared: item.license,
    summary: item.purpose,
    comment: spdxComment(item),
  };
}

// biome-ignore lint/complexity/noExcessiveLinesPerFunction: notices, SBOM, and hashes are emitted together so a package cannot contain only part of its compliance record.
export async function writePackageCompliance(
  resourcesRoot: string,
  guestManifestPath: string,
): Promise<string> {
  const guest = JSON.parse(await readFile(guestManifestPath, "utf8")) as GuestManifest;
  const packageCandidates = [
    ...hostPackages.map((item) => ({ ...item, purpose: "packaged desktop runtime" })),
    ...guest.contents,
  ];
  const packages = [
    ...new Map(packageCandidates.map((item) => [`${item.name}@${item.version}`, item])).values(),
  ];
  await writeFile(
    join(resourcesRoot, "THIRD_PARTY_NOTICES.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        notice: "License texts shipped by upstream runtime packages remain authoritative.",
        packages,
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(resourcesRoot, "sbom.spdx.json"),
    `${JSON.stringify(
      {
        spdxVersion: "SPDX-2.3",
        dataLicense: "CC0-1.0",
        SPDXID: "SPDXRef-DOCUMENT",
        name: process.platform === "win32" ? "Garden-Desk-Windows" : "Garden-Desk-macOS",
        documentNamespace:
          process.platform === "win32"
            ? "https://gardendesk.ai/spdx/v1/windows"
            : "https://gardendesk.ai/spdx/v1/macos",
        creationInfo: { created: "2026-07-20T00:00:00Z", creators: ["Organization: Garden Desk"] },
        packages: packages.map(spdxPackage),
        relationships: packages.map((_, index) => ({
          spdxElementId: "SPDXRef-DOCUMENT",
          relationshipType: "DESCRIBES",
          relatedSpdxElement: `SPDXRef-Package-${index + 1}`,
        })),
      },
      null,
      2,
    )}\n`,
  );
  const entries: Array<{ path: string; byteLength: number; sha256: string }> = [];
  for (const path of (await files(resourcesRoot)).sort()) {
    const metadata = await stat(path);
    entries.push({
      path: relative(resourcesRoot, path),
      byteLength: metadata.size,
      sha256: await hashFile(path),
    });
  }
  for (const entry of entries) entry.path = entry.path.split(sep).join("/");
  entries.sort((left, right) => left.path.localeCompare(right.path));
  const manifest = join(resourcesRoot, "resource-manifest.json");
  await writeFile(manifest, `${JSON.stringify({ schemaVersion: 1, files: entries }, null, 2)}\n`);
  return await hashFile(manifest);
}

export async function writePackageIdentity(
  resourcesRoot: string,
  identity: unknown,
): Promise<void> {
  await writeFile(
    join(resourcesRoot, "package-identity.json"),
    `${JSON.stringify(identity, null, 2)}\n`,
  );
}
