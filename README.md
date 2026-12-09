# Notes

A self-hosted notes app with end-to-end encryption in the making: to-dos and quotes today,
more sections planned. React 19 and TypeScript in the browser, Express 5 and FerretDB on a
Raspberry Pi 4B.

> **Work in progress.** The app runs on its own hardware. The end-to-end encryption (E2EE)
> is being built in phases: the parts marked done below are implemented and tested; switching
> the encryption on in production is phase F4. There is no public demo.

## Status

| Area | State |
|---|---|
| To-do and quote sections, accounts, sessions, backups | Done |
| E2EE F1 - crypto core, enrollment and unlock, quotes encrypted in the browser | Done |
| E2EE F2 - offline decryption of the encrypted backups | Done |
| E2EE F3-0 - sparse ordering, so large lists stay fast to reorder | Done |
| E2EE F3a - delta sync API on the server | Done |
| E2EE F3b - client sync and encrypted local cache | **In progress** |
| E2EE F3c-F3e - client-side search, windowed list rendering, wrap-up | Planned |
| E2EE for the to-do section | Planned |
| E2EE F4 - go-live | Planned |
| More sections (movies, series, books, notes, bookmarks) | Planned |

F3b so far: a browser-wide idle lock, a per-device secret issued by the server, HKDF key
derivation for the local cache, the pure sync core with an in-memory store, and the encrypted
IndexedDB cache with its opener and partial reloads (a tab rereads only the records another tab
changed), tested in Chromium, Firefox and WebKit. Ending a session overwrites the key bytes in
memory, and tabs hand the master key to each other only encrypted. Next: a fresh browser process
at every sign-out, deleting the local cache at full sign-out, the sync engine, and serving the
quote list from the local mirror.

The project started as a port of my 2022 thesis project, a React + Express + MongoDB to-do
app. It kept the old design, most of the components and the Express + Mongoose backend, then
grew: TypeScript, a section model, a security overhaul and the encryption work.

## What it does

- **Sections.** Each content type is a section with its own collection, API routes and URL
  (`/to-dos`, `/quotes`). Filters inside a section are routes over a field of that section,
  for example a to-do category or colour.
- **To-dos.** Tasks with done flags, a completion percentage, categories and colours, and
  drag-and-drop ordering.
- **Quotes.** Text, author and font size, encrypted in the browser before upload: the
  server stores ciphertext only.
- **Accounts and sessions.** Sign-up, sign-in, a lock screen, an idle sign-out after 15
  minutes that is measured across all tabs of the browser, and sign-out everywhere.
- **Unsaved work survives.** A failed save is retried, then kept as an encrypted local draft.
- **Light and dark theme**, an accent colour per section, and a mobile-first layout.

## Tech stack

| Part | Technologies |
|---|---|
| Frontend | React 19, React Router 7, TypeScript 7 (strict), Vite 8, valibot, axios, Bootstrap 5, dnd-kit, Floating UI, @noble/ciphers (AES-GCM), hash-wasm (Argon2id in WebAssembly) |
| Backend | Node.js 22, Express 5, Mongoose 8, argon2, jsonwebtoken, helmet |
| Database | FerretDB 2 on PostgreSQL 16 with the DocumentDB extension |
| Tests | Vitest 4 with Testing Library (jsdom) and real headless Chromium, Firefox and WebKit (Playwright); node:test with supertest |
| Tooling | Oxlint (with type-aware rules), Knip for dead code, GitHub Actions, Dependabot |
| Hosting | Raspberry Pi 4B, Ubuntu LTS, systemd |

## Architecture

```mermaid
flowchart LR
    UI["Browser<br/>React SPA<br/>encrypts and decrypts content"]
    API["Express 5<br/>JSON API + the built SPA"]
    DB["FerretDB 2"]
    PG[("PostgreSQL 16<br/>+ DocumentDB")]
    UI -- "JSON, ciphertext for<br/>encrypted sections" --> API
    API -- "MongoDB wire protocol" --> DB --> PG
```

- **A monorepo** with `frontend/`, `backend/` and `deploy/`. In production one Express process
  serves the API and the built single-page app from the same origin, so the app needs no CORS
  and calls the API with relative URLs; CORS is configured for the Vite dev server only.
- **FerretDB instead of MongoDB.** The Mongoose code speaks the MongoDB wire protocol, and the
  data lives in PostgreSQL. FerretDB has its own cost profile, and two design decisions below
  come from measuring it.
- **One collection per section**, not one polymorphic table: each section owns its schema,
  validation, quotas and indexes. Two vocabularies are kept apart on purpose: a *section* is a
  content type, a *category* is a classification inside a section. Where two sections
  deliberately behave differently, the code says so in a comment starting with `ELTÉRÉS`
  ("deviation"), naming the counterpart file and the reason.
- **Sparse ordering.** Keeping a dense 1..n order meant renumbering on every insert, and on
  FerretDB that costs about 1.2 ms per document: inserting at the top of a 10,000-item list
  took 12.3 s. Order keys now leave gaps of 2^16, and the server computes a midpoint from the
  neighbours.
- **Delta sync** with a per-user change sequence and tombstones for deletions. The server reads
  in bounded sequence windows, because on FerretDB the obvious "sequence greater than the
  cursor, sorted, limited" query got quadratic with size (29 s for 50,000 items); a bounded
  window is linear.
- **Search moves to the client.** Once content is encrypted the server cannot search it, so the
  plan (F3c) is a vocabulary index built in a Web Worker over the local mirror. The section
  views target about 10,000 items, so the lists will render only what is on screen (F3d).
- **Everything from outside is `unknown` until checked.** Server responses, cookies, local
  storage and environment values are narrowed by a valibot schema
  ([`frontend/src/types/api.ts`](frontend/src/types/api.ts)) or a type guard
  ([`frontend/src/httpError.ts`](frontend/src/httpError.ts)), never by an `as` cast or a generic
  type argument, which only tell the compiler to trust the caller. A response that does not
  match its schema is reported to the server as a contract fault.
- **Measured on the target device.** Performance budgets are checked on a high-end Android
  phone and again with Chrome's 4x CPU throttling as a stand-in for a mid-range one.

## Security decisions

- **Sessions.** A 15-minute JWT in an `HttpOnly`, `SameSite=Strict` cookie, verified on every
  request, with a token version on the account so that "sign out everywhere" revokes every
  session on the server. This replaces the original app's design, which identified the user
  from a client-side cookie without any server-side check.
- **CSRF**: the strict cookie, plus a check of the browser-set `Sec-Fetch-Site` and `Origin`
  headers on every write.
- **Passwords.** argon2id with 46 MiB of memory, a cost measured on the Pi to match the old
  bcrypt latency; old bcrypt hashes are upgraded at the next sign-in. A password may contain any
  printable character, spaces and accented letters included, and is Unicode-normalized (NFKC)
  before hashing and key derivation, so the same password typed on another keyboard still
  matches. Sign-in is rate-limited per IP and per account, and an unknown name gets the same
  response, status and timing as a wrong password.
- **End-to-end encryption.** A random master key lives only in the browser's memory. It is
  wrapped with a key derived from the password by Argon2id in the browser, and the server
  stores only the wrapped key, sealed once more with a server-side pepper. When a session ends,
  the app overwrites the key arrays it holds instead of just releasing them: a released array
  stays in memory until something else takes its place (measured in Chromium). JavaScript
  strings, such as the password or the decrypted text, cannot be overwritten this way. A locked
  tab can take the key from an unlocked one without the password, but only sealed to a one-time
  P-256 key pair (ECDH, HKDF-SHA-256, AES-GCM): the message passes through the browser's
  long-lived main process, where a key sent in the clear was measured to linger. Each tab checks
  that the other's public key is a point on the curve itself, because WebKit's Linux build
  accepted points off the curve (measured). Content is
  encrypted with AES-256-GCM, and the authenticated data binds each envelope to its section
  and id, so an envelope moved to another item fails to decrypt. The server checks the
  envelope's shape strictly but cannot read it. There is no recovery key: a lost password
  means lost data. The full design, threat model and measurements are in [`E2EE.md`](E2EE.md)
  (in Hungarian).
- **Least disclosure.** The client gets a generic error and the log gets the detail. A missing
  item and someone else's item get the same 403. The framework's default 404 page is replaced,
  and source maps are not served.
- **Outgoing data is a whitelist.** Every section model's `toJSON` lists the fields that may
  leave the server ([`backend/src/publicJson.js`](backend/src/publicJson.js)), so a new schema
  field does not leak by default. Writes accept an explicit list of fields, and the value of
  each allowed field is constrained too.
- **The log is an output channel.** The log gate redacts secrets, and control characters in
  anything that came from outside are escaped, so a request cannot forge log lines.
- **A strict Content Security Policy**: scripts only from the app's own origin or by hash, no
  `unsafe-inline`, and Trusted Types for the DOM sinks. Plus a Permissions-Policy and
  `no-store` on API responses.
- **What the browser does on its own.** Chrome writes the text typed into form fields, a
  revealed password included, to its session files (measured), so every form has
  `autocomplete="off"`, and spell checking, translation and writing assistance are switched
  off for the whole app. Whatever the app must keep locally is stored encrypted, and deleting
  it means deleting the server-held key: the browser's own storage keeps overwritten values on
  disk (measured), so deleting the bytes is not enough. The keys the server holds for a client
  (the wrapped master key, the per-device secrets, the draft key) are themselves stored sealed
  with a server-side pepper, so a leaked database dump alone does not reveal them.
- **What a copy of the device's disk still shows: names, not content.** The browser writes every
  visited address to its history, including the ones the app changes without a page load
  (measured in Chrome), and a web page cannot switch that off. The addresses name the
  section, a to-do category or colour, and the id of an opened item. The app itself keeps two
  such names in local storage: the last opened section, and while a failed save is kept as a
  draft, a storage key with the draft's section and item id (the draft itself is encrypted).
- **Least privilege on the host.** The app runs as its own service user, every systemd unit
  is sandboxed, the units that only send mail run as dynamic users, and scripts run by root
  or a system user get their secrets as systemd credentials instead of sourcing a file. The
  disk is LUKS2-encrypted and the passphrase is not stored on the device, so the data of a
  stolen, powered-off machine cannot be read; the cost is a manual unlock after every boot.
- **Backups that do not need the app.** A daily JSON export of the owner's data and a daily
  full database dump, each with retention that only removes old files once the newest one is
  known to be complete, and a mail when a backup fails. Encrypted exports can be decrypted
  offline with a standalone script
  ([`backend/scripts/decrypt-export.js`](backend/scripts/decrypt-export.js)).

## Tests

About 1,690 automated tests as of November 2026, roughly 840 in the backend and 850 in the
frontend.

- **Backend**: `node:test` with supertest. The tests build their own Express app and mock the
  Mongoose models, so they need no database.
- **Frontend**: Vitest with Testing Library in jsdom for components, and real headless Chromium,
  Firefox and WebKit where jsdom is not faithful enough, such as WebCrypto, IndexedDB and the
  native base64 codec. Every browser test runs in all three engines, because they do not always
  implement the same standard the same way. WebKit is Playwright's Linux build of Safari's
  engine, not Safari itself.
- **Guards for rules that would otherwise break silently.** A route registered above the auth
  middleware becomes public without any error, so a test checks the auth boundary. Others
  check ownership isolation between users, values that the frontend and the backend must
  agree on, race conditions in data loaders, that the file names mentioned in comments and docs
  still exist, the privileges of the deploy units, and the repository's own style rules.
- **Mutation probes.** A new guard counts as tested once removing it makes exactly its own test
  fail and nothing else.
- **CI** (GitHub Actions) runs `npm audit`, lint, Knip and the tests for both packages, plus
  type-aware lint, the typecheck and the build for the frontend. Actions are pinned to commit
  SHAs and the token is read-only.

## Running locally

Requirements: Node.js 22 and a database that speaks the MongoDB wire protocol. Only FerretDB
2 (PostgreSQL 16 with the DocumentDB extension) is tested.

```sh
git clone https://github.com/griffffffin/notes.git

# Backend on http://localhost:3001
cd notes/backend
cp .env.example .env    # set DATABASE, JWT_SECRET and E2EE_PEPPER
npm ci
npm run dev

# Frontend on http://localhost:5173, in a second terminal
cd notes/frontend
cp .env.example .env    # VITE_BACKEND points at the backend
npm ci
npm run dev
```

Open the app at exactly the origin listed in the backend's `CORS_ORIGINS`
(`http://localhost:5173` by default): the CSRF check lets that one development origin through
by name and refuses every other cross-origin write.

Tests, from the repository root:

```sh
(cd backend && npm test)    # no database needed
(cd frontend && npx playwright install --with-deps --only-shell chromium firefox webkit && npm test)
```

In production the backend serves the bundle that `npm run build` writes to `frontend/dist`,
under the strict Content Security Policy. The systemd units and scripts of the Raspberry Pi
deployment are in [`deploy/`](deploy).

## Repository layout

```
backend/     Express API, Mongoose models, middleware, backup and maintenance scripts
frontend/    React app: components, contexts, e2ee/ (crypto), sync/ (local mirror)
deploy/      systemd units, timers and shell scripts for the deployment
.github/     CI workflow and Dependabot configuration
E2EE.md      the end-to-end encryption design, with measurements
NATIV-APP.md what only a native wrapper could switch off in the browser
LICENSE.md   the license (PolyForm Shield 1.0.0)
CLAUDE.md    the project's rules and conventions
```

## Language

Identifiers are in English. Comments, test names and the design documents are in Hungarian,
my native language, because they carry the reasoning behind the code. Commit messages are in
English and follow Conventional Commits.

## License

Notes is **source-available**, not open source. It is licensed under the
[PolyForm Shield License 1.0.0](LICENSE.md): you may use, study, change and self-host it for any
purpose except providing a product that competes with it. The fonts in `frontend/public/fonts`
are third-party works under the SIL Open Font License 1.1.
