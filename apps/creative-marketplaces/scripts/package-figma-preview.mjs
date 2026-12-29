import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { FIGMA_LOCAL_ORIGIN as origin } from '@minds/creative-review';
import { uiPackage, vueDefines } from './ui-package.mjs';

const local = process.argv.includes('--local');
const output = local ? 'dist' : 'dist/offline';
const folder = 'Minds';
const dest = output + '/' + folder;
await mkdir(dest, { recursive: true });

// Both development packages replace the same registered Minds plugin.
const { name, id, api, editorType, documentAccess, main, ui } = JSON.parse(await readFile('../figma/manifest.json', 'utf8'));
assert(typeof id === 'string' && /^\d+$/.test(id), 'Missing or invalid Figma plugin ID');
assert.equal(name, folder);
assert(main === 'code.js' && ui === 'ui.html');
const manifest = {
  name, id, api, editorType, documentAccess, main, ui,
  networkAccess: { allowedDomains: ['none'], ...(local ? { devAllowedDomains: [origin] } : {}) },
};

// Build separate entry points. The demo has no login, write or gateway handlers.
const host = await build({
  ...(local ? { entryPoints: ['src/figma-local-main.ts'] } : { stdin: { resolveDir: process.cwd(), contents: "import { startPanel } from './src/figma-selection'; startPanel();" } }),
  bundle: true, format: 'iife', target: 'es2017', write: false,
});
const figma = uiPackage(process.env.FIGMA_UI_ROOT);
const panel = await build({
  entryPoints: [local ? 'src/figma-local.js' : 'browser/figma-preview.mjs'], write: false, bundle: true, format: 'iife',
  loader: { '.webp': 'dataurl' },
  target: 'es2022', plugins: [figma.vuePlugin], define: vueDefines,
});
const css = await figma.sharedStyles('body{padding:0}');
const script = panel.outputFiles[0].text.replaceAll('</script', '<\\/script');
assert(script.includes('Evaluate design') && !script.includes('Refresh connection'));
assert(!script.includes('CreativeReviewClient') && !script.includes('/integrations/creative'));
const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="connect-src 'none'; img-src data: blob:; font-src data:">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${manifest.name}</title><style>${css}</style><main></main><script>${script}</script></html>`;

await writeFile(dest + '/' + main, host.outputFiles[0].text);
await writeFile(dest + '/' + ui, html);
await writeFile(dest + '/manifest.json', JSON.stringify(manifest, null, 2));
const entries = ['manifest.json', main, ui].map(file => folder + '/' + file);
if (local) {
  assert(host.outputFiles[0].text.includes(origin) && host.outputFiles[0].text.includes('/review') && !script.includes('/study') && !script.includes('/upload'));
  assert(!host.outputFiles[0].text.includes('setPluginData'));
  const starter = folder + '/Minds-start.command';
  await copyFile('scripts/Minds-start.command', 'dist/' + starter);
  await chmod('dist/' + starter, 0o755);
  entries.push(starter);
}
const archive = execFileSync('zip', ['-q', '-X', '-', ...entries], { cwd: output, maxBuffer: 8 * 1024 * 1024 });
await writeFile(dest + '.zip', archive);
console.log('Figma development plugin: ' + dest + '.zip');
