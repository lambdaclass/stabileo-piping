import { engine } from "./engine.ts";
import { insertPump, type PumpSpec } from "./pump-insert.ts";
import type { PipingBundle, PipingNetwork, PumpComponent } from "./types.ts";
import type { VisualCatalog } from "./catalog.ts";

export function pumpInsertion(
  bundle: PipingBundle,
  id: number,
  centre: number,
  catalog: VisualCatalog | undefined,
  valid: () => boolean,
  apply: (network: PipingNetwork, id: number) => void,
) {
  const network = bundle.network,
    edge = network.edges.find((e) => e.id === id)!;
  const hash = JSON.stringify([network, catalog]);
  const prior = bundle.evaluation.hydraulics.edges.find((e) => e.edgeId === id)?.flowM3S;
  const dlg = document.createElement("dialog");
  dlg.className = "modal-card";
  dlg.id = "pump-install";
  dlg.setAttribute("aria-labelledby", "install-title");
  dlg.innerHTML = `<form>
 <div class="modal-head"><h2 id="install-title">Insert pump · E${id} · DN${edge.kind.dn}</h2></div>
 <div class="modal-body">
 <div class="form-grid-2">
 <label class="field"><span>Equipment tag</span><input name="tag" required maxlength="80" placeholder="P-101"></label>
 <label class="field"><span>Flow direction</span><select name="direction"><option value="forward">N${edge.from} → N${edge.to}</option><option value="reverse">N${edge.to} → N${edge.from}</option></select></label>
 <label class="field"><span>Centre from N${edge.from} · m</span><input name="centre" type="number" required min="0" step="any"></label>
 <label class="field"><span>Face to face · mm</span><input name="span" type="number" required min="50" step="any"></label>
 </div>
 <h3>Hydraulic duty</h3>
 <div class="form-grid-2">
 <label class="field"><span>Design flow · m³/h</span><input name="flow" type="number" required min="0" step="any"></label>
 <label class="field"><span>Design head · m</span><input name="head" type="number" required min="0" step="any"></label>
 <label class="field"><span>Shutoff head · m</span><input name="shutoff" type="number" required min="0" step="any"></label>
 <label class="field"><span>NPSH required · m</span><input name="required" type="number" required min="0" step="any"></label>
 </div>
 <p>Flow starts at the solved run flow. Enter the pump duty and shutoff head for a quadratic curve.</p>
 <h3>Horizontal, opposite nozzles</h3>
 <div class="form-grid-2">
 <label class="field"><span>Both flange restraints</span><select name="restraint" required><option value="">Choose…</option><option value="anchor">Anchored</option><option value="free">Free</option></select></label>
 <label class="field"><span>Shaft viewed along flow</span><select name="shaft" required><option value="">Choose…</option><option value="left">Midpoint · shaft left</option><option value="right">Midpoint · shaft right</option><option value="inferred">Infer geometry · review</option></select></label>
 </div>
 <p>Check the casing, foundation and maintenance space separately. The drawing is schematic.</p>
 <div role="status" aria-live="polite"></div>
 </div>
 <div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-primary" type="submit">Check pump</button></div>
 </form>`;
  const form = dlg.querySelector("form")!,
    status = dlg.querySelector<HTMLElement>("[role=status]")!,
    go = dlg.querySelector("button[type=submit]") as HTMLButtonElement;
  const input = (key: string) => form.elements.namedItem(key) as HTMLInputElement;
  if (Number.isFinite(centre)) input("centre").value = String(centre);
  if (prior && Number.isFinite(prior)) {
    input("flow").value = String(Number((Math.abs(prior) * 3600).toPrecision(7)));
    if (prior < 0) input("direction").value = "reverse";
  }
  let trial: ReturnType<typeof insertPump> | undefined,
    revision = 0;
  const clear = () => {
    ++revision;
    trial = undefined;
    status.replaceChildren();
    go.disabled = false;
    go.textContent = "Check pump";
  };
  form.oninput = clear;
  dlg.querySelector("button[data-close]")!.addEventListener("click", () => dlg.close());
  dlg.onclose = () => {
    clear();
    dlg.remove();
  };
  const current = () => valid() && hash === JSON.stringify([network, catalog]);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!current()) {
      clear();
      status.textContent = "Model changed. Reopen Insert pump.";
      return;
    }
    if (trial) {
      dlg.close();
      apply(trial.network, trial.pumpId);
      return;
    }
    const v = ++revision;
    go.disabled = true;
    try {
      const spec: PumpSpec = {
        tag: input("tag").value,
        centreM: input("centre").valueAsNumber,
        spanM: input("span").valueAsNumber / 1000,
        flowM3H: input("flow").valueAsNumber,
        designM: input("head").valueAsNumber,
        shutoffM: input("shutoff").valueAsNumber,
        requiredM: input("required").valueAsNumber,
        reverse: input("direction").value === "reverse",
        shaft: input("shaft").value as PumpSpec["shaft"],
        restraint: input("restraint").value as PumpSpec["restraint"],
      };
      const proposed = insertPump(network, id, spec, catalog);
      status.textContent = "Solving the proposed network…";
      const { evaluation: r } = (await engine.evaluate(proposed.network)).bundle;
      if (!dlg.open || revision !== v) return;
      if (!current()) throw Error("Model changed. Reopen Insert pump.");
      const p = r.hydraulics.pumps.find((x) => x.edgeId === proposed.pumpId);
      if (!r.hydraulics.converged || !r.stress.converged || !p)
        throw Error("The proposed network did not solve. Check flow direction and supports.");
      const fmt = (x: number | undefined, unit: string) =>
        x != null && Number.isFinite(x) ? x.toFixed(2) + " " + unit : "unavailable";
      const check = r.stress.pumpChecks?.find((x) => x.edgeId === proposed.pumpId);
      // Network feasibility alone does not settle API 610 acceptance.
      const notes: string[] = [];
      if (p.closed) notes.push("The proposed pump is closed. Check the operating point.");
      if (!check) notes.push("API 610 was not evaluated for the proposed pump.");
      for (const pump of r.stress.pumpChecks ?? []) {
        const tag = pump.label || "E" + pump.edgeId;
        if (pump.passed == null) notes.push(tag + " · API 610 was not evaluated.");
        else if (pump.passed && pump.requiresPurchaserApproval)
          notes.push(tag + " · API 610 Annex F requires purchaser approval.");
        if (pump.shaftInferred || pump.centerInferred) {
          const geometry = pump.shaftInferred
            ? pump.centerInferred
              ? "shaft and centre"
              : "shaft"
            : "centre";
          notes.push(tag + " · Inferred " + geometry + ". Verify the geometry and nozzle loads.");
        }
      }
      const failed = r.designVerdict === "fail" || r.stress.pumpChecks?.some((pump) => pump.passed === false);
      const verdict = failed
        ? "FAIL"
        : r.designVerdict === "incomplete"
          ? "INCOMPLETE"
          : r.designVerdict === "pass" && !notes.length
            ? "PASS"
            : "REVIEW";
      status.className = verdict === "PASS" ? "" : "review";
      status.textContent =
        "Network " +
        verdict +
        " · E" +
        proposed.pumpId +
        " · " +
        (p.closed ? "Closed" : fmt(p.flowM3S == null ? undefined : p.flowM3S * 3600, "m³/h")) +
        " · Head " +
        fmt(p.headGainM, "m") +
        " · NPSH margin " +
        fmt(p.marginM, "m") +
        " · Table 5 " +
        fmt(check?.table5 == null ? undefined : check.table5 * 100, "%") +
        " · Peak stress " +
        fmt(r.stress.maxRatio * 100, "%");
      const worst = check?.nozzles
        ?.flatMap((n) => Object.entries(n.componentRatios ?? {}).map(([axis, ratio]) => ({ axis, ratio, n })))
        .sort((a, b) => b.ratio - a.ratio)[0];
      if (worst && check?.table5 != null && Math.abs(worst.ratio - check.table5) < 1e-7) {
        const key = worst.axis as PumpComponent;
        const value = worst.n.applied?.[key],
          limit = worst.n.table?.[key];
        if (typeof value === "number" && typeof limit === "number") {
          const item = document.createElement("div");
          item.textContent =
            "Table 5 · " +
            worst.n.name +
            " " +
            worst.axis.toUpperCase() +
            " in pump axes · " +
            (value / 1000).toFixed(3) +
            " / ±" +
            (limit / 1000).toFixed(3) +
            (worst.axis.startsWith("m") ? " kN·m" : " kN");
          status.append(item);
        }
      }
      if (r.violations.length) notes.unshift(r.violations[0]);
      for (const message of notes) {
        const note = document.createElement("div");
        note.textContent = message;
        status.append(note);
      }
      trial = proposed;
      go.textContent = "Insert & solve";
    } catch (e) {
      if (v === revision) {
        status.className = "review";
        status.textContent = e instanceof Error ? e.message : String(e);
      }
    } finally {
      if (v === revision) go.disabled = false;
    }
  };
  document.body.append(dlg);
  dlg.showModal();
}
