use std::io::Write;
use std::path::Path;
use std::time::Duration;

const MAX_RESPONSE_BYTES: u64 = 192 * 1024 * 1024;

pub(crate) struct Transport {
    endpoint: String,
    #[cfg(windows)]
    pipe_guard: std::path::PathBuf,
}

impl Transport {
    pub(crate) fn new(endpoint: String, _core_resources: &Path) -> Self {
        Self {
            endpoint,
            #[cfg(windows)]
            pipe_guard: _core_resources.join("garden-desk-pipe-guard.exe"),
        }
    }

    #[cfg(unix)]
    pub(crate) fn exchange(
        &self,
        request: &str,
        read_timeout: Duration,
    ) -> Result<Vec<u8>, String> {
        use std::io::Read;
        use std::os::unix::net::UnixStream;

        let mut stream = UnixStream::connect(&self.endpoint).map_err(|error| error.to_string())?;
        stream
            .set_read_timeout(Some(read_timeout))
            .map_err(|error| error.to_string())?;
        stream
            .set_write_timeout(Some(Duration::from_secs(5)))
            .map_err(|error| error.to_string())?;
        stream
            .write_all(request.as_bytes())
            .map_err(|error| error.to_string())?;
        let mut response = Vec::new();
        stream
            .take(MAX_RESPONSE_BYTES + 1)
            .read_to_end(&mut response)
            .map_err(|error| error.to_string())?;
        if response.len() as u64 > MAX_RESPONSE_BYTES {
            return Err("Garden Desk Core response exceeded its limit.".to_owned());
        }
        Ok(response)
    }

    #[cfg(windows)]
    pub(crate) fn exchange(
        &self,
        request: &str,
        read_timeout: Duration,
    ) -> Result<Vec<u8>, String> {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};

        let mut child = Command::new(&self.pipe_guard)
            .arg("request")
            .arg(&self.endpoint)
            .arg(MAX_RESPONSE_BYTES.to_string())
            .arg(read_timeout.as_millis().to_string())
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| error.to_string())?;
        let written = child.stdin.take().unwrap().write_all(request.as_bytes());
        let output = child
            .wait_with_output()
            .map_err(|error| error.to_string())?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
        }
        written.map_err(|error| error.to_string())?;
        Ok(output.stdout)
    }
}
