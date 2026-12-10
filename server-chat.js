// server-chat.js — Chat system endpoints for Aykhaann Music
// Integrate into server.js by requiring this module
// Chat: only share music from the site (no files/photos)

const crypto = require('crypto');

module.exports = function registerChatRoutes(app, db, save, auth, uid) {
  // Ensure chat arrays exist
  db.chats = db.chats || [];           // { id, userIds: [id1, id2], messages: [], createdAt, updatedAt }
  db.chatMessages = db.chatMessages || []; // { id, chatId, userId, type: 'text'|'music', content, musicTrackId, at }

  // POST /api/chats - Create or get existing 1-on-1 chat
  app.post('/api/chats', auth, (req, res) => {
    const me = req.user;
    const { targetId } = req.body;
    if (!targetId) return res.status(400).json({ error: 'Hedef kullanıcı gerekli' });
    if (targetId === me.id) return res.status(400).json({ error: 'Kendinle sohbet başlatamazsın' });

    const target = db.users.find(u => u.id === targetId);
    if (!target) return res.status(404).json({ error: 'Kullanıcı bulunamadı' });

    // Check if blocked
    if (me.blocked?.includes(targetId) || target.blocked?.includes(me.id)) {
      return res.status(403).json({ error: 'Bu kullanıcıla sohbet edemezsiniz' });
    }

    // Find existing chat
    let chat = db.chats.find(c =>
      c.userIds.length === 2 &&
      c.userIds.includes(me.id) &&
      c.userIds.includes(targetId)
    );

    if (!chat) {
      chat = {
        id: uid(),
        userIds: [me.id, targetId],
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      db.chats.push(chat);
      save();
    }

    res.json(chat);
  });

  // GET /api/chats - List user's chats
  app.get('/api/chats', auth, (req, res) => {
    const me = req.user;
    const chats = db.chats
      .filter(c => c.userIds.includes(me.id))
      .map(c => {
        const otherId = c.userIds.find(id => id !== me.id);
        const other = db.users.find(u => u.id === otherId);
        const lastMsg = c.messages[c.messages.length - 1] || null;
        return {
          id: c.id,
          otherUser: other ? { id: other.id, name: other.name, avatar: other.avatar || null } : null,
          lastMessage: lastMsg ? {
            type: lastMsg.type,
            content: lastMsg.content,
            musicTrackId: lastMsg.musicTrackId,
            at: lastMsg.at,
            fromMe: lastMsg.userId === me.id
          } : null,
          updatedAt: c.updatedAt
        };
      })
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

    res.json(chats);
  });

  // GET /api/chats/:id/messages - Get chat messages
  app.get('/api/chats/:id/messages', auth, (req, res) => {
    const me = req.user;
    const chat = db.chats.find(c => c.id === req.params.id);
    if (!chat) return res.status(404).json({ error: 'Sohbet bulunamadı' });
    if (!chat.userIds.includes(me.id)) return res.status(403).json({ error: 'Bu sohbete erişiminiz yok' });

    const messages = db.chatMessages
      .filter(m => m.chatId === chat.id)
      .sort((a, b) => a.at - b.at)
      .map(m => ({
        id: m.id,
        type: m.type,
        content: m.content,
        musicTrackId: m.musicTrackId,
        userId: m.userId,
        fromMe: m.userId === me.id,
        at: m.at
      }));

    res.json(messages);
  });

  // POST /api/chats/:id/messages - Send message (text or music)
  app.post('/api/chats/:id/messages', auth, (req, res) => {
    const me = req.user;
    const chat = db.chats.find(c => c.id === req.params.id);
    if (!chat) return res.status(404).json({ error: 'Sohbet bulunamadı' });
    if (!chat.userIds.includes(me.id)) return res.status(403).json({ error: 'Bu sohbete erişiminiz yok' });

    const { type, content, musicTrackId } = req.body;
    // Only allow 'text' or 'music' types
    if (!['text', 'music'].includes(type)) return res.status(400).json({ error: 'Geçersiz mesaj tipi' });
    if (type === 'text' && (!content || content.trim().length === 0)) return res.status(400).json({ error: 'Mesaj boş olamaz' });
    if (type === 'music' && !musicTrackId) return res.status(400).json({ error: 'Müzik ID gerekli' });

    // Verify music track exists (site music only)
    if (type === 'music') {
      const track = db.tracks.find(t => t.id === musicTrackId) || db.ext[musicTrackId];
      if (!track) return res.status(404).json({ error: 'Bu müzik sitemizde bulunamadı' });
    }

    const message = {
      id: uid(),
      chatId: chat.id,
      userId: me.id,
      type,
      content: type === 'text' ? content.trim() : '',
      musicTrackId: type === 'music' ? musicTrackId : null,
      at: Date.now()
    };

    db.chatMessages.push(message);
    chat.messages.push(message);
    chat.updatedAt = Date.now();
    save();

    res.status(201).json(message);
  });

  // GET /api/chats/:id/music-suggestions - Get music tracks to share (user's favs + uploads + popular)
  app.get('/api/chats/:id/music-suggestions', auth, (req, res) => {
    const me = req.user;
    const chat = db.chats.find(c => c.id === req.params.id);
    if (!chat) return res.status(404).json({ error: 'Sohbet bulunamadı' });
    if (!chat.userIds.includes(me.id)) return res.status(403).json({ error: 'Bu sohbete erişiminiz yok' });

    // User's favorites
    const favTracks = (me.favs || []).map(tid => {
      const t = db.tracks.find(x => x.id === tid) || db.ext[tid];
      return t ? { id: t.id || t.key, title: t.title, artist: t.artist || 'Bilinmiyor', cover: t.cover || t.img, source: 'fav' } : null;
    }).filter(Boolean);

    // User's uploads
    const myTracks = db.tracks
      .filter(t => t.userId === me.id)
      .map(t => ({ id: t.id, title: t.title, artist: me.name, cover: t.cover, source: 'upload' }));

    // Popular community tracks
    const popularTracks = db.tracks
      .filter(t => t.userId !== me.id)
      .sort((a, b) => (b.likes?.length || 0) - (a.likes?.length || 0))
      .slice(0, 20)
      .map(t => {
        const owner = db.users.find(u => u.id === t.userId);
        return { id: t.id, title: t.title, artist: owner?.name || 'Bilinmiyor', cover: t.cover, source: 'popular' };
      });

    res.json([...favTracks, ...myTracks, ...popularTracks]);
  });
};