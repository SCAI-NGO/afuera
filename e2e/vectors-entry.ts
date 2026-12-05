// SPDX-License-Identifier: AGPL-3.0-or-later
// Browser entry for the format vectors: computes them with the browser build.
import { buildVectors } from '../packages/crypto-formats/tests/vector-inputs.js';

(window as unknown as { __vectors: unknown }).__vectors = buildVectors();
