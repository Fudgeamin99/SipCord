# Connecting your SBC or PBX to SipCord

SipCord users can register **their own SIP account** in the app (Settings → Voice & calling). Their SBC or PBX then carries:

1. **Calls to numbers, extensions and SIP addresses** they dial in the app.
2. **Voice channels.** When they join a voice channel, the app dials the channel's SIP address through their SBC/PBX. That call lands in the same room as people who joined through the app, so everyone hears everyone.

If their SBC/PBX can't connect, or drops mid-call, the app moves them into the same channel over WebRTC automatically.

You need two things on your SBC/PBX:

- **A) WebRTC access for the app**: SIP over secure WebSocket (WSS), DTLS-SRTP media, ICE, Opus or G.711.
- **B) An outbound route to the SipCord voice domain** (for voice channels): calls whose request-URI host is `voice-sip.<your SipCord domain>` must be sent there.

## How voice-channel calls are checked

Each voice channel has a secret SIP address, `sip:<key>@voice-sip.<domain>`. Before dialing, the signed-in app announces the join to the SipCord server. The SIP gateway only lets a caller stay if:

- the announcement arrived within the last 60 seconds,
- the caller's **From user** matches the user part of the SIP address saved in the app (for `sip:1042@pbx.example.com` that is `1042`), and
- the announcement hasn't been used already (each one admits one call).

Anyone else is removed straight away. **Your PBX must keep the user's own SIP username as the From user** on the outbound leg; don't replace it with a trunk number.

Use TCP or TLS to the gateway where you can. Turn on SRTP and set `LIVEKIT_SIP_REQUIRE_SRTP=true` once every PBX that dials in supports it.

---

## Asterisk (PJSIP)

**A) WebRTC endpoint for each user** (`pjsip.conf`):

```ini
[transport-wss]
type=transport
protocol=wss
bind=0.0.0.0:8089          ; needs TLS certs in http.conf (tlsenable=yes)

[1042]
type=endpoint
context=from-sipcord-users
webrtc=yes                 ; DTLS-SRTP, ICE, AVPF, rtcp-mux
disallow=all
allow=opus,ulaw
auth=1042
aors=1042
callerid="Alice" <1042>    ; caller number must equal the SIP username

[1042]
type=auth
auth_type=userpass
username=1042
password=<a long random password>

[1042]
type=aor
max_contacts=5
remove_existing=yes
```

In SipCord: WebSocket server `wss://pbx.example.com:8089/ws`, SIP address `sip:1042@pbx.example.com`.

**B) Route to SipCord voice channels**:

```ini
; pjsip.conf
[sipcord-voice]
type=endpoint
transport=transport-tcp       ; or a TLS transport
context=from-sipcord-voice
disallow=all
allow=opus,ulaw,alaw
aors=sipcord-voice
direct_media=no
media_encryption=no           ; "sdes" once LIVEKIT_SIP_REQUIRE_SRTP=true
from_domain=pbx.example.com

[sipcord-voice]
type=aor
contact=sip:voice-sip.chat.example.com:5060\;transport=tcp
```

```ini
; extensions.conf
[from-sipcord-users]
; Anything addressed to the SipCord voice domain goes to the voice gateway
exten => _[A-Za-z0-9].,1,Set(TOHOST=${CUT(CUT(PJSIP_HEADER(read,To),@,2),>,1)})
 same => n,GotoIf($["${CUT(TOHOST,:,1)}" = "voice-sip.chat.example.com"]?voice)
 same => n,Goto(internal,${EXTEN},1)          ; your normal dialplan
 same => n(voice),Set(CALLERID(num)=${CHANNEL(endpoint)})
 same => n,Dial(PJSIP/${EXTEN}@sipcord-voice,60)
 same => n,Hangup()
```

## FreeSWITCH

**A)** Turn on `wss-binding` (e.g. `:7443`) on the internal Sofia profile with a valid certificate, and give each user a directory entry. In SipCord: WebSocket server `wss://fs.example.com:7443`, SIP address `sip:1042@fs.example.com`.

**B)** Dialplan (`dialplan/default/00_sipcord.xml`):

```xml
<extension name="sipcord-voice">
  <condition field="${sip_to_host}" expression="^voice-sip\.chat\.example\.com$">
    <action application="set" data="effective_caller_id_number=${sip_from_user}"/>
    <action application="set" data="sip_cid_type=none"/>
    <action application="bridge" data="sofia/external/${destination_number}@voice-sip.chat.example.com;transport=tcp"/>
  </condition>
</extension>
```

## Session border controllers (generic)

- Accept SIP over WSS from browsers (WebRTC). Terminate DTLS-SRTP, and transcode to Opus or G.711 if needed.
- Add a routing rule: **request-URI host = `voice-sip.<domain>`** → forward to that host on 5060 (TCP/UDP) or 5061 (TLS).
- Keep the **From user** as the registered user's SIP username.
- Allow RTP to and from the SipCord host on UDP 10000–10200.

## Ports on the SipCord host

| Port | Purpose |
| --- | --- |
| TCP 80, 443 | Web app, API, voice signaling (HTTPS) |
| UDP+TCP 3478, UDP 49160–49200 | TURN relay for direct calls |
| UDP 50000–50200, TCP 7881 | Voice server media (app users) |
| UDP+TCP 5060 | SIP gateway (your SBC/PBX dials in here) |
| UDP 10000–10200 | SIP gateway media |

Don't expose TCP 7880, 4000, 5432 or 6379; Caddy proxies to them internally.
