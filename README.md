# Open Editor Platform

[![Project status: development preview](https://img.shields.io/badge/status-development%20preview-orange)](DEVELOPMENT.md#release-labels-and-github-releases)
[![Beta release: not yet published](https://img.shields.io/badge/beta-not%20yet%20released-lightgrey)](DEVELOPMENT.md#release-labels-and-github-releases)
[![Commercial beta: planned](https://img.shields.io/badge/commercial%20beta-planned%20not%20open-lightgrey)](BETA-COMMERCIAL-POLICY.md)
[![Source license: AGPLv3](https://img.shields.io/badge/source%20license-AGPLv3--only-blue)](LICENSE)

> **Release status:** This public repository is in active development; a GitHub beta
> release and a stable GA release have **not been declared**. The planned zero-fee
> proprietary commercial beta program is **not yet open**. AGPLv3-compliant
> commercial use remains available without an OEM fee. See the [release status rules](DEVELOPMENT.md#release-labels-and-github-releases)
> and [beta commercial policy](BETA-COMMERCIAL-POLICY.md).

A host-independent editor workspace for documents, structured data, graphs,
text review, file inspection, whiteboards, design, slides, registered React UI,
2D animation and local geographic data.
The local editor needs no backend, authentication, API key or AI service.

## Run

Use Node.js **24.19.0** (minimum 22.13), npm and Python **3.11+**.
The first font download requires network access.

```sh
npm ci
npm run fonts:fetch
npm run dev
```

Open the URL printed by Vite (normally http://127.0.0.1:5173).
The development servers listen on this machine only. To open them from another device
on your network, ask for it explicitly, for example `npm run dev -- --host 0.0.0.0`, and only
on a network you trust: anyone who can reach a Vite development server can read its files.
Local drafts and immutable versions live in this browser's IndexedDB.
Export native JSON for a portable backup; clearing browser storage removes local data.
See [assets and environment setup](docs/repository-assets.md) for font preparation.

Run an optional reference service in another terminal when needed:

| Command                        | Purpose                                                                                                                                                              |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run collaboration:server` | In-memory shared-editing authority                                                                                                                                   |
| `npm run react-ui:dev`         | Registered React preview/build Host                                                                                                                                  |
| `npm run artifact-host:dev`    | Independent artifact editing Host                                                                                                                                    |
| `npm run fiction-map:dev`      | Independent Fiction Map local Surface ([API and limits](packages/fiction-map/README.md)); local Host registration, saved versions and fixed references are available |

## Use and integrate

Character provides 3D character editing and animation, accepted as a regular
editor on 2026-11-14. See the [public overview and limits](docs/character/README.md);
a stable API, performance, every environment and external model rights are not
guaranteed.

The Playground artifact library creates editable artifacts and offers templates
for supported domains. Editing a draft and saving an immutable version are separate
operations. Formats, shared editing and reuse support vary by Editor.
See [status and limits](docs/status.md) and [Surface contracts](docs/surface-semantics.md).

Structured Graph is a compatible saved format (since 2026-11-14; currently schema 3).
Format changes raise the schema number, and older schema numbers are still read and moved
to the current schema. A schema newer than the running version can read is refused with a reason.
See [the compatibility promise](docs/structured-graph-contract.md#互換性) and
[the Structured Graph change record](docs/structured-graph/changes.md).

Import workspace packages through public `@editor-platform/*` entrypoints.
Packages expose TypeScript source for a bundler-aware Host.
See [embedding](docs/embedding.md), [Host integration](docs/host-integration.md)
and [shared-editing coverage](docs/editor-collaboration-coverage.md).
Authentication, organization policy, durable services and AI execution belong to the Host.

## Development and documentation

Use the [documentation index](docs/README.md) to find a guide or contract,
and the [writing policy](docs/documentation-guide.md) to choose where to update it.
Start development with the [developer guide](docs/developer-guide.md).
New Editors and substantial additions use the [development guide](docs/editor-development.md),
[acceptance criteria](docs/editor-acceptance.md) and their design/verification templates.

```sh
npm run check:files
npm run test:tooling
npm run lint
npm run typecheck
npm test
npm run build
npm run test:e2e
```

If system Chromium is unavailable, first run `npx playwright install --with-deps chromium`.
Browser checks cover desktop/mobile viewports and fail on browser errors.
Generated reports, screenshots and exports stay outside Git.
See [assets and verification](docs/repository-assets.md) for additional environments.

## Updates and contributions

This repository is the canonical public development source for Open Editor Platform.
Start new issues and pull requests here. Use short-lived branches and reviewed pull
requests into main; see [development and releases](DEVELOPMENT.md) and
[CONTRIBUTING](CONTRIBUTING.md). Main is an integrated development version; stable
releases have their own acceptance scope and immutable tags.
Third-party notices and provenance remain attached to their assets.

## License

The public source distribution is licensed under **GNU AGPLv3-only**
([LICENSE](LICENSE)) **or** an alternative written commercial/OEM agreement
from duly authorized rightsholders. AGPLv3 permits **commercial use, sale,
redistribution and SaaS** when its terms are satisfied, without a license fee
to the project. Companies needing a closed-source licensing path may negotiate
an alternative agreement. A paid product alone does not require an OEM license.

See [dual licensing](DUAL-LICENSING.md), [license guide](LICENSE-GUIDE.md),
[commercial OEM](COMMERCIAL-LICENSING.md), [third-party scope](LICENSE-SCOPE.md),
and [the proposed, not-yet-adopted independent Editor exception](ADDITIONAL-PERMISSION-DRAFT.md).
Prior MIT copies keep their earlier license; project dependencies, fonts and
fixtures keep their own notices. Public source availability does not certify a stable release or a commercial agreement.

## Preview release and support

The project is preparing an AGPLv3 OSS Preview. Release candidates require
recorded rights/provenance, security, export-integrity and reproducible build/test
checks before becoming public. See [the OSS Preview release gate](docs/release/OSS-PREVIEW-GATE.md)
and [the current publication checklist](legal/PUBLICATION-READINESS.md).

A future **zero-fee beta commercial/OEM program** (no preset beta end date, paid GA licenses, and at least three calendar months/90 days of GA notice) is described in the [beta commercial policy](BETA-COMMERCIAL-POLICY.md). The policy alone is not a license grant. Separate proprietary commercial/OEM licensing is **not yet being offered**;
[its launch gate](docs/release/COMMERCIAL-OEM-GATE.md) is independent of
AGPL-compliant usage. The [Independent Editor additional-permission draft](ADDITIONAL-PERMISSION-DRAFT.md)
is not an effective exception. The project provides no guaranteed security
updates, support or SLAs. See [Security Policy](SECURITY.md).
