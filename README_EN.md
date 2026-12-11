# AntiLink

> **Mobile & Foldable Remote Control Client for Google Antigravity**
>
> Remotely control your local Google Antigravity coding agent (`agy` CLI) from Android phones, foldables, tablets, or browsers—with real-time streaming responses, dynamic model & reasoning-effort switching, local token telemetry & heatmaps, project-grouped conversations, swipe/long-press gestures, and a zero-open-port VPS reverse tunnel.

[中文文档](./README.md)

---

## Highlights

- **Real Local Telemetry & Live Quota**: Parses local Antigravity transcripts (`~/.gemini/antigravity` & `~/.gemini/antigravity-cli`) to render a **21×7 activity heatmap**, daily/cumulative token usage, prompt cache hit rate, total turns, and live Gemini/Claude remaining quotas via `agy usage`.
- **Antigravity-Style Project Grouping**: Separates **Projects** and **Standalone Conversations**, with horizontal filter chips, instant search, and per-project `+` quick chat creation pre-bound to the project's workspace folder.
- **Native Mobile Gestures**:
  - **Swipe Right**: Archive conversation (with instant Undo toast & dedicated Archived filter).
  - **Swipe Left**: Delete conversation with confirmation dialog.
  - **Long Press** (or right-click): Context action sheet for Pin/Unpin, Rename, Move to Project/Standalone, Mark Read/Unread, Archive, Copy Title, and Delete.
- **Model & 4-Tier Reasoning Effort Sheet**: Dynamically lists available models from `agy models` with inline `Low / Medium / High / XHigh` segmented selector and execution permission mode (`auto` / `accept-edits` / `plan`).
- **Foldable Dual-Pane Ready**: Automatically switches from single-pane phone layout (`< 680dp`) to a **Master-Detail Dual-Pane Workspace** (`>= 680dp`) with one-tap `Wide (41/59)`, `Crease (50/50 + CSS viewport-segments aware)`, and `Focus` modes, persistent non-unmounting shell + per-conversation drafts across fold/unfold transitions, and mobile IME newline support.
- **Two-Way PC Desktop Sync (v1.5)**: Drives official `agy acp --stdio --app-data-dir antigravity` to share `~/.gemini/antigravity/` directly with the PC Antigravity Desktop App, automatically matching registered projects in `~/.gemini/config/projects/` and reconciling desktop summary indices, with optional idle-time auto-refresh and one-tap manual refresh.
- **Abort, Long-Press Edit & Pre-Turn Rollback**: Clean process-tree/ACP cancellation plus long-press edit & resend with automatic pre-turn database snapshot rollback, and isolated per-run streaming for parallel multi-project tasks.
- **Fast Bidirectional Media, Grouped Tool Calls & Background Notifications**: Client-side WebP compression + chunked pre-upload, native ACP multimodal image blocks, Pillow-cached thumbnail previews for clickable file chips, collapsible tool-call groups, AI reply quick actions (Copy / Quote / Export `.md`), Android background task notifications (`TaskMonitorService`), windowless Windows logon daemon scripts, and in-app APK updates & graceful host reload.
- **Security-First Remote Access**: Zero open ports on your home router via outbound HMAC-SHA256 signed WebSocket tunnel (`vps-relay`), `scrypt` salted password hashing, rotating refresh tokens with remote device revocation, brute-force lockouts, loopback-only initial admin bootstrap, and built-in **TOTP 2FA**.

---

## Quick Start

### Prerequisites
1. **Node.js** `>= 20`
2. **Official Google Antigravity CLI (`agy`)**, installed and authenticated (`agy models` works).
3. *(Optional)* **Python 3** for read-only enrichment of project display names from `conversation_summaries.db`.

### 1. Start Host Server (LAN Mode)
- **Windows**:
  1. Double-click `初始化账号与VPS配置.bat` to create your admin username & strong password.
  2. Double-click `放行防火墙18789端口.bat` if connecting from a phone on the same Wi-Fi.
  3. Double-click `一键启动AntiLink.bat`.
- **macOS / Linux**:
  ```bash
  cd server
  cp .env.example .env
  npm install && npm run build
  npm run setup
  npm start
  ```

### 2. Install Android App
Download the prebuilt clean APK from [`releases/AntiLink-v1.5.0.apk`](./releases/AntiLink-v1.5.0.apk) (or GitHub Releases), install it on Android, add your LAN (`http://<PC-LAN-IP>:18789`) or VPS (`https://your-domain.com`) node, and sign in.

### 3. Optional VPS Relay Setup (Access Anywhere)
1. Upload `vps-relay/` to your VPS, copy `.env.example` to `.env`, and set a strong 64-hex `TUNNEL_SECRET` (same as `VPS_TUNNEL_SECRET` in `server/.env`).
2. Start with Docker (`docker compose -f deploy/docker-compose.yml up -d --build`) or Node (`npm install && npm run build && node dist/index.js`).
3. Put Caddy ([`deploy/Caddyfile.example`](./vps-relay/deploy/Caddyfile.example)) or Nginx ([`deploy/nginx.conf.example`](./vps-relay/deploy/nginx.conf.example)) in front of `127.0.0.1:8787` for automatic HTTPS/WSS.
4. Set `VPS_RELAY_URL=wss://your-domain.com/tunnel` in `server/.env` and restart the host server.

### Build APK from Source
Requires Node.js >= 20, JDK 21, and Android SDK 35:
```bash
cd mobile-app
npm install
npm run build
npx cap sync android
cd android && ./gradlew assembleDebug
```

---

## License

[MIT](./LICENSE)
