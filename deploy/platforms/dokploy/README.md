# Deploy Realtor on Dokploy

1. In Dokploy, create a **Compose** service using `deploy/platforms/dokploy/docker-compose.yml`.
2. In the **Environment** tab, add:
   ```dotenv
   APP_URL=https://listings.example.com
   POSTGRES_PASSWORD=<openssl rand -hex 24>
   REDIS_PASSWORD=<openssl rand -hex 24>
   AUTH_SECRET=<openssl rand -base64 48>
   MARKETING_RETENTION_HMAC_KEY=<openssl rand -base64 48>
   ```
3. In the **Domains** tab, attach `listings.example.com` to service `web` on port `3000` with HTTPS enabled.
4. Click **Deploy**, then open `https://listings.example.com/setup` to complete the First-Run Setup Wizard.
