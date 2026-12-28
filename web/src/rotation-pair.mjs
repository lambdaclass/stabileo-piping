// Read CAESAR input and output for offline checks of the reported values.
const DEG = 180 / Math.PI,
  BLANK = -1.0101,
  MID = -2.0202;
const norm = (v) => Math.hypot(...v);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const add = (a, b) => a.map((v, i) => v + b[i]);
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const attrs = (s) => Object.fromEntries([...s.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const num = (v) => {
  const x = v === undefined || v.trim() === "" ? NaN : Number(v);
  return !Number.isFinite(x) || near(x, BLANK, 1e-4) ? null : x;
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

/** Input records needed to check the load terms. Blank element fields repeat the previous element. */
export function readInput(xml) {
  const label = (k) => attrs(xml.match(new RegExp(`<${k}\\s[^>]*>`))?.[0] ?? "").LABEL?.trim();
  const want = { LENGTH: "mm.", DIAMETER: "mm.", THICKNESS: "mm.", TEMP: "C", PRESSURE: "KPa", EMOD: "KPa" };
  if (Object.entries(want).some(([k, v]) => label(k) !== v)) throw Error("Unsupported input units");
  const fields = [
    "DIAMETER",
    "WALL_THICK",
    "MODULUS",
    "POISSONS",
    ...Array.from({ length: 9 }, (_, i) => [`TEMP_EXP_C${i + 1}`, `PRESSURE${i + 1}`]).flat(),
  ];
  const last = {},
    elements = [];
  for (const [, head, body = ""] of xml.matchAll(
    /<PIPINGELEMENT\s([^>]*?)(?:\/>|>([\s\S]*?)<\/PIPINGELEMENT>)/g,
  )) {
    const a = attrs(head);
    for (const k of fields) last[k] = num(a[k]) ?? last[k] ?? null;
    const bend = body.match(/<BEND\s[^>]*>/),
      b = bend && attrs(bend[0]);
    elements.push({
      ...last,
      from: num(a.FROM_NODE),
      to: num(a.TO_NODE),
      rigid: /<RIGID\s/.test(body),
      delta: ["DELTA_X", "DELTA_Y", "DELTA_Z"].map((k) => num(a[k]) ?? 0),
      bend:
        b &&
        [1, 2, 3]
          .map((i) => ({ node: num(b[`NODE${i}`]), angle: Number(b[`ANGLE${i}`]) }))
          .filter((s) => s.node > 0),
    });
  }
  if (!elements.length) throw Error("No input elements");
  const travel = {},
    vectors = [],
    anchors = [],
    restraints = new Map();
  for (const [tag] of xml.matchAll(/<RESTRAINT\s[^>]*>/g)) {
    const a = attrs(tag);
    const node = num(a.NODE);
    if (node > 0) {
      if (!restraints.has(node)) restraints.set(node, []);
      restraints.get(node).push(a);
    }
    if (num(a.TYPE) === 0 && num(a.CNODE) > 0 && !num(a.GAP) && !num(a.STIFFNESS))
      anchors.push({ cnode: num(a.CNODE), node: num(a.NODE) });
  }
  for (const [, head, body] of xml.matchAll(
    /<DISPLACEMENTS\s([^>]*?)(?:\/>|>([\s\S]*?)<\/DISPLACEMENTS>)/g,
  )) {
    const node = num(attrs(head).NODE_NUM);
    if (!node || !body) continue;
    for (const [v] of body.matchAll(/<VECTOR\s[^>]*>/g)) {
      const a = attrs(v),
        xyz = ["DX", "DY", "DZ"].map((k) => (num(a[k]) ?? 0) / 1e3);
      vectors.push({ node, number: num(a.NUMBER), xyz, turn: ["RX", "RY", "RZ"].some((k) => num(a[k])) });
      travel[a.NUMBER] = Math.max(travel[a.NUMBER] ?? 0, norm(xyz));
    }
  }
  return { elements, travel, vectors, anchors, restraints };
}

/** Displacements in m and rad, restraint loads in kN. The report gives the load on the restraint. */
export function readOutput(xml) {
  const cases = new Map();
  const vector = (body, tag, keys, unit, scale) => {
    const a = attrs(body.match(new RegExp(`<${tag}\\s[^>]*>`))?.[0] ?? "");
    // The input blank marker is a legitimate displacement here.
    const v = keys.map((k) => (a[k]?.trim() ? Number(a[k]) : NaN));
    if (a.UNITS?.trim() !== unit || !v.every(Number.isFinite))
      throw Error("Unsupported output units or missing value");
    return v.map((x) => x * scale);
  };
  for (const [, report, head, body] of xml.matchAll(
    /<(DISPLACEMENT_REPORT|RESTRAINT_REPORT)\s([^>]*)>([\s\S]*?)<\/\1>/g,
  )) {
    const m = /^CASE\s+(\d+)\s+\(([^)]+)\)\s*(.*)$/.exec(attrs(head).LOADCASE ?? "");
    if (!m) throw Error("Unreadable load case");
    const c = cases.get(m[1]) ?? {
      number: Number(m[1]),
      kind: m[2],
      definition: m[3].trim(),
      motion: new Map(),
      restraints: [],
    };
    if (c.kind !== m[2] || c.definition !== m[3].trim()) throw Error("Conflicting case definitions");
    cases.set(m[1], c);
    if (report === "DISPLACEMENT_REPORT")
      for (const [, h, b] of body.matchAll(/<NODE\s([^>]*)>([\s\S]*?)<\/NODE>/g)) {
        const id = Number(attrs(h).NUMBER);
        if (c.motion.has(id)) throw Error("Duplicate node in one case");
        c.motion.set(id, {
          translation: vector(b, "TRANSLATIONS", ["DX", "DY", "DZ"], "mm.", 1e-3),
          rotation: vector(b, "ROTATIONS", ["RX", "RY", "RZ"], "deg.", 1 / DEG),
        });
      }
    else
      for (const [, h, b] of body.matchAll(/<RESTRAINT\s([^>]*)>([\s\S]*?)<\/RESTRAINT>/g)) {
        const a = attrs(h);
        c.restraints.push({
          node: Number(a.NODE),
          type: (a.TYPE ?? "").trim(),
          force: vector(b, "FORCES", ["FX", "FY", "FZ"], "N.", 1e-3),
        });
      }
  }
  return [...cases.values()];
}

/** Median axial stretch over the closed-end pressure strain, in weight and pressure cases of the export.
 *  It observes one reference option: about 1 with pressure elongation, about 0 without it. */
export function pressureStretch(input, cases) {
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
      if (e.bend || e.rigid || bends.has(e.from) || !a || !b || !(p > 0) || !(l > 10 * e.DIAMETER)) continue;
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
