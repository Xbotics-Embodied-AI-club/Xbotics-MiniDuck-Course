import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

/**
 * Copy WASM/MJS runtime sidecars from node_modules into public/vendor/ so the
 * built static site is 100% self-contained with zero external CDN dependencies.
 */
function syncVendorWasm(): Plugin {
  const sync = (root: string) => {
    const vendorDir = resolve(root, "public/vendor");
    const ortOut = resolve(vendorDir, "ort");
    const mjOut = resolve(vendorDir, "mujoco");
    mkdirSync(ortOut, { recursive: true });
    mkdirSync(mjOut, { recursive: true });

    const ortSrc = resolve(root, "node_modules/onnxruntime-web/dist");
    if (existsSync(ortSrc)) {
      for (const f of readdirSync(ortSrc)) {
        if (
          f === "ort-wasm-simd-threaded.wasm" ||
          f === "ort-wasm-simd-threaded.mjs"
        ) {
          copyFileSync(resolve(ortSrc, f), resolve(ortOut, f));
        }
      }
    }

    const mjSrc = resolve(root, "node_modules/@mujoco/mujoco/dist");
    const mjFallback = resolve(root, "node_modules/@mujoco/mujoco");
    const mjDir = existsSync(mjSrc) ? mjSrc : mjFallback;
    if (existsSync(mjDir)) {
      for (const f of readdirSync(mjDir)) {
        if (f.endsWith(".wasm") || f === "mujoco.js" || f === "mujoco_wasm.js") {
          copyFileSync(resolve(mjDir, f), resolve(mjOut, f));
        }
      }
    }
  };

  return {
    name: "sync-vendor-wasm",
    configResolved(cfg) {
      sync(cfg.root);
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [syncVendorWasm()],
  optimizeDeps: {
    exclude: ["@mujoco/mujoco", "onnxruntime-web"],
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
  },
  build: {
    target: "es2022",
    outDir: "dist",
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        remote: resolve(__dirname, "remote.html"),
        dance: resolve(__dirname, "dance.html"),
      },
    },
  },
});
