# Changelog

## [1.6.0](https://github.com/stdevMac/reeltor/compare/v1.5.3...v1.6.0) (2026-12-29)


### Features

* **auth:** password reset by email, and team join links that work on invite-only instances ([98984af](https://github.com/stdevMac/reeltor/commit/98984afdc288003fde7c07a037480bb606a102a8))
* **import:** read prices, sizes, rooms, addresses and fees from pasted listings in English, Spanish and Portuguese without an AI key ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* save listing titles, sizes in square feet, half baths and terrace, patio and barbecue amenities (migration 0002) ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **seo:** full SEO, AEO/GEO, RSS/JSON feeds, IndexNow, and public read-only MCP/OpenAPI discovery ([3d2cf0f](https://github.com/stdevMac/reeltor/commit/3d2cf0f24c5a1af478a3d94af2a7b942a366842b))
* **team:** pausing leads now passes new buyers to a teammate, monthly limits per member are counted and enforced, and members are told about buyers passed to them ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **ui:** full-app unslop and impeccable UI/UX overhaul across all views ([3d6286c](https://github.com/stdevMac/reeltor/commit/3d6286c9a0218d3ad44d9d358bac51fe88ed3b42))
* **web:** add env-gated commercial demo banner and README hosting callout ([c823269](https://github.com/stdevMac/reeltor/commit/c823269e3f2570c61865b1c18e2087eee1a92fc3))


### Fixes

* **assistant:** understand visits, reschedules, cancellations, media requests and budgets as buyers write them in three languages ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **auth:** open only the account with the same email on Google sign-in, and stop strangers from locking an agent out ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **booking:** create a lead for every booking, deliver viewing reminders, and prevent double bookings when Google Calendar fails ([98984af](https://github.com/stdevMac/reeltor/commit/98984afdc288003fde7c07a037480bb606a102a8))
* **booking:** keep visits, reminders and calendars right when leads, listings or agents change ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **cli:** make the admin command work inside the published worker image ([98984af](https://github.com/stdevMac/reeltor/commit/98984afdc288003fde7c07a037480bb606a102a8))
* **deploy:** make install, upgrade, backup and restore safer, and report failed backups ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **deps:** bump bullmq from 5.81.6 to 6.9.2 ([#7](https://github.com/stdevMac/reeltor/issues/7)) ([2709d27](https://github.com/stdevMac/reeltor/commit/2709d2769d9717ce32248f599f9558384ec6e68a))
* **deps:** run the container images and CI on Node 26 ([#20](https://github.com/stdevMac/reeltor/issues/20)) ([58489e4](https://github.com/stdevMac/reeltor/commit/58489e4979f4d0fc99bb0989a1e19fd2dd9cda6a))
* **deps:** update 18 minor and patch dependencies ([#19](https://github.com/stdevMac/reeltor/issues/19)) ([3440468](https://github.com/stdevMac/reeltor/commit/34404687b53761585475aff9816206c87c41bed5))
* **imports:** read street lines without a label in pasted ads and keep them out of public text ([1648144](https://github.com/stdevMac/reeltor/commit/1648144801a4f258e46e36971fc254a4e5e63ad8))
* **marketing:** say each price once, use the brokerage logo, and keep posts about the agent free of invented listings ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **media:** render flyers, previews and demo videos in the published images, and never bill a paid clip twice ([98984af](https://github.com/stdevMac/reeltor/commit/98984afdc288003fde7c07a037480bb606a102a8))
* **media:** render listing videos within the worker's default memory limit ([dca9a16](https://github.com/stdevMac/reeltor/commit/dca9a1698d449316d83bebd81be3446b798508b6))
* **messaging:** answer buyers from the right agent and WhatsApp number, keep open questions under Needs agent, and fall back to email when a chat channel is down ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **privacy:** keep hidden addresses, prices and private phone numbers out of pages, videos, posts, links and photo location data ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **privacy:** stop the booking page, chat, videos and flyers from showing hidden addresses and prices ([98984af](https://github.com/stdevMac/reeltor/commit/98984afdc288003fde7c07a037480bb606a102a8))
* **security:** a message of repeated words can no longer freeze the assistant ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **security:** enforce the sign-in lockout, close an open redirect, keep credentials out of URLs, authenticate Evolution webhooks, and stop imported pages from freezing the worker ([98984af](https://github.com/stdevMac/reeltor/commit/98984afdc288003fde7c07a037480bb606a102a8))
* **web:** keep what was typed when a form is refused or the connection drops, and fit the public pages on small phones ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **web:** stop Settings and Team from going blank or crashing, and show real text in the setup wizard ([98984af](https://github.com/stdevMac/reeltor/commit/98984afdc288003fde7c07a037480bb606a102a8))

## [1.5.3](https://github.com/stdevMac/reeltor/compare/v1.5.2...v1.5.3) (2026-12-28)


### Fixes

* **deps:** bump bullmq from 5.81.6 to 6.9.2 ([#7](https://github.com/stdevMac/reeltor/issues/7)) ([2709d27](https://github.com/stdevMac/reeltor/commit/2709d2769d9717ce32248f599f9558384ec6e68a))
* **deps:** run the container images and CI on Node 26 ([#20](https://github.com/stdevMac/reeltor/issues/20)) ([58489e4](https://github.com/stdevMac/reeltor/commit/58489e4979f4d0fc99bb0989a1e19fd2dd9cda6a))
* **deps:** update 18 minor and patch dependencies ([#19](https://github.com/stdevMac/reeltor/issues/19)) ([3440468](https://github.com/stdevMac/reeltor/commit/34404687b53761585475aff9816206c87c41bed5))

## [1.5.2](https://github.com/stdevMac/reeltor/compare/v1.5.1...v1.5.2) (2026-12-28)


### Fixes

* **imports:** read street lines without a label in pasted ads and keep them out of public text ([1648144](https://github.com/stdevMac/reeltor/commit/1648144801a4f258e46e36971fc254a4e5e63ad8))

## [1.5.1](https://github.com/stdevMac/reeltor/compare/v1.5.0...v1.5.1) (2026-12-28)


### Fixes

* **media:** render listing videos within the worker's default memory limit ([dca9a16](https://github.com/stdevMac/reeltor/commit/dca9a1698d449316d83bebd81be3446b798508b6))

## [1.5.0](https://github.com/stdevMac/reeltor/compare/v1.4.0...v1.5.0) (2026-12-28)


### Features

* **import:** read prices, sizes, rooms, addresses and fees from pasted listings in English, Spanish and Portuguese without an AI key ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* save listing titles, sizes in square feet, half baths and terrace, patio and barbecue amenities (migration 0002) ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **team:** pausing leads now passes new buyers to a teammate, monthly limits per member are counted and enforced, and members are told about buyers passed to them ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))


### Fixes

* **assistant:** understand visits, reschedules, cancellations, media requests and budgets as buyers write them in three languages ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **auth:** open only the account with the same email on Google sign-in, and stop strangers from locking an agent out ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **booking:** keep visits, reminders and calendars right when leads, listings or agents change ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **deploy:** make install, upgrade, backup and restore safer, and report failed backups ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **marketing:** say each price once, use the brokerage logo, and keep posts about the agent free of invented listings ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **messaging:** answer buyers from the right agent and WhatsApp number, keep open questions under Needs agent, and fall back to email when a chat channel is down ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **privacy:** keep hidden addresses, prices and private phone numbers out of pages, videos, posts, links and photo location data ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **security:** a message of repeated words can no longer freeze the assistant ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))
* **web:** keep what was typed when a form is refused or the connection drops, and fit the public pages on small phones ([61f9409](https://github.com/stdevMac/reeltor/commit/61f9409541898b4006a59383a5de0b74d04ba909))

## [1.4.0](https://github.com/stdevMac/reeltor/compare/v1.3.0...v1.4.0) (2026-12-27)


### Features

* **auth:** password reset by email, and team join links that work on invite-only instances ([98984af](https://github.com/stdevMac/reeltor/commit/98984afdc288003fde7c07a037480bb606a102a8))


### Fixes

* **booking:** create a lead for every booking, deliver viewing reminders, and prevent double bookings when Google Calendar fails ([98984af](https://github.com/stdevMac/reeltor/commit/98984afdc288003fde7c07a037480bb606a102a8))
* **cli:** make the admin command work inside the published worker image ([98984af](https://github.com/stdevMac/reeltor/commit/98984afdc288003fde7c07a037480bb606a102a8))
* **media:** render flyers, previews and demo videos in the published images, and never bill a paid clip twice ([98984af](https://github.com/stdevMac/reeltor/commit/98984afdc288003fde7c07a037480bb606a102a8))
* **privacy:** stop the booking page, chat, videos and flyers from showing hidden addresses and prices ([98984af](https://github.com/stdevMac/reeltor/commit/98984afdc288003fde7c07a037480bb606a102a8))
* **security:** enforce the sign-in lockout, close an open redirect, keep credentials out of URLs, authenticate Evolution webhooks, and stop imported pages from freezing the worker ([98984af](https://github.com/stdevMac/reeltor/commit/98984afdc288003fde7c07a037480bb606a102a8))
* **web:** stop Settings and Team from going blank or crashing, and show real text in the setup wizard ([98984af](https://github.com/stdevMac/reeltor/commit/98984afdc288003fde7c07a037480bb606a102a8))

## [1.3.0](https://github.com/stdevMac/reeltor/compare/v1.2.0...v1.3.0) (2026-12-10)


### Features

* **ui:** full-app unslop and impeccable UI/UX overhaul across all views ([3d6286c](https://github.com/stdevMac/reeltor/commit/3d6286c9a0218d3ad44d9d358bac51fe88ed3b42))

## [1.2.0](https://github.com/stdevMac/reeltor/compare/v1.1.0...v1.2.0) (2026-12-10)


### Features

* **web:** add env-gated commercial demo banner and README hosting callout ([c823269](https://github.com/stdevMac/reeltor/commit/c823269e3f2570c61865b1c18e2087eee1a92fc3))

## [1.1.0](https://github.com/stdevMac/reeltor/compare/v1.0.0...v1.1.0) (2026-12-10)


### Features

* **seo:** full SEO, AEO/GEO, RSS/JSON feeds, IndexNow, and public read-only MCP/OpenAPI discovery ([3d2cf0f](https://github.com/stdevMac/reeltor/commit/3d2cf0f24c5a1af478a3d94af2a7b942a366842b))
