//! Dependency-free Model Context Protocol (MCP) JSON-RPC 2.0 stdio server.
//!
//! Speaks newline-delimited JSON-RPC 2.0 over any [`BufRead`] / [`Write`] pair
//! (standard stdio via [`serve_stdio`]), exposing every typed piping engine
//! command from [`crate::commands::describe_tools`] as an MCP tool.

use std::io::{self, BufRead, Write};

use serde_json::{json, Map, Value};

use crate::commands::{describe_tools, execute, Command, CommandResponse};

/// MCP protocol version advertised during `initialize`.
pub const MCP_PROTOCOL_VERSION: &str = "2024-11-05";
/// MCP server name advertised during `initialize`.
pub const MCP_SERVER_NAME: &str = "stabileo-piping-v2";
/// MCP server version advertised during `initialize`.
pub const MCP_SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");

const ERR_PARSE: i64 = -32700;
const ERR_INVALID_REQUEST: i64 = -32600;
const ERR_METHOD_NOT_FOUND: i64 = -32601;
const ERR_INVALID_PARAMS: i64 = -32602;

/// Convert the internal `describe_tools()` manifest into the MCP `tools/list` tool array,
/// stripping the outer `command` discriminator from each tool's `inputSchema`.
pub fn mcp_tools_list() -> Vec<Value> {
    let manifest = describe_tools();
    let Some(tools) = manifest.get("tools").and_then(Value::as_array) else {
        return Vec::new();
    };

    tools
        .iter()
        .filter_map(|tool| {
            let name = tool.get("name")?.as_str()?;
            let description = tool
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("");
            let mut input_schema = tool
                .get("inputSchema")
                .cloned()
                .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));

            strip_command_discriminator(&mut input_schema);

            Some(json!({
                "name": name,
                "description": description,
                "inputSchema": input_schema,
            }))
        })
        .collect()
}

fn strip_command_discriminator(schema: &mut Value) {
    let Some(obj) = schema.as_object_mut() else {
        return;
    };
    if let Some(props) = obj.get_mut("properties").and_then(Value::as_object_mut) {
        props.remove("command");
    }
    if let Some(req) = obj.get_mut("required").and_then(Value::as_array_mut) {
        req.retain(|item| item.as_str() != Some("command"));
        if req.is_empty() {
            obj.remove("required");
        }
    }
}

fn is_known_tool(tool_name: &str) -> bool {
    let manifest = describe_tools();
    manifest
        .get("tools")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .any(|t| t.get("name").and_then(Value::as_str) == Some(tool_name))
        })
        .unwrap_or(false)
}

fn jsonrpc_ok(id: Value, result: Value) -> String {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    });
    serde_json::to_string(&payload).unwrap_or_else(|_| {
        r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32603,"message":"Failed to serialize JSON-RPC result"}}"#.to_string()
    })
}

fn jsonrpc_err(id: Value, code: i64, message: impl Into<String>) -> String {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into(),
        },
    });
    serde_json::to_string(&payload).unwrap_or_else(|_| {
        r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32603,"message":"Failed to serialize JSON-RPC error"}}"#.to_string()
    })
}

/// Process a single newline-delimited JSON-RPC 2.0 request or notification line.
///
/// Returns `None` for blank lines and JSON-RPC notifications (messages without an `"id"` field),
/// and `Some(compact_json)` for requests or parse errors.
pub fn handle_jsonrpc_line(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }

    let msg: Value = match serde_json::from_str(trimmed) {
        Ok(v) => v,
        Err(err) => {
            return Some(jsonrpc_err(
                Value::Null,
                ERR_PARSE,
                format!("Parse error: {err}"),
            ));
        }
    };

    let Some(obj) = msg.as_object() else {
        return Some(jsonrpc_err(
            Value::Null,
            ERR_INVALID_REQUEST,
            "Invalid Request: JSON-RPC message must be a JSON object.",
        ));
    };

    let id = obj.get("id").cloned();

    let Some(method) = obj.get("method").and_then(Value::as_str) else {
        return Some(jsonrpc_err(
            id.unwrap_or(Value::Null),
            ERR_INVALID_REQUEST,
            "Invalid Request: missing string 'method' field.",
        ));
    };

    // Notifications (no `id` field) must not produce a JSON-RPC response.
    let Some(req_id) = id else {
        let _ = method;
        return None;
    };

    let params = obj.get("params");

    match method {
        "initialize" => Some(jsonrpc_ok(
            req_id,
            json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {
                    "tools": {}
                },
                "serverInfo": {
                    "name": MCP_SERVER_NAME,
                    "version": MCP_SERVER_VERSION,
                }
            }),
        )),
        "ping" => Some(jsonrpc_ok(req_id, json!({}))),
        "tools/list" => Some(jsonrpc_ok(
            req_id,
            json!({
                "tools": mcp_tools_list()
            }),
        )),
        "tools/call" => Some(handle_tools_call(req_id, params)),
        "notifications/initialized" => {
            // If a client erroneously sends an `id` with `notifications/initialized`, ack cleanly.
            Some(jsonrpc_ok(req_id, json!({})))
        }
        other => Some(jsonrpc_err(
            req_id,
            ERR_METHOD_NOT_FOUND,
            format!("Method not found: '{other}'"),
        )),
    }
}

fn handle_tools_call(req_id: Value, params: Option<&Value>) -> String {
    let Some(params_obj) = params.and_then(Value::as_object) else {
        return jsonrpc_err(
            req_id,
            ERR_INVALID_PARAMS,
            "Invalid params: 'tools/call' requires an object with 'name' and optional 'arguments'.",
        );
    };

    let Some(tool_name) = params_obj
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    else {
        return jsonrpc_err(
            req_id,
            ERR_INVALID_PARAMS,
            "Invalid params: 'tools/call' requires a non-empty string 'name'.",
        );
    };

    if !is_known_tool(tool_name) {
        return jsonrpc_err(
            req_id,
            ERR_INVALID_PARAMS,
            format!("Unknown tool '{tool_name}'."),
        );
    }

    let mut args_map: Map<String, Value> = match params_obj.get("arguments") {
        None | Some(Value::Null) => Map::new(),
        Some(Value::Object(map)) => map.clone(),
        Some(_) => {
            return jsonrpc_err(
                req_id,
                ERR_INVALID_PARAMS,
                "Invalid params: 'arguments' must be a JSON object when provided.",
            );
        }
    };

    args_map.insert("command".into(), Value::String(tool_name.to_string()));

    let response = match serde_json::from_value::<Command>(Value::Object(args_map)) {
        Ok(cmd) => execute(cmd),
        Err(err) => CommandResponse::Error {
            message: format!("Invalid arguments for tool '{tool_name}': {err}"),
            details: None,
        },
    };

    let is_error = matches!(response, CommandResponse::Error { .. });
    let text = serde_json::to_string_pretty(&response).unwrap_or_else(|err| {
        format!(
            "{{\"status\":\"error\",\"message\":\"Failed to serialize tool response: {err}\"}}"
        )
    });

    jsonrpc_ok(
        req_id,
        json!({
            "content": [
                {
                    "type": "text",
                    "text": text,
                }
            ],
            "isError": is_error,
        }),
    )
}

/// Serve the MCP JSON-RPC 2.0 loop over arbitrary buffered reader and writer streams.
pub fn serve_io<R: BufRead, W: Write>(reader: R, mut writer: W) -> io::Result<()> {
    for line_res in reader.lines() {
        let line = line_res?;
        if let Some(reply) = handle_jsonrpc_line(&line) {
            writeln!(writer, "{reply}")?;
            writer.flush()?;
        }
    }
    Ok(())
}

/// Serve the MCP JSON-RPC 2.0 protocol over standard input and standard output.
pub fn serve_stdio() -> io::Result<()> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    serve_io(stdin.lock(), stdout.lock())
}
