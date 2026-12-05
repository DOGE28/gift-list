import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import path from 'node:path';
import fs from 'node:fs';
import { port, trustProxy, webDist as configWebDist } from './config.js';
import { handle } from './util.js';
import { requireAuth } from './middleware/auth.js';

import authRoutes from './routes/auth.js';
import individualRoutes from './routes/individuals.js';
import eventRoutes from './routes/events.js';
import { eventItemsRouter, itemRouter } from './routes/items.js';
import guestRoutes from './routes/guest.js';

const app = express();

// Trust the first proxy hop when running behind a reverse proxy (e.g. nginx)
// so rate limiting and req.ip/protocol reflect the real client. Left disabled
// by default (TRUST_PROXY unset) since the app is normally exposed directly.
app.set('trust proxy', trustProxy ? 1 : false);

// --- Security middleware ---
// Helmet security headers.
// - Content-Security-Policy: the SPA loads only same-origin scripts/styles
//   (Vite emits external assets; React inline styles go through the CSSOM,
//   which CSP does not govern), so a strict 'self' policy is safe. Scraped
//   product images are https URLs, so img-src allows https:/data:.
// - Strict-Transport-Security: only honoured by browsers over HTTPS, so it is
//   inert on the default http://localhost dev server and protective in prod.
// - Cross-Origin-Opener-Policy / Cross-Origin-Resource-Policy: rely on
//   Helmet's same-origin defaults (the app is standalone and same-origin).
//
// NOTE on upgrade-insecure-requests: Helmet merges its own defaults with
// whatever `directives` we pass, and one of those defaults is
// `upgrade-insecure-requests` — so it is emitted even though we never ask for
// it. That directive tells the browser to rewrite every subresource URL to
// https://. This app is served over plain HTTP with no TLS listener
// (see docker-compose.yml, port 8585), so the rewrite makes the browser drop
// the JS/CSS bundles and the SPA mounts nothing: a blank white page. The first
// document response is unaffected (the header is not known yet), which is why
// curl and server-side tests look fine while a real browser shows a blank page.
// Setting the directive to null removes it from Helmet's merged defaults; the
// remaining defaults (notably `script-src-attr 'none'`) are preserved. If this
// is ever placed behind a TLS-terminating reverse proxy, re-enable it here.
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'https:'],
      fontSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"],
      upgradeInsecureRequests: null,
    },
  },
  strictTransportSecurity: {
    maxAge: 15552000, // 180 days
    includeSubDomains: false,
  },
}));
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());

// --- Rate limiting ---
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
});

// --- Health check ---
// Registered before the rate limiters so container/orchestrator health probes
// are never throttled (a throttled probe could trigger a false restart).
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

// Apply API rate limit to all /api routes
app.use('/api', apiLimiter);
// Stricter rate limit on auth routes
app.use('/api/auth', authLimiter);

// --- API routes ---
app.use('/api/auth', authRoutes);
app.use('/api/individuals', individualRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/events', eventItemsRouter);
app.use('/api/items', itemRouter);
app.use('/api/g', guestRoutes);

// --- Static web assets ---
// Resolve the web dist directory
let webDist = configWebDist;
if (!webDist || !fs.existsSync(webDist)) {
  // Fallback: check for public/ in the project root
  const publicDir = path.resolve(path.dirname(process.cwd()), 'public');
  if (fs.existsSync(publicDir)) {
    webDist = publicDir;
  } else {
    webDist = path.resolve(process.cwd(), '../web/dist');
  }
}

app.use(express.static(webDist));

// --- 404 for unknown API routes ---
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// --- SPA catch-all (Express 5: no wildcard routes, use final middleware) ---
app.use((req, res) => {
  const indexPath = path.join(webDist, 'index.html');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
  } else {
    res.status(404).json({ error: 'Web assets not found. Run the web build first.' });
  }
});

// Guest tokens are bearer credentials carried in the URL path, so they must
// never reach the logs verbatim.
function loggableUrl(url) {
  return url.replace(/^(\/api\/g\/)[^/?]+/, '$1[redacted]');
}

// --- Error handler ---
app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500;
  // Intentional 4xx (validation, auth, ownership, not-found) are normal
  // traffic, not faults. Log them as a single concise line without a stack
  // trace so real server errors stay findable and unauthenticated probes
  // cannot flood the logs with tracebacks.
  if (status >= 400 && status < 500) {
    console.warn(
      `${req.method} ${loggableUrl(req.originalUrl)} -> ${status} ${err.message || ''}`.trimEnd()
    );
  } else {
    console.error(err);
  }
  if (res.headersSent) {
    return next(err);
  }
  // Never leak internal error details to clients on 5xx responses; 4xx
  // messages are intentional (validation/ownership) and safe to surface.
  const message = status >= 500
    ? 'Internal Server Error'
    : (err.message || 'Request failed');
  res.status(status).json({ error: message });
});

// --- Start server ---
// port is already imported from config.js
app.listen(port, () => {
  console.log(`Gift List server listening on port ${port}`);
  console.log(`Web assets: ${webDist}`);
});
