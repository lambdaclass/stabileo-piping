//! Standalone, printable HTML of the Markdown calculation report: one self-contained page
//! (no scripts, no external resources) with print styles, so a browser's "Print → Save as
//! PDF" gives the PDF. It converts the subset of Markdown the report writes: headings,
//! paragraphs, bullet lists, pipe tables, `**bold**`, `` `code` ``, `_emphasis_` and `$math$`.

use std::fmt::Write as _;

use piping_ir::PipingNetwork;
use piping_optimize::CoupledEvaluation;

use crate::clauses::ReportExtras;
use crate::report::render_markdown_report_with;

const STYLE: &str = r#"
:root { color-scheme: light; }
body { font: 10pt/1.4 "Helvetica Neue", Arial, sans-serif; color: #111; background: #fff; margin: 16mm auto; max-width: 280mm; padding: 0 12px; }
h1 { font-size: 17pt; margin: 0 0 4mm; }
h2 { font-size: 13pt; margin: 7mm 0 2mm; border-bottom: 0.4mm solid #333; padding-bottom: 1mm; break-after: avoid; }
h3 { font-size: 11pt; margin: 5mm 0 2mm; break-after: avoid; }
h4 { font-size: 10pt; margin: 4mm 0 1mm; break-after: avoid; }
table { border-collapse: collapse; width: 100%; font-size: 8pt; margin: 2mm 0 4mm; }
th, td { border: 0.2mm solid #999; padding: 1mm 1.5mm; vertical-align: top; }
th { background: #eee; text-align: left; }
td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
tr { break-inside: avoid; }
code { font: 8.5pt/1.3 Menlo, Consolas, monospace; }
var { font-style: italic; }
ul { margin: 1mm 0 3mm; padding-left: 6mm; }
.wrap { overflow-x: auto; }
@media print {
  @page { size: A4 landscape; margin: 12mm; }
  body { margin: 0; max-width: none; padding: 0; }
  .wrap { overflow: visible; }
}
"#;

/// The full calculation report as one printable HTML page.
pub fn render_html_report(
    net: &PipingNetwork,
    eval: &CoupledEvaluation,
    extras: &ReportExtras,
) -> String {
    let md = render_markdown_report_with(net, eval, extras);
    markdown_to_html(&format!("Calculation report — {}", net.name), &md)
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// Inline markup of one (already escaped) span: `code`, **bold**, _emphasis_, $math$.
fn inline(text: &str) -> String {
    let s = escape(text);
    let mut out = String::with_capacity(s.len());
    let mut rest = s.as_str();
    while let Some(i) = rest.find(['`', '*', '$', '_']) {
        let (head, tail) = rest.split_at(i);
        out.push_str(head);
        let (open, close, tag) = match tail.as_bytes()[0] {
            b'`' => ("`", "`", "code"),
            b'*' if tail.starts_with("**") => ("**", "**", "strong"),
            b'$' => ("$", "$", "var"),
            b'_' if tail.len() > 1 && (head.is_empty() || head.ends_with(' ')) => ("_", "_", "em"),
            _ => {
                out.push_str(&tail[..1]);
                rest = &tail[1..];
                continue;
            }
        };
        let body = &tail[open.len()..];
        match body.find(close) {
            Some(j) if j > 0 => {
                let inner = &body[..j];
                let inner = if tag == "code" {
                    inner.to_string()
                } else {
                    inline_unescaped(inner)
                };
                let _ = write!(out, "<{tag}>{inner}</{tag}>");
                rest = &body[j + close.len()..];
            }
            _ => {
                out.push_str(open);
                rest = body;
            }
        }
    }
    out.push_str(rest);
    out
}

/// [`inline`] on text that is already escaped.
fn inline_unescaped(text: &str) -> String {
    inline(
        &text
            .replace("&quot;", "\"")
            .replace("&gt;", ">")
            .replace("&lt;", "<")
            .replace("&amp;", "&"),
    )
}

fn split_row(line: &str) -> Vec<String> {
    let inner = line.trim().trim_start_matches('|').trim_end_matches('|');
    let mut cells = Vec::new();
    let mut cur = String::new();
    let mut chars = inner.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' if chars.peek() == Some(&'|') => {
                cur.push('|');
                chars.next();
            }
            '|' => cells.push(std::mem::take(&mut cur).trim().to_string()),
            _ => cur.push(c),
        }
    }
    cells.push(cur.trim().to_string());
    cells
}

/// Converts the report's Markdown into a complete HTML document.
pub fn markdown_to_html(title: &str, md: &str) -> String {
    let mut body = String::new();
    let mut lines = md.lines().peekable();
    let mut para: Vec<String> = Vec::new();
    let flush = |para: &mut Vec<String>, body: &mut String| {
        if !para.is_empty() {
            let _ = writeln!(body, "<p>{}</p>", para.join("<br>\n"));
            para.clear();
        }
    };
    while let Some(line) = lines.next() {
        let t = line.trim_end();
        if t.trim().is_empty() {
            flush(&mut para, &mut body);
            continue;
        }
        if let Some(h) = ["#### ", "### ", "## ", "# "]
            .iter()
            .position(|p| t.starts_with(p))
        {
            flush(&mut para, &mut body);
            let level = 4 - h;
            let _ = writeln!(body, "<h{level}>{}</h{level}>", inline(&t[level + 1..]));
            continue;
        }
        if t.trim_start().starts_with('|') {
            flush(&mut para, &mut body);
            let header = split_row(t);
            let mut align: Vec<bool> = vec![false; header.len()];
            if let Some(sep) = lines.peek() {
                let cells = split_row(sep);
                if cells
                    .iter()
                    .all(|c| !c.is_empty() && c.chars().all(|ch| matches!(ch, '-' | ':')))
                {
                    align = cells.iter().map(|c| c.ends_with(':')).collect();
                    lines.next();
                }
            }
            let _ = write!(body, "<div class=\"wrap\"><table><thead><tr>");
            for c in &header {
                let _ = write!(body, "<th>{}</th>", inline(c));
            }
            let _ = writeln!(body, "</tr></thead><tbody>");
            while let Some(row) = lines.peek() {
                if !row.trim_start().starts_with('|') {
                    break;
                }
                let cells = split_row(row);
                lines.next();
                let _ = write!(body, "<tr>");
                for (i, c) in cells.iter().enumerate() {
                    let class = if align.get(i).copied().unwrap_or(false) {
                        " class=\"num\""
                    } else {
                        ""
                    };
                    let _ = write!(body, "<td{class}>{}</td>", inline(c));
                }
                let _ = writeln!(body, "</tr>");
            }
            let _ = writeln!(body, "</tbody></table></div>");
            continue;
        }
        if t.trim_start().starts_with("- ") {
            flush(&mut para, &mut body);
            let mut items = vec![t];
            while let Some(l) = lines
                .peek()
                .copied()
                .filter(|l| l.trim_start().starts_with("- "))
            {
                items.push(l.trim_end());
                lines.next();
            }
            let _ = writeln!(body, "<ul>");
            let mut nested = false;
            for item in items {
                let deeper = item.starts_with("  ");
                if deeper != nested {
                    let _ = writeln!(body, "{}", if deeper { "<ul>" } else { "</ul>" });
                    nested = deeper;
                }
                let _ = writeln!(
                    body,
                    "<li>{}</li>",
                    inline(item.trim_start().trim_start_matches("- "))
                );
            }
            if nested {
                let _ = writeln!(body, "</ul>");
            }
            let _ = writeln!(body, "</ul>");
            continue;
        }
        para.push(inline(t.trim()));
    }
    flush(&mut para, &mut body);
    format!(
        "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>{}</title>\n<style>{STYLE}</style>\n</head>\n<body>\n{body}</body>\n</html>\n",
        escape(title)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_the_report_markdown_subset() {
        let md = "# Title\n\n**Network:** a < b  \n_note_\n\n## 1. Section\n\n- **One** `x`\n  - nested $S_L$\n- Two\n\n| A | B |\n|---|---:|\n| a\\|b | 1.0 |\n";
        let html = markdown_to_html("T", md);
        assert!(html.contains("<h1>Title</h1>"), "{html}");
        assert!(
            html.contains("<strong>Network:</strong> a &lt; b<br>"),
            "{html}"
        );
        assert!(html.contains("<em>note</em>"), "{html}");
        assert!(html.contains("<h2>1. Section</h2>"), "{html}");
        assert!(
            html.contains("<li><strong>One</strong> <code>x</code></li>"),
            "{html}"
        );
        assert!(
            html.contains("<ul>\n<li>nested <var>S_L</var></li>"),
            "{html}"
        );
        assert!(html.contains("<li>Two</li>"), "{html}");
        assert!(html.contains("<th>A</th><th>B</th>"), "{html}");
        assert!(
            html.contains("<td>a|b</td><td class=\"num\">1.0</td>"),
            "{html}"
        );
        assert!(!html.contains("<script"), "{html}");
    }
}
