# Weftplane Console

The web console for Weftplane: a catalog browser, deployment views, an
approvals inbox, an audit viewer, policy/admin views, and Lens dashboards.
Built as a Vite + React + TypeScript SPA behind a thin BFF Node server, with
the `@weftplane/design-tokens` package — shipped as the
`ghcr.io/weftplane/console` image and the `weftplane-console` Helm chart.

## Architecture

The SPA never calls Core directly. Core serves no CORS headers, so the BFF is
the console's browser-facing API surface and enforces a closed route set:

- `/auth/*` session routes: `GET /auth/config`, `GET /auth/login`,
  `GET /auth/callback`, `GET /auth/session`, `POST /auth/session/refresh`,
  `POST /auth/session/pickup` (when enabled), and `POST /auth/logout`
- The `/v1/*` BFF surface, active only when `WFP_DEV_PROXY=1` (default off in
  `config.ts`; the Helm chart sets it to `1`):
  - Named `/v1/lens/*` query proxy: `traces`, `traces/{id}`, `usage`, `cost`.
    The BFF resolves the workspace name to a UUID, re-checks the caller's
    `whoami` bindings for a lens-capable built-in role, and injects the Lens
    query token server-side; the SPA sees neither the workspace UUID nor the
    Lens token. Unknown `/v1/lens/*` paths return 404 and are never forwarded.
  - Core passthrough for `GET`/`HEAD /v1/*` plus the single write
    `POST /v1/approvals/{id}/decision` (JSON body, `content-type` and
    `idempotency-key` forwarded)
- `POST /csp-report` for CSP violation reports

Handled `/auth/*` and `/v1/*` requests other than `GET /auth/login` and
`GET /auth/callback` require the `X-Weftplane-Console: 1` header. Paths under
`/auth/*` outside the closed set return 404. The static SPA surface accepts
only `GET`/`HEAD`; other methods return 405.

The access token lives in SPA memory; the refresh token is an `HttpOnly`,
`SameSite=Strict` cookie scoped to `/auth`, rotated on every refresh. The BFF
keeps session state in memory only (keyed by refresh-token hash) and drops it
on logout or refresh-family revocation. Auth paths:

- **Session pickup** (`POST /auth/session/pickup`) exchanges an `id_token` at
  Core `POST /v1/auth/sessions` or a one-time bootstrap token at Core
  `POST /v1/auth/bootstrap/session`; the response forwards Core's bootstrap
  `provisioned` object. Disable with `WFP_DISABLE_PICKUP=1`.
- **OIDC authorization code + PKCE** activates when
  `WFP_IDP_AUTHORIZE_URL`, `WFP_IDP_TOKEN_URL`, `WFP_IDP_CLIENT_ID`, and
  `WFP_CONSOLE_URL` are configured. `GET /auth/login` redirects to the IdP
  authorize URL with state, nonce, PKCE S256, and
  `redirect_uri=<WFP_CONSOLE_URL>/auth/callback`; the callback checks the
  single-use state cookie, exchanges the code server-side, and creates the
  Core session.

The BFF applies a strict CSP and security headers on every response
(`default-src 'none'`, `frame-ancestors 'none'`, `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
`Cross-Origin-Opener-Policy: same-origin`). `upgrade-insecure-requests` is
env-gated via `WFP_CSP_UPGRADE_INSECURE_REQUESTS` (default on; disable for
plain-HTTP deployments). `WFP_CSP_REPORT_ONLY=1` sends the policy as
`Content-Security-Policy-Report-Only`.

## Layout

| Path | What |
|---|---|
| `packages/design-tokens` | Brand palette as primitives → semantics → light/dark/high-contrast themes; CSS custom properties + TS constants with contrast validation |
| `server` | BFF: closed route set — `/auth/*` session routes, named Lens query proxy, optional `/v1/` GET/HEAD + approval-decision passthrough, security headers/CSP, static SPA serving |
| `web` | SPA: shell + routes for catalog, deployments, approvals, policies, audit, admin, and Lens views |
| `charts/weftplane-console` | Helm chart (image, ingress, network policy, cookie/CSP/dev-proxy/pickup values) |
| `fixtures/core-openapi.yaml` | Vendored copy of Core's `api/openapi.yaml`; `web/src/api/schema.d.ts` is generated from it with a CI drift gate |

## Develop

Requires Node 22+ and pnpm 10.

```sh
pnpm install
pnpm dev                                   # BFF on :8090 (WFP_COOKIE_SECURE=0 WFP_DEV_PROXY=1)
pnpm --filter @weftplane/console-web dev   # Vite dev server on :5173 (proxies /auth, /v1, /csp-report to :8090)
pnpm build                                 # BFF + SPA build
pnpm lint
pnpm test
```

## Configuration

BFF environment variables (defaults from `server/src/config.ts`;
`WFP_CSP_UPGRADE_INSECURE_REQUESTS` is read in `server/src/headers.ts`):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8090` | BFF listen port |
| `WFP_CORE_URL` | `http://localhost:8081` | Core REST base URL |
| `WFP_WEB_DIST` | `web/dist` | Built SPA directory |
| `WFP_CONSOLE_URL` | — | Public Console origin; derives the OIDC redirect URI `<url>/auth/callback` |
| `WFP_IDP_AUTHORIZE_URL` | — | IdP authorization endpoint (enables SSO together with the next two) |
| `WFP_IDP_TOKEN_URL` | — | IdP token endpoint (server-side code exchange) |
| `WFP_IDP_CLIENT_ID` | — | OIDC client id |
| `WFP_DISABLE_PICKUP` | `false` | Set to `1`/`true` to close session pickup |
| `WFP_DEV_PROXY` | `false` | Set to `1` to enable the `/v1/*` BFF surface (Lens proxy, Core GET/HEAD passthrough, approval-decision POST) |
| `WFP_COOKIE_SECURE` | `true` | Set to `0` for plain-HTTP demos |
| `WFP_CSP_REPORT_ONLY` | `false` | Send CSP as report-only |
| `WFP_CSP_UPGRADE_INSECURE_REQUESTS` | `true` | Set to `0` for plain-HTTP deployments |
| `WFP_LENS_QUERY_URL` | — | Lens Connect-JSON query base URL (with `WFP_DEV_PROXY=1`, enables `/v1/lens/*`) |
| `WFP_LENS_QUERY_TOKEN` | — | Lens query token injected server-side |

## License

Apache-2.0.
