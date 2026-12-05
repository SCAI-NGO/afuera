// SPDX-License-Identifier: AGPL-3.0-or-later

import type { TemplateImportResponse } from '@afuera/shared';
import { templatesToYaml } from '@afuera/shared';
import { useState } from 'react';
import { errorText, useApp } from '../context.js';
import { Button, ConfirmButton, Notice, Panel, Pill, Title, inputClass } from '../ui.js';

const SKELETON = `slug: example-com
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
    help: "Find it under Settings, API in your Example account."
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

/** Service templates: edit as YAML, import and export. */
export function AdminTemplatesPage() {
  const { api, templates, reloadTemplates } = useApp();
  const [editing, setEditing] = useState<{ slug: string | null; yaml: string } | null>(null);
  const [importing, setImporting] = useState<{ yaml: string; replace: boolean } | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(
    null,
  );

  async function save() {
    if (!editing) return;
    setErrors([]);
    const slug = editing.slug ?? editing.yaml.match(/^slug:\s*([a-z0-9-]+)/m)?.[1];
    if (!slug) return setErrors(['slug: missing']);
    if (!editing.slug && templates.some((t) => t.slug === slug)) {
      return setErrors([`slug: "${slug}" exists already; edit it instead`]);
    }
    try {
      await api.call('PUT', `/admin/templates/${slug}`, { yaml: editing.yaml });
      await reloadTemplates();
      setEditing(null);
      setMessage({
        tone: editing.slug ? 'warn' : 'ok',
        text: editing.slug
          ? 'Saved. If origin, base path or injection changed, every user must review the change before their credentials work again.'
          : 'Created.',
      });
    } catch (err) {
      const body = (err as { body?: { errors?: string[] } }).body;
      setErrors(body?.errors ?? [errorText(err)]);
    }
  }

  async function runImport() {
    if (!importing) return;
    setErrors([]);
    try {
      const r = await api.call<TemplateImportResponse>('POST', '/admin/templates/import', {
        yaml: importing.yaml,
        replaceExisting: importing.replace,
      });
      await reloadTemplates();
      setImporting(null);
      setMessage({
        tone: 'ok',
        text: `Imported. created: ${r.created.join(', ') || '-'} · replaced: ${r.replaced.join(', ') || '-'} · skipped: ${r.skipped.join(', ') || '-'}`,
      });
    } catch (err) {
      const body = (err as { body?: { errors?: string[] } }).body;
      setErrors(body?.errors ?? [errorText(err)]);
    }
  }

  function download() {
    const blob = new Blob([templatesToYaml(templates)], { type: 'application/yaml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'templates.yaml';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const errorList = errors.length > 0 && (
    <pre
      className="my-2 whitespace-pre-wrap border border-danger/60 p-2 text-sm text-danger"
      role="alert"
    >
      {errors.join('\n')}
    </pre>
  );

  return (
    <>
      <Title sub="A template describes one upstream service and generates the form users fill in. Users can only reach services that have one.">
        templates
      </Title>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}

      {editing ? (
        <Panel className="mb-4">
          <h2 className="mb-2 text-cyan">
            {editing.slug ? `edit ${editing.slug}` : 'new template'}
          </h2>
          <textarea
            className={`${inputClass} h-[28rem] font-mono text-sm`}
            spellCheck={false}
            value={editing.yaml}
            onChange={(e) => setEditing({ ...editing, yaml: e.target.value })}
            aria-label="template YAML"
          />
          {errorList}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button tone="primary" onClick={save}>
              save
            </Button>
            <Button
              onClick={() => {
                setEditing(null);
                setErrors([]);
              }}
            >
              cancel
            </Button>
          </div>
        </Panel>
      ) : importing ? (
        <Panel className="mb-4">
          <h2 className="mb-2 text-cyan">import YAML</h2>
          <input
            type="file"
            accept=".yaml,.yml,application/yaml,text/yaml"
            className="mb-2 block text-sm"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (file) setImporting({ ...importing, yaml: await file.text() });
            }}
          />
          <textarea
            className={`${inputClass} h-72 font-mono text-sm`}
            spellCheck={false}
            value={importing.yaml}
            placeholder="paste one or more templates, separated by ---"
            onChange={(e) => setImporting({ ...importing, yaml: e.target.value })}
            aria-label="templates to import"
          />
          <label className="my-2 block text-sm">
            <input
              type="checkbox"
              checked={importing.replace}
              onChange={(e) => setImporting({ ...importing, replace: e.target.checked })}
            />{' '}
            replace templates that exist already
          </label>
          {errorList}
          <div className="flex flex-wrap gap-2">
            <Button tone="primary" disabled={!importing.yaml.trim()} onClick={runImport}>
              import
            </Button>
            <Button
              onClick={() => {
                setImporting(null);
                setErrors([]);
              }}
            >
              cancel
            </Button>
          </div>
        </Panel>
      ) : (
        <div className="mb-4 flex flex-wrap gap-2">
          <Button
            tone="primary"
            onClick={() => {
              setMessage(null);
              setEditing({ slug: null, yaml: SKELETON });
            }}
          >
            new template
          </Button>
          <Button
            onClick={() => {
              setMessage(null);
              setImporting({ yaml: '', replace: false });
            }}
          >
            import
          </Button>
          <Button
            disabled={templates.length === 0}
            title={templates.length === 0 ? 'Nothing to export yet.' : undefined}
            onClick={download}
          >
            export all
          </Button>
        </div>
      )}

      <div className="grid gap-3">
        {templates.map((t) => (
          <Panel key={t.slug}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-cyan">{t.displayName}</h2>
              <Pill>/{t.slug}/</Pill>
            </div>
            <p className="my-1 break-all text-xs text-dim">
              {t.upstream.origin}
              {t.upstream.basePath} · {t.allow.methods.join(' ')} · {t.allow.pathPrefixes.join(' ')}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                onClick={() => {
                  setMessage(null);
                  setEditing({ slug: t.slug, yaml: templatesToYaml([t]) });
                }}
              >
                edit
              </Button>
              <ConfirmButton
                label="delete"
                confirm="Delete it? Credentials for it stop working."
                onConfirm={async () => {
                  try {
                    await api.call('DELETE', `/admin/templates/${t.slug}`);
                    await reloadTemplates();
                  } catch (err) {
                    setMessage({ tone: 'error', text: errorText(err) });
                  }
                }}
              />
            </div>
          </Panel>
        ))}
      </div>
    </>
  );
}
