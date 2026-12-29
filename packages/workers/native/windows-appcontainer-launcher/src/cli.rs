use crate::process;
use std::env;
use std::error::Error;
use std::path::PathBuf;

pub enum Command {
    GpuInfo,
    Prepare { read_roots: Vec<PathBuf> },
    Run(RunArguments),
    RunServer(ServerArguments),
    Connect { socket: PathBuf },
}

pub struct ServerArguments {
    pub parent_pid: u32,
    pub executable: PathBuf,
    pub scratch: PathBuf,
    pub memory_bytes: usize,
    pub gpu: GpuArguments,
    pub read_paths: Vec<PathBuf>,
    pub arguments: Vec<String>,
}

pub struct RunArguments {
    pub executable: PathBuf,
    pub worker_entry: PathBuf,
    pub scratch: PathBuf,
    pub model: Option<PathBuf>,
    pub memory_bytes: usize,
    pub gpu: GpuArguments,
}

#[derive(Default)]
pub struct GpuArguments {
    pub backend: Option<process::GpuBackend>,
    pub backend_name: Option<String>,
    pub device: Option<String>,
    pub expected_name: Option<String>,
    pub memory_kind: Option<String>,
    pub detected_memory_bytes: Option<usize>,
}

fn value(values: &[(String, String)], name: &str) -> Result<String, Box<dyn Error>> {
    values
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.clone())
        .ok_or_else(|| format!("Missing required argument {name}.").into())
}

fn optional(values: &[(String, String)], name: &str) -> Option<String> {
    values
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.clone())
}

fn gpu_arguments(values: &[(String, String)]) -> Result<GpuArguments, Box<dyn Error>> {
    let backend_name = optional(values, "--gpu-backend");
    let backend = match backend_name.as_deref() {
        Some("cuda") => Some(process::GpuBackend::Cuda),
        Some("hip") => Some(process::GpuBackend::Hip),
        Some(_) => return Err("GPU backend must be cuda or hip.".into()),
        None => None,
    };
    let device_index = optional(values, "--gpu-device-index")
        .map(|value| value.parse::<u32>())
        .transpose()?;
    let cuda_uuid = optional(values, "--cuda-device-uuid");
    if cuda_uuid.is_some() && !matches!(backend, Some(process::GpuBackend::Cuda)) {
        return Err("A CUDA UUID requires the CUDA backend.".into());
    }
    if device_index.is_some() && backend.is_none() {
        return Err("A GPU device index requires a GPU backend.".into());
    }
    let memory_kind = optional(values, "--gpu-memory-kind");
    if !matches!(
        memory_kind.as_deref(),
        None | Some("dedicated") | Some("unified")
    ) {
        return Err("GPU memory kind must be dedicated or unified.".into());
    }
    let expected_name = optional(values, "--expected-gpu-name");
    if expected_name
        .as_ref()
        .is_some_and(|value| value.is_empty() || value.len() > 512)
    {
        return Err("Expected GPU name has an invalid size.".into());
    }
    Ok(GpuArguments {
        backend,
        backend_name,
        device: cuda_uuid.or_else(|| device_index.map(|index| index.to_string())),
        expected_name,
        memory_kind,
        detected_memory_bytes: optional(values, "--detected-gpu-memory")
            .map(|value| value.parse::<usize>())
            .transpose()?,
    })
}

pub fn parse() -> Result<Command, Box<dyn Error>> {
    let mut arguments = env::args().skip(1);
    let action = arguments.next().ok_or("Missing helper action.")?;
    let mut values = Vec::new();
    let mut read_roots = Vec::new();
    let mut child_arguments = Vec::new();
    while let Some(key) = arguments.next() {
        if key == "--" {
            if action != "run-server" {
                return Err("Only run-server accepts runtime arguments.".into());
            }
            child_arguments.extend(arguments);
            break;
        }
        let argument = arguments
            .next()
            .ok_or("Every helper argument must have a value.")?;
        if key == "--read" {
            read_roots.push(PathBuf::from(argument));
        } else {
            values.push((key, argument));
        }
    }
    match action.as_str() {
        "run-server" => Ok(Command::RunServer(ServerArguments {
            parent_pid: value(&values, "--parent-pid")?.parse()?,
            executable: PathBuf::from(value(&values, "--executable")?),
            scratch: PathBuf::from(value(&values, "--scratch")?),
            memory_bytes: value(&values, "--memory")?.parse()?,
            gpu: gpu_arguments(&values)?,
            read_paths: read_roots,
            arguments: child_arguments,
        })),
        "connect" if values.len() == 1 && read_roots.is_empty() && child_arguments.is_empty() => {
            Ok(Command::Connect { socket: PathBuf::from(value(&values, "--socket")?) })
        }
        "gpu-info" if values.is_empty() && read_roots.is_empty() => Ok(Command::GpuInfo),
        "prepare" if values.is_empty() && !read_roots.is_empty() => {
            Ok(Command::Prepare { read_roots })
        }
        "run" if read_roots.is_empty() => Ok(Command::Run(RunArguments {
            executable: PathBuf::from(value(&values, "--executable")?),
            worker_entry: PathBuf::from(value(&values, "--worker")?),
            scratch: PathBuf::from(value(&values, "--scratch")?),
            model: values
                .iter()
                .find(|(key, _)| key == "--model")
                .map(|(_, path)| PathBuf::from(path)),
            memory_bytes: value(&values, "--memory")?.parse()?,
            gpu: gpu_arguments(&values)?,
        })),
        _ => Err("Usage: garden-desk-appcontainer-launcher <gpu-info|prepare --read PATH...|run --executable PATH --worker PATH --scratch PATH --memory BYTES [--model PATH] [--gpu-backend cuda|hip --gpu-device-index INDEX]|run-server --parent-pid PID --executable PATH --scratch PATH --memory BYTES [--read PATH] [--gpu-backend cuda --cuda-device-uuid UUID] -- RUNTIME_ARGS...|connect --socket PATH>".into()),
    }
}
