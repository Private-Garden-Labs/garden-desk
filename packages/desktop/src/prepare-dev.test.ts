import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";

const buildSidecar = vi.hoisted(() => vi.fn());

vi.mock("../build-sidecar.js", () => ({ buildSidecar }));
vi.mock("../prepare-dev-runtime.js", () => ({ prepareDevelopmentRuntimeOutput: vi.fn() }));
vi.mock("./dev-resource-contract.js", () => ({
  developmentResourceContract: () => ({
    inputRoots: [process.execPath],
    requiredOutputs: [process.execPath, fileURLToPath(import.meta.url)],
  }),
}));
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  readFile: vi.fn().mockResolvedValue('{"buildMode":"development"}'),
}));

it("skips rebuilding when the development resources are current", async () => {
  await vi.importActual("../prepare-dev.js");

  expect(buildSidecar).not.toHaveBeenCalled();
});
