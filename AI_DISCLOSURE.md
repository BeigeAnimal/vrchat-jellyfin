# AI Use Disclosure

This fork of [`orcachillin/vrchat-jellyfin`](https://github.com/orcachillin/vrchat-jellyfin) was developed with substantial assistance from **Google Gemini** (via Google Antigravity) under human direction, testing, and review.

## Roles & Responsibility

- **Human Maintainer — [BeigeAnimal](https://github.com/BeigeAnimal)**: Defined feature goals, UX/UI requirements, and security/deployment constraints; directed all iterations; tested builds live against Jellyfin, Docker/Unraid, hardware transcoding, and VRChat; and reviewed/approved all changes.
- **AI Contributor — Google Gemini (`gemini-code-assist[bot]`, via Antigravity)**: Co-authored code, tests, documentation, debugging diagnostics, and generated the application icon (`icon.png`). Fork commits include a `Co-authored-by` Git trailer attributing Gemini directly in version history.

## Scope of AI-Assisted Changes in This Fork

All commits prior to the fork's modifications belong strictly to the upstream [`orcachillin/vrchat-jellyfin`](https://github.com/orcachillin/vrchat-jellyfin) repository and its human authors/contributors, with full upstream Git history preserved.

Within this fork's additions on top of upstream (`review/pr24-fixes`), Google Gemini assisted with:

- **Backend & Streaming Proxy (`src/`)**:
  - WebUI password authentication and brute-force lockout (`src/webserver/auth.ts`) while keeping `/v/*` capability URLs accessible to VR video players.
  - Multi-item HLS queue playback, playlist rewriting, and stream proxying (`src/jellyfin/hlsQueue.ts`, `src/jellyfin/hlsRewrite.ts`, `src/webserver/queuePlaylistCache.ts`, `src/webserver/streamProxy.ts`).
  - HLS subtitle burn-in/drop handling (fixing FFmpeg fMP4 subtitle mapping exit code 234).
  - Per-stream resolution presets (`4K` / `1080p` / `720p`) and bitrate controls (retiring static `VIDEO_BITRATE`, `MAX_WIDTH`, and `MAX_HEIGHT` environment variables).
  - Collection grouping queries, library genre listing/filtering, anime `DUB` / `SUB` audio inspection, and Keep-Alive/ETag artwork proxy caching.
  - Replacing legacy `node-fetch` with native Node.js `http`/`https` streaming (`src/jellyfin/httpFetch.ts`) to eliminate Node 22 `[DEP0040] punycode` deprecation warnings.
- **Frontend Web UI (`client/`)**:
  - Dynamic fluid poster grid (expanding cleanly for 1440p/ultrawide displays), `PosterCard` metadata badges (`4K`, `HD`, `DUB`, `SUB`, `CC`), and hover/layout polish.
  - Collections pages, Queue drawer, Preferred Audio Language selector, multi-select Genre dropdown, and Group into Collections toggle.
  - Back-navigation scroll and infinite-scroll page memory (`client/utils/pageCache.ts`) and rendering performance optimizations.
- **Automated Tests (`test/`)**:
  - `node:test` unit and integration test suites covering authentication, Jellyfin client behavior, HLS queue/rewriting, stream proxying, and Express endpoints.
- **Generated Media Asset**:
  - `icon.png` was created using AI image generation via Google Antigravity.
- **Documentation & Packaging**:
  - Updates to `README.md`, `DOCKER_DEPLOYMENT.md`, `docker-compose.yml`, `.env.example`, `Dockerfile`, `package.json`, `LICENSE`, and this disclosure (`AI_DISCLOSURE.md`).

## Verification

AI-generated code was verified via TypeScript compilation (`npx tsc`), Vite production builds (`npm run build`), the automated test suite (`npm test`), and live manual testing by the maintainer. Even so, as with any software—especially AI-assisted software—please review configuration and security settings before exposing an instance publicly.
