# Deploy (VPS + Cloudflare Tunnel)

Runs PostgreSQL, MinIO, the api, the website and a Caddy gateway with Docker Compose, on one hostname.
Only the gateway is published, on loopback (`127.0.0.1:3100`); Cloudflare reaches it through a tunnel.
The api is not public: the website calls it on the private Docker network.

| Path on `WEB_HOST` | Service |
|---|---|
| `/trustone-public/*`, `/trustone-private/*` | MinIO, GET/HEAD only (images, presigned downloads), sandboxed |
| everything else | website |

## Server requirements

Docker with the compose and buildx plugins, git, about 2 GB RAM free for `next build` (add swap on small
servers) and disk for images and uploads.

## First deploy

1. Cloudflare Tunnel public hostname: `WEB_HOST` → `HTTP` `localhost:3100` (cloudflared installed on the host).
   Without a host cloudflared, use the `cloudflared` service instead: set `CLOUDFLARE_TUNNEL_TOKEN`, point the
   hostname at `http://gateway:8080` and add `--profile tunnel` to the commands below.
2. On the server, clone both repositories side by side:
   ```bash
   git clone https://github.com/revanhdp/trustone-api.git
   git clone https://github.com/revanhdp/trustone-web.git
   cd trustone-api/deploy
   cp env.production.example .env   # fill in: secrets via `openssl rand -hex 24`
   docker compose -f docker-compose.prod.yml up -d --build
   ```
   Migrations run automatically when the api starts.
3. Reference data and the first admin:
   ```bash
   docker compose -f docker-compose.prod.yml exec api node scripts/seed.ts
   docker compose -f docker-compose.prod.yml exec -it api node dist/cli/create-admin.js
   ```
4. Check on the server: `curl -I http://127.0.0.1:3100/`, then the public hostname.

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
