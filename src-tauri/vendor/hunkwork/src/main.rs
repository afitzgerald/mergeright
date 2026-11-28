use std::{
    env,
    error::Error,
    fs,
    io::{self, Read, Write},
    path::PathBuf,
    process::ExitCode,
};

fn run() -> Result<(), Box<dyn Error>> {
    let mut args = env::args_os().skip(1);
    let mut path = args.next();
    match path.as_deref().and_then(|arg| arg.to_str()) {
        Some("-h" | "--help") => {
            println!("Usage: hunkwork [FILE|-]\nParse a Git diff and write its file changes as JSON. Defaults to stdin.");
            return Ok(());
        }
        Some("-V" | "--version") => {
            println!("hunkwork {}", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        Some("--") => path = args.next(),
        _ => {}
    }
    if args.next().is_some() {
        return Err("expected at most one input file (see --help)".into());
    }
    let diff = match path {
        Some(path) if path != "-" => fs::read_to_string(PathBuf::from(path))?,
        _ => {
            let mut diff = String::new();
            io::stdin().read_to_string(&mut diff)?;
            diff
        }
    };
    let mut output = io::stdout().lock();
    serde_json::to_writer(&mut output, &hunkwork::parse_git_diff(&diff))?;
    writeln!(output)?;
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("hunkwork: {error}");
            ExitCode::FAILURE
        }
    }
}
