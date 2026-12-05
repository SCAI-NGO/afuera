// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Service templates, cached in memory. The proxy looks a slug up without a
// database round trip, so known and unknown slugs cost the same.

import type { ServiceTemplate } from '@afuera/shared';
import { db } from './db.js';
import { loadConfig } from './env.js';

let cache = new Map<string, ServiceTemplate>();

/** Loads every template into memory. Called at start-up and after each admin change. */
export async function reloadTemplates(): Promise<void> {
  const docs = await (await db()).templates.find().toArray();
  cache = new Map(docs.map((d) => [d._id, d.template]));
}

/** The live template for a slug, if any. */
export function getTemplate(slug: string): ServiceTemplate | undefined {
  return cache.get(slug);
}

/** All live templates, sorted by display name. */
export function templateList(): ServiceTemplate[] {
  return [...cache.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** Installation-level rules on top of the schema: HTTPS only, outside development. */
export function installationErrors(t: ServiceTemplate): string[] {
  if (loadConfig().allowPrivateUpstreams) return [];
  return t.upstream.origin.startsWith('https://') ? [] : ['upstream.origin: must use https'];
}

/** Creates or replaces a template. */
export async function saveTemplate(t: ServiceTemplate): Promise<void> {
  await (await db()).templates.replaceOne({ _id: t.slug }, { template: t }, { upsert: true });
  await reloadTemplates();
}

/** Deletes a template. Credentials pinned to it stop working; users see it as removed. */
export async function deleteTemplate(slug: string): Promise<boolean> {
  const r = await (await db()).templates.deleteOne({ _id: slug });
  await reloadTemplates();
  return r.deletedCount === 1;
}
