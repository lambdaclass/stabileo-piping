/**
 * Review comments exchanged as a JSON file between the offline viewer and the workbench.
 *
 * A comment is tied to one revision by the SHA-256 fingerprint of the solved network and to one
 * node or run by an anchor (ID, name and geometry). It is only located again when both match, so a
 * renumbered or edited model never receives a comment meant for another item.
 */

export const COMMENTS_FORMAT = "stabileo-piping-review-comments";
export const COMMENTS_VERSION = 1;
const MAX_TEXT = 4000;
export const MAX_COMMENTS = 1000;
export const MAX_COMMENT_BYTES = 32 * 1024 * 1024;

type Vec3 = [number, number, number];

export interface ItemAnchor {
  kind: "node" | "edge";
  id: number;
  name: string;
  /** Node coordinates, m. */
  position?: Vec3;
  /** Run end nodes. */
  from?: number;
  to?: number;
}

export interface ReviewComment {
  id: string;
  created: string;
  author: string;
  text: string;
  anchor: ItemAnchor;
  /** Operating condition ID shown when the comment was written. */
  condition: string;
  camera: { eye: Vec3; target: Vec3; orthographic?: boolean; zoom?: number };
  isolated: boolean;
}

export interface CommentFile {
  format: typeof COMMENTS_FORMAT;
  formatVersion: typeof COMMENTS_VERSION;
  exported: string;
  project: string;
  revision: { fingerprint: string; label: string };
  comments: ReviewComment[];
}

/** The parts of a model that comments are checked against. */
export interface CommentModel {
  fingerprint: string;
  nodes: { id: number; name?: string; position: number[] }[];
  edges: { id: number; name?: string; from: number; to: number }[];
  conditions: { id: string }[];
}

export function anchorOf(model: Pick<CommentModel, "nodes" | "edges">, item: { kind: "node" | "edge"; id: number }): ItemAnchor {
  if (item.kind === "node") {
    const n = model.nodes.find(x => x.id === item.id);
    if (!n) throw new Error("Unknown node N" + item.id + ".");
    return { kind: "node", id: n.id, name: n.name ?? "", position: [n.position[0], n.position[1], n.position[2]] };
  }
  const e = model.edges.find(x => x.id === item.id);
  if (!e) throw new Error("Unknown run E" + item.id + ".");
  return { kind: "edge", id: e.id, name: e.name ?? "", from: e.from, to: e.to };
}

export function anchorLabel(anchor: ItemAnchor) {
  return (anchor.kind === "node" ? "N" : "E") + anchor.id + (anchor.name ? " · " + anchor.name : "");
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isVec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(x => typeof x === "number" && Number.isFinite(x));
const str = (v: unknown, field: string, max = 400) => {
  if (typeof v !== "string") throw new Error("Invalid comment file: " + field + " must be text.");
  if (v.length > max) throw new Error("Invalid comment file: " + field + " is too long.");
  return v;
};

/** Strict reader: anything unexpected rejects the whole file rather than guessing. */
export function parseCommentFile(text: string): CommentFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Not a review comment file: the content is not JSON.");
  }
  if (!isObject(raw) || raw.format !== COMMENTS_FORMAT) throw new Error("Not a Stabileo Piping review comment file.");
  if (raw.formatVersion !== COMMENTS_VERSION) throw new Error("Unsupported comment file version " + String(raw.formatVersion) + ".");
  const revision = raw.revision;
  if (!isObject(revision) || typeof revision.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(revision.fingerprint))
    throw new Error("Invalid comment file: missing revision fingerprint.");
  if (!Array.isArray(raw.comments) || raw.comments.length > MAX_COMMENTS) throw new Error("Invalid comment file: comments must be a list.");
  const ids = new Set<string>();
  const comments = raw.comments.map((c, k): ReviewComment => {
    const at = "comment " + (k + 1);
    if (!isObject(c) || !isObject(c.anchor) || !isObject(c.camera)) throw new Error("Invalid comment file: " + at + " is incomplete.");
    const a = c.anchor;
    if ((a.kind !== "node" && a.kind !== "edge") || !Number.isSafeInteger(a.id)) throw new Error("Invalid comment file: " + at + " has no item.");
    const anchor: ItemAnchor = { kind: a.kind, id: a.id as number, name: str(a.name, at + " name") };
    if (a.kind === "node") {
      if (!isVec(a.position)) throw new Error("Invalid comment file: " + at + " has no node position.");
      anchor.position = a.position;
    } else {
      if (!Number.isSafeInteger(a.from) || !Number.isSafeInteger(a.to)) throw new Error("Invalid comment file: " + at + " has no run ends.");
      anchor.from = a.from as number;
      anchor.to = a.to as number;
    }
    if (!isVec(c.camera.eye) || !isVec(c.camera.target)) throw new Error("Invalid comment file: " + at + " has no view.");
    const id = str(c.id, at + " id", 80);
    if (!id || ids.has(id)) throw new Error("Invalid comment file: missing or repeated comment ID.");
    ids.add(id);
    const { eye, target, zoom } = c.camera;
    const distance = Math.hypot(...eye.map((v, i) => v - target[i]));
    if (!Number.isFinite(distance) || !distance || (zoom !== undefined &&
      (typeof zoom !== "number" || !Number.isFinite(zoom) || zoom < 1e-9 || zoom > 1e9)))
      throw new Error("Invalid comment file: invalid camera pose.");
    return {
      id, created: str(c.created, at + " date", 40), author: str(c.author, at + " author", 120),
      text: str(c.text, at + " text", MAX_TEXT), anchor, condition: str(c.condition, at + " case", 200),
      camera: { eye, target, ...(zoom === undefined ? {} : { zoom, orthographic: c.camera.orthographic === true }) }, isolated: c.isolated === true,
    };
  });
  return {
    format: COMMENTS_FORMAT, formatVersion: COMMENTS_VERSION,
    exported: str(raw.exported, "export date", 40), project: str(raw.project, "project"),
    revision: { fingerprint: revision.fingerprint, label: str(revision.label, "revision label") },
    comments,
  };
}

export interface CheckedComment {
  comment: ReviewComment;
  /** True when the item can be selected in this model. */
  located: boolean;
  /** True when the operating case exists in this model. */
  caseFound: boolean;
  reason?: string;
}

/** Decide, comment by comment, whether it can be located in `model` without reassociation. */
export function checkComments(file: CommentFile, model: CommentModel) {
  const sameRevision = file.revision.fingerprint === model.fingerprint;
  const conditions = new Set(model.conditions.map(c => c.id));
  const comments = file.comments.map((comment): CheckedComment => {
    const caseFound = conditions.has(comment.condition);
    if (!sameRevision) return { comment, located: false, caseFound, reason: "Different revision. Not located." };
    const a = comment.anchor;
    if (a.kind === "node") {
      const n = model.nodes.find(x => x.id === a.id);
      if (!n) return { comment, located: false, caseFound, reason: "Node N" + a.id + " is not in this model." };
      if ((n.name ?? "") !== a.name || !n.position.every((x, k) => Math.abs(x - a.position![k]) <= 1e-9))
        return { comment, located: false, caseFound, reason: "N" + a.id + " has a different name or position." };
    } else {
      const e = model.edges.find(x => x.id === a.id);
      if (!e) return { comment, located: false, caseFound, reason: "Run E" + a.id + " is not in this model." };
      if ((e.name ?? "") !== a.name || e.from !== a.from || e.to !== a.to)
        return { comment, located: false, caseFound, reason: "E" + a.id + " has a different name or end nodes." };
    }
    return { comment, located: true, caseFound, reason: caseFound ? undefined : "Case " + comment.condition + " is not in this model." };
  });
  return { sameRevision, comments };
}

export function newCommentId(now = Date.now(), random = Math.random) {
  return "c-" + now.toString(36) + "-" + Math.floor(random() * 0x100000000).toString(36);
}

export function commentFile(project: string, revision: { fingerprint: string; label: string }, comments: ReviewComment[], exported = new Date().toISOString()): CommentFile {
  return { format: COMMENTS_FORMAT, formatVersion: COMMENTS_VERSION, exported, project, revision, comments };
}
