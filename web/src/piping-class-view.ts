import {
  areaStatus,
  branchNames,
  checkPipingClasses,
  jointNames,
  parsePipingClasses,
  pipingClassCsv,
  pipingClassesJson,
  pipingClassRules,
  statuses,
  statusNames,
  unmatchedScenarios,
  type CheckArea,
  type ClassRow,
  type ClassStatus,
  type PipingClassRule,
} from "./piping-class.ts";
import {
  componentIdentity,
  componentNames,
  identityChanges,
  unmatchedDatasheets,
  type ComponentType,
} from "./class-component.ts";
import { pipe_metal_area_m2 } from "./wasm/piping_wasm.js";
import { sha256Hex } from "./offline/snapshot.ts";
import type { PipingNetwork } from "./types.ts";
import "./piping-class.css";

type Child = Node | string;
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node as object, props);
  node.append(...children);
  return node;
}
const button = (label: string, onclick: () => void, className = "btn btn-xs") =>
  el("button", { type: "button", className, textContent: label, onclick });
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function save(name: string, data: string, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  el("a", { href: url, download: name }).click();
  URL.revokeObjectURL(url);
}

/** `nodePressuresPa`: solved gauge pressures of this exact network, by node ID. */
export function openPipingClasses(
  network: PipingNetwork,
  onApply: (rules: unknown[]) => void,
  valid: () => boolean,
  nodePressuresPa?: ReadonlyMap<number, number>,
): void {
  let loadError = "",
    draft: PipingClassRule[] = [];
  try {
    draft = pipingClassRules(network.pipingClasses);
  } catch (e) {
    loadError = "Saved classes cannot be read: " + message(e);
  }
  const original = JSON.stringify(draft),
    sha = sha256Hex(new TextEncoder().encode(JSON.stringify(network)));
  const slug =
    network.name
      .normalize("NFKD")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .toLowerCase() || "network";
  const used = [...new Set(network.edges.flatMap((e) => e.lineSpec?.pipingClass || []))].sort();
  let active = 0,
    checked: ClassRow[] = [],
    only: ClassStatus | undefined,
    onlyDesign: ClassStatus | undefined,
    discard = false,
    problem = "";
  const LIMIT = 200;

  const dialog = el("dialog", { id: "piping-classes", className: "modal-card" });
  const list = el("nav", { className: "pc-list", ariaLabel: "Piping classes" }),
    form = el("div", { className: "pc-form" });
  const rulesPane = el("div", { className: "pc-rules" }, list, form);
  const tally = el("div", { className: "pc-tally" }),
    designTally = el("div", {
      className: "pc-design-tally",
      hidden: true,
      role: "group",
      ariaLabel: "Design scenario results",
    }),
    designHead = el("th", { scope: "col", textContent: "Design scenarios", hidden: true }),
    unmatchedNote = el("p", { className: "pc-note pc-unmatched", hidden: true }),
    sheetNote = el("p", { className: "pc-note pc-unmatched pc-unmatched-sheets", hidden: true }),
    body = el("tbody"),
    more = el("p", { className: "pc-note" });
  const query = el("input", {
    type: "search",
    placeholder: "Line, class, tag, E# or finding",
    ariaLabel: "Filter runs",
    oninput: () => table(),
  });
  const csv = button("Export results CSV", () => {
    if (!valid()) return say("Model changed. Reopen piping classes.", true);
    save(
      slug + "-class-check.csv",
      pipingClassCsv(checked, network.name, sha, unmatchedDatasheets(network, draft)),
      "text/csv;charset=utf-8",
    );
  });
  csv.dataset.action = "csv";
  const checkPane = el(
    "div",
    { className: "pc-check", hidden: true },
    tally,
    designTally,
    unmatchedNote,
    sheetNote,
    el("div", { className: "pc-tools" }, query, csv),
    el(
      "div",
      { className: "pc-scroll" },
      el(
        "table",
        {},
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            ...["Line", "Class", "Run", "Size and material", "Size", "Fittings", "Limits"].map((h) =>
              el("th", { scope: "col", textContent: h }),
            ),
            designHead,
            el("th", { scope: "col", textContent: "Findings" }),
          ),
        ),
        body,
      ),
    ),
    more,
  );
  const status = el("strong", { role: "status" });
  const apply = button(
    "Apply rules",
    () => {
      try {
        if (!valid()) throw Error("Model changed. Reopen piping classes.");
        const rules = pipingClassRules(draft);
        dialog.close();
        dialog.remove();
        onApply(rules);
      } catch (e) {
        say(message(e), true);
      }
    },
    "btn btn-sm btn-primary",
  );
  const file = el("input", {
    type: "file",
    accept: ".json,application/json",
    hidden: true,
    ariaLabel: "Import class rules",
  });
  const exportRules = button("Export rules JSON", () =>
    save(slug + "-piping-classes.json", pipingClassesJson(draft), "application/json"),
  );
  const tabs = (["Class rules", "Line check"] as const).map((label, i) => {
    const b = button(label, () => view(i === 1), "sub-pill" + (i ? "" : " active"));
    b.setAttribute("aria-pressed", String(!i));
    return b;
  });

  const dirty = () => JSON.stringify(draft) !== original;
  function say(text: string, error = false) {
    status.textContent = text;
    status.dataset.error = String(error);
  }
  function close() {
    if (dirty() && !discard) {
      discard = true;
      return say("Unapplied rule edits. Close again to discard them.", true);
    }
    dialog.close();
    dialog.remove();
  }
  function view(check: boolean) {
    rulesPane.hidden = check;
    checkPane.hidden = !check;
    tabs.forEach((b, i) => {
      b.classList.toggle("active", !!i === check);
      b.setAttribute("aria-pressed", String(!!i === check));
    });
  }

  /** Revalidate and recheck after any edit. Inputs keep their focus. */
  function refresh() {
    discard = false;
    problem = "";
    try {
      const rules = pipingClassRules(draft),
        unmatched = unmatchedScenarios(network, rules),
        sheets = unmatchedDatasheets(network, rules);
      checked = checkPipingClasses(network, rules, nodePressuresPa, pipe_metal_area_m2);
      unmatchedNote.hidden = !unmatched.length;
      unmatchedNote.textContent =
        "Design scenarios not checked because their line has no run in the class: " +
        unmatched.map((u) => u.scenario + " (" + u.line + ", class " + u.pipingClass + ")").join(", ");
      sheetNote.hidden = !sheets.length;
      sheetNote.textContent =
        "Datasheets not checked: " +
        sheets.map((u) => "E" + u.run + " (class " + u.pipingClass + "), " + u.reason).join("; ");
    } catch (e) {
      problem = message(e);
      checked = [];
    }
    const changed = dirty();
    apply.disabled = !!problem || !changed;
    exportRules.disabled = !!problem || !draft.length;
    csv.disabled = !!problem || changed;
    csv.title = changed ? "Apply the rules first, then reopen to export" : "Export all " + checked.length + " runs";
    tabs[1].disabled = !!problem;
    say(
      problem ||
        loadError ||
        (changed
          ? "Unapplied rule edits. Results preview the draft."
          : draft.length + (draft.length === 1 ? " class" : " classes") + " saved in this project"),
      !!(problem || loadError),
    );
    table();
  }

  function table() {
    tally.replaceChildren(
      ...statuses.map((s) => {
        const n = checked.filter((r) => r.status === s).length;
        const b = el(
          "button",
          {
            type: "button",
            disabled: !n,
            onclick: () => {
              only = only === s ? undefined : s;
              table();
            },
          },
          el("b", { textContent: String(n) }),
          el("span", { textContent: statusNames[s] }),
        );
        b.dataset.status = s;
        b.setAttribute("aria-pressed", String(only === s));
        return b;
      }),
    );
    const withDesign = checked.some((r) => r.design);
    designTally.hidden = designHead.hidden = !withDesign;
    if (!withDesign) onlyDesign = undefined;
    designTally.replaceChildren(
      el("span", {
        textContent:
          "Design scenarios, separate from operating conditions. " +
          checked.filter((r) => r.design?.scenarios).length +
          " of " +
          checked.length +
          " runs have one.",
      }),
      ...statuses
        .filter((s) => s !== "unassigned")
        .map((s) => {
          const n = checked.filter((r) => r.design?.status === s).length;
          const b = button(statusNames[s] + " " + n, () => {
            onlyDesign = onlyDesign === s ? undefined : s;
            table();
          });
          b.disabled = !n;
          b.dataset.designStatus = s;
          b.setAttribute("aria-pressed", String(onlyDesign === s));
          return b;
        }),
    );
    const q = query.value.trim().toLowerCase();
    const rows = checked.filter(
      (r) =>
        (!only || r.status === only) &&
        (!onlyDesign || r.design?.status === onlyDesign) &&
        (!q ||
          (/^e\d+$/.test(q)
            ? q === "e" + r.id
            : [
                r.line,
                r.service,
                r.pipingClass,
                r.tag,
                r.kind,
                r.material,
                ...[...r.findings, ...(r.design?.findings ?? [])].map((f) => f.text),
              ].some((t) => t.toLowerCase().includes(q)))),
    );
    const mark = (r: ClassRow, area: CheckArea) => {
      const s = areaStatus(r, area),
        td = el("td", { className: "pc-mark", textContent: s ? statusNames[s] : "Not checked" });
      td.dataset.status = s ?? "none";
      return td;
    };
    body.replaceChildren(
      ...rows.slice(0, LIMIT).map((r) => {
        const notes = r.findings.filter((f) => f.status !== "within"),
          rest = r.findings.filter((f) => f.status === "within" && f.text !== r.wall?.text);
        const cell = el(
          "td",
          { className: "pc-findings" },
          ...notes.map((f) => {
            const p = el("span", { textContent: f.text });
            p.dataset.status = f.status;
            return p;
          }),
        );
        if (r.wall?.status === "within") cell.append(el("span", { textContent: r.wall.text }));
        if (r.wall?.detail) cell.append(el("small", { textContent: r.wall.detail }));
        if (r.component?.sheet) {
          const { sheet, changes } = r.component;
          cell.append(
            el("small", {
              className: "pc-sheet-source",
              textContent:
                (changes.length ? "Out-of-date datasheet: " : "Datasheet: ") +
                [sheet.ratingClass, sheet.material, sheet.source || "source not recorded"]
                  .filter(Boolean)
                  .join(" · "),
            }),
          );
        }
        if (rest.length)
          cell.append(
            el(
              "details",
              {},
              el("summary", { textContent: rest.length + " within rules" }),
              ...rest.map((f) => el("span", { textContent: f.text })),
            ),
          );
        if (r.design)
          cell.append(
            el(
              "div",
              { className: "pc-design-findings" },
              el("b", { textContent: "Design scenarios" }),
              ...r.design.findings.map((f) => {
                const p = el("span", { textContent: f.text });
                p.dataset.status = f.status;
                return p;
              }),
            ),
          );
        const designCell = el("td", {
          className: "pc-mark pc-design",
          textContent: r.design ? statusNames[r.design.status] : "Not checked",
        });
        designCell.dataset.status = r.design?.status ?? "none";
        if (r.rule)
          cell.title =
            "Rules: " +
            (r.rule.source || "source not recorded") +
            "\nLimits: " +
            (r.rule.limitSource || "source not recorded");
        const tr = el(
          "tr",
          {},
          el("td", { textContent: r.line || "—" }),
          el(
            "td",
            {},
            r.pipingClass || "—",
            el("small", { textContent: r.rule?.revision ? "Rev " + r.rule.revision : "" }),
          ),
          el(
            "td",
            {},
            el("b", { textContent: "E" + r.id }),
            el("small", { textContent: [r.tag, r.kind === "Pipe" ? "" : r.kind].filter(Boolean).join(" · ") }),
          ),
          el("td", {}, "DN" + r.dn + " Sch " + r.schedule, el("small", { textContent: r.material })),
          mark(r, "Size"),
          mark(r, "Fittings"),
          mark(r, "Limits"),
          ...(withDesign ? [designCell] : []),
          cell,
        );
        tr.dataset.run = String(r.id);
        tr.dataset.status = r.status;
        if (r.component) tr.dataset.componentStatus = r.component.status;
        if (r.component?.designStatus) tr.dataset.componentDesignStatus = r.component.designStatus;
        if (r.design) tr.dataset.designStatus = r.design.status;
        return tr;
      }),
    );
    more.textContent =
      (rows.length > LIMIT
        ? "First " + LIMIT + " of " + rows.length + " runs. Filter to narrow the list. "
        : rows.length + (rows.length === 1 ? " run. " : " runs. ")) +
      "Compares model data with the rules entered here. It does not certify a line or verify the source document.";
  }

  const field = (label: string, control: HTMLElement) =>
    el("label", {}, el("span", { textContent: label }), control);
  function text(value: string, label: string, set: (v: string) => void, extra: Partial<HTMLInputElement> = {}) {
    const input = el("input", { value, ariaLabel: label, maxLength: 200, ...extra });
    input.oninput = () => {
      set(input.value);
      refresh();
    };
    return input;
  }
  // An unreadable entry becomes NaN, which the validator names and rejects.
  function number(
    value: number | undefined,
    label: string,
    set: (v: number | undefined) => void,
    placeholder = "",
  ) {
    return text(
      value === undefined || Number.isNaN(value) ? "" : String(value),
      label,
      (v) => set(v.trim() ? Number(v.trim().replace(",", ".")) : undefined),
      { inputMode: "decimal", className: "pc-num", placeholder },
    );
  }
  function choice(value: string, label: string, options: [string, string][], set: (v: string) => void) {
    const s = el("select", { ariaLabel: label }, ...options.map(([v, t]) => new Option(t, v)));
    s.value = value;
    s.onchange = () => set(s.value);
    return s;
  }
  function types<T extends string>(
    label: string,
    names: Record<T, string>,
    value: T[] | undefined,
    set: (v: T[] | undefined) => void,
  ) {
    const box = el(
      "fieldset",
      {},
      el("legend", { textContent: label }),
      choice(
        value ? "list" : "",
        label + " rule",
        [
          ["", "Not defined"],
          ["list", "Allow only ticked"],
        ],
        (v) => {
          set(v ? [] : undefined);
          render();
        },
      ),
    );
    if (value)
      for (const key of Object.keys(names) as T[]) {
        const tick = el("input", { type: "checkbox", checked: value.includes(key) });
        tick.onchange = () => {
          if (tick.checked) value.push(key);
          else value.splice(value.indexOf(key), 1);
          refresh();
        };
        box.append(el("label", {}, tick, names[key]));
      }
    return box;
  }
  function grid(
    label: string,
    heads: string[],
    rows: HTMLElement[][],
    remove: (i: number) => void,
    add: () => void,
  ) {
    const table = el(
      "table",
      { className: "pc-grid", ariaLabel: label },
      el("thead", {}, el("tr", {}, ...[...heads, ""].map((h) => el("th", { textContent: h })))),
      el(
        "tbody",
        {},
        ...rows.map((cells, i) => {
          const drop = button("×", () => {
            remove(i);
            render();
          });
          drop.ariaLabel = "Remove " + label.toLowerCase() + " row " + (i + 1);
          return el("tr", {}, ...cells.map((c) => el("td", {}, c)), el("td", {}, drop));
        }),
      ),
    );
    return el(
      "div",
      {},
      ...(rows.length ? [table] : []),
      button("Add " + label.toLowerCase() + " row", () => {
        add();
        render();
      }),
    );
  }
  function componentSection(r: PipingClassRule): HTMLElement[] {
    const runs = network.edges
      .filter((e) => e.lineSpec?.pipingClass === r.name)
      .flatMap((e) => componentIdentity(network, e) ?? []);
    const sheets = r.componentDatasheets ?? [];
    const recorded = new Set(sheets.map((s) => s.identity.run)),
      open = runs.filter((i) => !recorded.has(i.run));
    const title = (i: { run: number; type: ComponentType; tag: string; dn: number; line: string }) =>
      ["E" + i.run, i.tag, componentNames[i.type] + " DN" + i.dn, i.line].filter(Boolean).join(" · ");
    const pick = choice(
      open.length ? String(open[0].run) : "",
      "Run for new datasheet",
      open.map((i) => [String(i.run), title(i)]),
      () => {},
    );
    const add = button("Add datasheet", () => {
      const identity = open.find((i) => String(i.run) === pick.value);
      if (!identity) return;
      (r.componentDatasheets ??= []).push({ identity, source: "", ratingClass: "", material: "", limits: [] });
      render();
      form.querySelector<HTMLInputElement>("[aria-label='Datasheet E" + identity.run + " source']")?.focus();
    });
    add.dataset.action = "add-datasheet";
    return [
      el("h3", { textContent: "Valves and flanges (optional)" }),
      el("p", {
        className: "pc-note",
        textContent:
          "List the ratings and body materials that the class accepts, under the class source above. Then record each datasheet. Ratings are compared as text. No pressure limit is derived from a rating.",
      }),
      grid(
        "Accepted component",
        ["Type", "DN from", "DN to", "Rating class", "Body material"],
        (r.componentRules ?? []).map((c, i) => {
          const at = "Accepted component " + (i + 1) + " ";
          return [
            choice(c.type, at + "type", Object.entries(componentNames), (v) => {
              c.type = v as ComponentType;
              refresh();
            }),
            number(c.dnMin, at + "DN from", (v) => (c.dnMin = v!)),
            number(c.dnMax, at + "DN to", (v) => (c.dnMax = v!)),
            text(c.ratingClass, at + "rating class", (v) => (c.ratingClass = v), { maxLength: 64 }),
            text(c.material, at + "body material", (v) => (c.material = v), { maxLength: 100 }),
          ];
        }),
        (i) => {
          r.componentRules!.splice(i, 1);
          if (!r.componentRules!.length) delete r.componentRules;
        },
        () =>
          (r.componentRules ??= []).push({
            type: "valve",
            dnMin: undefined!,
            dnMax: undefined!,
            ratingClass: "",
            material: "",
          }),
      ),
      ...sheets.map((s, index) => {
        const id = s.identity.run,
          at = "Datasheet E" + id + " ",
          edge = network.edges.find((e) => e.id === id && e.lineSpec?.pipingClass === r.name),
          now = edge && componentIdentity(network, edge),
          changes = edge ? identityChanges(s.identity, now) : ["the run is not in this class"];
        const box = el("fieldset", { className: "pc-sheet" }, el("legend", { textContent: title(s.identity) }));
        box.dataset.run = String(id);
        box.dataset.stale = String(!!changes.length);
        if (changes.length) {
          const note = el("p", {
            className: "pc-note pc-unmatched",
            textContent: "Out of date, not compared: " + changes.join(", ") + ". ",
          });
          if (now) {
            const confirm = button("Datasheet still applies", () => {
              s.identity = now;
              render();
            });
            confirm.dataset.action = "confirm-datasheet";
            confirm.title = "Check the datasheet against the current run first";
            note.append(confirm);
          }
          box.append(note);
        }
        const remove = button("Remove datasheet", () => {
          sheets.splice(index, 1);
          if (!sheets.length) delete r.componentDatasheets;
          render();
        });
        remove.ariaLabel = "Remove datasheet E" + id;
        box.append(
          field(
            "Document, revision and page",
            text(s.source, at + "source", (v) => (s.source = v), { placeholder: "Required to pass" }),
          ),
          el(
            "div",
            { className: "pc-row" },
            field(
              "Rating class",
              text(s.ratingClass, at + "rating class", (v) => (s.ratingClass = v), { maxLength: 64 }),
            ),
            field(
              "Body material",
              text(s.material, at + "body material", (v) => (s.material = v), { maxLength: 100 }),
            ),
            field(
              "DN on datasheet",
              number(s.dn, at + "DN", (v) => (s.dn = v)),
            ),
            field(
              "Lowest temperature (°C)",
              number(s.minTemperatureC, at + "lowest temperature", (v) => (s.minTemperatureC = v), "Not defined"),
            ),
          ),
          grid(
            "E" + id + " datasheet limit",
            ["Up to (°C)", "Maximum pressure (bar g)"],
            s.limits.map((l, i) => [
              number(l.maxTemperatureC, at + "row " + (i + 1) + " temperature", (v) => (l.maxTemperatureC = v!)),
              number(l.maxPressureBarG, at + "row " + (i + 1) + " pressure", (v) => (l.maxPressureBarG = v!)),
            ]),
            (i) => s.limits.splice(i, 1),
            () => s.limits.push({ maxTemperatureC: undefined!, maxPressureBarG: undefined! }),
          ),
          remove,
        );
        return box;
      }),
      open.length
        ? el("div", { className: "pc-row" }, field("Run without a datasheet", pick), add)
        : el("p", {
            className: "pc-note",
            textContent: runs.length
              ? "Every valve and flange run in this class has a datasheet record."
              : "No valve or flange run uses this class.",
          }),
    ];
  }
  function addClass(name: string) {
    draft.push({ name, revision: "", source: "", sizes: [], limitSource: "", limits: [] });
    active = draft.length - 1;
    render();
    (
      form.querySelector(
        name ? "[aria-label='Rule source']" : "[aria-label='Class name']",
      ) as HTMLInputElement | null
    )?.focus();
  }

  function render() {
    active = Math.max(0, Math.min(active, draft.length - 1));
    const names = new Set(draft.map((r) => r.name));
    list.replaceChildren(
      ...draft.map((r, i) => {
        const b = button(
          r.name || "New class",
          () => {
            active = i;
            render();
          },
          "pc-class",
        );
        b.setAttribute("aria-current", String(i === active));
        return b;
      }),
      button("Add class", () => addClass("")),
      ...used
        .filter((n) => !names.has(n))
        .map((n) => button("Define " + n, () => addClass(n), "btn btn-xs pc-define")),
    );
    const r = draft[active];
    form.replaceChildren();
    if (!r)
      form.append(
        el("p", {
          className: "pc-note",
          textContent: used.length
            ? "The line list uses " +
              used.join(", ") +
              ". Define each class from your project specification, or import a rules file."
            : "No line has a piping class yet. Assign one in Runs → Worksheet… → Line schedule, or define the classes first.",
        }),
      );
    else {
      const label = list.children[active],
        materials = el(
          "datalist",
          { id: "pc-materials" },
          ...[...new Set(Object.values(network.materials).map((m) => m.name))].map((n) => new Option(n, n)),
        );
      const size = (i: number) => r.sizes[i];
      form.append(
        materials,
        el(
          "div",
          { className: "pc-row" },
          field(
            "Class",
            text(
              r.name,
              "Class name",
              (v) => {
                r.name = v;
                label.textContent = v || "New class";
              },
              { maxLength: 64 },
            ),
          ),
          field(
            "Revision",
            text(
              r.revision,
              "Class revision",
              (v) => {
                r.revision = v;
              },
              { maxLength: 64 },
            ),
          ),
          button("Remove class", () => {
            draft.splice(active, 1);
            render();
          }),
        ),
        el("h3", { textContent: "Sizes and fittings" }),
        field(
          "Source document and clause",
          text(
            r.source,
            "Rule source",
            (v) => {
              r.source = v;
            },
            { placeholder: "Required for a run to pass" },
          ),
        ),
        el("p", {
          className: "pc-note",
          textContent:
            "Separate schedules with commas. For a wall check, enter all three optional values. Remaining wall equals nominal wall less mill tolerance and the model’s corrosion allowance. This project rule does not change the solver.",
        }),
        grid(
          "Size",
          [
            "DN from",
            "DN to",
            "Schedules",
            "Material",
            "Min. wall left (mm)",
            "Mill tol. (%)",
            "Min. corrosion (mm)",
          ],
          r.sizes.map((s, i) => [
            number(s.dnMin, "Size " + (i + 1) + " DN from", (v) => {
              size(i).dnMin = v!;
            }),
            number(s.dnMax, "Size " + (i + 1) + " DN to", (v) => {
              size(i).dnMax = v!;
            }),
            text(s.schedules.join(", "), "Size " + (i + 1) + " schedules", (v) => {
              size(i).schedules = v
                .split(",")
                .map((x) => x.trim())
                .filter(Boolean);
            }),
            text(
              s.material,
              "Size " + (i + 1) + " material",
              (v) => {
                size(i).material = v;
              },
              { maxLength: 100 },
            ),
            number(s.minRemainingWallMm, "Size " + (i + 1) + " minimum remaining wall", (v) => {
              size(i).minRemainingWallMm = v;
            }),
            number(s.millTolerancePct, "Size " + (i + 1) + " mill tolerance", (v) => {
              size(i).millTolerancePct = v;
            }),
            number(s.minCorrosionMm, "Size " + (i + 1) + " minimum corrosion", (v) => {
              size(i).minCorrosionMm = v;
            }),
          ]),
          (i) => r.sizes.splice(i, 1),
          () => r.sizes.push({ dnMin: undefined!, dnMax: undefined!, schedules: [], material: "" }),
        ),
        el(
          "div",
          { className: "pc-row" },
          field(
            "Minimum bend radius (× NPS)",
            number(
              r.minBendRadiusNps,
              "Minimum bend radius",
              (v) => {
                r.minBendRadiusNps = v;
              },
              "Not defined",
            ),
          ),
          field(
            "Miter bends",
            choice(
              r.miters ?? "",
              "Miter bends",
              [
                ["", "Not defined"],
                ["allowed", "Allowed"],
                ["prohibited", "Prohibited"],
              ],
              (v) => {
                r.miters = (v || undefined) as PipingClassRule["miters"];
                refresh();
              },
            ),
          ),
        ),
        el(
          "div",
          { className: "pc-row" },
          types("Branches", branchNames, r.branches, (v) => {
            r.branches = v;
          }),
          types("Joints", jointNames, r.joints, (v) => {
            r.joints = v;
          }),
        ),
        el("h3", { textContent: "Project pressure and temperature limits" }),
        field(
          "Source document and clause",
          text(
            r.limitSource,
            "Limit source",
            (v) => {
              r.limitSource = v;
            },
            { placeholder: "Required for a run to pass" },
          ),
        ),
        el(
          "div",
          { className: "pc-row" },
          field(
            "Minimum temperature (°C)",
            number(
              r.minTemperatureC,
              "Minimum temperature",
              (v) => {
                r.minTemperatureC = v;
              },
              "Not defined",
            ),
          ),
        ),
        grid(
          "Limit",
          ["Up to (°C)", "Maximum pressure (bar g)"],
          r.limits.map((l, i) => [
            number(l.maxTemperatureC, "Limit " + (i + 1) + " temperature", (v) => {
              l.maxTemperatureC = v!;
            }),
            number(l.maxPressureBarG, "Limit " + (i + 1) + " pressure", (v) => {
              l.maxPressureBarG = v!;
            }),
          ]),
          (i) => r.limits.splice(i, 1),
          () => r.limits.push({ maxTemperatureC: undefined!, maxPressureBarG: undefined! }),
        ),
        el("p", {
          className: "pc-note",
          textContent:
            "Each row applies up to its temperature. Values between rows use the hotter row and are not interpolated.",
        }),
        el("h3", { textContent: "Design scenarios (optional)" }),
        el(
          "datalist",
          { id: "pc-lines" },
          ...[
            ...new Set(network.edges.flatMap((e) => (e.lineSpec?.pipingClass === r.name ? e.lineSpec.number : []))),
          ].map((n) => new Option(n, n)),
        ),
        grid(
          "Design scenario",
          ["Scenario", "Line number", "Pressure (bar g)", "Simultaneous temperature (°C)", "Source document"],
          (r.designScenarios ?? []).map((s, i) => {
            const at = "Scenario " + (i + 1) + " ";
            const lineInput = text(s.line, at + "line", (v) => (s.line = v), { maxLength: 64 });
            lineInput.setAttribute("list", "pc-lines");
            return [
              text(s.name, at + "name", (v) => (s.name = v), { maxLength: 64, placeholder: "Blocked outlet" }),
              lineInput,
              number(s.pressureBarG, at + "pressure", (v) => (s.pressureBarG = v!)),
              number(s.temperatureC, at + "temperature", (v) => (s.temperatureC = v!)),
              text(s.source, at + "source", (v) => (s.source = v), { placeholder: "Required to pass" }),
            ];
          }),
          (i) => {
            r.designScenarios!.splice(i, 1);
            if (!r.designScenarios!.length) delete r.designScenarios;
          },
          () =>
            (r.designScenarios ??= []).push({
              name: "",
              line: "",
              source: "",
              pressureBarG: undefined!,
              temperatureC: undefined!,
            }),
        ),
        el("p", {
          className: "pc-note",
          textContent:
            "Enter the pressure and the temperature that occur together. They are compared with the limits above and are not calculated. A line without a scenario has no design check.",
        }),
        ...componentSection(r),
      );
      form
        .querySelectorAll<HTMLInputElement>("input[aria-label$=' material']")
        .forEach((i) => i.setAttribute("list", "pc-materials"));
    }
    refresh();
  }

  file.onchange = async () => {
    const picked = file.files?.[0];
    file.value = "";
    if (!picked) return;
    try {
      const incoming = parsePipingClasses(await picked.text()),
        names = new Set(incoming.map((r) => r.name));
      const replaced = draft.filter((r) => names.has(r.name)).length;
      draft = [...draft.filter((r) => !names.has(r.name)), ...incoming];
      active = draft.length - incoming.length;
      loadError = "";
      render();
      if (!problem)
        say(
          "Imported " +
            incoming.length +
            (replaced ? ", replacing " + replaced + " with the same name" : "") +
            ". Review, then apply.",
        );
    } catch (e) {
      say("Import failed: " + message(e), true);
    }
  };
  dialog.append(
    el(
      "header",
      { className: "modal-head" },
      el("h2", { textContent: "Piping classes" }),
      el("div", { className: "sub-pills", role: "group", ariaLabel: "Piping class view" }, ...tabs),
      el("button", {
        type: "button",
        className: "icon-close",
        ariaLabel: "Close piping classes",
        textContent: "×",
        onclick: close,
      }),
    ),
    rulesPane,
    checkPane,
    el(
      "footer",
      {},
      status,
      button("Import rules JSON", () => file.click()),
      exportRules,
      file,
      button("Cancel", close, "btn btn-sm"),
      apply,
    ),
  );
  dialog.oncancel = (e) => {
    if (e.target === dialog) {
      e.preventDefault();
      close();
    }
  };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  render();
  if (draft.length) view(true);
  dialog.showModal();
}
