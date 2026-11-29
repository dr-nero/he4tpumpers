// Bundles the Reonic Live On-Site Interview Webapp into a single self-contained dist/index.html
import { build } from "esbuild";
import fs from "node:fs";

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

console.log("built frontend/onsite/dist/index.html", (html.length / 1024).toFixed(0) + " KB");
