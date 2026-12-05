// SPDX-License-Identifier: AGPL-3.0-or-later

import { parseTemplatesYaml } from '@afuera/shared';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { CredentialForm, fieldError } from '../src/credential-form.js';

const parsed = parseTemplatesYaml(`
slug: svc
displayName: Service
upstream: { origin: "https://api.example.com" }
allow: { methods: [GET], pathPrefixes: [/] }
fields:
  - { key: token, label: API token, type: secret, pattern: "^tok_[a-z0-9]{8}$", help: "Under Settings." }
  - { key: region, label: Region, type: select, options: [eu, us] }
  - { key: note, label: Note, type: text, required: false }
inject: [{ in: header, name: x-token, value: "{{token}}" }]
`);
if (!parsed.ok) throw new Error('fixture');
const template = parsed.templates[0]!;

describe('generated credential form', () => {
  test('validates required fields, patterns, options and line breaks', () => {
    const [token, region, note] = template.fields;
    expect(fieldError(token!, '')).toBe('Required.');
    expect(fieldError(token!, 'nope')).toContain('does not look right');
    expect(fieldError(token!, 'tok_abcdefgh')).toBeNull();
    expect(fieldError(token!, 'tok_abc\ndefgh')).toContain('Line breaks');
    expect(fieldError(region!, 'mars')).toContain('Choose');
    expect(fieldError(note!, '')).toBeNull();
  });

  test('renders labels and help, never header names or format strings', () => {
    render(
      <CredentialForm
        template={template}
        submitLabel="save"
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText('API token')).toBeTruthy();
    expect(screen.getByText('Under Settings.')).toBeTruthy();
    expect(screen.getByText('Note (optional)')).toBeTruthy();
    expect(document.body.textContent).not.toContain('x-token');
    expect(document.body.textContent).not.toContain('{{token}}');
  });

  test('does not submit invalid values', () => {
    const onSubmit = vi.fn();
    render(
      <CredentialForm
        template={template}
        submitLabel="store"
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '[store]' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getAllByText('Required.').length).toBeGreaterThan(0);
  });
});
