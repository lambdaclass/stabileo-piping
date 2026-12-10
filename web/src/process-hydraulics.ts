import { engine } from "./engine.ts";
import type {
  EdgeHydraulicData, Fluid, FluidModel, HydraulicCatalogs, PipingEdge, TabulatedPumpCurve,
} from "./types.ts";

let catalog: HydraulicCatalogs | undefined;

async function catalogs(): Promise<HydraulicCatalogs> {
  catalog ??= await engine.hydraulicCatalogs();
  return catalog;
}

function field<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function numeric(id: string): number {
  return field<HTMLInputElement>(id).valueAsNumber;
}

function optionalNumber(id: string): number | undefined {
  const value = numeric(id);
  return Number.isFinite(value) ? value : undefined;
}

function optionList(select: HTMLSelectElement, options: readonly (readonly [string, string])[], selected: string) {
  select.replaceChildren(...options.map(([value, label]) => new Option(label, value, false, value === selected)));
}

function records(id: string, columns: number): number[][] {
  const rows = field<HTMLTextAreaElement>(id).value.trim().split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => line.trim().split(/[\s,]+/).map(Number));
  if (!rows.length || rows.some((row) => row.length !== columns || row.some((x) => !Number.isFinite(x)))) {
    throw new Error(`Enter ${columns} numbers per line, separated by spaces or commas.`);
  }
  return rows;
}

function openEditor<T>(
  title: string, html: string, configure: () => void, save: () => Promise<T> | T,
): Promise<T | undefined> {
  const dialog = field<HTMLDialogElement>("process-hydraulics-dialog");
  const form = field<HTMLFormElement>("process-hydraulics-form");
  const error = field<HTMLElement>("process-hydraulics-error");
  const submit = field<HTMLButtonElement>("process-hydraulics-save");
  field("process-hydraulics-title").textContent = title;
  field("process-hydraulics-body").innerHTML = html;
  error.textContent = "";
  submit.disabled = false;
  configure();
  field<HTMLButtonElement>("process-hydraulics-cancel").onclick = () => dialog.close();
  return new Promise((resolve) => {
    let result: T | undefined;
    dialog.addEventListener("close", () => {
      form.onsubmit = null;
      resolve(result);
    }, { once: true });
    form.onsubmit = async (event) => {
      event.preventDefault();
      submit.disabled = true;
      error.textContent = "";
      try {
        const value = await save();
        if (!dialog.open) return;
        result = value;
        dialog.close();
      } catch (err) {
        error.textContent = err instanceof Error ? err.message : String(err);
      } finally {
        submit.disabled = false;
      }
    };
    dialog.showModal();
  });
}

interface FluidEdit {
  fluid: Fluid;
  temperatureC: number;
  pressureBarGauge: number;
  warnings: string[];
}

export async function editFluid(fluid: Fluid, temperatureC: number, pressureBarGauge: number): Promise<FluidEdit | undefined> {
  const { fluids } = await catalogs();
  const previous = fluid.propertyModel;
  return openEditor("Hydraulic fluid", `
    <label class="field"><span>Fluid model</span><select id="ph-fluid-model"></select></label>
    <div class="form-grid-2" id="ph-fluid-state">
      <label class="field"><span>Primary operating temperature (°C)</span><input id="ph-fluid-t" type="number" step="any" value="${temperatureC}" /></label>
      <label class="field"><span>Primary operating pressure (bar g)</span><input id="ph-fluid-p" type="number" step="any" min="0" value="${pressureBarGauge}" /></label>
    </div>
    <div class="form-grid-2" id="ph-fluid-constants">
      <label class="field"><span>Name</span><input id="ph-fluid-name" /></label>
      <label class="field"><span>Density (kg/m³)</span><input id="ph-fluid-rho" type="number" step="any" value="${fluid.densityKgM3}" /></label>
      <label class="field"><span>Dynamic viscosity (Pa·s)</span><input id="ph-fluid-mu" type="number" step="any" value="${fluid.dynamicViscosityPaS}" /></label>
      <label class="field"><span>Vapour pressure (Pa abs)</span><input id="ph-fluid-pv" type="number" step="any" value="${fluid.vaporPressurePa}" /></label>
      <label class="field"><span>Specific heat (J/kg·K)</span><input id="ph-fluid-cp" type="number" step="any" value="${fluid.specificHeatJKgK ?? ""}" /></label>
    </div>
    <label class="field" id="ph-salinity-row"><span>Salinity (g/kg)</span><input id="ph-salinity" type="number" step="any" value="${previous?.kind === "seawater" ? previous.salinityGKg : 35}" /></label>
    <div id="ph-crude-rows">
      <label class="field"><span>Oil gravity (°API)</span><input id="ph-api" type="number" step="any" value="${previous?.kind === "deadCrudeOil" ? previous.apiGravity : 30}" /></label>
      <label class="field"><span>Sample vapour pressures · T (°C), P (Pa abs)</span>
        <textarea id="ph-vapour" rows="4" placeholder="One measurement per line"></textarea>
      </label>
    </div>
    <label class="field" id="ph-fluid-rows"><span>Fluid table · T (°C), density (kg/m³), viscosity (Pa·s), vapour pressure (Pa abs), cp (J/kg·K)</span>
      <textarea id="ph-fluid-table" rows="5" placeholder="One sample per line, sorted by temperature"></textarea>
    </label>`, () => {
    const select = field<HTMLSelectElement>("ph-fluid-model");
    optionList(select, [["constant", "Constant properties"], ...fluids.map((f) => [f.id, f.name] as const)], previous?.kind ?? "constant");
    field<HTMLInputElement>("ph-fluid-name").value = fluid.name;
    if (previous?.kind === "table") {
      field<HTMLTextAreaElement>("ph-fluid-table").value = previous.points.map(
        (r) => [r.temperatureC, r.densityKgM3, r.dynamicViscosityPaS, r.vaporPressurePa, r.specificHeatJKgK].join(", "),
      ).join("\n");
    }
    if (previous?.kind === "deadCrudeOil") {
      field<HTMLTextAreaElement>("ph-vapour").value = previous.vaporPressure.map(
        (r) => [r.temperatureC, r.vaporPressurePa].join(", "),
      ).join("\n");
    }
    const show = () => {
      field("ph-fluid-state").hidden = select.value === "constant";
      field("ph-fluid-constants").hidden = select.value !== "constant";
      field("ph-salinity-row").hidden = select.value !== "seawater";
      field("ph-crude-rows").hidden = select.value !== "deadCrudeOil";
      field("ph-fluid-rows").hidden = select.value !== "table";
    };
    select.addEventListener("change", () => {
      const entry = fluids.find((f) => f.id === select.value);
      if (entry) field<HTMLInputElement>("ph-fluid-t").valueAsNumber = entry.temperatureC;
      show();
    });
    show();
  }, async () => {
    const selection = field<HTMLSelectElement>("ph-fluid-model").value;
    if (selection === "constant") {
      const densityKgM3 = numeric("ph-fluid-rho");
      const dynamicViscosityPaS = numeric("ph-fluid-mu");
      const vaporPressurePa = numeric("ph-fluid-pv");
      const specificHeatJKgK = optionalNumber("ph-fluid-cp");
      if (!(densityKgM3 > 0 && dynamicViscosityPaS > 0 && vaporPressurePa >= 0
          && (specificHeatJKgK === undefined || specificHeatJKgK > 0))) {
        throw new Error("Enter positive density and viscosity, nonnegative vapour pressure and optional positive specific heat.");
      }
      const name = field<HTMLInputElement>("ph-fluid-name").value.trim() || "Constant liquid";
      return { fluid: { name, densityKgM3, dynamicViscosityPaS, vaporPressurePa, specificHeatJKgK },
        temperatureC, pressureBarGauge, warnings: [] };
    }
    const entry = fluids.find((f) => f.id === selection);
    if (!entry) throw new Error("Select a liquid model.");
    const t = numeric("ph-fluid-t");
    const p = numeric("ph-fluid-p");
    if (!Number.isFinite(t) || !(p >= 0)) throw new Error("Enter the primary operating temperature and pressure.");
    let model: FluidModel | null = entry.model;
    if (selection === "seawater") {
      const salinityGKg = numeric("ph-salinity");
      if (!Number.isFinite(salinityGKg)) throw new Error("Enter salinity in g/kg.");
      model = { kind: "seawater", salinityGKg };
    } else if (selection === "deadCrudeOil") {
      const apiGravity = numeric("ph-api");
      if (!Number.isFinite(apiGravity)) throw new Error("Enter the stock-tank oil gravity in °API.");
      model = { kind: "deadCrudeOil", apiGravity, vaporPressure: records("ph-vapour", 2).map(
        ([temperatureC, vaporPressurePa]) => ({ temperatureC, vaporPressurePa }),
      ) };
    } else if (selection === "table") {
      model = { kind: "table", points: records("ph-fluid-table", 5).map(
        ([temperatureC, densityKgM3, dynamicViscosityPaS, vaporPressurePa, specificHeatJKgK]) => ({
          temperatureC, densityKgM3, dynamicViscosityPaS, vaporPressurePa, specificHeatJKgK,
        }),
      ) };
    }
    if (!model) throw new Error("Select a liquid model.");
    const { properties, warnings } = await engine.evaluateFluid(model, t, p * 1e5 + 101325);
    return { fluid: { name: entry.name, ...properties, propertyModel: model }, temperatureC: t, pressureBarGauge: p, warnings };
  });
}

function pumpFields(): string {
  return `<label class="field"><span>Pump curve</span><select id="ph-pump-model"></select></label>
    <div id="ph-pump-inputs">
      <div class="form-grid-3">
        <label class="field"><span>Speed ratio</span><input id="ph-pump-n" type="number" step="any" /></label>
        <label class="field"><span>Impeller diameter ratio</span><input id="ph-pump-d" type="number" step="any" max="1" /></label>
        <label class="field"><span>NPSHr factor (optional)</span><input id="ph-pump-npsh" type="number" step="any" /></label>
      </div>
      <label class="field"><span>Curve points · Q (m³/h), head (m), efficiency (%), NPSHr (m)</span>
        <textarea id="ph-pump-points" rows="6" placeholder="Start at zero flow and enter one point per line"></textarea>
      </label>
      <p class="empty-hint">With a speed or diameter change, enter a measured NPSHr factor to report the margin.</p>
    </div>`;
}

function setPumpCurve(curve: TabulatedPumpCurve | undefined) {
  field<HTMLInputElement>("ph-pump-n").value = String(curve?.speedRatio ?? 1);
  field<HTMLInputElement>("ph-pump-d").value = String(curve?.impellerDiameterRatio ?? 1);
  field<HTMLInputElement>("ph-pump-npsh").value = String(curve?.npshRequiredFactor ?? "");
  field<HTMLTextAreaElement>("ph-pump-points").value = (curve?.points ?? []).map(
    (r) => [Number((r.flowM3S * 3600).toPrecision(12)), r.headM, Number((r.efficiency * 100).toPrecision(12)), r.npshRequiredM].join(", "),
  ).join("\n");
}

function readPumpCurve(): TabulatedPumpCurve | undefined {
  if (field<HTMLSelectElement>("ph-pump-model").value === "parabolic") return undefined;
  const points = records("ph-pump-points", 4).map(([q, headM, eta, npshRequiredM]) => ({
    flowM3S: q / 3600, headM, efficiency: eta / 100, npshRequiredM,
  }));
  const speedRatio = numeric("ph-pump-n");
  const impellerDiameterRatio = numeric("ph-pump-d");
  const npshRequiredFactor = optionalNumber("ph-pump-npsh");
  if (points.length < 2 || points[0].flowM3S !== 0 || points[0].headM <= 0
      || points.some((p, i) => p.headM < 0 || p.npshRequiredM < 0 || p.efficiency < 0 || p.efficiency > 1
        || (i > 0 && (p.flowM3S <= points[i - 1].flowM3S || p.headM >= points[i - 1].headM)))
      || !points.slice(1).some((p) => p.headM > 0 && p.efficiency > 0)) {
    throw new Error("Enter increasing flow from zero, decreasing nonnegative head, efficiency from 0 to 100%, and nonnegative NPSHr.");
  }
  if (!(speedRatio > 0 && impellerDiameterRatio > 0 && impellerDiameterRatio <= 1)
      || (npshRequiredFactor !== undefined && npshRequiredFactor <= 0)) {
    throw new Error("Speed and NPSHr factor must be positive. The impeller diameter ratio must be between 0 and 1.");
  }
  return { points, speedRatio, impellerDiameterRatio, npshRequiredFactor };
}

export async function editEdgeHydraulics(edge: PipingEdge): Promise<EdgeHydraulicData | undefined> {
  const presets = await catalogs();
  const data = edge.hydraulicData ?? {};
  const fittings = [...(data.fittings ?? [])];
  const isPump = edge.kind.kind === "pump";
  return openEditor(`Hydraulics · E${edge.id}`, `
    <div class="form-grid-2">
      <label class="field"><span>Bulk liquid temperature (°C)</span><input id="ph-edge-t" type="number" step="any" placeholder="Use operating condition" value="${data.temperatureC ?? ""}" /></label>
      <label class="field"><span>Liquid property pressure (bar abs)</span><input id="ph-edge-p" type="number" step="any" min="0" placeholder="Use operating condition" value="${data.pressureAbsPa === undefined ? "" : data.pressureAbsPa / 1e5}" /></label>
    </div>
    <label class="field"><span>Fitting</span><select id="ph-fitting-model"></select></label>
    <label class="field" id="ph-fitting-radius"><span>Elbow R/D</span><input id="ph-fitting-rd" type="number" min="1" max="1.5" step="any" /></label>
    <div class="form-grid-3" id="ph-transition">
      <label class="field"><span>From bore (mm)</span><input id="ph-transition-from" type="number" step="any" /></label>
      <label class="field"><span>To bore (mm)</span><input id="ph-transition-to" type="number" step="any" /></label>
      <label class="field"><span>Included angle (°)</span><input id="ph-transition-angle" type="number" step="any" placeholder="Abrupt" /></label>
    </div>
    <div class="row-actions"><button class="btn btn-xs" id="ph-add-fitting" type="button">Add fitting</button></div>
    <ul class="process-fitting-list" id="ph-fittings"></ul>
    ${isPump ? pumpFields() : ""}`, () => {
    const fitting = field<HTMLSelectElement>("ph-fitting-model");
    optionList(fitting, presets.fittings.map(({ name }, i) => [String(i), name]), "0");
    const updateFittingFields = () => {
      const preset = presets.fittings[Number(fitting.value)].fitting;
      field("ph-transition").hidden = preset.kind !== "transition";
      field("ph-fitting-radius").hidden = !("radiusRatio" in preset);
      if (preset.kind === "transition") {
        field<HTMLInputElement>("ph-transition-from").valueAsNumber = preset.fromDiameterM * 1e3;
        field<HTMLInputElement>("ph-transition-to").valueAsNumber = preset.toDiameterM * 1e3;
        field<HTMLInputElement>("ph-transition-angle").value = String(preset.includedAngleDeg ?? "");
      } else if ("radiusRatio" in preset) {
        field<HTMLInputElement>("ph-fitting-rd").valueAsNumber = preset.radiusRatio;
      }
    };
    const renderFittings = () => {
      const list = field("ph-fittings");
      list.replaceChildren(...fittings.map((f, i) => {
        const li = document.createElement("li");
        const name = presets.fittings.find((p) => p.fitting.kind === f.kind)?.name ?? f.kind;
        const description = f.kind === "transition"
          ? `${f.fromDiameterM * 1e3} → ${f.toDiameterM * 1e3} mm · ${f.includedAngleDeg === undefined ? "abrupt" : `${f.includedAngleDeg}°`}`
          : "radiusRatio" in f ? `${f.kind === "elbow90" ? "90" : "45"}° elbow · R/D ${f.radiusRatio}` : name;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "btn btn-xs";
        remove.textContent = "Remove";
        remove.setAttribute("aria-label", `Remove ${description}`);
        remove.addEventListener("click", () => { fittings.splice(i, 1); renderFittings(); });
        li.append(description, remove);
        return li;
      }));
    };
    fitting.addEventListener("change", updateFittingFields);
    field("ph-add-fitting").addEventListener("click", () => {
      const err = field("process-hydraulics-error");
      err.textContent = "";
      const preset = presets.fittings[Number(fitting.value)].fitting;
      if (preset.kind === "transition") {
        const fromDiameterM = numeric("ph-transition-from") / 1e3;
        const toDiameterM = numeric("ph-transition-to") / 1e3;
        const includedAngleDeg = optionalNumber("ph-transition-angle");
        if (!(fromDiameterM > 0 && toDiameterM > 0) || (includedAngleDeg !== undefined
            && !(includedAngleDeg > 0 && includedAngleDeg <= 180))) {
          err.textContent = "Enter positive bores and an optional included angle between 0 and 180 degrees.";
          return;
        }
        fittings.push({ ...preset, fromDiameterM, toDiameterM, includedAngleDeg });
      } else if ("radiusRatio" in preset) {
        const radiusRatio = numeric("ph-fitting-rd");
        if (!(radiusRatio >= 1 && radiusRatio <= 1.5)) {
          err.textContent = "Elbow R/D must be between 1 and 1.5.";
          return;
        }
        fittings.push({ ...preset, radiusRatio });
      } else {
        fittings.push(preset);
      }
      renderFittings();
    });
    updateFittingFields();
    renderFittings();
    if (isPump) {
      const select = field<HTMLSelectElement>("ph-pump-model");
      optionList(select, [
        ["parabolic", "Parabolic curve"], ["custom", "Enter curve points"],
        ...presets.pumps.map((p) => [p.id, p.name] as const),
      ], data.pumpCurve ? "custom" : "parabolic");
      setPumpCurve(data.pumpCurve);
      const show = () => { field("ph-pump-inputs").hidden = select.value === "parabolic"; };
      select.addEventListener("change", () => {
        const preset = presets.pumps.find((p) => p.id === select.value);
        if (preset) setPumpCurve(preset.curve);
        show();
      });
      show();
    }
  }, () => {
    const p = optionalNumber("ph-edge-p");
    if (p !== undefined && p <= 0) throw new Error("Enter a positive absolute pressure.");
    return {
      temperatureC: optionalNumber("ph-edge-t"), pressureAbsPa: p === undefined ? undefined : p * 1e5,
      fittings, pumpCurve: isPump ? readPumpCurve() : undefined,
    };
  });
}
