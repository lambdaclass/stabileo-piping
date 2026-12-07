use std::env;
use std::fs;
use std::io::{self, Read};
use std::process::ExitCode;

use piping_api::{describe_tools, execute, execute_json, load_example, Command, CommandResponse};
use piping_optimize::CoupledConstraints;

fn print_help() {
    println!(
        "\
piping-cli — Deterministic Piping Hydraulics, ASME B31.3 Stress & Optimization CLI

USAGE:
    piping-cli --describe-tools
    piping-cli --example <pump-to-vessel|loop-network> [--report]
    piping-cli --input <file.json>
    piping-cli < command.json
    piping-cli --help

OPTIONS:
    --describe-tools       Print the MCP-compatible JSON tool manifest and exit.
    --example <NAME>       Run coupled evaluation on a built-in example network:
                             - pump-to-vessel  (2-pump DN150 hot-water transfer line)
                             - loop-network    (2-loop water distribution network)
    --report               With --example, print a Markdown engineering calculation report
                           instead of raw JSON.
    --input <FILE>         Read a Command JSON payload from <FILE> and print CommandResponse JSON.
    -h, --help             Show this help message."
    );
}

fn run() -> Result<String, String> {
    let args: Vec<String> = env::args().skip(1).collect();

    if args.is_empty() {
        let mut raw = String::new();
        io::stdin()
            .read_to_string(&mut raw)
            .map_err(|e| format!("Failed to read command JSON from stdin: {e}"))?;
        if raw.trim().is_empty() {
            print_help();
            return Ok(String::new());
        }
        return Ok(execute_json(&raw));
    }

    let mut describe = false;
    let mut example_name: Option<String> = None;
    let mut want_report = false;
    let mut input_path: Option<String> = None;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => {
                print_help();
                return Ok(String::new());
            }
            "--describe-tools" => {
                describe = true;
            }
            "--report" => {
                want_report = true;
            }
            "--example" => {
                i += 1;
                let name = args
                    .get(i)
                    .ok_or_else(|| "Missing argument for --example (expected \"pump-to-vessel\" or \"loop-network\").".to_string())?;
                example_name = Some(name.clone());
            }
            "--input" => {
                i += 1;
                let path = args
                    .get(i)
                    .ok_or_else(|| "Missing file path for --input.".to_string())?;
                input_path = Some(path.clone());
            }
            unknown => {
                return Err(format!(
                    "Unknown argument '{unknown}'. Run `piping-cli --help` for usage."
                ));
            }
        }
        i += 1;
    }

    if describe {
        return serde_json::to_string_pretty(&describe_tools())
            .map_err(|e| format!("Failed to serialize tool manifest: {e}"));
    }

    if let Some(name) = example_name {
        let network = load_example(&name)?;
        let constraints = CoupledConstraints::default();
        if want_report {
            match execute(Command::GenerateReport {
                network,
                constraints,
            }) {
                CommandResponse::Ok { data } => {
                    let md = data
                        .get("markdown")
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| "Report response missing 'markdown' field.".to_string())?;
                    return Ok(md.to_string());
                }
                CommandResponse::Error { message, .. } => return Err(message),
            }
        } else {
            let resp = execute(Command::SolveCoupled {
                network,
                constraints,
            });
            let json = serde_json::to_string_pretty(&resp)
                .map_err(|e| format!("Failed to serialize response: {e}"))?;
            return match resp {
                CommandResponse::Ok { .. } => Ok(json),
                CommandResponse::Error { message, .. } => Err(format!("{message}\n{json}")),
            };
        }
    }

    if let Some(path) = input_path {
        let raw = fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read input file '{path}': {e}"))?;
        return Ok(execute_json(&raw));
    }

    Err("No action specified. Run `piping-cli --help` for usage.".into())
}

fn main() -> ExitCode {
    match run() {
        Ok(output) => {
            if !output.is_empty() {
                println!("{output}");
            }
            ExitCode::SUCCESS
        }
        Err(err) => {
            eprintln!("error: {err}");
            ExitCode::FAILURE
        }
    }
}
