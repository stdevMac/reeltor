# Deploy Realtor on Coolify (v4)

1. In Coolify, create a **New Resource → Docker Compose Empty** (or point at
   this repository and set Compose location to `deploy/platforms/coolify/docker-compose.yml`).
2. Assign your **HTTPS domain** to the `web` service (port `3000`) so
   `SERVICE_URL_WEB_3000` resolves to `https://your-domain.example.com`.
3. Click **Deploy**. Coolify auto-generates `SERVICE_PASSWORD_POSTGRES`,
   `SERVICE_PASSWORD_REDIS`, `SERVICE_PASSWORD_64_AUTH`, and
   `SERVICE_PASSWORD_64_HMAC`.
4. Open `https://your-domain.example.com/setup` to create your admin account
   and configure optional AI, Email, S3, Telegram, or WhatsApp keys inside the UI.

## Storage & Backups

`web` and `worker` share the `reeltor-storage` volume mounted at
`/data/storage` (`STORAGE_DRIVER=local`), so zero external S3 account is
needed. Keep `web` and `worker` pinned to 1 replica when using local storage.
