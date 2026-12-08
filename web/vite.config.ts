import { defineConfig } from "vite";

export default defineConfig({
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
