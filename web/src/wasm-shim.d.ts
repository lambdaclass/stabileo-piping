/**
 * Ambient wildcard declaration for the `wasm-pack --target web` bundle generated
 * at `src/wasm/piping_wasm.js`. When `src/wasm/piping_wasm.d.ts` exists on disk,
 * TypeScript uses the generated declaration directly; before `wasm-pack` runs,
 * this fallback keeps `tsc --noEmit` green without placing placeholder files in `src/wasm/`.
 */
declare module "*piping_wasm.js" {
  export default function init(module_or_path?: unknown): Promise<unknown>;
  export function structural_preview_json(model: string): string;
  export function compare_caesar_trial(input: string, output: string, settings: string): string;
  export function compare_caesar_exports(input: string, output: string, bilinear: boolean): string;
  export function version(): string;
  export function describe_tools_json(): string;
  export function execute_command_json(raw_json: string): string;
  export function report_markdown_to_html(title: string, markdown: string): string;
  export function check_flange_design_json(request_json: string): string;
  export function load_example_bundle_json(name: string): string;
  export function evaluate_network_json(network_json: string, constraints_json: string): string;
  export function import_text_and_solve_json(content: string): string;
  export function import_text_and_solve_with_options_json(content: string, options_json: string): string;
  export function route_and_build_network_json(req_json: string): string;
}
