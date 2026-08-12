# ServiceM8 Signature Backend (single project)

Consolidates the previous 6 deployments into one Vercel project. Standard
Vercel functions — one file per endpoint under `/api`, shared code in `/lib`.

## Endpoints

| Method | Path                         | Replaces                          | Called by      |
|--------|------------------------------|-----------------------------------|----------------|
| POST   | `/api/create-session`        | database `pushdatabase`           | Add-on         |
| GET    | `/api/get-session?k=`        | database `get-result`             | Signing page   |
| POST   | `/api/sign`                  | `get-terms` + note + attachment + docs `auth-test` | Signing page |
| GET    | `/api/signature-image?k=`    | (new) replaces the Drive image upload | Google Docs (server-side) |

The four separate write calls the page used to make are now **one** call to
`/api/sign`. That is what makes the result accurate: the server does the work,
then decides success. The page shows "captured" only on a `200`.

## Environment variables (Vercel → Settings → Environment Variables)

- `MONGODB_URI` — same Mongo connection string as before.
- `SERVICEM8_API_KEY` — the static ServiceM8 API key (single client, as-is).
- `GOOGLE_CLIENT_EMAIL` — service account email.
- `GOOGLE_PRIVATE_KEY` — service account key, with literal `\n` for newlines.
- `PUBLIC_BASE_URL` — **recommended.** The public origin of THIS deployment,
  e.g. `https://your-project.vercel.app`. Used to build the signature-image
  URL that Google fetches. If unset, it is inferred from request headers.

## IMPORTANT deploy note (doc flow)

`/api/signature-image` must be publicly reachable by Google's servers. If Vercel
**Deployment Protection / Vercel Authentication** is enabled, Google gets a login
page instead of the image and the doc PDF will fail. Disable protection on the
production deployment (or make this route public).

## What changed vs the old code

- **Accurate success.** `/api/sign` claims the link atomically
  (`pending -> processing`), does all ServiceM8/Google work with real error
  checks, and only then marks `done` and returns 200. No more "Signature
  Captured" after a silent failure.
- **No double-writes.** A second submit while one is in flight gets `409
  in_progress`; an already-signed link gets `409 already_signed`. Resumable
  progress flags mean a retry after a partial failure never creates a second
  note.
- **Reliable PDF.** The doc flow edits the doc in place (as before), but the
  image is inserted *before* the placeholder is deleted and the insert is
  retried — so a transient image-fetch failure can't misplace the signature or
  leave the doc half-edited. Each doc is assumed single-use (not reused across
  jobs).
- **Nothing is written to Drive.** The signature image is served from
  `/api/signature-image` and fetched by Google during compositing — no image
  upload, no doc copy, no shared-drive folder needed.
- **Smaller leak surface.** `/api/get-session` returns only `type`,
  `clientName`, `termsText`, `signatureStatus` — no `jobUUID`/`docId`.

## Frontend contract (for the next phase)

**On load:**
```
GET {BASE}/api/get-session?k=KEY
-> { type: "terms"|"doc", clientName, termsText, signatureStatus }
```
Branch on `type` (not on `docId`). If `signatureStatus === "done"`, show the
already-signed screen.

**On submit (single call):**
```
POST {BASE}/api/sign
body: { key: KEY, signature: "data:image/png;base64,..." }
```
- `200 { success: true }` -> show success.
- `409 { error: "already_signed" }` -> show already-signed.
- anything else -> show error, re-enable the button (safe to retry).

Remove the old calls to the note / attachment / docs / get-terms backends.

## Add-on change

Point the add-on's generate step at the new project:
```
https://<new-project>.vercel.app/api/create-session
```
(same JSON body as before). The two add-on bugs noted earlier — the missing
4th argument in the no-company `renderHTML(...)` call, and the un-escaped
`clientName` interpolation — still need fixing when we touch the add-on.
