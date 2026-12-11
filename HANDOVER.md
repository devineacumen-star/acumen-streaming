# AcumenFx Full Handover

This document is the operational and technical handover for the AcumenFx
website as of 2026-12-11.

## 1. What the website is

AcumenFx is a Cloudflare-hosted streaming discovery website with:

- Movie and TV catalogue browsing.
- Search suggestions and full search.
- Movie and TV detail pages.
- TV season and episode selection.
- Third-party movie/TV embed playback.
- A signed-in My List and continue-watching history.
- Account registration, email verification, sign-in, password reset, and profile
  management.
- Live football fixture browsing and third-party football embeds.
- A lightweight PWA shell and offline fallback.
- Privacy, terms, and content-disclaimer pages.

The website is not a media host. It discovers metadata and loads third-party
embeds. Availability, legal access, and stream reliability depend on external
providers.

## 2. Live services

| Service | Live address |
| --- | --- |
| Main website | https://acumen-74p.pages.dev/ |
| Authentication API | https://acumenfx-streaming-auth.devineacumen.workers.dev |
| TMDB/metadata API | https://acumenfx-tmdb.devineacumen.workers.dev |
| Football API | https://api.esportex.site/api/streams |
| Image CDN | https://image.tmdb.org/t/p |

Cloudflare Pages project: `acumen`  
Cloudflare Worker: `acumenfx-streaming-auth`  
Cloudflare D1 database: `acumenfx-streaming-users`  
D1 database ID: `2c5f798d-f4bf-44b0-8ccb-4271804b242e`

The repository remote is:

```text
https://github.com/devineacumen-star/acumen-streaming
```

The repository branch used for production is `main`.

## 3. Repository layout

```text
index.html                 Main HTML, styles, page structure, and metadata
app.js                     Catalogue, search, detail, player, and football logic
auth.js                    Authentication, profile, library, and account logic
sw.js                      Service worker
manifest.webmanifest       PWA manifest
favicon.svg                Site icon
_headers                   Cloudflare Pages security headers
privacy.html               Privacy policy
terms.html                 Terms of use
disclaimer.html            Content disclaimer
README.md                  Short repository overview
HANDOVER.md                This handover document

workers/acumenfx-streaming-auth/
  src/worker.js            Authentication API implementation
  migrations/              Additive D1 migrations
  test/worker.test.js      Authentication Worker tests
  wrangler.jsonc           Worker/D1 configuration
  package.json             Wrangler and test commands
  README.md                Worker-specific operational notes
```

The old duplicate pages, backup HTML, swap file, and unused static assets were
removed. Do not restore `2-index.html`, `Index.html`, `index-backup.html`,
`football.js`, or `streams.json` as live files.

## 4. Frontend architecture

### `index.html`

`index.html` contains:

- All page sections and forms.
- The complete CSS.
- SEO/social metadata.
- PWA manifest and favicon links.
- Script references to `/app.js` and `/auth.js`.
- Footer links to privacy, terms, and disclaimer pages.

The main navigation is a single-page interface. JavaScript hides and shows
sections rather than loading separate application pages.

### `app.js`

`app.js` manages:

- Movie and TV catalogue loading.
- Search and suggestions.
- Browse mode: discover, movies, or TV.
- Pagination.
- Detail pages and URL `watch`/`type` parameters.
- TV season/episode selection.
- Playback through VidSrc.
- My List and continue-watching state.
- Sharing.
- Football fixtures and filters.
- Football server selection.
- Retry and error states.

The catalogue API is:

```text
https://acumenfx-tmdb.devineacumen.workers.dev
```

The frontend first tries same-origin local `/api/*` routes, then falls back to
the external Worker. This supports the current Pages deployment while retaining
the external API fallback.

### `auth.js`

`auth.js` manages:

- Registration.
- Email verification and resend.
- Sign-in.
- Forgot/reset password.
- Profile lookup and account navigation.
- Display name, username, email, and password changes.
- Profile picture upload/removal.
- Session listing and sign-out-all-devices.
- Permanent account deletion.
- Saved library loading and retry feedback.
- Session restoration after browser refresh.
- Service-worker registration.

The session token is stored in browser `localStorage` under:

```text
acumenfx_session
```

The token is sent as:

```text
Authorization: Bearer <token>
```

The server stores only a SHA-256 hash of the token. The browser stores the raw
token.

### PWA and security

`sw.js` caches the main shell and uses network-first fetching with cache fallback.
It is intentionally simple; it does not cache authenticated API responses.

`_headers` applies:

- `X-Content-Type-Options`
- `X-Frame-Options`
- `Referrer-Policy`
- `Permissions-Policy`
- Content Security Policy

Cloudflare Pages applies `_headers` from the deployed root.

## 5. Authentication Worker

The Worker entry point is:

```text
workers/acumenfx-streaming-auth/src/worker.js
```

The Worker uses the D1 binding `DB` and the secret `RESEND_API_KEY`.

### Passwords

- New passwords are hashed using salted PBKDF2-SHA256.
- Current iteration count: `210000`.
- Existing older hashes remain compatible through `checkPassword`.
- Passwords are never stored in plain text.

### Verification codes

- Six-digit codes are generated.
- Codes expire after ten minutes.
- Only SHA-256 hashes are stored.
- Codes are used for signup verification and password reset.

### Sessions

- Raw session tokens are random 32-byte values, base64url encoded.
- The server stores a SHA-256 hash of each token.
- Sessions expire after 30 days.
- `/api/health` removes expired sessions, verification codes, and rate-limit
  records.

### Rate limiting

The Worker applies IP-based limits and email-based limits to sensitive actions.
The live D1 table `auth_rate_limits` stores counters and expiry timestamps.

### CORS

The Worker currently permits the production frontend origin:

```text
https://acumen-74p.pages.dev
```

If the production domain changes, update `SITE_ORIGIN` in `worker.js` and
redeploy.

## 6. Worker API endpoints

Public endpoints:

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/health` | D1 health check and expired-record cleanup |
| POST | `/api/register` | Create an account |
| POST | `/api/verify` | Verify signup email |
| POST | `/api/resend-verification` | Resend signup code |
| POST | `/api/login` | Create a session |
| POST | `/api/forgot` | Request password-reset code |
| POST | `/api/reset` | Reset password |

Authenticated endpoints:

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/me` or `/api/profile` | Current profile |
| GET | `/api/sessions` | Active sessions |
| GET | `/api/library` | Load watchlist/history |
| POST | `/api/library` | Save watchlist/history |
| POST | `/api/me/display-name` | Update display name |
| POST | `/api/me/profile-picture` | Set/remove profile picture |
| POST | `/api/me/username` | Change username |
| POST | `/api/me/email` | Change email |
| POST | `/api/me/password` | Change password |
| DELETE | `/api/me` | Permanently delete account |
| POST | `/api/logout` | End current session |
| POST | `/api/logout-all` | End every session |

Changing username, email, or password requires the current password.
Changing email invalidates existing sessions and requires verification.
Changing password invalidates every existing session.

## 7. D1 database

Live tables:

### `users`

- `id` TEXT primary key
- `username` TEXT unique, case-insensitive
- `email` TEXT unique, case-insensitive
- `password_hash` TEXT
- `email_verified` INTEGER
- `created_at` INTEGER
- `updated_at` INTEGER
- `display_name` TEXT
- `profile_picture` TEXT

### `sessions`

- `id` TEXT primary key: SHA-256 token hash
- `user_id` TEXT
- `expires_at` INTEGER
- `created_at` INTEGER

### `verification_codes`

- `id` TEXT primary key
- `user_id` TEXT
- `code_hash` TEXT
- `purpose` TEXT
- `expires_at` INTEGER
- `created_at` INTEGER

### `user_library`

- `user_id` INTEGER primary key
- `watchlist` TEXT JSON
- `history` TEXT JSON
- `updated_at` INTEGER

The current schema uses `user_id INTEGER` in `user_library`, while the
application's user IDs are text UUIDs. This is a known schema mismatch and
should be repaired before relying on large-scale library writes. A future
schema cleanup must preserve existing data and should migrate the column to
TEXT.

### `auth_rate_limits`

- `rate_key` TEXT primary key
- `attempts` INTEGER
- `window_started_at` INTEGER
- `expires_at` INTEGER

Migrations:

```text
0001_add_display_name.sql
0002_add_user_library.sql
0003_add_profile_picture.sql
```

Migrations are additive and should not be edited after application.

## 8. Account and user flows

### Registration

1. User submits username, email, and password.
2. Worker validates input and rate limits.
3. Worker creates a user with `email_verified = 0`.
4. Worker creates a six-digit verification code.
5. Resend sends the code.
6. User enters the code.
7. Worker marks the email verified.

If email delivery fails, the user creation is rolled back.

### Sign-in

1. User submits username/email and password.
2. Worker verifies the password.
3. Worker requires a verified email.
4. Worker creates a session token and stores its hash.
5. Browser stores the raw token in `localStorage`.
6. Frontend loads profile and personal library.

### Profile and library

The frontend calls `/api/me` and `/api/library` after sign-in.
Profile pictures are stored in D1 as resized WebP data URLs.
The browser retains a local fallback for older photos.

My List and history updates are queued in the browser. Failed saves show a
visible retry control. The queue is not persisted across a full browser reload,
so a failed save can still be lost if the browser closes before retry.

### Account deletion

The frontend asks for confirmation and the current password.
The Worker deletes library, verification codes, sessions, and user records.
This action is permanent.

## 9. Local development

Requirements:

- Git
- Node.js
- npm
- Cloudflare account access
- Wrangler authentication

Frontend development:

```sh
cd /workspaces/acumen-streaming
python3 -m http.server 8080
```

Open:

```text
http://localhost:8080/
```

The frontend still calls the live APIs, so local frontend work can affect live
account data and live third-party APIs.

Worker development:

```sh
cd workers/acumenfx-streaming-auth
npm install
npm run dev
```

`npm run dev` is local-only. It does not deploy.

Tests:

```sh
cd workers/acumenfx-streaming-auth
npm test
```

Tests currently cover:

- Health endpoint.
- Invalid profile-picture input.
- Profile-picture removal.
- Account deletion password requirement.
- Unauthenticated session lookup.

The tests use a fake D1 interface and do not test real email delivery or remote
D1 behavior.

## 10. Deployment procedure

### Before deployment

1. Confirm the repository is clean:

   ```sh
   git status
   ```

2. Run syntax checks:

   ```sh
   node --check app.js
   node --check auth.js
   node --check sw.js
   node --check workers/acumenfx-streaming-auth/src/worker.js
   ```

3. Run Worker tests:

   ```sh
   cd workers/acumenfx-streaming-auth
   npm test
   ```

4. Run a Worker dry-run:

   ```sh
   npx wrangler deploy --dry-run
   ```

### Worker deployment

```sh
cd workers/acumenfx-streaming-auth
npx wrangler deploy
```

The live Worker URL is:

```text
https://acumenfx-streaming-auth.devineacumen.workers.dev
```

### D1 migration

Check pending migrations:

```sh
npx wrangler d1 migrations list acumenfx-streaming-users --remote
```

Apply migrations:

```sh
npx wrangler d1 migrations apply acumenfx-streaming-users --remote --force
```

Apply migrations before deploying a Worker that requires a new column/table.
Never edit an applied migration.

### Pages deployment

From the repository root:

```sh
workers/acumenfx-streaming-auth/node_modules/.bin/wrangler pages deploy . \
  --project-name acumen --branch main
```

The production site is:

```text
https://acumen-74p.pages.dev/
```

Cloudflare Pages may cache files. Test a direct deployment URL if production
still shows an older file.

### Git synchronization

```sh
git add -A
git commit -m "Describe the change"
git push origin main
```

Do not commit secrets or populated `.dev.vars`.

## 11. Operations and troubleshooting

### Website loads but catalogue is empty

Check:

- `acumenfx-tmdb` Worker health.
- Browser Network tab for `/api/movies` or `/api/tv`.
- CSP errors in the browser console.
- External metadata provider availability.

The frontend tries local API routes, then the external metadata Worker.

### Sign-in fails

Check:

- `/api/health`.
- Browser Network response from `/api/login`.
- Email verification status.
- Worker logs in Cloudflare.
- D1 `users` row.

The Worker returns generic login errors for incorrect credentials.

### Verification email does not arrive

Check:

- `RESEND_API_KEY` exists as a Worker secret.
- Resend sender/domain configuration.
- Worker logs for Resend response details.
- D1 `verification_codes`.

Do not print or place the secret in source files.

### Profile picture does not appear

Check:

- Browser Network response from `/api/me/profile-picture`.
- `/api/me` response for `profile_picture`.
- D1 `users.profile_picture`.
- Image data URL size and format.

The frontend resizes images to 512x512 WebP before upload.

### My List or history is missing

Check:

- Browser has a valid `acumenfx_session`.
- `/api/library` GET response.
- D1 `user_library`.
- Visible library-save retry state.
- Browser console for queued save failures.

### Football page fails

Check:

- `https://api.esportex.site/api/streams`.
- Match `kickoff` and `endTime` fields.
- Browser console for malformed data.
- Third-party stream iframe availability.

The frontend now guards malformed dates and offers a retry button.

### Worker returns 1101

This is a Cloudflare runtime error. Check:

- Worker deployment logs.
- Missing `DB` binding.
- Missing `RESEND_API_KEY`.
- D1 schema mismatch.
- JavaScript runtime exception.

Re-run:

```sh
npx wrangler deploy --dry-run
```

## 12. Security and privacy notes

- Never commit `RESEND_API_KEY`.
- Never print secrets in logs or terminal output.
- Session tokens are localStorage tokens; a future hardening step should move
  them to secure HttpOnly cookies.
- The current CSP allows inline scripts because the original site was
  monolithic. After further modularization, remove `'unsafe-inline'`.
- Third-party embeds may set cookies or collect network data.
- Football and movie/TV stream providers are external and not controlled by
  this repository.
- Account deletion is permanent and should be tested in a non-production
  account before operational use.

## 13. Known limitations and next work

1. `user_library.user_id` currently uses INTEGER, while user IDs are TEXT UUIDs.
   Review this before a future schema migration.
2. Session tokens remain in `localStorage`; HttpOnly cookies would be safer.
3. Frontend tests are not yet present.
4. No automated CI workflow is configured.
5. The service worker cache version must be bumped whenever the static shell
   changes materially.
6. The current PWA icon is a simple SVG; dedicated PNG icons would improve
   install appearance.
7. The live server may depend on external metadata and stream providers whose
   availability changes.
8. The My List queue is in-memory and can lose unsaved changes if the browser
   closes before a successful retry.
9. The CSP still permits inline scripts for compatibility.
10. The worker's CORS origin is hardcoded; a custom domain requires a code
    change.

## 14. Handover checklist

Before handing over:

- Confirm the new owner has GitHub repository access.
- Confirm the new owner has Cloudflare account access.
- Confirm the new owner can access the Pages project and Worker.
- Confirm the Resend account/domain is owned and recoverable.
- Confirm the external metadata and football providers remain available.
- Confirm the production URL and custom-domain plan.
- Confirm backup/restore responsibility for D1.
- Confirm privacy, terms, and content-disclaimer text is legally appropriate.
- Confirm the operator understands that stream embeds are third-party content.
- Run the test suite and a dry-run deployment.
- Verify `/api/health`.
- Verify registration, verification, sign-in, profile update, library save,
  password reset, logout, and account deletion using a test account.

## 15. Short spoken handover script

"AcumenFx is a Cloudflare Pages website backed by a Cloudflare Worker and D1
database. The main frontend is `index.html`, with catalogue and football logic
in `app.js`, and account logic in `auth.js`. The Worker is
`workers/acumenfx-streaming-auth/src/worker.js`. It handles registration,
verification, login, sessions, profile changes, My List, password reset, and
account deletion. Passwords are PBKDF2 hashes, and session tokens are random
tokens whose hashes are stored in D1. The live site is on Cloudflare Pages,
the Worker is on workers.dev, and the database is `acumenfx-streaming-users`.
The site uses external metadata and stream providers, so the repository does
not host media. Deploy the Worker from its directory, deploy the static root
to the `acumen` Pages project, run tests, check `/api/health`, and push the
commit to `main`. Never commit the Resend API key."
