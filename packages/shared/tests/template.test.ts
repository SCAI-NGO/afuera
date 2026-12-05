// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from 'bun:test';
import {
  isPlainOrigin,
  mirrorPattern,
  parseTemplatesYaml,
  pinFromTemplate,
  renderInjectValue,
  templatesToYaml,
  validateTemplate,
} from '../src/index.js';

const EXAMPLE_YAML = `
slug: example-com
displayName: Example API
description: Short text shown in the catalogue
upstream:
  origin: https://api.example.com
  basePath: /
allow:
  methods: [GET, POST]
  pathPrefixes: [/v1/]
  maxRequestBodyMb: 50
  streaming: true
fields:
  - key: token
    label: API token
    type: secret
    required: true
    help: "Find it under Settings → API in your Example account."
    pattern: "^[A-Za-z0-9_-]{20,}$"
inject:
  - in: header
    name: x-example-token
    value: "APIKEY {{token}}"
inboundAuth:
  mirrorInject: true
stripRequestHeaders: [cookie]
rateLimit:
  perTokenPerMinute: 60
  perUserPerDay: 5000
`;

describe('templates', () => {
  test('the brief example parses and round-trips through YAML', () => {
    const parsed = parseTemplatesYaml(EXAMPLE_YAML);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const again = parseTemplatesYaml(templatesToYaml(parsed.templates));
    expect(again).toEqual(parsed);
  });

  test('defaults are filled in', () => {
    const r = parseTemplatesYaml(`
slug: minimal
displayName: Minimal
upstream: { origin: "https://api.example.net" }
allow: { methods: [GET], pathPrefixes: [/] }
fields: [{ key: key, label: Key, type: secret }]
inject: [{ in: query, name: key, value: "{{key}}" }]
`);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = r.templates[0]!;
    expect(t.upstream.basePath).toBe('/');
    expect(t.rateLimit).toEqual({ perTokenPerMinute: 60, perUserPerDay: 5000 });
    expect(t.inboundAuth.mirrorInject).toBe(false);
    expect(t.allow.streaming).toBe(true);
  });

  test('origins with paths, credentials or queries are refused', () => {
    expect(isPlainOrigin('https://api.example.com')).toBe(true);
    expect(isPlainOrigin('https://api.example.com:8443')).toBe(true);
    for (const bad of [
      'https://api.example.com/',
      'https://api.example.com/v1',
      'https://u:p@api.example.com',
      'https://api.example.com?x=1',
      'ftp://api.example.com',
      'javascript:alert(1)',
    ]) {
      expect(isPlainOrigin(bad)).toBe(false);
    }
  });

  test('reserved slugs, unknown placeholders and managed headers are refused', () => {
    const base = {
      displayName: 'X',
      upstream: { origin: 'https://api.example.com' },
      allow: { methods: ['GET'], pathPrefixes: ['/'] },
      fields: [{ key: 'token', label: 'T', type: 'secret' }],
    };
    expect(
      validateTemplate({
        ...base,
        slug: 'api',
        inject: [{ in: 'header', name: 'x', value: '{{token}}' }],
      }).ok,
    ).toBe(false);
    expect(
      validateTemplate({
        ...base,
        slug: 'ok',
        inject: [{ in: 'header', name: 'x', value: '{{nope}}' }],
      }).ok,
    ).toBe(false);
    expect(
      validateTemplate({
        ...base,
        slug: 'ok',
        inject: [{ in: 'header', name: 'Host', value: '{{token}}' }],
      }).ok,
    ).toBe(false);
    expect(
      validateTemplate({
        ...base,
        slug: 'ok',
        inject: [{ in: 'header', name: 'x', value: '{{token}}' }],
      }).ok,
    ).toBe(true);
  });

  test('injection values render and mirror patterns extract a token', () => {
    expect(renderInjectValue('APIKEY {{token}}', { token: 'abc' })).toBe('APIKEY abc');
    const token = 'A'.repeat(64);
    expect(mirrorPattern('APIKEY {{token}}').exec(`APIKEY ${token}`)?.[1]).toBe(token);
    expect(mirrorPattern('APIKEY {{token}}').exec(`Bearer ${token}`)).toBeNull();
    expect(mirrorPattern('{{token}}').exec(token)?.[1]).toBe(token);
  });

  test('the pin carries origin, base path and injection', () => {
    const r = parseTemplatesYaml(EXAMPLE_YAML);
    if (!r.ok) throw new Error('fixture');
    expect(pinFromTemplate(r.templates[0]!)).toEqual({
      origin: 'https://api.example.com',
      basePath: '/',
      inject: [{ in: 'header', name: 'x-example-token', value: 'APIKEY {{token}}' }],
    });
  });

  test('YAML aliases are refused (no billion laughs)', () => {
    const r = parseTemplatesYaml('a: &a [1,2]\nb: *a\n');
    expect(r.ok).toBe(false);
  });
});
