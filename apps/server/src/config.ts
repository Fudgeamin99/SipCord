function list(v: string | undefined): string[] {
  return (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-secret-change-me',
  corsOrigins: list(process.env.CORS_ORIGINS ?? 'http://localhost:5173'),
  turnUrls: list(process.env.TURN_URLS),
  turnSecret: process.env.TURN_SECRET ?? '',
  stunUrls: list(process.env.STUN_URLS ?? 'stun:stun.l.google.com:19302'),
  /** Mesh voice channels get heavy past this size. */
  maxVoiceParticipants: Number(process.env.MAX_VOICE_PARTICIPANTS ?? 8),
  /** Set when running behind a reverse proxy (Caddy/nginx) so rate limits see real client IPs. */
  trustProxy: process.env.TRUST_PROXY === 'true',
  /** LiveKit media server for voice channels. Leave empty to use peer-to-peer voice only. */
  livekit: {
    url: process.env.LIVEKIT_URL ?? '', // wss://voice.example.com
    apiKey: process.env.LIVEKIT_API_KEY ?? '',
    apiSecret: process.env.LIVEKIT_API_SECRET ?? '',
    /** Host name people's SBC/PBX dial to reach voice channels, e.g. voice-sip.example.com */
    sipDomain: process.env.LIVEKIT_SIP_DOMAIN ?? '',
    /** Require SRTP on SIP legs into voice channels (recommended once your SBC/PBX supports it). */
    requireSrtp: process.env.LIVEKIT_SIP_REQUIRE_SRTP === 'true',
  },
  /** Email addresses of the people who run this SipCord server and may open the control panel. */
  operatorEmails: list(process.env.OPERATOR_EMAILS).map((e) => e.toLowerCase()),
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
