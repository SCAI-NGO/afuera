// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The form generated from a template's `fields`. The user sees labels, help
// and validation, never header names or format strings.

import type { ServiceTemplate, TemplateField } from '@afuera/shared';
import { type FormEvent, useState } from 'react';
import { Button, Field, inputClass } from './ui.js';

/** Validates one field value against the template. Returns an error message or null. */
export function fieldError(field: TemplateField, value: string): string | null {
  if (!value) return field.required ? 'Required.' : null;
  if (/[\r\n\0]/.test(value)) return 'Line breaks are not allowed.';
  if (field.type === 'select' && field.options && !field.options.includes(value))
    return 'Choose one of the options.';
  if (field.pattern && !new RegExp(field.pattern).test(value))
    return 'This does not look right for this service.';
  return null;
}

function SecretInput({
  value,
  onChange,
  id,
}: { value: string; onChange: (v: string) => void; id: string }) {
  const [shown, setShown] = useState(false);
  return (
    <span className="flex gap-2">
      <input
        id={id}
        className={inputClass}
        type={shown ? 'text' : 'password'}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <Button onClick={() => setShown(!shown)}>{shown ? 'hide' : 'show'}</Button>
    </span>
  );
}

/** Values of a credential form. */
export interface CredentialValues {
  label: string;
  fields: Record<string, string>;
}

/** The generated credential form, for new credentials and for rotation. */
export function CredentialForm({
  template,
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  template: ServiceTemplate;
  initial?: CredentialValues;
  submitLabel: string;
  onSubmit: (values: CredentialValues) => Promise<void>;
  onCancel: () => void;
}) {
  const [label, setLabel] = useState(initial?.label ?? 'default');
  const [values, setValues] = useState<Record<string, string>>(
    initial?.fields ??
      Object.fromEntries(
        template.fields.map((f) => [f.key, f.type === 'select' ? (f.options?.[0] ?? '') : '']),
      ),
  );
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);

  const errors = Object.fromEntries(
    template.fields.map((f) => [f.key, fieldError(f, values[f.key] ?? '')]),
  );
  const labelError = label.trim() ? null : 'Give it a name, for example "work".';
  const valid = !labelError && Object.values(errors).every((e) => e === null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!valid) return;
    setBusy(true);
    try {
      await onSubmit({ label: label.trim(), fields: values });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate aria-label={`credential for ${template.displayName}`}>
      <Field
        label="name of this credential"
        help="Lets you tell several credentials for one service apart."
        error={touched ? labelError : null}
      >
        <input
          className={inputClass}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          maxLength={60}
        />
      </Field>
      {template.fields.map((f) => {
        const id = `field-${template.slug}-${f.key}`;
        const value = values[f.key] ?? '';
        const set = (v: string) => setValues({ ...values, [f.key]: v });
        return (
          <Field
            key={f.key}
            label={`${f.label}${f.required ? '' : ' (optional)'}`}
            help={f.help}
            error={touched ? errors[f.key] : null}
          >
            {f.type === 'secret' && <SecretInput id={id} value={value} onChange={set} />}
            {f.type === 'text' && (
              <input
                id={id}
                className={inputClass}
                value={value}
                onChange={(e) => set(e.target.value)}
                spellCheck={false}
              />
            )}
            {f.type === 'select' && (
              <select
                id={id}
                className={inputClass}
                value={value}
                onChange={(e) => set(e.target.value)}
              >
                {f.options?.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            )}
          </Field>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" tone="primary" disabled={busy}>
          {submitLabel}
        </Button>
        <Button onClick={onCancel}>cancel</Button>
      </div>
    </form>
  );
}
