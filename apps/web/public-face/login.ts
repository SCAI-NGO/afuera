// SPDX-License-Identifier: AGPL-3.0-or-later

import { Api, login } from '@afuera/client';
import { busy, enter, failure, field, say } from './common.js';

const form = document.getElementById('login') as HTMLFormElement;
document.getElementById('guest')?.addEventListener('click', () => location.assign('/co2'));

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  busy(form, true);
  say('...');
  try {
    const opened = await login(
      new Api(),
      field(form, 'username').trim().toLowerCase(),
      field(form, 'password'),
    );
    enter(opened.kek);
  } catch (err) {
    say(failure(err, 'login failed'));
    busy(form, false);
  }
});
