const stageLabels = {
  coreBundle: "Bundling the Garden Desk Core backend",
  coreExecutable: "Creating and signing the Garden Desk Core executable",
  inferenceRuntime: "Checking and copying Splash and the CPU encoder runtime",
  agentHelper: "Building the no-network agent VM helper",
  agentImage: "Copying the no-network agent VM image",
  manifest: "Hashing and recording the complete offline resource package",
} as const;

export type DevelopmentResourceStage = keyof typeof stageLabels;

export function developmentResourceStageMessage(stage: DevelopmentResourceStage): string {
  return `[Garden Desk startup] ${stageLabels[stage]}...`;
}

export function reportDevelopmentResourceStage(stage: DevelopmentResourceStage): void {
  console.log(developmentResourceStageMessage(stage));
}
