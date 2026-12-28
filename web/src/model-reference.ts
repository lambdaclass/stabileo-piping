/** Exact references use current model IDs. An edge ID is not a source file record number. */
export function modelReference(input: string) {
  const term = input.trim().toLowerCase();
  const id = /^([ne])(\d+)$/.exec(term);
  if (id) {
    const value = Number(id[2]);
    const node = id[1] === "n" ? value : undefined;
    return {
      node, pair: false,
      matches: (edge: { edgeId: number; from: number; to: number }) =>
        node === undefined ? edge.edgeId === value : edge.from === node || edge.to === node,
    };
  }
  const pair = /^n?(\d+)\s*(->|→|>|-)\s*n?(\d+)$/.exec(term);
  if (!pair) return undefined;
  const a = Number(pair[1]), b = Number(pair[3]);
  return {
    node: undefined, pair: true,
    matches: (edge: { from: number; to: number }) =>
      (edge.from === a && edge.to === b) || (pair[2] === "-" && edge.from === b && edge.to === a),
  };
}
