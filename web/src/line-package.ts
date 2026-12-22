/** A single model revision, already checked and scoped by the line sheet dialog. */
export interface LinePackage {
  project: string;
  line: string;
  revision: string;
  sha: string;
  warningCount: number;
  check: string;
  drawings: { title: string; svg: string }[];
  tables: { title: string; rows: string[][] }[];
}

const clean = (value: string) => String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]/gu, "�");
const text = (value: string) =>
  clean(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const seq = (n: number) => String(n + 1).padStart(2, "0");

const style = `
*{box-sizing:border-box}
body{margin:0;background:#edf3f5;color:#152e42;font:15px/1.45 Arial,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
main{max-width:1350px;margin:auto;padding:28px 2.5% 42px}
h1,h2,p{margin:0}h1{font-size:clamp(24px,3vw,40px);letter-spacing:-.035em;line-height:1.15}
a{color:#00686d;text-decoration:none}a:hover{text-decoration:underline}
header,figure,.register{margin:0 0 22px;background:white;border:1px solid #c8d6dd}
header{border-top:6px solid #007b81;padding:20px 26px}
.split{display:flex;justify-content:space-between;align-items:baseline;gap:10px 22px;flex-wrap:wrap}
.title{margin:18px 0 20px}
.brand,.notice,.counter{font-weight:700;font-size:12px;letter-spacing:.09em;text-transform:uppercase}
.brand,.counter{color:#007177}.notice{color:#9c4814}
.sub{color:#526b78;margin-top:5px}
.info{padding:12px 0;border-block:1px solid #c9d9dd}
.hint,footer,.hash{font-size:13px;color:#526b78}
.hash{margin-top:10px}code{font:12px/1.4 monospace}
nav{display:flex;flex-wrap:wrap;gap:6px 18px;margin:16px 0;font-size:14px}
nav span{font:12px monospace;color:#526b78;margin-right:6px}
figcaption{padding:14px 20px;border-bottom:1px solid #d3dfe3;font-size:14px}
figcaption strong{margin-left:12px}img{display:block;width:100%;height:auto}
.register{overflow:auto}table{border-collapse:collapse;width:100%;text-align:left;font-size:13px}
th,td{border-bottom:1px solid #d3dfe3;padding:9px 12px;vertical-align:top}
th{font-weight:600;color:#355161;background:#edf4f6}
td{min-width:74px;max-width:390px;white-space:pre-wrap}
td:first-child{font-weight:700;color:#00686d}
tbody tr:nth-child(even){background:#f7fafb}
.heading{background:white;font-size:15px;color:#152e42;padding:16px 12px}
.heading span{margin-right:12px}.heading small{display:block;color:#526b78;margin-top:4px;font-weight:400}
tfoot td{font-size:12px;font-weight:400!important;color:#526b78!important;border:0}
@media (max-width:650px){main{padding:10px}header{padding:14px}figcaption{padding:10px}figure{overflow:auto}img{min-width:820px}}
@page{size:A3 landscape;margin:12mm}
@media print{
 body{background:white;font-size:10pt;print-color-adjust:exact;-webkit-print-color-adjust:exact}
 main{padding:0;max-width:none}header{padding:5mm;border-top-width:1mm;margin:0 0 6mm}
 header .title{margin:3mm 0}h1{font-size:19pt}.info{padding:2mm 0}nav,a,footer{display:none}
 .hash{margin:2mm 0}.hint{font-size:9pt}
 figure{border:0;overflow:visible;margin:0;break-before:page;break-inside:avoid}
 figcaption{font-size:10pt;line-height:1.3;padding:0 0 2mm;max-height:15mm}figcaption div{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 img{min-width:0;width:100%;height:251mm;object-fit:contain}
 .register{overflow:visible;margin-bottom:4mm}.short{break-inside:avoid}
 table{font-size:9pt;table-layout:fixed}tr{break-inside:avoid}td,th{padding:2mm;min-width:0;max-width:none}
 .heading{font-size:11pt;padding:3mm}thead{display:table-header-group}tfoot{display:table-footer-group}
}
`;

/** No scripts, fonts or remote dependencies. The registers print first to avoid a separate cover page. */
export function linePackage(data: LinePackage): string {
  if (!data.tables.length && !data.drawings.length) throw Error("There are no line sheets or registers to export.");
  const line = text(data.line),
    project = text(data.project),
    revision = text(data.revision || "—");
  const title = line + " · " + project;
  const identity = line + " · Rev " + revision;
  const warning =
    text(String(data.warningCount)) + (data.warningCount === 1 ? " import warning" : " import warnings");
  const sections = [...data.tables, ...data.drawings];
  const index = sections
    .map(({ title }, i) => `<a href="#part-${i}"><span>${seq(i)}</span>${text(title)}</a>`)
    .join("");
  const tables = data.tables.map(({ title, rows }, i) => {
    const [columns, ...entries] = rows;
    if (!columns?.length || entries.some((row) => row.length !== columns.length))
      throw Error("Check the header and row widths in " + title + ".");
    const headings = columns.map((h) => `<th scope="col">${text(h)}</th>`).join("");
    const body = entries.map((row) => `<tr>${row.map((v) => `<td>${text(v)}</td>`).join("")}</tr>`).join("");
    return `<section class="register${entries.length < 10 ? " short" : ""}" id="part-${i}"><table aria-label="${text(title)}">
      <thead><tr><th class="heading" colspan="${columns.length}"><span class="counter">${seq(i)}</span>${text(title)}
        <small>${project} · ${identity} · ${entries.length} ${entries.length === 1 ? "entry" : "entries"} · Planning only</small>
      </th></tr><tr>${headings}</tr></thead>
      <tbody>${body || `<tr><td colspan="${columns.length}">No entries in this scope.</td></tr>`}</tbody>
      <tfoot><tr><td colspan="${columns.length}"><div class="split"><span>Model SHA-256 &nbsp; <code>${text(data.sha)}</code></span><a href="#top">Back to index ↑</a></div></td></tr></tfoot>
      </table></section>`;
  });
  const drawings = data.drawings.map(({ title, svg }, i) => {
    const part = data.tables.length + i;
    // The SVG is always an image in a separate document, never executable markup in this page.
    const image = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(clean(svg));
    return `<figure id="part-${part}"><figcaption class="split">
      <div><span class="counter">${seq(part)}</span><strong>${text(title)}</strong></div>
      <a href="#top">Back to index ↑</a></figcaption>
      <img src="${image}" alt="${text(title)}"></figure>`;
  });
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Line review</title><style>${style}</style></head>
<body><main id="top"><header>
<div class="split"><span class="brand">Stabileo &nbsp; / &nbsp; Piping &nbsp; · &nbsp; Line review</span><span class="notice">Planning only &nbsp; / &nbsp; Not for fabrication</span></div>
<div class="title split"><div><h1>${line}</h1><p class="sub">${project}</p></div><strong>Rev ${revision}</strong></div>
<div class="info split"><strong>Class check &nbsp; · &nbsp; ${text(data.check || "Unavailable")}</strong><span>${warning} &nbsp; · &nbsp; ${data.drawings.length} drawing sheets</span></div>
<p class="hash">Model SHA-256 &nbsp; <code>${text(data.sha)}</code></p>
<nav aria-label="Package index">${index}</nav>
<p class="hint">Confirm dimensions, end allowances and joint details before cutting. Spool breaks are planning references. Review class findings and source warnings in the project.</p>
</header>${tables.join("")}${drawings.join("")}
<footer class="split"><span>${identity}</span><span>Print at A3 landscape &nbsp; · &nbsp; Do not scale drawings</span></footer>
</main></body></html>`;
}
