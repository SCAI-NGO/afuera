// SPDX-License-Identifier: AGPL-3.0-or-later

import { type Api, ApiError, type Unlocked } from '@afuera/client';
import type { MeResponse, ServiceTemplate } from '@afuera/shared';
import { createContext, useContext } from 'react';

/** What every page of the signed-in application needs. */
export interface AppContext {
  api: Api;
  me: MeResponse;
  unlocked: Unlocked;
  templates: ServiceTemplate[];
  reloadTemplates: () => Promise<void>;
  /** Replaces the KEK kept for this tab (after a password change). */
  rememberKek: (kek: Uint8Array) => void;
}

export const Ctx = createContext<AppContext | null>(null);

/** The application context; only used below the unlocked shell. */
export function useApp(): AppContext {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useApp outside the unlocked application');
  return ctx;
}

/** A readable message for a failed API call. */
export function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 429) return 'Too many requests. Wait a minute and try again.';
    if (err.body?.errors?.length) return err.body.errors.join('\n');
    if (err.status === 404) return 'Not found, or your session has ended. Reload the page.';
    return `Request failed (${err.body?.error ?? err.status}).`;
  }
  return err instanceof Error ? err.message : 'Something went wrong.';
}
