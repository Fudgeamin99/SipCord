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

## Deploy

`deploy/` has a Docker Compose stack: Caddy (automatic HTTPS), the server, PostgreSQL, coturn, and the LiveKit voice server with its SIP gateway.

```bash
cd deploy && cp .env.example .env   # set your domain and three random secrets
docker compose up -d --build
```

Point `chat.example.com`, `voice.chat.example.com` and `voice-sip.chat.example.com` at the host. Firewall ports are listed in [docs/connect-your-pbx.md](docs/connect-your-pbx.md#ports-on-the-sipcord-host).

Without LiveKit settings the server still runs; voice channels then use peer-to-peer only.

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
