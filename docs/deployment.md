# Deploying afuera

This guide covers a public installation behind Traefik, run as a Komodo stack. All examples use `gateway.example.org`; the real host name belongs only in your private deployment configuration (the Komodo Environment), never in this repository.

## 1. Before the first deploy

1. **Generate the OPAQUE server setup once** and store it in your password manager and in an offline backup:

   ```sh
   docker run --rm ghcr.io/scai-ngo/afuera:latest generate-opaque-setup
   ```

   Every account's password login is bound to this value. If it is lost or changed, nobody can log in any more. Users can come back only through their recovery keys, and only after you restore this exact value. There is no other way, by design.

2. **DNS**: an `A` (and `AAAA`) record for the host, pointing at the server.

3. **Choose the certificate shape** (section 4) before the first deploy: a certificate requested once for the host name is in the public CT logs for good.

## 2. The stack

`deploy/komodo/compose.yaml` runs afuera, MongoDB and Redis. Paste `.env.example` into the stack's **Environment** and fill in at least:

```
OPAQUE_SERVER_SETUP=...
APP_HOST=gateway.example.org
APP_ROUTER=afuera
```

Staging uses the same file with its own Environment (`APP_ROUTER=afuera-staging`, `AFUERA_IMAGE=ghcr.io/scai-ngo/afuera:prerelease`, its own host and its own OPAQUE setup).

What the stack does:

- afuera joins the external `traefik-proxy` network; MongoDB and Redis sit on an internal network with no route out.
- No published ports: Traefik is the only way in, which is what trusting `X-Forwarded-For` relies on.
- Redis runs with `--save "" --appendonly no`: sessions, OPAQUE state and rate-limit counters exist only in memory. A restart signs everyone out, which is fine.
- MongoDB keeps its data in the `mongo-data` volume. Back it up like any database; it contains only ciphertext, verifiers and OPAQUE records.

Then bootstrap:

```sh
docker compose exec afuera afuera bootstrap
```

and open the printed link within 24 hours.

## 3. Zero logging in front of afuera

afuera itself writes nothing about requests. The things in front of it must not either:

- **Traefik access logs.** The stack sets, per router:

  ```
  traefik.http.routers.<router>.observability.accesslogs=false
  traefik.http.routers.<router>.observability.tracing=false
  ```

  This needs a Traefik v3 release with per-router observability options. Check once after deploying: make a request and confirm that nothing for this host appears in Traefik's access log. If your Traefik is older, turn the access log off globally or move afuera to an entrypoint without one.

- **Container logs.** afuera's own output is static (start-up line, error classes) and kept small with `json-file`, 1 MB, two files. MongoDB and Redis use the `none` log driver. If your host ships container logs elsewhere (Loki, journald), that is fine for afuera's static lines; do not change the database log drivers back.

- **Anything else in the path**: a CDN, a WAF or a load balancer in front of Traefik keeps its own logs. Do not put one there, or turn its logs off for this host.

- **Monitoring**: `/healthz` answers `ok` and is the only endpoint meant for probes. There is no metrics endpoint: counting requests per service would be logging.

## 4. Certificate Transparency and the wildcard option

Every publicly trusted TLS certificate is recorded in public Certificate Transparency logs, searchable by anyone (crt.sh and others). A certificate for `gateway.example.org` therefore announces that host name to the world, under the parent domain, the moment it is issued. The boring public face holds against passers-by and scanners; it does not hold against someone who searches the CT logs for your domain.

A **wildcard certificate** for `*.example.org` keeps the individual host name out of the logs: they show only `*.example.org`.

To use one:

1. Configure a **DNS-01** certificate resolver in Traefik (Let's Encrypt issues wildcards only through DNS challenges). This is a one-time change to the shared Traefik's static configuration, for example with Cloudflare:

   ```yaml
   certificatesResolvers:
     letsencrypt-dns:
       acme:
         email: admin@example.org
         storage: /letsencrypt/acme-dns.json
         dnsChallenge:
           provider: cloudflare
   ```

   plus the provider's API token in Traefik's environment (`CF_DNS_API_TOKEN` for Cloudflare, scoped to DNS edit on that zone).

2. Add `deploy/komodo/compose.wildcard.yaml` as a second compose file of the stack, and set in its Environment:

   ```
   APP_CERT_RESOLVER=letsencrypt-dns
   APP_CERT_DOMAIN=example.org
   ```

3. Other stacks on the same domain can share the wildcard certificate; Traefik reuses it for any matching host.

Limits: the DNS record for the host is still visible to anyone who queries it by name, and passive DNS databases may pick it up once it is in use. The wildcard keeps the name out of the one place people look first; it does not make the host secret.

## 5. Updates

Production follows `:latest`, which moves only on a release tag. Deploy the stack in Komodo to pull it. Staging follows `:prerelease`.

## 6. Backups

| What | Where | Why |
|---|---|---|
| `OPAQUE_SERVER_SETUP` | password manager + offline | Without it no login works. |
| MongoDB `mongo-data` volume | your usual backup | Accounts, ciphertext, templates. Useless without users' passwords or recovery keys. |
| Redis | nothing | In-memory by design. |
