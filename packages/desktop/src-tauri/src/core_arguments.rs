use super::path_text;
use std::path::Path;

#[cfg(windows)]
pub(crate) fn add_platform_arguments(
    arguments: &mut Vec<String>,
    core_resources: &Path,
) -> Result<(), String> {
    arguments.extend([
        "--windows-pipe-guard".to_owned(),
        path_text(&core_resources.join("garden-desk-pipe-guard.exe"))?,
        "--inference-runtime".to_owned(),
        path_text(&core_resources.join("inference/windows-basalt-x64"))?,
        "--worker-entry".to_owned(),
        path_text(&core_resources.join("inference/windows-basalt-x64/probe/worker.mjs"))?,
        "--inference-helper".to_owned(),
        path_text(&core_resources.join("inference/garden-desk-appcontainer-launcher.exe"))?,
        "--agent-helper".to_owned(),
        path_text(&core_resources.join("workers/garden-desk-hcs-helper.exe"))?,
        "--agent-image-root".to_owned(),
        path_text(&core_resources.join("workers/images"))?,
    ]);
    Ok(())
}

#[cfg(target_os = "macos")]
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

#[cfg(not(any(windows, target_os = "macos")))]
pub(crate) fn add_platform_arguments(_: &mut Vec<String>, _: &Path) -> Result<(), String> {
    Ok(())
}
