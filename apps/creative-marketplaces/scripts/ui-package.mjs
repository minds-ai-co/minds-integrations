import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { parse, compileScript, compileStyleAsync } from '@vue/compiler-sfc';
import { transform } from 'esbuild';
import postcss from 'postcss';
import postcssImport from 'postcss-import';
import tailwindcss from 'tailwindcss';
const require = createRequire(import.meta.url);
const compilerFs = { fileExists: existsSync, readFile: path => readFileSync(path, 'utf8') };
export const vueDefines = { __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false', 'process.env.NODE_ENV': '"production"' };

// Each host needs the CSS, tokens and fonts of the package it actually compiles.
export function uiPackage(localRoot) {
  const uiRoot = localRoot ? resolve(localRoot) : dirname(require.resolve('@minds-ai-co/ui/package.json'));
  const componentStyles = new Map();
  async function stylesheet(path) {
    const source = await readFile(path, 'utf8');
    return source.includes('@import') ? (await postcss([postcssImport()]).process(source, { from: path })).css : source;
  }
  const vuePlugin = {
    name: 'minds-ui-source',
    setup(build) {
      if (localRoot) {
        build.onResolve({ filter: /^@minds-ai-co\/ui\/components\// }, ({ path }) =>
          ({ path: resolve(uiRoot, 'src', path.slice('@minds-ai-co/ui/'.length)) }));
        // A linked worktree may have its own Vue. Use the host runtime for all peers.
        build.onResolve({ filter: /^[^./]/ }, ({ path, resolveDir, kind }) => {
          if (resolveDir.startsWith(uiRoot)) return build.resolve(path, { resolveDir: dirname(fileURLToPath(import.meta.url)), kind });
        });
      }
      build.onLoad({ filter: /\.css$/ }, async ({ path }) => {
        componentStyles.set(path, await stylesheet(path));
        return { contents: '', loader: 'js' };
      });
      build.onLoad({ filter: /\.vue$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8');
        const { descriptor, errors } = parse(source, { filename: path });
        if (errors.length) throw errors[0];
        const id = 'data-v-' + createHash('sha256').update(path.split('/src/').pop()).digest('hex').slice(0, 10);
        const scoped = descriptor.styles.some(style => style.scoped);
        const compiled = compileScript(descriptor, { id, inlineTemplate: true, fs: compilerFs, genDefaultAs: '__sfc__' });
        for (const [index, style] of descriptor.styles.entries()) {
          const filename = style.src ? resolve(dirname(path), style.src) : path;
          const source = style.src ? await stylesheet(filename) : style.content;
          const result = await compileStyleAsync({ source, filename, id, scoped: style.scoped });
          if (result.errors.length) throw result.errors[0];
          const key = style.src && !style.scoped ? filename : path + '#' + index;
          componentStyles.set(key, result.code);
        }
        const scope = scoped ? `__sfc__.__scopeId = '${id}';` : '';
        return { contents: compiled.content + '\n' + scope + '\nexport default __sfc__;', loader: 'ts', resolveDir: dirname(path) };
      });
    },
  };
  async function sharedStyles(hostStyles) {
    const entry = resolve(uiRoot, 'src/styles/widget.css');
    const css = `${await readFile(entry, 'utf8')}\n${[...componentStyles.values()].join('\n')}\n${hostStyles}`;
    const result = await postcss([postcssImport(), tailwindcss({ presets: [require(resolve(uiRoot, 'tailwind-preset.cjs'))],
      content: [resolve(uiRoot, 'src/components/**/*.{vue,ts}'), resolve(dirname(fileURLToPath(import.meta.url)), '../src/**/*.{vue,js,ts}')],
    })]).process(css, { from: entry });
    // Flatten nested package rules for older embedded Chromium and DOM hosts.
    const { code } = await transform(result.css, { loader: 'css', supported: { nesting: false } });
    return code.replace(/url\(['"]?([^)'"]+\.woff2)['"]?\)/g, (_, path) => `url("data:font/woff2;base64,${readFileSync(resolve(dirname(entry), path)).toString('base64')}")`);
  }
  return { vuePlugin, sharedStyles };
}
