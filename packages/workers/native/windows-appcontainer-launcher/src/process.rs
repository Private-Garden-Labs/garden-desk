use crate::sandbox::{AppContainer, Pointer};
use crate::win32::*;
use std::error::Error;
use std::ffi::OsStr;
use std::mem::{size_of, zeroed};
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr::null_mut;

#[derive(Default)]
pub(crate) struct GpuEnvironment {
    pub(crate) backend: Option<GpuBackend>,
    pub(crate) device: Option<String>,
}

#[derive(Clone, Copy)]
pub(crate) enum GpuBackend {
    Cuda,
    Hip,
}

fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain(Some(0)).collect()
}

fn quote(value: &str) -> String {
    let mut quoted = String::from("\"");
    let mut backslashes = 0;
    for character in value.chars() {
        if character == '\\' {
            backslashes += 1;
        } else {
            quoted.push_str(&"\\".repeat(if character == '"' {
                backslashes * 2 + 1
            } else {
                backslashes
            }));
            quoted.push(character);
            backslashes = 0;
        }
    }
    quoted.push_str(&"\\".repeat(backslashes * 2));
    quoted.push('"');
    quoted
}

fn command_line(executable: &Path, arguments: &[String]) -> Vec<u16> {
    let mut value = quote(&executable.to_string_lossy());
    for argument in arguments {
        value.push(' ');
        value.push_str(&quote(argument));
    }
    wide(OsStr::new(&value))
}

fn environment(scratch: &Path, profile: &Path, gpu: GpuEnvironment) -> Vec<u16> {
    let windows = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".to_owned());
    let scratch = scratch.to_string_lossy();
    let drive = scratch.get(..2).unwrap_or("C:");
    let mut values = vec![
        format!("={drive}={scratch}"),
        format!("HOME={scratch}"),
        format!("APPDATA={}", profile.display()),
        format!("LOCALAPPDATA={}", profile.display()),
        format!("TEMP={scratch}"),
        format!("TMP={scratch}"),
        format!("USERPROFILE={scratch}"),
        format!("WINDIR={windows}"),
        format!("SystemRoot={windows}"),
        format!("PATH={windows}\\System32"),
        "NODE_NO_WARNINGS=1".to_owned(),
        "GARDEN_DESK_APPCONTAINER_LOCKED=1".to_owned(),
    ];
    match (gpu.backend, gpu.device) {
        (None, _) => {
            values.push("CUDA_VISIBLE_DEVICES=-1".to_owned());
            values.push("HIP_VISIBLE_DEVICES=-1".to_owned());
        }
        (Some(GpuBackend::Cuda), Some(device)) => {
            values.push(format!("CUDA_VISIBLE_DEVICES={device}"));
        }
        (Some(GpuBackend::Hip), Some(device)) => {
            values.push(format!("HIP_VISIBLE_DEVICES={device}"));
        }
        (Some(_), None) => {}
    }
    values.sort_by_key(|value| value.to_ascii_uppercase());
    values.join("\0").encode_utf16().chain([0, 0]).collect()
}

fn startup(attributes: Pointer) -> StartupInfoEx {
    let mut startup: StartupInfoEx = unsafe { zeroed() };
    startup.startup.cb = size_of::<StartupInfoEx>() as u32;
    startup.startup.flags = STARTF_USESTDHANDLES;
    startup.startup.stdin = unsafe { GetStdHandle((-10_i32) as u32) };
    startup.startup.stdout = unsafe { GetStdHandle((-11_i32) as u32) };
    startup.startup.stderr = unsafe { GetStdHandle((-12_i32) as u32) };
    startup.attributes = attributes;
    startup
}

fn create_process(
    executable: &Path,
    arguments: &[String],
    scratch: &Path,
    profile: &Path,
    gpu: GpuEnvironment,
    startup: &mut StartupInfoEx,
) -> Result<ProcessInformation, Box<dyn Error>> {
    let mut information: ProcessInformation = unsafe { zeroed() };
    let mut command = command_line(executable, arguments);
    let mut environment = environment(scratch, profile, gpu);
    let application = wide(executable.as_os_str());
    let directory = wide(scratch.as_os_str());
    let flags = EXTENDED_STARTUPINFO_PRESENT
        | CREATE_UNICODE_ENVIRONMENT
        | CREATE_SUSPENDED
        | CREATE_NO_WINDOW;
    if unsafe {
        CreateProcessW(
            application.as_ptr(),
            command.as_mut_ptr(),
            null_mut(),
            null_mut(),
            1,
            flags,
            environment.as_mut_ptr().cast(),
            directory.as_ptr(),
            &mut startup.startup,
            &mut information,
        )
    } == 0
    {
        return Err(last_error("sandboxed process creation"));
    }
    Ok(information)
}

pub(crate) fn run_sandboxed(
    executable: &Path,
    arguments: &[String],
    scratch: &Path,
    memory_bytes: usize,
    container: &AppContainer,
    gpu: GpuEnvironment,
    parent_pid: Option<u32>,
) -> Result<i32, Box<dyn Error>> {
    const SYNCHRONIZE: u32 = 0x0010_0000;
    let profile = container.profile_path()?;
    let parent = parent_pid
        .map(|pid| {
            Handle::new(
                unsafe { OpenProcess(SYNCHRONIZE, 0, pid) },
                "parent process",
            )
        })
        .transpose()?;
    let job = job(memory_bytes)?;
    let mut capabilities = SecurityCapabilities {
        app_container_sid: container.sid(),
        capabilities: null_mut(),
        capability_count: 0,
        reserved: 0,
    };
    let mut attributes = AttributeList::new(1)?;
    attributes.update(ATTRIBUTE_SECURITY_CAPABILITIES, &mut capabilities)?;
    let mut startup = startup(attributes.pointer());
    let information = create_process(executable, arguments, scratch, &profile, gpu, &mut startup)?;
    let process = Handle::new(information.process, "sandboxed process")?;
    let thread = Handle::new(information.thread, "sandboxed process thread")?;
    if unsafe { AssignProcessToJobObject(job.pointer(), process.pointer()) } == 0 {
        unsafe { TerminateProcess(process.pointer(), 1) };
        return Err(last_error("sandbox job assignment"));
    }
    if unsafe { ResumeThread(thread.pointer()) } == u32::MAX {
        return Err(last_error("sandboxed process resume"));
    }
    let mut handles = vec![process.pointer()];
    if let Some(parent) = &parent {
        handles.push(parent.pointer());
    }
    match unsafe { WaitForMultipleObjects(handles.len() as u32, handles.as_ptr(), 0, INFINITE) } {
        0 => {}
        1 => return Ok(1),
        _ => return Err(last_error("sandboxed process wait")),
    }
    let mut exit_code = 1;
    if unsafe { GetExitCodeProcess(process.pointer(), &mut exit_code) } == 0 {
        return Err(last_error("sandboxed process exit query"));
    }
    drop(job);
    Ok(exit_code as i32)
}
