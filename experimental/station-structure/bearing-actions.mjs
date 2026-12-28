const finite = (v, length) => Array.isArray(v) && v.length === length && v.every(Number.isFinite);
// The HX-201 sheet reports positive normal compression on the pipe, but
// the tangential components already have the pipe-on-support convention.
// Check the guide stops separately before comparing against the net load.
export function bearingActions(gaps, node, state, load) {
  const fail = () => {
    throw Error("Inconsistent operating contact at N" + node);
  };
  const face = (y, z) => {
    const rows = gaps.filter(
      (g) => g.normal?.length === 3 && g.normal[0] === 0 && g.normal[1] === y && g.normal[2] === z,
    );
    if (rows.length !== 1) fail();
    const g = rows[0],
      a = g.operating;
    if (
      !a ||
      !Number.isFinite(a.normalKn) ||
      a.normalKn < 0 ||
      !["closed", "open"].includes(a.status) ||
      !finite(a.frictionKn, 2) ||
      (a.status === "open" && a.normalKn > 1e-6)
    )
      fail();
    if (
      z &&
      (a.status !== state || g.frictionCoefficient !== 0.3 || JSON.stringify(g.frictionAxes) !== "[[1,0,0],[0,1,0]]")
    )
      fail();
    if (!z && (g.frictionCoefficient || g.frictionAxes?.length)) fail();
    if (Math.hypot(...a.frictionKn) > (g.frictionCoefficient ?? 0) * a.normalKn + 1e-6) fail();
    return a;
  };
  if (gaps.length !== (node === 12 ? 3 : 1)) fail();
  const bearing = face(0, 1);
  const positive = node === 12 ? face(1, 0).normalKn : 0;
  const negative = node === 12 ? face(-1, 0).normalKn : 0;
  if (Math.min(positive, negative) > 1e-6) fail();
  const [fx, fy] = bearing.frictionKn;
  const guideYKn = negative - positive;
  if ([fx, fy + guideYKn, -bearing.normalKn].some((v, i) => Math.abs(v - load[i]) > 1e-6)) fail();
  return { state, normalKn: bearing.normalKn, frictionKn: [fx, fy], guideYKn };
}
