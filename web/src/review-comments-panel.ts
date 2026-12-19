import {
  anchorLabel, anchorOf, checkComments, commentFile, newCommentId, parseCommentFile,
  MAX_COMMENT_BYTES, type CommentModel, type ReviewComment,
} from "./offline/comments.ts";
import "./review-comments.css";

type Item = { kind: "node" | "edge"; id: number };
type Camera = ReviewComment["camera"];
type Model = CommentModel & { project: string; label: string };
export interface CommentActions {
  model: () => Promise<Model>;
  selection: () => Item | null;
  condition: () => string | undefined;
  camera: () => Camera;
  valid: () => boolean;
  open: () => void;
  local: () => void;
  download: (name: string, text: string) => void;
  restore: (item: Item, camera: Camera) => { eye: number[]; target: number[] };
}

function button(label: string, run: () => void) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "btn btn-xs";
  b.textContent = label;
  b.onclick = run;
  return b;
}

// Imported files are previews. Saving to this browser always requires an explicit action.
export function reviewCommentsPanel(file: File | undefined, actions: CommentActions) {
  const panel = document.createElement("div");
  panel.className = "review-panel review-comments";
  const toolbar = document.createElement("div");
  toolbar.className = "review-comment-head";
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const list = document.createElement("ol");
  list.className = "review-comment-list";
  panel.append(toolbar, status, list);

  function fail(error: unknown) {
    status.textContent = error instanceof Error ? error.message : String(error);
    status.className = "review-comment-reason";
  }

  async function start() {
    if (file && file.size > MAX_COMMENT_BYTES) throw new Error("Comment file exceeds 32 MiB.");
    const imported = file ? parseCommentFile(await file.text()) : undefined;
    const model = await actions.model();
    if (!panel.isConnected) return;
    const { fingerprint, label } = model;
    const key = "stabileo.piping.comments.v1." + fingerprint;
    const create = (comments: ReviewComment[]) => commentFile(model.project, { fingerprint, label }, comments);
    const read = (text: string | null) => {
      if (!text) return [];
      const saved = parseCommentFile(text);
      if (saved.revision.fingerprint !== fingerprint) throw new Error("The stored comments belong to another revision.");
      return saved.comments;
    };
    let previous = imported ? null : localStorage.getItem(key);
    let comments = imported?.comments ?? read(previous);

    function guard() {
      if (panel.isConnected && actions.valid()) return true;
      fail("Reopen Comments on the solved revision.");
      return false;
    }

    function save(next: ReviewComment[]) {
      if (!guard()) return false;
      try {
        const raw = JSON.stringify(create(next));
        parseCommentFile(raw);
        if (localStorage.getItem(key) !== previous) throw new Error("Comments changed in another tab. Reopen Comments before saving.");
        if (next.length) localStorage.setItem(key, raw);
        else localStorage.removeItem(key);
        previous = next.length ? raw : null;
        comments = next;
        return true;
      } catch (e) {
        fail("Not saved. " + (e instanceof Error ? e.message : String(e)));
        return false;
      }
    }

    const exportButton = button("Export JSON", () => {
      if (guard()) actions.download("review-comments-" + fingerprint.slice(0, 12) + ".json", JSON.stringify(create(comments), null, 2));
    });
    const title = document.createElement("strong");
    toolbar.append(title);
    if (imported) {
      toolbar.append(button("My comments", actions.local));
      const checked = checkComments(imported, model);
      const located = checked.comments.filter(c => c.located && c.caseFound);
      if (located.length) toolbar.append(button("Save matching comments", () => {
        try {
          previous = localStorage.getItem(key);
          const local = read(previous);
          const byId = new Map(local.map(c => [c.id, c]));
          for (const {comment} of located) {
            const old = byId.get(comment.id);
            if (old && JSON.stringify(old) !== JSON.stringify(comment))
              throw new Error("A different comment already uses this ID. Nothing was imported.");
            byId.set(comment.id, comment);
          }
          if (save([...byId.values()])) actions.local();
        } catch (e) { fail(e); }
      }));
    } else {
      toolbar.append(button("Open JSON…", actions.open), exportButton);
      const form = document.createElement("form");
      form.className = "review-compose";
      form.innerHTML = `
        <strong></strong>
        <select aria-label="Review operating condition"></select>
        <input aria-label="Reviewer name" maxlength="120" placeholder="Name (optional)">
        <textarea aria-label="Review comment" rows="1" maxlength="4000" required placeholder="Add an observation about the selection"></textarea>
        <button class="btn btn-xs primary" type="submit">Add comment</button>`;
      const item = form.querySelector("strong")!;
      const message = form.querySelector("textarea")!;
      const author = form.querySelector("input")!;
      const condition = form.querySelector("select")!;
      const add = form.querySelector("button")!;
      for (const c of model.conditions) condition.add(new Option(c.id, c.id));
      const id = actions.condition();
      if (id && model.conditions.some(c => c.id === id)) condition.value = id;
      // Never move a half-written observation to the next item the reviewer picks.
      let draft: { target: Item; camera: Camera } | undefined;
      function sync() {
        const target = draft?.target ?? actions.selection();
        item.textContent = target ? anchorLabel(anchorOf(model, target)) : "Select a node or run";
        item.title = item.textContent;
        message.disabled = !target;
        add.disabled = !target || !condition.value || !message.value.trim();
      }
      panel.addEventListener("selectionchange", sync);
      condition.onchange = sync;
      message.oninput = () => {
        const target = actions.selection();
        if (!message.value.trim()) draft = undefined;
        else if (!draft && target) draft = { target, camera: actions.camera() };
        sync();
      };
      form.onsubmit = e => {
        e.preventDefault();
        if (!draft || add.disabled) return;
        const note = {
          id: newCommentId(), created: new Date().toISOString(), author: author.value.trim(), text: message.value.trim(),
          condition: condition.value, anchor: anchorOf(model, draft.target), camera: draft.camera, isolated: false,
        };
        if (!save([...comments, note])) return;
        message.value = "";
        draft = undefined;
        sync();
        render();
      };
      status.after(form);
      sync();
    }

    function render() {
      const checked = checkComments(imported ?? create(comments), model);
      panel.dataset.revision = checked.sameRevision ? "match" : "mismatch";
      title.textContent = (imported ? "Imported" : "This browser") + " · " + comments.length;
      exportButton.disabled = !comments.length;
      status.className = "";
      status.textContent = !imported
        ? "Saved on this device for revision " + fingerprint.slice(0,12) + ". Export JSON to share. Choose an operating condition for each note."
        : checked.sameRevision
          ? comments.length + " comments for this revision (" + imported.revision.label + "). Reviewer cases are operating conditions. The workbench load case is not changed."
          : "These comments belong to revision " + imported.revision.fingerprint.slice(0, 12) + ". The open model is " + fingerprint.slice(0, 12) + ". Open the matching revision to locate them.";
      list.replaceChildren();
      checked.comments.forEach(({comment, located, reason}, k) => {
        const li = document.createElement("li");
        li.dataset.comment = comment.id;
        const head = document.createElement("div");
        head.className = "review-comment-head";
        const label = document.createElement("b");
        label.textContent = "#" + (k + 1) + " " + anchorLabel(comment.anchor);
        const meta = document.createElement("span");
        meta.textContent = "Case " + comment.condition + (comment.author ? " · " + comment.author : "") + " · " + comment.created.slice(0, 16).replace("T", " ");
        head.append(label, meta);
        if (located) head.append(button("Show in 3D", () => {
          if (!guard()) return;
          const pose = actions.restore({ kind: comment.anchor.kind, id: comment.anchor.id }, comment.camera);
          panel.dataset.restored = comment.id;
          panel.dataset.camera = JSON.stringify({ eye: pose.eye, target: pose.target });
        }));
        if (!imported) head.append(button("Delete", () => {
          if (confirm("Delete this comment from this browser?") && save(comments.filter(c => c.id !== comment.id))) render();
        }));
        const body = document.createElement("p");
        body.textContent = comment.text;
        li.append(head, body);
        if (reason) {
          const why = document.createElement("small");
          why.className = "review-comment-reason";
          why.textContent = reason;
          li.append(why);
        }
        list.append(li);
      });
    }
    render();
  }
  void start().catch(e => {
    fail(e);
    panel.dataset.revision = "invalid";
  });
  return panel;
}
