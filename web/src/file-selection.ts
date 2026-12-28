// Supplement normal change handlers on single-file inputs. Chromium can send
// cancel with a new File after another program regenerates the same path,
// even when name, size and timestamp match. Dismissing keeps the same File.
export function onFileReselection(input: HTMLInputElement, replaced: () => void): () => void {
  let selected = input.files?.[0];
  input.addEventListener("change", () => { selected = input.files?.[0]; });
  input.addEventListener("cancel", () => {
    const current = input.files?.[0];
    if (current === selected) return;
    selected = current;
    replaced();
  });
  // A programmatic reset emits neither event.
  return () => {
    input.value = "";
    selected = undefined;
  };
}
