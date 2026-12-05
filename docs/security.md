# Security notes

What afuera protects, how, and the limits we know about. The design is in [README.md](../README.md#c2zero-what-the-server-knows); the formats are in `packages/crypto-formats/src/formats.ts` with test vectors in `packages/crypto-formats/tests/vectors.json`.

## Formats

| Kind | Byte | Key | Associated data context |
|---|---|---|---|
| Vault key, password wrap | `0x01` | HKDF(export key, `v1/kek-password`) | `vault-key:<userId>` |
| Vault key, recovery wrap | `0x02` | HKDF(recovery key, `v1/kek-recovery`) | `vault-key:<userId>` |
| Credential DEK | `0x03` | vault key | `credential:<credentialId>` |
| Credential payload (JSON) | `0x04` | DEK | `credential:<credentialId>` |
| Token private key | `0x05` | HKDF(token secret, `v1/token-key`) | `token:<tokenId>` |
| Sealed grant (DEK + slug) | `0x06` | X25519 ephemeral-static, HKDF(shared, salt = eph ‖ recipient, `v1/seal`) | `grant:<tokenId>:<credentialId>` |
| Token label | `0x07` | vault key | `token:<tokenId>` |

Symmetric blobs are `version ‖ kind ‖ nonce(24) ‖ XChaCha20-Poly1305 ciphertext`; the associated data is `version ‖ kind ‖ context`, which binds every blob to its record so blobs cannot be swapped between users, credentials or tokens in the database. The HKDF labels carry no product name, because they ship in the public login script.

Server-side verifiers: the token verifier is HKDF(secret, `v1/token-verifier`), compared in constant time; the recovery verifier and invite codes are stored as SHA-256. All three are derived from 256-bit random values, so no slow hash is needed.

## Known limits and deferred items

1. **Plaintext in memory during a request.** See the footnote in the README. Decrypted keys are zeroed after use on a best-effort basis; JavaScript gives no guarantee.
2. **DNS rebinding window.** The private-address check resolves the upstream host before connecting, and `fetch` resolves it again. A hostile DNS server for an admin-approved origin could answer differently the second time. Origins are admin-approved, so this needs a malicious upstream domain. Follow-up: connect to the checked address with the original host name for SNI.
3. **Session-only confirmation.** Password change, recovery-key replacement and account destruction require a valid session but not the current password. A stolen session cookie (HttpOnly, SameSite=Strict, 12 h) could therefore lock the owner out or destroy the account. It still cannot read any credential without the tab's key. Follow-up: OPAQUE re-authentication for these three actions.
4. **Server key not pinned in the browser.** The OPAQUE client does not compare the server's static public key with a pinned value. A man in the middle with a valid certificate could run a fake OPAQUE server; it still learns nothing about the password (that is OPAQUE's guarantee), but could feed the login page code. That is the general limit of web applications served by the party you authenticate to.
5. **Timing floor.** Every 404 is held to `AFUERA_NOT_FOUND_FLOOR_MS` plus jitter. If a token check ever takes longer than the floor (an overloaded database), the extra time would show. Keep the floor well above the slowest check on your hardware; the test suite checks the spread with the defaults.
6. **The tab's key.** After login, the browser keeps the password KEK in `sessionStorage` so the application can open the vault after the page change. It disappears when the tab closes. An XSS in the application could read it, as it could read the vault key from memory; the strict CSP (`script-src 'self'`, no inline scripts) is the defence.
7. **Login script size.** The public login script is about 470 KB because the OPAQUE WASM module is inlined. It carries no product name.
8. **Rate-limit pseudonyms rotate daily.** Counters keyed by HMAC under a daily key reset when the key rotates at UTC midnight. That is the price of never storing an address.
