'use strict';
const express = require('express');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const {
  S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand, ListObjectsV2Command,
} = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const env = process.env;
const ENABLED_LEVELS = ['University']; // add 'PLE', 'UCE', 'UACE' here when you open other levels
const FACULTIES = ['Science', 'Engineering', 'Education', 'Business and Economics', 'Arts and Social Sciences', 'Law', 'Health Sciences', 'Other'];
const MAX_SIZE = 20 * 1024 * 1024;
const MAX_PENDING = Number(env.MAX_PENDING) || 300;

const REQUIRED = ['DATABASE_URL', 'SESSION_SECRET', 'ADMIN_USERNAME', 'ADMIN_PASSWORD', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'];
const missing = REQUIRED.filter((k) => !env[k]);
const BUCKET = env.R2_BUCKET;

/* ---------- Services ---------- */
const pool = missing.length ? null : new Pool({ connectionString: env.DATABASE_URL, max: 3, ssl: { rejectUnauthorized: false } });
if (pool) pool.on('error', (e) => console.error('pg pool error', e.message));
const s3 = missing.length ? null : new S3Client({
  region: 'auto',
  endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  forcePathStyle: true, // upload links use one hostname (account.r2.cloudflarestorage.com) instead of a bucket subdomain
  credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
  requestChecksumCalculation: 'WHEN_REQUIRED', // keeps presigned URLs compatible with R2
  responseChecksumValidation: 'WHEN_REQUIRED',
});

const SCHEMA = `
CREATE TABLE IF NOT EXISTS papers (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  level TEXT NOT NULL,
  faculty TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL,
  year INTEGER NOT NULL,
  institution TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  file_key TEXT NOT NULL,
  original_name TEXT NOT NULL DEFAULT '',
  size BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'uploading',
  upload_token TEXT,
  downloads INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_papers_status ON papers(status, created_at DESC);
ALTER TABLE papers ENABLE ROW LEVEL SECURITY;`;
let schemaReady = null;
const ensureSchema = () => (schemaReady ||= pool.query(SCHEMA).catch((e) => { schemaReady = null; throw e; }));
const q = async (text, params) => { await ensureSchema(); return (await pool.query(text, params)).rows; };

const PUBLIC_COLS = 'id::int AS id, title, level, faculty, subject, year, institution, description, size::int AS size, downloads, created_at';
const removeObject = (key) => s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key })).catch(() => {});
const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const safeEq = (a, b) => {
  const h = (x) => crypto.createHash('sha256').update(String(x)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
};

/* ---------- App ---------- */
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '10kb' }));
app.use('/api', (req, res, next) =>
  missing.length ? res.status(500).json({ error: `Server setup is incomplete. Missing settings: ${missing.join(', ')}` }) : next());

const getCookie = (req, name) => {
  const m = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(name + '='));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : '';
};
const isAdmin = (req) => { try { return !!jwt.verify(getCookie(req, 'pv_admin'), env.SESSION_SECRET); } catch (_) { return false; } };
const requireAdmin = (req, res, next) => (isAdmin(req) ? next() : res.status(401).json({ error: 'Admin login required.' }));
const cookieFlags = () => `Path=/; HttpOnly; SameSite=Lax${env.VERCEL || env.NODE_ENV === 'production' ? '; Secure' : ''}`;

app.param('id', (req, res, next, id) => (/^\d{1,12}$/.test(id) ? next() : res.status(404).json({ error: 'Paper not found.' })));

/* ---------- Public API ---------- */
app.get('/api/config', (req, res) => res.json({ levels: ENABLED_LEVELS, faculties: FACULTIES }));

app.get('/api/meta', wrap(async (req, res) => {
  const subjects = await q(`SELECT MIN(subject) AS subject, COUNT(*)::int AS n FROM papers WHERE status = 'approved'
    GROUP BY LOWER(subject) ORDER BY LOWER(MIN(subject))`);
  const years = await q(`SELECT DISTINCT year FROM papers WHERE status = 'approved' ORDER BY year DESC`);
  res.json({ subjects, years: years.map((r) => r.year) });
}));

app.get('/api/papers', wrap(async (req, res) => {
  const where = ["status = 'approved'"];
  const args = [];
  const add = (sql, val) => { args.push(val); where.push(sql.replace(/\?/g, '$' + args.length)); };
  const text = clean(req.query.q, 100);
  if (text) add('(title ILIKE ? OR subject ILIKE ? OR institution ILIKE ?)', `%${text.replace(/[\\%_]/g, '')}%`);
  if (ENABLED_LEVELS.includes(req.query.level)) add('level = ?', req.query.level);
  if (FACULTIES.includes(req.query.faculty)) add('faculty = ?', req.query.faculty);
  if (req.query.subject) add('LOWER(subject) = LOWER(?)', clean(req.query.subject, 80));
  if (/^\d{4}$/.test(req.query.year || '')) add('year = ?', Number(req.query.year));

  const perPage = 12;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const clause = where.join(' AND ');
  const [{ n }] = await q(`SELECT COUNT(*)::int AS n FROM papers WHERE ${clause}`, args);
  const papers = await q(
    `SELECT ${PUBLIC_COLS} FROM papers WHERE ${clause} ORDER BY year DESC, created_at DESC LIMIT ${perPage} OFFSET ${(page - 1) * perPage}`, args);
  res.json({ papers, total: n, page, pages: Math.max(1, Math.ceil(n / perPage)) });
}));

app.get('/api/papers/:id', wrap(async (req, res) => {
  const [p] = await q(`SELECT ${PUBLIC_COLS}, status FROM papers WHERE id = $1`, [req.params.id]);
  if (!p || p.status === 'uploading' || (p.status !== 'approved' && !isAdmin(req))) return res.status(404).json({ error: 'Paper not found.' });
  res.json(p);
}));

app.get('/api/papers/:id/file', wrap(async (req, res) => {
  const [p] = await q('SELECT id, title, subject, year, file_key, status FROM papers WHERE id = $1', [req.params.id]);
  if (!p || p.status === 'uploading' || (p.status !== 'approved' && !isAdmin(req))) return res.status(404).json({ error: 'Paper not found.' });
  const download = req.query.download === '1';
  if (download && p.status === 'approved') await q('UPDATE papers SET downloads = downloads + 1 WHERE id = $1', [p.id]);
  const nice = `${p.subject}-${p.year}-${p.title}`.replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'paper';
  const url = await getSignedUrl(s3, new GetObjectCommand({
    Bucket: BUCKET, Key: p.file_key,
    ResponseContentType: 'application/pdf',
    ResponseContentDisposition: `${download ? 'attachment' : 'inline'}; filename="${nice}.pdf"`,
  }), { expiresIn: 300 });
  res.set('Cache-Control', 'no-store').redirect(302, url);
}));

/* ---------- Upload: details first, file straight to R2, then confirm ---------- */
app.post('/api/papers/init', wrap(async (req, res) => {
  const b = req.body || {};
  const title = clean(b.title, 150), subject = clean(b.subject, 80), faculty = clean(b.faculty, 80);
  const year = parseInt(b.year, 10), size = parseInt(b.size, 10);
  const level = b.level || (ENABLED_LEVELS.length === 1 ? ENABLED_LEVELS[0] : '');
  const bad = (msg) => res.status(400).json({ error: msg });
  if (title.length < 3) return bad('Enter a title of at least 3 characters.');
  if (subject.length < 2) return bad('Enter a course unit.');
  if (!ENABLED_LEVELS.includes(level)) return bad('Choose a level.');
  if (!FACULTIES.includes(faculty)) return bad('Choose a faculty.');
  if (!(year >= 1950 && year <= new Date().getFullYear())) return bad('Enter a valid exam year.');
  if (!(size > 0)) return bad('Choose a PDF to upload.');
  if (size > MAX_SIZE) return bad('That file is larger than 20 MB.');

  const stale = await q(`DELETE FROM papers WHERE status = 'uploading' AND created_at < now() - interval '1 hour' RETURNING file_key`);
  await Promise.all(stale.map((r) => removeObject(r.file_key)));
  const [{ n }] = await q(`SELECT COUNT(*)::int AS n FROM papers WHERE status IN ('uploading', 'pending')`);
  if (n >= MAX_PENDING) return res.status(503).json({ error: 'Uploads are paused while the review queue is cleared. Try again soon.' });

  const key = `papers/${crypto.randomUUID()}.pdf`;
  const token = crypto.randomBytes(16).toString('hex');
  const [row] = await q(
    `INSERT INTO papers (title, level, faculty, subject, year, institution, description, file_key, original_name, size, upload_token)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id::int AS id`,
    [title, level, faculty, subject, year, clean(b.institution, 120), clean(b.description, 500), key, clean(b.originalName, 200), size, token]);
  const uploadUrl = await getSignedUrl(s3, new PutObjectCommand({
    Bucket: BUCKET, Key: key, ContentType: 'application/pdf', ContentLength: size,
  }), { expiresIn: 600 });
  res.status(201).json({ id: row.id, token, uploadUrl });
}));

app.post('/api/papers/:id/complete', wrap(async (req, res) => {
  const [p] = await q(`SELECT id, file_key, size, upload_token FROM papers WHERE id = $1 AND status = 'uploading'`, [req.params.id]);
  if (!p || !safeEq(String((req.body || {}).token || ''), p.upload_token || '')) return res.status(404).json({ error: 'Upload not found. Start again.' });
  const discard = async (msg) => {
    await q('DELETE FROM papers WHERE id = $1', [p.id]); await removeObject(p.file_key);
    return res.status(400).json({ error: msg });
  };
  let head;
  try { head = await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: p.file_key })); }
  catch (_) { return res.status(400).json({ error: 'The upload did not finish. Please try again.' }); }
  if (Number(head.ContentLength) !== Number(p.size)) return discard('The uploaded file did not match its size. Please try again.');
  const part = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: p.file_key, Range: 'bytes=0-4' }));
  const first = Buffer.from(await part.Body.transformToByteArray()).toString('latin1');
  if (first !== '%PDF-') return discard('That file is not a valid PDF.');
  await q(`UPDATE papers SET status = 'pending', upload_token = NULL WHERE id = $1`, [p.id]);
  res.json({ ok: true });
}));

/* ---------- Admin API ---------- */
app.post('/api/admin/login', wrap(async (req, res) => {
  const { username, password } = req.body || {};
  const userOk = safeEq(username || '', env.ADMIN_USERNAME);
  const passOk = safeEq(password || '', env.ADMIN_PASSWORD);
  if (!(userOk && passOk)) {
    await new Promise((r) => setTimeout(r, 700));
    return res.status(401).json({ error: 'Wrong username or password.' });
  }
  const token = jwt.sign({ sub: env.ADMIN_USERNAME }, env.SESSION_SECRET, { expiresIn: '8h' });
  res.setHeader('Set-Cookie', `pv_admin=${token}; Max-Age=28800; ${cookieFlags()}`);
  res.json({ username: env.ADMIN_USERNAME });
}));
app.post('/api/admin/logout', (req, res) => { res.setHeader('Set-Cookie', `pv_admin=; Max-Age=0; ${cookieFlags()}`); res.json({ ok: true }); });
app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ username: env.ADMIN_USERNAME }));

app.get('/api/admin/papers', requireAdmin, wrap(async (req, res) => {
  const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
  const papers = await q(`SELECT ${PUBLIC_COLS}, status, original_name FROM papers WHERE status = $1 ORDER BY created_at DESC`, [status]);
  const counts = { pending: 0, approved: 0, rejected: 0 };
  (await q(`SELECT status, COUNT(*)::int AS n FROM papers WHERE status <> 'uploading' GROUP BY status`)).forEach((r) => { counts[r.status] = r.n; });
  res.json({ papers, counts });
}));

app.patch('/api/admin/papers/:id', requireAdmin, wrap(async (req, res) => {
  const status = (req.body || {}).status;
  if (!['pending', 'approved', 'rejected'].includes(status)) return res.status(400).json({ error: 'Invalid status.' });
  const rows = await q(`UPDATE papers SET status = $1 WHERE id = $2 AND status <> 'uploading' RETURNING id`, [status, req.params.id]);
  rows.length ? res.json({ ok: true }) : res.status(404).json({ error: 'Paper not found.' });
}));

app.delete('/api/admin/papers/:id', requireAdmin, wrap(async (req, res) => {
  const rows = await q('DELETE FROM papers WHERE id = $1 RETURNING file_key', [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Paper not found.' });
  await removeObject(rows[0].file_key);
  res.json({ ok: true });
}));

// Setup check: log in as admin, then open /api/health
app.get('/api/health', requireAdmin, wrap(async (req, res) => {
  const out = { database: 'ok', storage: 'ok' };
  try { await q('SELECT 1'); } catch (e) { out.database = 'FAILED: ' + String(e.message).slice(0, 160); }
  try { await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, MaxKeys: 1 })); }
  catch (e) { out.storage = 'FAILED: ' + String(e.name || e.message).slice(0, 160); }
  res.json(out);
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Server error. Try again.' });
});

module.exports = app;
