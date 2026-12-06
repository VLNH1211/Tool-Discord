const { v4: uuidv4 } = require('uuid');

class AccountVault {
  constructor({ webUserId, storage, initialAccounts = [], activeAccountId = null, onTokenHealthChange = null }) {
    this.webUserId = webUserId;
    this.storage = storage;
    this.onTokenHealthChange = typeof onTokenHealthChange === 'function' ? onTokenHealthChange : null;
    this.accounts = Array.isArray(initialAccounts) ? initialAccounts.map(a => ({ ...a })) : [];
    this.activeAccountId = activeAccountId || null;
    this._saveQueue = Promise.resolve();

    if (this.accounts.length > 0 && !this.accounts.some(a => a.id === this.activeAccountId)) {
      const marked = this.accounts.find(a => a.isActive);
      this.activeAccountId = marked ? marked.id : this.accounts[0].id;
    }
    this.accounts.forEach(a => {
      a.isActive = (a.id === this.activeAccountId);
      if (!a.tokenStatus) a.tokenStatus = 'unknown';
      if (a.tokenError === undefined) a.tokenError = null;
      if (a.lastCheckedAt === undefined) a.lastCheckedAt = null;
    });
  }

  save() {
    if (!this.storage || !this.webUserId) return Promise.resolve();
    const snapshotAccounts = this.accounts.map(a => ({ ...a }));
    const snapshotActiveId = this.activeAccountId;

    this._saveQueue = this._saveQueue
      .then(() =>
        this.storage.updateUser(this.webUserId, {
          discordAccounts: snapshotAccounts,
          activeDiscordAccountId: snapshotActiveId
        })
      )
      .catch(err => {
        console.warn(`[AccountVault:${this.webUserId}] Failed to save to storage:`, err.message);
      });

    return this._saveQueue;
  }

  _maskToken(token) {
    if (!token || typeof token !== 'string') return '';
    if (token.length <= 12) return '***';
    return `${token.slice(0, 6)}...${token.slice(-6)}`;
  }

  getAccounts() {
    return this.accounts.map(acc => ({
      id: acc.id,
      label: acc.label || acc.username,
      username: acc.username,
      global_name: acc.global_name,
      avatar: acc.avatar,
      userId: acc.userId,
      email: acc.email || null,
      phone: acc.phone || null,
      verified: acc.verified !== undefined ? acc.verified : null,
      hasToken: Boolean(acc.token),
      tokenPreview: this._maskToken(acc.token),
      tokenStatus: acc.tokenStatus || 'unknown',
      tokenError: acc.tokenError || null,
      lastCheckedAt: acc.lastCheckedAt || null,
      isActive: acc.id === this.activeAccountId,
      addedAt: acc.addedAt
    }));
  }

  async setTokenHealth(id, status, { error = null, profile = null } = {}) {
    const acc = this.accounts.find(a => a.id === id);
    if (!acc) return null;

    acc.tokenStatus = status; // 'valid' | 'expired' | 'error' | 'unknown'
    acc.tokenError = error || null;
    acc.lastCheckedAt = new Date().toISOString();

    if (profile && typeof profile === 'object') {
      if (profile.username) acc.username = profile.username;
      acc.global_name = profile.global_name || profile.username || acc.global_name;
      if (profile.avatar !== undefined) acc.avatar = profile.avatar;
      if (profile.email !== undefined) acc.email = profile.email;
      if (profile.phone !== undefined) acc.phone = profile.phone;
      if (profile.verified !== undefined) acc.verified = profile.verified;
    }

    await this.save();
    if (typeof this.onTokenHealthChange === 'function') {
      try {
        this.onTokenHealthChange(acc, status, error);
      } catch {}
    }
    return this.getAccounts().find(a => a.id === id) || null;
  }

  getAccountById(id) {
    return this.accounts.find(a => a.id === id);
  }

  getAccount(id) {
    return this.getAccountById(id);
  }

  getActiveAccount() {
    return this.accounts.find(a => a.id === this.activeAccountId) || this.accounts[0] || null;
  }

  async addOrUpdateAccount(token, profile, label = 'Tài khoản chính', makeActive = true) {
    const cleanToken = (token || '').trim().replace(/^['"]|['"]$/g, '').replace(/^(Authorization:|Bearer|Bot)\s+/i, '').trim();
    const existingIndex = this.accounts.findIndex(a => a.userId === profile.id || a.token === cleanToken);

    const accountObj = {
      id: existingIndex >= 0 ? this.accounts[existingIndex].id : uuidv4().slice(0, 8),
      token: cleanToken,
      userId: profile.id,
      username: profile.username,
      global_name: profile.global_name || profile.username,
      avatar: profile.avatar,
      email: profile.email || null,
      phone: profile.phone || null,
      verified: profile.verified !== undefined ? profile.verified : null,
      label: label || (existingIndex >= 0 ? this.accounts[existingIndex].label : null) || profile.username,
      addedAt: existingIndex >= 0 ? (this.accounts[existingIndex].addedAt || new Date().toISOString()) : new Date().toISOString(),
      tokenStatus: 'valid',
      tokenError: null,
      lastCheckedAt: new Date().toISOString(),
      isActive: makeActive ? true : (existingIndex >= 0 ? this.accounts[existingIndex].isActive : false)
    };

    if (makeActive) {
      this.accounts.forEach(a => { a.isActive = false; });
      accountObj.isActive = true;
      this.activeAccountId = accountObj.id;
    }

    if (existingIndex >= 0) {
      this.accounts[existingIndex] = accountObj;
    } else {
      this.accounts.push(accountObj);
    }

    if (!this.activeAccountId && this.accounts.length > 0) {
      this.activeAccountId = this.accounts[0].id;
      this.accounts[0].isActive = true;
    }

    await this.save();
    return {
      ...accountObj,
      token: undefined,
      hasToken: Boolean(accountObj.token),
      tokenPreview: this._maskToken(accountObj.token)
    };
  }

  async setActiveAccount(id) {
    const found = this.accounts.find(a => a.id === id);
    if (!found) return null;

    this.accounts.forEach(a => { a.isActive = (a.id === id); });
    this.activeAccountId = id;
    await this.save();
    return found;
  }

  async removeAccount(id) {
    this.accounts = this.accounts.filter(a => a.id !== id);
    if (this.activeAccountId === id) {
      this.activeAccountId = this.accounts.length > 0 ? this.accounts[0].id : null;
      if (this.activeAccountId) {
        const newActive = this.accounts.find(a => a.id === this.activeAccountId);
        if (newActive) newActive.isActive = true;
      }
    }
    await this.save();
    return true;
  }
}

module.exports = AccountVault;
