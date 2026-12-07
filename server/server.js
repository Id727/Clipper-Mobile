// Clipper Download Server — membungkus yt-dlp agar aplikasi bisa impor dari link.
// Tanpa dependensi npm. Butuh: Node 18+, yt-dlp, ffmpeg.
//
// Jalankan:  API_KEY=rahasia123 PORT=3000 node server.js
//
// API (semua butuh header  x-api-key: <API_KEY>):
//   POST /jobs            body JSON {"url":"https://..."}  -> {"id":"..."}
//   GET  /jobs/:id        -> {"status":"queued|downloading|done|error","progress":0..1,"title":"...","error":"..."}
//   GET  /jobs/:id/file   -> file video mp4 (dihapus otomatis setelah diambil)
//   GET  /health          -> ok (tanpa kunci)

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PORT = parseInt(process.env.PORT || '3000', 10);
const API_KEY = process.env.API_KEY || '';
const YTDLP = process.env.YTDLP_PATH || 'yt-dlp';
const WORK_DIR = process.env.WORK_DIR || path.join(os.tmpdir(), 'clipper-dl');
const MAX_HEIGHT = parseInt(process.env.MAX_HEIGHT || '720', 10);
const RETENTION_MS = parseInt(process.env.RETENTION_MIN || '30', 10) * 60 * 1000;
const MAX_PARALLEL = parseInt(process.env.MAX_PARALLEL || '2', 10);
const MAX_FILE_MB = parseInt(process.env.MAX_FILE_MB || '1500', 10);

if (!API_KEY || API_KEY.length < 8) {
  console.error('API_KEY wajib diisi (minimal 8 karakter). Contoh: API_KEY=rahasia123 node server.js');
  process.exit(1);
}
fs.mkdirSync(WORK_DIR, { recursive: true });

/** @type {Map<string, any>} */
const jobs = new Map();
let running = 0;
const queue = [];

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function authorized(req) {
  const given = String(req.headers['x-api-key'] || '');
  const a = Buffer.from(given);
  const b = Buffer.from(API_KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function readBody(req, limit = 10_000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > limit) { reject(new Error('body too large')); req.destroy(); }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function validUrl(u) {
  try {
    const x = new URL(u);
    return x.protocol === 'http:' || x.protocol === 'https:';
  } catch { return false; }
}

function cleanupJob(job) {
  try { fs.rmSync(job.dir, { recursive: true, force: true }); } catch {}
  jobs.delete(job.id);
}

function pump() {
  while (running < MAX_PARALLEL && queue.length) {
    const job = queue.shift();
    running++;
    runJob(job).finally(() => { running--; pump(); });
  }
}

function runJob(job) {
  return new Promise((resolve) => {
    job.status = 'downloading';
    const args = [
      '--no-playlist',
      '--no-warnings',
      '--newline',
      '--progress-template', 'download:PROG %(progress._percent_str)s',
      '--print', 'before_dl:TITLE %(title)s',
      '-f', `bv*[height<=${MAX_HEIGHT}]+ba/b[height<=${MAX_HEIGHT}]/b`,
      '--merge-output-format', 'mp4',
      '--max-filesize', `${MAX_FILE_MB}M`,
      '-o', path.join(job.dir, 'video.%(ext)s'),
      '--', job.url,
    ];
    const p = spawn(YTDLP, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let errTail = '';
    const onLine = (line) => {
      line = line.trim();
      if (line.startsWith('TITLE ')) job.title = line.slice(6).trim();
      else if (line.startsWith('PROG ')) {
        const pct = parseFloat(line.slice(5).replace('%', ''));
        if (!Number.isNaN(pct)) job.progress = Math.min(0.99, pct / 100);
      }
    };
    let buf = '';
    p.stdout.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
    p.stderr.on('data', (d) => { errTail = (errTail + d.toString()).slice(-600); });
    p.on('error', (e) => {
      job.status = 'error';
      job.error = e.code === 'ENOENT' ? 'yt-dlp tidak ditemukan di server' : String(e.message);
      resolve();
    });
    p.on('close', (code) => {
      if (code !== 0) {
        job.status = 'error';
        job.error = (errTail.trim().split('\n').pop() || `yt-dlp gagal (kode ${code})`).slice(0, 300);
      } else {
        const f = fs.readdirSync(job.dir).find((n) => n.startsWith('video.') && !n.endsWith('.part'));
        if (!f) { job.status = 'error'; job.error = 'File hasil tidak ditemukan'; }
        else { job.file = path.join(job.dir, f); job.progress = 1; job.status = 'done'; }
      }
      resolve();
    });
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    if (req.method === 'GET' && u.pathname === '/health') {
      res.writeHead(200); return res.end('ok');
    }
    if (!authorized(req)) return json(res, 401, { error: 'API key salah' });

    if (req.method === 'POST' && u.pathname === '/jobs') {
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'JSON tidak valid' }); }
      const url = String(body.url || '').trim();
      if (!validUrl(url)) return json(res, 400, { error: 'Link tidak valid' });
      const id = crypto.randomBytes(8).toString('hex');
      const dir = path.join(WORK_DIR, id);
      fs.mkdirSync(dir, { recursive: true });
      const job = { id, url, dir, status: 'queued', progress: 0, title: '', error: '', file: '', created: Date.now() };
      jobs.set(id, job);
      queue.push(job);
      pump();
      return json(res, 202, { id });
    }

    const m = u.pathname.match(/^\/jobs\/([a-f0-9]{16})(\/file)?$/);
    if (req.method === 'GET' && m) {
      const job = jobs.get(m[1]);
      if (!job) return json(res, 404, { error: 'Job tidak ditemukan' });
      if (!m[2]) {
        return json(res, 200, { status: job.status, progress: job.progress, title: job.title, error: job.error });
      }
      if (job.status !== 'done' || !job.file) return json(res, 409, { error: 'Belum selesai' });
      const stat = fs.statSync(job.file);
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': stat.size });
      const rs = fs.createReadStream(job.file);
      rs.pipe(res);
      res.on('close', () => { if (res.writableFinished) cleanupJob(job); });
      return;
    }
    json(res, 404, { error: 'Not found' });
  } catch (e) {
    json(res, 500, { error: String(e.message || e) });
  }
});

// Bersihkan job lama
setInterval(() => {
  const now = Date.now();
  for (const job of jobs.values()) {
    if (now - job.created > RETENTION_MS && job.status !== 'downloading') cleanupJob(job);
  }
}, 60_000).unref();

server.requestTimeout = 0;
server.listen(PORT, () => console.log(`Clipper Download Server aktif di port ${PORT}`));
