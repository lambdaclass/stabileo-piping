import { caseGoverning, type LoadCaseSet, type StressType } from "./load-cases.ts";
import type { ReportInfo } from "./report-info.ts";
import { buildReport, caseVerdict, REPORTS, type ReportId } from "./reports.ts";
import type { Issue, PipingBundle } from "./types.ts";
import type { Units } from "./units.ts";
import type { Stroke } from "./hanger-stroke.ts";
import { nozzleRows } from "./nozzle-schedule.ts";

const STORAGE = "stabileo-piping.print-templates.v1";
const choices = REPORTS.filter(r => r.id !== "summary" && r.id !== "pressureRanges");
const labels: Record<StressType, string> = {
  OPE: "Operating", SUS: "Sustained", EXP: "Expansion", OCC: "Occasional", HYD: "Hydrotest",
};
const types = Object.keys(labels) as StressType[];

export interface PrintTemplate {
  name: string;
  tables: ReportId[];
  types: StressType[];
  titleFields: boolean;
}

export const fullPrint: PrintTemplate = {
  name: "", tables: choices.map(r => r.id), types, titleFields: false,
};

/** Always resolve the types against the current solve. Case keys never enter storage. */
export function printPlan(template: PrintTemplate, set: LoadCaseSet) {
  const selected = (id: ReportId) => template.tables.includes(id);
  const reports = REPORTS.filter(r => r.id === "summary" || r.id === "pressureRanges" || selected(r.id));
  const details = reports.filter(r => r.perCase);
  const cases = set.cases.filter(c => template.types.includes(c.type));
  const missing = template.types.filter(type => !cases.some(c => c.type === type));
  const excluded = types.filter(type => !template.types.includes(type));
  const omitted = choices.filter(r => !selected(r.id)).map(r => r.label);
  const complete = !omitted.length && !excluded.length && !template.titleFields;
  const label = template.name || (complete ? "Complete report" : "Custom report");
  const detail = details.length ? "Detail · " + details.map(r => r.label).join(", ") + " · " +
    (excluded.length ? template.types.join(", ") : "All types") + " · " + cases.length + " of " + set.cases.length + " cases"
    : "No case detail tables selected.";
  const supportNote = selected("supportLoads") ? "" :
    "Support load sheets are outside this extract. Printing skips their preparation and omits their load and transfer warnings.";
  const scope = [
    "Global · all cases in the stress summary, available warnings and any pressure changes.",
    "The design verdict covers the coupled evaluation. Separate checks, including spring travel, may fail independently.",
    "Other global tables · " + (reports.filter(r => !r.perCase && selected(r.id)).map(r => r.label).join(", ") || "none"),
    detail,
    details.length && excluded.length ? "Excluded from detail · " + excluded.join(", ") : "",
    omitted.length ? "Omitted tables · " + omitted.join(", ") : "",
  ].filter(Boolean);
  const warning = !details.length ? "" : !cases.length ? "No matching load cases. Global tables only."
    : missing.length && excluded.length ? "No current cases for " + missing.join(", ") + "." : "";
  return {label, complete, detail, scope, warning, supportNote, reports, keys: cases.map(c => c.key)};
}

/** A local name is for choosing a template, never a project identifier. */
function templates(text: string | null): PrintTemplate[] {
  const data: unknown = text === null ? [] : JSON.parse(text);
  if (!Array.isArray(data)) throw Error();
  const names = new Set<string>();
  const allowed = (a: unknown, options: readonly string[]) =>
    Array.isArray(a) && new Set(a).size === a.length && a.every(x => options.includes(x));
  return data.map(item => {
    const {name, tables, types, titleFields} = item;
    if (typeof name !== "string" || !name.trim() || name !== name.trim() || names.has(name) ||
        !allowed(tables, fullPrint.tables) || !allowed(types, fullPrint.types) ||
        typeof titleFields !== "boolean" || (!types.length && choices.some(r => r.perCase && tables.includes(r.id))))
      throw Error();
    names.add(name);
    return {name, tables, types, titleFields};
  });
}

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function openPrintTemplate(active: PrintTemplate, set: LoadCaseSet, apply: (next: PrintTemplate) => void) {
  const dialog = byId<HTMLDialogElement>("print-template");
  const picker = byId<HTMLSelectElement>("pt-picker");
  const name = byId<HTMLInputElement>("pt-name");
  const header = byId<HTMLInputElement>("pt-header");
  const remove = byId<HTMLButtonElement>("pt-delete");
  const save = byId<HTMLButtonElement>("pt-save");
  const use = byId<HTMLButtonElement>("pt-apply");
  const note = byId("pt-status");
  const preview = byId("pt-preview");
  let saved: PrintTemplate[] = [];
  let original: string | null;
  let available = true;
  note.textContent = "";
  try {
    original = localStorage.getItem(STORAGE);
    saved = templates(original);
  } catch {
    available = false;
    note.textContent = "Cannot read saved templates. Apply a selection for this session.";
  }

  const fields = (id: string, values: {key:string; text:string}[]) => {
    const host = byId(id);
    host.replaceChildren();
    return values.map(({key, text}) => {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = key;
      label.append(box, text);
      host.append(label);
      return box;
    });
  };
  const reportFields = (id: string, perCase: boolean) =>
    fields(id, choices.filter(r => r.perCase === perCase).map(r => ({key:r.id, text:r.label})));
  const detail = reportFields("pt-detail", true);
  const global = reportFields("pt-global", false);
  const type = fields("pt-types", types.map(key => ({key,
    text: key + " · " + labels[key] + " (" + set.cases.filter(c => c.type === key).length + ")"})));
  const tables = [...detail, ...global];
  const checked = (boxes: HTMLInputElement[], key: string) => boxes.some(b => b.value === key && b.checked);
  const read = (): PrintTemplate => ({
    name: "", titleFields: header.checked,
    tables: fullPrint.tables.filter(id => checked(tables,id)),
    types: types.filter(key => checked(type,key)),
  });
  const same = (a: PrintTemplate, b: PrintTemplate) => a.titleFields === b.titleFields &&
    a.tables.join() === b.tables.join() && a.types.join() === b.types.join();
  const selected = () => saved.find(t => t.name === picker.value);
  const refresh = () => {
    const draft = read();
    const hasDetails = detail.some(b => b.checked);
    const invalid = hasDetails && !draft.types.length;
    const plan = printPlan(draft, set);
    const problem = invalid ? "Select a case type or clear the detail tables." : plan.warning;
    byId<HTMLFieldSetElement>("pt-cases").disabled = !hasDetails;
    const summary = hasDetails ? plan.detail : "Global tables only · all cases remain in the summary.";
    preview.textContent = invalid ? problem : [summary, plan.warning, plan.supportNote].filter(Boolean).join(" · ");
    preview.classList.toggle("attention", !!problem);
    use.disabled = invalid;
    save.disabled = !available || !name.value.trim() || invalid;
    save.textContent = selected()?.name === name.value.trim() ? "Update" : "Save as";
    remove.disabled = !available || !selected();
  };
  const show = (t: PrintTemplate) => {
    name.value = t.name;
    header.checked = t.titleFields;
    for (const box of tables) box.checked = t.tables.includes(box.value as ReportId);
    for (const box of type) box.checked = t.types.includes(box.value as StressType);
    refresh();
  };
  const list = (t: PrintTemplate) => {
    picker.replaceChildren(new Option("Complete report", ""), ...saved.map(row => new Option(row.name,row.name)));
    const match = saved.find(s => t.name === s.name && same(t,s));
    if (match) picker.value = match.name;
    else if (!same(t,fullPrint)) {
      const draft = new Option("Custom selection", "", false, true);
      draft.disabled = true;
      picker.add(draft);
    }
    show(match ?? {...t,name:""});
  };
  const write = (entries: PrintTemplate[]) => {
    try {
      if (localStorage.getItem(STORAGE) !== original) {
        note.textContent = "Templates changed in another window. Reopen Print setup before saving.";
        return false;
      }
      const text = JSON.stringify(entries);
      localStorage.setItem(STORAGE,text);
      original = text;
      saved = entries;
      return true;
    } catch {
      note.textContent = "Cannot save in this browser. Apply a selection for this session.";
      return false;
    }
  };
  picker.onchange = () => show(selected() ?? fullPrint);
  name.oninput = refresh;
  for (const box of [...tables,...type,header]) box.onchange = refresh;
  byId("pt-all").onclick = () => { picker.selectedIndex = 0; show(fullPrint); };
  byId("pt-summary").onclick = () => { for (const box of tables) box.checked = false; refresh(); };
  save.onclick = () => {
    const next = {...read(),name:name.value.trim()};
    const old = saved.find(t => t.name === next.name);
    if (old && old !== selected()) {
      note.textContent = "Name already used. Select the template first to update it.";
      return;
    }
    if (!write(old ? saved.map(t => t === old ? next : t) : [...saved,next])) return;
    list(next);
    note.textContent = "Saved locally. Apply to use this selection.";
  };
  remove.onclick = () => {
    const old = selected();
    if (!old || !write(saved.filter(t => t !== old))) return;
    list(read());
    note.textContent = "Template deleted. Current options are still available.";
  };
  byId("pt-cancel").onclick = () => dialog.close();
  byId<HTMLFormElement>("pt-form").onsubmit = event => {
    event.preventDefault();
    if (use.disabled) return;
    const draft = read();
    const item = selected();
    dialog.close();
    apply(item && same(item,draft) ? item : draft);
  };
  list(active);
  dialog.showModal();
}

/** Keep independent findings visible even when the user leaves out their tables.
 * Read only available model results and applied limits. No support sheet solve. */
export function omittedFindings(plan: ReturnType<typeof printPlan>, bundle: PipingBundle, set: LoadCaseSet,
  units: Units, vessels: ReadonlyMap<number, string>, limits: ReadonlyMap<string, Stroke>): Issue[] {
  const included = new Set(plan.reports.map(r => r.id));
  const findings: Issue[] = [];
  if (!included.has("hangers") && bundle.network.nodes.some(n => n.support.kind === "spring")) {
    const tables = buildReport("hangers", bundle, set, units, [], undefined, vessels, limits);
    for (const table of tables) {
      for (const row of table.rows) {
        const severity = row.some(c => c.tone === "fail") ? "fail" : row.some(c => c.tone === "warn") ? "warn" : undefined;
        if (!severity) continue;
        const message = row.map((c, i) => table.columns[i] + " " + c.text).join(" · ");
        findings.push({severity, source:table.title, message});
      }
    }
  }
  if (!included.has("nozzles")) {
    for (const {port, id, label, friction, review} of nozzleRows(bundle, vessels)) {
      if (review) findings.push({severity:"warn", source:"Nozzle",
        message:[port.tag, port.name, "N" + port.node, id, label, friction, review].join(" · ")});
    }
  }
  const detail = new Set(included.has("elements") ? plan.keys : []);
  for (const lc of set.cases) {
    if (detail.has(lc.key)) continue;
    const g = caseGoverning(lc);
    const verdict = caseVerdict(lc, bundle.evaluation.stress.unverifiedSifNodes, g);
    if (verdict !== "FAIL" && verdict !== "INCOMPLETE" && lc.verified !== false) continue;
    const message = [lc.conditionId, lc.description, lc.codeCheck,
      g ? "Governing E" + g.edgeId : lc.stressNA, g?.note].filter(Boolean).join(" · ");
    const failed = verdict === "FAIL";
    const source = lc.name + " (" + lc.type + ")" + (failed ? "" : " · " + (verdict ?? "Unverified"));
    findings.push({severity:failed ? "fail" : "warn", source, message});
  }
  return findings;
}

export function printScope(plan: ReturnType<typeof printPlan>, issues: Issue[], findings: Issue[], header?: ReportInfo) {
  const section = document.createElement("section");
  section.className = "print-scope";
  const append = (tag: string, text: string) => {
    const node = document.createElement(tag);
    node.textContent = text;
    section.append(node);
  };
  if (header) {
    const extra = [["Client",header.client], ["Date",header.date], ["Prepared by",header.preparedBy],
      ["Checked by",header.checkedBy], ["Approved by",header.approvedBy]]
      .filter(([,value]) => value).map(([label,value]) => label + " " + value);
    if (extra.length) append("p", "Title block · " + extra.join(" · ") +
      " · Project entries. Sign-off has not been verified.");
  }
  append("h2", "Print scope · " + plan.label);
  for (const line of plan.scope) append("p", line);
  if (plan.warning) append("strong", plan.warning);
  if (plan.supportNote) append("p", plan.supportNote);
  const messages = (title: string, rows: Issue[]) => {
    if (rows.length) append("h2", title);
    for (const item of rows) append("p", item.severity.toUpperCase() + " · " + item.source + " · " + item.message);
  };
  messages("Review findings from omitted detail", findings);
  // Informational solver notices can also qualify how results may be used.
  messages("Checks and warnings · available results", issues);
  return section;
}
