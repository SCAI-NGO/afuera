# Changelog

## 0.1.0 (unreleased)

The first version of afuera: a self-hosted, invite-only API gateway with bring-your-own-key and credentials the server cannot read.

### New

- **Invite-only accounts with OPAQUE.** A super-admin is created with `afuera bootstrap`; everyone else joins through single-use invite links. Passwords never leave the browser.
- **Vault and recovery key.** Every stored credential is encrypted in the browser; a recovery key shown once at registration replaces a forgotten password.
- **Service templates.** Admins describe upstream services in YAML, which also generates the form users fill in. Import and export as YAML files.
- **Destination pinning.** Credentials remember where they may be sent; a changed template destination is refused until the user accepts it.
- **Gateway tokens with grants.** Tokens are made in the browser and shown once; each grants one stored credential per service. Mirrored inbound auth lets SDKs work by changing only their base URL.
- **Streaming proxy.** SSE and chunked responses pass through unbuffered; a client abort stops the upstream request.
- **Rate limits** per token and per user, with admin overrides.
- **Kill switch.** Users can destroy their account, credentials and tokens at once.
- **Unremarkable public face.** 1994 login page, CO2 decoy, and one byte- and time-identical 404 for every refusal.
- **Zero logging**, verified by a test that searches all output and both databases for marker secrets.
- **Docker image, Compose and a Komodo stack**, with Traefik access logs off and an optional wildcard certificate that keeps the host name out of CT logs.
