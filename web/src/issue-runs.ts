import type { Issue } from "./types.ts";
import { runList } from "./design-check.ts";

/** A single keyboard stop per action even when a check lists thousands of runs. */
export function issueRuns(issue: Issue, source: string, runs: Set<number>, focus: (id: number) => void) {
  const group = runList(issue, runs);
  if (!group) return;
  const { ids, title } = group;
  const row = document.createElement("div");
  row.className = "issue-item grouped-runs " + issue.severity;
  row.innerHTML = `
    <span class="issue-sev"></span><span class="issue-source"></span>
    <span class="issue-element"></span>
    <div class="issue-message">
      <strong></strong>
      <form class="run-locator">
        <button type="button" aria-label="Previous affected run">←</button>
        <input type="text" aria-label="Affected run ID" spellcheck="false" autocomplete="off">
        <button type="button" aria-label="Next affected run">→</button>
        <button type="submit">Locate</button>
        <output aria-live="polite"></output>
      </form>
      <details><summary>Full message</summary><p></p></details>
    </div>`;
  row.querySelector(".issue-sev")!.textContent = {fail:"Fail",warn:"Warning",info:"Info"}[issue.severity];
  row.querySelector(".issue-source")!.textContent = source;
  row.querySelector(".issue-element")!.textContent = ids.length + " runs";
  row.querySelector("strong")!.textContent = title;
  row.querySelector("p")!.textContent = issue.message;
  const form = row.querySelector("form")!;
  const field = form.querySelector("input")!;
  const status = form.querySelector("output")!;
  const [prev, next] = form.querySelectorAll("button");
  let index = 0;
  function display(at: number, locate = true) {
    index = at;
    field.value = "E" + ids[index];
    field.removeAttribute("aria-invalid");
    status.textContent = `${index + 1} of ${ids.length}`;
    prev.disabled = !index;
    next.disabled = index === ids.length - 1;
    if (locate) focus(ids[index]);
  }
  prev.onclick = () => display(index - 1);
  next.onclick = () => display(index + 1);
  form.onsubmit = event => {
    event.preventDefault();
    const id = field.value.trim().match(/^E?(\d+)$/i);
    const at = id ? ids.indexOf(Number(id[1])) : -1;
    if (at >= 0) return display(at);
    field.setAttribute("aria-invalid", "true");
    status.textContent = "Enter an ID in this list.";
    field.focus();
    field.select();
  };
  field.onkeydown = event => {
    if (event.key === "Escape") {
      event.stopPropagation();
      display(index, false);
      field.select();
    }
  };
  display(0, false);
  return row;
}
