# Security Policy

## Reporting a vulnerability

Do **not** open a public GitHub issue for a suspected vulnerability.

Use GitHub's private vulnerability reporting on this repository, or contact
the maintainers directly. Include reproduction steps and affected commit SHAs.

## Scope

- `server/` BFF: session handling, cookies, CSRF defenses, header handling.
- `web/` SPA: rendered-content sanitization, token handling, CSP.
- `charts/` deployment defaults (headers, network policy).

## Design baseline

- The BFF is the console's only API surface: the browser never calls Core
  cross-origin, and the refresh cookie is `HttpOnly`, `SameSite=Strict`,
  and scoped to `/auth` (`server/src/app.ts`).
- Strict CSP: `default-src 'none'`, no inline script or style, and
  `require-trusted-types-for 'script'`. Responses also carry
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, and `Cross-Origin-Opener-Policy:
  same-origin` (`server/src/headers.ts`).
- Deployment defaults (security headers at the ingress, egress network
  policy) ship in the Helm chart.
