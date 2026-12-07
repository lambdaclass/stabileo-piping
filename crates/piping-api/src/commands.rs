use piping_hydraulics::{solve_hydraulics, HydraulicOptions};
use piping_ir::{validate_network, EdgeId, PipingNetwork, Vec3};
use piping_optimize::{
    evaluate_coupled, optimize_diameters, place_supports_for_spans, size_expansion_loop,
    CoupledConstraints,
};
use piping_stress::{solve_stress, StressOptions};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::examples::{epanet_loop_example, pump_to_vessel_example};
use crate::report::render_markdown_report;

/// Deterministic AI-agent typed command protocol.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "command", rename_all = "camelCase")]
pub enum Command {
    /// Return structured MCP-compatible JSON tool definitions for every command.
    DescribeTools,
    /// Load a built-in industrial piping example (`"pump-to-vessel"` or `"loop-network"`).
    LoadExample { name: String },
    /// Validate network topology, pipe catalog sizes, materials, fluid properties, and boundary conditions.
    Validate { network: PipingNetwork },
    /// Run steady-state hydraulic network analysis (heads, pressures, flows, velocities, pump NPSH).
    SolveHydraulics {
        network: PipingNetwork,
        #[serde(default)]
        options: HydraulicOptions,
    },
    /// Run 3D linear-elastic ASME B31.3 piping stress analysis (sustained SL, expansion SE/SA, support reactions).
    SolveStress {
        network: PipingNetwork,
        #[serde(default)]
        options: StressOptions,
    },
    /// Run coupled hydraulic + ASME B31.3 stress + obstacle clearance evaluation and certificate check.
    SolveCoupled {
        network: PipingNetwork,
        #[serde(default)]
        constraints: CoupledConstraints,
    },
    /// Optimize discrete standard pipe diameters under coupled hydraulic, B31.3 stress, and clearance constraints.
    OptimizeDiameters {
        network: PipingNetwork,
        #[serde(default)]
        constraints: CoupledConstraints,
    },
    /// Automatically subdivide unsupported pipe spans and place intermediate rest supports.
    PlaceSupports { network: PipingNetwork },
    /// Insert and size a 3D thermal expansion loop on `edge_id` offset in direction `side`.
    SizeExpansionLoop {
        network: PipingNetwork,
        #[serde(rename = "edgeId", alias = "edge_id")]
        edge_id: EdgeId,
        side: Vec3,
        #[serde(default)]
        constraints: CoupledConstraints,
    },
    /// Run coupled evaluation and generate a complete Markdown engineering calculation report.
    GenerateReport {
        network: PipingNetwork,
        #[serde(default)]
        constraints: CoupledConstraints,
    },
}

/// Uniform envelope returned by every command execution.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum CommandResponse {
    Ok {
        data: Value,
    },
    Error {
        message: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        details: Option<Value>,
    },
}

/// Load a built-in example network by canonical slug.
pub fn load_example(name: &str) -> Result<PipingNetwork, String> {
    match name.trim() {
        "pump-to-vessel" => Ok(pump_to_vessel_example()),
        "loop-network" => Ok(epanet_loop_example()),
        other => Err(format!(
            "Unknown example '{other}'. Available examples: \"pump-to-vessel\", \"loop-network\"."
        )),
    }
}

/// Return MCP-compatible tool definitions describing every command in the protocol.
pub fn describe_tools() -> Value {
    let network_schema = json!({
        "type": "object",
        "description": "PipingNetwork IR document (version, name, installTemperatureC, fluid, materials, conditions, nodes, edges, obstacles)."
    });
    let constraints_schema = json!({
        "type": "object",
        "description": "Optional CoupledConstraints (maxStressRatio, maxVelocityMS, minPressurePa, minClearanceM, requireNpshPositive)."
    });

    json!({
        "schemaVersion": "1.0",
        "protocol": "mcp-compatible",
        "server": "stabileo-piping-v2",
        "tools": [
            {
                "name": "describeTools",
                "description": "Return structured MCP-compatible JSON tool definitions for every piping engine command.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "describeTools" }
                    },
                    "required": ["command"],
                    "additionalProperties": false
                }
            },
            {
                "name": "loadExample",
                "description": "Load a built-in industrial piping benchmark network (\"pump-to-vessel\" or \"loop-network\").",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "loadExample" },
                        "name": {
                            "type": "string",
                            "enum": ["pump-to-vessel", "loop-network"],
                            "description": "Canonical example network identifier."
                        }
                    },
                    "required": ["command", "name"],
                    "additionalProperties": false
                }
            },
            {
                "name": "validate",
                "description": "Validate piping network topology, ASME pipe sizes, material references, fluid properties, and hydraulic/structural boundary conditions.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "validate" },
                        "network": network_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveHydraulics",
                "description": "Solve steady-state incompressible pipe network hydraulics (Todini-Pilati GGA, Darcy-Weisbach Colebrook-White friction, minor losses, pump curves, node heads/pressures, velocities, NPSH margins, and mass/energy certificate).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveHydraulics" },
                        "network": network_schema,
                        "options": {
                            "type": "object",
                            "description": "Optional HydraulicOptions (maxIterations, headToleranceM, flowToleranceM3S, minPressurePa)."
                        }
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveStress",
                "description": "Solve 3D linear-elastic beam FEA and ASME B31.3 / B31J piping stress checks (SL sustained, SE thermal expansion vs SA allowable, wall thickness, and support reactions with Em/Ea scaling).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveStress" },
                        "network": network_schema,
                        "options": {
                            "type": "object",
                            "description": "Optional StressOptions (corrosionAllowanceM, millTolerance, qualityFactorE, weldFactorW, yCoeff, certifyLinear, useNonlinearContact)."
                        }
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveCoupled",
                "description": "Run coupled hydraulic, ASME B31.3 stress, 3D obstacle clearance, and ASME B31.1 support-span evaluation and return a design compliance certificate.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveCoupled" },
                        "network": network_schema,
                        "constraints": constraints_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "optimizeDiameters",
                "description": "Optimize discrete ASME standard pipe nominal diameters (DN) to minimize capital cost while satisfying coupled hydraulic, B31.3 stress, span, and clearance constraints.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "optimizeDiameters" },
                        "network": network_schema,
                        "constraints": constraints_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "placeSupports",
                "description": "Subdivide long horizontal pipe spans and place intermediate rest supports to satisfy ASME B31.1 Table 121.5 span limits.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "placeSupports" },
                        "network": network_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "sizeExpansionLoop",
                "description": "Insert and size a 4-bend long-radius 3D U-shaped thermal expansion loop on a target pipe edge in the specified perpendicular direction to reduce ASME B31.3 expansion stress.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "sizeExpansionLoop" },
                        "network": network_schema,
                        "edgeId": {
                            "type": "integer",
                            "minimum": 0,
                            "description": "Target pipe edge ID on which to insert the expansion loop."
                        },
                        "side": {
                            "type": "array",
                            "items": { "type": "number" },
                            "minItems": 3,
                            "maxItems": 3,
                            "description": "3D unit/direction vector [x, y, z] perpendicular to the pipe axis indicating which side the loop projects toward."
                        },
                        "constraints": constraints_schema
                    },
                    "required": ["command", "network", "edgeId", "side"],
                    "additionalProperties": false
                }
            },
            {
                "name": "generateReport",
                "description": "Run coupled hydraulic/stress/clearance analysis and render a complete Markdown engineering calculation report alongside the structured evaluation.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "generateReport" },
                        "network": network_schema,
                        "constraints": constraints_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            }
        ]
    })
}

/// Execute a typed `Command` deterministically and return a `CommandResponse`.
pub fn execute(cmd: Command) -> CommandResponse {
    match cmd {
        Command::DescribeTools => CommandResponse::Ok {
            data: describe_tools(),
        },
        Command::LoadExample { name } => match load_example(&name) {
            Ok(net) => ok_json(&net),
            Err(message) => CommandResponse::Error {
                message,
                details: Some(json!({
                    "availableExamples": ["pump-to-vessel", "loop-network"]
                })),
            },
        },
        Command::Validate { network } => match validate_network(&network) {
            Ok(summary) => ok_json(&summary),
            Err(errors) => CommandResponse::Error {
                message: format!("Network validation failed with {} error(s).", errors.len()),
                details: serde_json::to_value(&errors).ok(),
            },
        },
        Command::SolveHydraulics { network, options } => {
            from_result(solve_hydraulics(&network, &options))
        }
        Command::SolveStress { network, options } => from_result(solve_stress(&network, &options)),
        Command::SolveCoupled {
            network,
            constraints,
        } => from_result(evaluate_coupled(&network, &constraints)),
        Command::OptimizeDiameters {
            network,
            constraints,
        } => from_result(optimize_diameters(&network, &constraints)),
        Command::PlaceSupports { network } => {
            let (updated_network, added_supports) = place_supports_for_spans(&network);
            ok_json(&json!({
                "network": updated_network,
                "addedSupports": added_supports,
            }))
        }
        Command::SizeExpansionLoop {
            network,
            edge_id,
            side,
            constraints,
        } => from_result(size_expansion_loop(&network, edge_id, side, &constraints)),
        Command::GenerateReport {
            network,
            constraints,
        } => match evaluate_coupled(&network, &constraints) {
            Ok(eval) => {
                let markdown = render_markdown_report(&network, &eval);
                match serde_json::to_value(&eval) {
                    Ok(evaluation) => CommandResponse::Ok {
                        data: json!({
                            "markdown": markdown,
                            "evaluation": evaluation,
                        }),
                    },
                    Err(err) => CommandResponse::Error {
                        message: format!("Failed to serialize coupled evaluation: {err}"),
                        details: None,
                    },
                }
            }
            Err(message) => CommandResponse::Error {
                message,
                details: None,
            },
        },
    }
}

/// Parse a JSON command string, execute it, and return the serialized JSON `CommandResponse`.
pub fn execute_json(raw: &str) -> String {
    let response = match serde_json::from_str::<Command>(raw) {
        Ok(cmd) => execute(cmd),
        Err(err) => CommandResponse::Error {
            message: format!("Invalid command JSON: {err}"),
            details: None,
        },
    };
    serde_json::to_string_pretty(&response).unwrap_or_else(|err| {
        format!(
            "{{\"status\":\"error\",\"message\":\"Failed to serialize response: {}\"}}",
            err
        )
    })
}

fn ok_json<T: Serialize>(value: &T) -> CommandResponse {
    match serde_json::to_value(value) {
        Ok(data) => CommandResponse::Ok { data },
        Err(err) => CommandResponse::Error {
            message: format!("Failed to serialize command result: {err}"),
            details: None,
        },
    }
}

fn from_result<T: Serialize>(res: Result<T, String>) -> CommandResponse {
    match res {
        Ok(val) => ok_json(&val),
        Err(message) => CommandResponse::Error {
            message,
            details: None,
        },
    }
}
