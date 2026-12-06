const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');
const { v4: uuidv4 } = require('uuid');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'web_database.json');
const SECRET_FILE = path.join(DATA_DIR, '.auth_secret');
const LEGACY_ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json');
const LEGACY_PLAYTIME_FILE = path.join(DATA_DIR, 'playtime_stats.json');
const LEGACY_STEAM_CONFIG = path.join(DATA_DIR, 'steam_config.json');
const LEGACY_STEAM_VAULT = path.join(DATA_DIR, 'steam_vault.json');

class StorageService {
  constructor() {
    this.mode = 'file'; // 'postgres' | 'file'
    this.pool = null;
    this.cryptoKey = null;
    this.signingSecret = null;
    this.pgError = null;
    this.fileData = {
      config: {
        allowRegistration: true,
        requireInviteCode: false,
        inviteCode: '',
        maxDiscordPerUser: 10
      },
      users: []
    };
    this.initialized = false;
  }

  async init() {
    if (this.initialized) return;
    fs.mkdirSync(DATA_DIR, { recursive: true });

    const dbUrl = (process.env.DATABASE_URL || '').trim().replace(/^["']|["']$/g, '');
    if (dbUrl) {
      try {
        const isLocal = dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1');
        // Strip channel_binding param if present & let Pool SSL config handle TLS reliably across Neon/Supabase/Render
        const cleanDbUrl = dbUrl.replace(/([?&])channel_binding=[^&]*(&|$)/i, (_, p1, p2) => (p1 === '?' && p2 ? '?' : p2 ? p1 : ''));
        this.pool = new Pool({
          connectionString: cleanDbUrl,
          ssl: isLocal ? false : { rejectUnauthorized: false },
          max: 10,
          idleTimeoutMillis: 30000,
          connectionTimeoutMillis: 10000,
          keepAlive: true
        });
        this.pool.on('error', (poolErr) => {
          this.pgError = poolErr.message;
          console.warn(`[Storage] ⚠️ PostgreSQL idle pool notice: ${poolErr.message}`);
        });
        await this.pool.query('SELECT 1');
        await this._ensurePgSchema();
        this.mode = 'postgres';
        console.log('[Storage] ✅ Đã kết nối PostgreSQL thành công (Dữ liệu bền vững 100% qua các lần cập nhật).');
      } catch (err) {
        this.pgError = err.message;
        console.warn(`[Storage] ⚠️ Không thể kết nối PostgreSQL (${err.message}). Tự động chuyển về lưu trữ file JSON cục bộ.`);
        if (this.pool) {
          try { await this.pool.end(); } catch (_) {}
        }
        this.pool = null;
        this.mode = 'file';
      }
    }

    if (this.mode === 'file') {
      this._loadFileDb();
      console.log('[Storage] 📁 Đang sử dụng cơ sở dữ liệu file JSON bảo mật (data/web_database.json).');
    }

    await this._initSecrets();
    await this._ensureDefaultConfig();

    this.initialized = true;
  }

  async _ensurePgSchema() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS app_config (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS web_users (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        display_name TEXT,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        disabled BOOLEAN NOT NULL DEFAULT FALSE,
        token_version INTEGER NOT NULL DEFAULT 1,
        discord_accounts JSONB NOT NULL DEFAULT '[]'::jsonb,
        active_discord_account_id TEXT,
        steam_accounts JSONB NOT NULL DEFAULT '[]'::jsonb,
        steam_config JSONB NOT NULL DEFAULT '{}'::jsonb,
        playtime_stats JSONB NOT NULL DEFAULT '{}'::jsonb,
        settings JSONB NOT NULL DEFAULT '{}'::jsonb,
        runtime_prefs JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        last_login_at TIMESTAMPTZ
      );
    `);
  }

  _loadFileDb() {
    try {
      if (fs.existsSync(DB_FILE)) {
        const raw = fs.readFileSync(DB_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          this.fileData = {
            config: parsed.config || this.fileData.config,
            users: Array.isArray(parsed.users) ? parsed.users : []
          };
        }
      } else {
        this._saveFileDb();
      }
    } catch (e) {
      console.warn('[Storage] Lỗi đọc web_database.json:', e.message);
    }
  }

  _saveFileDb() {
    const serialized = JSON.stringify(this.fileData, null, 2);
    const tmp = `${DB_FILE}.tmp`;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(tmp, serialized, 'utf-8');
      try {
        fs.renameSync(tmp, DB_FILE);
      } catch (renameErr) {
        // Windows / OneDrive file-sync lock fallback
        fs.writeFileSync(DB_FILE, serialized, 'utf-8');
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
      }
    } catch (e) {
      console.warn('[Storage] Lỗi ghi web_database.json:', e.message);
    }
  }

  async _initSecrets() {
    const envSecret = (process.env.AUTH_SECRET || '').trim();
    if (envSecret) {
      this.signingSecret = envSecret;
      this.cryptoKey = crypto.createHash('sha256').update(envSecret).digest();
      return;
    }

    // Try reading persisted secret from Postgres app_config first
    if (this.mode === 'postgres') {
      const res = await this.pool.query('SELECT value FROM app_config WHERE key = $1', ['system_secrets']);
      if (res.rows.length > 0 && res.rows[0].value?.secret) {
        const persisted = res.rows[0].value.secret;
        this.signingSecret = persisted;
        this.cryptoKey = crypto.createHash('sha256').update(persisted).digest();
        return;
      }
      const generated = crypto.randomBytes(32).toString('hex');
      await this.pool.query(
        'INSERT INTO app_config (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()',
        ['system_secrets', JSON.stringify({ secret: generated })]
      );
      this.signingSecret = generated;
      this.cryptoKey = crypto.createHash('sha256').update(generated).digest();
      return;
    }

    // File mode: persist in data/.auth_secret
    try {
      if (fs.existsSync(SECRET_FILE)) {
        const saved = fs.readFileSync(SECRET_FILE, 'utf-8').trim();
        if (saved.length >= 32) {
          this.signingSecret = saved;
          this.cryptoKey = crypto.createHash('sha256').update(saved).digest();
          return;
        }
      }
      const generated = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(SECRET_FILE, generated, 'utf-8');
      this.signingSecret = generated;
      this.cryptoKey = crypto.createHash('sha256').update(generated).digest();
    } catch (e) {
      const fallback = 'discord-suite-fallback-secret-key-change-me';
      this.signingSecret = fallback;
      this.cryptoKey = crypto.createHash('sha256').update(fallback).digest();
    }
  }

  async _ensureDefaultConfig() {
    const existing = await this.getConfig();
    if (!existing) {
      await this.updateConfig({
        allowRegistration: process.env.ALLOW_REGISTRATION !== 'false',
        requireInviteCode: Boolean(process.env.INVITE_CODE),
        inviteCode: process.env.INVITE_CODE || '',
        maxDiscordPerUser: 10
      });
    }
  }

  // --- ENCRYPTION HELPERS (AES-256-GCM) ---

  encryptSecret(plaintext) {
    if (!plaintext || typeof plaintext !== 'string') return plaintext;
    if (plaintext.startsWith('enc:v1:')) return plaintext;
    try {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', this.cryptoKey, iv);
      const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
    } catch (e) {
      return plaintext;
    }
  }

  decryptSecret(ciphertext) {
    if (!ciphertext || typeof ciphertext !== 'string') return ciphertext;
    if (!ciphertext.startsWith('enc:v1:')) return ciphertext;
    try {
      const parts = ciphertext.split(':');
      if (parts.length !== 5) return '';
      const iv = Buffer.from(parts[2], 'base64');
      const tag = Buffer.from(parts[3], 'base64');
      const data = Buffer.from(parts[4], 'base64');
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.cryptoKey, iv);
      decipher.setAuthTag(tag);
      const dec = Buffer.concat([decipher.update(data), decipher.final()]);
      return dec.toString('utf8');
    } catch (e) {
      return '';
    }
  }

  _hydrateUser(row) {
    if (!row) return null;
    const rawDiscord = row.discord_accounts ?? row.discordAccounts ?? [];
    const discordAccounts = (Array.isArray(rawDiscord) ? rawDiscord : []).map(acc => ({
      ...acc,
      token: this.decryptSecret(acc.token)
    }));

    const rawSteam = row.steam_accounts ?? row.steamAccounts ?? [];
    const steamAccounts = (Array.isArray(rawSteam) ? rawSteam : []).map(acc => ({
      ...acc,
      password: this.decryptSecret(acc.password),
      refreshToken: this.decryptSecret(acc.refreshToken)
    }));

    const rawSteamCfg = row.steam_config ?? row.steamConfig ?? {};
    const steamConfig = {
      ...rawSteamCfg,
      password: this.decryptSecret(rawSteamCfg.password),
      refreshToken: this.decryptSecret(rawSteamCfg.refreshToken)
    };

    return {
      id: row.id,
      username: row.username,
      displayName: row.display_name ?? row.displayName ?? row.username,
      passwordHash: row.password_hash ?? row.passwordHash,
      role: row.role || 'user',
      disabled: Boolean(row.disabled),
      tokenVersion: row.token_version ?? row.tokenVersion ?? 1,
      discordAccounts,
      activeDiscordAccountId: row.active_discord_account_id ?? row.activeDiscordAccountId ?? null,
      steamAccounts,
      steamConfig,
      playtimeStats: row.playtime_stats ?? row.playtimeStats ?? {},
      settings: row.settings ?? {},
      runtimePrefs: this._hydrateRuntimePrefs(row.runtime_prefs ?? row.runtimePrefs ?? {}),
      createdAt: row.created_at ?? row.createdAt,
      lastLoginAt: row.last_login_at ?? row.lastLoginAt ?? null
    };
  }

  _hydrateRuntimePrefs(rawPrefs) {
    const prefs = (rawPrefs && typeof rawPrefs === 'object') ? { ...rawPrefs } : {};
    if (prefs.activeStream && typeof prefs.activeStream === 'object') {
      const nextStream = { ...prefs.activeStream };
      if (nextStream.customViewerTokenEnc) {
        nextStream.customViewerTokenEnc = this.decryptSecret(nextStream.customViewerTokenEnc);
      }
      if (nextStream.config && typeof nextStream.config === 'object') {
        const nextCfg = { ...nextStream.config };
        const encOrPlain = nextCfg.customViewerTokenEnc || nextCfg.customViewerToken || null;
        if (encOrPlain) {
          nextCfg.customViewerToken = this.decryptSecret(encOrPlain);
        }
        delete nextCfg.customViewerTokenEnc;
        nextStream.config = nextCfg;
      }
      prefs.activeStream = nextStream;
    }
    if (prefs.notifications && typeof prefs.notifications === 'object') {
      const nextNotif = { ...prefs.notifications };
      const encOrPlain = nextNotif.webhookUrlEnc || nextNotif.webhookUrl || null;
      nextNotif.webhookUrlEnc = encOrPlain ? this.decryptSecret(encOrPlain) : null;
      delete nextNotif.webhookUrl;
      prefs.notifications = nextNotif;
    }
    return prefs;
  }

  _serializeRuntimePrefs(rawPrefs) {
    const prefs = (rawPrefs && typeof rawPrefs === 'object') ? { ...rawPrefs } : {};
    if (prefs.activeStream && typeof prefs.activeStream === 'object') {
      const nextStream = { ...prefs.activeStream };
      if (nextStream.customViewerToken !== undefined || nextStream.customViewerTokenEnc !== undefined) {
        const rawCustomTok = nextStream.customViewerTokenEnc || nextStream.customViewerToken || null;
        delete nextStream.customViewerToken;
        nextStream.customViewerTokenEnc = rawCustomTok ? this.encryptSecret(String(rawCustomTok)) : null;
      }
      if (nextStream.config && typeof nextStream.config === 'object') {
        const nextCfg = { ...nextStream.config };
        const rawCfgTok = nextCfg.customViewerToken || nextCfg.customViewerTokenEnc || null;
        delete nextCfg.customViewerToken;
        if (rawCfgTok) {
          nextCfg.customViewerTokenEnc = this.encryptSecret(String(rawCfgTok));
        } else {
          nextCfg.customViewerTokenEnc = null;
        }
        nextStream.config = nextCfg;
      }
      prefs.activeStream = nextStream;
    }
    if (prefs.notifications && typeof prefs.notifications === 'object') {
      const nextNotif = { ...prefs.notifications };
      const rawWebhook = nextNotif.webhookUrl || nextNotif.webhookUrlEnc || null;
      delete nextNotif.webhookUrl;
      nextNotif.webhookUrlEnc = rawWebhook ? this.encryptSecret(String(rawWebhook)) : null;
      prefs.notifications = nextNotif;
    }
    return prefs;
  }

  _serializeDiscordAccounts(accounts) {
    return (accounts || []).map(acc => ({
      ...acc,
      token: this.encryptSecret(acc.token)
    }));
  }

  _serializeSteamAccounts(accounts) {
    return (accounts || []).map(acc => ({
      ...acc,
      password: this.encryptSecret(acc.password),
      refreshToken: this.encryptSecret(acc.refreshToken)
    }));
  }

  _serializeSteamConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return {};
    return {
      ...cfg,
      password: this.encryptSecret(cfg.password),
      refreshToken: this.encryptSecret(cfg.refreshToken)
    };
  }

  // --- CONFIG ---

  async getConfig() {
    if (this.mode === 'postgres') {
      const res = await this.pool.query('SELECT value FROM app_config WHERE key = $1', ['auth_policy']);
      return res.rows.length > 0 ? res.rows[0].value : null;
    }
    return this.fileData.config || null;
  }

  async updateConfig(partial) {
    const current = (await this.getConfig()) || {
      allowRegistration: true,
      requireInviteCode: false,
      inviteCode: '',
      maxDiscordPerUser: 10
    };
    const next = { ...current, ...partial };
    if (this.mode === 'postgres') {
      await this.pool.query(
        'INSERT INTO app_config (key, value, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()',
        ['auth_policy', JSON.stringify(next)]
      );
    } else {
      this.fileData.config = next;
      this._saveFileDb();
    }
    return next;
  }

  // --- USER QUERIES ---

  async getUserCount() {
    if (this.mode === 'postgres') {
      const res = await this.pool.query('SELECT COUNT(*)::int AS cnt FROM web_users');
      return res.rows[0].cnt;
    }
    return this.fileData.users.length;
  }

  async listUsers() {
    if (this.mode === 'postgres') {
      const res = await this.pool.query('SELECT * FROM web_users ORDER BY created_at ASC');
      return res.rows.map(r => this._hydrateUser(r));
    }
    return this.fileData.users.map(u => this._hydrateUser(u));
  }

  async getUserById(id) {
    if (!id) return null;
    if (this.mode === 'postgres') {
      const res = await this.pool.query('SELECT * FROM web_users WHERE id = $1', [id]);
      return res.rows.length > 0 ? this._hydrateUser(res.rows[0]) : null;
    }
    const found = this.fileData.users.find(u => u.id === id);
    return found ? this._hydrateUser(found) : null;
  }

  async getUserByUsername(username) {
    if (!username) return null;
    const normalized = String(username).trim().toLowerCase();
    if (this.mode === 'postgres') {
      const res = await this.pool.query('SELECT * FROM web_users WHERE LOWER(username) = $1', [normalized]);
      return res.rows.length > 0 ? this._hydrateUser(res.rows[0]) : null;
    }
    const found = this.fileData.users.find(u => u.username.toLowerCase() === normalized);
    return found ? this._hydrateUser(found) : null;
  }

  async createUser({ username, displayName, passwordHash, role = 'user' }) {
    const id = uuidv4().slice(0, 12);
    const normalized = String(username).trim().toLowerCase();
    const now = new Date().toISOString();

    const userRecord = {
      id,
      username: normalized,
      displayName: (displayName || username).trim(),
      passwordHash,
      role,
      disabled: false,
      tokenVersion: 1,
      discordAccounts: [],
      activeDiscordAccountId: null,
      steamAccounts: [],
      steamConfig: {},
      playtimeStats: {},
      settings: {},
      runtimePrefs: {},
      createdAt: now,
      lastLoginAt: now
    };

    if (this.mode === 'postgres') {
      await this.pool.query(
        `INSERT INTO web_users (
          id, username, display_name, password_hash, role, disabled, token_version,
          discord_accounts, active_discord_account_id, steam_accounts, steam_config,
          playtime_stats, settings, runtime_prefs, created_at, last_login_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          userRecord.id,
          userRecord.username,
          userRecord.displayName,
          userRecord.passwordHash,
          userRecord.role,
          userRecord.disabled,
          userRecord.tokenVersion,
          JSON.stringify([]),
          null,
          JSON.stringify([]),
          JSON.stringify({}),
          JSON.stringify({}),
          JSON.stringify({}),
          JSON.stringify({}),
          now,
          now
        ]
      );
    } else {
      this.fileData.users.push({
        id: userRecord.id,
        username: userRecord.username,
        display_name: userRecord.displayName,
        password_hash: userRecord.passwordHash,
        role: userRecord.role,
        disabled: userRecord.disabled,
        token_version: userRecord.tokenVersion,
        discord_accounts: [],
        active_discord_account_id: null,
        steam_accounts: [],
        steam_config: {},
        playtime_stats: {},
        settings: {},
        runtime_prefs: {},
        created_at: now,
        last_login_at: now
      });
      this._saveFileDb();
    }

    return userRecord;
  }

  async updateUser(userId, updates) {
    const existing = await this.getUserById(userId);
    if (!existing) return null;

    const merged = { ...existing, ...updates };
    const serializedDiscord = this._serializeDiscordAccounts(merged.discordAccounts);
    const serializedSteamAcc = this._serializeSteamAccounts(merged.steamAccounts);
    const serializedSteamCfg = this._serializeSteamConfig(merged.steamConfig);
    const serializedRuntimePrefs = this._serializeRuntimePrefs(merged.runtimePrefs);

    if (this.mode === 'postgres') {
      await this.pool.query(
        `UPDATE web_users SET
          display_name = $2,
          password_hash = $3,
          role = $4,
          disabled = $5,
          token_version = $6,
          discord_accounts = $7,
          active_discord_account_id = $8,
          steam_accounts = $9,
          steam_config = $10,
          playtime_stats = $11,
          settings = $12,
          runtime_prefs = $13,
          last_login_at = $14
        WHERE id = $1`,
        [
          userId,
          merged.displayName,
          merged.passwordHash,
          merged.role,
          Boolean(merged.disabled),
          merged.tokenVersion || 1,
          JSON.stringify(serializedDiscord),
          merged.activeDiscordAccountId || null,
          JSON.stringify(serializedSteamAcc),
          JSON.stringify(serializedSteamCfg),
          JSON.stringify(merged.playtimeStats || {}),
          JSON.stringify(merged.settings || {}),
          JSON.stringify(serializedRuntimePrefs),
          merged.lastLoginAt || null
        ]
      );
    } else {
      const idx = this.fileData.users.findIndex(u => u.id === userId);
      if (idx >= 0) {
        this.fileData.users[idx] = {
          id: userId,
          username: merged.username,
          display_name: merged.displayName,
          password_hash: merged.passwordHash,
          role: merged.role,
          disabled: Boolean(merged.disabled),
          token_version: merged.tokenVersion || 1,
          discord_accounts: serializedDiscord,
          active_discord_account_id: merged.activeDiscordAccountId || null,
          steam_accounts: serializedSteamAcc,
          steam_config: serializedSteamCfg,
          playtime_stats: merged.playtimeStats || {},
          settings: merged.settings || {},
          runtime_prefs: serializedRuntimePrefs,
          created_at: merged.createdAt,
          last_login_at: merged.lastLoginAt || null
        };
        this._saveFileDb();
      }
    }

    return this.getUserById(userId);
  }

  async deleteUser(userId) {
    if (this.mode === 'postgres') {
      await this.pool.query('DELETE FROM web_users WHERE id = $1', [userId]);
    } else {
      this.fileData.users = this.fileData.users.filter(u => u.id !== userId);
      this._saveFileDb();
    }
    return true;
  }

  async updateUserRuntimePrefs(userId, patch) {
    if (!userId || !patch || typeof patch !== 'object') return null;
    this._runtimePrefQueue = (this._runtimePrefQueue || Promise.resolve()).then(async () => {
      const existing = await this.getUserById(userId);
      if (!existing) return null;
      return this.updateUser(userId, {
        runtimePrefs: {
          ...(existing.runtimePrefs || {}),
          ...patch,
        },
      });
    });
    return this._runtimePrefQueue;
  }

  // --- LEGACY IMPORT & BACKUP/RESTORE ---

  async importLegacyDataIntoUser(userId) {
    const user = await this.getUserById(userId);
    if (!user) return false;
    let changed = false;

    try {
      if (fs.existsSync(LEGACY_ACCOUNTS_FILE) && user.discordAccounts.length === 0) {
        const legacyAccs = JSON.parse(fs.readFileSync(LEGACY_ACCOUNTS_FILE, 'utf-8'));
        if (Array.isArray(legacyAccs) && legacyAccs.length > 0) {
          user.discordAccounts = legacyAccs;
          const active = legacyAccs.find(a => a.isActive) || legacyAccs[0];
          user.activeDiscordAccountId = active?.id || null;
          changed = true;
        }
      }
    } catch (e) {}

    try {
      if (fs.existsSync(LEGACY_PLAYTIME_FILE) && Object.keys(user.playtimeStats || {}).length === 0) {
        user.playtimeStats = JSON.parse(fs.readFileSync(LEGACY_PLAYTIME_FILE, 'utf-8'));
        changed = true;
      }
    } catch (e) {}

    try {
      if (fs.existsSync(LEGACY_STEAM_VAULT) && user.steamAccounts.length === 0) {
        const legacySteam = JSON.parse(fs.readFileSync(LEGACY_STEAM_VAULT, 'utf-8'));
        if (Array.isArray(legacySteam) && legacySteam.length > 0) {
          user.steamAccounts = legacySteam;
          changed = true;
        }
      }
      if (fs.existsSync(LEGACY_STEAM_CONFIG) && !user.steamConfig?.username) {
        user.steamConfig = JSON.parse(fs.readFileSync(LEGACY_STEAM_CONFIG, 'utf-8'));
        changed = true;
      }
    } catch (e) {}

    if (changed) {
      await this.updateUser(userId, user);
    }
    return changed;
  }

  async exportBackup() {
    const config = await this.getConfig();
    const users = await this.listUsers();
    return {
      version: '4.1.0',
      exportedAt: new Date().toISOString(),
      mode: this.mode,
      config,
      users
    };
  }

  async importBackup(backupData) {
    if (!backupData || !Array.isArray(backupData.users)) {
      throw new Error('File sao lưu không hợp lệ.');
    }
    if (backupData.config) {
      await this.updateConfig(backupData.config);
    }
    let importedCount = 0;
    for (const u of backupData.users) {
      if (!u.id || !u.username || !u.passwordHash) continue;
      const existing = await this.getUserByUsername(u.username);
      if (existing) {
        await this.updateUser(existing.id, {
          displayName: u.displayName || existing.displayName,
          passwordHash: u.passwordHash,
          role: u.role || existing.role,
          disabled: Boolean(u.disabled),
          discordAccounts: Array.isArray(u.discordAccounts) ? u.discordAccounts : existing.discordAccounts,
          activeDiscordAccountId: u.activeDiscordAccountId || existing.activeDiscordAccountId,
          steamAccounts: Array.isArray(u.steamAccounts) ? u.steamAccounts : existing.steamAccounts,
          steamConfig: u.steamConfig || existing.steamConfig,
          playtimeStats: u.playtimeStats || existing.playtimeStats,
          settings: u.settings || existing.settings,
          runtimePrefs: u.runtimePrefs || existing.runtimePrefs || {}
        });
      } else {
        const created = await this.createUser({
          username: u.username,
          displayName: u.displayName,
          passwordHash: u.passwordHash,
          role: u.role || 'user'
        });
        await this.updateUser(created.id, {
          disabled: Boolean(u.disabled),
          discordAccounts: Array.isArray(u.discordAccounts) ? u.discordAccounts : [],
          activeDiscordAccountId: u.activeDiscordAccountId || null,
          steamAccounts: Array.isArray(u.steamAccounts) ? u.steamAccounts : [],
          steamConfig: u.steamConfig || {},
          playtimeStats: u.playtimeStats || {},
          settings: u.settings || {},
          runtimePrefs: u.runtimePrefs || {}
        });
      }
      importedCount++;
    }
    return { importedCount };
  }
}

module.exports = new StorageService();
