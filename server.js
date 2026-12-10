// AykhaannMusic sunucusu - paket kurmaya gerek yok: node server.js
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const DATA = process.env.DATA_DIR || __dirname, PORT = process.env.PORT || 3000, UP = path.join(DATA, 'uploads'), DB = path.join(DATA, 'data.json');
fs.mkdirSync(UP, { recursive: true });
let db = { users: [], tracks: [], sessions: {} };
try { db = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch {}
if (!db.ext) db.ext = {};
if (!db.stories) db.stories = [];
if (!db.comments) db.comments = [];
if (!db.reports) db.reports = [];
// Ensure user fields exist
db.users.forEach(u => {
  u.following = u.following || [];
  u.favs = u.favs || [];
  u.blocked = u.blocked || [];
  u.status = u.status || 'offline';
  u.doNotDisturb = u.doNotDisturb || false;
  u.listenVisibility = u.listenVisibility || 'all';
  u.currentTrack = u.currentTrack || null;
});
if (!db.onlineUsers) db.onlineUsers = new Set();
db.tracks.forEach(t => { if (!t.listeners) t.listeners = []; });

// Simple Express-like router for module integration
const router = {
  routes: { GET: [], POST: [], PUT: [], DELETE: [] },
  locals: {},
  get(path, ...handlers) { this.routes.GET.push({ path: this.toRegex(path), handlers }); },
  post(path, ...handlers) { this.routes.POST.push({ path: this.toRegex(path), handlers }); },
  put(path, ...handlers) { this.routes.PUT.push({ path: this.toRegex(path), handlers }); },
  delete(path, ...handlers) { this.routes.DELETE.push({ path: this.toRegex(path), handlers }); },
  toRegex(path) {
    const keys = [];
    const regexStr = path.replace(/:(\w+)/g, (_, key) => {
      keys.push(key);
      return '([^/]+)';
    });
    return { regex: new RegExp('^' + regexStr + '$'), keys };
  },
  handle(req, res, method) {
    const url = new URL(req.url, 'http://x');
    const pathname = url.pathname;
    const routes = this.routes[method];
    for (const route of routes) {
      const match = pathname.match(route.path.regex);
      if (match) {
        req.params = {};
        route.path.keys.forEach((key, i) => req.params[key] = match[i + 1]);
        req.query = Object.fromEntries(url.searchParams);
        let i = 0;
        const next = () => {
          if (i < route.handlers.length) {
            route.handlers[i++](req, res, next);
          }
        };
        next();
        return true;
      }
    }
    return false;
  }
};

// Load new route modules
const registerFriendRoutes = require('./server-friends');
const registerNotificationRoutes = require('./server-notifications');
const registerAlbumRoutes = require('./server-albums');
const registerChatRoutes = require('./server-chat');

const save = () => fs.writeFileSync(DB, JSON.stringify(db));
const rid = () => crypto.randomBytes(6).toString('hex');
const authU = req => db.users.find(u => u.id === db.sessions[(req.headers.authorization || '').replace('Bearer ', '')]);

// Register all module routes
registerFriendRoutes(router, db, save, authU, rid);
registerNotificationRoutes(router, db, save, authU);
registerAlbumRoutes(router, db, save, authU, rid);
registerChatRoutes(router, db, save, authU, rid);
const hp = (p, s) => crypto.scryptSync(p, s, 32).toString('hex');
const newRc = () => { const h = crypto.randomBytes(5).toString('hex').toUpperCase(); return h.slice(0, 5) + '-' + h.slice(5); };
const nrc = c => String(c || '').toUpperCase().replace(/[^A-F0-9]/g, '');
const tries = {};
const limited = req => { const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim(), now = Date.now(); const t = tries[ip] = tries[ip] && now - tries[ip].t < 6e5 ? tries[ip] : { n: 0, t: now }; return ++t.n > 20; };
const TOO = { error: 'Çok fazla deneme yaptın. 10 dakika sonra tekrar dene.' };
const send = (res, c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
const raw = (req, lim) => new Promise((ok, no) => { const c = []; let n = 0;
  req.on('data', d => { n += d.length; if (n > lim) { no(new Error('Dosya çok büyük')); req.destroy(); } else c.push(d); });
  req.on('end', () => ok(Buffer.concat(c))); req.on('error', no); });
const jbody = async req => { try { return JSON.parse((await raw(req, 1e5)).toString() || '{}'); } catch { return {}; } };
const pt = (t, me) => { const u = db.users.find(x => x.id === t.userId);
  return { id: t.id, title: t.title, genre: t.genre, artist: u ? u.name : '?', userId: t.userId, src: '/uploads/' + t.file,
    cover: t.cover ? '/uploads/' + t.cover : '', likes: t.likes.length, liked: !!me && t.likes.includes(me.id),
    plays: t.listeners.length, comments: ccount(t.id), fav: !!me && (me.favs || []).includes(t.id), at: t.at }; };
const px = (x, me) => ({ id: x.key, title: x.title, artist: x.artist, userId: '', src: x.src, cover: x.img, tag: x.tag, ext: true,
  likes: x.likes.length, liked: !!me && x.likes.includes(me.id), plays: x.listeners.length, comments: ccount(x.key), fav: !!me && (me.favs || []).includes(x.key) });
const pi = (it, me) => it.key ? px(it, me) : pt(it, me);
// Dış kaynaklı (Audius / iTunes) müzikler için bilgi saklama: sadece güvenilir adreslere izin ver
const HOSTS = ['audius.co', 'mzstatic.com', 'itunes.apple.com'];
const okUrl = (s, strict) => { try { const u = new URL(s); return u.protocol === 'https:' && (!strict || HOSTS.some(h => u.hostname === h || u.hostname.endsWith('.' + h))); } catch { return false; } };
const meta = m => (m && okUrl(m.src, 1) && String(m.title || '').trim()) ? { title: String(m.title).slice(0, 120), artist: String(m.artist || '').slice(0, 80),
  img: okUrl(m.img) && m.img.length < 500 ? m.img : '', src: String(m.src).slice(0, 500), tag: m.tag === 'TAM' ? 'TAM' : '30 SN' } : null;
const item = (key, m) => db.tracks.find(t => t.id === key) || (/^[ai]_\w{1,40}$/.test(key) ? db.ext[key] || ((m = meta(m)) ? (db.ext[key] = { key, ...m, likes: [], listeners: [] }) : null) : null);
const ccount = key => db.comments.reduce((n, c) => n + (c.key === key ? 1 : 0), 0);
const pu = u => ({ id: u.id, name: u.name, bio: u.bio || '', avatar: u.avatar ? '/uploads/' + u.avatar : '' });
const session = u => { const t = crypto.randomBytes(24).toString('hex'); db.sessions[t] = u.id; save(); return { token: t, user: pu(u) }; };
const AUD = ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac'], IMG = ['jpg', 'jpeg', 'png', 'webp'];
const MIME = { webmanifest: 'application/manifest+json', json: 'application/json', html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', svg: 'image/svg+xml', mp3: 'audio/mpeg', wav: 'audio/wav',
  m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const STATIC = ['index.html', 'style.css', 'app.js', 'i18n.js', 'icons.js', 'logo.svg', 'sw.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', '.well-known/assetlinks.json'];

function file(req, res, f) {
  fs.stat(f, (e, st) => {
    if (e) return send(res, 404, { error: 'Bulunamadı' });
    const type = MIME[path.extname(f).slice(1)] || 'application/octet-stream', r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (r) { const s = r[1] ? +r[1] : 0, en = r[2] ? Math.min(+r[2], st.size - 1) : st.size - 1;
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${s}-${en}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': en - s + 1 });
      fs.createReadStream(f, { start: s, end: en }).pipe(res);
    } else { res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' }); fs.createReadStream(f).pipe(res); }
  });
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'), p = url.pathname, q = url.searchParams, me = authU(req);
    if (!p.startsWith('/api/')) {
      if (p.startsWith('/uploads/')) return file(req, res, path.join(UP, path.basename(p)));
      const n = p === '/' ? 'index.html' : p.slice(1);
      return STATIC.includes(n) ? file(req, res, path.join(__dirname, n)) : send(res, 404, { error: 'Yok' });
    }
    // Try router first for modular routes
    const m = req.method;
    if (router.handle(req, res, m)) return;
    if (p === '/api/signup' && m === 'POST') {
      const b = await jbody(req), name = String(b.name || '').trim().slice(0, 40), mail = String(b.mail || '').trim().toLowerCase();
      if (!name || !mail.includes('@') || String(b.pass || '').length < 6) return send(res, 400, { error: 'Bilgileri kontrol et (şifre en az 6 karakter).' });
      if (db.users.some(u => u.mail === mail || u.name.toLowerCase() === name.toLowerCase())) return send(res, 400, { error: 'Bu ad veya e-posta zaten kayıtlı.' });
      const salt = rid(), rc = newRc(), u = { id: rid(), name, mail, salt, pass: hp(b.pass, salt), rc: hp(nrc(rc), salt) }; db.users.push(u);
      return send(res, 200, { ...session(u), recovery: rc });
    }
    if (p === '/api/login' && m === 'POST') {
      if (limited(req)) return send(res, 429, TOO);
      const b = await jbody(req), id = String(b.id || '').trim().toLowerCase();
      const u = db.users.find(u => u.mail === id || u.name.toLowerCase() === id);
      if (!u || hp(String(b.pass || ''), u.salt) !== u.pass) return send(res, 401, { error: 'Kullanıcı adı veya şifre hatalı.' });
      return send(res, 200, session(u));
    }
    if (p === '/api/reset' && m === 'POST') {
      if (limited(req)) return send(res, 429, TOO);
      const b = await jbody(req), id = String(b.id || '').trim().toLowerCase(), u = db.users.find(u => u.mail === id || u.name.toLowerCase() === id);
      if (!u || !u.rc || String(b.pass || '').length < 6 || hp(nrc(b.code), u.salt) !== u.rc) return send(res, 400, { error: 'Bilgiler hatalı. Kurtarma kodunu ve yeni şifreyi (en az 6 karakter) kontrol et.' });
      const rc = newRc(); u.pass = hp(b.pass, u.salt); u.rc = hp(nrc(rc), u.salt);
      for (const t in db.sessions) if (db.sessions[t] === u.id) delete db.sessions[t];
      return send(res, 200, { ...session(u), recovery: rc });
    }
    if (p === '/api/me') return me ? send(res, 200, { user: pu(me) }) : send(res, 401, { error: 'Giriş gerekli' });
    if (p === '/api/tracks') return send(res, 200, db.tracks.slice().reverse().map(t => pt(t, me)));
    let r;
    if ((r = /^\/api\/user\/(\w+)$/.exec(p))) {
      const u = db.users.find(x => x.id === r[1]); if (!u) return send(res, 404, { error: 'Profil bulunamadı' });
      return send(res, 200, { user: pu(u), followingCount: (u.following || []).length, followers: db.users.filter(x => (x.following || []).includes(u.id)).length, following: !!me && (me.following || []).includes(u.id), tracks: db.tracks.filter(t => t.userId === u.id).reverse().map(t => pt(t, me)) });
    }
    if ((r = /^\/api\/track\/(\w+)$/.exec(p))) { const t = db.tracks.find(x => x.id === r[1]); return t ? send(res, 200, pt(t, me)) : send(res, 404, { error: 'Yok' }); }
    if (p === '/api/stories') {
      const now = Date.now(), by = {};
      db.stories.filter(x => now - x.at < 864e5).forEach(x => { const u = db.users.find(y => y.id === x.userId), it = item(x.key); if (!u || !it) return;
        (by[u.id] = by[u.id] || { user: pu(u), items: [] }).items.push({ id: x.id, at: x.at, track: pi(it, me) }); });
      const out = Object.values(by); out.forEach(g => g.items.sort((a, b) => a.at - b.at)); out.sort((a, b) => b.items[b.items.length - 1].at - a.items[a.items.length - 1].at);
      return send(res, 200, out);
    }
    const pc = c => { const u = db.users.find(x => x.id === c.userId); return { id: c.id, text: c.text, at: c.at, user: u ? pu(u) : { id: '', name: '?', avatar: '' }, likes: c.likes.length, liked: !!me && c.likes.includes(me.id) }; };
    if ((r = /^\/api\/comments\/(\w+)$/.exec(p)) && m === 'GET') {
      const it = item(r[1]); if (!it) return send(res, 200, []);
      return send(res, 200, db.comments.filter(c => c.key === (it.key || it.id)).sort((a, b) => b.at - a.at).slice(0, 200).map(pc));
    }
    if (p === '/api/stats') {
      const o = {}; String(q.get('keys') || '').split(',').slice(0, 120).forEach(k => { const t = db.ext[k];
        if (t) o[k] = { likes: t.likes.length, liked: !!me && t.likes.includes(me.id), plays: t.listeners.length, comments: ccount(k), fav: !!me && (me.favs || []).includes(k) }; });
      return send(res, 200, o);
    }
    if (!me) return send(res, 401, { error: 'Önce giriş yapmalısın.' });
    if ((r = /^\/api\/comments\/(\w+)$/.exec(p)) && m === 'POST') {
      const b = await jbody(req), text = String(b.text || '').trim().slice(0, 300), it = item(r[1], b.meta);
      if (!text || !it) return send(res, 400, { error: 'Yorum boş olamaz.' });
      const last = db.comments.filter(c => c.userId === me.id).reduce((a, c) => Math.max(a, c.at), 0); if (Date.now() - last < 1500) return send(res, 429, { error: 'Çok hızlı. Biraz bekle.' });
      const c = { id: rid(), key: it.key || it.id, userId: me.id, text, at: Date.now(), likes: [] }; db.comments.push(c); save();

      // Notify track owner
      if (it && it.userId && it.userId !== me.id) {
        const trackOwner = db.users.find(u => u.id === it.userId);
        if (trackOwner) {
          const u = pu(me);
          router.locals.notifyComment(it.id || it.key, it.title, me.id, u.name, u.avatar, it.userId, text);
        }
      }

      return send(res, 200, pc(c));
    }
    if ((r = /^\/api\/comment\/(\w+)$/.exec(p)) && m === 'DELETE') {
      const c = db.comments.find(x => x.id === r[1]); if (!c) return send(res, 404, { error: 'Yok' }); const it = item(c.key);
      if (c.userId !== me.id && !(it && it.userId === me.id)) return send(res, 403, { error: 'Yok' }); db.comments = db.comments.filter(x => x !== c); save(); return send(res, 200, {});
    }
    if ((r = /^\/api\/commentlike\/(\w+)$/.exec(p)) && m === 'POST') {
      const c = db.comments.find(x => x.id === r[1]); if (!c) return send(res, 404, { error: 'Yok' }); const i = c.likes.indexOf(me.id); i < 0 ? c.likes.push(me.id) : c.likes.splice(i, 1); save(); return send(res, 200, { liked: i < 0, likes: c.likes.length });
    }
    if (p === '/api/report' && m === 'POST') {
      const b = await jbody(req); db.reports.push({ id: rid(), userId: me.id, key: String(b.key || '').slice(0, 60), kind: String(b.kind || 'problem').slice(0, 20), text: String(b.text || '').trim().slice(0, 500), at: Date.now() });
      if (db.reports.length > 2000) db.reports.shift(); save(); return send(res, 200, {});
    }
    if (p === '/api/account' && m === 'DELETE') {
      const b = await jbody(req); if (hp(String(b.pass || ''), me.salt) !== me.pass) return send(res, 400, { error: 'Şifre yanlış.' });
      const mine = new Set(db.tracks.filter(t => t.userId === me.id).map(t => t.id));
      db.tracks.filter(t => mine.has(t.id)).forEach(t => [t.file, t.cover].filter(Boolean).forEach(f => fs.unlink(path.join(UP, f), () => {})));
      db.tracks = db.tracks.filter(t => !mine.has(t.id)); db.stories = db.stories.filter(x => x.userId !== me.id && !mine.has(x.key)); db.comments = db.comments.filter(c => c.userId !== me.id && !mine.has(c.key));
      const strip = a => { const i = a.indexOf(me.id); if (i >= 0) a.splice(i, 1); };
      db.tracks.forEach(t => { strip(t.likes); strip(t.listeners); }); Object.values(db.ext).forEach(x => { strip(x.likes); strip(x.listeners); }); db.comments.forEach(c => strip(c.likes)); db.users.forEach(u => { if (u.following) strip(u.following); });
      if (me.avatar) fs.unlink(path.join(UP, me.avatar), () => {});
      db.users = db.users.filter(u => u.id !== me.id); for (const k in db.sessions) if (db.sessions[k] === me.id) delete db.sessions[k];
      save(); return send(res, 200, {});
    }
    if ((r = /^\/api\/story\/(\w+)$/.exec(p)) && m === 'POST') {
      const b = await jbody(req), t = item(r[1], b.meta); if (!t) return send(res, 404, { error: 'Yok' }); const k = t.key || t.id, now = Date.now();
      db.stories = db.stories.filter(x => now - x.at < 864e5 && !(x.userId === me.id && x.key === k));
      db.stories.push({ id: rid(), userId: me.id, key: k, at: now });
      const mine = db.stories.filter(x => x.userId === me.id); if (mine.length > 10) db.stories = db.stories.filter(x => x !== mine[0]);
      save(); return send(res, 200, { ok: true });
    }
    if ((r = /^\/api\/story\/(\w+)$/.exec(p)) && m === 'DELETE') { db.stories = db.stories.filter(x => !(x.id === r[1] && x.userId === me.id)); save(); return send(res, 200, {}); }
    if (p === '/api/profile' && m === 'POST') {
      const b = await jbody(req), name = String(b.name || '').trim().slice(0, 40), bio = String(b.bio || '').trim().slice(0, 200);
      if (name.length < 2) return send(res, 400, { error: 'Ad en az 2 karakter olmalı.' });
      if (db.users.some(u => u.id !== me.id && u.name.toLowerCase() === name.toLowerCase())) return send(res, 400, { error: 'Bu ad başkası tarafından kullanılıyor.' });
      me.name = name; me.bio = bio; save(); return send(res, 200, { user: pu(me) });
    }
    if (p === '/api/avatar' && m === 'POST') {
      const ext = (q.get('ext') || '').toLowerCase(); if (!IMG.includes(ext)) return send(res, 400, { error: 'Resim dosyası seç (jpg, png, webp).' });
      const name = rid() + '.' + ext; fs.writeFileSync(path.join(UP, name), await raw(req, 5e6));
      if (me.avatar) fs.unlink(path.join(UP, me.avatar), () => {}); me.avatar = name; save(); return send(res, 200, { user: pu(me) });
    }
    if (p === '/api/password' && m === 'POST') {
      const b = await jbody(req);
      if (hp(String(b.old || ''), me.salt) !== me.pass || String(b.pass || '').length < 6) return send(res, 400, { error: 'Eski şifre yanlış veya yeni şifre çok kısa (en az 6).' });
      me.pass = hp(b.pass, me.salt); save(); return send(res, 200, {});
    }
    if (p === '/api/recovery' && m === 'POST') {
      const b = await jbody(req); if (hp(String(b.pass || ''), me.salt) !== me.pass) return send(res, 400, { error: 'Şifre yanlış.' });
      const rc = newRc(); me.rc = hp(nrc(rc), me.salt); save(); return send(res, 200, { recovery: rc });
    }
    if (p === '/api/upload' && m === 'POST') {
      const ext = (q.get('ext') || '').toLowerCase(), title = (q.get('title') || '').trim().slice(0, 80);
      if (!AUD.includes(ext) || !title) return send(res, 400, { error: 'Başlık gir ve mp3/wav/m4a/ogg/flac/aac dosyası seç.' });
      const buf = await raw(req, 40e6), name = rid() + '.' + ext; fs.writeFileSync(path.join(UP, name), buf);
      const t = { id: rid(), userId: me.id, title, genre: (q.get('genre') || '').slice(0, 30), file: name, cover: '', likes: [], listeners: [], at: Date.now() };
      db.tracks.push(t); save(); return send(res, 200, pt(t, me));
    }
    if ((r = /^\/api\/cover\/(\w+)$/.exec(p)) && m === 'POST') {
      const t = db.tracks.find(x => x.id === r[1] && x.userId === me.id), ext = (q.get('ext') || '').toLowerCase();
      if (!t || !IMG.includes(ext)) return send(res, 400, { error: 'Geçersiz kapak' });
      const name = rid() + '.' + ext; fs.writeFileSync(path.join(UP, name), await raw(req, 5e6)); t.cover = name; save(); return send(res, 200, pt(t, me));
    }
    // Dinlenme: her kullanıcı bir müziği en fazla 1 kez sayılır
    if ((r = /^\/api\/play\/(\w+)$/.exec(p)) && m === 'POST') {
      const b = await jbody(req), t = item(r[1], b.meta); if (!t) return send(res, 404, { error: 'Yok' });
      if (!t.listeners.includes(me.id)) { t.listeners.push(me.id); save(); }
      return send(res, 200, { plays: t.listeners.length });
    }
    // Beğeni: topluluk müziklerinde ve Audius/iTunes müziklerinde
    if ((r = /^\/api\/like\/(\w+)$/.exec(p)) && m === 'POST') {
      const b = await jbody(req), t = item(r[1], b.meta); if (!t) return send(res, 404, { error: 'Yok' });
      const i = t.likes.indexOf(me.id);
      const liked = i < 0;
      if (liked) t.likes.push(me.id); else t.likes.splice(i, 1);
      save();

      // Notify track owner
      if (t.userId && t.userId !== me.id) {
        const owner = db.users.find(u => u.id === t.userId);
        if (owner) {
          const u = pu(me);
          router.locals.notifyLike(t.id, t.title, me.id, u.name, u.avatar, t.userId);
        }
      }

      return send(res, 200, { liked, likes: t.likes.length });
    }
    // Favoriler
    if ((r = /^\/api\/fav\/(\w+)$/.exec(p)) && m === 'POST') {
      const b = await jbody(req), t = item(r[1], b.meta); if (!t) return send(res, 404, { error: 'Yok' });
      me.favs = me.favs || []; const k = t.key || t.id, i = me.favs.indexOf(k); i < 0 ? me.favs.push(k) : me.favs.splice(i, 1); save();
      return send(res, 200, { fav: i < 0 });
    }
    if (p === '/api/favs') return send(res, 200, (me.favs || []).slice().reverse().map(k => item(k)).filter(Boolean).map(t => pi(t, me)));
    // Takip
    if ((r = /^\/api\/follow\/(\w+)$/.exec(p)) && m === 'POST') {
      const u = db.users.find(x => x.id === r[1]); if (!u || u.id === me.id) return send(res, 400, { error: 'Geçersiz kullanıcı' });
      me.following = me.following || []; const i = me.following.indexOf(u.id); i < 0 ? me.following.push(u.id) : me.following.splice(i, 1); save();

      // Notify followed user
      if (i < 0) {
        const follower = pu(me);
        router.locals.notifyFollow(me.id, follower.name, follower.avatar, u.id);
      }

      return send(res, 200, { following: i < 0, followers: db.users.filter(x => (x.following || []).includes(u.id)).length });
    }
    if (p === '/api/following') return send(res, 200, (me.following || []).map(id => db.users.find(x => x.id === id)).filter(Boolean).map(pu));
    if ((r = /^\/api\/tracks\/(\w+)$/.exec(p)) && m === 'DELETE') {
      const i = db.tracks.findIndex(x => x.id === r[1] && x.userId === me.id); if (i < 0) return send(res, 404, { error: 'Yok' });
      const [t] = db.tracks.splice(i, 1); [t.file, t.cover].filter(Boolean).forEach(f => fs.unlink(path.join(UP, f), () => {})); save();
      return send(res, 200, {});
    }
    send(res, 404, { error: 'Yok' });
  } catch (e) { send(res, 500, { error: e.message || 'Sunucu hatası' }); }
}).listen(PORT, () => console.log(`AykhaannMusic hazır: http://localhost:${PORT}`));
