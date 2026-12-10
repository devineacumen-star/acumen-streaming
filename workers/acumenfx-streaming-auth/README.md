# AcumenFx streaming authentication Worker

This directory contains the recovered source for the `acumenfx-streaming-auth`
Cloudflare Worker. The source is kept unchanged from the live Worker; only
Wrangler configuration and project documentation are added here.

## Configuration

- Worker: `acumenfx-streaming-auth`
- Entry point: `src/worker.js`
- D1 binding: `DB`
- D1 database: `acumenfx-streaming-users`
- D1 database ID: `2c5f798d-f4bf-44b0-8ccb-4271804b242e`
- Resend binding: `RESEND_API_KEY`

The D1 database ID and name were verified with the authenticated Cloudflare
account. The Worker uses the existing database schema and does not run
migrations.

## Secrets

`RESEND_API_KEY` is a Cloudflare Worker secret. It must not be added to
`wrangler.jsonc`, source files, `.dev.vars.example`, or Git.

For local development, copy `.dev.vars.example` to `.dev.vars` and set the
secret there. `.dev.vars` is ignored by Git. Do not commit a populated
`.dev.vars` file.

The production secret is already managed by Cloudflare. This recovery project
does not upload, replace, or remove any secret.

## Development

```sh
npm install
npm run dev
```

The local development command does not deploy or modify the live Worker.

## Verification

Run a dry-run build without deploying:

```sh
npx wrangler deploy --dry-run
```

The recovered Worker supports registration, login, email verification,
verification-code resend, profile lookup, logout, password reset, and health
checks. It uses PBKDF2 password hashes and stores session token hashes in D1.
