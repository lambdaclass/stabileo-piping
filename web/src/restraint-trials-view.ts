import { trialKinds, trialScope, type Addition, type TrialInputs, type TrialReport } from './restraint-trials.ts';
import type { PipingNetwork } from './types.ts';

function table(parent: HTMLElement, headers: string[]) {
  const t = document.createElement('table');
  const head = t.createTHead().insertRow();
  for (const name of headers) {
    const th = document.createElement('th');
    th.textContent = name;
    head.append(th);
  }
  parent.append(t);
  const body = t.createTBody();
  return (...cells: string[]) => {
    const tr = body.insertRow();
    for (const text of cells) tr.insertCell().textContent = text;
    return tr;
  };
}

function showResults(output: HTMLElement, report: TrialReport) {
  output.replaceChildren();
  const motions = document.createElement('div');
  motions.className = 'ib-motion-list';
  output.append(motions);
  const summary = table(output, [
    'Layout',
    'Condition',
    'Case',
    'Peak force · kN',
    'Peak moment · kN·m',
    'Open seats',
  ]);
  const details = document.createElement('details');
  details.innerHTML = '<summary>Signed loads by support · global axes</summary>';
  const row = table(details, ['Layout', 'Condition', 'Case', 'Node', 'Fx', 'Fy', 'Fz', 'Mx', 'My', 'Mz', 'Seat']);
  const fmt = (n: number) => (Math.abs(n) < 0.0005 ? '0.000' : n.toFixed(3));
  let unexplained = false;
  for (const { label, checks, modes } of report.layouts) {
    const motion = document.createElement('span');
    const count = modes.reduce((n, c) => n + (c.modes.count ?? 0), 0);
    const complete = modes.every((c) => c.modes.count !== undefined);
    const single = modes.length === 1 ? modes[0].modes : undefined;
    const labels = [...(single?.free ?? []), ...(single?.coupled ? [single.coupled + ' combined'] : [])];
    motion.textContent =
      label +
      ' · ' +
      (complete ? (count === 0 ? '0' : labels.length ? labels.join(', ') : String(count)) : 'Incomplete');
    motions.append(motion);
    if (complete && count === 0 && checks.some((c) => c.issue && !c.diagnosis)) unexplained = true;
    for (const check of checks) {
      if (check.issue) {
        const cell = summary(label, check.conditionId).insertCell();
        cell.colSpan = 4;
        cell.className = 'ib-unavailable';
        cell.textContent =
          'Unavailable' + (check.failedCase ? ' · ' + check.failedCase.replace('mu = 0', 'without friction') : '');
      }
      for (const total of check.totals ?? []) {
        const f = total.peakForce,
          m = total.peakMoment;
        const open = total.rows.filter((r) => r.seat === 'open').map((r) => 'N' + r.nodeId);
        summary(
          label,
          check.conditionId,
          total.id,
          fmt(f.kn) + ' · N' + f.nodeId,
          fmt(m.knm) + ' · N' + m.nodeId,
          [...open, ...(total.rows.some((r) => r.seat === 'unknown') ? ['Unknown'] : [])].join(', ') || '—',
        );
        for (const r of total.rows)
          row(label, check.conditionId, total.id, 'N' + r.nodeId, ...r.load.map(fmt), r.seat ?? '—');
      }
      if (check.diagnosis) {
        const hint = document.createElement('div');
        hint.className = 'ib-diagnosis';
        hint.textContent = label + ' · ' + check.conditionId + ' · ' + check.diagnosis.message;
        output.append(hint);
      }
      const messages = [...(check.issue ? [check.issue] : []), ...(check.warnings ?? [])];
      if (messages.length) {
        const info = document.createElement('details'),
          title = document.createElement('summary');
        title.textContent = label + ' · ' + check.conditionId + ' · Solver messages (' + messages.length + ')';
        info.append(title);
        for (const msg of messages) {
          const line = document.createElement('div');
          line.textContent = msg;
          info.append(line);
        }
        output.append(info);
      }
    }
  }
  motions.prepend('Free rigid motions');
  if (unexplained) {
    const info = document.createElement('div');
    info.className = 'ib-unavailable';
    info.textContent =
      'A sheet failed despite zero free rigid motions in the screen. Check contact opening, internal releases and stiffness in the solver messages.';
    motions.after(info);
  }
  if (details.querySelector('tbody tr')) {
    const scope = document.createElement('div');
    scope.className = 'ib-caption';
    scope.textContent = report.components;
    output.append(scope, details);
  }
}

export function trialEditor(
  root: HTMLElement,
  network: PipingNetwork,
  valid: () => boolean,
  update: (report?: TrialReport) => void,
) {
  const inputs: TrialInputs = { A: [], B: [] };
  const candidates = network.nodes.filter((n) => n.support.kind === 'free');
  const panel = document.createElement('details');
  panel.className = 'ib-trials';
  panel.innerHTML = `<summary>Compare restraint layouts</summary><div class="ib-caption"></div>
    <div class="ib-pair"></div>
    <div class="ib-action"><span>Compare with the current network in every condition.</span>
    <button type="button" class="btn btn-primary" disabled>Run comparison</button></div>
    <div class="ib-report" aria-live="polite"></div>`;
  root.append(panel);
  panel.ontoggle = () => {
    if (panel.open) panel.scrollIntoView({ block: 'nearest' });
  };
  panel.querySelector('.ib-caption')!.textContent = trialScope;
  const run = panel.querySelector('button')!;
  const output = panel.querySelector<HTMLElement>('.ib-report')!;
  let worker: Worker | undefined;
  function stop() {
    worker?.terminate();
    worker = undefined;
    run.textContent = 'Run comparison';
    run.disabled = !(inputs.A.length || inputs.B.length);
  }
  function invalidate() {
    stop();
    update();
    output.replaceChildren();
  }
  if (!candidates.length) {
    panel.querySelector('.ib-action')!.textContent = 'There are no unrestrained points available for a trial.';
    return stop;
  }
  for (const label of ['A', 'B'] as const) {
    const changes = inputs[label];
    const editor = document.createElement('div');
    panel.querySelector('.ib-pair')!.append(editor);
    editor.innerHTML = `<strong>Layout ${label}</strong><div class="ib-entry">
      <select aria-label="Node ${label}"></select>
      <select aria-label="Restraint ${label}"></select>
      <button type="button" class="btn" aria-label="Add to ${label}">Add</button></div>
      <div class="ib-changes"></div>`;
    const [node, kind] = editor.querySelectorAll('select');
    const add = editor.querySelector('button')!;
    const list = editor.querySelector('.ib-changes')!;
    for (const [id, name] of Object.entries(trialKinds)) kind.add(new Option(name, id));
    function refresh() {
      node.replaceChildren(new Option('Free point…', ''));
      const used = new Set(changes.map((c) => c.nodeId));
      for (const n of candidates)
        if (!used.has(n.id))
          node.add(
            new Option(
              'N' +
                n.id +
                (n.name ? ' · ' + n.name : '') +
                ' · ' +
                n.position.map((x) => x.toFixed(2)).join(', ') +
                ' m',
              String(n.id),
            ),
          );
      node.disabled = node.options.length === 1;
      add.disabled = true;
      list.replaceChildren();
      for (const change of changes) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = 'N' + change.nodeId + ' · ' + trialKinds[change.kind] + ' ×';
        remove.setAttribute('aria-label', 'Remove N' + change.nodeId + ' from ' + label);
        remove.onclick = () => {
          changes.splice(changes.indexOf(change), 1);
          refresh();
          invalidate();
        };
        list.append(remove);
      }
    }
    refresh();
    node.onchange = () => {
      add.disabled = !node.value;
    };
    add.onclick = () => {
      if (!node.value || !valid()) return;
      changes.push({ nodeId: Number(node.value), kind: kind.value as Addition['kind'] });
      refresh();
      invalidate();
    };
  }
  run.onclick = () => {
    if (!valid()) return;
    if (worker) {
      invalidate();
      output.textContent = 'Comparison cancelled.';
      return;
    }
    invalidate();
    const job = new Worker(new URL('./import-audit.worker.ts', import.meta.url), { type: 'module' });
    worker = job;
    run.textContent = 'Cancel comparison';
    output.textContent = 'Calculating support loads…';
    job.onerror = () => {
      if (worker !== job) return;
      stop();
      output.textContent = 'Comparison unavailable.';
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
      showResults(output, data.report);
      update(data.report);
      panel.scrollIntoView({ block: 'nearest' });
    };
    job.postMessage({ format: 'restraint-trials', net: network, inputs });
  };
  return stop;
}
