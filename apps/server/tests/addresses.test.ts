// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from 'bun:test';
import { isPrivateAddress } from '../src/proxy.js';

test('private, loopback, link-local and special ranges are recognised', () => {
  for (const a of [
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '64:ff9b::a00:1',
    '2002:a00:1::',
    'not-an-ip',
  ]) {
    expect(isPrivateAddress(a)).toBe(true);
  }
});

test('public addresses pass', () => {
  for (const a of [
    '1.1.1.1',
    '93.184.216.34',
    '172.32.0.1',
    '2606:4700:4700::1111',
    '::ffff:8.8.8.8',
  ]) {
    expect(isPrivateAddress(a)).toBe(false);
  }
});
