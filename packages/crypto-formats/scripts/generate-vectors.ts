// SPDX-License-Identifier: AGPL-3.0-or-later
// Regenerates tests/vectors.json. Run only when a format deliberately changes:
//   bun run scripts/generate-vectors.ts
import { writeFileSync } from 'node:fs';
import { buildVectors } from '../tests/vector-inputs.js';

writeFileSync(
  new URL('../tests/vectors.json', import.meta.url),
  `${JSON.stringify(buildVectors(), null, 2)}\n`,
);
console.log('tests/vectors.json written');
