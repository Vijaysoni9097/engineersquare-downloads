# EngineerSquare downloads

Official Windows x64 and Apple-silicon Mac installers for HisabPro, PharmaERP and Karivo.

Visit https://www.engineersquare.in/downloads to choose your application.

Each published release contains a complete Windows/Mac pair from the same committed source, SHA-256 checksums and a public release manifest. Source repositories stay separate. Initial installers are not signed by a verified Windows publisher or notarized by Apple.

The website reads `catalogue/hisabpro.json`, `catalogue/pharma-erp.json` and `catalogue/karivo.json`. It refreshes these cached records periodically, so publishing a successful application build does not require a website commit or deployment. A failed fetch uses its bundled verified GitHub release as a fallback.

## Publishing

The three source workflows build and test both platforms, verify the complete pair, then call the pinned `.github/actions/publish` action. This creates a draft release, uploads and verifies both packages, publishes it, and updates only that application's catalogue. Older or incomplete builds cannot replace newer downloads. Existing releases are preserved.

Publishing uses a private GitHub App installed **only on this downloads repository**, with Contents read/write permission. The action requests a short-lived token scoped only to this repository. It does not receive permission to write application source or access website customer data.

Each source repository needs these Actions settings:

- Variable `DOWNLOADS_APP_ID`: the publishing GitHub App ID.
- Secret `DOWNLOADS_APP_PRIVATE_KEY`: its private key, stored only as an encrypted Actions Secret.
- Variable `DOWNLOADS_PUBLISH_ENABLED`: `true` after setup and a successful publishing check.

Never put an App private key, personal token, customer licence, activation record or application database in this public repository. Files are attached to GitHub Releases, rather than committed as large Git objects.

HisabPro and Karivo publish from `main`. PharmaERP publishes from its current `feature/ui_0.2` release branch; its workflow also supports `main` once the application is merged there. Pull requests run verification without receiving publishing credentials.

Run publishing checks locally with `node --test tests/*.test.mjs`.

The former Vercel Blob downloads store and its obsolete installer copies have been removed after verification of all six live GitHub downloads. Downloads and publishing use GitHub only.
