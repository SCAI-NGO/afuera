// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Builds the public face into dist/public: three hand-written HTML pages with
// their small scripts under neutral hashed names, and the CO2 decoy page.
// None of it pulls in the React application.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const src = join(root, 'public-face');
const out = join(root, 'dist', 'public');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 's'), { recursive: true });

const entries = ['login', 'invite', 'recover'] as const;
const scripts: Record<string, string> = {};
// One bundle per page: each page loads exactly one script, and the mapping stays obvious.
for (const entry of entries) {
  const result = await Bun.build({
    entrypoints: [join(src, `${entry}.ts`)],
    outdir: join(out, 's'),
    target: 'browser',
    format: 'esm',
    minify: true,
    naming: { entry: '[hash].[ext]', chunk: '[hash].[ext]', asset: '[hash].[ext]' },
  });
  const output = result.outputs.find((o) => o.kind === 'entry-point');
  if (!result.success || !output) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
  scripts[entry] = `/s/${basename(output.path)}`;
}

for (const [page, script] of [
  ['index', 'login'],
  ['invite', 'invite'],
  ['recover', 'recover'],
] as const) {
  const html = readFileSync(join(src, `${page}.html`), 'utf8').replace(
    `{{${script}}}`,
    scripts[script] as string,
  );
  writeFileSync(join(out, `${page}.html`), html);
}

const csv = readFileSync(join(src, 'co2_mm_mlo.csv'), 'utf8')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');
writeFileSync(
  join(out, 'co2.html'),
  `<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n<title>co2_mm_mlo.csv</title>\n</head>\n<body>\n<pre>${csv}</pre>\n</body>\n</html>\n`,
);
console.log(`public face built: ${Object.values(scripts).join(', ')}`);
