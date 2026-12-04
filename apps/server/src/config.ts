function list(v: string | undefined): string[] {
  return (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

// On simple setups (e.g. a NAS) only SIPCORD_DOMAIN is given; the rest is derived from it.
const domain = (process.env.SIPCORD_DOMAIN ?? '').trim();
const fromDomain = (explicit: string | undefined, derived: string) => explicit ?? (domain ? derived : undefined);
const hasLivekitKeys = !!(process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET);

export const config = {
  port: Number(process.env.PORT ?? 4000),
  /** Address to listen on. The NAS setup uses 127.0.0.1 so only the web proxy on the same machine can reach it. */
  host: process.env.HOST ?? '0.0.0.0',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-secret-change-me',
  corsOrigins: list(fromDomain(process.env.CORS_ORIGINS, `https://${domain},file://,null`) ?? 'http://localhost:5173'),
  turnUrls: list(fromDomain(process.env.TURN_URLS, `turn:${domain}:3478?transport=udp,turn:${domain}:3478?transport=tcp`)),
  turnSecret: process.env.TURN_SECRET ?? '',
  stunUrls: list(process.env.STUN_URLS ?? 'stun:stun.l.google.com:19302'),
  /** Mesh voice channels get heavy past this size. */
  maxVoiceParticipants: Number(process.env.MAX_VOICE_PARTICIPANTS ?? 8),
  /** Set when running behind a reverse proxy (Caddy/nginx) so rate limits see real client IPs. */
  trustProxy: process.env.TRUST_PROXY === 'true',
  /** LiveKit media server for voice channels. Leave empty to use peer-to-peer voice only. */
  livekit: {
    url: (hasLivekitKeys ? fromDomain(process.env.LIVEKIT_URL, `wss://voice.${domain}`) : process.env.LIVEKIT_URL) ?? '', // wss://voice.example.com
    /** Where the server itself calls the voice server's API, if not the public address (e.g. http://127.0.0.1:7880). */
    apiUrl: process.env.LIVEKIT_API_URL ?? '',
    apiKey: process.env.LIVEKIT_API_KEY ?? '',
    apiSecret: process.env.LIVEKIT_API_SECRET ?? '',
    /** Host name people's SBC/PBX dial to reach voice channels, e.g. voice-sip.example.com */
    sipDomain: (hasLivekitKeys ? fromDomain(process.env.LIVEKIT_SIP_DOMAIN, `voice-sip.${domain}`) : process.env.LIVEKIT_SIP_DOMAIN) ?? '',
    /** Require SRTP on SIP legs into voice channels (recommended once your SBC/PBX supports it). */
    requireSrtp: process.env.LIVEKIT_SIP_REQUIRE_SRTP === 'true',
  },
  /** Email addresses of the people who run this SipCord server and may open the control panel. */
  operatorEmails: list(process.env.OPERATOR_EMAILS).map((e) => e.toLowerCase()),
  /** KLIPY API key for the GIF picker (free at partner.klipy.com). Leave empty to turn GIFs off. */
  gifApiKey: (process.env.KLIPY_API_KEY ?? '').trim(),
  rateLimitPerMinute: Number(process.env.RATE_LIMIT_PER_MINUTE ?? 300),
};

if (process.env.NODE_ENV === 'production') {
  if (config.jwtSecret === 'dev-only-secret-change-me' || config.jwtSecret.length < 32) {
    throw new Error('Set JWT_SECRET to a random string of at least 32 characters.');
  }
  if (config.turnUrls.length && config.turnSecret.length < 32) {
    throw new Error('Set TURN_SECRET to a random string of at least 32 characters.');
  }
}
