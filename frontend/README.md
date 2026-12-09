# Notes - frontend

The React single-page app of [Notes](../README.md). Setup, the stack and the design decisions
are described in the root README; this page maps the code.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Vite dev server on port 5173, with hot reload |
| `npm run build` | the production bundle in `dist/`, which the backend serves |
| `npm test` | Vitest, both projects: jsdom, and real headless Chromium, Firefox and WebKit for `*.browser.test.ts` |
| `npm run test:watch` | Vitest in watch mode |
| `npm run lint` | Oxlint |
| `npm run lint:types` | Oxlint's type-aware rules |
| `npm run typecheck` | `tsc --noEmit`, the only step that checks types: the build strips them unchecked |
| `npm run knip` | unused files, exports and dependencies |

The browser tests need the browser builds once:
`npx playwright install --with-deps --only-shell chromium firefox webkit`. On Linux, `--with-deps`
also installs the system libraries the three browsers need (WebKit needs the most) with the
system package manager, through `sudo`.

`VITE_BACKEND` in `.env` tells the dev server where the API is (see `.env.example`). The
production build leaves it empty (`.env.production`), so the app calls its own origin.

## Layout

| Path | What lives there |
|---|---|
| [`src/main.tsx`](src/main.tsx), [`src/components/routes.tsx`](src/components/routes.tsx) | entry point and the route tree, signed in and signed out |
| [`src/components/Todos/`](src/components/Todos), [`src/components/Quotes/`](src/components/Quotes) | one folder per section: list (`read.tsx`), editor (`save.tsx`), card |
| [`src/components/CardList/`](src/components/CardList) | the sortable card grid shared by the sections, and its ordering logic |
| [`src/components/User/`](src/components/User) | sign-up, sign-in and the lock screen |
| [`src/contexts/`](src/contexts) | authentication and theme |
| [`src/e2ee/`](src/e2ee) | the crypto core: master key, AES-GCM envelopes, section content, local cache keys (HKDF), the encrypted key handover between tabs (ECDH), base64 |
| [`src/sync/`](src/sync) | the local mirror: the pure sync core, the item map, the store interface, the in-memory store, and the encrypted IndexedDB store with its opener and the browser salt |
| [`src/types/api.ts`](src/types/api.ts) | valibot schemas for every server response; the TypeScript types are derived from them |
| [`src/paths.ts`](src/paths.ts), [`src/endpoints.ts`](src/endpoints.ts) | route and API addresses, each defined once |
| [`src/test/`](src/test) | shared test helpers |

The rest of `src/` holds the session plumbing: the master key's lifetime in memory and its
handover to other tabs (`masterKeySession.ts`), idle detection across tabs (`idle.ts`, `browserActivity.ts`),
sign-out broadcast to other tabs (`sessionBroadcast.ts`), save retries and encrypted drafts
(`saveRetry.ts`, `drafts.ts`, `draftCrypto.ts`), and the request and error helpers
(`httpError.ts`, `requestFailure.ts`, `contractFault.ts`).

## Conventions

- **Values from outside are `unknown` until checked.** A server response, a cookie, local
  storage or an environment value is narrowed by a valibot schema or a type guard, never by an
  `as` cast or a generic type argument. A response that fails its schema is reported to the
  server as a contract fault.
- **Data loaders guard against stale responses.** An effect that loads data and can re-run
  ignores a response that arrives after a newer request; every such guard has a test that
  delivers the responses in reverse order.
- **Browser-dependent code is tested in real browsers.** Files named `*.browser.test.ts`
  run in headless Chromium, Firefox and WebKit, where WebCrypto, IndexedDB and the native
  base64 codec behave as in production; everything else runs in jsdom.
- **Identifiers are English, comments and test names Hungarian.** The project's full rule set
  is in [`CLAUDE.md`](../CLAUDE.md).
