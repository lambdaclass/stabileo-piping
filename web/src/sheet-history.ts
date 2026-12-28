// Native text undo spans fields but misses spreadsheet pastes and fills.
// Grid edits must move through the same snapshots as the toolbar buttons.
export function bindSheetHistory(dialog: HTMLDialogElement, undo: HTMLButtonElement, redo: HTMLButtonElement) {
  const textField = (target: EventTarget | null) => target instanceof HTMLInputElement &&
    !target.closest("tbody") && ["text", "search", "number"].includes(target.type);
  function handle(event: Event, forward: boolean) {
    if (textField(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    // After the filter runs out of native edits, Chromium can send beforeinput
    // to an earlier grid field even though focus is still in the filter.
    if (textField(document.activeElement)) return;
    (forward ? redo : undo).click();
  }
  dialog.addEventListener("keydown", event => {
    if (event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (key === "z" || key === "y") handle(event, key === "y" || event.shiftKey);
  }, true);
  dialog.addEventListener("beforeinput", event => {
    if (event.inputType === "historyUndo" || event.inputType === "historyRedo")
      handle(event, event.inputType === "historyRedo");
  }, true);
}

export function sheetHistory<T>(dialog: HTMLDialogElement, undo: HTMLButtonElement, redo: HTMLButtonElement,
    snapshot: () => T, restore: (state: T) => void) {
  const back: T[] = [], forward: T[] = [];
  const sync = () => {
    undo.disabled = !back.length;
    redo.disabled = !forward.length;
  };
  function step(from: T[], to: T[]) {
    if (!from.length) return;
    to.push(snapshot());
    restore(from.pop()!);
    sync();
  }
  undo.onclick = () => step(back, forward);
  redo.onclick = () => step(forward, back);
  bindSheetHistory(dialog, undo, redo);
  sync();
  return () => {
    if (back.length >= 40) back.shift();
    back.push(snapshot());
    forward.length = 0;
    sync();
  };
}
