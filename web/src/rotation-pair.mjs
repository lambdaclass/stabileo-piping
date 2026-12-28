// Read CAESAR input and output for offline checks of the reported values.
const DEG = 180 / Math.PI,
  BLANK = -1.0101,
  MID = -2.0202;
const norm = (v) => Math.hypot(...v);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const add = (a, b) => a.map((v, i) => v + b[i]);
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const num = (v) => {
  const x = v === undefined || v.trim() === "" ? NaN : Number(v);
  return !Number.isFinite(x) || Math.abs(x - BLANK) < 1e-4 ? null : x;
};
const median = (v) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
export function terms(definition) {
  const t = { W: 0, H: 0, T: [], P: [], D: [], F: [], other: 0 };
  for (const term of definition.split("+").map((s) => s.trim())) {
    const m = /^([TPDF])([1-9])$/.exec(term);
    if (m) t[m[1]].push(Number(m[2]));
    else if (term === "W" || term === "H") t[term]++;
    else t.other++;
  }
  return t;
}

const decimal = (v) => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v?.trim()) ? Number(v) : NaN;

// Missing attributes and the finite CAESAR marker can inherit. A present
// but unreadable field cannot safely become the previous value or zero.
function checkNumbers(a, fields) {
  for (const key of fields) {
    if (!Object.hasOwn(a, key)) continue;
    const x = decimal(a[key]);
    const discrete = /^(FROM_NODE|TO_NODE|NODE[123]?|CNODE|NODE_NUM|TYPE|NUMBER)$/.test(key);
    if (!Number.isFinite(x) || (discrete && num(a[key]) !== null && (!Number.isInteger(x) || Math.abs(x) > 0xffffffff)))
      throw Error("Invalid numeric input attribute " + key);
  }
}

/** Input records needed to check the load terms. Blank element fields repeat the previous element. */
export function readInput(xml) {
  const want = { LENGTH: "mm.", DIAMETER: "mm.", THICKNESS: "mm.", TEMP: "C", PRESSURE: "KPa", EMOD: "KPa" };
  const fields = [
    "DIAMETER", "WALL_THICK", "MODULUS", "POISSONS",
    ...Array.from({ length: 9 }, (_, i) => [`TEMP_EXP_C${i + 1}`, `PRESSURE${i + 1}`]).flat(),
  ];
  const delta = ["DELTA_X", "DELTA_Y", "DELTA_Z"];
  const last = {}, elements = [], travel = {}, vectors = [], anchors = [], restraints = new Map();
  let units = false;
  function restraint(a) {
    checkNumbers(a, ["NODE", "TYPE", "CNODE", "GAP", "STIFFNESS", "FRIC_COEF", "XCOSINE", "YCOSINE", "ZCOSINE"]);
    const node = num(a.NODE);
    if (node > 0) {
      if (!restraints.has(node)) restraints.set(node, []);
      restraints.get(node).push(a);
    }
    if (num(a.TYPE) === 0 && num(a.CNODE) > 0 && !num(a.GAP) && !num(a.STIFFNESS))
      anchors.push({ cnode: num(a.CNODE), node });
  }
  function displacements(row, block = 1) {
    checkNumbers(row.attrs, ["NODE_NUM"]);
    const node = num(row.attrs.NODE_NUM), seen = new Set();
    for (const { name, attrs: a } of row.children) {
      if (name !== "VECTOR") continue;
      checkNumbers(a, ["NUMBER", "DX", "DY", "DZ", "RX", "RY", "RZ"]);
      const number = num(a.NUMBER);
      if (number >= 1 && number <= 9 && seen.has(number)) throw Error("Duplicate VECTOR NUMBER");
      seen.add(number);
      // An explicit zero restrains that component. Empty slots provide no
      // evidence that the named displacement was ever applied.
      const values = ["DX", "DY", "DZ", "RX", "RY", "RZ"].map((k) => num(a[k]));
      if (values.every((v) => v === null)) continue;
      if (!Number.isInteger(number) || number < 1 || number > 9) throw Error("Invalid displacement VECTOR NUMBER");
      const xyz = values.slice(0, 3).map((v) => (v ?? 0) / 1e3);
      vectors.push({ node, number, xyz, block, present: values.map((v) => v !== null), turn: values.slice(3).some(Boolean) });
      travel[number] = Math.max(travel[number] ?? 0, norm(xyz));
    }
  }
  for (const row of xmlRecords(xml, "input")) {
    const { name, attrs: a, children } = row;
    if (name === "UNITS") {
      if (units) throw Error("Duplicate input units");
      units = true;
      for (const [key, label] of Object.entries(want)) {
        const entries = children.filter((child) => child.name === key);
        if (entries.length !== 1 || entries[0].attrs.LABEL?.trim() !== label) throw Error("Unsupported input units");
      }
    } else if (name === "PIPINGELEMENT") {
      checkNumbers(a, ["FROM_NODE", "TO_NODE", ...delta, ...fields]);
      if (!(num(a.FROM_NODE) > 0 && num(a.TO_NODE) > 0)) throw Error("Missing input endpoint");
      for (const k of fields) last[k] = num(a[k]) ?? last[k] ?? null;
      const bends = children.filter((c) => c.name === "BEND");
      if (bends.length > 1) throw Error("Duplicate input bend");
      const b = bends[0]?.attrs;
      if (b) checkNumbers(b, ["NODE1", "NODE2", "NODE3", "ANGLE1", "ANGLE2", "ANGLE3"]);
      elements.push({
        ...last,
        from: num(a.FROM_NODE),
        to: num(a.TO_NODE),
        rigid: children.some((c) => c.name === "RIGID"),
        delta: delta.map((k) => num(a[k]) ?? 0),
        bend: b ? [1, 2, 3].map((i) => ({ node: num(b[`NODE${i}`]), angle: num(b[`ANGLE${i}`]) ?? 0 }))
          .filter((s) => s.node > 0) : null,
      });
      let block = 0;
      for (const child of children) {
        if (child.name === "RESTRAINT") restraint(child.attrs);
        if (child.name === "DISPLACEMENTS") displacements(child, ++block);
      }
    } else if (name === "RESTRAINT") restraint(a);
    else if (name === "DISPLACEMENTS") displacements(row);
  }
  if (!units) throw Error("Unsupported input units");
  if (!elements.length) throw Error("No input elements");
  return { elements, travel, vectors, anchors, restraints };
}

// Decode character references once, without expanding external entities.
function inputText(value) {
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#[xX][\da-fA-F]+);/g, (_, code) => {
    if (code[0] !== "#") return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[code];
    const point = Number(code.slice(1).replace(/^[xX]/, "0x"));
    if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) throw Error("Invalid input character reference");
    return String.fromCodePoint(point);
  });
}

// Both readers need quote-aware tag boundaries. Only retain one complete
// record at a time. The offline harness also uses bare report fragments.
function* xmlRecords(xml, side) {
  const input = side === "input";
  const records = new Set(input
    ? ["PIPINGELEMENT", "UNITS", "DISPLACEMENTS", "RESTRAINT"]
    : ["DISPLACEMENT_REPORT", "RESTRAINT_REPORT"]);
  const tag = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<!DOCTYPE[^<>]*>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
  const stack = [];
  let models = 0, offset = 0, scope;
  while ((offset = xml.indexOf("<", offset)) !== -1) {
    tag.lastIndex = offset;
    const match = tag.exec(xml);
    if (!match) throw Error("Malformed " + side + " XML");
    offset = tag.lastIndex;
    const [, close, name, body, self] = match;
    if (!name) continue;
    if (close) {
      const element = stack.pop();
      if (element?.name !== name || self || body) throw Error("Malformed " + side + " XML");
      if (element.record) yield element;
      continue;
    }
    if (name === "PIPINGMODEL" && ++models > 1) throw Error("Multiple PIPINGMODEL blocks");
    const parent = stack.at(-1);
    const child = input && parent?.name === "PIPINGELEMENT" &&
      (name === "RESTRAINT" || name === "DISPLACEMENTS");
    const record = records.has(name) && !child;
    if (record) {
      if (parent && !["CAESARII", "PIPINGMODEL"].includes(parent.name)) throw Error("Unexpected nested " + side + " record");
      // Stand-alone test fragments may place restraint and motion records
      // outside CAESARII. Never combine them with a full PIPINGMODEL.
      const auxiliary = name === "RESTRAINT" || name === "DISPLACEMENTS";
      if (input && parent?.name === "PIPINGMODEL" && auxiliary) throw Error("Unattached input record");
      const owner = input && !parent && auxiliary && scope?.name === "CAESARII" ? scope : parent ?? null;
      if (scope !== undefined && owner !== scope) throw Error("Records belong to different models");
      scope = owner;
    }
    const element = { name, record };
    if (record || parent?.children) {
      element.attrs = Object.create(null);
      element.children = [];
      for (const [, key, a, b] of body.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        if (Object.hasOwn(element.attrs, key)) throw Error("Duplicate " + side + " attribute");
        element.attrs[key] = input ? inputText(a ?? b) : a ?? b;
      }
      parent?.children?.push(element);
    }
    if (!self) stack.push(element);
    else if (record) yield element;
  }
  if (stack.length) throw Error("Truncated " + side + " XML");
}

// Match the strict reader's rule for repeated blocks. Preserve child order,
// ignore attribute order, and never resolve competing values by a tolerance.
function sameReport(a, b) {
  const keys = Object.keys(a.attrs);
  return a.name === b.name && keys.length === Object.keys(b.attrs).length
    && keys.every(k => a.attrs[k] === b.attrs[k])
    && a.children.length === b.children.length
    && a.children.every((child, i) => sameReport(child, b.children[i]));
}

/** Displacements in m and rad, restraint loads in kN. The report gives the load on the restraint. */
export function readOutput(xml) {
  const cases = new Map(), labels = new Map(), seen = new Map();
  const number = decimal;
  const node = (v) => {
    const id = number(v);
    if (!Number.isInteger(id) || id < 1 || id > 0xffffffff) throw Error("Invalid output node number");
    return id;
  };
  const vector = (row, tag, keys, unit, scale, conversion) => {
    const group = row.children.filter(child => child.name === tag);
    if (group.length !== 1) throw Error("Missing or duplicate " + tag);
    const a = group[0].attrs;
    // The input blank marker is a legitimate displacement here.
    const v = keys.map(k => number(a[k]));
    if (a.UNITS?.trim() !== unit || !v.every(Number.isFinite))
      throw Error("Unsupported output units or missing value");
    // Legacy metric fragments omit CNVCON. When present use Rust's SI rounding rule.
    if (conversion && a.CNVCON !== undefined && !(Math.abs(conversion / number(a.CNVCON) - 1) < 1e-3))
      throw Error("Output CNVCON disagrees with metric units");
    return v.map(x => x * scale);
  };
  for (const report of xmlRecords(xml, "output")) {
    const { name, attrs, children } = report;
    const displacement = name === "DISPLACEMENT_REPORT";
    const count = displacement ? "NUM_NODES" : "NUM_RESTRAINTS";
    const rows = children.filter(r => r.name === (displacement ? "NODE" : "RESTRAINT"));
    const declared = attrs[count]?.trim();
    if (declared !== undefined && (!/^\+?\d+$/.test(declared) || Number(declared) !== rows.length))
      throw Error(name + ": invalid or mismatched " + count);
    const label = attrs.LOADCASE?.trim() ?? "";
    const m = /^CASE\s+(\d+)\s+\(([^)]+)\)\s*(.*)$/.exec(label);
    if (!m || Number(m[1]) > 0xffffffff) throw Error("Unreadable load case");
    const id = Number(m[1]);
    if (labels.has(id) && labels.get(id) !== label) throw Error("Conflicting case definitions");
    labels.set(id, label);
    const key = name + "/" + id;
    if (seen.has(key)) {
      if (!sameReport(seen.get(key), report)) throw Error(name + ": conflicting copies");
      continue;
    }
    seen.set(key, report);
    const c = cases.get(id) ?? {
      number: id,
      kind: m[2],
      definition: m[3].trim(),
      motion: new Map(),
      restraints: [],
    };
    cases.set(id, c);
    for (const row of rows) {
      if (displacement) {
        const id = node(row.attrs.NUMBER);
        if (c.motion.has(id)) throw Error("Duplicate node in one case");
        c.motion.set(id, {
          translation: vector(row, "TRANSLATIONS", ["DX", "DY", "DZ"], "mm.", 1e-3, 25.4),
          rotation: vector(row, "ROTATIONS", ["RX", "RY", "RZ"], "deg.", 1 / DEG),
        });
      } else {
        // Some fixtures omit moments. Repeated component groups are ambiguous.
        if (row.children.filter(child => child.name === "MOMENTS").length > 1) throw Error("Duplicate MOMENTS");
        c.restraints.push({
          node: node(row.attrs.NODE),
          type: (row.attrs.TYPE ?? "").trim(),
          force: vector(row, "FORCES", ["FX", "FY", "FZ"], "N.", 1e-3, 4.4482216152605),
        });
      }
    }
  }
  return [...cases.values()].filter(c => c.motion.size || c.restraints.length);
}

/** Median axial stretch over the closed-end pressure strain, in weight and pressure cases of the export.
 *  It observes one reference option: about 1 with pressure elongation, about 0 without it. */
export function pressureStretch(input, cases, surviving) {
  const bends = new Set(input.elements.filter((e) => e.bend).map((e) => e.to)),
    ratios = [];
  for (const c of cases) {
    const t = terms(c.definition);
    if (
      !/^(SUS|OPE)$/.test(c.kind) ||
      t.W !== 1 ||
      t.P.length !== 1 ||
      t.T.length + t.D.length + t.F.length + t.H + t.other
    )
      continue;
    for (const e of input.elements) {
      const a = c.motion.get(e.from),
        b = c.motion.get(e.to),
        l = norm(e.delta),
        p = e[`PRESSURE${t.P[0]}`];
      // A reversed straight span has the same virtual corner. Neither end
      // can supply motion if absorbed by a tangent during import.
      if (e.bend || e.rigid || bends.has(e.from) || bends.has(e.to)) continue;
      if (surviving && (!surviving.has(e.from) || !surviving.has(e.to))) continue;
      if (!a || !b || !(p > 0) || !(l > 10 * e.DIAMETER)) continue;
      const D = e.DIAMETER,
        d = D - 2 * e.WALL_THICK;
      const strain = ((1 - 2 * (e.POISSONS ?? 0.292)) * p * d * d) / ((D * D - d * d) * e.MODULUS);
      ratios.push(
        sub(b.translation, a.translation).reduce((s, v, i) => s + (v * e.delta[i]) / l, 0) /
          (l / 1e3) /
          strain,
      );
    }
  }
  return ratios.length ? median(ratios) : null;
}
