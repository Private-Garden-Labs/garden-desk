import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writePackageCompliance } from "../package-compliance.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function fixture(): Promise<{ guest: string; resources: string }> {
  const root = await mkdtemp(join(tmpdir(), "garden-desk-package-compliance-"));
  roots.push(root);
  const resources = join(root, "resources");
  const guest = join(root, "guest.json");
  await mkdir(join(resources, "inference", "node_modules"), { recursive: true });
  await writeFile(guest, JSON.stringify({ contents: [] }));
  return { guest, resources };
}

const antiword = {
  name: "Antiword",
  version: "0.37-17",
  license: "GPL-2.0-or-later",
  source: { file: "antiword.tar.gz", url: "https://example.test/antiword", sha256: "a".repeat(64) },
  patches: { file: "patches.tar.xz", url: "https://example.test/patches", sha256: "b".repeat(64) },
  notice: "/usr/share/licenses/antiword/COPYING",
  installedBytes: { aarch64: 123, x86_64: 124 },
  runtimeBytes: { aarch64: 100, x86_64: 101 },
  purpose: "legacy DOC plain-text reading",
};

describe("package compliance dependency records", () => {
  it("records the platform generator and its CPU encoder runtime", async () => {
    const { guest, resources } = await fixture();
    await writePackageCompliance(resources, guest);
    const notices = JSON.parse(await readFile(join(resources, "THIRD_PARTY_NOTICES.json"), "utf8"));
    expect(notices.packages).toContainEqual(
      expect.objectContaining({ name: process.platform === "win32" ? "Basalt" : "Splash" }),
    );
    expect(notices.packages).toContainEqual(
      expect.objectContaining({ name: "onnxruntime", version: "1.32.0" }),
    );
  });
});

describe("package compliance manifests", () => {
  it("records guest source, patches, notice, size, and purpose", async () => {
    const { guest, resources } = await fixture();
    await writeFile(guest, JSON.stringify({ contents: [antiword] }));
    await writePackageCompliance(resources, guest);
    const notices = JSON.parse(
      await readFile(join(resources, "THIRD_PARTY_NOTICES.json"), "utf8"),
    ) as { packages: unknown[] };
    const sbom = JSON.parse(await readFile(join(resources, "sbom.spdx.json"), "utf8")) as {
      packages: Array<{ name: string; comment: string; downloadLocation: string }>;
    };
    expect(notices.packages).toContainEqual(antiword);
    expect(sbom.packages.find(({ name }) => name === "Antiword")).toMatchObject({
      downloadLocation: antiword.source.url,
      comment: expect.stringContaining('"installedBytes":{"aarch64":123'),
    });
    expect(sbom.packages.find(({ name }) => name === "Antiword")?.comment).toContain(
      '"runtimeBytes":{"aarch64":100',
    );
  });
});
