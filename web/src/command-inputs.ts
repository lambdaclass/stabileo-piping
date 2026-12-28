import type { CommandRequest, NetworkCommand } from "./engine.ts";
import type { PipingEdge, PipingNetwork, Vec3 } from "./types.ts";
import { getPipeOdM } from "./viewer3d.ts";

type Choice = readonly [value: string, label: string];

const HORIZONTAL_DIRECTIONS: Choice[] = [["+X", "+X"], ["-X", "−X"], ["+Y", "+Y"], ["-Y", "−Y"]];
const DIRECTIONS: Choice[] = [...HORIZONTAL_DIRECTIONS, ["+Z", "+Z"], ["-Z", "−Z"]];

function directionVector(direction: string): Vec3 {
  const axis = direction.at(-1);
  const sign = direction.startsWith("-") ? -1 : 1;
  return [axis === "X" ? sign : 0, axis === "Y" ? sign : 0, axis === "Z" ? sign : 0];
}

function loopSide(network: PipingNetwork, edge: PipingEdge, direction: string): Vec3 {
  const from = network.nodes.find((node) => node.id === edge.from)!.position;
  const to = network.nodes.find((node) => node.id === edge.to)!.position;
  const axis = to.map((value, i) => value - from[i]);
  const length = Math.hypot(...axis);
  if (length <= 1e-6) throw new Error("Choose a pipe with nonzero length.");
  const unit = axis.map((value) => value / length);
  let side = directionVector(direction);
  if (direction === "auto") {
    const leastAligned = [1, 0, 2].reduce((a, b) => Math.abs(unit[a]) <= Math.abs(unit[b]) ? a : b);
    side = directionVector(["+X", "+Y", "+Z"][leastAligned]);
  }
  const dot = side.reduce((total, value, i) => total + value * unit[i], 0);
  if (Math.abs(dot) > 0.999999) throw new Error("Choose a projection direction across the pipe axis.");
  return [side[0] - dot * unit[0], side[1] - dot * unit[1], side[2] - dot * unit[2]];
}

export function commandInputs(
  command: NetworkCommand,
  network: PipingNetwork,
  form: HTMLFormElement,
  selectedEdgeId?: number,
  selectedNodeId?: number,
  template = false,
): () => CommandRequest {
  const fields = document.createElement("div");
  fields.className = "command-input-fields";
  const add = (label: string, control: HTMLElement, wide = false, container = fields) => {
    const wrapper = document.createElement("label");
    wrapper.className = wide ? "field wide-field" : "field";
    const caption = document.createElement("span");
    caption.textContent = label;
    wrapper.append(caption, control);
    container.append(wrapper);
    if (!fields.parentElement) form.prepend(fields);
  };
  const note = (text: string) => {
    const paragraph = document.createElement("p");
    paragraph.className = "empty-hint result-summary";
    paragraph.textContent = text;
    form.append(paragraph);
  };
  const number = (label: string, value: number | undefined, min?: number, step = "any", container = fields) => {
    const input = document.createElement("input");
    input.type = "number";
    if (value !== undefined) input.value = String(value);
    if (min !== undefined) input.min = String(min);
    input.step = step;
    input.required = true;
    add(label, input, false, container);
    return input;
  };
  const select = (label: string, options: Choice[], initial?: string) => {
    const input = document.createElement("select");
    for (const [value, text] of options) input.add(new Option(text, value));
    if (initial !== undefined && options.some(([value]) => value === initial)) input.value = initial;
    add(label, input);
    return input;
  };
  const pipeSelect = () => {
    const pipes = network.edges.filter((edge) => edge.kind.kind === "pipe");
    const input = select("Pipe segment", pipes.map((edge) => [String(edge.id), edge.name ? `${edge.name} (#${edge.id})` : `Edge #${edge.id}`]), String(selectedEdgeId));
    return () => {
      const edge = pipes.find((candidate) => candidate.id === Number(input.value));
      if (!edge) throw new Error("Add a pipe segment to the network first.");
      return edge;
    };
  };
  const cirsocSite = (minimumZone: number) => {
    const zone = select("Seismic zone", [0, 1, 2, 3, 4].filter((z) => z >= minimumZone)
      .map((z) => [String(z), String(z)]), "4");
    const soil = select("Soil class", ["SA", "SB", "SC", "SD", "SE"].map((s) => [s, s]), "SC");
    return () => ({ zone: Number(zone.value), soil: soil.value });
  };

  switch (command) {
    case "generateBom":
    case "exportPcf":
    case "exportCii":
    case "auditStress":
    case "screenFlexibilityEq16":
      return () => ({ command });
    case "renderIsometricSvg": {
      const colors = select("Color by", [["model", "Model"], ["stress", "B31.3 stress ratio"]]);
      return () => ({ command, includeStressRatios: colors.value === "stress" });
    }
    case "analyzeMultiphase": {
      const pipes = network.edges.filter((edge) => edge.kind.kind === "pipe");
      const start = pipes.find((edge) => edge.id === selectedEdgeId) ?? pipes[0];
      const path = document.createElement("input");
      path.type = "text";
      path.value = start ? String(start.id) : "";
      path.placeholder = "e.g. 13, 14, 15";
      add("Pipe edges in flow order (ids)", path, true);
      const liquid = number("Liquid mass flow (kg/s)", 10, 0);
      const gas = number("Gas (air) mass flow (kg/s)", 0.05, 0);
      const inlet = number("Inlet pressure (bar a)", 6, 0.01);
      const model = select("Model", [["beggsBrill", "Beggs & Brill + Payne"], ["homogeneous", "Homogeneous (no slip)"]]);
      note("Liquid properties come from the network fluid; the gas is air as an ideal gas at 20 °C (Z = 1). Fittings are not included.");
      return () => {
        const ids = path.value.split(/[\s,;]+/).filter(Boolean).map(Number);
        if (!ids.length || ids.some((id) => !Number.isInteger(id))) throw new Error("List the pipe edge ids of the path, in flow order.");
        return {
          command,
          path: ids,
          inletPressurePa: inlet.valueAsNumber * 1e5,
          rates: { kind: "mass", liquidKgS: liquid.valueAsNumber, gasKgS: gas.valueAsNumber },
          fluid: {
            liquidDensityKgM3: network.fluid.densityKgM3,
            liquidViscosityPaS: network.fluid.dynamicViscosityPaS,
            surfaceTensionNM: 0.072,
            gasViscosityPaS: 1.8e-5,
            gasDensity: { kind: "idealGas", molarMassKgMol: 0.02897, compressibilityFactor: 1, temperatureK: 293.15 },
          },
          options: { model: model.value },
        };
      };
    }
    case "solveModal": {
      const modes = number("Number of modes", 12, 1, "1");
      return () => ({ command, options: { numModes: modes.valueAsNumber } });
    }
    case "solveWindAsce7": {
      const speed = number("Basic wind speed (m/s)", 45, 0);
      const exposure = select("Exposure", [["B", "B · Urban / suburban"], ["C", "C · Open terrain"], ["D", "D · Unobstructed coast"]], "C");
      const direction = select("Wind direction", HORIZONTAL_DIRECTIONS, "+Y");
      return () => ({ command, spec: { speedMS: speed.valueAsNumber, exposure: exposure.value, direction: direction.value } });
    }
    case "solveSeismicAsce7": {
      const acceleration = number("Short-period acceleration Sᴅs (g)", 1, 0);
      const height = number("Roof height above base (m)", 15, 0.01);
      const direction = select("Excitation direction", HORIZONTAL_DIRECTIONS);
      note("Uses ASCE 7-16 engine defaults for component factors and a base elevation of 0 m.");
      return () => {
        const [x, y] = directionVector(direction.value);
        return { command, spec: { sds: acceleration.valueAsNumber, roofHeightM: height.valueAsNumber }, directionXy: [x, y] };
      };
    }
    case "solveCirsocSeismic": {
      const site = cirsocSite(0);
      const group = select("Host structure group", [["Ao", "Ao"], ["A", "A"], ["B", "B"]], "B");
      const height = number("Host structure height (m)", 15, 0.01);
      const base = number("Reference level Z (m)", 0);
      const direction = select("Excitation direction", HORIZONTAL_DIRECTIONS);
      const importance = select("Component importance", [["normal", "Normal"], ["high", "High"]]);
      const vertical = select("Vertical action", [["none", "None"], ["permanentUp", "Permanent weight · up"],
        ["permanentDown", "Permanent weight · down"], ["sensitiveUp", "Sensitive component · up"],
        ["sensitiveDown", "Sensitive component · down"]]);
      return () => {
        const [x, y] = directionVector(direction.value);
        return { command, directionXy: [x, y], spec: {
          site: site(), group: group.value, structureHeightM: height.valueAsNumber, referenceZM: base.valueAsNumber,
          highImportance: importance.value === "high", vertical: vertical.value,
        } };
      };
    }
    case "solveCirsocWind": {
      const source = select("Basic wind speed", [["speed", "Enter speed"], ["city", "Use city table"]]);
      const speed = number("Site speed (m/s)", 45, 0.01);
      const city = document.createElement("input");
      city.type = "text";
      city.placeholder = "Comodoro Rivadavia";
      add("City in Figure 1.5-1D", city);
      const syncSource = () => {
        const useCity = source.value === "city";
        speed.disabled = useCity;
        city.disabled = !useCity;
        city.required = useCity;
      };
      source.addEventListener("change", syncSource);
      syncSource();
      const risk = select("Risk category", ["I", "II", "III", "IV"].map((category) => [category, category]), "II");
      const exposure = select("Exposure", [["B", "B · Urban / suburban"], ["C", "C · Open terrain"],
        ["D", "D · Unobstructed coast"]], "C");
      const direction = select("Wind direction", HORIZONTAL_DIRECTIONS, "+Y");
      const ground = number("Ground level Z (m)", 0);
      const surface = select("Exposed pipe surface", [["smooth", "Smooth"], ["moderatelyRough", "Moderately rough"]]);
      note("Uses the rigid-member gust factor of 0.85 and each pipe edge as an exposed member. The span must be at least eight exposed diameters.");
      return () => ({ command, spec: {
        ...(source.value === "city" ? { city: city.value.trim() } : { speedMS: speed.valueAsNumber }),
        riskCategory: risk.value, exposure: exposure.value, direction: direction.value,
        groundZM: ground.valueAsNumber, surface: surface.value,
      } });
    }
    case "solveCirsocResponseSpectrum": {
      const modes = number("Number of modes", 12, 1, "1");
      const site = cirsocSite(1);
      const direction = select("Ground excitation direction", HORIZONTAL_DIRECTIONS);
      const rule = select("Combination", [["cqc", "CQC"], ["srss", "SRSS"]]);
      const occasional = document.createElement("input");
      occasional.type = "checkbox";
      add("Check B31.3 occasional stress (S_L + S_occ)", occasional);
      const k = number("Occasional allowable factor k", 1.33, 1, "0.01");
      note("The occasional check uses the first operating condition and has no missing-mass term.");
      return () => {
        const [x, y] = directionVector(direction.value);
        return { command, modalOptions: { numModes: modes.valueAsNumber }, site: site(), directionXy: [x, y], combinationRule: rule.value,
          ...(occasional.checked ? { occasionalCheck: true, kFactor: Number.isFinite(k.valueAsNumber) ? k.valueAsNumber : 1.33 } : {}) };
      };
    }
    case "solveSlugOccasional": {
      const speed = number("Slug speed (m/s)", 3, 0);
      const factor = number("Dynamic load factor", 2, 0);
      note("Uses the network fluid density and follows each pipe’s from-to direction.");
      return () => ({ command, spec: { velocity: { mode: "uniform", velocity_m_s: speed.valueAsNumber }, dlf: factor.valueAsNumber } });
    }
    case "solveResponseSpectrum": {
      const modes = number("Number of modes", 12, 1, "1");
      const direction = select("Excitation direction", DIRECTIONS);
      const rule = select("Combination", [["cqc", "CQC"], ["srss", "SRSS"]]);
      const curve = document.createElement("textarea");
      curve.className = "code-box";
      curve.rows = 3;
      curve.placeholder = "0.0, 0.4\n0.12, 1.0\n0.6, 1.0";
      add("Spectrum points (period in s, acceleration in g; one pair per line)", curve, true);
      note("Leave the points blank to use the engine’s example ASCE 7 curve (Sᴅs = 1.0 g, Sᴅ₁ = 0.6 g, Tʟ = 8 s). Damping is 5%.");
      return () => {
        const points = curve.value.trim().split(/\r?\n/).filter((line) => line.trim()).map((line) => {
          const values = line.trim().split(/\s*,\s*|\s+/);
          const [periodS, saG] = values.map(Number);
          if (values.length !== 2 || values.some((value) => value === "") ||
              !Number.isFinite(periodS) || !Number.isFinite(saG) || periodS < 0 || saG < 0) {
            throw new Error("Enter one nonnegative period and acceleration pair per line.");
          }
          return { periodS, saG };
        });
        return { command, modalOptions: { numModes: modes.valueAsNumber }, spectrum: { points: points.length ? points : undefined, direction: directionVector(direction.value), combinationRule: rule.value } };
      };
    }
    case "solveThermal": {
      const ambient = number("Ambient temperature (°C)", 20);
      const wind = number("Crosswind speed (m/s)", 2, 0);
      const touch = number("Touch temperature limit (°C)", 60);
      return () => ({ command, options: { ambientTemperatureC: ambient.valueAsNumber, windSpeedMS: wind.valueAsNumber, maxTouchTemperatureC: touch.valueAsNumber } });
    }
    case "checkFlangeDesign": {
      const cuts: Choice[] = network.edges.flatMap((edge): Choice[] => [edge.from, edge.to].map((id) =>
        [`${edge.id}:${id}`, `${edge.name || `Edge #${edge.id}`} · node #${id}`]));
      const cut = select("Piping load source", [["", "Design pressure only"], ...cuts]);
      const flangeType = select("Flange type", [["looseHub", "Loose hub (slip-on)"], ["integralWeldNeck", "Integral weld neck"]]);
      const pressure = number("Design pressure (MPa g)", 3.10264, 0);
      // Initial slip-on dimensions from PTB-4-2013 E4.16.2 (B16.5 Class 300 NPS 20;
      // drilling and flange dimensions in ASME B16.5-2013 Tables II-10 and II-11).
      const outside = number("Flange OD A (mm)", 774.7, 0.01);
      const bore = number("Flange bore B (mm)", 513.08, 0.01);
      const circle = number("Bolt circle C (mm)", 685.8, 0.01);
      const thickness = number("Net flange thickness t (mm)", 61.976, 0.01);
      const small = number("Small hub wall g₀ (mm)", 37.084, 0.01);
      const large = number("Large hub wall g₁ (mm)", 37.084, 0.01);
      const length = number("Hub length h (mm)", 31.75, 0.01);
      const count = number("Bolt count", 24, 2, "1");
      const diameter = number("Bolt diameter (mm)", 31.75, 0.01);
      const hole = number("Bolt hole diameter (mm)", 34.925, 0.01);
      const root = number("Root area per bolt (mm²)", 599.35, 0.01);
      const spacing = document.createElement("input");
      spacing.type = "checkbox";
      add("Check bolt spacing", spacing);

      const contactId = number("Gasket contact ID (mm)", 530.225, 0.01);
      const contactOd = number("Gasket contact OD (mm)", 581.025, 0.01);
      const basis = select("Gasket table convention", [["usCustomary", "US customary"], ["si", "SI"]]);
      const gasketType = select("Gasket factors", [
        ["custom", "Enter m and y"],
        ["flatJacketedIronOrSoftSteel", "Flat jacketed iron / soft steel"],
        ["spiralWoundCarbonSteelMineralFiber", "Spiral wound carbon steel / mineral fiber"],
        ["spiralWoundStainlessOrNickelAlloyMineralFiber", "Spiral wound stainless / nickel alloy / mineral fiber"],
      ]);
      const m = number("Gasket factor m", 2, 0);
      const y = number("Gasket seating factor y (MPa)", 17.2369, 0);
      const facing = select("Gasket facing", [["flat", "Flat"], ["nubbinColumnIi", "Nubbin, column II"], ["basicWidth", "Enter basic width b₀"]]);
      const facingWidth = number("Nubbin width or b₀ (mm)", undefined, 0.01);
      const updateGasketFields = () => {
        for (const control of [m, y]) {
          control.disabled = gasketType.value !== "custom";
          control.parentElement!.hidden = control.disabled;
        }
        facingWidth.disabled = facing.value === "flat";
        facingWidth.parentElement!.hidden = facingWidth.disabled;
      };
      updateGasketFields();
      gasketType.onchange = updateGasketFields;
      facing.onchange = updateGasketFields;

      const allowables = (state: string, sf: number, sn: number, modulus: number) => {
        const flange = number(`${state} flange allowable (MPa)`, sf, 0.01);
        const neck = number(`${state} neck allowable (MPa)`, sn, 0.01);
        // SA-193 B7 ≤64 mm through 375 °C, ASME BPVC II-D Metric (2015), Table 3 line 31.
        const bolt = number(`${state} bolt allowable (MPa)`, 172, 0.01);
        const e = number(`${state} flange modulus (MPa)`, modulus, 0.01);
        return () => ({ flangeMpa: flange.valueAsNumber, neckMpa: neck.valueAsNumber,
          boltMpa: bolt.valueAsNumber, modulusMpa: e.valueAsNumber });
      };
      const operating = allowables("Operating", 122.73, 129.62, 179264);
      const seating = allowables("Seating", 137.90, 137.90, 202706);
      note("Standalone defaults use the PTB-4 E4.16.2 slip-on example. Enter your own net dimensions and allowables at the governing operating and seating temperatures.");

      const usePcc = document.createElement("input");
      usePcc.type = "checkbox";
      add("Check PCC-1 assembly", usePcc);
      const pcc = document.createElement("fieldset");
      pcc.hidden = pcc.disabled = true;
      const pccFields = document.createElement("div");
      pccFields.className = "command-input-fields";
      pcc.append(pccFields);
      form.append(pcc);
      usePcc.onchange = () => { pcc.hidden = pcc.disabled = !usePcc.checked; };
      const pccNumber = (label: string, min: number, value?: number, optional = false) => {
        const control = number(label, value, min, "any", pccFields);
        control.required = !optional;
        return control;
      };
      const pccArea = pccNumber("Full sealing area (mm²)", 0.01);
      const pccId = pccNumber("Gasket pressure ID (mm)", 0.01);
      const pccTarget = pccNumber("Target gasket stress (MPa)", 0.01);
      const pccSeat = pccNumber("Min. gasket seating stress (MPa)", 0);
      const pccOpe = pccNumber("Min. operating gasket stress (MPa)", 0);
      const pccMax = pccNumber("Max. gasket stress (MPa)", 0.01);
      const gasketRotation = pccNumber("Max. gasket rotation (°)", 0.001);
      const boltMin = pccNumber("Min. bolt stress (MPa)", 0);
      const boltMax = pccNumber("Max. bolt stress (MPa)", 0.01);
      const flangeLimit = pccNumber("Flange limit as bolt stress (MPa)", 0.01);
      const flangeRotation = pccNumber("Sum of rotations at flange limit (°)", 0.001);
      const retained = pccNumber("Retained gasket load fraction", 0.001, 0.7);
      retained.max = "1";
      const nut = pccNumber("Nut factor (optional)", 0.001, undefined, true);
      const candidate = pccNumber("Override assembly stress (MPa, optional)", 0, undefined, true);
      const assemblyYield = pccNumber("Flange yield at assembly (MPa, optional)", 0.01, undefined, true);
      const operatingYield = pccNumber("Flange yield in operation (MPa, optional)", 0.01, undefined, true);

      return () => {
        if (usePcc.checked && Boolean(assemblyYield.value) !== Boolean(operatingYield.value)) {
          throw new Error("Enter both flange yield stresses to evaluate the operating yield reduction.");
        }
        const [edgeId, nodeId] = cut.value.split(":").map(Number);
        return { command, location: cut.value ? { edgeId, nodeId } : undefined, input: {
          designPressureMpa: pressure.valueAsNumber,
          geometry: { flangeType: flangeType.value, outsideDiameterMm: outside.valueAsNumber,
            boreMm: bore.valueAsNumber, boltCircleMm: circle.valueAsNumber, thicknessMm: thickness.valueAsNumber,
            hubSmallMm: small.valueAsNumber, hubLargeMm: large.valueAsNumber, hubLengthMm: length.valueAsNumber },
          bolts: { count: count.valueAsNumber, diameterMm: diameter.valueAsNumber, holeDiameterMm: hole.valueAsNumber,
            rootAreaPerBoltMm2: root.valueAsNumber, checkSpacing: spacing.checked },
          gasket: { contactIdMm: contactId.valueAsNumber, contactOdMm: contactOd.valueAsNumber, tableBasis: basis.value,
            factors: { kind: gasketType.value, ...(gasketType.value === "custom" ? { m: m.valueAsNumber, yMpa: y.valueAsNumber } : {}) },
            facing: { kind: facing.value, nubbinWidthMm: facing.value === "nubbinColumnIi" ? facingWidth.valueAsNumber : undefined,
              basicWidthMm: facing.value === "basicWidth" ? facingWidth.valueAsNumber : undefined } },
          operating: operating(), seating: seating(),
          pcc1: usePcc.checked ? {
            gasketAreaMm2: pccArea.valueAsNumber, gasketIdMm: pccId.valueAsNumber, gasketTargetMpa: pccTarget.valueAsNumber,
            gasketMinSeatingMpa: pccSeat.valueAsNumber, gasketMinOperatingMpa: pccOpe.valueAsNumber, gasketMaxMpa: pccMax.valueAsNumber,
            gasketMaxRotationDeg: gasketRotation.valueAsNumber, boltMinMpa: boltMin.valueAsNumber, boltMaxMpa: boltMax.valueAsNumber,
            flangeLimitMpa: flangeLimit.valueAsNumber, flangeRotationAtLimitDeg: flangeRotation.valueAsNumber,
            gasketRetainedFraction: retained.valueAsNumber, nutFactor: nut.value ? nut.valueAsNumber : undefined,
            assemblyStressMpa: candidate.value ? candidate.valueAsNumber : undefined,
            flangeYield: assemblyYield.value ? { assemblyMpa: assemblyYield.valueAsNumber, operatingMpa: operatingYield.valueAsNumber } : undefined,
          } : undefined,
        } };
      };
    }
    case "checkFlangeLeakage": {
      const flangeClass = select("Flange pressure class", [150, 300, 400, 600, 900, 1500, 2500].map((value) => [`class${value}`, `Class ${value}`]), "class300");
      const diameter = number("Gasket reaction diameter (mm)", 200, 0.01);
      const moment = number("Bending moment (kN·m)", 0, 0);
      const temperatureC = network.conditions[0]?.temperatureC ?? network.installTemperatureC;
      const designPressurePa = network.conditions[0]?.pressurePa ?? 0;
      note(`Uses carbon steel Group 1.1, zero external axial load, and the current operating temperature and pressure (${temperatureC} °C, ${(designPressurePa / 1e5).toFixed(2)} bar g).`);
      return () => ({ command, flangeClass: flangeClass.value, materialGroup: "group1_1", temperatureC, designPressurePa,
        gasketDiameterM: diameter.valueAsNumber / 1000, axialForceKn: 0, bendingMomentKnm: moment.valueAsNumber });
    }
    case "checkBranchTee": {
      const type = select("Connection type", [["weldingTee", "Welding tee"], ["fabricatedTee", "Fabricated tee"],
        ["reinforcedTee", "Reinforced tee"], ["extrudedOutlet", "Extruded outlet"], ["contourInsert", "Contour insert"], ["weldedOnFitting", "Welded-on fitting"]]);
      const dimensions = (label: string, value: string) => {
        const input = document.createElement("input");
        input.value = value;
        input.pattern = "[0-9.]+\\s*,\\s*[0-9.]+";
        input.title = "Enter outside diameter and wall thickness in mm, separated by a comma.";
        input.required = true;
        add(label, input);
        return () => {
          const [od, wall] = input.value.split(",").map((part) => Number(part) / 1000);
          if (!Number.isFinite(od) || !Number.isFinite(wall) || !(od > 2 * wall && wall > 0)) {
            throw new Error(`${label} requires positive dimensions and an outside diameter greater than twice the wall thickness.`);
          }
          return { od, wall };
        };
      };
      const run = dimensions("Run OD, wall (mm)", "168.3, 7.11");
      const branch = dimensions("Branch OD, wall (mm)", "114.3, 6.02");
      note("Uses the engine’s default fitting geometry with zero adjacent flanged run ends.");
      return () => ({ command, spec: { nodeId: 0, type: type.value }, run: run(), branch: branch() });
    }
    case "checkVesselNozzles": {
      const members = (id: number) => network.edges.filter((edge) => edge.from === id || edge.to === id);
      const held = network.nodes.filter((n) => n.support.kind === "anchor" || n.support.kind === "flexible");
      const candidates = held.filter((n) => members(n.id).length === 1);
      const initial = candidates.find((n) => n.id === selectedNodeId) ?? candidates.at(-1) ?? held[0];
      const node = select("Nozzle node (anchor or flexible support)", (held.length ? held : network.nodes)
        .map((n): Choice => [String(n.id), n.name ? `${n.name} (#${n.id})` : `Node #${n.id}`]), initial ? String(initial.id) : undefined);
      const vesselOd = number("Vessel OD (mm)", 1500, 1);
      const vesselWall = number("Vessel wall (mm)", 12, 0.1);
      const axis = select("Vessel axis", [["Z", "Z (vertical vessel)"], ["X", "X"], ["Y", "Y"]], "Z");
      const nozzleOd = number("Nozzle OD (mm)", 168.3, 1);
      const nozzleWall = number("Nozzle wall (mm)", 7.11, 0.1);
      const length = number("Neck length, shell surface to node (mm)", 0, 0);
      const allowable = number("Shell allowable S (MPa)", 138, 0.1);
      const pressure = network.conditions[0]?.pressurePa ?? 0;
      const design = number("Design pressure (bar g)", Number((pressure / 1e5).toFixed(3)));
      const flexibility = document.createElement("input");
      flexibility.type = "checkbox";
      add("Apply shell stiffness as a support", flexibility);
      const syncPipe = () => {
        const edge = members(Number(node.value)).at(0);
        if (edge && "dn" in edge.kind) nozzleOd.value = (getPipeOdM(edge.kind.dn) * 1000).toFixed(1);
      };
      node.addEventListener("change", syncPipe);
      syncPipe();
      note("ASME VIII-2 Part 5 elastic stress classification on a shell finite-element model of a radial nozzle on a cylinder (PL ≤ 1.5 S, PL+Pb+Q ≤ 3 S). Not WRC 107/537 or WRC 297. The neck is rigid, pressure is that of the unpierced shell, and the operating cases use each condition’s pressure. Each nozzle takes several seconds.");
      return () => {
        const id = Number(node.value);
        if (!network.nodes.some((n) => n.id === id)) throw new Error("Choose the node where the pipe meets the nozzle.");
        const vesselAxis: Vec3 = axis.value === "X" ? [1, 0, 0] : axis.value === "Y" ? [0, 1, 0] : [0, 0, 1];
        const name = network.nodes.find((n) => n.id === id)?.name ?? `Nozzle #${id}`;
        return { command, applyFlexibility: flexibility.checked, nozzles: [{
          nodeId: id, name, vesselOdM: vesselOd.valueAsNumber / 1000, vesselWallM: vesselWall.valueAsNumber / 1000, vesselAxis,
          nozzleOdM: nozzleOd.valueAsNumber / 1000, nozzleWallM: nozzleWall.valueAsNumber / 1000,
          nozzleLengthM: length.valueAsNumber / 1000, allowableMpa: allowable.valueAsNumber,
          designPressurePa: design.valueAsNumber * 1e5,
        }] };
      };
    }
    case "designSpringHangers": {
      const spring = network.nodes.find((node) => node.support.kind === "spring");
      const candidate = network.nodes.find((node) => node.support.kind === "rest")
        ?? network.nodes.find((node) => node.support.kind === "free");
      const node = select("Hanger location", [["", "All existing spring supports"],
        ...network.nodes.map((n): Choice => [String(n.id), n.name ? `${n.name} (#${n.id})` : `Node #${n.id}`])],
        !spring && candidate ? String(candidate.id) : "");
      const variability = number("Maximum load variability (%)", 25, 0.01);
      return () => ({ command, hangerNodes: node.value === "" ? [] : [Number(node.value)], maxVariability: variability.valueAsNumber / 100 });
    }
    case "relievePumpNozzles": {
      const max = number("Maximum rest supports to add", 4, 0, "1");
      return () => ({ command, maxRests: max.valueAsNumber });
    }
    case "sizeExpansionLoop": {
      const pipe = pipeSelect();
      const direction = select("Projection direction", [["auto", "Automatic (perpendicular)"], ...DIRECTIONS]);
      return () => {
        const edge = pipe();
        return { command, edgeId: edge.id, side: loopSide(network, edge, direction.value) };
      };
    }
    case "evaluateExpansionJoints": {
      const pipe = pipeSelect();
      const kind = select("Joint type", [["singleBellows", "Single bellows"], ["tiedUniversal", "Tied universal"],
        ["hinged", "Hinged"], ["gimbal", "Gimbal"], ["pressureBalanced", "Pressure balanced"]]);
      const condition = select("Nominal pressure (bar g)", network.conditions.map((c, i) =>
        [String(i), c.id + " · " + c.pressurePa / 100_000]));
      const area = number("Effective bellows area (cm²)", template ? 200 : undefined, 0.01);
      area.placeholder = "From supplier";
      note("Pressure thrust only. Uses the nominal condition pressure. Local hydraulic pressures and pipe overrides are excluded.");
      const preview = document.createElement("button");
      preview.className = "btn";
      preview.type = "button";
      preview.textContent = "View joint in 3D…";
      const hint = document.createElement("span");
      hint.className = "empty-hint";
      hint.setAttribute("role", "status");
      form.append(preview, hint);
      const update = () => {
        preview.disabled = !["singleBellows", "tiedUniversal"].includes(kind.value);
        hint.textContent = preview.disabled ? "3D drawings are available for single bellows and tied universal joints." : "";
        hint.hidden = !preview.disabled;
      };
      kind.onchange = update;
      update();
      preview.onclick = async () => {
        try {
          const { viewJoint } = await import("./joint-view.ts");
          if (form.isConnected) viewJoint(network, pipe(), kind.value);
          update();
        } catch (error) {
          hint.hidden = false;
          hint.textContent = error instanceof Error ? error.message : String(error);
        }
      };
      return () => {
        const edge = pipe();
        const c = network.conditions[condition.selectedIndex];
        if (!c || !Number.isFinite(c.pressurePa) || c.pressurePa < 0)
          throw Error("Select a condition with a nonnegative nominal pressure.");
        const effectiveAreaM2 = area.valueAsNumber / 10_000;
        if (!Number.isFinite(effectiveAreaM2) || effectiveAreaM2 <= 0 || !Number.isFinite(effectiveAreaM2 * c.pressurePa))
          throw Error("Enter a positive effective area within the calculation range.");
        return { command, caseId: c.id, pressurePa: c.pressurePa, specs: [{ id: edge.id, nodeI: edge.from, nodeJ: edge.to, kind: kind.value,
          effectiveAreaM2, kAxialKnM: 0, kLateralKnM: 0, kAngularKnmRad: 0 }] };
      };
    }
  }
}
