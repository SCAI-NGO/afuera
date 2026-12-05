# afuera

A small, self-hosted, invite-only API gateway. Some API providers have to geoblock features for certain regions; afuera lets a closed group of people reach those APIs through a server in another country, each with their **own** upstream key.

A program that would call

```
https://api.example.com/v1/chat
```

calls instead

```
https://gateway.example.org/example-com/v1/chat
```

with an afuera token. afuera checks the token, injects the user's own upstream credential in whatever shape the provider expects, and streams request and response through.

It follows the Chatsundere model: published source plus one small, quietly run installation for friends. It is not a public service: there is no open registration and no way to reach a destination an administrator did not approve.

- **Bring your own key.** Every user stores their own upstream credentials. Nothing is shared between users.
- **The server cannot read stored credentials** (C2Zero, see below).
- **Zero logging.** No request data of any kind is written anywhere.
- **Admin-defined service templates** that also generate the form users fill in.
- **Gateway tokens** made in the browser, shown once, with per-service grants.
- **Rate limits**, so the gateway cannot become a spam relay.
- **An unremarkable public face**: a neglected 1994 login page, a CSV of Mauna Loa CO2 measurements, and one byte-identical, time-identical 404 for everything else.
- **One container**, plus MongoDB and Redis.

## C2Zero: what the server knows

The server stores ciphertext and verifiers. It cannot recover a user's upstream key, password, vault key or token secret from what it stores, and neither can an administrator or anyone holding a database or backup dump.

```
password ──OPAQUE──▶ export_key (browser only)
                        │ HKDF
                        ▼
                    KEK_user ──wraps──▶ vault key (random 256 bit)
recovery key (shown once) ──wraps──▶ vault key   (second wrap)

vault key ──wraps──▶ DEK (one random key per stored credential)
DEK ──encrypts──▶ credential fields + pinned destination + service

token secret (random 256 bit, shown once)
   │ HKDF
   ▼
token key ──encrypts──▶ token private key (X25519)
token public key ──seals──▶ DEK + service   (one sealed copy per grant)
```

- Passwords never leave the browser: login and registration use **OPAQUE** (RFC 9807, `@serenity-kit/opaque` 0.9.0, pinned on both sides).
- All primitives come from the audited `@noble/*` libraries: XChaCha20-Poly1305, HKDF-SHA-256, X25519. Every blob format lives once in `packages/crypto-formats`, with versioned headers and test vectors that run in the server build and in Chromium.
- The server does not even know **which services a user has configured**: the service name is inside the encrypted credential and inside each sealed grant. Token labels are encrypted too.
- **Destination pinning.** A credential carries, inside its encryption, the upstream origin and injection rules it was saved for. If an administrator later changes a template's destination, that credential is refused until its owner reviews and accepts the change in the browser. An administrator cannot repoint a template at their own server and collect keys.

### The honest footnote

C2Zero here means **at rest and towards the administrator role**. A proxy terminates TLS: for the duration of one request, the upstream key and the payload exist in the server's memory. An operator who modifies the running code or attaches a debugger can read them. afuera protects against database theft, backup theft, curious administrators using the admin UI or the database, casual visitors, automated scanners and forced disclosure of stored data. It does not protect against a malicious operator of the machine it runs on. Run it on a machine you trust, or have it run by someone you trust.

### Lost password, lost recovery key

At registration every user gets a recovery key, shown once, and must confirm they wrote it down. With the recovery key a forgotten password can be replaced at `/recover`. Without password **and** recovery key the vault is gone: nobody can open it, the administrator included. This is the point.

## Zero logging

- No access log, no request or response bodies, paths, query strings, headers, IP addresses, usernames or token identifiers in any output. The server prints its start-up line and, on errors, the error class with a static message. Never the error text, which can contain URLs.
- No "last used" or "last active" timestamps exist, for tokens, credentials or users.
- Rate-limit counters live in Redis with TTLs. Client addresses and usernames reach Redis only as HMACs under a random key that exists only in memory and rotates daily.
- Redis runs without persistence. MongoDB's slow-query log is pushed out of reach and its container log is off.
- The test suite runs the whole system against a mock upstream with marker secrets and fails if any marker shows up in stdout, stderr, MongoDB or Redis.
- What sits in front matters as much: see [docs/deployment.md](docs/deployment.md) for turning off reverse-proxy access logs for this host.

## The public face

- `/` is a bare login form in the top-left corner, default fonts, no product name. "use without login" leads to `/co2`, the NOAA GML Mauna Loa monthly CO2 means (public domain), as raw text.
- Unknown paths, service paths without a valid token, expired tokens, disabled users, pin mismatches and every protected route without a session return **one byte-identical 404**, after the **same latency floor** with random jitter, so neither content nor timing tells which services exist.
- CORS preflights are answered identically for every path; browser clients work, and preflights reveal nothing.
- The application bundle is served only to a valid session, under neutral hashed names. No `Server` or framework headers.

## Using it

1. An administrator sends you an invite link. Open it, pick a username and password, write down your recovery key.
2. **catalogue**: pick a service, enter your own key for it in the generated form. You can store several per service ("work", "private").
3. **tokens**: create a token, choose which credential it may use for each service, copy it. It is shown once.
4. Point your program at `https://<gateway>/<service>/...` and send the token as `Authorization: Bearer <token>`, or, for services with mirrored auth, exactly where the program would normally send the provider's key. Usually only the base URL changes.

Rotating an upstream key (edit the credential) keeps every token working. Removing a grant or revoking a token takes effect at once. **account** has password change, a new recovery key, and *destroy account*, which deletes vault, credentials and tokens immediately.

## Setup

You need Docker with Compose.

```sh
git clone https://github.com/SCAI-NGO/afuera && cd afuera
cp .env.example .env
docker run --rm ghcr.io/scai-ngo/afuera:latest generate-opaque-setup
# put the printed value into .env as OPAQUE_SERVER_SETUP and back it up offline
docker compose up -d
docker compose exec afuera afuera bootstrap
```

`bootstrap` prints a single-use invite link for the super-admin, valid for 24 hours. Open it, register, and you are in. It refuses to run once a super-admin exists.

`OPAQUE_SERVER_SETUP` is the server's long-term OPAQUE key. It must stay identical across restarts and must be backed up: lose it and nobody can log in any more (users can get back in only with their recovery keys, and only once you restore this exact value).

For a public installation behind Traefik and Komodo, read [docs/deployment.md](docs/deployment.md).

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `OPAQUE_SERVER_SETUP` | required | Long-term OPAQUE server key, from `afuera generate-opaque-setup`. |
| `AFUERA_MONGO_URL` | required | MongoDB connection string with database name. |
| `AFUERA_REDIS_URL` | required | Redis URL. Configure Redis without persistence. |
| `AFUERA_PORT` | `8080` | Listening port inside the container. |
| `AFUERA_PUBLIC_URL` | empty | Base URL, used only by the CLI to print full invite links. |
| `AFUERA_TRUST_PROXY` | `false` | Take the client address for rate limits from `X-Forwarded-For`. Only behind a proxy that sets it. |
| `AFUERA_SECURE_COOKIES` | `true` | `Secure` flag on the session cookie. Off only for plain-HTTP localhost. |
| `AFUERA_SESSION_TTL_HOURS` | `12` | Lifetime of a browser session. |
| `AFUERA_NOT_FOUND_FLOOR_MS` | `150` | Minimum time before any 404. Keep it above the slowest token check. |
| `AFUERA_NOT_FOUND_JITTER_MS` | `50` | Random extra delay on top of the floor. |
| `AFUERA_ALLOW_PRIVATE_UPSTREAMS` | `false` | Development and tests only: allow `http` and private, loopback and link-local upstreams. |
| `AFUERA_WEB_DIR` | `/app/web` in the image | Built web files. |

`.env.example` documents every variable, including the Komodo ones.

### Commands

```sh
docker compose exec afuera afuera bootstrap              # super-admin invite (once)
docker compose exec afuera afuera invite                 # user invite, valid 7 days
docker run --rm ghcr.io/scai-ngo/afuera generate-opaque-setup
```

Invites can also be created in the UI under **invites**. The code travels in the URL fragment, which browsers never send to a server, so it cannot end up in a proxy log either.

## Roles

- **Super-admin**: created once by `bootstrap`. Appoints and removes admins.
- **Admin**: invites users, manages templates, disables or deletes users, sets per-user rate-limit overrides.
- **User**: manages their own credentials and tokens.

The admin UI shows username, role, status and creation date. Nothing about which services anyone uses, because the server does not know, and nothing about activity, because recording it would be logging.

## Writing service templates

A template describes one upstream service. Users can only reach services that have one. Edit them under **templates** as YAML; import and export whole sets as multi-document YAML files to exchange them between installations.

```yaml
slug: example-com                # path segment: /<slug>/...
displayName: Example API
description: Short text shown in the catalogue
upstream:
  origin: https://api.example.com   # scheme + host + optional port, nothing else
  basePath: /                       # optional prefix, default /
allow:
  methods: [GET, POST]              # GET POST PUT PATCH DELETE HEAD
  pathPrefixes: [/v1/]              # requests outside these are refused
  maxRequestBodyMb: 50              # default 10
  streaming: true                   # SSE / chunked responses; default true
fields:                             # drives the generated form
  - key: token
    label: API token
    type: secret                    # secret | text | select (select needs options: [...])
    required: true                  # default true
    help: "Find it under Settings → API in your Example account."
    pattern: "^[A-Za-z0-9_-]{20,}$"  # optional client-side check
inject:
  - in: header                      # header | query
    name: x-example-token
    value: "APIKEY {{token}}"        # {{key}} placeholders refer to fields
inboundAuth:
  mirrorInject: true                # also accept the gateway token where the upstream expects its key
stripRequestHeaders: [cookie]
rateLimit:
  perTokenPerMinute: 60             # per token and service; default 60
  perUserPerDay: 5000               # per user and service; default 5000
```

Guidelines:

- **`slug`** is lower-case letters, digits and dashes. A few names are reserved for the application (`api`, `app`, `s`, `invite`, `recover`, `co2`, `healthz`).
- **`origin`** must be `https` and nothing but scheme, host and port. afuera never follows redirects (an upstream 3xx becomes a 502) and refuses upstreams that resolve to private, loopback, link-local or similar addresses.
- **`fields`** are what users see. Write labels and help for people; they never see header names or format strings.
- **`inject`** places the stored values. Use one rule per header or query parameter. `Host`, `Cookie`, `Content-Length` and the hop-by-hop headers are managed by the gateway and cannot be injected.
- **`mirrorInject`** lets SDKs work unchanged: if the upstream expects `x-api-key: <key>`, the client sends `x-api-key: <gateway token>` and only changes its base URL. Each rule must then contain exactly one placeholder. `Authorization: Bearer <gateway token>` always works as well.
- The gateway always removes the gateway token, `Cookie`, `Origin`, `Referer`, `X-Forwarded-*`, `Forwarded`, `X-Real-IP` and hop-by-hop headers before forwarding, and `Set-Cookie`, `Server` and upstream CORS headers from responses. Clients' IP addresses never reach the upstream.
- **Changing** `origin`, `basePath` or `inject` of a template in use makes every credential for it stop working until its owner accepts the change in **credentials**. That is the protection, not a bug: announce such changes to your users. Changing descriptions, limits, methods or path prefixes does not need re-confirmation.
- **Deleting** a template stops all credentials for it; users see them as "service removed".

## Development

```sh
mise install                      # bun, node, pnpm as pinned in mise.toml
pnpm install
docker run -d --name afuera-mongo -p 27017:27017 mongo:8
docker run -d --name afuera-redis -p 6379:6379 redis:8-alpine redis-server --save "" --appendonly no
pnpm lint && pnpm typecheck && pnpm build && pnpm test
```

Run it locally:

```sh
export AFUERA_MONGO_URL=mongodb://127.0.0.1:27017/afuera AFUERA_REDIS_URL=redis://127.0.0.1:6379/0
export OPAQUE_SERVER_SETUP=$(bun apps/server/src/index.ts generate-opaque-setup) AFUERA_SECURE_COOKIES=false
pnpm --filter @afuera/web build
bun apps/server/src/index.ts serve
bun apps/server/src/index.ts bootstrap   # in another shell, same environment
```

Layout:

```
apps/server/            bun + Hono: auth, API, gateway, static files, CLI
apps/web/               React + Tailwind application, and public-face/ (login, invite, recover, decoy)
packages/crypto-formats every key and blob format, with test vectors
packages/shared         service templates (schema, YAML) and API wire types
packages/client         every browser-side key flow, used by pages, app and tests
e2e/                    end-to-end test in Chromium
deploy/komodo/          stack for the shared Traefik
```

Tests: `packages/*` unit tests and vectors; `apps/server/tests` integration tests against a real server process, MongoDB, Redis and a mock upstream (injection, mirroring, streaming, abort propagation, limits, redirects, private addresses, pinning, rotation, recovery, kill switch, byte- and timing-indistinguishability, no-leak); `apps/web/tests` the generated forms; `e2e/` invite → register → credential → token → gateway → rotate → gateway in Chromium, plus the format vectors in the browser build.

## Images and releases

`version.txt` holds the next release's version. Images are built by GitHub Actions, pushed to GHCR and signed with cosign (keyless).

| Event | Pushed | Tags |
|---|---|---|
| Pull request | built, not pushed | none |
| Push to `master` | yes | `master`, `sha-<commit>` |
| Tag `vX.Y.Z` | yes | `X.Y.Z`, `X.Y`, `X`, `sha-<commit>`, `latest`, `prerelease` |
| Tag `vX.Y.Z-pre.N` | yes | `X.Y.Z-pre.N`, `sha-<commit>`, `prerelease` |

`:latest` moves only on a release tag. Verify an image:

```sh
cosign verify ghcr.io/scai-ngo/afuera:latest \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github.com/SCAI-NGO/afuera/\.github/workflows/docker\.yml@'
```

The running version is shown in the application footer (signed-in users only; the public face does not reveal it).

## Deploy with Komodo

See [docs/deployment.md](docs/deployment.md): the stack file, Traefik labels with access logs off, the optional wildcard certificate that keeps the host name out of Certificate Transparency logs, and what to back up.

## Licence

AGPL-3.0-or-later. See [LICENSE](LICENSE). The CO2 data is from NOAA Global Monitoring Laboratory and in the public domain.
