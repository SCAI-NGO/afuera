# afuera — Project Brief

**Status:** approved by Chris · 2026-12-05
**License:** AGPLv3 · **Security level:** C2Zero (Tidesson taxonomy)
**Audience:** the builder (Claude Code), who plans and implements from this document

All design decisions in this document are confirmed by Chris (2026-12-05). One deployment question remains open in section 17 (hosting country and provider); it does not block the build.

---

## 1. Intent

Some API providers must geoblock features for certain regions. afuera is a small, self-hosted, invite-only API gateway that lets a closed group of people reach those APIs through a server in another country.

A user who would call `https://api.example.com/v1/chat` calls `https://<afuera-host>/example-com/v1/chat` instead. afuera authenticates the call, injects the user's own upstream credential in whatever shape the provider expects, and streams the request and response through.

Distribution follows the Chatsundere model: published source plus one small, quietly run installation for friends. It is not a central public service.

## 2. Goals, non-goals, anti-goals

**Goals**

- Path-based reverse proxy for admin-approved upstream services only.
- Multi-user, bring-your-own-key. Every user stores their own upstream credentials.
- The backend cannot read stored credentials at rest (C2Zero).
- Zero logging.
- Admin-defined service templates that also generate the user-facing input form.
- User-generated gateway tokens with per-service grants.
- Rate limits, to keep the gateway from becoming a spam relay.
- An unremarkable public face: stealth login page plus decoy.
- One container, simple to self-host.

**Non-goals**

- No sharing of credentials, tokens or access between users. No teams, no organisations.
- No chat UI, no playground, no usage analytics.
- No billing, no quotas beyond rate limits.
- No open registration.
- No arbitrary upstream URLs supplied by users.

**Anti-goals** (the project has failed if any of these is true, even if everything works)

- An admin, or anyone holding a database dump, can recover a user's upstream key.
- A request path, header, body, IP address or user identifier ends up in any log.
- A passer-by or scanner can tell from the outside what the site is or which services it fronts.
- The gateway can be used to send traffic to a destination no admin approved.

## 3. Threat model and the honest C2Zero footnote

Covered: database theft, backup theft, curious admins using the admin UI or the database, casual visitors, automated scanners, forced disclosure of stored data.

Not covered: an operator who modifies the running code or attaches a debugger. A proxy terminates TLS, so for the duration of one request the upstream key and the payload exist in process memory. Zero knowledge here means *at rest and towards the admin role*. The README must say this plainly.

## 4. Approaches considered

| Approach | Verdict |
|---|---|
| .NET gateway (YARP) with a .NET OPAQUE library | Rejected. The .NET OPAQUE options are alpha or unvetted, and client and server must match byte for byte. |
| .NET gateway plus the bun auth service as a sidecar | Rejected. Two services, two languages, and the token-unwrapping format implemented twice. |
| **All TypeScript on bun, one process** | **Chosen by Chris.** Same model as Chatsundere. Auth module is lifted from there, crypto formats exist once and are shared between browser and server. |

## 5. Stack

- Runtime: bun, TypeScript, single process, single container.
- Monorepo laid out like Chatsundere; follow its conventions for tooling and package management.
- OPAQUE: `@serenity-kit/opaque` 0.9.0 on client and server (RFC 9807, WASM build of opaque-ke). Pin the exact version on both sides.
- Lift from Chatsundere's `apps/auth-service`: the OPAQUE server wrapper (server setup string, per-session intermediate state in Redis with 60 s TTL and atomic GETDEL), the decoy response for unknown usernames, and the `generate-opaque-setup` CLI.
- Frontend: React, TSX, Tailwind, Vite.
- Symmetric and asymmetric primitives: audited `@noble/*` libraries, same package in browser and server.
- Persistence: MongoDB. If Chatsundere's auth module is tied to another store and lifting it is materially easier with that store, say so before starting rather than porting silently.
- Redis: OPAQUE intermediate state, sessions, rate-limit counters. No persistence configured (no RDB, no AOF).
- Shared package `packages/crypto-formats`: every wrapped blob format, with versioned headers and test vectors.

## 6. Roles and onboarding

- **Super-admin:** created once through a CLI bootstrap command that prints a single-use invite link. Can appoint and remove admins.
- **Admin:** invites users, manages service templates, disables or deletes users, sets rate-limit overrides.
- **User:** manages own credentials and tokens.

Invites are single-use links with an expiry. The invited person picks username and password and registers through OPAQUE. There is no other way in.

The admin UI shows username, role, status and creation date. It does not show which services a user has configured, and there is no "last active" field, because recording activity would be logging.

## 7. Key hierarchy

```
password ──OPAQUE──▶ export_key (client only)
                        │ HKDF
                        ▼
                    KEK_user ──wraps──▶ Vault Key (VK, random 256 bit)
recovery key (shown once) ──wraps──▶ VK   (second wrap)

VK ──wraps──▶ DEK_credential (one random key per stored credential)
DEK_credential ──encrypts──▶ credential field values + pinned destination

gateway token secret T (random 256 bit)
   │ HKDF
   ▼
token key ──encrypts──▶ token private key (X25519)
token public key ──seals──▶ DEK_credential   (one sealed copy per grant)
```

Rules that follow from this:

- The server stores only wrapped blobs, the OPAQUE registration record, a verifier for each token, and token public keys.
- Password change re-wraps VK only.
- Rotating an upstream key re-encrypts the credential under the same DEK. Existing tokens keep working.
- Adding a grant to an existing token happens in the logged-in browser: it unwraps the DEK with VK and seals it to the token's public key. The token secret is not needed, so tokens are shown exactly once and never again.
- Revoking a grant deletes the sealed copy. Revoking a token deletes the token record.
- Lost password without recovery key means the vault is gone. The UI says so at signup and forces the user to acknowledge the recovery key.
- **Kill switch:** a user-triggered "destroy my account" that deletes vault, credentials and tokens immediately. Only the user can trigger it.

## 8. Service templates

A template describes one upstream service. Admins create and edit them; users can only use services that have a template.

```yaml
slug: example-com                # path segment: /<slug>/...
displayName: Example API
description: Short text shown in the catalogue
upstream:
  origin: https://api.example.com   # scheme + host + optional port, nothing else
  basePath: /                       # optional prefix
allow:
  methods: [GET, POST]
  pathPrefixes: [/v1/]
  maxRequestBodyMb: 50
  streaming: true                   # SSE / chunked responses
fields:                             # drives the generated form
  - key: token
    label: API token
    type: secret                    # secret | text | select
    required: true
    help: "Find it under Settings → API in your Example account."
    pattern: "^[A-Za-z0-9_-]{20,}$"
inject:
  - in: header                      # header | query
    name: x-example-token
    value: "APIKEY {{token}}"
inboundAuth:                        # where the gateway token arrives
  mirrorInject: true                # accept it where the upstream expects its key
  # Authorization: Bearer <gateway token> is always accepted as well
stripRequestHeaders: [cookie]
rateLimit:
  perTokenPerMinute: 60
  perUserPerDay: 5000
```

Requirements:

- **Generated form.** The user catalogue lists templates. Choosing one renders a form from `fields`, with labels, help text and validation. The user never sees header names or format strings.
- **Multiple credentials per service.** A user can store several credentials for the same service, each with a label ("work", "private"). A grant names exactly one of them.
- **Inbound mirroring.** Many SDKs send their key in a fixed place such as `x-api-key`. With `mirrorInject`, a client only needs its base URL changed; it sends the gateway token where it would normally send the provider key.
- **Destination pinning.** When a user saves a credential, the browser stores the template's `upstream.origin` and `inject` rules *inside* the encrypted credential. At request time the proxy takes destination and injection from the decrypted pin, not from the live template. If an admin later changes origin or injection, the pin no longer matches, requests for that credential are refused, and the user must review and confirm the change in the browser. Without this, an admin could repoint a template at their own server and collect every user's key.
- **No open relay.** Upstream origin is fixed per template. The proxy does not follow redirects, refuses upstream addresses that resolve to private, loopback or link-local ranges, and enforces method, path prefix and body size.
- **Import and export.** Templates can be exported and imported as YAML files, so installations can exchange them.

## 9. Gateway tokens and grants

- Users create any number of tokens, each with a label and optional expiry.
- Each token carries a set of grants: service plus the specific stored credential to use for it.
- Token string: an opaque identifier plus the secret, with no recognisable product prefix.
- The server stores a verifier derived from the secret, never the secret.
- Tokens and credentials belong to exactly one user. There is no transfer and no delegation.

## 10. Request path

1. Request arrives at `/<slug>/<rest>`.
2. Extract the gateway token from `Authorization: Bearer` or the mirrored location.
3. Look up the token, verify in constant time, check expiry and user status.
4. Check rate limits.
5. Derive the token key, decrypt the token private key, unseal the DEK for this service's grant, decrypt the credential.
6. Compare the pinned destination with the live template. Refuse on mismatch.
7. Enforce method, path prefix and body size.
8. Remove the gateway token and stripped headers, apply injection, forward to the pinned origin.
9. Stream the response back without buffering. Remove `Set-Cookie` and hop-by-hop headers.
10. Propagate client aborts to the upstream so a cancelled stream stops generating.

Every failure in steps 1 to 3 and step 6 returns the same response as an unknown path (section 12). Rate-limit refusals for authenticated tokens return 429 with `Retry-After`. Decrypted material lives only for the duration of the request; no plaintext cache in v1.

WebSocket passthrough is out of scope for v1.

## 11. Rate limits

- Counters live in Redis with TTLs and nowhere else.
- Per token per service, per user overall, with template defaults and optional admin override per user.
- Login and invite endpoints are limited per client address. The address is never stored; the counter key is an HMAC of it under a random key that exists only in memory and rotates daily.

## 12. Zero logging

- No access log. No request or response bodies, paths, query strings, headers, IPs, usernames or token identifiers in any output.
- Error output is limited to error class and a static message. Stack traces must not contain request data.
- No "last used" timestamps on tokens or credentials.
- Deployment docs must cover what sits in front: reverse-proxy access logs off for this host, container log driver considerations.
- A test runs the full suite against a mock upstream with marker secrets and fails if any marker appears in stdout, stderr, MongoDB or Redis dumps.

## 13. Public face

**Login page**

- Looks like a neglected 1994 page: default fonts, no styling to speak of, the form stuck in the top-left corner. Only `username`, `password` and a submit button. No product name, no logo, a bland `<title>`.
- A plain button "use without login" leads to the decoy.
- The page is a tiny hand-written static HTML file with a small script for OPAQUE. It must not pull in the React bundle.

**Decoy**

- An unformatted CSV of atmospheric CO2 measurements from Mauna Loa (NOAA GML monthly means, public domain), shown as raw text in a `<pre>`. Bundled as a static file, never fetched live.

**Indistinguishability**

- Unknown paths, known service paths without a valid token, expired tokens, disabled users and pin mismatches all return one byte-identical plain 404.
- CORS preflight (`OPTIONS`) is answered identically for every path, so browser clients such as Chatsundere work and preflights reveal nothing about which slugs exist.
- The application bundle is served only to a valid session. Asset names are neutral hashes.
- No `Server` or framework headers.
- Login responses for unknown usernames use the decoy record from the lifted auth module.

**Inside**

- Console / cyberpunk look with glitch accents, readable first: high contrast, monospace, effects restrained to headings and transitions. UI language English.
- Screens: catalogue, my credentials (generated forms), tokens and grants, account (password, recovery key, destroy account), and for admins: users, invites, templates.

## 14. Deployment

- One image, `docker compose` example with afuera, MongoDB and Redis, suitable for Komodo.
- Example reverse-proxy configuration (Traefik) with access logging disabled for the host.
- `OPAQUE_SERVER_SETUP` is the long-term server key: generated once, required at start, identical across restarts. Document backup and what losing it means.
- The hostname is configuration only. Nothing in the repository names a live installation; docs and examples use `gateway.example.org`.
- README kept current: what it is, threat model with the footnote from section 3, setup, bootstrap, template authoring guide, C2Zero statement.

## 15. Verification

- Test vectors for every format in `crypto-formats`, run in browser and server builds.
- Proxy tests against a mock upstream: header and query injection, mirrored inbound auth, streaming, abort propagation, body limits, redirect refusal, private-address refusal.
- Indistinguishability test: byte-compare responses for every case listed in section 13.
- Pin test: change a template's origin, assert requests are refused until the user re-confirms.
- No-leak test from section 12.
- End-to-end browser test: invite → register → add credential → create token → call through the gateway → rotate upstream key → call again with the same token.

## 16. Suggested build order

1. Repo skeleton, lifted auth module, bootstrap CLI, invite and registration flow.
2. `crypto-formats` with vectors; vault, credentials, recovery key.
3. Templates: schema, admin CRUD, generated forms, pinning.
4. Tokens and grants.
5. Proxy path with streaming, limits and rate limiting.
6. Public face: stealth login, decoy, indistinguishability.
7. Inside UI styling, README, deployment examples.

## 17. Open points for Chris

1. Hosting country and provider for the first installation.
2. ~~Hostname.~~ Decided for the first installation; the name lives only in Chris's private deployment configuration. It matches the CO2 decoy, so hostname, login page and decoy tell one consistent, boring story. **This hostname must never appear in the repository**: not in README, docs, examples, tests, commit messages or default config. All published material uses `gateway.example.org`. The real host lives only in Chris's private deployment configuration.
3. ~~Egress IP.~~ Decided: a single egress address is fine for v1. Federation across installations is a later topic and out of scope here; do not build towards it speculatively.
4. ~~Persistence.~~ Decided: MongoDB, with the caveat in section 5.
5. ~~Drafting calls.~~ All confirmed: kill switch in v1, template YAML import/export, no WebSocket in v1, no plaintext cache, token without product prefix, `@noble/*` primitives.
