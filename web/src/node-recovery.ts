import { NodeDraft, nodeColumns, supportColumn } from "./node-sheet.ts";
import { sha256Hex } from "./offline/snapshot.ts";

const digest = (s: string) => sha256Hex(new TextEncoder().encode(s));
export function draftKey(journal: {modelId: string; revision?: number}) {
  return "stabileo-piping.node-draft.v1." + journal.modelId + "." + journal.revision;
}

// This lives in the tab session. The application's autosave remains the last
// accepted model. A revision number alone cannot identify a fork in another tab.
export function draftStore(key: string, snapshot: string) {
  const basis = digest(snapshot);
  const clear = () => sessionStorage.removeItem(key);
  function save(draft: NodeDraft) {
    if (!draft.size && !draft.blanks.size) return clear();
    const data = JSON.stringify({
      key, basis, rows: [...draft], blanks: Array.from(draft.blanks, ([id, columns]) => [id, [...columns]]),
    });
    try {
      sessionStorage.setItem(key, digest(data) + data);
    } catch (error) {
      // Never offer an earlier, partial edit after the latest save failed.
      clear();
      throw error;
    }
  }
  function read(nodes: ReadonlyMap<number,unknown>): NodeDraft | undefined {
    const raw = sessionStorage.getItem(key);
    if (raw === null) return;
    const data = raw.slice(64);
    const invalid = () => { throw Error("Saved worksheet is damaged or belongs to different inputs."); };
    if (digest(data) !== raw.slice(0,64)) return invalid();
    const parsed = JSON.parse(data);
    if (parsed.key !== key || parsed.basis !== basis ||
        !Array.isArray(parsed.rows) || !Array.isArray(parsed.blanks)) return invalid();
    const draft = new NodeDraft();
    for (const pair of parsed.rows) {
      if (!Array.isArray(pair) || pair.length !== 2) return invalid();
      const [id, cells] = pair;
      if (!nodes.has(id) || draft.has(id) || !Array.isArray(cells) || cells.length !== nodeColumns.length ||
          !cells.every(value => typeof value === "string")) return invalid();
      draft.set(id, cells);
    }
    for (const pair of parsed.blanks) {
      if (!Array.isArray(pair) || pair.length !== 2) return invalid();
      const [id, cols] = pair;
      if (!nodes.has(id) || draft.blanks.has(id) || !Array.isArray(cols) || !cols.length ||
          cols.length !== new Set(cols).size || cols.some(j => !Number.isInteger(j) || j <= supportColumn ||
            j >= nodeColumns.length || draft.get(id)?.[j].trim())) return invalid();
      draft.blanks.set(id, new Set(cols));
    }
    if (!draft.size && !draft.blanks.size) return invalid();
    return draft;
  }
  return { save, read, clear };
}

export function bindNodeRecovery(dialog: HTMLDialogElement, nodes: ReadonlyMap<number,unknown>,
    store: ReturnType<typeof draftStore> | undefined, recover: (draft: NodeDraft) => void) {
  const bar = dialog.querySelector<HTMLElement>(".node-recovery")!;
  const note = bar.querySelector("span")!;
  const choice = bar.querySelector("div")!;
  const restore = bar.querySelector<HTMLButtonElement>("[data-action=recover]")!;
  const discard = bar.querySelector<HTMLButtonElement>("[data-action=discard]")!;
  const cancel = dialog.querySelector<HTMLButtonElement>("[data-action=cancel]")!;
  const tools = dialog.querySelector("section")!;
  const grid = dialog.querySelector<HTMLElement>(".sheet-scroll")!;
  let offered: NodeDraft | undefined, pending: NodeDraft | undefined;
  let timer: number | undefined;
  function show(text: string, warning = false) {
    bar.hidden = !text;
    bar.dataset.warning = String(warning);
    note.textContent = text;
  }
  const unavailable = () => show("Draft recovery unavailable. Unsaved edits may be lost on reload.", true);
  function clear() {
    try { store?.clear(); } catch { unavailable(); }
  }
  function flush() {
    window.clearTimeout(timer);
    timer = undefined;
    if (!dialog.open || !store || !pending) return;
    try {
      store.save(pending);
      show(pending.size || pending.blanks.size ? "Draft saved for reload in this tab. Closing this worksheet discards it." : "");
    } catch { unavailable(); }
    pending = undefined;
  }
  function changed(draft: NodeDraft) {
    if (!store) return unavailable();
    pending = draft;
    if (!draft.size && !draft.blanks.size) return flush();
    show("Saving draft in this tab…");
    // Coalesce typing. Page navigation always saves the last complete edit.
    timer ??= window.setTimeout(flush, 200);
  }
  function choose(resume: boolean) {
    const draft = offered;
    offered = undefined;
    tools.inert = grid.inert = false;
    cancel.textContent = "Cancel";
    choice.hidden = true;
    show("");
    if (resume && draft) recover(draft);
    else clear();
    tools.querySelector("input")!.focus();
  }
  if (store) {
    try {
      offered = store.read(nodes);
      if (offered) {
        const count = new Set([...offered.keys(), ...offered.blanks.keys()]).size;
        show("Unapplied draft from this tab · " + count + (count === 1 ? " node." : " nodes.") + " Review before solving.");
        tools.inert = grid.inert = true;
        cancel.textContent = "Later";
        choice.hidden = false;
        restore.onclick = () => choose(true);
        discard.onclick = () => choose(false);
        restore.focus();
      }
    } catch { show("Could not recover a matching draft. The current inputs are unchanged.", true); }
  }
  window.addEventListener("pagehide", flush);
  const onVisibility = () => { if (document.hidden) flush(); };
  document.addEventListener("visibilitychange", onVisibility);
  function close() {
    window.removeEventListener("pagehide", flush);
    document.removeEventListener("visibilitychange", onVisibility);
    window.clearTimeout(timer);
    if (!offered) clear();
    dialog.close();
  }
  dialog.oncancel = event => { event.preventDefault(); close(); };
  return {changed, flush, close};
}
