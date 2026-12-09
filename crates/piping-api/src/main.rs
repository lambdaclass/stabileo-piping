use std::env;
use std::fs;
use std::io::{self, Read};
use std::process::ExitCode;

use piping_api::{describe_tools, execute, execute_json, load_example, Command, CommandResponse};
use piping_interop::detect_and_import;
use piping_ir::validate_network;
use piping_optimize::CoupledConstraints;
use serde_json::json;

fn print_help() {
    println!(
        "\
piping-cli — Deterministic Piping Hydraulics, ASME B31.3 Stress & Optimization CLI

USAGE:
    piping-cli --mcp
    piping-cli --describe-tools
    piping-cli --example <pump-to-vessel|loop-network> [--report | --report-html]
    piping-cli --import <file.pcf|file.cii> [--report | --report-html]
    piping-cli --input <file.json>
    piping-cli < command.json
    piping-cli --help

OPTIONS:
    --mcp                  Start the Model Context Protocol (MCP) JSON-RPC 2.0 server over stdio.
    --describe-tools       Print the MCP-compatible JSON tool manifest and exit.
    --example <NAME>       Run coupled evaluation on a built-in example network:
                             - pump-to-vessel  (2-pump DN150 hot-water transfer line)
                             - loop-network    (2-loop water distribution network)
    --import <FILE>        Auto-detect and import a PCF or CAESAR II (.cii) piping file,
                           validate the resulting PipingNetwork IR, and run coupled analysis.
    --report               With --example or --import, print a Markdown engineering calculation
                           report instead of raw JSON.
    --report-html          With --example or --import, print the same report as a standalone
                           printable HTML page (print it to PDF from a browser).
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

    let mut mcp_mode = false;
    let mut describe = false;
    let mut example_name: Option<String> = None;
    let mut import_path: Option<String> = None;
    let mut want_report = false;
    let mut want_html = false;
    let mut input_path: Option<String> = None;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => {
                print_help();
                return Ok(String::new());
            }
            "--mcp" => {
                mcp_mode = true;
            }
            "--describe-tools" => {
                describe = true;
            }
            "--report" => {
                want_report = true;
            }
            "--report-html" => {
                want_html = true;
            }
            "--example" => {
                i += 1;
                let name = args
                    .get(i)
                    .ok_or_else(|| "Missing argument for --example (expected \"pump-to-vessel\" or \"loop-network\").".to_string())?;
                example_name = Some(name.clone());
            }
            "--import" => {
                i += 1;
                let path = args
                    .get(i)
                    .ok_or_else(|| "Missing file path for --import (expected a .pcf or .cii file).".to_string())?;
                import_path = Some(path.clone());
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

    if mcp_mode {
        piping_api::mcp::serve_stdio().map_err(|e| format!("MCP stdio server error: {e}"))?;
        return Ok(String::new());
    }

    if describe {
        return serde_json::to_string_pretty(&describe_tools())
            .map_err(|e| format!("Failed to serialize tool manifest: {e}"));
    }

    if let Some(name) = example_name {
        let network = load_example(&name)?;
        return run_network_action(network, want_report || want_html, want_html, None);
    }

    if let Some(path) = import_path {
        let raw = fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read piping file '{path}': {e}"))?;
        let imported = detect_and_import(&raw)
            .map_err(|e| format!("Failed to import '{path}': {e}"))?;
        if let Err(errors) = validate_network(&imported.network) {
            let details = serde_json::to_string_pretty(&errors).unwrap_or_default();
            return Err(format!(
                "Imported network from '{path}' failed validation with {} error(s):\n{details}",
                errors.len()
            ));
        }
        let import_meta = json!({
            "sourcePath": path,
            "summary": imported.summary,
            "warnings": imported.warnings,
        });
        return run_network_action(imported.network, want_report || want_html, want_html, Some(import_meta));
    }

    if let Some(path) = input_path {
        let raw = fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read input file '{path}': {e}"))?;
        return Ok(execute_json(&raw));
    }

    Err("No action specified. Run `piping-cli --help` for usage.".into())
}

fn run_network_action(
    network: piping_ir::PipingNetwork,
    want_report: bool,
    want_html: bool,
    import_meta: Option<serde_json::Value>,
) -> Result<String, String> {
    let constraints = CoupledConstraints::default();
    if want_report {
        match execute(Command::GenerateReport {
            network,
            constraints,
            occasional: Vec::new(),
            condition_index: None,
            hydrotest_pressure_pa: None,
        }) {
            CommandResponse::Ok { data } => {
                let md = data
                    .get(if want_html { "html" } else { "markdown" })
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "Report response missing 'markdown' field.".to_string())?;
                Ok(md.to_string())
            }
            CommandResponse::Error { message, .. } => Err(message),
        }
    } else {
        let resp = execute(Command::SolveCoupled {
            network,
            constraints,
        });
        let resp = match (resp, import_meta) {
            (CommandResponse::Ok { data }, Some(meta)) => CommandResponse::Ok {
                data: json!({
                    "import": meta,
                    "evaluation": data,
                }),
            },
            (other, _) => other,
        };
        let json = serde_json::to_string_pretty(&resp)
            .map_err(|e| format!("Failed to serialize response: {e}"))?;
        match resp {
            CommandResponse::Ok { .. } => Ok(json),
            CommandResponse::Error { message, .. } => Err(format!("{message}\n{json}")),
        }
    }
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
