// server-friends.js — Friend system endpoints for Aykhaann Music
// Integrate into server.js by requiring this module

const crypto = require('crypto');

function hashPass(pass, salt) {
  return crypto.scryptSync(pass, salt, 32).toString('hex');
}

module.exports = function registerFriendRoutes(app, db, save, uid, auth) {
  // GET /api/friends - List mutual followers (friends)
  app.get('/api/friends', auth, (req, res) => {
    const me = req.user;
    const following = me.following || [];
    const friends = db.users
      .filter(u => u.id !== me.id && following.includes(u.id) && (u.following || []).includes(me.id))
      .map(u => ({
        id: u.id,
        name: u.name,
        avatar: u.avatar || null,
        online: db.onlineUsers?.has(u.id) || false,
        lastSeen: u.lastSeen || null,
        listeningTo: u.currentTrack ? { id: u.currentTrack.id, title: u.currentTrack.title, artist: u.currentTrack.artist } : null
      }));
    res.json(friends);
  });

  // GET /api/friends/online - Get online friends with status
  app.get('/api/friends/online', auth, (req, res) => {
    const me = req.user;
    const following = me.following || [];
    const friends = db.users
      .filter(u => u.id !== me.id && following.includes(u.id) && (u.following || []).includes(me.id))
      .map(u => ({
        id: u.id,
        name: u.name,
        avatar: u.avatar || null,
        status: db.onlineUsers?.has(u.id) ? 'online' : (u.doNotDisturb ? 'dnd' : 'offline'),
        lastSeen: u.lastSeen || null,
        listeningTo: (u.listenVisibility === 'followers' || u.listenVisibility === 'friends' || u.listenVisibility === 'all')
          ? (u.currentTrack ? { id: u.currentTrack.id, title: u.currentTrack.title, artist: u.currentTrack.artist } : null)
          : null
      }));
    res.json(friends);
  });

  // POST /api/friends/block/:id - Block a user
  app.post('/api/friends/block/:id', auth, (req, res) => {
    const me = req.user;
    const targetId = req.params.id;
    if (targetId === me.id) return res.status(400).json({ error: 'Kendini engelleyemezsin' });
    const target = db.users.find(u => u.id === targetId);
    if (!target) return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
    me.blocked = me.blocked || [];
    if (!me.blocked.includes(targetId)) me.blocked.push(targetId);
    // Remove follow if exists
    me.following = (me.following || []).filter(id => id !== targetId);
    target.following = (target.following || []).filter(id => id !== me.id);
    save();
    res.json({ ok: true });
  });

  // POST /api/friends/unblock/:id - Unblock a user
  app.post('/api/friends/unblock/:id', auth, (req, res) => {
    const me = req.user;
    const targetId = req.params.id;
    me.blocked = (me.blocked || []).filter(id => id !== targetId);
    save();
    res.json({ ok: true });
  });

  // GET /api/friends/blocked - List blocked users
  app.get('/api/friends/blocked', auth, (req, res) => {
    const me = req.user;
    const blocked = (me.blocked || []).map(id => {
      const u = db.users.find(x => x.id === id);
      return u ? { id: u.id, name: u.name, avatar: u.avatar || null } : null;
    }).filter(Boolean);
    res.json(blocked);
  });

  // POST /api/friends/status - Update online status (online/dnd/offline)
  app.post('/api/friends/status', auth, (req, res) => {
    const me = req.user;
    const { status } = req.body; // 'online' | 'dnd' | 'offline'
    if (!['online', 'dnd', 'offline'].includes(status)) return res.status(400).json({ error: 'Geçersiz durum' });
    me.status = status;
    me.doNotDisturb = status === 'dnd';
    if (status === 'online') {
      db.onlineUsers = db.onlineUsers || new Set();
      db.onlineUsers.add(me.id);
    } else {
      db.onlineUsers?.delete(me.id);
    }
    me.lastSeen = Date.now();
    save();
    res.json({ ok: true, status: me.status });
  });

  // POST /api/friends/listen-visibility - Update who can see what you're listening to
  app.post('/api/friends/listen-visibility', auth, (req, res) => {
    const me = req.user;
    const { visibility } = req.body; // 'followers' | 'friends' | 'only_me'
    if (!['followers', 'friends', 'only_me'].includes(visibility)) return res.status(400).json({ error: 'Geçersiz görünürlük' });
    me.listenVisibility = visibility;
    save();
    res.json({ ok: true, visibility: me.listenVisibility });
  });

  // POST /api/friends/current-track - Update currently playing track
  app.post('/api/friends/current-track', auth, (req, res) => {
    const me = req.user;
    const { trackId, title, artist } = req.body;
    if (trackId) {
      me.currentTrack = { id: trackId, title, artist, at: Date.now() };
    } else {
      me.currentTrack = null;
    }
    save();
    res.json({ ok: true });
  });

  // Verification tick thresholds
  function getVerificationTick(followerCount) {
    if (followerCount >= 1000000) return { tick: 'blue', label: '1M+' };
    if (followerCount >= 100000) return { tick: 'red', label: '100K+' };
    if (followerCount >= 10000) return { tick: 'green', label: '10K+' };
    return null;
  }

  // GET /api/user/:id/verification - Get verification tick for a user
  app.get('/api/user/:id/verification', (req, res) => {
    const target = db.users.find(u => u.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
    const followers = db.users.filter(u => (u.following || []).includes(target.id)).length;
    const tick = getVerificationTick(followers);
    res.json({ followers, tick });
  });
};