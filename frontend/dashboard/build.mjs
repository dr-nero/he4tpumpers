// Bundles the Reonic Post-Interview Planner Dashboard into dist/index.html + dist/img/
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

fs.mkdirSync("dist/img", { recursive: true });
fs.writeFileSync("dist/index.html", html);

// Copy prototype compact photos
const protoImgDir = path.resolve("..", "prototype", "assets", "img");
if (fs.existsSync(protoImgDir)) {
  for (const f of fs.readdirSync(protoImgDir)) {
    fs.copyFileSync(path.join(protoImgDir, f), path.join("dist", "img", f));
  }
}

// Copy additional key Reonic fixture photos for Wagner (asbestos/wood cabinet/3x35A/wallbox) and Fischer (modern cabinet/oil/solar thermal/clean meter)
const reonicImgDir = path.resolve("..", "..", "fixtures", "reonic", "images");
const extraPhotos = [
  ["Gemini_Generated_Image_j2dsl7j2dsl7j2ds.jpeg", "asbestos_roof.jpg"],
  ["Gemini_Generated_Image_hsizg1hsizg1hsiz.jpeg", "wood_cabinet.jpg"],
  ["Gemini_Generated_Image_xue694xue694xue6.jpeg", "boiler_tank.jpg"],
  ["Gemini_Generated_Image_jqbxgmjqbxgmjqbx.jpeg", "hak_3x35a.jpg"],
  ["Gemini_Generated_Image_lqvh9llqvh9llqvh.jpeg", "wallbox.jpg"],
  ["Gemini_Generated_Image_qodve7qodve7qodv.jpeg", "lawn_hp.jpg"],
  ["Gemini_Generated_Image_dick59dick59dick.jpeg", "modern_cabinet.jpg"],
  ["Gemini_Generated_Image_r6syotr6syotr6sy.jpeg", "meter_clean.jpg"],
  ["Gemini_Generated_Image_7y7qae7y7qae7y7q.jpeg", "solar_thermal.jpg"],
  ["Gemini_Generated_Image_2lwd9u2lwd9u2lwd.jpeg", "oil_boiler.jpg"],
  ["Gemini_Generated_Image_lvx4omlvx4omlvx4.jpeg", "fischer_roof.jpg"],
  ["Gemini_Generated_Image_nae5z2nae5z2nae5.jpeg", "terrace_scaff.jpg"],
];
if (fs.existsSync(reonicImgDir)) {
  for (const [src, dest] of extraPhotos) {
    const from = path.join(reonicImgDir, src);
    if (fs.existsSync(from)) {
      fs.copyFileSync(from, path.join("dist", "img", dest));
    }
  }
}

console.log("built frontend/dashboard/dist/index.html", (html.length / 1024).toFixed(0) + " KB");
