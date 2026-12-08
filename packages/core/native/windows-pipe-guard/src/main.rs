#[cfg(windows)]
mod client;
#[cfg(windows)]
mod probe;
#[cfg(windows)]
mod security;
#[cfg(windows)]
mod server;

#[cfg(windows)]
use std::env;
#[cfg(windows)]
use std::error::Error;

#[cfg(windows)]
fn run() -> Result<(), Box<dyn Error>> {
    let mut arguments = env::args().skip(1);
    match (
        arguments.next().as_deref(),
        arguments.next(),
        arguments.next(),
        arguments.next(),
        arguments.next(),
    ) {
        (Some("serve"), Some(endpoint), Some(maximum), Some(parent), None) => {
            server::serve(&endpoint, maximum.parse()?, parent.parse()?)
        }
        (Some("request"), Some(endpoint), Some(maximum), timeout_ms, None) => {
            if let Some(timeout_ms) = timeout_ms {
                let timeout = std::time::Duration::from_millis(timeout_ms.parse()?);
                std::thread::spawn(move || {
                    std::thread::sleep(timeout);
                    eprintln!("Garden Desk Core request timed out.");
                    std::process::exit(1);
                });
            }
            client::request(&endpoint, maximum.parse()?)
        }
        (Some("probe"), Some(endpoint), None, None, None) => probe::probe(&endpoint),
        _ => Err(
            "Usage: garden-desk-pipe-guard <serve ENDPOINT MAXIMUM PARENT_PID|request ENDPOINT MAXIMUM [TIMEOUT_MS]|probe ENDPOINT>.".into(),
        ),
    }
}

#[cfg(windows)]
fn main() {
    if let Err(error) = run() {
        eprintln!("{error}");
        std::process::exit(1);
    }
}

#[cfg(not(windows))]
fn main() {
    println!("The Garden Desk pipe guard is built only on Windows.");
}
