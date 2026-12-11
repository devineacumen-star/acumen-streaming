# AcumenFx streaming authentication Worker

This directory contains the source for the `acumenfx-streaming-auth`
Cloudflare Worker.

## Configuration

- Worker: `acumenfx-streaming-auth`
- Entry point: `src/worker.js`
- D1 binding: `DB`
- D1 database: `acumenfx-streaming-users`
- D1 database ID: `2c5f798d-f4bf-44b0-8ccb-4271804b242e`
- Resend binding: `RESEND_API_KEY`

The D1 database ID and name were verified with the authenticated Cloudflare
account.

## Secrets

`RESEND_API_KEY` is a Cloudflare Worker secret. It must not be added to
`wrangler.jsonc`, source files, `.dev.vars.example`, or Git.

For local development, copy `.dev.vars.example` to `.dev.vars` and set the
secret there. `.dev.vars` is ignored by Git. Do not commit a populated
`.dev.vars` file.

Create a secret-bearing Worker version without printing the key:

```sh
npx wrangler versions secret put RESEND_API_KEY \
  --name acumenfx-streaming-auth \
  --message "Move Resend API key to encrypted Worker secret"
```

The command prompts for the secret and prints the new version ID. Do not pass
the value on the command line, commit it, or write it to a file. Deploy that
version only after confirming the key is valid, then test email delivery.
If email delivery fails, redeploy the previous version ID to restore the old
binding while the key is corrected.

## Database migration

The additive migrations add a nullable `display_name` column to `users` and a
per-user `user_library` table for favorites and continue-watching history. They
do not delete or rewrite existing user records.

Validate the migration against an isolated local D1 database:

```sh
npx wrangler d1 migrations apply acumenfx-streaming-users --local --force
```

Confirm the pending remote migration:

```sh
npx wrangler d1 migrations list acumenfx-streaming-users --remote
```

Apply it only after the Worker and frontend checks pass:

```sh
npx wrangler d1 migrations apply acumenfx-streaming-users --remote
```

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

The Worker supports registration, login, email verification,
verification-code resend, profile lookup, logout, password reset, and health
checks. It uses PBKDF2 password hashes and stores session token hashes in D1.

Authenticated account-management endpoints:

- `POST /api/me/display-name`
- `POST /api/me/profile-picture`
- `DELETE /api/me/profile-picture`
- `POST /api/me/username`
- `POST /api/me/email`
- `POST /api/me/password`
- `GET /api/me/sessions`
- `POST /api/me/sessions/logout-other`
- `POST /api/logout-all`
- `DELETE /api/me`

Authenticated personal-library endpoints:

- `GET /api/library`
- `POST /api/library`

Username, email, and password changes require the account's current password.
Email changes send a verification code to the new address and invalidate
existing sessions until the new address is verified. Password changes invalidate
all existing sessions and require a fresh sign-in.

Session management lists active devices without exposing session tokens.
Signing out other devices keeps the current session active. Signing out all
devices invalidates every session. Account deletion requires the current
password and permanently removes the account, library, verification records,
and sessions.
