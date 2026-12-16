// Compact identity for local viewer references. Never used to authenticate input.
export function signature(data:unknown) {
  const text=JSON.stringify(data);
  let hash=2166136261;
  for(let i=0;i<text.length;i++) hash=Math.imul(hash^text.charCodeAt(i),16777619);
  return (hash>>>0).toString(36);
}
