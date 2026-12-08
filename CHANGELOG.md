# Changelog

All notable changes to Unwrapp are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html):
`MAJOR` for incompatible changes, `MINOR` for additive features, `PATCH` for
fixes.

The version number is read from the **root `package.json`** by
`web/vite.config.js` and shown at the bottom of the login page. One bump covers
the whole app, because a single Docker image ships both the API and the frontend.
The `web` and `server` manifests are kept at the same number for consistency but
are private and never published, so nothing reads their versions.

When cutting a release: add entries under `## [Unreleased]` as the work lands,
promote that heading to `## [x.y.z] - <date>`, bump the root `package.json`, and
tag the commit `v<version>`.

## [Unreleased]

### Changed

- The event detail page lists each participant's gifts under that participant
  in a collapsible disclosure, instead of one flat list that repeated
  "For <name>" on every row. The summary shows the participant's name, a
  count of their gifts, and a chevron that rotates with the open state; the
  "Remove" action now sits inside the expanded panel.

### Fixed

- A stray "0" rendered after an item's title when the item had not been
  purchased: `purchased` is an INTEGER column, so the badge's `purchased &&`
  guard yielded the raw 0. The check is now wrapped in `Boolean()`, on both
  the event detail page and the guest add page.
- Gift items whose individual is not a participant of the event - rows
  written before the server-side guards existed - now collect in an
  "Other gifts" section instead of vanishing from the page.

## [0.0.1] - 2026-12-07

The first versioned release. The project had no changelog before this tag, so
this entry summarises the whole project rather than just the changes since the
previous version.

### Added

- Gift lists for events and for individuals. Items carry a title, price, product
  URL and image, plus a `purchased` flag.
- Guest tokens, with optional expiry, so someone without an account can add to a
  specific event's list. Tokens can be listed, created and revoked.
- Product metadata scraped from a URL, cached in `scrape_cache` so a repeat
  lookup does not hit the retailer again.
- An admin account with a must-change-password flow and a password policy.
- Light and dark themes, persisted to `localStorage` and restored on load.
- A shared `Modal` component: Escape to close, focus trapped inside the dialog,
  focus returned to the invoking element on close, and background scroll locked.
- Participant removal wired into the event detail UI.
- The app is named Unwrapp, and the login form is autofill-friendly.
- The build version at the bottom of the login page.

### Changed

- The login card is branded with the app name instead of the form mode; the
  "Sign In" / "Create Account" subtitle was dropped, since the submit button and
  the toggle below the card already say which mode is active.
- Login form labels sit beside their inputs, and the inputs, the sign-in button
  and the logo share a right edge.
- Removing a participant from an event now cascades to that participant's gift
  items instead of orphaning them.

### Fixed

- Security and correctness findings from a full audit.
- A blank white screen caused by Helmet's implicit `upgrade-insecure-requests`.
- A CRC-32 bug in the icon generator that made browsers reject the PWA icons.
- Every public asset being listed twice in the service worker precache.
- An `is_active` column and endpoint mismatch, an `individual_id` select, several
  field-name mismatches between the API and the frontend, and a `dashboard`
  `user_id`.
- API response shapes and a Docker rollup build that the frontend did not match.

[Unreleased]: https://github.com/DOGE28/gift-list/compare/v0.0.1...HEAD
[0.0.1]: https://github.com/DOGE28/gift-list/releases/tag/v0.0.1