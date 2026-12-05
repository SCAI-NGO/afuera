// SPDX-License-Identifier: AGPL-3.0-or-later

import { Api, recover } from '@afuera/client';
import { busy, enter, failure, field, say } from './common.js';

const form = document.getElementById('recover') as HTMLFormElement;

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (field(form, 'password') !== field(form, 'again')) {
    say('the passwords differ');
    return;
  }
  busy(form, true);
  say('...');
  try {
    const opened = await recover(new Api(), {
      username: field(form, 'username').trim().toLowerCase(),
      recoveryKeyText: field(form, 'key'),
      newPassword: field(form, 'password'),
    });
    enter(opened.kek);
  } catch (err) {
    say(failure(err, 'reset failed'));
    busy(form, false);
  }
});
