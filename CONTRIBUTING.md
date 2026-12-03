# Contributing to weftplane-console

Thank you for your interest in contributing. This repository is part of the
[Weftplane](https://github.com/weftplane/weftplane) platform.

## Commit messages

This project follows [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<optional scope>)!: <description>

[optional body]
```

## Developer Certificate of Origin

Every commit must be signed off:

```
git commit -s -m "feat: ..."
```

producing a trailer:

```
Signed-off-by: VS <vchauhan1@users.noreply.github.com>
```

This certifies agreement with the [DCO](https://developercertificate.org/).

## Ground rules

- Conventional Commits + DCO sign-off are enforced in CI.
- No tags; releases are image/chart publishes only.
- The BFF route set is closed by design — a PR that adds a route must
  justify the addition against the existing route table.
- Minimal code comments: only for non-obvious invariants.
