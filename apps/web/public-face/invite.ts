// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The invite code arrives in the URL fragment, which browsers never send to
// the server, so it cannot end up in any reverse-proxy log.

import { Api, newRecoveryKey, registerWithInvite } from '@afuera/client';
import { busy, enter, failure, field, say } from './common.js';

const code = location.hash.slice(1);
history.replaceState(null, '', '/invite');

const account = document.getElementById('account') as HTMLFormElement;
const recovery = document.getElementById('recovery') as HTMLFormElement;
const rk = newRecoveryKey();
let username = '';
let password = '';

if (!/^[A-Za-z0-9_-]{43}$/.test(code)) {
  account.hidden = true;
  say('this link is not valid');
}

account.addEventListener('submit', (e) => {
  e.preventDefault();
  if (field(account, 'password') !== field(account, 'again')) {
    say('the passwords differ');
    return;
  }
  username = field(account, 'username').trim().toLowerCase();
  password = field(account, 'password');
  (document.getElementById('key') as HTMLElement).textContent = rk.text;
  account.hidden = true;
  recovery.hidden = false;
  say('');
});

recovery.addEventListener('submit', async (e) => {
  e.preventDefault();
  const last = rk.text.slice(-4);
  if (field(recovery, 'check').trim().toUpperCase() !== last) {
    say('that does not match the end of your recovery key');
    return;
  }
  busy(recovery, true);
  say('...');
  try {
    const opened = await registerWithInvite(new Api(), {
      code,
      username,
      password,
      recoveryKey: rk.key,
    });
    enter(opened.kek);
  } catch (err) {
    const message = failure(err, 'registration failed: the link may be used or expired');
    say(message);
    busy(recovery, false);
    if (message === 'username taken') {
      recovery.hidden = true;
      account.hidden = false;
    }
  }
});
