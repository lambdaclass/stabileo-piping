import type { SheetInfo } from "./line-drawing.ts";
import type { EndPoint, LineSchedule, ScheduleRow } from "./line-schedule.ts";
import { weldNodes, weldPlace, weldTable } from "./line-weld.ts";
import { spoolLengthColumns, spoolLengths, type SpoolAllowance } from "./spool-lengths.ts";
import type { PipingNetwork } from "./types.ts";

/**
 * Printable run-by-run detail of one planned spool, as one SVG per page.
 *
 * Review only. Every length comes from spoolLengths(), which is also the source of
 * the on-screen table and the CSV. Nothing is estimated: a figure that the model
 * or the plan does not supply is shown as MISSING, and a net that cannot be
 * reviewed as HOLD. Text is wrapped, never cut, so a long tag makes a taller row
 * and, if needed, a row that continues on the next page.
 */

type Part = { text: string; color?: string; weight?: number };
type Cell = Part[];
type Column = { head: string; width: number; end?: boolean };

const ink = "#152e42",
  teal = "#007b81",
  grey = "#536c7a",
  gold = "#a8480f",
  violet = "#6b3fa0";
const left = 30,
  right = 1210,
  top = 176,
  bottom = 700,
  size = 13,
  step = 16,
  pad = 6;

// Invalid XML characters would make the whole sheet unreadable. Bidirectional
// controls could show a figure or a source in a different order than entered.
const clean = (value: string) =>
  value
    .replace(/[\t\r\n]+/g, " ")
    .replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufffe\uffff\ud800-\udfff]/gu, "\ufffd");
const escape = (value: string) =>
  clean(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Rounded-up Arial advances. There is no text measurement outside a browser.
const advance = (c: string) =>
  /[ .,:;'|!iljIft()[\]\/\\-]/.test(c)
    ? 0.36
    : /[mwMW@%—…]/.test(c)
      ? 1
      : /[A-Z&]/.test(c)
        ? 0.76
        : /[\u0020-\u007e]/.test(c)
          ? 0.6
          : c < "\u0250"
            ? 0.8
            : 1.05;
const measure = (text: string, px: number, weight = 500) =>
  [...text].reduce((sum, c) => sum + advance(c), 0) * px * (weight >= 600 ? 1.07 : 1);

/** Breaks at spaces where possible and inside a word only when it cannot fit alone. */
function wrap(text: string, width: number, px: number, weight = 500): string[] {
  const fits = (s: string) => measure(s, px, weight) <= width;
  const lines: string[] = [];
  let line = "";
  for (const word of clean(text).split(" ").filter(Boolean)) {
    const joined = line ? line + " " + word : word;
    if (fits(joined)) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    if (fits(word)) {
      line = word;
      continue;
    }
    let used = 0;
    for (const c of word) {
      const w = measure(c, px, weight);
      if (line && used + w > width) {
        lines.push(line);
        line = "";
        used = 0;
      }
      line += c;
      used += w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

const rect = (x: number, y: number, w: number, h: number, fill: string, border = "none") =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${border}"/>`;
const rule = (y: number, color = ink) =>
  `<line x1="18" y1="${y}" x2="1222" y2="${y}" stroke="${color}" stroke-width="1"/>`;
const txt = (x: number, y: number, t: string, px = size, color = ink, weight = 500, align = "start") =>
  `<text x="${x}" y="${y}" text-anchor="${align}" fill="${color}" font-size="${px}" font-weight="${weight}">${escape(t)}</text>`;

/** Flows titled tables over as many pages as they need. Each page is a list of SVG fragments. */
function flow() {
  const pages: string[][] = [[]];
  let y = top;
  const add = (...parts: string[]) => pages[pages.length - 1].push(...parts);
  const turn = () => {
    pages.push([]);
    y = top;
  };
  const table = (title: string, note: string, columns: Column[], rows: Cell[][], empty: string) => {
    const starts = columns.map((_, i) => left + columns.slice(0, i).reduce((sum, c) => sum + c.width, 0));
    const heads = columns.map((c) => wrap(c.head, c.width - 2 * pad, 12, 700));
    const headHeight = Math.max(...heads.map((h) => h.length)) * 14 + 10;
    const notes = wrap(note, right - left, 12);
    const heading = (again: boolean) => {
      add(txt(left, y + 14, title + (again ? " (continued)" : ""), 16, ink, 700));
      y += 22;
      if (!again)
        for (const line of notes) {
          add(txt(left, y + 11, line, 12, grey));
          y += 15;
        }
      y += 3;
      add(rect(left, y, right - left, headHeight, "#e4eef1"));
      heads.forEach((lines, i) =>
        lines.forEach((line, k) =>
          add(
            txt(
              columns[i].end ? starts[i] + columns[i].width - pad : starts[i] + pad,
              y + 16 + k * 14,
              line,
              12,
              ink,
              700,
              columns[i].end ? "end" : "start",
            ),
          ),
        ),
      );
      y += headHeight;
    };
    const body = rows.map((cells) =>
      cells.map((cell, i) =>
        cell.flatMap((p) =>
          // A figure split over two lines could be read as two figures.
          columns[i].end
            ? [p]
            : wrap(p.text, columns[i].width - 2 * pad, size, p.weight).map((text) => ({ ...p, text })),
        ),
      ),
    );
    const height = (lines: number) => lines * step + 10;
    const count = (row: Part[][]) => Math.max(1, ...row.map((c) => c.length));
    const above = 25 + notes.length * 15 + headHeight;
    // Keep a heading with its first row, unless that row is taller than a few lines.
    if (y > top && y + above + height(Math.min(6, body.length ? count(body[0]) : 1)) > bottom) turn();
    heading(false);
    const next = () => {
      turn();
      heading(true);
    };
    if (!body.length) {
      add(txt(left + pad, y + 18, empty, size, gold, 700));
      y += 28;
    }
    body.forEach((row, index) => {
      const total = count(row);
      const fullPage = bottom - top - 25 - headHeight;
      if (y + height(total) > bottom && height(total) <= fullPage) next();
      for (let done = 0; done < total; ) {
        const lead = done ? 1 : 0;
        let room = Math.floor((bottom - y - 10) / step) - lead;
        if (room < Math.min(3, total - done)) {
          next();
          room = Math.floor((bottom - y - 10) / step) - lead;
        }
        const taken = Math.min(room, total - done);
        const h = height(taken + lead);
        if (index % 2) add(rect(left, y, right - left, h, "#f4f8f9"));
        if (lead) add(txt(left + pad, y + 18, row[0][0].text + " (continued)", size, teal, 700));
        row.forEach((cell, i) =>
          cell.slice(done, done + taken).forEach((p, k) =>
            add(
              txt(
                columns[i].end ? starts[i] + columns[i].width - pad : starts[i] + pad,
                y + 18 + (k + lead) * step,
                p.text,
                size,
                p.color,
                p.weight,
                columns[i].end ? "end" : "start",
              ),
            ),
          ),
        );
        y += h;
        add(`<line x1="${left}" y1="${y}" x2="${right}" y2="${y}" stroke="#c4d2d9" stroke-width="1"/>`);
        done += taken;
        if (done < total) next();
      }
    });
    y += 20;
  };
  return { pages, table };
}

const index = (name: string) => {
  const i = spoolLengthColumns.indexOf(name);
  if (i < 0) throw Error("Spool length column not found: " + name);
  return i;
};
const at = {
  centreline: index("Centreline (mm)"),
  bendFrom: index("Tangent deduction at from (mm)"),
  bendTo: index("Tangent deduction at to (mm)"),
  straight: index("Tangent-to-tangent (mm)"),
  endFrom: index("User end deduction at from (mm)"),
  endTo: index("User end deduction at to (mm)"),
  source: index("Deduction source"),
  net: index("Net after user end deductions (mm) - review only, not a fabrication cut length"),
};

const numeric = (value: string) => value.trim() !== "" && Number.isFinite(Number(value));
const missing: Part = { text: "MISSING", color: gold, weight: 700 };
const hold: Part = { text: "HOLD", color: gold, weight: 700 };
const figure = (value: string, weight = 500): Cell => [numeric(value) ? { text: value, weight } : missing];
const plural = (n: number, one: string) => n + " " + one + (n === 1 ? "" : "s");
const mm = (m: number) => String(+(m * 1000).toFixed(2));
const positive = (n?: number) => n !== undefined && Number.isFinite(n) && n > 0;
const place = (n: EndPoint): Cell => [
  { text: "N" + n.id, weight: 700 },
  ...(n.tag.trim() ? [{ text: n.tag }] : []),
];

function sizeCell(row: ScheduleRow, holds: string[]): Cell {
  const known = positive(row.odM) && positive(row.wallM);
  if (!positive(row.dn)) holds.push("DN not recorded");
  // A recorded section replaces the schedule, so its label is not needed there.
  if (!row.schedule.trim() && row.sizeSource !== "recorded") holds.push("Schedule not recorded");
  if (!known) holds.push("OD and wall not available");
  if (!row.material.trim()) holds.push("Material not recorded");
  return [
    positive(row.dn) ? { text: "DN" + row.dn, weight: 700 } : { ...missing, text: "DN MISSING" },
    ...(row.schedule.trim() ? [{ text: "Sch " + row.schedule }] : []),
    known
      ? { text: "OD " + mm(row.odM!) + " × " + mm(row.wallM!) + " mm, " + (row.sizeSource || "source not recorded") }
      : { ...missing, text: "OD / wall MISSING" },
    row.material.trim() ? { text: row.material } : { ...missing, text: "Material MISSING" },
  ];
}

const runCell = (row: ScheduleRow, holds: string[]): Cell => {
  if (row.tag.trim()) return [{ text: "E" + row.id, color: teal, weight: 700 }, { text: row.tag }];
  holds.push("Run tag not recorded");
  return [
    { text: "E" + row.id, color: teal, weight: 700 },
    { ...missing, text: "Tag MISSING" },
  ];
};

const bendText = (row: ScheduleRow) =>
  "R " +
  mm(row.bend!.radiusM) +
  " mm" +
  (row.bend!.angleDeg === undefined ? ", angle not recorded" : ", " + +row.bend!.angleDeg.toFixed(3) + "°");

export function spoolDetailSheets(
  net: PipingNetwork,
  scope: LineSchedule,
  info: SheetInfo,
  allowances: SpoolAllowance[],
): string[] {
  if (!info.spool?.trim()) throw Error("Select a spool for its detail sheets.");
  if (!scope.rows.length) throw Error("No runs on this spool.");
  // Also validates the deductions and rejects a schedule that no longer matches the network.
  const lengths = spoolLengths(net, scope, allowances).slice(1);

  const open: { item: string; text: string }[] = [];
  const record = (item: string, holds: string[]) => {
    const own = [...new Set(holds)];
    open.push(...own.map((text) => ({ item, text })));
    return own.map((text): Part => ({ text: "HOLD: " + text, color: gold, weight: 700 }));
  };

  if (!info.revision?.trim()) record("Sheet", ["Revision not recorded"]);
  if (info.draft) record("Sheet", ["Spool plan has unsaved changes"]);
  if (info.warningCount)
    record("Model", [plural(info.warningCount, "import warning") + " to review, whole network"]);

  const straight: Cell[][] = [],
    others: Cell[][] = [];
  scope.rows.forEach((row, i) => {
    const values = lengths[i];
    const holds: string[] = [];
    const run = runCell(row, holds);
    const pipe = sizeCell(row, holds);
    const entered = numeric(values[at.endFrom]) && numeric(values[at.endTo]);
    const notes: Cell = [];
    if (entered) notes.push({ text: "Source: " + values[at.source] });
    if (row.bend) notes.push({ text: (row.kind === "Pipe" ? "Bend at N" + row.to.id + ": " : "Arc: ") + bendText(row), color: grey });
    if (row.bend?.joints !== undefined)
      holds.push("Miter bend at N" + row.to.id + ", " + row.bend.joints + " joints: segments not detailed");
    if (row.kind !== "Pipe") {
      if (!numeric(values[at.centreline])) holds.push("Centreline length unknown");
      if (entered) holds.push("Entered end deductions do not apply to this item");
      holds.push(...row.gaps);
      others.push([
        run,
        [{ text: row.kind }],
        place(row.from),
        place(row.to),
        pipe,
        figure(values[at.centreline]),
        [...notes, ...record("E" + row.id, holds)],
      ]);
      return;
    }
    if (row.against) notes.push({ text: "Route runs from To to From", color: grey });
    const net = values[at.net];
    if (!numeric(values[at.straight])) holds.push("Straight length unknown");
    if (!entered) holds.push("End deductions and their source not entered");
    else if (numeric(net) && Number(net) <= 0)
      holds.push("Entered deductions leave " + net + " mm. Check them");
    holds.push(...row.gaps);
    straight.push([
      run,
      place(row.from),
      place(row.to),
      pipe,
      figure(values[at.centreline]),
      figure(values[at.bendFrom]),
      figure(values[at.bendTo]),
      figure(values[at.straight]),
      entered ? figure(values[at.endFrom]) : [missing],
      entered ? figure(values[at.endTo]) : [missing],
      entered && numeric(net) && Number(net) > 0 ? [{ text: net, color: holds.length ? gold : ink, weight: 700 }] : [hold],
      [...notes, ...record("E" + row.id, holds)],
    ]);
  });

  const nodes = weldNodes(scope);
  const inScope = new Set(scope.rows.map((r) => r.id));
  const register = weldTable(net, scope, info.welds ?? [], [], info.breaks ?? []).slice(1);
  const welds = register.map(([id, node, tag, where, detail, source, , , review]): Cell[] => [
    [{ text: id, color: violet, weight: 700 }],
    [{ text: node, weight: 700 }, ...(tag.trim() ? [{ text: tag }] : [])],
    [{ text: (where === weldPlace.shop ? "● " : "◇ ") + where, weight: 700 }],
    [{ text: detail }],
    [{ text: source }],
    net.edges
      .filter((e) => "N" + e.from === node || "N" + e.to === node)
      .map((e) => ({ text: "E" + e.id + (inScope.has(e.id) ? "" : " (outside this spool)") })),
    record(id, review.split(". ")),
  ]);
  const welded = new Set(register.map((r) => r[1]));
  const bare = nodes.filter((n) => !welded.has("N" + n.id));
  if (bare.length)
    record("Welds", [
      "No weld entered at " + bare.map((n) => "N" + n.id).join(", ") + ". Confirm whether each node is a joint",
    ]);

  const { pages, table } = flow();
  table(
    "1  Straight runs",
    "Lengths in mm. Straight = C–C less both bend tangents. Net = straight less both entered end deductions. " +
      "Net is a review length. It is not a cut length.",
    [
      { head: "Run", width: 104 },
      { head: "From", width: 98 },
      { head: "To", width: 98 },
      { head: "Size and material", width: 140 },
      { head: "C–C model", width: 78, end: true },
      { head: "Tangent at From", width: 78, end: true },
      { head: "Tangent at To", width: 78, end: true },
      { head: "Straight", width: 78, end: true },
      { head: "Entered at From", width: 78, end: true },
      { head: "Entered at To", width: 78, end: true },
      { head: "NET review only", width: 86, end: true },
      { head: "Deduction source, notes and holds", width: 186 },
    ],
    straight,
    "No straight runs in this spool.",
  );
  if (others.length)
    table(
      "2  Other items in this spool",
      "Not straight pipe. No straight or net length is given. For a bend chord, C–C is the chord and not the arc length.",
      [
        { head: "Run", width: 170 },
        { head: "Type", width: 100 },
        { head: "From", width: 140 },
        { head: "To", width: 140 },
        { head: "Size and material", width: 200 },
        { head: "C–C model mm", width: 90, end: true },
        { head: "Notes and holds", width: 340 },
      ],
      others,
      "",
    );
  table(
    (others.length ? 3 : 2) + "  Entered welds",
    "Reviewer entries only. A weld on a spool boundary also appears on the adjoining spool. Count welds from the full-line register.",
    [
      { head: "Weld", width: 130 },
      { head: "Node", width: 150 },
      { head: "Shop / field", width: 95 },
      { head: "Joint detail", width: 235 },
      { head: "Source", width: 200 },
      { head: "Connected runs", width: 150 },
      { head: "Holds", width: 220 },
    ],
    welds,
    "MISSING: no welds entered for this spool.",
  );
  table(
    (others.length ? 4 : 3) + "  Holds and missing data",
    "Every open item on these sheets. An empty list would not release the spool for fabrication.",
    [
      { head: "Item", width: 170 },
      { head: "To resolve", width: 1010 },
    ],
    open.map(({ item, text }) => [
      [{ text: item, color: teal, weight: 700 }],
      [{ text, color: gold, weight: 700 }],
    ]),
    "None recorded. Independent review is still required.",
  );
  // Header fields have a fixed width. Print the complete text once if any was cut there.
  const cut: Cell[][] = [];
  const head = (name: string, value: string, width: number, px: number, weight = 700) => {
    const text = clean(value).trim();
    if (measure(text, px, weight) <= width) return text;
    cut.push([[{ text: name, color: teal, weight: 700 }], [{ text }]]);
    let short = "";
    for (const c of text) {
      if (measure(short + c + "…", px, weight) > width) break;
      short += c;
    }
    return short + "…";
  };
  const title = head("Line", info.title, 470, 28);
  const spool = head("Spool", info.spool, 225, 28);
  const project = head("Project", info.project, 420, 17);
  const revision = head("Revision", info.revision?.trim() || "MISSING", 210, 14);
  const checks = head(
    "Class checks",
    [info.check && "Operating · " + info.check, info.designCheck && "Design · " + info.designCheck].filter(Boolean).join(" / ") ||
      "Class checks not supplied",
    760,
    12,
    600,
  );
  if (cut.length)
    table(
      (others.length ? 5 : 4) + "  Full header text",
      "Shortened in the sheet header.",
      [
        { head: "Field", width: 170 },
        { head: "Text", width: 1010 },
      ],
      cut,
      "",
    );

  return pages.map((parts, i) =>
    [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1240 800" width="1240" height="800" font-family="Arial,sans-serif" role="img">`,
      `<title>${escape(info.title + " / " + info.spool)} · spool detail, review only, sheet ${i + 1} of ${pages.length}</title>`,
      rect(0, 0, 1240, 800, "white"),
      rect(18, 18, 1204, 764, "white", ink),
      rect(18, 18, 1204, 7, teal),
      txt(left, 48, "STABILEO / PIPING / SPOOL DETAIL", 14, teal, 700),
      txt(left, 84, title, 28, ink, 700),
      txt(760, 84, spool, 28, teal, 700, "end"),
      txt(right, 48, "SHEET " + (i + 1) + " / " + pages.length + "  ·  REV " + revision, 14, ink, 700, "end"),
      txt(right, 82, project, 17, ink, 700, "end"),
      rule(100),
      rect(19, 101, 1202, 32, "#fdf1e7"),
      txt(left, 122, "REVIEW ONLY. NOT A CUT LIST. NOT RELEASED FOR FABRICATION.", 14, gold, 700),
      txt(
        right,
        122,
        plural(open.length, "open hold").toUpperCase() + (info.draft ? " · UNSAVED PLAN" : ""),
        14,
        gold,
        700,
        "end",
      ),
      rule(133),
      txt(
        left,
        154,
        [plural(straight.length, "straight run"), plural(others.length, "other item"), plural(welds.length, "entered weld")].join(" · "),
        13,
        ink,
        600,
      ),
      txt(right, 154, "Lengths in mm from model centrelines", 13, grey, 500, "end"),
      ...parts,
      rule(710),
      txt(
        left,
        727,
        "Fitting, flange and gasket takeouts, weld gaps, shrinkage and end preparation are not included unless they are part of an entered deduction.",
        12,
        ink,
      ),
      txt(left, 743, checks, 12, gold, 600),
      txt(right, 743, plural(info.warningCount, "import warning"), 12, grey, 600, "end"),
      rect(19, 752, 1202, 29, "#edf4f6"),
      txt(left, 771, "MODEL   " + info.networkSha256, 12, grey),
      txt(right, 771, "DO NOT SCALE", 13, ink, 700, "end"),
      "</svg>",
    ].join(""),
  );
}
