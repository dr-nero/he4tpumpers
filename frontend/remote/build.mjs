// Bundles the Reonic Remote Video Call Studio (/remote/) & Homeowner Camera App (/remote/join/:token)
// into a single self-contained dist/index.html + copies demo walkthrough scene images into dist/demo/.
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";

const result = await build({
  entryPoints: ["src/app.jsx"],
  bundle: true,
  minify: true,
  write: false,
  format: "iife",
  target: "es2020",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "warning",
});

const js = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const css = fs.readFileSync("src/styles.css", "utf8");
const template = fs.readFileSync("src/template.html", "utf8");
const html = template
  .replace("/*STYLES*/", () => css)
  .replace("/*APP*/", () => js);

fs.mkdirSync("dist", { recursive: true });
fs.writeFileSync("dist/index.html", html);

// Copy 4 demo walkthrough scene assets from prototype if available
const DEMO_SRC_DIR = path.resolve("../prototype/assets/img");
const DEMO_DST_DIR = path.resolve("dist/demo");
const DEMO_FILES = ["meter.jpg", "hak.jpg", "boiler.jpg", "roof.jpg"];

fs.mkdirSync(DEMO_DST_DIR, { recursive: true });
let copiedCount = 0;
for (const filename of DEMO_FILES) {
  const srcPath = path.join(DEMO_SRC_DIR, filename);
  const dstPath = path.join(DEMO_DST_DIR, filename);
  if (fs.existsSync(srcPath)) {
    fs.copyFileSync(srcPath, dstPath);
    copiedCount += 1;
  }
}

console.log(
  `built frontend/remote/dist/index.html (${(html.length / 1024).toFixed(0)} KB), copied ${copiedCount}/${DEMO_FILES.length} demo images`,
);
