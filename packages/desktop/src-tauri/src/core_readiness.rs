use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub(crate) fn remove_stale_ready_file(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

pub(crate) fn wait_for_ready_file(path: &Path, exited: &AtomicBool) -> Result<String, String> {
    // Windows checks adapters, runtime inventories and isolated devices before Core listens.
    let timeout = if cfg!(windows) { 240 } else { 10 };
    let deadline = Instant::now() + Duration::from_secs(timeout);
    loop {
        if exited.load(Ordering::SeqCst) {
            return Err("Garden Desk Core exited during startup.".to_owned());
        }
        match fs::read_to_string(path) {
            Ok(endpoint) if !endpoint.trim().is_empty() => return Ok(endpoint.trim().to_owned()),
            Ok(_) | Err(_) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(25));
            }
            Ok(_) | Err(_) => return Err("Garden Desk Core did not become ready.".to_owned()),
        }
    }
}

#[cfg(all(test, windows))]
#[test]
fn accepts_core_readiness_after_slow_gpu_discovery() {
    let path = std::env::temp_dir().join(format!("garden-ready-{}", std::process::id()));
    let writer_path = path.clone();
    let writer = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(11));
        fs::write(writer_path, "test-endpoint\n").unwrap();
    });
    let endpoint = wait_for_ready_file(&path, &AtomicBool::new(false));
    writer.join().unwrap();
    fs::remove_file(path).unwrap();
    assert_eq!(endpoint.as_deref(), Ok("test-endpoint"));
}
