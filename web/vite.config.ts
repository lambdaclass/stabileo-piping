import { build, defineConfig } from "vite";

export default defineConfig({
  // In dev, ?worker&url points to a module graph served by Vite. A downloaded HTML
  // must also work after Vite exits, so bundle this one entry on demand.
  plugins: [{
    name: "offline-review-dev",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__offline-viewer.js", async (_req, res, next) => {
        try {
          const output = await build({
            configFile: false, root: server.config.root, publicDir: false, logLevel: "error",
            build: {
              write: false, target: "es2022",
              lib: { entry: "src/offline/viewer.ts", name: "ReviewViewer", formats: ["iife"] },
            },
          });
          const result = Array.isArray(output) ? output[0] : output;
          if (!("output" in result)) throw new Error("Missing review viewer bundle.");
          res.setHeader("Content-Type", "application/javascript");
          res.setHeader("Cache-Control", "no-store");
          res.end(result.output[0].code);
        } catch (error) { next(error); }
      });
    },
  }],
  server: {
    port: 5173,
    open: false,
  },
  assetsInclude: ["**/*.wasm"],
  optimizeDeps: {
    exclude: ["./src/wasm/piping_wasm.js"],
  },
  build: {
    target: "es2022",
    sourcemap: true,
  },
});
