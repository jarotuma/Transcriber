// Sestaví celou aplikaci do jediného souboru docs/index.html (bez externích závislostí),
// aby šla otevřít z disku i hostovat na GitHub Pages.
import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const result = await build({
  entryPoints: ['src/main.js'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome110', 'edge110'],
  minify: true,
  legalComments: 'none',
  write: false,
});

const script = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const css = await readFile('src/styles.css', 'utf8');
const template = await readFile('src/index.html', 'utf8');

const html = template
  .replace('/*STYLE*/', () => css)
  .replace('/*SCRIPT*/', () => script);

await mkdir('docs', { recursive: true });
await writeFile('docs/index.html', html);
console.log(`docs/index.html: ${(html.length / 1024).toFixed(0)} kB`);
