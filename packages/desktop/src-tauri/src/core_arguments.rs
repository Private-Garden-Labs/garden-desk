use super::path_text;
use std::path::Path;

pub(crate) fn add_platform_arguments(
    arguments: &mut Vec<String>,
    core_resources: &Path,
) -> Result<(), String> {
    arguments.extend([
        "--inference-runtime".to_owned(),
        path_text(&core_resources.join("inference/macos-arm64"))?,
        "--agent-helper".to_owned(),
        path_text(&core_resources.join("workers/garden-desk-vz-helper"))?,
        "--agent-image-root".to_owned(),
        path_text(&core_resources.join("workers/images"))?,
    ]);
    Ok(())
}
