# Claude-Mem — Persistent AI Memory (Chrome / Edge / Arc MV3 Extension)

Bring local, project-isolated persistent memory from [Claude-Mem](https://github.com/thedotmack/claude-mem) into **ChatGPT** (`chatgpt.com`), **Claude** (`claude.ai`), **Gemini** (`gemini.google.com`), and **Perplexity** (`www.perplexity.ai`).

- **Repository:** `https://github.com/ajsai47/claude-mem-browser-extension`
- **Homepage / Documentation:** `https://github.com/thedotmack/claude-mem`
- **License:** Apache-2.0

## Features

- **1-Click Recall Memory:** Uses Claude-Mem's 3-step progressive disclosure (`GET /api/search?format=json` + `POST /api/context/semantic` fallback -> `GET /api/timeline` -> `POST /api/observations/batch` with `countAccess: false`) and inserts recalled context wrapped in `<claude-mem-context project="...">...</claude-mem-context>` directly into the active prompt composer.
- **Opt-In Save Memory:** Never auto-scrapes chat transcripts silently. Explicitly save decisions or notes via the floating **Save Memory** drawer or extension popup (`POST /api/memory/save`).
- **Popup Quick-Search & Settings:** Live worker health badge (`GET /api/health`), quick project search, note saver, configurable result limit, and optional loopback auth token (`X-Claude-Mem-Token` / `Authorization: Bearer`).
- **Graceful Offline Fallback:** Clear status feedback when the local Claude-Mem worker is not running.

## Why Claude-Mem for Chrome / Edge / Arc users

- **Adoption proof:** [`https://github.com/thedotmack/claude-mem`](https://github.com/thedotmack/claude-mem) (Apache-2.0, **124k+ GitHub stars**) — the most widely adopted open-source persistent memory layer for AI agents.
- **Concrete user value:** 3-step progressive disclosure recall (`search` -> `timeline` -> `get_observations`) avoids context bloat, tracks multi-revision decision updates across sessions, enforces strict per-project isolation, and requires **zero API key** for local SQLite/FTS5 MCP and local worker reads (`npx -y claude-mem@17.18.1 mcp` or local worker `http://127.0.0.1:37777`, alongside hosted `https://cmem.ai/api/mcp` via OAuth 2.1 PKCE + RFC 7591 DCR).
- **Sealed held-out benchmark proof** (`gemini-2.5-flash`, `seed=20261222`, 4 unseen workspaces × 64 notes = 256 notes, 72 unseen questions): Claude-Mem Hybrid ranked **#1 overall at 60/72 (83.3%, 87.5% Ret@k, 12/12 prior-decision recall, 12/12 workspace isolation)** vs. **56/72** Mem0 vector-only proxy, **55/72** Cherry Studio memory proxy, **45/72** static monorepo markdown file, and **12/72** 5-turn sliding window.
- *Proxy-baseline caveat:* The Mem0 and Cherry Studio baselines in that sealed evaluation are retrieval proxy reconstructions evaluated on the identical 256-note corpus rather than live external vendor SaaS runs.

## Security & Privacy Architecture

1. **Service-Worker-Only Loopback HTTP:** Content scripts and popup UI never call `fetch("http://127.0.0.1:37777/...")` directly. Every request routes through the MV3 background service worker (`src/background.ts`) using `host_permissions: ["http://127.0.0.1:37777/*"]`.
2. **DNR Header Stripping (`rules.json`):** Static `declarativeNetRequest` `modifyHeaders` rules strip `Origin` and `Referer` on requests to `http://127.0.0.1:37777/*` so the local Claude-Mem worker's loopback origin guard does not reject `POST /api/memory/save` with `403`.
3. **Pinned Worker URL:** Settings fail closed on any host, port, or scheme other than `http://127.0.0.1:37777`.
4. **Strict Project Isolation:** Fails closed if `project` is empty and defensively filters returned observations by `project`.
5. **Pre-Save Redaction & XSS Safety:** Strips `<private>...</private>` blocks and common secret patterns (`sk-`, `ghp_`, `gho_`, `AIza`, `AKIA`, `Bearer `, `xox...`, PEM private keys) before saving; builds all UI with `createElement` + `textContent` only (zero `innerHTML` or `eval`); escapes stray `</claude-mem-context>` tags inside recalled snippets.

## Local Development & Unpacked Installation

### Prerequisites

- Node.js `>=20` and `npm`
- [Bun](https://bun.sh) `>=1.2.16` (for running the test suite)
- Local Claude-Mem worker initialized (`npx -y claude-mem@17.18.1 install` and running on `http://127.0.0.1:37777`)

### Build & Test

```bash
npm install --no-audit --no-fund
npm run typecheck
npm run build
npm test
```

### Load Unpacked in Chrome / Edge / Arc

1. Open `chrome://extensions` (or `edge://extensions` / `arc://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this repository root (containing `manifest.json`, `rules.json`, `icons/`, and the built `dist/` folder).
4. Click the **Claude-Mem** toolbar icon and set your **Project Scope** (e.g. `my-app`).
