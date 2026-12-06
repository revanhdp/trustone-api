# Deploy (VPS + Cloudflare Tunnel)

Runs PostgreSQL, MinIO, the api, the website, a read-only file gateway and `cloudflared` with Docker Compose.
No port is opened to the internet: Cloudflare reaches the site through the tunnel. The api is not public;
the website calls it on the private Docker network.

| Hostname | Service |
|---|---|
| `WEB_HOST` (e.g. `trustone.revanhdp.tech`) | `http://web:3000` |
| `FILES_HOST` (e.g. `trustone-files.revanhdp.tech`) | `http://files:8080` (GET/HEAD only to MinIO) |

## Server requirements

Docker with the compose plugin, git, about 2 GB RAM free for `next build` (add swap on small servers) and disk for images and uploads.

## First deploy

1. Cloudflare Zero Trust → Networks → Tunnels → create a tunnel (cloudflared). Add two public hostnames:
   `WEB_HOST` → `HTTP` `web:3000` and `FILES_HOST` → `HTTP` `files:8080`. Copy the tunnel token.
2. On the server, clone both repositories side by side:
   ```bash
   git clone https://github.com/revanhdp/trustone-api.git
   git clone https://github.com/revanhdp/trustone-web.git
   cd trustone-api/deploy
   cp env.production.example .env   # fill in: secrets via `openssl rand -hex 24`, tunnel token
   docker compose -f docker-compose.prod.yml up -d --build
   ```
   Migrations run automatically when the api starts.
3. Reference data and the first admin:
   ```bash
   docker compose -f docker-compose.prod.yml exec api node scripts/seed.ts
   docker compose -f docker-compose.prod.yml exec -it api node dist/cli/create-admin.js
   ```
4. Check locally on the server: `curl -I http://127.0.0.1:3100/` (website) and the tunnel status in Cloudflare.

## Update

```bash
cd trustone-api && git pull && cd ../trustone-web && git pull && cd ../trustone-api/deploy
docker compose -f docker-compose.prod.yml up -d --build
```

## Backup

```bash
docker compose -f docker-compose.prod.yml exec -T postgres pg_dump -U trustone -Fc trustone > trustone-$(date +%F).dump
docker run --rm -v trustone-prod_minio-data:/data -v "$PWD":/backup alpine tar czf /backup/minio-$(date +%F).tgz -C /data .
```

Not covered yet: scheduled backups, monitoring, and a review of the MinIO image provenance (see the main docker-compose.yml).
