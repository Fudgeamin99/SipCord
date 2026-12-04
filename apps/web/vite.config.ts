import { defineConfig, type Plugin } from 'vite';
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

// base './' so the build also loads from file:// inside the desktop app
export default defineConfig({ plugins: [react(), csp()], base: './', server: { port: 5173 } });
