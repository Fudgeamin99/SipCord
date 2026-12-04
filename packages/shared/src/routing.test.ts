import { describe, expect, it } from 'vitest';
import { chooseRoute } from './routing';
import { sipDomain, toSipUri } from './sipAddress';

const user = (online: boolean, sip?: string) => ({ kind: 'app-user' as const, online, publicSipUri: sip });

describe('chooseRoute', () => {
  it('prefers SIP when both sides have it', () => {
    const r = chooseRoute({ preference: 'sip-first', sipRegistered: true, target: user(true, 'sip:1@x') });
    expect(r).toMatchObject({ ok: true, route: 'sip' });
  });
  it('falls back to direct when SIP is not registered', () => {
    const r = chooseRoute({ preference: 'sip-first', sipRegistered: false, target: user(true, 'sip:1@x') });
    expect(r).toMatchObject({ ok: true, route: 'direct' });
  });
  it('falls back to direct when the other user has no SIP address', () => {
    const r = chooseRoute({ preference: 'sip-first', sipRegistered: true, target: user(true) });
    expect(r).toMatchObject({ ok: true, route: 'direct' });
  });
  it('still reaches an offline user over SIP', () => {
    const r = chooseRoute({ preference: 'sip-first', sipRegistered: true, target: user(false, 'sip:1@x') });
    expect(r).toMatchObject({ ok: true, route: 'sip' });
  });
  it('fails when nothing works', () => {
    const r = chooseRoute({ preference: 'sip-first', sipRegistered: false, target: user(false) });
    expect(r.ok).toBe(false);
  });
  it('sip-only never goes direct', () => {
    const r = chooseRoute({ preference: 'sip-only', sipRegistered: false, target: user(true) });
    expect(r.ok).toBe(false);
  });
  it('direct-only ignores SIP', () => {
    const r = chooseRoute({ preference: 'direct-only', sipRegistered: true, target: user(true, 'sip:1@x') });
    expect(r).toMatchObject({ ok: true, route: 'direct' });
  });
  it('external addresses need a registered SIP account', () => {
    expect(chooseRoute({ preference: 'sip-first', sipRegistered: true, target: { kind: 'sip-address' } }))
      .toMatchObject({ ok: true, route: 'sip' });
    expect(chooseRoute({ preference: 'sip-first', sipRegistered: false, target: { kind: 'sip-address' } }).ok).toBe(false);
    expect(chooseRoute({ preference: 'direct-only', sipRegistered: true, target: { kind: 'sip-address' } }).ok).toBe(false);
  });
});

describe('toSipUri', () => {
  it('handles extensions, numbers and addresses', () => {
    expect(toSipUri('1001', 'pbx.example.com')).toBe('sip:1001@pbx.example.com');
    expect(toSipUri('+1 (555) 010-2000', 'pbx.example.com')).toBe('sip:+15550102000@pbx.example.com');
    expect(toSipUri('alice@other.net', 'pbx.example.com')).toBe('sip:alice@other.net');
    expect(toSipUri('sip:bob@host', 'pbx.example.com')).toBe('sip:bob@host');
  });
  it('rejects junk', () => {
    expect(() => toSipUri('', 'x')).toThrow();
    expect(() => toSipUri('hello world!', 'x')).toThrow();
  });
  it('reads the domain', () => {
    expect(sipDomain('sip:1042@pbx.example.com:5060')).toBe('pbx.example.com');
  });
});
