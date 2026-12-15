# weftplane-console — changelog

## v1.0.8 (2026-12-16)

Approvals inbox renders Gate's wire form, and the decision POST reaches Core.

### Fixed

- **Empty approvals page.** Core proxies Gate's `ListApprovalsResponse`
  verbatim (protojson), so rows carry the Gate approval record
  (`subjectName`, `changeDigest`, `snapshottedObject`, …) rather than the
  Console's Release-shaped `Approval`. The inbox rendered release fields
  that the wire form does not have, so every row came out blank. The
  client now normalizes the Gate shape (artifact pins from the snapshot's
  annotations/spec, project derived from the `wp-*` namespace) and passes
  release-shaped rows through unchanged.
- **Decision POST refused by the BFF.** `POST
  /v1/approvals/<id>/decision` was outside the closed route set, so the
  SPA's approve/deny request 404'd. The dev-proxy route now admits exactly
  that path as a write, forwarding the JSON body and the
  `content-type`/`idempotency-key` headers with the caller's token.
- Regression tests: server route test for the decision POST (method,
  path, auth, body, idempotency key) and a web render test for the Gate
  protojson row shape.

## v1.0.7 (2026-12-12)

Chart-only release; the image is unchanged.

### Fixed

- The NetworkPolicy's IdP egress rule is now scoped instead of hardcoded
  to any destination on port 443. `networkPolicy.idpNamespace` selects the
  IdP's namespace via `namespaceSelector` and `networkPolicy.idpPort` sets
  the port (defaults: any destination, 443), so an in-cluster IdP such as
  Dex on port 5556 works under the least-privilege `core` profile.
- Rendering fails with a clear message when `idp.authorizeUrl` is set
  without `idp.tokenUrl` or `idp.clientId`; all three must be set together
  for the PKCE flow.
- Rendering also fails when `idp.authorizeUrl` is set but `console.url` is
  empty: the BFF derives the redirect URI as `<console.url>/auth/callback`,
  so an empty public origin would silently disable SSO.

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
