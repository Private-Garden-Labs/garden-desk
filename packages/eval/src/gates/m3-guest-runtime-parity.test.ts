import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const imageRoot = join(process.cwd(), "packages/workers/images");

describe("M3 guest runtime", () => {
  it("uses one manifest version for every advertised runtime", async () => {
    const [manifestText, capabilitiesText] = await Promise.all([
      readFile(join(imageRoot, "agent/manifest.json"), "utf8"),
      readFile(join(imageRoot, "agent/capabilities.json"), "utf8"),
    ]);
    const manifest = JSON.parse(manifestText) as {
      contents: Array<{ name: string; version: string }>;
    };
    const capabilities = JSON.parse(capabilitiesText) as {
      runtimes: Record<string, string>;
    };

    expect(capabilities.runtimes).toEqual(
      Object.fromEntries(manifest.contents.map(({ name, version }) => [name, version])),
    );
  });
});
