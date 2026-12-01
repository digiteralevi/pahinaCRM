// Pahina Lock Kit — shared helpers (license check, client passes, watermark).
// Files that start with "_" in /api are helpers, not public endpoints.
//
// Env (Vercel → Project → Settings → Environment Variables):
//   PAHINA_LOCK_SECRET  same value in every Pahina app (client passes made in one app open in another)
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const WORKER = 'https://funnelcraft-license.marianolevi25.workers.dev';
const CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, '_core', 'lock.json'), 'utf8'));
const OK_TTL = 10 * 60 * 1000;
const BAD_TTL = 60 * 1000;
const seen = new Map();

function secret(tag) {
  const s = process.env.PAHINA_LOCK_SECRET || '';
  if (!s) return null;
  return crypto.createHash('sha256').update(tag + ':' + s).digest();
}
const b64u = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

function seal(tag, obj) {
  const k = secret(tag); if (!k) return '';
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return b64u(Buffer.concat([iv, c.getAuthTag(), ct]));
}
function open(tag, code) {
  const k = secret(tag); if (!k) return null;
  try {
    const raw = unb64u(code);
    if (raw.length < 29) return null;
    const d = crypto.createDecipheriv('aes-256-gcm', k, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'));
  } catch (e) { return null; }
}

/** Is this key allowed in this app? (CONFIG.allow is a regex; empty = any valid key) */
function allowed(key) {
  if (!CONFIG.allow) return true;
  return new RegExp(CONFIG.allow, 'i').test(key);
}

async function verify(key) {
  const now = Date.now();
  // Owner keys (Levi's own) are listed in lock.json as sha256 hashes, never in plain text.
  if ((CONFIG.owners || []).length && CONFIG.owners.includes(crypto.createHash('sha256').update(key).digest('hex'))) return { valid: true, owner: true, at: now };
  const c = seen.get(key);
  if (c && now - c.at < (c.valid ? OK_TTL : BAD_TTL)) return c;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 7000);
  try {
    const r = await fetch(WORKER + '?key=' + encodeURIComponent(key), { signal: ctl.signal });
    if (!r.ok && r.status >= 500) return { error: true };
    const d = await r.json();
    const out = { valid: !!(d && d.valid), reason: (d && d.reason) || '', at: now };
    seen.set(key, out);
    if (seen.size > 2000) seen.clear();
    return out;
  } catch (e) {
    return { error: true };
  } finally { clearTimeout(t); }
}

/** Workspace link (team members and clients of Supabase-based apps): the link's database must have this app installed.
 *  The install SQL is only given out by licensed apps, so a copied app cannot get a working database. */
const wsSeen = new Map();
async function verifyWorkspace(w) {
  const ws = CONFIG.workspace; if (!ws || !ws.probe) return { valid: false, reason: 'no_workspace' };
  let cfg; try { cfg = JSON.parse(Buffer.from(String(w).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); } catch (e) { return { valid: false, reason: 'invalid_link' }; }
  if (cfg && cfg.supabase) cfg = cfg.supabase;
  const url = String((cfg && cfg.url) || '').replace(/\/+$/, ''), anon = String((cfg && (cfg.anonKey || cfg.key)) || '');
  if (!/^https:\/\/[a-z0-9]{10,40}\.supabase\.co$/i.test(url) || !anon || anon.length > 1000) return { valid: false, reason: 'invalid_link' };
  const now = Date.now(), c = wsSeen.get(url);
  if (c && now - c.at < (c.valid ? OK_TTL : BAD_TTL)) return c;
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 7000);
  try {
    let ok = false;
    for (const table of [].concat(ws.probe)) {
      const h = { apikey: anon, Authorization: 'Bearer ' + anon, 'Content-Type': 'application/json' };
      const r = /^rpc:/.test(table)
        ? await fetch(url + '/rest/v1/rpc/' + table.slice(4), { method: 'POST', headers: h, body: '{}', signal: ctl.signal })
        : await fetch(url + '/rest/v1/' + table + '?select=*&limit=0', { headers: h, signal: ctl.signal });
      if (r.status >= 500) return { error: true };
      if (r.ok) { ok = true; break; }
    }
    const out = { valid: ok, reason: ok ? '' : 'not_installed', at: now, id: url.replace(/^https:\/\/|\.supabase\.co$/g, '') };
    wsSeen.set(url, out); if (wsSeen.size > 2000) wsSeen.clear();
    return out;
  } catch (e) { return { error: true }; } finally { clearTimeout(t); }
}

/** Client pass: lets a buyer's client open the app without seeing the buyer's key. Stops working if the key is revoked. */
function makePass(key, label) { const p = seal('pahina-pass-v1', { k: key, l: String(label || '').slice(0, 60), t: Date.now() }); return p ? 'p1' + p : ''; }
function readPass(pass) {
  pass = String(pass || '').trim();
  if (pass.slice(0, 2) !== 'p1') return null;
  const j = open('pahina-pass-v1', pass.slice(2));
  return j && j.k ? { key: j.k, label: j.l || '', at: j.t } : null;
}

/** Watermark: the buyer's key, encrypted, placed in 3 spots of the delivered app. */
function stamp(html, key, via) {
  const code = seal('pahina-wm-v1', { k: key, v: via || 'key', t: Date.now() });
  if (!code) return html;
  const c = 'r2' + code;
  return html
    .replace(/<html\b/i, '<html data-rev="' + c + '"')
    .replace(/<style>/i, '<style>:root{--pc-build-seed:"' + c + '"}')
    .replace(/<script>/i, '<script>var PAHINA_ASSET_REV="' + c + '";');
}
function readStamp(code) { code = String(code || '').trim(); return code.slice(0, 2) === 'r2' ? open('pahina-wm-v1', code.slice(2)) : null; }

function send(req, res, status, type, body, cache) {
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', cache || 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Accept-Encoding');
  const raw = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  if (raw.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    res.setHeader('Content-Encoding', 'gzip');
    return res.end(require('zlib').gzipSync(raw, { level: 6 }));
  }
  return res.end(raw);
}
const json = (req, res, status, obj) => send(req, res, status, 'application/json; charset=utf-8', JSON.stringify(obj));

module.exports = { CONFIG, verify, verifyWorkspace, allowed, makePass, readPass, stamp, readStamp, send, json };
