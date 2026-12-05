// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Administration: users, invites, templates. Admins see username, role,
// status and creation date of users, and nothing about which services anyone
// uses, because the server does not know.

import { generateInviteCode, hashInviteCode } from '@afuera/crypto-formats';
import { type AdminUser, type Role, parseTemplatesYaml, templatesToYaml } from '@afuera/shared';
import type { Hono } from 'hono';
import * as v from 'valibot';
import { type UserDoc, db } from '../db.js';
import { json, notFound } from '../http.js';
import { destroyUserSessions } from '../session.js';
import {
  deleteTemplate,
  getTemplate,
  installationErrors,
  saveTemplate,
  templateList,
} from '../templates.js';
import { type ApiEnv, body, newId } from './util.js';
import { deleteUserData } from './vault.js';

const MAX_YAML_BYTES = 512 * 1024;

function toAdminUser(u: UserDoc): AdminUser {
  return {
    id: u._id,
    username: u.username,
    role: u.role,
    status: u.status,
    createdAt: u.createdAt.toISOString(),
    rateLimit: u.rateLimit,
  };
}

/** Who may act on whom: nobody on the super-admin, only the super-admin on admins. */
function mayManage(actor: Role, target: Role): boolean {
  if (target === 'super_admin') return false;
  if (target === 'admin') return actor === 'super_admin';
  return true;
}

/** Creates an invite and returns its code (shown once) — shared with the bootstrap CLI. */
export async function createInvite(role: Role, expiresInHours: number) {
  const code = generateInviteCode();
  const now = new Date();
  const invite = {
    _id: newId(),
    codeHash: hashInviteCode(code),
    role,
    createdAt: now,
    expiresAt: new Date(now.getTime() + expiresInHours * 3_600_000),
  };
  await (await db()).invites.insertOne(invite);
  return { id: invite._id, code, expiresAt: invite.expiresAt.toISOString() };
}

/** Registers the admin routes. The caller mounts requireSession and requireRole before them. */
export function registerAdminRoutes(app: Hono<ApiEnv>): void {
  app.get('/admin/users', async () => {
    const list = await (await db()).users.find().sort({ createdAt: 1 }).toArray();
    return json(list.map(toAdminUser));
  });

  app.patch('/admin/users/:id', async (c) => {
    const actor = c.get('session').user;
    const b = await body(
      c,
      v.object({
        status: v.optional(v.picklist(['active', 'disabled'])),
        role: v.optional(v.picklist(['admin', 'user'])),
        rateLimit: v.optional(
          v.nullable(
            v.object({
              perTokenPerMinute: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
              perUserPerDay: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
            }),
          ),
        ),
      }),
    );
    const { users } = await db();
    const target = await users.findOne({ _id: c.req.param('id') });
    if (!target || target._id === actor._id || !mayManage(actor.role, target.role))
      return notFound();
    if (b.role && actor.role !== 'super_admin') return notFound();
    const set: Partial<UserDoc> = {};
    if (b.status) set.status = b.status;
    if (b.role) set.role = b.role;
    if (b.rateLimit !== undefined) set.rateLimit = b.rateLimit;
    await users.updateOne({ _id: target._id }, { $set: set });
    if (b.status === 'disabled') await destroyUserSessions(target._id);
    const updated = await users.findOne({ _id: target._id });
    return updated ? json(toAdminUser(updated)) : notFound();
  });

  app.delete('/admin/users/:id', async (c) => {
    const actor = c.get('session').user;
    const target = await (await db()).users.findOne({ _id: c.req.param('id') });
    if (!target || target._id === actor._id || !mayManage(actor.role, target.role))
      return notFound();
    await deleteUserData(target._id);
    return json({ ok: true });
  });

  app.get('/admin/invites', async () => {
    const list = await (await db()).invites
      .find({ expiresAt: { $gt: new Date() } })
      .sort({ createdAt: -1 })
      .toArray();
    return json(
      list.map((i) => ({
        id: i._id,
        role: i.role,
        createdAt: i.createdAt.toISOString(),
        expiresAt: i.expiresAt.toISOString(),
      })),
    );
  });

  app.post('/admin/invites', async (c) => {
    const b = await body(
      c,
      v.object({
        expiresInHours: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(24 * 30)),
      }),
    );
    return json(await createInvite('user', b.expiresInHours), 201);
  });

  app.delete('/admin/invites/:id', async (c) => {
    const r = await (await db()).invites.deleteOne({ _id: c.req.param('id') });
    return r.deletedCount === 1 ? json({ ok: true }) : notFound();
  });

  app.get(
    '/admin/templates/export',
    () =>
      new Response(templatesToYaml(templateList()), {
        headers: {
          'content-type': 'application/yaml; charset=utf-8',
          'content-disposition': 'attachment; filename="templates.yaml"',
          'cache-control': 'no-store',
        },
      }),
  );

  // Create or replace one template from YAML. The slug in the URL must match the document.
  app.put('/admin/templates/:slug', async (c) => {
    const b = await body(c, v.object({ yaml: v.pipe(v.string(), v.maxLength(MAX_YAML_BYTES)) }));
    const parsed = parseTemplatesYaml(b.yaml);
    if (!parsed.ok) return json({ error: 'invalid_template', errors: parsed.errors }, 400);
    const t = parsed.templates[0];
    if (!t || parsed.templates.length !== 1) {
      return json({ error: 'invalid_template', errors: ['expected exactly one template'] }, 400);
    }
    const errors = installationErrors(t);
    if (t.slug !== c.req.param('slug'))
      errors.push('slug: does not match the template being edited');
    if (errors.length) return json({ error: 'invalid_template', errors }, 400);
    await saveTemplate(t);
    return json({ ok: true });
  });

  app.delete('/admin/templates/:slug', async (c) =>
    (await deleteTemplate(c.req.param('slug'))) ? json({ ok: true }) : notFound(),
  );

  app.post('/admin/templates/import', async (c) => {
    const b = await body(
      c,
      v.object({
        yaml: v.pipe(v.string(), v.maxLength(MAX_YAML_BYTES)),
        replaceExisting: v.boolean(),
      }),
    );
    const parsed = parseTemplatesYaml(b.yaml);
    if (!parsed.ok) return json({ error: 'invalid_template', errors: parsed.errors }, 400);
    const errors = parsed.templates.flatMap((t) =>
      installationErrors(t).map((e) => `${t.slug}: ${e}`),
    );
    if (errors.length) return json({ error: 'invalid_template', errors }, 400);
    const result = { created: [] as string[], replaced: [] as string[], skipped: [] as string[] };
    for (const t of parsed.templates) {
      const exists = getTemplate(t.slug) !== undefined;
      if (exists && !b.replaceExisting) {
        result.skipped.push(t.slug);
        continue;
      }
      await saveTemplate(t);
      (exists ? result.replaced : result.created).push(t.slug);
    }
    return json(result);
  });
}
