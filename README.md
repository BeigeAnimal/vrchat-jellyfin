<p align="center">
  <img src="./icon.png" alt="vrchat-jellyfin icon" width="96" />
</p>

# vrchat-jellyfin (Fork)

[![Docker](https://github.com/BeigeAnimal/vrchat-jellyfin/actions/workflows/docker-publish.yml/badge.svg)](https://github.com/BeigeAnimal/vrchat-jellyfin/actions/workflows/docker-publish.yml)

A Jellyfin web client and capability-URL streaming proxy designed for VRChat, ChilloutVR, and Resonite.

> [!NOTE]
> ### Fork & Upstream Attribution
>
> This repository is a **fork of [`orcachillin/vrchat-jellyfin`](https://github.com/orcachillin/vrchat-jellyfin)** (MIT License), originally created by **Garrett Keneau (`gurrrrrrett3`)** and maintained/expanded by **Nova (`orcachillin`)**, **HeavyGee (`heavygee`)**, and upstream contributors.
>
> This fork builds directly on top of upstream's `review/pr24-fixes` branch and preserves the full upstream Git commit history. See [Credits, Contributors & AI Use Disclosure](#credits-contributors--ai-use-disclosure) below.

> [!IMPORTANT]
> ### AI Use Disclosure
>
> I'm sorry for everyone's code this Ai touched, none of this is my work, any prompts I gave the Ai were to optimize this for my system environment (Unraid 7.4.1 + R7 3800x + Arc A380) and I cannot guarantee it'll run on other GPUs or have issues.
> 
> New features, bug fixes, automated tests, documentation updates, and the icon (`icon.png`) in this fork were co-authored with **Google Gemini** (via Google Antigravity) under the direction, testing, and review of **[BeigeAnimal](https://github.com/BeigeAnimal)**. Google Gemini is explicitly credited as a contributor in commit trailers (`Co-authored-by`) and in [AI_DISCLOSURE.md](./AI_DISCLOSURE.md).

> [!IMPORTANT]
> ### What ships today
>
> Browse Jellyfin libraries and collections in a HeroUI web UI, filter by genre, pick audio tracks, subtitles, and resolution/bitrate presets, build multi-item queues, and mint **capability stream URLs** (`/v/<id>`) to paste into VRChat / ChilloutVR / Resonite. Artwork is proxied through this app (`/img/...`) so browsers never see Jellyfin hostnames or API keys. See [docs/capability-urls.md](docs/capability-urls.md).
>
> ### Still aspirational
>
> Jellyfin cast / Chromecast-style remote control of the in-world player is **not** implemented, and splash/instruction streams are still open. Today's mint-and-paste flow is the practical workaround until cast exists.

## Previews

<p align="center">
  <img src="./docs/previews/library.jpg" alt="Library (Anime)" width="100%" /><br />
  <em>Library (Anime)</em>
</p>

<p align="center">
  <img src="./docs/previews/library-movies.jpg" alt="Library (Movies)" width="100%" /><br />
  <em>Library (Movies)</em>
</p>

<table>
  <tr>
    <td align="center" valign="top" width="50%">
      <img src="./docs/previews/export.png" alt="Export" /><br />
      <em>Export</em>
    </td>
    <td align="center" valign="top" width="50%">
      <img src="./docs/previews/queue-export.jpg" alt="Queue Export" /><br />
      <em>Queue Export</em>
    </td>
  </tr>
</table>

## What's New in This Fork

Building on top of [`orcachillin/vrchat-jellyfin`](https://github.com/orcachillin/vrchat-jellyfin) (`review/pr24-fixes`), this fork adds:

- **Built-in WebUI Password Gate (`WebUI_Pass`)**: Protects library browsing, minting, and proxied artwork behind a password screen with brute-force lockout (5 failed attempts = 10-minute lockout) while keeping minted `/v/*` stream links reachable by VR video players.
- **Audio Track Selection, Subtitle Burn-In & Resolution Presets**: Choose audio tracks, burn-in subtitles (fixing HLS fMP4 subtitle mapping crashes), Direct Play vs. Transcode, bitrate, and **4K / 1080p / 720p** resolution presets directly in the UI (retiring static `VIDEO_BITRATE`, `MAX_WIDTH`, and `MAX_HEIGHT` environment variables).
- **Queue & Collections Support**: Browse Jellyfin Collections, toggle **Group into collections** (enabled by default), and build multi-item HLS playback queues (`+ Queue`).
- **Preferred Audio Language & Multi-Select Genre Filters**: Save a preferred audio language in the header to pre-select tracks automatically, and filter libraries or collections with a multi-select genre dropdown.
- **Poster Quality & Anime Badges**: Clean stacked poster badges for `4K`, `HD`, `DUB` (green, anime series with English audio), `SUB` (red, anime series without English audio), and `CC` (subtitles).
- **Responsive Ultrawide/1440p Layout & Smooth Navigation**: Fluid poster grids that scale across monitor widths, smooth infinite scrolling, back-navigation scroll/page restoration, and ETag/Keep-Alive artwork caching.
- **Modern Node 22 Runtime**: Replaced legacy `node-fetch` with native Node.js `http`/`https` streaming, eliminating `[DEP0040] punycode` deprecation warnings in Docker.

## Tips

- If the in-world player has a switch between **Video** and **Stream**, use **Stream**.
- Unity video player often works best for direct streams, while AVPro works well for HLS streams and queues—both are supported depending on the world player.
- 720p or 1080p transcode presets work best for larger groups or limited upload bandwidth; Direct Play / 4K works well for smaller groups with plenty of bandwidth.

## Supported Platforms

- [x] VRChat
- [x] ChilloutVR
- [x] Resonite

*These are platforms tested by upstream and community users.*

## Docker

Prebuilt images are published automatically to GitHub Container Registry (`ghcr.io/beigeanimal/vrchat-jellyfin:latest` and `:master`) via GitHub Actions, so you don't need to build locally. See [DOCKER_DEPLOYMENT.md](./DOCKER_DEPLOYMENT.md) for full details.

### Running with Docker Compose (recommended)

Create a `.env` file from [`.env.example`](./.env.example), then run:

```bash
docker compose up -d
```

Example `docker-compose.yml`:

```yaml
services:
  vrchat-jellyfin:
    image: ghcr.io/beigeanimal/vrchat-jellyfin:latest
    container_name: vrchat-jellyfin
    restart: unless-stopped
    ports:
      - "4000:4000"
    environment:
      JELLYFIN_HOST: <http[s]://URL>
      JELLYFIN_USERNAME: <USERNAME>
      JELLYFIN_PASSWORD: <PASSWORD>
      WebUI_Pass: <WEBUI_PASSWORD>
      AUDIO_BITRATE: 128000
      MAX_AUDIO_CHANNELS: 2
      PROXY_STORE_PATH: /data/proxies.json
      PROXY_TTL_MS: 86400000
    volumes:
      - ./data:/data
```

Docker CLI:

```bash
docker run -d \
  --name vrchat-jellyfin \
  --restart unless-stopped \
  -p 4000:4000 \
  -v "$(pwd)/data:/data" \
  -e JELLYFIN_HOST=<http[s]://URL> \
  -e JELLYFIN_USERNAME=<USERNAME> \
  -e JELLYFIN_PASSWORD=<PASSWORD> \
  -e WebUI_Pass=<WEBUI_PASSWORD> \
  -e AUDIO_BITRATE=128000 \
  -e MAX_AUDIO_CHANNELS=2 \
  -e PROXY_STORE_PATH=/data/proxies.json \
  ghcr.io/beigeanimal/vrchat-jellyfin:latest
```

> [!TIP]
> Video bitrate and resolution (`4K` / `1080p` / `720p`) are now selected per stream in the WebUI rather than via static environment variables. If deploying behind a reverse proxy (Caddy/Traefik/Nginx), set `TRUST_PROXY=1` so WebUI lockout rate-limiting sees real client IPs.

## Installation (No Docker)

Install Node.js (22+ recommended) and npm:

```bash
npm install
npm run build
```

Copy `.env.example` to `.env` and fill in `JELLYFIN_HOST`, `JELLYFIN_USERNAME`, `JELLYFIN_PASSWORD`, and `WebUI_Pass`.

Run tests with:

```bash
npm test
```

You can use a process manager like `pm2` to keep it running:

```bash
pm2 start dist/index.js --name vrc-jellyfin
pm2 save
```

Make sure to run `pm2 startup` if you haven't already so it starts automatically on boot.

## Sample Caddy config

Caddy can be used to serve streams over HTTPS:

```caddyfile
media.example.com {
        # VRChat (AVPro) doesn't like tls1.3
        tls {
                # Due to a lack of DHE support, you -must- use an ECDSA cert to support IE 11 on Windows 7
                ciphers TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256 TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256 TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384 TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384 TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256 TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256
        }

        header Strict-Transport-Security "max-age=63072000"
        header X-Content-Type-Options nosniff

        header Content-Security-Policy "
        default-src 'self';
        style-src 'self' 'unsafe-inline';
        script-src 'self';
        font-src 'self';
        img-src data: 'self';
        form-action 'self';
        connect-src 'self';
        frame-ancestors 'none';
        "

        # Note: Built-in WebUI_Pass auth protects everything except /v/*.
        # If you also add reverse-proxy auth, leave /v/* public for VR clients.
        reverse_proxy 1.2.3.4:4000
}
```

## Usage

1. Open the web interface (default port `4000`) and sign in with `WebUI_Pass`.
2. Browse libraries or collections (filter by genre, search, or toggle collection grouping).
3. Click an item (or build a queue with `+ Queue`), choose audio/subtitles and Direct Play or a resolution/bitrate preset, and copy the generated `/v/...` link.
4. Paste the link into your VRChat / ChilloutVR / Resonite video player.

## Progress

- [x] Jellyfin proxy & capability stream URLs
- [x] Transcoding & per-stream resolution/bitrate presets
- [x] Subtitle baking (burn-in on HLS & progressive transcodes)
- [x] Audio track selection & preferred audio language
- [x] Subtitle track selection
- [x] HeroUI web interface (libraries, collections, queues, genre filters, artwork proxy)
- [x] Built-in WebUI password authentication
- [ ] Support for the Jellyfin Cast API
- [ ] Video stream generation (splash screen with instructions, etc.)
- [x] Docker / GHCR (`ghcr.io/beigeanimal/vrchat-jellyfin:latest`)
- [x] Seeking (supported via HLS streaming & byte-range Direct Play)

## Credits, Contributors & AI Use Disclosure

### Upstream Project & Original Contributors

Huge credit and thanks go to the upstream [`orcachillin/vrchat-jellyfin`](https://github.com/orcachillin/vrchat-jellyfin) project and everyone who built the foundation this fork stands on:

- **Garrett Keneau / max (`gurrrrrrett3`)** — Original creator and maintainer of `vrchat-jellyfin`
- **Nova (`orcachillin`)** — Upstream maintainer (`review/pr24-fixes`, SPA deep links, self-healing Jellyfin authentication, capability URL design & docs, Docker persistence)
- **HeavyGee (`heavygee`)** — HeroUI browse web interface, capability stream URLs, artwork proxy, and Docker Compose support
- **Additional Upstream Contributors** — `darbdarb`, `SlyTheFloof`, `noideaman`, `Chelsea Jaggi (feilen)`, and `introVRt-Lounge`

### Fork Maintainer & Contributors

- **[BeigeAnimal](https://github.com/BeigeAnimal)** — Fork maintainer (feature direction, UX design feedback, Unraid/Jellyfin/VRChat testing, and code review)
- **Google Gemini (`gemini-code-assist[bot]`, via Google Antigravity)** — AI contributor (co-authored fork features, bug fixes, tests, documentation, and `icon.png`)

### AI Use Transparency

This fork makes extensive use of **Google Gemini** (via Google Antigravity). For a full breakdown of AI-assisted components, generated assets, and human verification practices, please read [AI_DISCLOSURE.md](./AI_DISCLOSURE.md).

## License

This project is licensed under the **MIT License** — see [LICENSE](./LICENSE). Original copyright remains with **Garrett Keneau (`gurrrrrrett3`)** and the upstream [`orcachillin/vrchat-jellyfin`](https://github.com/orcachillin/vrchat-jellyfin) contributors.
