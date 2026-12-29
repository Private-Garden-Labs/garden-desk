import { ModelResolver } from "@gardendesk/core";

function argument(name: string): string {
  const index = process.argv.indexOf(name);
  const value = process.argv[index + 1];
  if (index === -1 || value === undefined) {
    throw new Error(`Pass ${name} <value>.`);
  }
  return value;
}

const modelId = argument("--id");
const resolver = await ModelResolver.open(argument("--model-store"));
const model = await resolver.resolve(modelId);
console.log(JSON.stringify({ modelId, path: model.path, byteLength: model.byteLength }));
