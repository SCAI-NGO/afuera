// SPDX-License-Identifier: AGPL-3.0-or-later
// Shared helpers of the three static pages. Deliberately tiny and unstyled.

import { ApiError, TAB_KEY_STORAGE, toB64url } from '@afuera/client';

/** Shows a one-line status message. */
export function say(text: string): void {
  const el = document.getElementById('msg');
  if (el) el.textContent = text;
}

/** Keeps the KEK for this tab only and opens the application. */
export function enter(kek: Uint8Array): void {
  sessionStorage.setItem(TAB_KEY_STORAGE, toB64url(kek));
  location.replace('/app/');
}

/** Turns any failure into a short, non-revealing message. */
export function failure(err: unknown, fallback: string): string {
  if (err instanceof ApiError && err.status === 429) return 'too many attempts, wait a minute';
  if (err instanceof ApiError && err.body?.error === 'username_taken') return 'username taken';
  return fallback;
}

/** Reads a named field of a form. */
export function field(form: HTMLFormElement, name: string): string {
  const el = form.elements.namedItem(name) as HTMLInputElement | null;
  return el?.value ?? '';
}

/** Disables or enables every control of a form while work is in progress. */
export function busy(form: HTMLFormElement, on: boolean): void {
  for (const el of Array.from(form.elements)) (el as HTMLInputElement).disabled = on;
}
