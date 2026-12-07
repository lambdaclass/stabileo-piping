import "./styles.css";
import {
  normalizeBundle,
  SAMPLE_PUMP_TO_VESSEL_BUNDLE,
  type ColorMode,
  type PipingBundle,
  type SelectionTarget,
} from "./types.ts";
import {
  B313_STRESS_BANDS,
  headColor,
  IsometricPipeViewer,
  stressRatioColor,
  VELOCITY_BANDS,
} from "./viewer.ts";

function byId<T extends HTMLElement | SVGSVGElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing DOM element #${id}`);
  return node as T;
}

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function fmtSci(v: number): string {
  if (v === 0) return "0.00";
  return Math.abs(v) < 1e-3 || Math.abs(v) >= 1e4 ? v.toExponential(2) : v.toFixed(4);
}

class PipingApp {
  private bundle: PipingBundle = SAMPLE_PUMP_TO_VESSEL_BUNDLE;
  private mode: ColorMode = "stress";
  private selection: SelectionTarget = null;
  private readonly viewer: IsometricPipeViewer;

  constructor() {
    this.viewer = new IsometricPipeViewer(
      byId<SVGSVGElement>("iso-svg"),
      byId<HTMLElement>("svg-stage"),
      byId<HTMLElement>("hover-tooltip"),
      {
        onSelect: (target) => {
          this.selection = target;
          this.viewer.setSelection(target);
          this.renderSelectionDetail();
          this.syncTableHighlights();
        },
      },
    );

    this.bindControls();
    this.loadBundle(SAMPLE_PUMP_TO_VESSEL_BUNDLE);
  }

  private bindControls(): void {
    // Color mode segmented control
    document.querySelectorAll<HTMLButtonElement>(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.mode as ColorMode | undefined;
        if (!mode) return;
        this.mode = mode;
        document.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
        this.viewer.setColorMode(mode);
        this.renderLegend();
      });
    });

    // Hydraulics sub-tabs
    document.querySelectorAll<HTMLButtonElement>(".sub-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        const target = tab.dataset.htab;
        if (!target) return;
        document.querySelectorAll(".sub-tab").forEach((t) => t.classList.toggle("active", t === tab));
        byId<HTMLElement>("hydraulics-nodes-wrap").hidden = target !== "nodes";
        byId<HTMLElement>("hydraulics-edges-wrap").hidden = target !== "edges";
        byId<HTMLElement>("hydraulics-pumps-wrap").hidden = target !== "pumps";
      });
    });

    byId<HTMLButtonElement>("btn-reset-view").addEventListener("click", () => {
      this.viewer.resetView();
    });

    byId<HTMLButtonElement>("btn-load-sample").addEventListener("click", () => {
      this.loadBundle(SAMPLE_PUMP_TO_VESSEL_BUNDLE);
    });

    const fileInput = byId<HTMLInputElement>("file-upload");
    fileInput.addEventListener("change", () => {
      const file = fileInput.files?.[0];
      if (file) {
        void this.readJsonFile(file);
        fileInput.value = "";
      }
    });

    // Window drag-and-drop JSON bundle support
    const overlay = byId<HTMLElement>("drop-overlay");
    let dragDepth = 0;

    window.addEventListener("dragenter", (ev) => {
      ev.preventDefault();
      dragDepth += 1;
      overlay.hidden = false;
    });
    window.addEventListener("dragover", (ev) => {
      ev.preventDefault();
    });
    window.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) overlay.hidden = true;
    });
    window.addEventListener("drop", (ev) => {
      ev.preventDefault();
      dragDepth = 0;
      overlay.hidden = true;
      const file = ev.dataTransfer?.files?.[0];
      if (file) {
        void this.readJsonFile(file);
      }
    });
  }

  private async readJsonFile(file: File): Promise<void> {
    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      const bundle = normalizeBundle(parsed);
      this.loadBundle(bundle);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      window.alert(`Could not load JSON bundle "${file.name}":\n${msg}`);
    }
  }

  private loadBundle(bundle: PipingBundle): void {
    this.bundle = bundle;
    this.selection = null;
    byId<HTMLElement>("network-title").textContent = bundle.network.name;
    this.viewer.setBundle(bundle);
    this.renderSummaryStrip();
    this.renderLegend();
    this.renderCertificates();
    this.renderStressTable();
    this.renderHydraulicsTables();
    this.renderSelectionDetail();
  }

  private renderSummaryStrip(): void {
    const { network, evaluation } = this.bundle;
    const nodeMap = new Map(network.nodes.map((n) => [n.id, n]));
    let totalLen = 0;
    for (const e of network.edges) {
      const a = nodeMap.get(e.from);
      const b = nodeMap.get(e.to);
      if (a && b) {
        totalLen += Math.hypot(
          b.position[0] - a.position[0],
          b.position[1] - a.position[1],
          b.position[2] - a.position[2],
        );
      }
    }

    const peakVel = evaluation.hydraulics.edges.reduce(
      (m, e) => Math.max(m, Math.abs(e.velocityMS)),
      0,
    );
    const peakFlowM3h =
      evaluation.hydraulics.edges.reduce((m, e) => Math.max(m, Math.abs(e.flowM3S)), 0) * 3600;
    const maxRatio = evaluation.stress.maxRatio;
    const ratioColor = stressRatioColor(maxRatio);

    byId<HTMLElement>("summary-strip").innerHTML = `
      <div class="kpi-pill">
        <span class="label">Max B31.3 Ratio</span>
        <span class="val" style="color:${ratioColor}">${(maxRatio * 100).toFixed(1)}%</span>
      </div>
      <div class="kpi-pill">
        <span class="label">Peak Flow / Vel</span>
        <span class="val">${peakFlowM3h.toFixed(1)} m³/h · ${peakVel.toFixed(2)} m/s</span>
      </div>
      <div class="kpi-pill">
        <span class="label">Line Length</span>
        <span class="val">${totalLen.toFixed(1)} m (${network.edges.length} segs)</span>
      </div>
      <div class="kpi-pill">
        <span class="label">Fluid / Condition</span>
        <span class="val">${escapeHtml(network.fluid.name)} · ${network.conditions[0]?.temperatureC ?? "—"} °C</span>
      </div>
    `;
  }

  private renderLegend(): void {
    const legendEl = byId<HTMLElement>("color-legend");
    if (this.mode === "stress") {
      legendEl.innerHTML = `
        <div class="legend-title">ASME B31.3 Governing Stress Ratio (6 Bands)</div>
        <div class="legend-items">
          ${B313_STRESS_BANDS.map(
            (b) =>
              `<span class="legend-item"><span class="swatch" style="background:${b.color}"></span>${b.label}</span>`,
          ).join("")}
        </div>
      `;
    } else if (this.mode === "velocity") {
      legendEl.innerHTML = `
        <div class="legend-title">Hydraulic Flow Velocity (m/s)</div>
        <div class="legend-items">
          ${VELOCITY_BANDS.map(
            (b) =>
              `<span class="legend-item"><span class="swatch" style="background:${b.color}"></span>${b.label}</span>`,
          ).join("")}
        </div>
      `;
    } else {
      const [minH, maxH] = this.viewer.getHeadRange();
      const steps = [0, 0.25, 0.5, 0.75, 1];
      legendEl.innerHTML = `
        <div class="legend-title">Total Hydraulic Head (m)</div>
        <div class="legend-items">
          ${steps
            .map((t) => {
              const h = minH + (maxH - minH) * t;
              const col = headColor(h, minH, maxH);
              return `<span class="legend-item"><span class="swatch" style="background:${col}"></span>${h.toFixed(1)} m</span>`;
            })
            .join("")}
        </div>
      `;
    }
  }

  private renderCertificates(): void {
    const { hydraulics, stress, overallPass } = this.bundle.evaluation;
    const hc = hydraulics.certificate;
    const fc = stress.certificate;

    const verdictEl = byId<HTMLElement>("overall-verdict");
    verdictEl.className = `badge-chip ${overallPass ? "ok" : "fail"}`;
    verdictEl.textContent = overallPass ? "PASS · CERTIFIED" : "REVIEW / FAIL";

    byId<HTMLElement>("cert-cards").innerHTML = `
      <div class="cert-card ${hc.certified ? "ok" : "fail"}">
        <div class="cert-top">
          <span class="cert-name">Hydraulics Certificate</span>
          <span class="badge-chip ${hc.certified ? "ok" : "fail"}">
            ${hc.certified ? "Hydraulics Certified" : "Uncertified"}
          </span>
        </div>
        <div class="cert-metrics">
          <span>max |r<sub>mass</sub>| = ${fmtSci(hc.maxMassResidual)} (tol ${fmtSci(hc.tolMass)})</span>
          <span>max |r<sub>E</sub>| = ${fmtSci(hc.maxEnergyResidual)} (tol ${fmtSci(hc.tolEnergy)})</span>
        </div>
        <div class="cert-theorem">Lean 4: ${escapeHtml(hc.leanTheorem ?? "PipingVerify.cert_sound_mass_and_energy")}</div>
      </div>

      <div class="cert-card ${fc.certified ? "ok" : "warn"}">
        <div class="cert-top">
          <span class="cert-name">Structural Linear FEM Certificate</span>
          <span class="badge-chip ${fc.certified ? "ok" : "warn"}">
            ${fc.certified ? "Linear FEM Certified" : "Uncertified"}
          </span>
        </div>
        <div class="cert-metrics">
          <span>‖r‖ = ${fmtSci(fc.residualNorm)}</span>
          <span>α = ${fmtSci(fc.coercivityAlpha)}</span>
          <span>‖e‖ ≤ ${fmtSci(fc.errorBound)}</span>
        </div>
        <div class="cert-theorem">Lean 4: ${escapeHtml(fc.leanTheorem ?? "Certify.certified_error_bound / PipingVerify.linear_error_bound")}</div>
      </div>
    `;
  }

  private renderStressTable(): void {
    const { network, evaluation } = this.bundle;
    const edgeMap = new Map(network.edges.map((e) => [e.id, e]));
    const tbody = byId<HTMLTableElement>("stress-table").tBodies[0];
    byId<HTMLElement>("stress-meta").textContent =
      `${evaluation.stress.conditionId ?? "OPE1"} · Max ${(evaluation.stress.maxRatio * 100).toFixed(1)}%`;

    tbody.innerHTML = evaluation.stress.elements
      .map((s) => {
        const edge = edgeMap.get(s.edgeId);
        const name = s.label ?? edge?.name ?? `Edge #${s.edgeId}`;
        const col = stressRatioColor(s.governingRatio);
        return `
          <tr data-kind="edge" data-id="${s.edgeId}">
            <td>${escapeHtml(name)}</td>
            <td class="num">${s.slMpa.toFixed(1)}</td>
            <td class="num">${s.seMpa.toFixed(1)}</td>
            <td class="num">${s.saMpa.toFixed(1)}</td>
            <td class="num" style="color:${col};font-weight:650">${(s.governingRatio * 100).toFixed(1)}%</td>
            <td><span class="badge-chip ${s.pass ? "ok" : "fail"}">${s.pass ? "OK" : "FAIL"}</span></td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll<HTMLTableRowElement>("tr").forEach((tr) => {
      tr.addEventListener("click", () => {
        const id = Number(tr.dataset.id);
        this.selectTarget({ kind: "edge", id });
      });
    });
  }

  private renderHydraulicsTables(): void {
    const { network, evaluation } = this.bundle;
    const nodeMap = new Map(network.nodes.map((n) => [n.id, n]));
    const edgeMap = new Map(network.edges.map((e) => [e.id, e]));
    const hyd = evaluation.hydraulics;

    byId<HTMLElement>("hydraulics-meta").textContent =
      `${hyd.converged ? "Converged" : "Not converged"} · ${hyd.nodes.length} nodes`;

    // Nodes table
    const nodesTbody = byId<HTMLTableElement>("hydraulics-nodes-table").tBodies[0];
    nodesTbody.innerHTML = hyd.nodes
      .map((hn) => {
        const node = nodeMap.get(hn.nodeId);
        const label = node?.name ? `N${hn.nodeId} ${node.name}` : `N${hn.nodeId}`;
        const elev = node ? node.position[2].toFixed(2) : "—";
        const kind = node?.hydraulic.kind ?? "junction";
        return `
          <tr data-kind="node" data-id="${hn.nodeId}">
            <td>${escapeHtml(label)}</td>
            <td>${escapeHtml(kind)}</td>
            <td class="num">${hn.totalHeadM.toFixed(2)}</td>
            <td class="num">${(hn.pressurePa / 1e5).toFixed(2)}</td>
            <td class="num">${elev}</td>
          </tr>
        `;
      })
      .join("");

    nodesTbody.querySelectorAll<HTMLTableRowElement>("tr").forEach((tr) => {
      tr.addEventListener("click", () => {
        this.selectTarget({ kind: "node", id: Number(tr.dataset.id) });
      });
    });

    // Edges table
    const edgesTbody = byId<HTMLTableElement>("hydraulics-edges-table").tBodies[0];
    edgesTbody.innerHTML = hyd.edges
      .map((he) => {
        const edge = edgeMap.get(he.edgeId);
        const label = edge?.name ?? `Edge #${he.edgeId}`;
        const dn = edge ? `DN${edge.kind.dn}` : "—";
        return `
          <tr data-kind="edge" data-id="${he.edgeId}">
            <td>${escapeHtml(label)}</td>
            <td class="num">${dn}</td>
            <td class="num">${(he.flowM3S * 3600).toFixed(1)}</td>
            <td class="num">${he.velocityMS.toFixed(2)}</td>
            <td class="num">${he.headLossM.toFixed(2)}</td>
          </tr>
        `;
      })
      .join("");

    edgesTbody.querySelectorAll<HTMLTableRowElement>("tr").forEach((tr) => {
      tr.addEventListener("click", () => {
        this.selectTarget({ kind: "edge", id: Number(tr.dataset.id) });
      });
    });

    // Pumps / NPSH table
    const pumpsTbody = byId<HTMLTableElement>("hydraulics-pumps-table").tBodies[0];
    if (hyd.pumps.length === 0) {
      pumpsTbody.innerHTML = `<tr><td colspan="5" style="color:var(--muted)">No pumps in network</td></tr>`;
    } else {
      pumpsTbody.innerHTML = hyd.pumps
        .map((p) => {
          const edge = edgeMap.get(p.edgeId);
          const label = p.name ?? edge?.name ?? `Pump #${p.edgeId}`;
          const statusClass = p.cavitating ? "fail" : p.marginM < 1.0 ? "warn" : "ok";
          return `
            <tr data-kind="edge" data-id="${p.edgeId}">
              <td>${escapeHtml(label)}</td>
              <td class="num">${p.headGainM.toFixed(2)}</td>
              <td class="num">${p.npshAvailableM.toFixed(2)}</td>
              <td class="num">${p.npshRequiredM.toFixed(2)}</td>
              <td><span class="badge-chip ${statusClass}">${p.marginM >= 0 ? "+" : ""}${p.marginM.toFixed(2)} m</span></td>
            </tr>
          `;
        })
        .join("");
      pumpsTbody.querySelectorAll<HTMLTableRowElement>("tr").forEach((tr) => {
        tr.addEventListener("click", () => {
          this.selectTarget({ kind: "edge", id: Number(tr.dataset.id) });
        });
      });
    }
  }

  private selectTarget(target: SelectionTarget): void {
    this.selection = target;
    this.viewer.setSelection(target);
    this.renderSelectionDetail();
    this.syncTableHighlights();
  }

  private syncTableHighlights(): void {
    document.querySelectorAll<HTMLTableRowElement>(".data-table tbody tr").forEach((tr) => {
      const k = tr.dataset.kind;
      const id = Number(tr.dataset.id);
      const active =
        (this.selection?.kind === "edge" && k === "edge" && this.selection.id === id) ||
        (this.selection?.kind === "node" && k === "node" && this.selection.id === id);
      tr.classList.toggle("selected", active);
    });
  }

  private renderSelectionDetail(): void {
    const kindEl = byId<HTMLElement>("selection-kind");
    const bodyEl = byId<HTMLElement>("selection-body");
    const { network, evaluation } = this.bundle;

    if (!this.selection) {
      kindEl.textContent = "None";
      bodyEl.innerHTML = `<p class="muted">Click any pipe, pump, node, or obstacle in the isometric view.</p>`;
      return;
    }

    if (this.selection.kind === "edge") {
      const edge = network.edges.find((e) => e.id === this.selection!.id);
      if (!edge) return;
      const he = evaluation.hydraulics.edges.find((e) => e.edgeId === edge.id);
      const se = evaluation.stress.elements.find((e) => e.edgeId === edge.id);
      kindEl.textContent = `${edge.kind.kind.toUpperCase()} #${edge.id}`;
      bodyEl.innerHTML = kvList([
        ["Name", edge.name ?? `Edge #${edge.id}`],
        ["Nodes", `N${edge.from} → N${edge.to}`],
        ["Size / Material", `DN${edge.kind.dn} Sch ${edge.kind.schedule} · ${edge.material}`],
        ["Flow / Velocity", he ? `${(he.flowM3S * 3600).toFixed(1)} m³/h · ${he.velocityMS.toFixed(2)} m/s` : "—"],
        ["Head Loss Δh", he ? `${he.headLossM.toFixed(3)} m` : "—"],
        ["Sustained SL / Sh", se ? `${se.slMpa.toFixed(1)} / ${se.shMpa.toFixed(1)} MPa (${(se.sustainedRatio * 100).toFixed(1)}%)` : "—"],
        ["Expansion SE / SA", se ? `${se.seMpa.toFixed(1)} / ${se.saMpa.toFixed(1)} MPa (${(se.expansionRatio * 100).toFixed(1)}%)` : "—"],
        ["Governing Ratio", se ? `${(se.governingRatio * 100).toFixed(1)}% (${se.pass ? "PASS" : "FAIL"})` : "—"],
      ]);
      return;
    }

    if (this.selection.kind === "node") {
      const node = network.nodes.find((n) => n.id === this.selection!.id);
      if (!node) return;
      const hn = evaluation.hydraulics.nodes.find((n) => n.nodeId === node.id);
      kindEl.textContent = `NODE N${node.id}`;
      bodyEl.innerHTML = kvList([
        ["Name", node.name ?? `N${node.id}`],
        ["Coordinates (m)", `(${node.position.map((v) => v.toFixed(2)).join(", ")})`],
        ["Hydraulic Kind", node.hydraulic.kind],
        ["Support Kind", node.support.kind],
        ["Total Head", hn ? `${hn.totalHeadM.toFixed(2)} m` : "—"],
        ["Gauge Pressure", hn ? `${(hn.pressurePa / 1e5).toFixed(2)} bar g` : "—"],
      ]);
      return;
    }

    const obs = network.obstacles.find((o) => o.id === this.selection!.id);
    if (!obs) return;
    kindEl.textContent = `OBSTACLE ${obs.id}`;
    bodyEl.innerHTML = kvList([
      ["Name", obs.name],
      ["Min Corner (m)", `(${obs.min.map((v) => v.toFixed(2)).join(", ")})`],
      ["Max Corner (m)", `(${obs.max.map((v) => v.toFixed(2)).join(", ")})`],
      ["Clearance Margin", `${(obs.marginM ?? 0).toFixed(2)} m`],
    ]);
  }
}

function kvList(entries: [string, string][]): string {
  return entries
    .map(
      ([k, v]) =>
        `<div class="detail-kv"><span class="k">${escapeHtml(k)}</span><span class="v">${escapeHtml(v)}</span></div>`,
    )
    .join("");
}

new PipingApp();
