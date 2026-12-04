# SipCord

A chat app with servers, text channels, direct messages and voice. Calls can use **your own SIP account** on any SBC or PBX, with **direct in-app calling** as the fallback.

- **Web** (React + Vite), **desktop** (Electron shell around the web app), mobile planned (Expo)
- **Server**: Node.js, Fastify, Socket.IO, PostgreSQL (Prisma)
- **Calling**: SIP.js over secure WebSocket to your SBC/PBX, and WebRTC for in-app calls

## How calling works

| Call type | Route |
| --- | --- |
| Call a number, extension or SIP address | Your SIP account, through your SBC/PBX |
| Call another SipCord user | **SIP first**: through SIP when you both have a SIP address; otherwise a **direct** WebRTC call in the app |
| Voice channel | One shared room per channel on a **LiveKit** voice server. Users with a SIP account dial in **through their own SBC/PBX**; everyone else joins from the app. SIP and app users hear each other. |

Voice channel failover, per user: **SBC/PBX → app (same room) → peer-to-peer** with other app users if the voice server itself is down.

"How calls connect" in Settings lets each user choose *SIP first* (default), *SIP only* or *direct only*. The decision logic is in `packages/shared/src/routing.ts` and is unit-tested.

## Group admins and assigned SIP logins

Everyone uses the same app. Whoever creates a server is its **owner**; the owner can make other members **admins**.

Admins can give a member a SIP login (Members list → ⋯ → Manage):

- **Assign or renew:** the admin types the details and they go **straight from the admin's app to the member's app** over an encrypted WebRTC data channel (DTLS). The SipCord server only checks permissions and passes connection setup messages; it **never receives, relays or stores SIP details**, not even encrypted. The admin's app keeps no copy. Both people must be online.
- On the member's device the login is stored encrypted and the password is never shown. It is used for that server's voice channels (a member's own SIP account in Settings stays separate).
- **Remove:** the server tells the member's app to delete the login. The signal carries no SIP data; if the member is offline it waits (as "user X, server Y") until their app next connects. For a guaranteed cut-off, also change or disable the login on your PBX/SBC, because a tampered app could ignore the delete.

The SipCord database has no SIP credentials anywhere. The only SIP-related value it can hold is a SIP *address* a user chooses to show on their own profile (off by default).

## Run it locally

```bash
npm install
docker compose -f docker-compose.dev.yml up -d   # Postgres + TURN relay (or use your own Postgres)
cp apps/server/.env.example apps/server/.env
npm run db:push -w @app/server
npm run dev:server     # http://localhost:4000
npm run dev:web        # http://localhost:5173
npm run dev:desktop    # optional: desktop app pointing at the dev web app
npm test
```

## Deploy (quick start)

Everything runs from one Docker Compose file: Caddy (automatic HTTPS), the SipCord server, PostgreSQL, coturn (call relay), and the LiveKit voice server with its SIP gateway. You need a Linux server with Docker, and a domain.

**1. DNS.** Point three A records at the server's IP: `chat.example.com`, `voice.chat.example.com` and `voice-sip.chat.example.com`.

**2. Get the files.** Download `SipCord-<version>-server-and-deploy.tar.gz` from the [latest release](https://github.com/Fudgeamin99/SipCord/releases/latest) and unpack it on the server (or clone this repo).

```bash
mkdir sipcord && tar -xzf SipCord-*-server-and-deploy.tar.gz -C sipcord
cd sipcord/deploy
```

**3. Settings.** Copy the example and fill it in. Make each secret with `openssl rand -base64 48`.

```bash
cp .env.example .env && nano .env
```

```ini
# Your domain, pointed at this server's IP address (A/AAAA record)
SIPCORD_DOMAIN=chat.example.com
# Your email (comma-separate several). These accounts get the server control panel.
OPERATOR_EMAILS=you@example.com
# Generate each secret with: openssl rand -base64 48
POSTGRES_PASSWORD=
JWT_SECRET=
TURN_SECRET=
# Voice channel server (LiveKit). Key: any short name; secret: openssl rand -base64 48
LIVEKIT_API_KEY=sipcord
LIVEKIT_API_SECRET=
# Set to true once every SBC/PBX that dials in supports SRTP
LIVEKIT_SIP_REQUIRE_SRTP=false
```

**4. Firewall.** Open TCP 80, 443, 7881; TCP+UDP 3478, 5060; UDP 49160–49200, 50000–50200, 10000–10200. Details: [docs/connect-your-pbx.md](docs/connect-your-pbx.md#ports-on-the-sipcord-host).

**5. Start.**

```bash
docker compose up -d --build     # first start takes 5–10 minutes
docker compose ps                # every service should be "running"
```

Open `https://chat.example.com`, create the account whose email you put in `OPERATOR_EMAILS`, and you'll see the **server control panel** (shield icon, bottom left).

**Update later:** unpack the new release over the old folder (your `.env` stays), then run `docker compose up -d --build` again.

Without the LiveKit settings the server still runs; voice channels then use peer-to-peer only.

### The Docker Compose file (`deploy/docker-compose.yml`)

It uses the other files in `deploy/` (Caddyfile, livekit.yaml, turnserver.conf and the two Dockerfiles), so run it from that folder.

```yaml
# Production-style stack: run `cp .env.example .env`, fill it in, then `docker compose up -d --build`.
services:
  db:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: sipcord
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD}
      POSTGRES_DB: sipcord
    volumes: [dbdata:/var/lib/postgresql/data]
    # Not published to the host: only the server can reach it.

  server:
    build: { context: .., dockerfile: deploy/Dockerfile.server }
    restart: unless-stopped
    depends_on: [db]
    environment:
      DATABASE_URL: postgresql://sipcord:${POSTGRES_PASSWORD}@db:5432/sipcord
      JWT_SECRET: ${JWT_SECRET:?set JWT_SECRET}
      # "file://" and "null" are the desktop app (it loads from a local file). Safe here because sign-in uses
      # a bearer token, not cookies, so other pages can't borrow a user's session.
      CORS_ORIGINS: https://${SIPCORD_DOMAIN},file://,null
      TURN_URLS: turn:${SIPCORD_DOMAIN}:3478?transport=udp,turn:${SIPCORD_DOMAIN}:3478?transport=tcp
      TURN_SECRET: ${TURN_SECRET:?set TURN_SECRET}
      TRUST_PROXY: "true"
      OPERATOR_EMAILS: ${OPERATOR_EMAILS:-}
      LIVEKIT_URL: wss://voice.${SIPCORD_DOMAIN}
      LIVEKIT_API_KEY: ${LIVEKIT_API_KEY:?set LIVEKIT_API_KEY}
      LIVEKIT_API_SECRET: ${LIVEKIT_API_SECRET:?set LIVEKIT_API_SECRET}
      LIVEKIT_SIP_DOMAIN: voice-sip.${SIPCORD_DOMAIN}
      LIVEKIT_SIP_REQUIRE_SRTP: ${LIVEKIT_SIP_REQUIRE_SRTP:-false}
    # Only reachable from this machine (for LiveKit's webhooks); the public goes through Caddy.
    ports: ["127.0.0.1:4000:4000"]

  web:
    build: { context: .., dockerfile: deploy/Dockerfile.web }
    restart: unless-stopped
    depends_on: [server]
    environment:
      SIPCORD_DOMAIN: ${SIPCORD_DOMAIN:?set SIPCORD_DOMAIN}
    ports: ["80:80", "443:443"]
    volumes: [caddydata:/data]
    extra_hosts: ["host.docker.internal:host-gateway"]

  turn:
    image: coturn/coturn:4.6
    restart: unless-stopped
    network_mode: host
    command: ["-c", "/etc/coturn/turnserver.conf", "--static-auth-secret=${TURN_SECRET}", "--realm=${SIPCORD_DOMAIN}"]
    volumes: [./turnserver.conf:/etc/coturn/turnserver.conf:ro]

  redis:
    image: redis:7-alpine
    restart: unless-stopped
    network_mode: host
    command: ["redis-server", "--bind", "127.0.0.1", "--protected-mode", "yes"]

  livekit:
    image: livekit/livekit-server:v1.9
    restart: unless-stopped
    network_mode: host
    depends_on: [redis]
    command: ["--config", "/etc/livekit.yaml"]
    environment:
      LIVEKIT_KEYS: "${LIVEKIT_API_KEY}: ${LIVEKIT_API_SECRET}"
    volumes: [./livekit.yaml:/etc/livekit.yaml:ro]

  livekit-sip:
    image: livekit/sip:latest
    restart: unless-stopped
    network_mode: host
    depends_on: [redis, livekit]
    environment:
      SIP_CONFIG_BODY: |
        api_key: ${LIVEKIT_API_KEY}
        api_secret: ${LIVEKIT_API_SECRET}
        ws_url: ws://127.0.0.1:7880
        redis:
          address: 127.0.0.1:6379
        sip_port: 5060
        rtp_port: 10000-10200
        use_external_ip: true

volumes:
  dbdata:
  caddydata:
```

## Deploy on a NAS (UGREEN, Synology, QNAP, Unraid)

NAS Docker screens usually let you paste one compose file, with no `.env` file and no build step. Use [`deploy/docker-compose.nas.yml`](deploy/docker-compose.nas.yml) for that. It pulls ready-made images, so nothing is built on the NAS.

1. Open the file and change the **five values under `SETTINGS`** at the top: your domain, your email, and four long random secrets (letters and numbers only). Nothing else needs editing.
2. Paste it into your NAS's Docker "Create project" screen (or save it as `docker-compose.yml` in the project folder) and start it.
3. On your router, forward to the NAS: TCP 80, 443, 7881; TCP+UDP 3478, 5060; UDP 49160–49200, 50000–50200, 10000–10200.
4. Point `chat.<domain>`, `voice.chat.<domain>` and `voice-sip.chat.<domain>` at your home IP.

If the NAS already uses ports 80/443 for its own web page, change `HTTP_PORT` to `"8080"` and `HTTPS_PORT` to `"8443"` under `web`, and forward router ports 80 → 8080 and 443 → 8443. The images are built for x86-64 NAS models (Intel/AMD).

### Behind Nginx Proxy Manager

If Nginx Proxy Manager (or another HTTPS proxy) already uses ports 80/443, let it handle certificates:

1. Under `web`, set `HTTP_PORT: "20080"` and uncomment `SIPCORD_SITE_PREFIX: "http://"` and `SIPCORD_TRUSTED_PROXIES: private_ranges`.
2. In Nginx Proxy Manager, add two proxy hosts, both to `http://<NAS IP>:20080` with **Websockets Support** on and a Let's Encrypt certificate (Force SSL on):
   - `chat.example.com`
   - `voice.chat.example.com`
3. Keep the router forwarding 80/443 to Nginx Proxy Manager as before. The other ports (3478, 5060, 7881 and the UDP ranges) still go straight to the NAS.

## Server control panel

The people whose emails are in `OPERATOR_EMAILS` get a control panel inside the normal app. It's not a separate app. It shows:

- **Health**: database, voice server, SIP gateway and call relay, each green, red or "not set up".
- **Activity**: people online, who's in voice (SIP, app, peer-to-peer), calls in progress, accounts, groups, messages today, memory and load.
- **People**: search accounts, **sign someone out everywhere**, **suspend** or restore an account. Suspending drops their connection at once and blocks sign-in.
- **Groups**: search groups and delete one.
- **Settings**: turn new sign-ups off. People with an account can still sign in.

It never shows passwords, message text or SIP logins. SIP logins are never on the server at all.

## Releases and updates

Push a version tag to build everything and attach it to a GitHub release:

```bash
# bump "version" in apps/desktop/package.json and apps/web/package.json first
git tag v0.1.0 && git push origin v0.1.0
```

The **Release** workflow (`.github/workflows/release.yml`) attaches:

| File | What it is |
| --- | --- |
| `SipCord-<v>-win-x64.exe` | Windows installer |
| `SipCord-<v>-mac-*.dmg` / `.zip` | macOS app (Intel and Apple silicon) |
| `SipCord-<v>-linux-*.AppImage` / `.deb` | Linux app |
| `latest*.yml` | Update feeds the desktop app reads |
| `SipCord-<v>-web.zip` | Built web app (static files) |
| `SipCord-<v>-server-and-deploy.tar.gz` | Server, Docker deployment and docs |
| `SHA256SUMS.txt` | Checksums |

**Update button:** every app has *Settings → About & updates → Check for updates*.
The desktop app downloads new releases from GitHub and offers *Restart to update*. It also checks on launch and every 4 hours.
The web app notices a newer deployment (`version.json`) and shows an *Update now* bar. Installers are unsigned for now, so Windows and macOS show a warning on first install. Add code-signing certificates as repository secrets to remove it; macOS auto-update needs a signed app.

## GIFs

The GIF button in chat searches [KLIPY](https://partner.klipy.com) (Google's Tenor API closed to other apps on 30 June 2026). Get a free API key there and set `KLIPY_API_KEY` on the server (`gif_key` in the NAS compose file). Searches go through your SipCord server, so the key stays private and people's IP addresses aren't sent to KLIPY with what they searched. Without a key, the GIF button is hidden.

## Connecting your SBC or PBX

Each user enters their own account in **Settings → Voice & calling**:

- **WebSocket server**: the WSS address of your SBC/PBX, e.g. `wss://pbx.example.com:8089/ws` (Asterisk) or `wss://sbc.example.com:7443` (FreeSWITCH)
- **SIP address**: e.g. `sip:1042@pbx.example.com`
- **Auth username / password**

Full Asterisk, FreeSWITCH and SBC setup, including the route for voice channels: **[docs/connect-your-pbx.md](docs/connect-your-pbx.md)**.

Your SBC/PBX must allow SIP over secure WebSocket with WebRTC media (DTLS-SRTP, ICE, Opus or G.711). For Asterisk that is a PJSIP endpoint with `webrtc=yes` and a `transport-wss`; for FreeSWITCH, the `wss-binding` on a Sofia profile.

## Security

Built in:

- HTTPS/WSS only in production (Caddy + HSTS); SIP accounts must use `wss://` (plain `ws://` only to localhost for testing)
- Call audio is always encrypted (WebRTC DTLS-SRTP, cannot be disabled)
- Passwords hashed with bcrypt (cost 12); login timing does not reveal which emails exist
- **SIP passwords never reach the SipCord server.** They are encrypted on the device: AES-GCM with a non-extractable WebCrypto key in the browser, the OS keychain (Electron `safeStorage`) on desktop
- Every API and socket action checks membership of the server or conversation
- Rate limits on sign-up, sign-in, invites, messages, calls and signaling; request size limits; input validation with zod
- Voice channels: each has a secret SIP address, and every SIP join needs a one-time ticket from a signed-in app user (60-second window, matched on the caller's SIP user). Anyone else is removed. App tokens last 10 minutes and allow microphone audio in one room only. LiveKit webhooks are signature-checked
- TURN credentials are short-lived (6 hours) and signed per user; the relay refuses to reach private networks
- Strict Content-Security-Policy; desktop app runs sandboxed with context isolation and only grants microphone access

Your part when hosting:

1. Use long random secrets (`openssl rand -base64 48`) for `JWT_SECRET`, `TURN_SECRET` and the database password.
2. Keep the server, Docker images and your SBC/PBX updated.
3. On your SBC/PBX: strong SIP passwords, fail2ban or equivalent, and only expose the WSS port you need.
4. Back up the database volume.

No software can be guaranteed 100% secure; these measures follow current best practice and the code has had a security review.
