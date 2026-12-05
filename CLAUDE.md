# CLAUDE.md — afuera

Self-hosted, invite-only API gateway. Read `PROJECT-BRIEF.md` for intent and decisions, `README.md` for the system, `docs/security.md` for formats and known limits, `docs/deployment.md` for operations.

## Hard rules

1. **Zero knowledge at rest.** The server never receives a password, export key, vault key, DEK, recovery key or token secret. New data the server stores about a user's services is ciphertext.
2. **Zero logging.** Never print request data: no paths, queries, headers, bodies, IPs, usernames, token ids, error messages. Use `logStatic` / `logError` from `apps/server/src/log.ts` only. The no-leak test in `apps/server/tests/gateway.test.ts` must stay green.
3. **One 404.** Every refusal before authentication, and a pin mismatch, returns `notFound()` from `apps/server/src/http.ts` and goes through the latency floor. Never add a distinguishable error on the public face. `apps/server/tests/indistinguishable.test.ts` checks bytes and timing.
4. **The real host name never appears in the repository**, not in docs, examples, tests, commits or defaults. Use `gateway.example.org`.
5. **Formats change only with a version.** `packages/crypto-formats` is the single implementation. Changing a format means a new version byte and regenerated vectors (`bun run scripts/generate-vectors.ts`), never a silent edit.
6. `@serenity-kit/opaque` stays pinned to one exact version on client and server.
7. All code, comments, docs and UI text in English.

## Build and test

```sh
pnpm install --frozen-lockfile
pnpm lint          # biome
pnpm typecheck
pnpm build         # web (vite + public face) and the server bundle
pnpm test          # needs MongoDB on 127.0.0.1:27017 and Redis on 127.0.0.1:6379, and Chromium for e2e
```

Start the databases for tests:

```sh
docker run -d --name afuera-mongo -p 27017:27017 mongo:8
docker run -d --name afuera-redis -p 6379:6379 redis:8-alpine redis-server --save "" --appendonly no
```

Single suites: `pnpm --filter @afuera/server test`, `pnpm --filter @afuera/e2e test` (after `pnpm --filter @afuera/web build`).

## Release

Tidesson product shape: `version.txt` holds the next version; GitHub Actions builds `ghcr.io/scai-ngo/afuera`, signs with cosign, and moves `:latest` only on a `vX.Y.Z` tag (`:prerelease` on every version tag). Only when Chris asks for a release:

1. Set the version in `version.txt` and copy the release notes into `CHANGELOG.md` with the date.
2. PR "Release vX.Y.Z", squash merge on all-green.
3. Tag the merge commit (a cloud session cannot push tags; hand Chris the commands):
   `git tag -a vX.Y.Z -m "afuera X.Y.Z" <sha> && git push origin vX.Y.Z`
4. Deploy the Komodo stack on Chris's explicit yes.
