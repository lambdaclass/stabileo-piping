// Optional separate check outside all input, apply and undo timings. Count
// draws on the actual scene context. Never substitute fake results or skip a draw.
export async function draws(p) {
  return p.evaluate(async () => {
    const canvas = document.querySelector("#viewport-stage > canvas:first-child");
    const gl = canvas?.getContext("webgl2");
    if (!gl || gl.isContextLost()) throw Error("Expected a live WebGL2 canvas");
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await frame();
    let calls = 0;
    const restore = [];
    try {
      for (const key of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"]) {
        const method = gl[key];
        const own = Object.getOwnPropertyDescriptor(gl, key);
        restore.push(() => own ? Object.defineProperty(gl, key, own) : delete gl[key]);
        gl[key] = function(...args) { calls++; return method.apply(this, args); };
      }
      for (let i = 0; i < 4; i++) await frame();
      if (gl.isContextLost()) throw Error("WebGL context lost");
      return calls;
    } finally {
      for (const undo of restore) undo();
    }
  });
}
