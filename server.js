const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_SECRET = process.env.ADMIN_SECRET || 'WhiteMeowAdmin2026';
const GITHUB_REPO = 'WhiteMeovv/lunaris-launcher';
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'lunaris_web_db.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function defaultDb() {
  return {
    siteConfig: {
      wallpaperUrl: '',
      wallpaperBlur: 0,
      wallpaperDim: 0.45,
      updatedBy: 'WhiteMeow',
      updatedAt: new Date().toISOString()
    },
    users: [],
    friendRequests: [],
    messages: []
  };
}

function loadDb() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      return {
        ...defaultDb(),
        ...parsed,
        siteConfig: { ...defaultDb().siteConfig, ...(parsed.siteConfig || {}) }
      };
    }
  } catch (e) {
    console.error('Ошибка чтения БД:', e);
  }
  return defaultDb();
}

function saveDb(db) {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
}

function hashPassword(password, salt) {
  return crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
}

function formatRuDateTime(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} в ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatShortTime(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function touchUserActivity(user) {
  const now = Math.floor(Date.now() / 1000);
  user.lastSeenTs = now;
  const today = todayIso();
  if (!Array.isArray(user.activeDays)) user.activeDays = [];
  if (!user.activeDays.includes(today)) {
    user.activeDays.push(today);
  }
}

function computeDaysInLauncher(user) {
  const now = Math.floor(Date.now() / 1000);
  const reg = user.registeredTs || now;
  return Math.max(1, Math.floor((now - reg) / 86400) + 1);
}

function isUserOnline(user) {
  const now = Math.floor(Date.now() / 1000);
  return Boolean(user.lastSeenTs && now - user.lastSeenTs < 180);
}

function buildFriendsForUser(db, userId) {
  const user = db.users.find((u) => u.id === userId);
  if (!user || !Array.isArray(user.friends)) return [];

  const list = user.friends
    .map((fid) => db.users.find((u) => u.id === fid))
    .filter(Boolean)
    .map((f) => {
      const thread = db.messages.filter(
        (m) =>
          (m.fromId === userId && m.toId === f.id) ||
          (m.fromId === f.id && m.toId === userId)
      );
      const lastMsg = thread.length ? thread[thread.length - 1] : null;
      const unreadCount = thread.filter((m) => m.toId === userId && !m.read).length;

      return {
        id: f.id,
        username: f.username,
        name: f.fullName || f.username,
        avatar_url: f.avatarUrl || '',
        game_nick: f.gameNick || f.username,
        status: isUserOnline(f) ? 'В сети' : 'Не в сети',
        online: isUserOnline(f),
        last_message: lastMsg ? (lastMsg.fromId === userId ? `Вы: ${lastMsg.text}` : lastMsg.text) : '',
        last_message_time: lastMsg ? (lastMsg.shortTime || lastMsg.createdAt || '') : '',
        last_message_ts: lastMsg ? (lastMsg.ts || 0) : 0,
        unread_count: unreadCount
      };
    });

  list.sort((a, b) => (b.last_message_ts || 0) - (a.last_message_ts || 0));
  return list;
}

function sanitizeUserPublic(db, user, viewerId = null) {
  let relation = 'none';
  if (viewerId && viewerId !== user.id) {
    const viewer = db.users.find((u) => u.id === viewerId);
    if (viewer && Array.isArray(viewer.friends) && viewer.friends.includes(user.id)) {
      relation = 'friend';
    } else {
      const outReq = db.friendRequests.find(
        (r) => r.fromId === viewerId && r.toId === user.id && r.status === 'pending'
      );
      const inReq = db.friendRequests.find(
        (r) => r.fromId === user.id && r.toId === viewerId && r.status === 'pending'
      );
      if (outReq) relation = 'outgoing';
      else if (inReq) relation = 'incoming';
    }
  }

  return {
    id: user.id,
    username: user.username,
    fullName: user.fullName || user.username,
    avatarUrl: user.avatarUrl || '',
    birthDate: user.birthDate || '',
    bio: user.bio || '',
    gameNick: user.gameNick || user.username,
    registeredAt: user.registeredAt,
    registeredTs: user.registeredTs,
    lunacoins: user.lunacoins || 0,
    daysInLauncher: computeDaysInLauncher(user),
    activeDaysCount: (user.activeDays || []).length || 1,
    links: user.links || { telegram: '', discord: '', youtube: '', website: '' },
    isAdmin: Boolean(user.isAdmin),
    online: isUserOnline(user),
    relation
  };
}

function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : (req.query.token || '').trim();
  if (!token) {
    return res.status(401).json({ error: 'Требуется авторизация' });
  }
  const db = loadDb();
  const user = db.users.find((u) => u.token === token);
  if (!user) {
    return res.status(401).json({ error: 'Недействительный токен сессии' });
  }
  touchUserActivity(user);
  saveDb(db);
  req.db = db;
  req.user = user;
  next();
}

/* КОНФИГУРАЦИЯ САЙТА И ФОН АДМИНИСТРАТОРА */
app.get('/api/site-config', (req, res) => {
  const db = loadDb();
  res.json(db.siteConfig);
});

app.post('/api/admin/wallpaper', (req, res) => {
  const db = loadDb();
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const user = token ? db.users.find((u) => u.token === token) : null;
  const providedSecret = (req.body.adminSecret || '').trim();

  const allowed = (user && user.isAdmin) || (providedSecret && providedSecret === ADMIN_SECRET);
  if (!allowed) {
    return res.status(403).json({ error: 'Изменение фона доступно только владельцу сайта (WhiteMeow)' });
  }

  const { wallpaperUrl, wallpaperBlur, wallpaperDim } = req.body;
  if (typeof wallpaperUrl === 'string') db.siteConfig.wallpaperUrl = wallpaperUrl.trim();
  if (typeof wallpaperBlur === 'number') db.siteConfig.wallpaperBlur = Math.max(0, Math.min(30, wallpaperBlur));
  if (typeof wallpaperDim === 'number') db.siteConfig.wallpaperDim = Math.max(0.05, Math.min(0.9, wallpaperDim));
  db.siteConfig.updatedBy = user ? user.username : 'WhiteMeow';
  db.siteConfig.updatedAt = new Date().toISOString();
  saveDb(db);

  res.json({ ok: true, siteConfig: db.siteConfig });
});

/* GITHUB RELEASES */
let releaseCache = { ts: 0, data: null };

app.get('/api/github/latest-release', async (req, res) => {
  const fallback = {
    tag_name: 'v1.7.2',
    name: 'LUNARIS Launcher v1.7.2',
    published_at: new Date().toISOString(),
    download_url: `https://github.com/${GITHUB_REPO}/releases`,
    asset_name: 'GitHub Releases',
    asset_size_mb: null,
    releases_page: `https://github.com/${GITHUB_REPO}/releases`
  };

  if (releaseCache.data && Date.now() - releaseCache.ts < 5 * 60 * 1000) {
    return res.json(releaseCache.data);
  }

  try {
    const resp = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: { 'User-Agent': 'LunarisWebsite/1.0', Accept: 'application/vnd.github+json' }
    });
    if (!resp.ok) return res.json(fallback);
    const json = await resp.json();
    const assets = Array.isArray(json.assets) ? json.assets : [];
    const winInstaller =
      assets.find((a) => /\.exe$/i.test(a.name)) ||
      assets.find((a) => /\.msi$/i.test(a.name)) ||
      assets[0];

    const payload = {
      tag_name: json.tag_name || fallback.tag_name,
      name: json.name || json.tag_name || fallback.name,
      published_at: json.published_at || fallback.published_at,
      download_url: winInstaller ? winInstaller.browser_download_url : fallback.releases_page,
      asset_name: winInstaller ? winInstaller.name : 'Скачать с GitHub',
      asset_size_mb: winInstaller ? (winInstaller.size / (1024 * 1024)).toFixed(1) : null,
      releases_page: `https://github.com/${GITHUB_REPO}/releases`
    };
    releaseCache = { ts: Date.now(), data: payload };
    res.json(payload);
  } catch (e) {
    res.json(fallback);
  }
});

/* РЕГИСТРАЦИЯ И АВТОРИЗАЦИЯ */
app.post('/api/auth/register', (req, res) => {
  const { username, password, fullName, birthDate, gameNick } = req.body || {};
  const cleanUser = String(username || '').trim();
  const cleanPass = String(password || '');

  if (cleanUser.length < 3 || cleanUser.length > 24) {
    return res.status(400).json({ error: 'Логин должен быть от 3 до 24 символов' });
  }
  if (!/^[a-zA-Z0-9_.-]+$/.test(cleanUser)) {
    return res.status(400).json({ error: 'Логин может содержать только латиницу, цифры и _ . -' });
  }
  if (cleanPass.length < 4) {
    return res.status(400).json({ error: 'Пароль должен быть не короче 4 символов' });
  }

  const db = loadDb();
  if (db.users.some((u) => u.username.toLowerCase() === cleanUser.toLowerCase())) {
    return res.status(409).json({ error: 'Пользователь с таким логином уже зарегистрирован' });
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashPassword(cleanPass, salt);
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();
  const nowTs = Math.floor(now.getTime() / 1000);
  const isOwner = ['whitemeovv', 'whitemeow'].includes(cleanUser.toLowerCase());

  const newUser = {
    id: 'usr_' + crypto.randomBytes(6).toString('hex'),
    username: cleanUser,
    fullName: String(fullName || cleanUser).trim(),
    avatarUrl: '',
    birthDate: String(birthDate || '').trim(),
    bio: '',
    gameNick: String(gameNick || cleanUser).trim(),
    registeredAt: formatRuDateTime(now),
    registeredTs: nowTs,
    lastSeenTs: nowTs,
    activeDays: [todayIso()],
    lastDailyBonusDate: '',
    lunacoins: 100,
    friends: [],
    links: { telegram: '', discord: '', youtube: '', website: '' },
    isAdmin: isOwner,
    salt,
    passwordHash,
    token
  };

  db.users.push(newUser);
  saveDb(db);

  res.json({
    token,
    profile: sanitizeUserPublic(db, newUser, newUser.id),
    friends: []
  });
});

app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  const cleanUser = String(username || '').trim();
  const cleanPass = String(password || '');

  const db = loadDb();
  const user = db.users.find((u) => u.username.toLowerCase() === cleanUser.toLowerCase());
  if (!user) return res.status(401).json({ error: 'Неверный логин или пароль' });

  const checkHash = hashPassword(cleanPass, user.salt);
  if (checkHash !== user.passwordHash) {
    return res.status(401).json({ error: 'Неверный логин или пароль' });
  }

  if (!user.token) user.token = crypto.randomBytes(32).toString('hex');
  touchUserActivity(user);
  saveDb(db);

  res.json({
    token: user.token,
    profile: sanitizeUserPublic(db, user, user.id),
    friends: buildFriendsForUser(db, user.id)
  });
});

/* ПРОФИЛЬ ПОЛЬЗОВАТЕЛЯ */
app.get('/api/me', authMiddleware, (req, res) => {
  const { db, user } = req;
  const friends = buildFriendsForUser(db, user.id);
  const incomingRequests = db.friendRequests
    .filter((r) => r.toId === user.id && r.status === 'pending')
    .map((r) => {
      const from = db.users.find((u) => u.id === r.fromId);
      return from
        ? {
            requestId: r.id,
            user: sanitizeUserPublic(db, from, user.id),
            createdAt: r.createdAt
          }
        : null;
    })
    .filter(Boolean);

  const unreadByFriend = {};
  for (const f of friends) {
    if (f.unread_count > 0) unreadByFriend[f.id] = f.unread_count;
  }

  res.json({
    profile: sanitizeUserPublic(db, user, user.id),
    friends,
    incomingRequests,
    unreadByFriend
  });
});

app.put('/api/me', authMiddleware, (req, res) => {
  const { db, user } = req;
  const { fullName, avatarUrl, birthDate, bio, gameNick, links } = req.body || {};

  if (typeof fullName === 'string' && fullName.trim()) user.fullName = fullName.trim().slice(0, 48);
  if (typeof avatarUrl === 'string') user.avatarUrl = avatarUrl.trim();
  if (typeof birthDate === 'string') user.birthDate = birthDate.trim();
  if (typeof bio === 'string') user.bio = bio.trim().slice(0, 400);
  if (typeof gameNick === 'string' && gameNick.trim()) user.gameNick = gameNick.trim().slice(0, 32);
  if (links && typeof links === 'object') {
    user.links = {
      telegram: String(links.telegram || '').trim().slice(0, 120),
      discord: String(links.discord || '').trim().slice(0, 120),
      youtube: String(links.youtube || '').trim().slice(0, 160),
      website: String(links.website || '').trim().slice(0, 160)
    };
  }

  saveDb(db);
  res.json({
    profile: sanitizeUserPublic(db, user, user.id),
    friends: buildFriendsForUser(db, user.id)
  });
});

app.post('/api/me/daily-bonus', authMiddleware, (req, res) => {
  const { db, user } = req;
  const today = todayIso();
  if (user.lastDailyBonusDate === today) {
    return res.status(400).json({ error: 'Сегодняшний бонус уже получен! Возвращайся завтра.' });
  }
  user.lastDailyBonusDate = today;
  user.lunacoins = (user.lunacoins || 0) + 25;
  saveDb(db);
  res.json({
    ok: true,
    lunacoins: user.lunacoins,
    profile: sanitizeUserPublic(db, user, user.id)
  });
});

/* КАТАЛОГ ПОЛЬЗОВАТЕЛЕЙ И ДРУЗЬЯ */
app.get('/api/users', authMiddleware, (req, res) => {
  const { db, user } = req;
  const q = String(req.query.q || '').trim().toLowerCase();
  const list = db.users
    .filter((u) => u.id !== user.id)
    .filter((u) => {
      if (!q) return true;
      return (
        u.username.toLowerCase().includes(q) ||
        (u.fullName || '').toLowerCase().includes(q) ||
        (u.gameNick || '').toLowerCase().includes(q)
      );
    })
    .map((u) => sanitizeUserPublic(db, u, user.id));

  res.json({ users: list });
});

app.post('/api/friends/request', authMiddleware, (req, res) => {
  const { db, user } = req;
  const targetId = String(req.body.targetUserId || '').trim();
  if (!targetId || targetId === user.id) {
    return res.status(400).json({ error: 'Некорректный пользователь' });
  }
  const target = db.users.find((u) => u.id === targetId);
  if (!target) return res.status(404).json({ error: 'Пользователь не найден' });

  if (!Array.isArray(user.friends)) user.friends = [];
  if (!Array.isArray(target.friends)) target.friends = [];

  if (user.friends.includes(target.id)) {
    return res.json({ ok: true, status: 'already_friends' });
  }

  const reverseReq = db.friendRequests.find(
    (r) => r.fromId === target.id && r.toId === user.id && r.status === 'pending'
  );
  if (reverseReq) {
    reverseReq.status = 'accepted';
    if (!user.friends.includes(target.id)) user.friends.push(target.id);
    if (!target.friends.includes(user.id)) target.friends.push(user.id);
    saveDb(db);
    return res.json({ ok: true, status: 'accepted' });
  }

  const existing = db.friendRequests.find(
    (r) => r.fromId === user.id && r.toId === target.id && r.status === 'pending'
  );
  if (!existing) {
    db.friendRequests.push({
      id: 'req_' + crypto.randomBytes(5).toString('hex'),
      fromId: user.id,
      toId: target.id,
      status: 'pending',
      createdAt: formatRuDateTime()
    });
    saveDb(db);
  }

  res.json({ ok: true, status: 'pending' });
});

app.post('/api/friends/accept', authMiddleware, (req, res) => {
  const { db, user } = req;
  const requestId = String(req.body.requestId || '').trim();
  const reqObj = db.friendRequests.find(
    (r) => r.id === requestId && r.toId === user.id && r.status === 'pending'
  );
  if (!reqObj) return res.status(404).json({ error: 'Заявка не найдена' });

  const sender = db.users.find((u) => u.id === reqObj.fromId);
  reqObj.status = 'accepted';

  if (sender) {
    if (!Array.isArray(user.friends)) user.friends = [];
    if (!Array.isArray(sender.friends)) sender.friends = [];
    if (!user.friends.includes(sender.id)) user.friends.push(sender.id);
    if (!sender.friends.includes(user.id)) sender.friends.push(user.id);
  }

  saveDb(db);
  res.json({ ok: true, friends: buildFriendsForUser(db, user.id) });
});

app.post('/api/friends/decline', authMiddleware, (req, res) => {
  const { db, user } = req;
  const requestId = String(req.body.requestId || '').trim();
  const reqObj = db.friendRequests.find(
    (r) => r.id === requestId && r.toId === user.id && r.status === 'pending'
  );
  if (reqObj) {
    reqObj.status = 'declined';
    saveDb(db);
  }
  res.json({ ok: true });
});

app.post('/api/friends/remove', authMiddleware, (req, res) => {
  const { db, user } = req;
  const friendId = String(req.body.friendId || '').trim();
  user.friends = (user.friends || []).filter((id) => id !== friendId);
  const friend = db.users.find((u) => u.id === friendId);
  if (friend) {
    friend.friends = (friend.friends || []).filter((id) => id !== user.id);
  }
  saveDb(db);
  res.json({ ok: true, friends: buildFriendsForUser(db, user.id) });
});

/* МЕССЕНДЖЕР МЕЖДУ ДРУЗЬЯМИ */
app.get('/api/chat/:friendId', authMiddleware, (req, res) => {
  const { db, user } = req;
  const friendId = req.params.friendId;
  if (!(user.friends || []).includes(friendId)) {
    return res.status(403).json({ error: 'Переписка доступна только между друзьями' });
  }

  let changed = false;
  const thread = db.messages
    .filter(
      (m) =>
        (m.fromId === user.id && m.toId === friendId) ||
        (m.fromId === friendId && m.toId === user.id)
    )
    .map((m) => {
      if (m.toId === user.id && !m.read) {
        m.read = true;
        changed = true;
      }
      return m;
    });

  if (changed) saveDb(db);
  res.json({ myId: user.id, messages: thread.slice(-200) });
});

app.post('/api/chat/:friendId', authMiddleware, (req, res) => {
  const { db, user } = req;
  const friendId = req.params.friendId;
  if (!(user.friends || []).includes(friendId)) {
    return res.status(403).json({ error: 'Переписка доступна только между друзьями' });
  }

  const text = String(req.body.text || '').trim();
  if (!text) return res.status(400).json({ error: 'Пустое сообщение' });

  const now = new Date();
  const msg = {
    id: 'msg_' + crypto.randomBytes(6).toString('hex'),
    fromId: user.id,
    toId: friendId,
    text: text.slice(0, 1000),
    createdAt: formatRuDateTime(now),
    shortTime: formatShortTime(now),
    ts: Date.now(),
    read: false
  };

  db.messages.push(msg);
  saveDb(db);
  res.json({ ok: true, message: msg });
});

/* ИНТЕГРАЦИЯ С ЛАУНЧЕРОМ LUNARIS */
app.get('/api/launcher/build-callback', authMiddleware, (req, res) => {
  const { db, user } = req;
  const redirectUri = String(req.query.redirect_uri || '').trim();
  if (!redirectUri) {
    return res.status(400).json({ error: 'Не указан redirect_uri от лаунчера' });
  }

  const friendsForLauncher = buildFriendsForUser(db, user.id);

  const params = new URLSearchParams({
    token: user.token,
    uid: user.id,
    full_name: user.fullName || user.username,
    avatar_url: user.avatarUrl || '',
    birth_date: user.birthDate || '',
    bio: user.bio || '',
    game_nick: user.gameNick || user.username,
    registered_at: user.registeredAt,
    registered_ts: String(user.registeredTs),
    lunacoins: String(user.lunacoins || 0),
    tg: user.links?.telegram || '',
    ds: user.links?.discord || '',
    yt: user.links?.youtube || '',
    web: user.links?.website || '',
    friends_json: JSON.stringify(friendsForLauncher)
  });

  const sep = redirectUri.includes('?') ? '&' : '?';
  res.json({ callbackUrl: `${redirectUri}${sep}${params.toString()}` });
});

app.get('/api/launcher/sync', authMiddleware, (req, res) => {
  const { db, user } = req;
  const friendsForLauncher = buildFriendsForUser(db, user.id);

  res.json({
    uid: user.id,
    full_name: user.fullName || user.username,
    avatar_url: user.avatarUrl || '',
    birth_date: user.birthDate || '',
    bio: user.bio || '',
    game_nick: user.gameNick || user.username,
    registered_at: user.registeredAt,
    registered_ts: user.registeredTs,
    lunacoins: user.lunacoins || 0,
    links: user.links || {},
    friends: friendsForLauncher
  });
});

app.get('/auth/launcher', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`LUNARIS Website запущен на http://localhost:${PORT}`);
});