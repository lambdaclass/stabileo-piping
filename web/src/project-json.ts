/** JSON.parse keeps the last occurrence of a repeated property. Before using
 * its result for a preview or rewriting inputs, check the original keys.
 * The caller has already parsed valid JSON. Only strings, braces and colons
 * matter here. Avoid rebuilding large result arrays or decoding their values. */
export function checkUniqueProjectKeys(text: string): void {
  const objects: Set<string>[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{") objects.push(new Set());
    else if (ch === "}") objects.pop();
    else if (ch === '"') {
      const start = i;
      let escaped = false;
      while (++i < text.length && text[i] !== '"') {
        if (text[i] === "\\") { escaped = true; i++; }
      }
      let next = i + 1;
      while (text.charCodeAt(next) <= 32) next++;
      if (text[next] !== ":") continue;
      const key: string = escaped ? JSON.parse(text.slice(start, i + 1)) : text.slice(start + 1, i);
      const fields = objects.at(-1)!;
      if (fields.has(key))
        throw Error(`Duplicate JSON field "${key.slice(0, 80)}". Check the original project before reopening.`);
      fields.add(key);
    }
  }
}
