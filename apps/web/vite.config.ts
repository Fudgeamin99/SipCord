import { defineConfig, type Plugin } from 'vite';
import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';

// Strict Content-Security-Policy for production builds (web and desktop).
// Dev mode is left alone because Vite's hot reload needs inline scripts.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  "connect-src 'self' https: wss: http://localhost:* ws://localhost:*",
  "media-src 'self' blob: mediastream:",
  "img-src 'self' data:",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const csp = (): Plugin => ({
  name: 'sipcord-csp',
  apply: 'build',
  transformIndexHtml: (html) =>
    html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
});

// Each build gets a unique id. The web app compares it with /version.json on the
// server to notice when a newer version has been deployed.
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const BUILD = { version: pkg.version as string, build: `${pkg.version}+${Date.now().toString(36)}` };

const versionFile = (): Plugin => ({
  name: 'sipcord-version',
  apply: 'build',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify(BUILD) });
  },
});

// base './' so the build also loads from file:// inside the desktop app
export default defineConfig({
  plugins: [react(), csp(), versionFile()],
  base: './',
  server: { port: 5173 },
  define: { __APP_VERSION__: JSON.stringify(BUILD.version), __APP_BUILD__: JSON.stringify(BUILD.build) },
});
