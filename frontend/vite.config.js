import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const certDir = path.resolve(__dirname, '.certs');
const keyFile = path.join(certDir, 'localhost-key.pem');
const certFile = path.join(certDir, 'localhost.pem');
const localHttps = fs.existsSync(keyFile) && fs.existsSync(certFile)
    ? { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) }
    : undefined;

/**
 * Standalone SPA frontend.
 *
 * Laravel stays the API only; this app owns the whole UI. Both the dev
 * server (`npm run dev`, port 5173) and the production preview
 * (`npx vite preview`, port 4173) proxy `/api` to the Laravel backend so
 * the browser sees a single origin (cookies + CSRF work without any CORS
 * configuration).
 *
 * Backend target is configurable:
 *   VITE_API_PROXY=http://127.0.0.1:8000   (php artisan serve — default)
 *
 * Asset base:
 *   Local builds use '/' so `npx vite preview` serves the app at the root
 *   (http://localhost:4173). The Docker production build needs the assets
 *   under /app/ (nginx serves /app/assets inside the container) — it runs
 *   `npm run build:spa`, which passes --base=/app/ on top of this config.
 */
export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, process.cwd(), '');
    const target = env.VITE_API_PROXY || 'http://127.0.0.1:8000';

    // Shared by the dev server and the preview server.
    const proxy = {
        '/api': {
            target,
            changeOrigin: true,
            ...(localHttps
                ? {
                    configure: (proxyServer) => {
                        proxyServer.on('proxyRes', (proxyRes) => {
                            // Mirror production HTTPS behavior (Render/nginx):
                            // enforce HSTS and Secure flag on proxied cookies.
                            proxyRes.headers['strict-transport-security'] = 'max-age=31536000; includeSubDomains';
                            const setCookie = proxyRes.headers['set-cookie'];
                            if (Array.isArray(setCookie)) {
                                proxyRes.headers['set-cookie'] = setCookie.map((cookie) =>
                                    /;\s*secure\b/i.test(cookie) ? cookie : `${cookie}; Secure`
                                );
                            }
                        });
                    },
                }
                : {}),
        },
    };

    // Security hardening (OWASP ZAP): parehong headers ng production nginx
    // (backend/docker/nginx/security-headers.conf) para ang local
    // `npx vite preview` scan ay tumugma sa production behavior.
    // Preview LANG — ang `npm run dev` ay gumagamit ng inline HMR scripts na
    // haharangin ng CSP na ito.
    // script-src hashes = inline anti-flash theme script sa index.html (LF at
    // CRLF). Kapag binago ang script na iyon, i-recompute ang sha256 at
    // i-update dito AT sa security-headers.conf.
    const securityHeaders = {
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
        'Cross-Origin-Opener-Policy': 'same-origin',
        ...(localHttps ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
        'Content-Security-Policy': [
            "default-src 'self'",
            "script-src 'self' 'sha256-jnrOWuPdLXMKz6tX7qt0wKoV2a3HSdBhleAJ5ecFQj0=' 'sha256-/AwsBS863PdoqDxZYF2wqFjxr6hb0YxNvdJwW/RdwnU='",
            "style-src 'self'",
            "font-src 'self' data:",
            "img-src 'self' data: blob:",
            "connect-src 'self'",
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
            "frame-ancestors 'none'",
        ].join('; '),
    };

    // Ensure preview responses (including 404s like /favicon.ico and 304s)
    // always carry CSP, HSTS, and all security headers — matching nginx's
    // `add_header ... always;` behavior in production.
    const previewSecurityHeadersPlugin = {
        name: 'preview-security-headers',
        configurePreviewServer(server) {
            server.middlewares.use((req, res, next) => {
                if (!req.url || !req.url.startsWith('/api')) {
                    for (const [header, value] of Object.entries(securityHeaders)) {
                        if (!res.hasHeader(header)) {
                            res.setHeader(header, value);
                        }
                    }
                }
                next();
            });
        },
    };

    return {
        plugins: [react(), previewSecurityHeadersPlugin],
        base: '/',
        server: {
            host: 'localhost',
            port: 5173,
            strictPort: true,
            ...(localHttps ? { https: localHttps, hmr: { protocol: 'wss', host: 'localhost', port: 5173 } } : {}),
            proxy,
        },
        // Serves the production build (dist/) without Apache or nginx —
        // the carelink-style local flow:
        //   cd frontend && npm run build && npx vite preview
        // Same /api proxy as the dev server, so login + CSRF just work.
        preview: {
            port: 4173,
            strictPort: true,
            ...(localHttps ? { https: localHttps } : {}),
            // Default ng vite preview ay `Access-Control-Allow-Origin: *`
            // (ZAP 10098 Cross-Domain Misconfiguration) — kasama pa ang
            // proxied /api responses. Same-origin ang SPA kaya hindi kailangan.
            cors: false,
            headers: securityHeaders,
            proxy,
        },
    };
});
