// Bundles the React prototype into one HTML file at dist/index.html and copies the photos next to it.
import { build } from 'esbuild';
import fs from 'node:fs';

const r = await build({
  entryPoints: ['src/app.jsx'], bundle: true, minify: true, write: false, format: 'iife', target: 'es2019',
  jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning',
});
const js = r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const html = fs.readFileSync('src/template.html', 'utf8').replace('/*APP*/', () => js);
fs.mkdirSync('dist/img', { recursive: true });
fs.writeFileSync('dist/index.html', html);
for (const f of fs.readdirSync('assets/img')) fs.copyFileSync(`assets/img/${f}`, `dist/img/${f}`);
console.log('built dist/index.html', (html.length / 1024).toFixed(0) + ' KB');
