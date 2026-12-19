#!/usr/bin/env python3
"""Fail if a VERBATIM block of the bridge's copies no longer matches Piping.

Copies: f64-bridge/src/production.rs, recovery.rs (RECOVERY_ROUNDING) and linked.rs (the
recovery allowance of widen_for_recovery, used for the synthetic cancellation cases).

Each block starts with `// VERBATIM <file> <kind> <name>` and ends with `// END VERBATIM`.
Its lines, normalized (surrounding whitespace stripped, blank and `//` comment lines dropped,
a leading `pub(crate) ` or `pub ` removed), must occur as one contiguous run of the
normalized lines of crates/piping-stress/src/<file>. Usage: drift-check.py [REPO_ROOT].
"""
import pathlib
import re
import sys

here = pathlib.Path(__file__).resolve().parent
root = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else here.parents[1]
src = root / "crates" / "piping-stress" / "src"
copy = []
for name in ("production.rs", "recovery.rs", "linked.rs"):
    copy += (here / "f64-bridge" / "src" / name).read_text().splitlines()


def norm(lines):
    out = []
    for line in lines:
        t = line.strip()
        if not t or t.startswith("//"):
            continue
        t = re.sub(r"^pub(\(crate\))? ", "", t)
        out.append(t)
    return out


def find(hay, needle):
    for i in range(len(hay) - len(needle) + 1):
        if hay[i : i + len(needle)] == needle:
            return i
    return -1


blocks, cur = [], None
for line in copy:
    m = re.match(r"\s*// VERBATIM (\S+) (.+)$", line)
    if m:
        cur = (m.group(1), m.group(2), [])
        continue
    if re.match(r"\s*// END VERBATIM", line):
        blocks.append(cur)
        cur = None
        continue
    if cur is not None:
        cur[2].append(line)

if not blocks or cur is not None:
    sys.exit("error: no VERBATIM blocks, or an unterminated one")

failed = 0
for fname, what, lines in blocks:
    hay = norm((src / fname).read_text().splitlines())
    needle = norm(lines)
    at = find(hay, needle)
    status = "ok" if at >= 0 and needle else "DRIFT"
    failed += status != "ok"
    print(f"{status:5} {fname:9} {what:40} {len(needle)} lines")
if failed:
    sys.exit(f"error: {failed} block(s) differ from crates/piping-stress/src")
print(f"all {len(blocks)} VERBATIM blocks match")
