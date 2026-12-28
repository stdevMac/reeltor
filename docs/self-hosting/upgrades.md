# Upgrades & Rollbacks

Realtor publishes two pinned, multi-architecture (`linux/amd64`, `linux/arm64`)
container images (`reeltor-web` and `reeltor-worker`). Always pin a specific
release tag (e.g. `1.2.0`) rather than tracking `:latest` blindly in production.

Run the commands on this page in the install directory, the one that holds
`docker-compose.yml` and `.env` (`/opt/reeltor` or `~/reeltor` by default, or
`deploy/` in a repository checkout).

## Standard Upgrade Procedure

1. **Read the release notes** for any new optional environment variables or
   migration notes.
2. **Take a pre-upgrade backup**:
   ```sh
   docker compose --profile backup run --rm backup once
   ```
3. **Update the deploy files and the pinned tag.** The simplest way does steps 2
   to 5 for you and keeps your `.env`:
   ```sh
   ./install.sh --version X.Y.Z
   ```
   By hand: download `reeltor-deploy-X.Y.Z.tar.gz` from the release and unpack it
   over the install directory (it has no `.env`), or check out the release tag in
   a repository checkout. This replaces `docker-compose.yml`, the Caddy files and `backup/`
   (not part of the images), so keep a copy of any you changed. Then set `REELTOR_VERSION` in `.env`
   and pull:
   ```sh
   tar -xzf reeltor-deploy-X.Y.Z.tar.gz --strip-components=1
   docker compose pull
   ```
4. **Apply SQL migrations** (fail-closed; exits non-zero without partial state
   if any migration fails):
   ```sh
   docker compose run --rm migrate
   ```
5. **Restart `web` and `worker`** and verify readiness:
   ```sh
   docker compose up -d
   curl -fsS https://your-domain.example/api/health
   curl -fsS https://your-domain.example/api/ready
   ```

Check migration state anytime:

```sh
docker compose exec -T worker \
  node_modules/.bin/tsx node_modules/@reeltor/db/src/migrate.ts status
```

## Upgrading to 1.5

- The release adds one migration, `0002_listing_title_and_area.sql`. It adds a
  title column, lets sizes hold decimals and lets bath counts hold halves (2.5).
  The only existing value it changes is the terrace amenity described below.
- A Google sign-in now opens only the account with the same email address. Someone
  who linked a Google account with a different address signs in with their
  password or an emailed link instead.
- After the first start, the worker removes GPS data from stored listing photos and
  agent portraits. This runs once, in the background.
- Managers create marketing posts for their own listings only.
- In a team, assigning a lead moves all conversations of that person. Booked visits
  stay on the calendar they are on. After a hand-over, replies keep
  leaving from the WhatsApp number the buyer wrote to.
- Wrong passwords are limited per address first. The whole account pauses only after
  100 of them in a row, so a stranger can no longer lock an agent out with a few tries.
- An upgrade keeps every WhatsApp connection. After a change of `WA_TRANSPORT` an agent
  may have to press **Connect** again; see
  [messaging.md](messaging.md#switching-between-evolution-and-meta).
- Links made before the upgrade can still spell out an address that is now hidden.
  The listing page says so and offers a new link; the old one stops working.
- **Pause leads works now.** While a team member is paused, buyers who write to them
  for the first time go to a teammate who accepts leads, or to the owner, within a few
  minutes. Buyers they already answered or have a visit with stay with them. Check who
  is paused on the Team page before you upgrade.
- **The monthly AI reply cap is enforced now.** Until 1.4 it was shown but never
  counted. A member who reaches it gets their messages in the inbox without an AI answer
  until the next month (UTC). Raise or clear caps you set only as a trial.
- Spanish and Portuguese listings that had "Terraza" or "Terraço" ticked keep it as a
  terrace. The rooftop button is now called "Rooftop" there.
- **Listing videos need less memory.** On 1.4.0 and older, a render could outgrow the
  worker's 768 MB limit and end as *Failed*. Create those videos again after upgrading.
- **Pasted ads keep the street private.** Since 1.5.2 a street without a label, such as
  "Thames 1500, 3° B" or "Welcome to 12 Oak St", goes into the address field and out of
  the title and description. Listings saved before are not changed: check their public
  text if the address should stay hidden.

## Rolling Back a Release

- **No schema change in the release:** Point the image tag in `.env` back to the
  previous version and run `docker compose up -d`.
- **Release included SQL migrations:** Because forward SQL migrations may add
  columns or constraints incompatible with an older image, roll back both the
  image tag **and** the database using the pre-upgrade backup from step 2 (see
  [backups.md](backups.md#3-restore-drill)).

## Zero-Rebuild Branding Preservation

Because branding (`PRODUCT_NAME`, `LOGO_URL`, `BRAND_COLOR`) and integration
keys live in PostgreSQL (`instance_settings`) and `.env`, upgrading container
images preserves every custom setting automatically—no custom Docker build is
needed.
