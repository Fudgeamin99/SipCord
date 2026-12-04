/**
 * Turns what a user types in the dialer into a SIP URI.
 *   "1001"                -> sip:1001@<domain>
 *   "+1 (555) 010-2000"   -> sip:+15550102000@<domain>
 *   "alice@pbx.example"   -> sip:alice@pbx.example
 *   "sip:bob@host;transport=ws" -> unchanged
 */
export function toSipUri(input: string, defaultDomain: string): string {
  const raw = input.trim();
  if (!raw) throw new Error('Enter a number or SIP address.');
  if (/^sips?:/i.test(raw)) return raw;
  if (raw.includes('@')) return `sip:${raw}`;
  let user: string;
  if (/^\+?[0-9*#\s().-]+$/.test(raw)) {
    user = raw.replace(/[\s().-]/g, ''); // phone number or extension
  } else if (/^[a-z0-9_.~-]+$/i.test(raw)) {
    user = raw; // SIP username
  } else {
    throw new Error('That does not look like a number or SIP address.');
  }
  if (!defaultDomain) throw new Error('Set your SIP domain in settings first.');
  return `sip:${user}@${defaultDomain}`;
}

/** Extracts the domain from a SIP URI such as sip:1042@pbx.example.com:5060 */
export function sipDomain(uri: string): string {
  const m = /^sips?:[^@]+@([^;:>]+)/i.exec(uri.trim());
  if (!m) throw new Error('A SIP address looks like sip:user@domain.');
  return m[1];
}

export function isLikelySipAddress(input: string): boolean {
  const v = input.trim();
  return /^sips?:/i.test(v) || v.includes('@') || /^\+?[0-9][0-9\s().-]*$/.test(v);
}
