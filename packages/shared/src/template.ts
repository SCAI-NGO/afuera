// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Service templates: schema, validation, YAML import/export and the pin a
// credential is bound to. Shared by server (validation, proxy) and browser
// (generated forms, pin review).

import type { InjectRule, Pin } from '@afuera/crypto-formats';
import * as v from 'valibot';
import { parseAllDocuments, stringify } from 'yaml';

/** First path segments that can never be a service slug, because the application uses them. */
export const RESERVED_SLUGS = new Set([
  'api',
  'app',
  's',
  'invite',
  'recover',
  'co2',
  'healthz',
  'favicon.ico',
  'robots.txt',
]);

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const FIELD_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;
const PLACEHOLDER_RE = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

/** Headers the gateway manages itself; a template may not inject them. */
const FORBIDDEN_INJECT_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'te',
  'trailer',
  'keep-alive',
  'cookie',
]);

function isValidRegex(source: string): boolean {
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
}

/** Accepts `scheme://host[:port]` and nothing else. */
export function isPlainOrigin(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.username || url.password || url.search || url.hash) return false;
  if (url.pathname !== '/') return false;
  return url.origin === value;
}

const FieldSchema = v.object({
  key: v.pipe(v.string(), v.regex(FIELD_KEY_RE, 'field keys are letters, digits and underscores')),
  label: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  type: v.picklist(['secret', 'text', 'select']),
  required: v.optional(v.boolean(), true),
  help: v.optional(v.pipe(v.string(), v.maxLength(500))),
  pattern: v.optional(
    v.pipe(v.string(), v.check(isValidRegex, 'pattern is not a valid regular expression')),
  ),
  options: v.optional(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(200)))),
});

const InjectSchema = v.object({
  in: v.picklist(['header', 'query']),
  name: v.pipe(v.string(), v.regex(HEADER_NAME_RE, 'invalid header or parameter name')),
  value: v.pipe(v.string(), v.minLength(1), v.maxLength(1000)),
});

const TemplateObjectSchema = v.object({
  slug: v.pipe(
    v.string(),
    v.regex(SLUG_RE, 'slug must be lower-case letters, digits and dashes'),
    v.check((s) => !RESERVED_SLUGS.has(s), 'this slug is reserved'),
  ),
  displayName: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  description: v.optional(v.pipe(v.string(), v.maxLength(1000)), ''),
  upstream: v.object({
    origin: v.pipe(
      v.string(),
      v.check(isPlainOrigin, 'origin must be scheme://host[:port] and nothing else'),
    ),
    basePath: v.optional(
      v.pipe(v.string(), v.regex(/^\/[^?#]*$/, 'basePath must start with /')),
      '/',
    ),
  }),
  allow: v.object({
    methods: v.pipe(v.array(v.picklist(HTTP_METHODS)), v.minLength(1)),
    pathPrefixes: v.pipe(
      v.array(v.pipe(v.string(), v.regex(/^\/[^?#]*$/, 'path prefixes must start with /'))),
      v.minLength(1),
    ),
    maxRequestBodyMb: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1024)), 10),
    streaming: v.optional(v.boolean(), true),
  }),
  fields: v.pipe(v.array(FieldSchema), v.minLength(1)),
  inject: v.pipe(v.array(InjectSchema), v.minLength(1)),
  inboundAuth: v.optional(v.object({ mirrorInject: v.optional(v.boolean(), false) }), {
    mirrorInject: false,
  }),
  stripRequestHeaders: v.optional(v.array(v.pipe(v.string(), v.regex(HEADER_NAME_RE))), []),
  rateLimit: v.optional(
    v.object({
      perTokenPerMinute: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1)), 60),
      perUserPerDay: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1)), 5000),
    }),
    { perTokenPerMinute: 60, perUserPerDay: 5000 },
  ),
});

/** A validated service template. */
export type ServiceTemplate = v.InferOutput<typeof TemplateObjectSchema>;
/** One form field of a template. */
export type TemplateField = ServiceTemplate['fields'][number];

/** Result of validating a template: the normalised template, or human-readable problems. */
export type TemplateResult =
  | { ok: true; template: ServiceTemplate }
  | { ok: false; errors: string[] };

/** Validates an untrusted object as a service template, including cross-field rules. */
export function validateTemplate(input: unknown): TemplateResult {
  const parsed = v.safeParse(TemplateObjectSchema, input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.issues.map((i) => {
        const path = i.path?.map((p) => String(p.key)).join('.') ?? '';
        return path ? `${path}: ${i.message}` : i.message;
      }),
    };
  }
  const t = parsed.output;
  const errors: string[] = [];
  const keys = new Set<string>();
  for (const f of t.fields) {
    if (keys.has(f.key)) errors.push(`fields: duplicate key "${f.key}"`);
    keys.add(f.key);
    if (f.type === 'select' && (!f.options || f.options.length === 0)) {
      errors.push(`fields.${f.key}: a select field needs options`);
    }
  }
  for (const rule of t.inject) {
    if (rule.in === 'header' && FORBIDDEN_INJECT_HEADERS.has(rule.name.toLowerCase())) {
      errors.push(`inject: the gateway manages the header "${rule.name}" itself`);
    }
    const refs = placeholders(rule.value);
    if (refs.length === 0) errors.push(`inject.${rule.name}: value references no field`);
    for (const ref of refs) {
      if (!keys.has(ref)) errors.push(`inject.${rule.name}: unknown field "${ref}"`);
    }
  }
  if (t.inboundAuth.mirrorInject) {
    for (const rule of t.inject) {
      if (placeholders(rule.value).length !== 1) {
        errors.push(`inject.${rule.name}: mirrorInject needs exactly one placeholder per rule`);
      }
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, template: t };
}

/** Field keys referenced by `{{key}}` placeholders in an injection value. */
export function placeholders(value: string): string[] {
  return [...value.matchAll(PLACEHOLDER_RE)].map((m) => m[1] as string);
}

/** Fills an injection value with credential field values. */
export function renderInjectValue(value: string, fields: Record<string, string>): string {
  return value.replace(PLACEHOLDER_RE, (_, key: string) => fields[key] ?? '');
}

/**
 * Builds a regular expression that extracts the gateway token from a mirrored
 * location: the injection value with its single placeholder as a capture group.
 */
export function mirrorPattern(value: string): RegExp {
  const parts = value.split(PLACEHOLDER_RE);
  // split with a capture group alternates literal, key, literal ...
  const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${literal(parts[0] ?? '')}([A-Za-z0-9_-]{64})${literal(parts[2] ?? '')}$`);
}

/** The pin a credential saved against this template carries. */
export function pinFromTemplate(t: ServiceTemplate): Pin {
  return {
    origin: t.upstream.origin,
    basePath: t.upstream.basePath,
    inject: t.inject.map((r): InjectRule => ({ in: r.in, name: r.name, value: r.value })),
  };
}

/** Parses one or more YAML documents into validated templates. */
export function parseTemplatesYaml(
  text: string,
): { ok: true; templates: ServiceTemplate[] } | { ok: false; errors: string[] } {
  const docs = parseAllDocuments(text);
  const list = Array.isArray(docs) ? docs : [docs];
  const templates: ServiceTemplate[] = [];
  const errors: string[] = [];
  list.forEach((doc, index) => {
    if (doc.errors.length) {
      errors.push(`document ${index + 1}: ${doc.errors[0]?.message ?? 'invalid YAML'}`);
      return;
    }
    let value: unknown;
    try {
      // Aliases are refused outright: templates never need them, and they enable billion-laughs.
      value = doc.toJS({ maxAliasCount: 0 });
    } catch {
      errors.push(`document ${index + 1}: YAML aliases are not allowed`);
      return;
    }
    if (value === null || value === undefined) return;
    const result = validateTemplate(value);
    if (result.ok) templates.push(result.template);
    else errors.push(...result.errors.map((e) => `document ${index + 1}: ${e}`));
  });
  if (errors.length) return { ok: false, errors };
  if (templates.length === 0) return { ok: false, errors: ['no templates found'] };
  return { ok: true, templates };
}

/** Serialises templates as a multi-document YAML file. */
export function templatesToYaml(templates: ServiceTemplate[]): string {
  return templates.map((t) => stringify(t, { lineWidth: 0 })).join('---\n');
}
