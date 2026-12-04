import {
  DEFAULT_MODEL_PLACEMENT,
  type ModelPlacement,
  ModelPlacementSchema,
} from "@gardendesk/shared";
import { ScopedFileSystem, type WorkspaceScope } from "../workspace/scope.js";
import { AsyncSerial } from "./serial.js";

const path = ".garden-desk/model-placement.json";

export class ModelPlacementSettings {
  private readonly writes = new AsyncSerial();

  private constructor(
    private readonly files: ScopedFileSystem,
    private saved: ModelPlacement,
  ) {}

  static async open(scope: WorkspaceScope): Promise<ModelPlacementSettings> {
    const files = new ScopedFileSystem(scope);
    let saved = DEFAULT_MODEL_PLACEMENT;
    try {
      saved = ModelPlacementSchema.parse(JSON.parse((await files.read(path)).toString("utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return new ModelPlacementSettings(files, saved);
  }

  get = (): ModelPlacement => this.saved;

  async set(key: keyof ModelPlacement, enabled: boolean): Promise<void> {
    await this.writes.run(async () => {
      const next = { ...this.saved, [key]: enabled };
      await this.files.writeAtomic(path, Buffer.from(JSON.stringify(next)));
      this.saved = next;
    });
  }

  status(resident: ModelPlacement | undefined) {
    const restartRequired =
      resident !== undefined &&
      (resident.expertsInRam !== this.saved.expertsInRam ||
        resident.ngramOnSsd !== this.saved.ngramOnSsd);
    return { ...this.saved, restartRequired };
  }
}
