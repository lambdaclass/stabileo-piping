import { editNumber } from "./edit-number.ts";
import { positionText } from "./route-paste.ts";
import { reviewRoute } from "./route-review.ts";
import { sketchNewLine } from "./new-line-sketch.ts";
import { engine } from "./engine.ts";
import {
  STANDARD_DNS, STANDARD_SCHEDULES,
  type Fluid, type FluidModel, type MaterialSpec, type PipingEdge, type PipingNetwork, type PipingNode, type Vec3,
} from "./types.ts";

import { longRadiusM } from "./elbow-radius.ts";
export { longRadiusM } from "./elbow-radius.ts";

export type EndSupport = "anchor" | "free";

export interface NewLineSpec {
  name: string;
  materialKey: string;
  material: MaterialSpec;
  dn: number;
  schedule: string;
  insulationMm: number;
  insulationDensityKgM3: number;
  /** Wall allowance c of the line (corrosion, erosion, mechanical), mm. */
  corrosionMm: number;
  fluid: Fluid;
  temperatureC: number;
  pressureBarG: number;
  installTemperatureC: number;
  flowM3H: number;
  start: Vec3;
  startSupport: EndSupport;
  endSupport: EndSupport;
  legs: Vec3[];
  elbows: boolean;
  restLegs?: number[];
  elbowLosses?: boolean;
  version: number;
}

const GRAVITY = 9.80665;

function unit(v: Vec3): Vec3 {
  const l = Math.hypot(...v);
  return [v[0] / l, v[1] / l, v[2] / l];
}

function legError(leg: Vec3, number: number): string | undefined {
  if (!leg.every(Number.isFinite)) return `Leg ${number}: enter numbers for ΔX, ΔY and ΔZ.`;
  const length = Math.hypot(...leg);
  if (!Number.isFinite(length)) return `Leg ${number} exceeds the numeric range.`;
  if (length < 0.05) return `Leg ${number} is shorter than 50 mm.`;
}

/** Problems that keep the legs from forming a line, one message per problem. */
export function validateLegs(legs: Vec3[]): string[] {
  const problems: string[] = [];
  if (!legs.length) problems.push("Enter at least one leg.");
  legs.forEach((leg, i) => {
    const problem = legError(leg, i + 1);
    if (problem) problems.push(problem);
  });
  for (let i = 0; i + 1 < legs.length; i++) {
    const a = legs[i];
    const b = legs[i + 1];
    if (Math.hypot(...a) < 0.05 || Math.hypot(...b) < 0.05) continue;
    const [ua, ub] = [unit(a), unit(b)];
    if (ua[0] * ub[0] + ua[1] * ub[1] + ua[2] * ub[2] < -0.999) problems.push(`Leg ${i + 2} doubles back on leg ${i + 1}.`);
  }
  return problems;
}

/**
 * Legs too short for the elbows at their ends: each elbow takes R·tan(θ/2) of straight pipe
 * from both legs it joins, and the solver keeps an elbow only when the straight left on each
 * side is longer than what the elbows there take (with a 2 % margin); otherwise it draws a sharp
 * corner without the elbow's flexibility and SIF.
 */
export function elbowRoomProblems(legs: Vec3[], radiusM: number): string[] {
  if (!(radiusM > 0)) return [];
  const take = legs.slice(0, -1).map((a, i) => {
    const b = legs[i + 1];
    if (Math.hypot(...a) < 0.05 || Math.hypot(...b) < 0.05) return 0;
    const [ua, ub] = [unit(a), unit(b)];
    const cos = Math.max(-1, Math.min(1, ua[0] * ub[0] + ua[1] * ub[1] + ua[2] * ub[2]));
    return cos > 0.9999 ? 0 : radiusM * Math.tan(Math.acos(cos) / 2);
  });
  const problems: string[] = [];
  legs.forEach((leg, i) => {
    const need = (take[i - 1] ?? 0) + (take[i] ?? 0);
    const length = Math.hypot(...leg);
    if (need > 0 && length >= 0.05 && need >= 0.98 * length) {
      problems.push(`Leg ${i + 1} is ${length.toFixed(2)} m, but its elbow${take[i - 1] && take[i] ? "s take" : " takes"} ${need.toFixed(3)} m of it: make it at least ${(need / 0.98 + 0.005).toFixed(2)} m, or untick the long-radius elbows.`);
    }
  });
  return problems;
}

function horizontalStation(current: Vec3, next?: Vec3): boolean {
  if (!next || current[2] !== 0 || next[2] !== 0) return false;
  const direction = unit(next);
  return unit(current).reduce((sum, x, j) => sum + x * direction[j], 0) > 1 - 1e-10;
}

/** Number of direction changes, each of which gets an elbow. */
export function countElbows(legs: Vec3[]): number {
  let n = 0;
  for (let i = 0; i + 1 < legs.length; i++) {
    if (Math.hypot(...legs[i]) < 0.05 || Math.hypot(...legs[i + 1]) < 0.05) continue;
    const [ua, ub] = [unit(legs[i]), unit(legs[i + 1])];
    if (ua[0] * ub[0] + ua[1] * ub[1] + ua[2] * ub[2] < 0.9999) n += 1;
  }
  return n;
}

/**
 * A single line from a start point and a list of legs. Each direction change gets a long-radius
 * elbow (bend radius at the `to` node of the leg entering the corner). Hydraulically the start
 * is a reservoir at the design pressure and the end draws the design flow.
 */
export function buildNewLine(spec: NewLineSpec): PipingNetwork {
  for (const leg of spec.restLegs ?? []) {
    if (
      !Number.isInteger(leg) ||
      leg < 1 ||
      leg >= spec.legs.length ||
      !horizontalStation(spec.legs[leg - 1], spec.legs[leg])
    )
      throw Error("A rest needs a horizontal straight on both sides of its station.");
  }
  const pressurePa = spec.pressureBarG * 1e5;
  const nodes: PipingNode[] = [];
  const edges: PipingEdge[] = [];
  let point: Vec3 = [...spec.start];
  nodes.push({
    id: 1,
    name: "START",
    position: point,
    hydraulic: { kind: "reservoir", totalHeadM: point[2] + pressurePa / (spec.fluid.densityKgM3 * GRAVITY) },
    support: { kind: spec.startSupport },
  });
  const radiusM = longRadiusM(spec.dn);
  spec.legs.forEach((leg, i) => {
    point = [point[0] + leg[0], point[1] + leg[1], point[2] + leg[2]];
    const last = i === spec.legs.length - 1;
    const id = i + 2;
    nodes.push({
      id,
      name: last ? "END" : `N${id}`,
      position: point,
      hydraulic: { kind: "junction", demandM3S: last ? spec.flowM3H / 3600 : 0 },
      support: last
        ? { kind: spec.endSupport }
        : spec.restLegs?.includes(i + 1)
          ? { kind: "rest", friction: 0.3 }
          : { kind: "free" },
    });
    const next = spec.legs[i + 1];
    const turns = !!next && countElbows([leg, next]) > 0;
    const loss =
      spec.elbowLosses &&
      spec.elbows &&
      turns &&
      radiusM > 0 &&
      Math.abs(unit(leg).reduce((sum, v, j) => sum + v * unit(next)[j], 0)) < 1e-8;
    edges.push({
      ...(loss ? { hydraulicData: { fittings: [{ kind: "elbow90" as const, radiusRatio: 1.5 }] } } : {}),
      id: i + 1,
      name: `L-${i + 1}`,
      from: id - 1,
      to: id,
      material: spec.materialKey,
      kind: {
        kind: "pipe",
        dn: spec.dn,
        schedule: spec.schedule,
        roughnessM: 4.5e-5,
        minorLossK: 0,
        ...(spec.elbows && turns && radiusM > 0 ? { bendRadiusM: radiusM } : {}),
        ...(spec.insulationMm > 0
          ? {
              insulationThicknessM: spec.insulationMm / 1000,
              insulationDensityKgM3: spec.insulationDensityKgM3,
            }
          : {}),
      },
    });
  });
  return {
    version: spec.version,
    name: spec.name,
    installTemperatureC: spec.installTemperatureC,
    fluid: spec.fluid,
    materials: { [spec.materialKey]: spec.material },
    conditions: [{ id: "OPE1", name: "Operating", temperatureC: spec.temperatureC, pressurePa, cycles: 7000 }],
    nodes,
    edges,
    obstacles: [],
    ...(spec.corrosionMm > 0 ? { stressData: { corrosionAllowanceM: spec.corrosionMm / 1000 } } : {}),
  };
}

const field = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Isometric sketch of the legs, fitted to the box. */
function drawPreview(svg: SVGSVGElement, legs: Vec3[], startSupport: string, endSupport: string, rests:number[]): void {
  const c = Math.cos(Math.PI / 6);
  const s = Math.sin(Math.PI / 6);
  // Same handedness as the viewer's Iso preset: +X toward the viewer (right-down), +Y away (right-up).
  const project = ([x, y, z]: Vec3): [number, number] => [(x + y) * c, (x - y) * s - z];
  const points: Vec3[] = [[0, 0, 0]];
  for (const leg of legs) {
    if (!leg.every(Number.isFinite)) break;
    const p = points[points.length - 1];
    points.push([p[0] + leg[0], p[1] + leg[1], p[2] + leg[2]]);
  }
  const flat = points.map(project);
  const xs = flat.map((p) => p[0]);
  const ys = flat.map((p) => p[1]);
  const [w, h, pad] = [svg.clientWidth || 400, svg.clientHeight || 150, 18];
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1e-6);
  const k = Math.min((w - 2 * pad) / Math.max(Math.max(...xs) - Math.min(...xs), span * 0.2),
    (h - 2 * pad) / Math.max(Math.max(...ys) - Math.min(...ys), span * 0.2));
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
  const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
  const at = ([x, y]: [number, number]) => [w / 2 + (x - cx) * k, h / 2 + (y - cy) * k].map((v) => v.toFixed(1)).join(",");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  const axis = (v: Vec3, label: string) => {
    const [x, y] = project(v);
    const n = Math.hypot(x, y);
    const [ox, oy] = [18, h - 26];
    const tip = (len: number) => [(ox + (x / n) * len).toFixed(1), (oy + (y / n) * len).toFixed(1)];
    const [lx, ly] = tip(15);
    const [tx, ty] = tip(22);
    return `<line class="axis" x1="${ox}" y1="${oy}" x2="${lx}" y2="${ly}"/>`
      + `<text x="${tx}" y="${ty}" text-anchor="middle" dominant-baseline="middle">${label}</text>`;
  };

  const marker = (p: [number, number], support: string) => {
    const [x, y] = at(p).split(",").map(Number);
    return support === "anchor" ? `<rect class="anchor" x="${x - 4}" y="${y - 4}" width="8" height="8"/>` : `<circle class="pt" cx="${x}" cy="${y}" r="3"/>`;
  };
  svg.innerHTML = axis([1, 0, 0], "X") + axis([0, 1, 0], "Y") + axis([0, 0, 1], "Z")
    + `<polyline class="leg" points="${flat.map(at).join(" ")}"/>`
    + flat.slice(1, -1).map((p) => `<circle class="pt" cx="${at(p).split(",")[0]}" cy="${at(p).split(",")[1]}" r="2.5"/>`).join("")
    + rests.filter(i=>i<flat.length).map(i=>'<path fill="#007e76" transform="translate('+at(flat[i])+')" d="M0 0L-5 9H5Z"/>').join("")
    + marker(flat[0], startSupport) + (flat.length > 1 ? marker(flat[flat.length - 1], endSupport) : "");
}
const num = (id: string) => editNumber(field<HTMLInputElement>(id).value) ?? NaN;
const startPoint = (): Vec3 => [num("nm-x0"), num("nm-y0"), num("nm-z0")];
const startError = "Enter all three start coordinates in metres. Use 0 for a zero coordinate.";

function endPoint(start: Vec3, legs: Vec3[]): Vec3 {
  return legs.reduce<Vec3>((p, d) => [p[0] + d[0], p[1] + d[1], p[2] + d[2]], start);
}

let materials: { key: string; spec: MaterialSpec }[] | undefined;

export interface NewModelResult {
  network: PipingNetwork;
  placeSupports: boolean;
}

/** Opens the New model dialog; resolves with the built network, or undefined when cancelled. */
export async function openNewModelDialog(version: number): Promise<NewModelResult | undefined> {
  materials ??= await engine.materialCatalog();
  const { fluids } = await engine.hydraulicCatalogs();
  const dialog = field<HTMLDialogElement>("new-model-dialog");
  const error = field<HTMLElement>("nm-error");
  const legsBody = field<HTMLTableSectionElement>("nm-legs");
  field<HTMLSelectElement>("nm-material").replaceChildren(
    ...materials.map((m) => new Option(m.spec.name, m.key, false, m.key === "a106GrB")));
  field<HTMLSelectElement>("nm-dn").replaceChildren(...STANDARD_DNS.map((dn) => new Option(`DN${dn}`, String(dn), false, dn === 150)));
  field<HTMLSelectElement>("nm-schedule").replaceChildren(
    ...STANDARD_SCHEDULES.map((s) => new Option(`Sch ${s}`, s, false, s === "40")));
  field<HTMLSelectElement>("nm-fluid").replaceChildren(...fluids.map((f, i) => new Option(f.name, f.id, false, i === 0)));
  error.textContent = "";

  const form = field<HTMLFormElement>("nm-form");
  const automatic = field<HTMLInputElement>("nm-place-supports");
  const losses = field<HTMLInputElement>("nm-losses");
  // A temporary override by a manually placed rest or a straight corner
  // must not discard the user's choice when the option is enabled again.
  let autoChoice = automatic.checked, lossChoice = losses.checked;
  automatic.onchange = () => { autoChoice = automatic.checked; };
  losses.onchange = () => { lossChoice = losses.checked; };

  const makeRow = (leg: Vec3) => {
    const row = document.createElement("tr");
    row.innerHTML = `<td class="nm-leg-no"></td><td class="nm-leg-no"></td>${["x", "y", "z"].map((axis, k) =>
      `<td><input type="text" inputmode="decimal" data-axis="${axis}" value="${leg[k]}" aria-label="Δ${axis.toUpperCase()} (m)" /></td>`).join("")}
      <td><input type="checkbox" data-rest /></td><td><button type="button" class="icon-close" aria-label="Remove leg">×</button></td>`;
    row.querySelector("button")!.onclick = () => {
      discardPreviousRoute();
      row.remove();
      renumber();
    };
    return row;
  };
  const addLeg = (leg: Vec3 = [0, 0, 0], focus = false) => {
    discardPreviousRoute();
    const row = makeRow(leg);
    legsBody.append(row);
    renumber();
    if (focus) row.querySelector("input")?.select();
  };
  // Create replaces the working model and its history. Avoid implicit
  // submission while editing any text field, even outside the grid.
  form.onkeydown = (event) => {
    const input = event.target;
    if (event.key !== "Enter" || !(input instanceof HTMLInputElement) || event.isComposing) return;
    event.preventDefault();
    const axis = input.dataset.axis;
    if (!axis || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (editNumber(input.value) === undefined) {
      error.textContent = "Enter a number for Δ" + axis.toUpperCase() + " in metres.";
      input.select();
      return;
    }
    const row = input.closest("tr")!;
    let next = event.shiftKey ? row.previousElementSibling : row.nextElementSibling;
    if (!next && !event.shiftKey) {
      const problem = legError(readLegs().at(-1)!, legsBody.rows.length);
      if (problem) {
        error.textContent = problem;
        return;
      }
      addLeg();
      next = legsBody.lastElementChild;
    }
    next?.querySelector<HTMLInputElement>(`[data-axis="${axis}"]`)?.select();
  };
  const readLegs = (): Vec3[] => [...legsBody.rows].map((row) =>
    [...row.querySelectorAll<HTMLInputElement>("input[data-axis]")].map((input) => editNumber(input.value) ?? NaN) as Vec3);
  const restLegs = () =>
    [...legsBody.rows].flatMap((row, i) =>
      row.querySelector<HTMLInputElement>("[data-rest]")!.checked ? [i + 1] : [],
    );
  const renumber = () => {
    const legs = readLegs();
    for (const [i, row] of [...legsBody.rows].entries()) {
      row.cells[0].textContent = "N" + (i + 1);
      row.cells[1].textContent = "N" + (i + 2);
      row.querySelectorAll<HTMLInputElement>("[data-axis]").forEach((el, j) => {
        el.setAttribute("aria-invalid", String(!Number.isFinite(legs[i][j])));
      });
      const rest = row.querySelector<HTMLInputElement>("[data-rest]")!;
      rest.setAttribute("aria-label", "Rest after leg " + (i + 1));
      const current = legs[i],
        next = legs[i + 1];
      const straight = horizontalStation(current, next);
      rest.disabled = !straight && !rest.checked;
      rest.title = straight
        ? "Rest at this station, friction 0.30"
        : "Use an intermediate point on a horizontal straight.";
      rest.setAttribute("aria-invalid", String(!straight && rest.checked));
    }
    const rests = restLegs();
    automatic.disabled = rests.length > 0;
    automatic.checked = !automatic.disabled && autoChoice;
    losses.disabled = !field<HTMLInputElement>("nm-elbows").checked;
    losses.checked = !losses.disabled && lossChoice;
    const end = endPoint(startPoint(), legs);
    const complete = legs.length > 0 && end.every(Number.isFinite);
    field("nm-endpoint").title = complete ? positionText(end, true) : "";
    field("nm-endpoint").textContent = complete
      ? `End N${legs.length + 1} · ${positionText(end)}`
      : "Enter the start point and all three offsets per element.";
    const length = legs.reduce((sum, leg) => sum + (leg.every(Number.isFinite) ? Math.hypot(...leg) : 0), 0);
    const elbows = field<HTMLInputElement>("nm-elbows").checked ? countElbows(legs) : 0;
    field("nm-summary").textContent = !complete ? "Incomplete" :
      `${legs.length} leg${legs.length === 1 ? "" : "s"} · ${+length.toPrecision(10)} m · ${elbows} elbow${elbows === 1 ? "" : "s"}` +
      (rests.length ? " · " + rests.length + (rests.length === 1 ? " rest" : " rests") : "");
    drawPreview(
      field<SVGSVGElement & HTMLElement>("nm-preview"),
      legs,
      field<HTMLSelectElement>("nm-start-support").value,
      field<HTMLSelectElement>("nm-end-support").value,
      rests,
    );
  };
  field<HTMLSelectElement>("nm-start-support").onchange = () => renumber();
  field<HTMLSelectElement>("nm-end-support").onchange = () => renumber();
  const undo = field<HTMLButtonElement>("nm-undo-route");
  undo.hidden = true;
  undo.onclick = null;

  const discardPreviousRoute = () => {
    undo.hidden = true;
    undo.onclick = null;
  };
  function replaceRoute(legs: Vec3[], rests: number[]) {
    const previous = [...legsBody.rows];
    const manual = new Set(rests);
    legsBody.replaceChildren();
    legs.forEach((leg, i) => {
      const row = makeRow(leg);
      row.querySelector<HTMLInputElement>("[data-rest]")!.checked = manual.has(i + 1);
      legsBody.append(row);
    });
    renumber();
    error.textContent = "";
    undo.hidden = false;
    undo.onclick = () => {
      legsBody.replaceChildren(...previous);
      renumber();
      discardPreviousRoute();
      error.textContent = "";
      field<HTMLButtonElement>("nm-paste").focus();
    };
    field("nm-endpoint").focus();
  }
  function review(source: string | Vec3[], closeSketch?: () => void) {
    const start = startPoint();
    if (!start.every(Number.isFinite)) {
      error.textContent = startError;
      return;
    }
    const endSupport = field<HTMLSelectElement>("nm-end-support").value;
    reviewRoute({
      start, oldLegs: readLegs(), rests: restLegs(), automatic: autoChoice, endSupport,
      validate: problemsFor, canRest: horizontalStation,
      draw: (svg, legs, kept) => drawPreview(svg, legs, field<HTMLSelectElement>("nm-start-support").value, endSupport, kept),
      commit: (legs, kept) => {
        closeSketch?.();
        replaceRoute(legs, kept);
      },
    }, source);
  }
  field<HTMLButtonElement>("nm-paste").onclick = () => review("");
  legsBody.onpaste = event => {
    const text = event.clipboardData?.getData("text/plain");
    if (!text || !/[\t\r\n]/.test(text.replace(/(?:\r\n|\n|\r)$/, ""))) return;
    event.preventDefault();
    review(text);
  };
  legsBody.replaceChildren();
  for (const leg of [[6, 0, 0], [0, 0, 3], [0, 5, 0]] as Vec3[]) addLeg(leg);
  form.oninput = () => { error.textContent = ""; };
  legsBody.oninput = () => {
    discardPreviousRoute();
    renumber();
  };
  for (const id of ["nm-x0", "nm-y0", "nm-z0"]) field<HTMLInputElement>(id).oninput = renumber;
  field<HTMLInputElement>("nm-elbows").onchange = renumber;
  field<HTMLButtonElement>("nm-add-leg").onclick = () => addLeg([0, 0, 0], true);
  function problemsFor(legs: Vec3[]) {
    const problems = validateLegs(legs);
    if (!problems.length && field<HTMLInputElement>("nm-elbows").checked)
      problems.push(...elbowRoomProblems(legs, longRadiusM(Number(field<HTMLSelectElement>("nm-dn").value))));
    return problems;
  }
  field<HTMLButtonElement>("nm-sketch").onclick = () => {
    const start = startPoint();
    if (!start.every(Number.isFinite)) {
      error.textContent = startError;
      return;
    }
    const label =
      "DN " +
      field<HTMLSelectElement>("nm-dn").value +
      " · Sch " +
      field<HTMLSelectElement>("nm-schedule").value;
    sketchNewLine(start, label, problemsFor, (legs, close) => {
      if (restLegs().length) review(legs, close);
      else {
        close();
        replaceRoute(legs, []);
      }
    });
  };
  field<HTMLButtonElement>("nm-cancel").onclick = () => dialog.close();
  return new Promise((resolve) => {
    let result: NewModelResult | undefined;
    dialog.addEventListener("close", () => {
      automatic.checked = autoChoice;
      losses.checked = lossChoice;
      resolve(result);
    }, { once: true });
    form.onsubmit = async (event) => {
      event.preventDefault();
      error.textContent = "";
      const legs = readLegs();
      const problems = problemsFor(legs);
      const start = startPoint();
      if (!start.every(Number.isFinite)) problems.push(startError);
      else if (!problems.length && !endPoint(start, legs).every(Number.isFinite))
        problems.push("The coordinates exceed the numeric range.");
      if(legsBody.querySelector('[data-rest][aria-invalid=true]')) problems.push("Clear the marked rest or restore a horizontal straight on both sides.");
      const temperatureC = num("nm-temp");
      const pressureBarG = num("nm-press");
      const installTemperatureC = num("nm-install");
      const flowM3H = num("nm-flow");
      const insulationMm = num("nm-ins");
      const corrosionMm = num("nm-corrosion");
      if (![temperatureC, pressureBarG, installTemperatureC, flowM3H].every(Number.isFinite)) {
        problems.push("Enter the design temperature, pressure, installation temperature and flow.");
      } else if (pressureBarG < 0 || flowM3H < 0) {
        problems.push("Pressure and flow cannot be negative.");
      }
      if (!Number.isFinite(insulationMm) || insulationMm < 0) problems.push("Enter an insulation thickness of 0 mm or more.");
      if (!Number.isFinite(corrosionMm) || corrosionMm < 0) problems.push("Enter a corrosion allowance of 0 mm or more.");
      if (problems.length) {
        error.textContent = problems.join(" ");
        return;
      }
      const entry = fluids.find((f) => f.id === field<HTMLSelectElement>("nm-fluid").value) ?? fluids[0];
      const material = materials!.find((m) => m.key === field<HTMLSelectElement>("nm-material").value) ?? materials![0];
      try {
        const model = entry.model as FluidModel | null;
        let fluid: Fluid;
        if (model) {
          const evaluation = await engine.evaluateFluid(model, temperatureC, pressureBarG * 1e5 + 101_325);
          fluid = { name: entry.name, ...evaluation.properties, propertyModel: model };
        } else {
          throw new Error(`${entry.name} has no property model.`);
        }
        result = {
          network: buildNewLine({
            name: field<HTMLInputElement>("nm-name").value.trim() || "New line",
            materialKey: material.key,
            material: material.spec,
            dn: Number(field<HTMLSelectElement>("nm-dn").value),
            schedule: field<HTMLSelectElement>("nm-schedule").value,
            insulationMm,
            insulationDensityKgM3: 128,
            corrosionMm,
            fluid,
            temperatureC,
            pressureBarG,
            installTemperatureC,
            flowM3H,
            start,
            startSupport: field<HTMLSelectElement>("nm-start-support").value as EndSupport,
            endSupport: field<HTMLSelectElement>("nm-end-support").value as EndSupport,
            legs,
            elbows: field<HTMLInputElement>("nm-elbows").checked,
            restLegs: restLegs(),
            elbowLosses: field<HTMLInputElement>("nm-losses").checked,
            version,
          }),
          placeSupports: field<HTMLInputElement>("nm-place-supports").checked,
        };
        dialog.close();
      } catch (err) {
        error.textContent = err instanceof Error ? err.message : String(err);
      }
    };
    dialog.showModal();
    renumber();
    field<HTMLInputElement>("nm-name").select();
  });
}
