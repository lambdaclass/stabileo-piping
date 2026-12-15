/** Title block of a calculation report: who it is for and who prepared, checked and approved it. */
export interface ReportInfo {
  project: string;
  client: string;
  documentNo: string;
  revision: string;
  preparedBy: string;
  checkedBy: string;
  approvedBy: string;
  date: string;
}

const FIELDS: [keyof ReportInfo, string][] = [
  ["project", "Project"],
  ["client", "Client"],
  ["documentNo", "Document No."],
  ["revision", "Revision"],
  ["preparedBy", "Prepared by"],
  ["checkedBy", "Checked by"],
  ["approvedBy", "Approved by"],
  ["date", "Date"],
];

export function emptyReportInfo(): ReportInfo {
  return { project: "", client: "", documentNo: "", revision: "0", preparedBy: "", checkedBy: "", approvedBy: "", date: "" };
}

/** Reads a title block from untrusted JSON, keeping only string fields. */
export function parseReportInfo(value: unknown): ReportInfo | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const info = emptyReportInfo();
  let any = false;
  for (const [key] of FIELDS) {
    if (typeof raw[key] === "string") {
      info[key] = raw[key] as string;
      any = true;
    }
  }
  return any ? info : undefined;
}

export function hasReportInfo(info: ReportInfo | undefined): info is ReportInfo {
  return !!info && FIELDS.some(([key]) => key !== "revision" && key !== "date" && info[key].trim() !== "");
}

const cell = (s: string) => (s.trim() || "—").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

/** Today's local date as YYYY-MM-DD (not the UTC date, which is tomorrow in the evening west of Greenwich). */
export function localToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** Title block fields of the engine's isometric sheet, from the report's title block. */
export function isometricSheetOptions(info: ReportInfo | undefined, lineName: string): Record<string, string> {
  const or = (value: string | undefined, fallback: string) => value?.trim() || fallback;
  return {
    title: "PIPING STRESS ISOMETRIC",
    project: or(info?.project, lineName),
    client: or(info?.client, "—"),
    drawingNumber: or(info?.documentNo, "ISO-001"),
    revision: or(info?.revision, "0"),
    date: or(info?.date, localToday()),
    designer: or(info?.preparedBy, "—"),
  };
}

/** The title block as a Markdown table, placed under the report's first heading. */
export function withTitleBlock(markdown: string, info: ReportInfo | undefined): string {
  if (!hasReportInfo(info)) return markdown;
  const date = info.date.trim() || localToday();
  const table = [
    `| Project | ${cell(info.project)} | Document No. | ${cell(info.documentNo)} |`,
    "|---|---|---|---|",
    `| Client | ${cell(info.client)} | Revision | ${cell(info.revision)} |`,
    `| Prepared by | ${cell(info.preparedBy)} | Date | ${cell(date)} |`,
    `| Checked by | ${cell(info.checkedBy)} | Approved by | ${cell(info.approvedBy)} |`,
    "",
  ].join("\n");
  const lines = markdown.split("\n");
  const heading = lines.findIndex((line) => line.startsWith("# "));
  if (heading < 0) return `${table}\n${markdown}`;
  lines.splice(heading + 1, 0, "", table);
  return lines.join("\n");
}

/** Opens the title block dialog; resolves with the edited block, or undefined when cancelled. */
export function editReportInfo(current: ReportInfo | undefined): Promise<ReportInfo | undefined> {
  const dialog = document.getElementById("report-info-dialog") as HTMLDialogElement;
  const body = document.getElementById("ri-fields") as HTMLElement;
  const info = current ?? emptyReportInfo();
  body.innerHTML = FIELDS.map(([key, label]) => `<label class="field"><span>${label}</span>
    <input type="${key === "date" ? "date" : "text"}" data-ri="${key}" /></label>`).join("");
  for (const [key] of FIELDS) {
    (body.querySelector(`[data-ri="${key}"]`) as HTMLInputElement).value = info[key];
  }
  (document.getElementById("ri-cancel") as HTMLButtonElement).onclick = () => dialog.close();
  return new Promise((resolve) => {
    let result: ReportInfo | undefined;
    dialog.addEventListener("close", () => resolve(result), { once: true });
    (document.getElementById("ri-form") as HTMLFormElement).onsubmit = (event) => {
      event.preventDefault();
      result = emptyReportInfo();
      for (const [key] of FIELDS) result[key] = (body.querySelector(`[data-ri="${key}"]`) as HTMLInputElement).value.trim();
      dialog.close();
    };
    dialog.showModal();
    (body.querySelector("input") as HTMLInputElement).focus();
  });
}
