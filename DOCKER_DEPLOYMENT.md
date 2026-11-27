# Docker Deployment

This fork of [`orcachillin/vrchat-jellyfin`](https://github.com/orcachillin/vrchat-jellyfin) includes a `Dockerfile` and `docker-compose.yml` for easy deployment (including on Unraid and standard Docker hosts).

## Environment Variables

### Required
- `JELLYFIN_HOST` — Jellyfin server URL (e.g. `http://192.168.1.50:8096` or a Docker network hostname; avoid `localhost` inside containers)
- `JELLYFIN_USERNAME` — Dedicated non-admin Jellyfin user account (recommended)
- `JELLYFIN_PASSWORD` — Password for that Jellyfin user
- `WebUI_Pass` — Password required to access the WebUI (5 failed attempts triggers a 10-minute lockout; minted `/v/*` stream links remain accessible to VR clients)

### Optional (see `.env.example` for defaults)
- `AUDIO_BITRATE` (default `128000`)
- `MAX_AUDIO_CHANNELS` (default `2`)
- `WEBSERVER_PORT` (default `4000`)
- `TRUST_PROXY` — Set to `1` **only** when running behind a trusted reverse proxy (Caddy/Traefik/Nginx) so rate-limiting sees real client IPs
- `PROXY_STORE_PATH` (default `/data/proxies.json` in `docker-compose.yml`)
- `PROXY_TTL_MS` (default `86400000`, 24 hours)
- `JELLYFIN_AUTH_RETRIES` (default `30`)
- `JELLYFIN_AUTH_RETRY_MS` (default `5000`)

> Video bitrate and resolution (`4K`, `1080p`, `720p`, or Direct Play) are chosen per stream in the WebUI. Legacy `VIDEO_BITRATE`, `MAX_WIDTH`, and `MAX_HEIGHT` environment variables are no longer used.

## Deployment

Prebuilt images are published automatically to `ghcr.io/beigeanimal/vrchat-jellyfin:latest` (and `:master`), so no local build is required.

1. Copy `.env.example` to `.env` and fill in your values.
2. Mount a persistent volume to `/data` (default `./data:/data` in `docker-compose.yml`) so minted capability links survive container recreates.
3. Pull and start the container:

```bash
docker compose up -d
```

To update later, run `docker compose pull && docker compose up -d`. If you are developing locally and want to build from source instead, uncomment `build: .` in `docker-compose.yml` and run `docker compose up -d --build`.

The service listens on port `4000` by default.

## Attribution & AI Disclosure

Original Docker Compose workflow by HeavyGee and upstream `orcachillin/vrchat-jellyfin` contributors. See [README.md](./README.md) and [AI_DISCLOSURE.md](./AI_DISCLOSURE.md) for full credits and AI use disclosure.
