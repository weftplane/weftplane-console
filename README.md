# Weftplane Console

The web console for Weftplane: a catalog browser, deployment views, an
approvals inbox, an audit viewer, and Lens dashboards. Built as a Vite +
React + TypeScript SPA behind a thin closed-route BFF Node server, with
the `@weftplane/design-tokens` package — shipped as the
`ghcr.io/weftplane/console` image and the `weftplane-console` OCI chart.

## Architecture

The SPA never calls Core directly. Core serves no CORS headers, so the
BFF is the console's only API surface: the browser talks to a closed BFF
route set (`/auth/*` session routes and a `/v1/lens/*` query proxy), and
the BFF forwards to Core and Lens server-side. The access token lives in
SPA memory; the refresh token is an `HttpOnly` cookie scoped to `/auth`,
rotated on every refresh. Session pickup (`POST /auth/session/pickup`)
is a demo/bootstrap login path for environments without an IdP; the full
auth-code + PKCE flow activates when the IdP URLs are configured.

## Layout

| Path | What |
|---|---|
| `packages/design-tokens` | Brand palette as primitives → semantics → light/dark/high-contrast themes; CSS custom properties + TS constants with contrast validation |
| `server` | BFF: closed route set — session pickup/refresh/logout, Lens query proxy, security headers/CSP, dev-only read-only `/v1` passthrough |
| `web` | SPA: shell + routes, session scheduler, catalog, deployments, approvals, policies, audit, admin, and Lens views |
| `charts/weftplane-console` | Helm chart (image, ingress, network policy; CSP headers are set by the BFF) |
| `fixtures/core-openapi.yaml` | Vendored copy of core's `api/openapi.yaml`; a generated TypeScript client is derived from it with a CI drift gate |

## Develop

```sh
pnpm install
pnpm dev                                   # BFF on :8090 (dev proxy + plain-HTTP cookies for local dev)
pnpm --filter @weftplane/console-web dev   # Vite dev server on :5173 (proxies /auth + /v1 to :8090)
```

Environment (BFF): `WFP_CORE_URL` (default `http://localhost:8081`),
`WFP_IDP_AUTHORIZE_URL`/`WFP_IDP_TOKEN_URL`/`WFP_IDP_CLIENT_ID` (enable
the auth-code + PKCE flow), `WFP_DEV_PROXY=1` (read-only `/v1`
passthrough), `WFP_COOKIE_SECURE=0` for plain-HTTP demos. See
`server/src/config.ts` for the full `WFP_*` set (lens query proxy,
console URL, web dist, CSP report-only, pickup disable).

## License

Apache-2.0.
