const crypto = require('crypto');
const storage = require('./storage');

const COOKIE_NAME = 'mc_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 ngày

class AuthService {
  hashPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
    return `${salt}:${derived}`;
  }

  verifyPassword(password, storedHash) {
    if (!storedHash || !storedHash.includes(':')) return false;
    const [salt, keyHex] = storedHash.split(':');
    if (!salt || !keyHex) return false;
    try {
      const keyBuf = Buffer.from(keyHex, 'hex');
      const derivedBuf = crypto.scryptSync(String(password), salt, 64);
      if (keyBuf.length !== derivedBuf.length) return false;
      return crypto.timingSafeEqual(keyBuf, derivedBuf);
    } catch (e) {
      return false;
    }
  }

  signSessionToken(user) {
    const payload = {
      uid: user.id,
      uname: user.username,
      role: user.role || 'user',
      tv: user.tokenVersion || 1,
      exp: Date.now() + SESSION_TTL_MS
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', storage.signingSecret)
      .update(payloadB64)
      .digest('base64url');
    return `${payloadB64}.${sig}`;
  }

  verifySessionToken(token) {
    if (!token || typeof token !== 'string' || !token.includes('.')) return null;
    const [payloadB64, sigB64] = token.split('.');
    if (!payloadB64 || !sigB64) return null;

    try {
      const expectedSig = crypto
        .createHmac('sha256', storage.signingSecret)
        .update(payloadB64)
        .digest('base64url');

      const a = Buffer.from(sigB64);
      const b = Buffer.from(expectedSig);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return null;
      }

      const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
      if (!payload || !payload.uid || !payload.exp || Date.now() > payload.exp) {
        return null;
      }
      return payload;
    } catch (e) {
      return null;
    }
  }

  parseCookies(req) {
    const header = req.headers?.cookie;
    const out = {};
    if (!header) return out;
    header.split(';').forEach(part => {
      const idx = part.indexOf('=');
      if (idx > 0) {
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        try {
          out[k] = decodeURIComponent(v);
        } catch (e) {
          out[k] = v;
        }
      }
    });
    return out;
  }

  extractTokenFromRequest(req) {
    const cookies = this.parseCookies(req);
    if (cookies[COOKIE_NAME]) return cookies[COOKIE_NAME];

    const customHeader = req.headers['x-web-session'];
    if (customHeader) return String(customHeader).trim();

    return null;
  }

  _sessionCookieOptions(req, includeMaxAge = true) {
    const isHttps = req.secure || req.headers?.['x-forwarded-proto'] === 'https';
    const isHfSpace = Boolean(process.env.SPACE_ID);
    const sameSite = isHttps && isHfSpace ? 'none' : 'lax';
    const opts = {
      httpOnly: true,
      sameSite,
      secure: Boolean(isHttps),
      path: '/'
    };
    if (includeMaxAge) {
      opts.maxAge = SESSION_TTL_MS;
    }
    return opts;
  }

  setSessionCookie(req, res, token) {
    res.cookie(COOKIE_NAME, token, this._sessionCookieOptions(req, true));
  }

  clearSessionCookie(req, res) {
    res.clearCookie(COOKIE_NAME, this._sessionCookieOptions(req, false));
  }

  async resolveAuthenticatedUser(req) {
    const rawToken = this.extractTokenFromRequest(req);
    if (!rawToken) return null;
    const payload = this.verifySessionToken(rawToken);
    if (!payload) return null;

    const user = await storage.getUserById(payload.uid);
    if (!user || user.disabled) return null;
    if ((payload.tv || 1) !== (user.tokenVersion || 1)) return null;

    return user;
  }

  sanitizeUser(user) {
    if (!user) return null;
    const activeAcc = (user.discordAccounts || []).find(a => a.id === user.activeDiscordAccountId || a.isActive) || null;
    return {
      id: user.id,
      username: user.username,
      displayName: user.displayName || user.username,
      role: user.role || 'user',
      disabled: Boolean(user.disabled),
      discordCount: (user.discordAccounts || []).length,
      activeDiscordUsername: activeAcc ? activeAcc.username : null,
      steamCount: (user.steamAccounts || []).length,
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt
    };
  }

  async bootstrapAdminFromEnv() {
    const envUser = (process.env.ADMIN_USERNAME || '').trim().toLowerCase();
    const envPass = process.env.ADMIN_PASSWORD || '';
    if (!envUser || !envPass) return;

    const existing = await storage.getUserByUsername(envUser);
    if (existing) {
      if (existing.role !== 'admin') {
        await storage.updateUser(existing.id, { role: 'admin' });
      }
      return;
    }

    const userCount = await storage.getUserCount();
    const created = await storage.createUser({
      username: envUser,
      displayName: envUser,
      passwordHash: this.hashPassword(envPass),
      role: 'admin'
    });

    if (userCount === 0) {
      await storage.importLegacyDataIntoUser(created.id);
    }
    console.log(`[Auth] 👑 Đã khởi tạo tài khoản Admin từ biến môi trường: ${envUser}`);
  }

  async getPublicConfig() {
    const cfg = await storage.getConfig();
    const userCount = await storage.getUserCount();
    return {
      initialized: userCount > 0,
      userCount,
      allowRegistration: cfg?.allowRegistration !== false,
      requireInviteCode: Boolean(cfg?.requireInviteCode && cfg?.inviteCode),
      storageMode: storage.mode,
      pgError: storage.pgError || null
    };
  }

  async register({ username, password, displayName, inviteCode }) {
    const cleanUsername = String(username || '').trim().toLowerCase();
    if (!/^[a-z0-9_.-]{3,32}$/.test(cleanUsername)) {
      throw new Error('Tên đăng nhập phải từ 3–32 ký tự (chỉ gồm chữ thường, số, dấu chấm, gạch dưới hoặc gạch ngang).');
    }
    if (!password || String(password).length < 6) {
      throw new Error('Mật khẩu phải có ít nhất 6 ký tự.');
    }

    const userCount = await storage.getUserCount();
    const isFirstUser = userCount === 0;

    if (!isFirstUser) {
      const cfg = await storage.getConfig();
      if (cfg && cfg.allowRegistration === false) {
        throw new Error('Admin hiện đang tắt chức năng tự đăng ký tài khoản mới.');
      }
      if (cfg && cfg.requireInviteCode && cfg.inviteCode) {
        if (String(inviteCode || '').trim() !== String(cfg.inviteCode).trim()) {
          throw new Error('Mã mời (Invite Code) không chính xác!');
        }
      }
    }

    const existing = await storage.getUserByUsername(cleanUsername);
    if (existing) {
      throw new Error(`Tên đăng nhập "${cleanUsername}" đã tồn tại!`);
    }

    const created = await storage.createUser({
      username: cleanUsername,
      displayName: (displayName || cleanUsername).trim().slice(0, 40),
      passwordHash: this.hashPassword(password),
      role: isFirstUser ? 'admin' : 'user'
    });

    if (isFirstUser) {
      await storage.importLegacyDataIntoUser(created.id);
    }

    const hydrated = await storage.getUserById(created.id);
    const sessionToken = this.signSessionToken(hydrated);
    return { user: hydrated, sessionToken, isFirstAdmin: isFirstUser };
  }

  async login({ username, password }) {
    const cleanUsername = String(username || '').trim().toLowerCase();
    if (!cleanUsername || !password) {
      throw new Error('Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.');
    }

    const user = await storage.getUserByUsername(cleanUsername);
    if (!user || !this.verifyPassword(password, user.passwordHash)) {
      throw new Error('Sai tên đăng nhập hoặc mật khẩu.');
    }

    if (user.disabled) {
      throw new Error('Tài khoản web của bạn đã bị Admin tạm khóa.');
    }

    const updated = await storage.updateUser(user.id, {
      lastLoginAt: new Date().toISOString()
    });

    const sessionToken = this.signSessionToken(updated);
    return { user: updated, sessionToken };
  }

  async changePassword(userId, currentPassword, newPassword) {
    if (!newPassword || String(newPassword).length < 6) {
      throw new Error('Mật khẩu mới phải có ít nhất 6 ký tự.');
    }
    const user = await storage.getUserById(userId);
    if (!user) throw new Error('Không tìm thấy tài khoản.');
    if (!this.verifyPassword(currentPassword, user.passwordHash)) {
      throw new Error('Mật khẩu hiện tại không đúng.');
    }
    const updated = await storage.updateUser(userId, {
      passwordHash: this.hashPassword(newPassword),
      tokenVersion: (user.tokenVersion || 1) + 1
    });
    return { user: updated, sessionToken: this.signSessionToken(updated) };
  }
}

module.exports = new AuthService();
