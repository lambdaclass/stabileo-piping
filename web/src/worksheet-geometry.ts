/** The importer accepted these inputs but the coupled calculation failed.
 * Keep that distinction visible even on the pipe schedule tab. */
export function geometryNotice(dialog: HTMLDialogElement, apply: HTMLButtonElement) {
  const notice = document.createElement("div");
  notice.className = "worksheet-geometry";
  notice.id = dialog.id + "-geometry";
  notice.textContent = "Geometry only · No results. Apply checks the inputs and attempts a solve. Valid geometry can be saved even if the calculation still fails.";
  dialog.querySelector("header")!.after(notice);
  dialog.setAttribute("aria-describedby", notice.id);
  apply.textContent = "Check & apply";
}
