import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = process.env.CLAUDE_MEM_EXT_DIST_DIR
  ? resolve(process.env.CLAUDE_MEM_EXT_DIST_DIR)
  : resolve(__dirname, "dist");

mkdirSync(outDir, { recursive: true });

await Promise.all([
  esbuild.build({
    entryPoints: [resolve(__dirname, "src/background.ts")],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["chrome116"],
    outfile: resolve(outDir, "background.js"),
    sourcemap: false,
    minify: false
  }),
  esbuild.build({
    entryPoints: [resolve(__dirname, "src/content.ts")],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["chrome116"],
    outfile: resolve(outDir, "content.js"),
    sourcemap: false,
    minify: false
  }),
  esbuild.build({
    entryPoints: [resolve(__dirname, "src/popup.ts")],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["chrome116"],
    outfile: resolve(outDir, "popup.js"),
    sourcemap: false,
    minify: false
  })
]);

copyFileSync(resolve(__dirname, "src/popup.html"), resolve(outDir, "popup.html"));
copyFileSync(resolve(__dirname, "src/popup.css"), resolve(outDir, "popup.css"));

console.log(`Built MV3 extension bundle into ${outDir}`);
