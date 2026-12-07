# weftplane-console — changelog

## v1.0.1 (2026-12-05)

Republish of the image and chart from the consolidated post-GA `main`.

### Fixed

- The chart's fullname helper honors `fullnameOverride`, so resource
  naming can be pinned from values regardless of release name.

## v1.0.0 (2026-11-27)

Web console: catalog, deployments, approvals, audit, Lens dashboards.

## Added

- SPA shell with catalog and deployment views; design-token layer with
  build-time AA contrast validation (light/dark/high-contrast).
- BFF session layer: auth-code + PKCE login, refresh rotation, logout,
  session pickup; generated TypeScript client from Core's OpenAPI with
  a CI drift gate.
- Lens traces, usage, and cost pages with chart wiring and the Lens
  query proxy in the BFF.
- Approvals inbox, decision verbs, and overview wiring; audit viewer
  with decision records and chain verification; release timeline with
  rollback picker.
- Recorded policy packs, admin shells, and Q6 route cuts.
- Per-route accessibility sweep (axe-gated routes); Helm chart with
  ingress and network policy.

## Fixed

- The Lens query proxy used the wrong Connect service path; Lens pages
  now reach the `weftplane.lens.v1.LensQuery` service.
- Stale `loadMore` appends are aborted and `since` parsing guarded
  (no more duplicated audit rows on slow clicks).
- Bar fills render as SVG rects, not inline styles.
- The decision note is posted verbatim, never trimmed; the all-ready
  claim is suppressed when releases fetch fails.
- Lens success content-type pinned to `application/json`.
- react-router / vite / vitest upgraded to clear OSV advisories; BFF
  response headers hardened and unauthenticated growth bounded.
