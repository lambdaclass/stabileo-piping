import { trialEditor } from './restraint-trials-view.ts';
import type { TrialReport } from './restraint-trials.ts';
import type { BoundaryChecks, BoundaryInventory } from './import-boundaries.ts';
import type { PipingNetwork } from './types.ts';

export function renderBoundaries(
  root: HTMLElement,
  network: PipingNetwork,
  inventory: BoundaryInventory,
  live: boolean,
  valid: () => boolean,
  locate: (id: number) => void,
  update: (result?: BoundaryChecks) => void,
  updateTrials: (report?: TrialReport) => void,
) {
  root.innerHTML = `
   <div class="ib-counters"></div>
   <div class="ib-source" hidden><strong>Assumptions on original import</strong></div>
   <div class="ib-action"><div><strong>Structural support check</strong>
    <div>Run the support load sheet for every condition, including friction-free weight. No model edits.</div></div>
    <button type="button" class="btn btn-primary">Check support loads</button></div>
   <div class="ib-output" aria-live="polite" hidden></div>
   <div class="ib-find"><select aria-label="Pipe circuit"></select><input type="search" aria-label="Find boundary" placeholder="Node, tag or support"></div>
   <div class="ib-points"><table aria-label="Pipe ends and supports"><thead><tr>
   <th>Locate</th><th>Connection</th><th>Support</th><th>Hydraulics</th><th>X · Y · Z (m)</th>
   </tr></thead><tbody></tbody></table></div>
   <div class="ib-caption">Choose a node to inspect its restraint in 3D. Confirm tie-ins against the drawing. A hydraulic reference does not restrain the pipe. A free end may be intentional.</div>`;
  root.querySelector('.ib-caption')!.prepend(inventory.modeScope + ' ');
  const circuits = inventory.circuits;
  const rows = circuits.flatMap((c) => c.rows);
  const count = (n: number, label: string) => {
    const el = document.createElement('div'),
      value = document.createElement('strong');
    value.textContent = String(n);
    el.append(value, n === 1 ? label.slice(0, -1) : label);
    root.querySelector('.ib-counters')!.append(el);
  };
  count(circuits.length, 'Pipe circuits');
  count(rows.filter((row) => row.support === 'anchor').length, 'Anchors');
  count(rows.filter((row) => row.support !== 'free' && row.support !== 'anchor').length, 'Other supports');
  count(rows.filter((row) => row.degree === 1 && row.support === 'free').length, 'Free ends');
  const source = root.querySelector<HTMLElement>('.ib-source')!;
  for (const w of inventory.assumptions) {
    source.hidden = false;
    const line = document.createElement('div');
    line.textContent = w.message;
    source.append(line);
  }
  const spans = inventory.spanReview;
  if (spans.rows.length) {
    const panel = document.createElement('details');
    panel.className = 'ib-spans';
    const title = document.createElement('summary');
    title.textContent = 'Inspect short or parallel pipe spans (' + spans.rows.length + ')';
    const caption = document.createElement('div');
    caption.textContent =
      'Pipe endpoints up to ' +
      spans.shortLimitMm +
      ' mm apart or multiple pipes joining the same nodes. Compare with the source drawing. These can be intentional.';
    panel.append(title, caption);
    panel.ontoggle = () => {
      if (!panel.open || panel.childElementCount > 2) return;
      for (const span of spans.rows) {
        const row = document.createElement('div');
        for (const id of [span.from, span.to]) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn';
          btn.textContent = 'N' + id;
          btn.onclick = () => {
            if (valid()) locate(id);
          };
          row.append(btn, ' ');
        }
        row.append(
          span.lengthMm.toFixed(2) +
            ' mm · ' +
            span.edges.map((id) => 'E' + id).join(', ') +
            (span.edges.length > 1 ? ' · Shared endpoints' : ''),
        );
        panel.append(row);
      }
    };
    root.querySelector('.ib-output')!.after(panel);
  }
  const select = root.querySelector('select')!;
  select.add(new Option('All pipe circuits', ''));
  for (const c of circuits)
    select.add(
      new Option('N' + c.first + ' · ' + c.points + (c.points === 1 ? ' point' : ' points'), String(c.first)),
    );
  select.hidden = circuits.length < 2;
  const search = root.querySelector('input')!;
  const tbody = root.querySelector('tbody')!;
  const draw = () => {
    tbody.replaceChildren();
    const query = search.value.trim().toLowerCase();
    for (const c of circuits) {
      if (select.value && String(c.first) !== select.value) continue;
      const visible = c.rows.filter((r) =>
        ['N' + r.id, r.tag, r.support, r.head].join(' ').toLowerCase().includes(query),
      );
      if (!visible.length && query) continue;
      const group = tbody.insertRow().insertCell();
      group.colSpan = 5;
      group.className = 'ib-group';
      const remarks = [];
      if (!c.rows.some((r) => r.support !== 'free')) remarks.push('No supports');
      else if (!c.rows.some((r) => r.support === 'anchor')) remarks.push('No anchor · verify restraint directions');
      if (!c.rows.some((r) => r.head)) remarks.push('No hydraulic reference');
      group.textContent = [
        'Circuit from N' + c.first,
        c.points + (c.points === 1 ? ' point' : ' points'),
        ...remarks,
      ].join('   ·   ');
      const modes = c.modes;
      const detail = tbody.insertRow().insertCell();
      detail.colSpan = 5;
      detail.className = 'ib-modes';
      const title = document.createElement('strong');
      title.textContent =
        modes.count === undefined
          ? 'Directions unavailable'
          : modes.count
            ? modes.count + ' free ' + (modes.count === 1 ? 'motion' : 'motions')
            : 'No free rigid motion with contacts engaged · check actual contact states';
      detail.append(title);
      for (const label of modes.free ?? []) {
        const badge = document.createElement('span');
        badge.textContent = label;
        detail.append(badge);
      }
      if (modes.coupled) detail.append(' + ' + modes.coupled + ' combined');
      if (modes.reason) detail.append(' · ' + modes.reason);
      else if (modes.count) detail.append(' · Global axes · rotations about N' + modes.origin);
      for (const r of visible) {
        const tr = tbody.insertRow();
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'N' + r.id;
        button.onclick = () => {
          if (valid()) locate(r.id);
        };
        const node = tr.insertCell();
        node.append(button);
        if (r.tag) node.append(' ' + r.tag);
        tr.insertCell().textContent = ['Isolated', 'End', 'On line'][r.degree] ?? 'Branch';
        const type = tr.insertCell();
        type.textContent = r.support === 'lineStop' ? 'Line stop' : r.support[0].toUpperCase() + r.support.slice(1);
        if (r.degree === 1 && r.support === 'free') type.className = 'ib-free';
        tr.insertCell().textContent = r.head === 'reservoir' ? 'Fixed head' : r.head === 'tank' ? 'Tank' : '—';
        tr.insertCell().textContent = r.positionM.map((x) => x.toFixed(3)).join(' · ');
      }
    }
    if (!tbody.rows.length) tbody.insertRow().insertCell().textContent = 'No matching points.';
    root.querySelector('.ib-points')!.scrollTop = 0;
  };
  search.oninput = select.onchange = draw;
  draw();
  const run = root.querySelector<HTMLButtonElement>('.ib-action button')!;
  const output = root.querySelector<HTMLElement>('.ib-output')!;
  let worker: Worker | undefined;
  function stop() {
    worker?.terminate();
    worker = undefined;
    run.textContent = 'Check support loads';
  }
  run.disabled = !live;
  run.onclick = () => {
    if (!valid()) return;
    output.hidden = false;
    update();
    if (worker) {
      stop();
      output.textContent = 'Check cancelled.';
      return;
    }
    output.textContent = 'Checking the current network…';
    const job = new Worker(new URL('./import-audit.worker.ts', import.meta.url), { type: 'module' });
    worker = job;
    run.textContent = 'Cancel';
    job.onerror = () => {
      if (worker === job) {
        stop();
        output.textContent = 'Support check unavailable.';
      }
    };
    job.onmessage = ({ data }) => {
      if (worker !== job) return;
      stop();
      if (!valid()) {
        output.textContent = 'Model changed. Reopen the review.';
        return;
      }
      if (data.error) {
        output.textContent = data.error;
        return;
      }
      const checks: BoundaryChecks = data.checks;
      update(checks);
      output.replaceChildren();
      for (const item of checks) {
        const row = document.createElement('div');
        const title = document.createElement('strong');
        title.textContent =
          item.conditionId +
          ' · ' +
          (item.issue
            ? 'Load sheet unavailable'
            : item.supports + (item.supports === 1 ? ' support row computed' : ' support rows computed'));
        row.append(title);
        if (item.failedCase) {
          const stage = document.createElement('div');
          stage.textContent = 'Stopped at ' + item.failedCase.replace('mu = 0', 'without friction');
          row.append(stage);
        }
        if (item.diagnosis) {
          const hint = document.createElement('div');
          hint.className = 'ib-diagnosis';
          hint.textContent = item.diagnosis.message;
          if (item.diagnosis.kind === 'seatBalance' && live) {
            const id = item.diagnosis.nodes[0];
            const jump = document.createElement('button');
            jump.type = 'button';
            jump.className = 'btn';
            jump.textContent = 'Locate N' + id;
            jump.onclick = () => {
              if (valid()) locate(id);
            };
            hint.append(' ', jump);
          }
          row.append(hint);
        } else if (item.issue && /mechanism/i.test(item.issue)) {
          const hint = document.createElement('div');
          hint.textContent = 'Check free movement, disconnected piping and stiffness contrasts.';
          row.append(hint);
        }
        const messages = [...(item.issue ? [item.issue] : []), ...(item.warnings ?? [])];
        if (messages.length) {
          const details = document.createElement('details'),
            label = document.createElement('summary');
          label.textContent = 'Solver messages (' + messages.length + ')';
          details.append(label);
          for (const msg of messages) {
            const line = document.createElement('div');
            line.textContent = msg;
            details.append(line);
          }
          row.append(details);
        }
        output.append(row);
      }
      output.append('This check covers the modelled restraints only. Verify source assumptions separately.');
    };
    job.postMessage({ format: 'boundaries', net: network });
  };
  const stopTrials = live ? trialEditor(root, network, valid, updateTrials) : undefined;
  return () => {
    stop();
    stopTrials?.();
  };
}
