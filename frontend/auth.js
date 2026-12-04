'use strict';

/**
 * auth.js — เข้าสู่ระบบด้วย Microsoft Entra ID (OpenID Connect, Authorization Code + PKCE) — ARB ACR-001
 *
 * ไม่ใช้ library เพิ่ม: ใช้ crypto / fetch ของ Node (>= 18)
 *
 *   GET /auth/login       → ส่งไปหน้า sign-in ของ Entra ID
 *   GET /auth/callback    → รับ code แลก id_token ตรวจลายเซ็น (JWKS) + iss/aud/exp/nonce/tid แล้วออก session cookie
 *   GET /auth/logout      → ลบ session แล้ว sign-out ที่ Entra ID
 *   GET /auth/signed-out  → หน้าหลัง sign-out (ไม่ต้องเข้าสู่ระบบ)
 *   GET /auth/me          → ข้อมูลผู้ใช้ + role ให้หน้าเว็บแสดงชื่อ/ซ่อนปุ่ม
 *
 * session เก็บใน cookie ที่เซ็นด้วย SESSION_SECRET (HttpOnly, Secure, SameSite=Lax) — ไม่เก็บ access token ของผู้ใช้
 * สิทธิ์จริงตรวจที่ backend จาก role ใน id_token (App roles ของ Enterprise Application) — ดู backend/src/auth.js
 */

const crypto = require('crypto');

const SESSION_COOKIE = 'aw_session';
// cookie ของการ sign-in ที่ค้างอยู่ — ตั้งชื่อตาม state เพื่อให้เปิดหลายแท็บพร้อมกันแล้ว sign-in ได้ทุกแท็บ
const TX_COOKIE_PREFIX = 'aw_oidc_';
const txCookieName = (state) => `${TX_COOKIE_PREFIX}${String(state).slice(0, 16).replace(/[^A-Za-z0-9_-]/g, '')}`;
const TX_TTL_MS = 10 * 60 * 1000;
const CLOCK_SKEW_SEC = 120;
const DISCOVERY_TTL_MS = 24 * 60 * 60 * 1000;
const JWKS_MIN_REFRESH_MS = 5 * 60 * 1000;

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const randomToken = (bytes = 32) => b64url(crypto.randomBytes(bytes));

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** returnTo ต้องเป็น path ภายในแอปเท่านั้น (กัน open redirect) */
function safeReturnTo(raw) {
  const s = String(raw || '/');
  if (!s.startsWith('/') || s.startsWith('//') || s.includes('\\') || /[\r\n]/.test(s)) return '/';
  return s;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * @param {object} opts
 * @param {string} opts.tenantId
 * @param {string} opts.clientId
 * @param {string} opts.clientSecret
 * @param {string} opts.publicBaseUrl   - URL ที่ผู้ใช้เปิด เช่น https://autoweight.example.com (ไม่มี / ท้าย)
 * @param {string} opts.sessionSecret   - ≥ 32 ตัวอักษร
 * @param {number} opts.sessionTtlHours
 * @param {string} opts.authorityHost   - ค่าเริ่มต้น https://login.microsoftonline.com
 * @param {(msg: string) => void} opts.log
 * @param {(msg: string) => void} opts.logErr
 */
function createEntraAuth(opts) {
  const base = new URL(opts.publicBaseUrl);
  const secureCookies = base.protocol === 'https:';
  const cookiePath = base.pathname.endsWith('/') ? base.pathname : `${base.pathname}/`;
  const publicBase = opts.publicBaseUrl.replace(/\/$/, '');
  const redirectUri = `${publicBase}/auth/callback`;
  const signedOutUri = `${publicBase}/auth/signed-out`;
  const sessionTtlMs = Math.max(1, opts.sessionTtlHours) * 60 * 60 * 1000;
  const discoveryUrl = `${opts.authorityHost.replace(/\/$/, '')}/${encodeURIComponent(opts.tenantId)}/v2.0/.well-known/openid-configuration`;

  // ---------------------------------------------------------------- signed cookies
  const mac = (data) => crypto.createHmac('sha256', opts.sessionSecret).update(data).digest('base64url');

  function seal(obj) {
    const body = b64url(JSON.stringify(obj));
    return `${body}.${mac(body)}`;
  }

  function unseal(value) {
    if (!value || typeof value !== 'string') return null;
    const i = value.lastIndexOf('.');
    if (i <= 0) return null;
    const body = value.slice(0, i);
    const sig = Buffer.from(value.slice(i + 1));
    const expected = Buffer.from(mac(body));
    if (sig.length !== expected.length || !crypto.timingSafeEqual(sig, expected)) return null;
    try {
      const obj = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      if (!obj || typeof obj.exp !== 'number' || obj.exp < Date.now()) return null;
      return obj;
    } catch {
      return null;
    }
  }

  function cookie(name, value, maxAgeMs) {
    const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${cookiePath}`, 'HttpOnly', 'SameSite=Lax'];
    if (secureCookies) parts.push('Secure');
    parts.push(maxAgeMs > 0 ? `Max-Age=${Math.floor(maxAgeMs / 1000)}` : 'Max-Age=0');
    return parts.join('; ');
  }

  // ---------------------------------------------------------------- OIDC metadata + keys
  let discovery = null;
  let discoveryAt = 0;
  let jwks = new Map();
  let jwksAt = 0;

  async function getJson(url, init) {
    const res = await fetch(url, Object.assign({ signal: AbortSignal.timeout(10000) }, init || {}));
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ไม่ใช่ JSON */ }
    if (!res.ok) {
      const detail = json && (json.error_description || json.error) ? `${json.error}: ${json.error_description || ''}` : text.slice(0, 200);
      throw new Error(`HTTP ${res.status} จาก ${new URL(url).host} — ${detail}`);
    }
    if (!json) throw new Error(`คำตอบจาก ${new URL(url).host} ไม่ใช่ JSON`);
    return json;
  }

  async function getDiscovery() {
    if (discovery && Date.now() - discoveryAt < DISCOVERY_TTL_MS) return discovery;
    const d = await getJson(discoveryUrl);
    for (const k of ['issuer', 'authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
      if (!d[k]) throw new Error(`OpenID configuration ไม่มี ${k}`);
    }
    d.issuer = d.issuer.replace('{tenantid}', opts.tenantId);
    discovery = d;
    discoveryAt = Date.now();
    return d;
  }

  async function getKey(kid) {
    if (!jwks.has(kid) && Date.now() - jwksAt > JWKS_MIN_REFRESH_MS) {
      const d = await getDiscovery();
      const set = await getJson(d.jwks_uri);
      const next = new Map();
      for (const jwk of set.keys || []) {
        if (jwk.kty !== 'RSA' || !jwk.kid) continue;
        try {
          next.set(jwk.kid, crypto.createPublicKey({ key: { kty: jwk.kty, n: jwk.n, e: jwk.e }, format: 'jwk' }));
        } catch { /* ข้าม key ที่อ่านไม่ได้ */ }
      }
      jwks = next;
      jwksAt = Date.now();
    }
    return jwks.get(kid) || null;
  }

  /** ตรวจ id_token: ลายเซ็น RS256 + iss + aud + exp/nbf + nonce + tid */
  async function verifyIdToken(idToken, nonce) {
    const parts = String(idToken || '').split('.');
    if (parts.length !== 3) throw new Error('id_token รูปแบบไม่ถูกต้อง');
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (header.alg !== 'RS256' || !header.kid) throw new Error(`id_token alg ไม่รองรับ (${header.alg})`);
    const key = await getKey(header.kid);
    if (!key) throw new Error('ไม่พบ key ที่ใช้เซ็น id_token');
    const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
    if (!ok) throw new Error('ลายเซ็น id_token ไม่ถูกต้อง');

    const c = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const d = await getDiscovery();
    const now = Math.floor(Date.now() / 1000);
    const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (c.iss !== d.issuer) throw new Error('id_token issuer ไม่ตรง');
    if (!aud.includes(opts.clientId)) throw new Error('id_token audience ไม่ตรง');
    if (typeof c.exp !== 'number' || c.exp + CLOCK_SKEW_SEC < now) throw new Error('id_token หมดอายุ');
    if (typeof c.nbf === 'number' && c.nbf - CLOCK_SKEW_SEC > now) throw new Error('id_token ยังไม่ถึงเวลาใช้');
    if (!nonce || c.nonce !== nonce) throw new Error('id_token nonce ไม่ตรง');
    if (c.tid && /^[0-9a-f-]{36}$/i.test(opts.tenantId) && c.tid.toLowerCase() !== opts.tenantId.toLowerCase()) {
      throw new Error('id_token มาจาก tenant อื่น');
    }
    return c;
  }

  // ---------------------------------------------------------------- session
  function readSession(req) {
    const s = unseal(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    return s && s.user ? s.user : null;
  }

  function sendHtml(res, status, title, body) {
    res.status(status).set('content-type', 'text/html; charset=utf-8').set('cache-control', 'no-store').send(
      `<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>body{font-family:system-ui,'Segoe UI',sans-serif;max-width:520px;margin:12vh auto;padding:0 20px;color:#1f2937}
h1{font-size:20px}a.btn{display:inline-block;margin-top:12px;padding:8px 16px;border-radius:6px;background:#1d4ed8;color:#fff;text-decoration:none}</style></head>
<body><h1>${escapeHtml(title)}</h1>${body}</body></html>`
    );
  }

  // ---------------------------------------------------------------- routes
  function mount(app) {
    app.get('/auth/login', async (req, res) => {
      try {
        const d = await getDiscovery();
        const verifier = randomToken(48);
        const tx = {
          state: randomToken(),
          nonce: randomToken(),
          verifier,
          returnTo: safeReturnTo(req.query.returnTo),
          exp: Date.now() + TX_TTL_MS,
        };
        const url = new URL(d.authorization_endpoint);
        url.search = new URLSearchParams({
          client_id: opts.clientId,
          response_type: 'code',
          redirect_uri: redirectUri,
          response_mode: 'query',
          scope: 'openid profile email',
          state: tx.state,
          nonce: tx.nonce,
          code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()),
          code_challenge_method: 'S256',
        }).toString();
        res.set('set-cookie', cookie(txCookieName(tx.state), seal(tx), TX_TTL_MS));
        res.set('cache-control', 'no-store');
        res.redirect(302, url.toString());
      } catch (err) {
        opts.logErr(`auth/login: ${err.message}`);
        sendHtml(res, 503, 'เข้าสู่ระบบไม่ได้ชั่วคราว', `<p>ติดต่อ Microsoft Entra ID ไม่ได้ ลองใหม่อีกครั้ง หรือแจ้งผู้ดูแลระบบ</p><a class="btn" href="${escapeHtml(`${publicBase}/auth/login`)}">ลองใหม่</a>`);
      }
    });

    app.get('/auth/callback', async (req, res) => {
      const state = typeof req.query.state === 'string' ? req.query.state : '';
      const tx = state ? unseal(parseCookies(req.headers.cookie)[txCookieName(state)]) : null;
      const clearTx = cookie(txCookieName(state || 'none'), '', 0);
      const retry = `<a class="btn" href="${escapeHtml(`${publicBase}/auth/login`)}">เข้าสู่ระบบอีกครั้ง</a>`;
      if (req.query.error) {
        opts.logErr(`auth/callback: Entra ID error ${req.query.error}: ${req.query.error_description || ''}`);
        res.set('set-cookie', clearTx);
        return sendHtml(res, 401, 'เข้าสู่ระบบไม่สำเร็จ', `<p>${escapeHtml(req.query.error_description || req.query.error)}</p>${retry}`);
      }
      if (!tx || state !== tx.state || typeof req.query.code !== 'string' || !req.query.code) {
        res.set('set-cookie', clearTx);
        return sendHtml(res, 400, 'เข้าสู่ระบบไม่สำเร็จ', `<p>คำขอหมดอายุหรือไม่ถูกต้อง</p>${retry}`);
      }
      try {
        const d = await getDiscovery();
        const token = await getJson(d.token_endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: opts.clientId,
            client_secret: opts.clientSecret,
            grant_type: 'authorization_code',
            code: req.query.code,
            redirect_uri: redirectUri,
            code_verifier: tx.verifier,
            scope: 'openid profile email',
          }).toString(),
        });
        const claims = await verifyIdToken(token.id_token, tx.nonce);
        const user = {
          sub: claims.oid || claims.sub,
          name: claims.name || '',
          upn: claims.preferred_username || claims.upn || claims.email || '',
          roles: Array.isArray(claims.roles) ? claims.roles.map(String) : [],
        };
        const session = seal({ user, iat: Date.now(), exp: Date.now() + sessionTtlMs });
        res.set('set-cookie', [clearTx, cookie(SESSION_COOKIE, session, sessionTtlMs)]);
        opts.log(`auth: sign-in ${user.upn || user.sub} roles=[${user.roles.join(',')}]`);
        res.set('cache-control', 'no-store');
        return res.redirect(302, `${publicBase}${tx.returnTo}`);
      } catch (err) {
        opts.logErr(`auth/callback: ${err.message}`);
        res.set('set-cookie', clearTx);
        return sendHtml(res, 401, 'เข้าสู่ระบบไม่สำเร็จ', `<p>ตรวจสอบตัวตนไม่ผ่าน ลองใหม่อีกครั้ง หรือแจ้งผู้ดูแลระบบ</p>${retry}`);
      }
    });

    app.get('/auth/logout', async (req, res) => {
      const user = readSession(req);
      if (user) opts.log(`auth: sign-out ${user.upn || user.sub}`);
      res.set('set-cookie', cookie(SESSION_COOKIE, '', 0));
      res.set('cache-control', 'no-store');
      try {
        const d = await getDiscovery();
        if (d.end_session_endpoint) {
          const url = new URL(d.end_session_endpoint);
          url.searchParams.set('post_logout_redirect_uri', signedOutUri);
          return res.redirect(302, url.toString());
        }
      } catch (err) {
        opts.logErr(`auth/logout: ${err.message}`);
      }
      return res.redirect(302, signedOutUri);
    });

    app.get('/auth/signed-out', (_req, res) => {
      sendHtml(res, 200, 'ออกจากระบบแล้ว', `<p>Auto Weight — ออกจากระบบเรียบร้อย</p><a class="btn" href="${escapeHtml(`${publicBase}/auth/login`)}">เข้าสู่ระบบ</a>`);
    });

    app.get('/auth/me', (req, res) => {
      const user = readSession(req);
      res.set('cache-control', 'no-store');
      if (!user) return res.status(401).json({ mode: 'entra', error: 'ต้องเข้าสู่ระบบ' });
      return res.json({ mode: 'entra', user: { name: user.name, upn: user.upn }, roles: user.roles });
    });
  }

  /**
   * ทุกคำขอ (ยกเว้น /auth/* และ /healthz) ต้องมี session
   * หน้าเว็บ → ส่งไป sign-in แล้วกลับมาหน้าเดิม · /api และไฟล์อื่น → 401
   */
  function gate(req, res, next) {
    if (req.path.startsWith('/auth/') || req.path === '/healthz') return next();
    const user = readSession(req);
    if (user) {
      req.user = user;
      return next();
    }
    const wantsPage = req.method === 'GET' && !req.path.startsWith('/api/') && (req.path === '/' || req.path.endsWith('.html') || !/\.[a-z0-9]+$/i.test(req.path));
    if (wantsPage) {
      const returnTo = safeReturnTo(req.originalUrl);
      return res.redirect(302, `${publicBase}/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
    }
    return res.status(401).json({ error: 'ต้องเข้าสู่ระบบ (session หมดอายุ — รีเฟรชหน้าเว็บ)' });
  }

  return { mount, gate, readSession, verifyIdToken, discoveryUrl, redirectUri, signedOutUri };
}

module.exports = { createEntraAuth, safeReturnTo, parseCookies };
