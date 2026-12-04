/**
 * Encrypts secrets (the SIP password) at rest in the browser.
 *
 * An AES-GCM key is generated once and stored in IndexedDB as a NON-EXTRACTABLE
 * CryptoKey: page scripts can use it to encrypt and decrypt, but cannot read the
 * key bytes out, so a copied localStorage dump is useless on its own.
 * In the desktop app, Electron's OS-backed safeStorage is used instead when available.
 */
const DB = 'sipcord-vault';
const STORE = 'keys';
const KEY_ID = 'aes-gcm-v1';

interface DesktopBridge {
  encrypt(plain: string): Promise<string>;
  decrypt(cipher: string): Promise<string>;
}
const desktop = (): DesktopBridge | undefined => (window as any).sipcord?.vault;

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getKey(): Promise<CryptoKey> {
  const db = await idb();
  const existing = await new Promise<CryptoKey | undefined>((resolve, reject) => {
    const r = db.transaction(STORE).objectStore(STORE).get(KEY_ID);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  if (existing) return existing;
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(key, KEY_ID);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return key;
}

const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function encryptSecret(plain: string): Promise<string> {
  if (!plain) return '';
  const d = desktop();
  if (d) return 'os:' + (await d.encrypt(plain));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await getKey(), new TextEncoder().encode(plain));
  return `v1:${b64(iv)}:${b64(ct)}`;
}

export async function decryptSecret(stored: string): Promise<string> {
  if (!stored) return '';
  try {
    if (stored.startsWith('os:')) return (await desktop()?.decrypt(stored.slice(3))) ?? '';
    const [v, iv, ct] = stored.split(':');
    if (v !== 'v1') return '';
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await getKey(), unb64(ct));
    return new TextDecoder().decode(pt);
  } catch {
    return ''; // key was cleared or data tampered with: ask the user to re-enter it
  }
}
