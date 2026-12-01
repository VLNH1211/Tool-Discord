const storage = require('./storage');
const DiscordGatewayManager = require('./gateway');
const StreamService = require('./streamService');
const AccountVault = require('./accountVault');
const TaskManager = require('./taskManager');
const SteamBoosterService = require('./steamBooster');
const { QuestService } = require('./questService');
const discordClient = require('./discordClient');

class UserContext {
  constructor(userRecord) {
    this.webUserId = userRecord.id;
    this.username = userRecord.username;
    this.gateway = new DiscordGatewayManager();
    this.streamService = new StreamService();
    this.accountVault = new AccountVault({
      webUserId: userRecord.id,
      storage,
      initialAccounts: userRecord.discordAccounts || [],
      activeAccountId: userRecord.activeDiscordAccountId || null
    });
    this.taskManager = new TaskManager({
      webUserId: userRecord.id,
      gateway: this.gateway,
      streamService: this.streamService,
      storage,
      initialPlaytimeStats: userRecord.playtimeStats || {},
      initialSettings: userRecord.settings || {}
    });
    this.steamBooster = new SteamBoosterService({
      webUserId: userRecord.id,
      storage,
      initialSteamAccounts: userRecord.steamAccounts || [],
      initialSteamConfig: userRecord.steamConfig || {},
      isAdmin: userRecord.role === 'admin'
    });
    this.questService = new QuestService({
      webUserId: userRecord.id,
      storage,
      accountVault: this.accountVault,
      streamService: this.streamService,
      initialQuestPrefs: userRecord.runtimePrefs?.questPrefs || {},
      onStatusChange: (payload) => this.taskManager.broadcastEvent('quest_update', payload),
      onLog: (msg, level = 'INFO') => this.taskManager.addLog(msg, level)
    });
    this.taskManager.questService = this.questService;

    this.streamService.onStatusChange = (status, log) => {
      this.taskManager.broadcastEvent('stream_update', status);
      if (log && log.message) {
        this.taskManager.addLog(log.message, (log.type || 'INFO').toUpperCase());
      }
    };
    this.streamService.onLog = (message, type = 'info') => {
      const level = type === 'error' ? 'ERROR' : type === 'warn' ? 'WARN' : 'INFO';
      this.taskManager.addLog(message, level);
    };

    this.gateway.onAuthFailure = async (failedToken, reasonStr) => {
      const matched = this.accountVault.accounts.find(a => a.token === failedToken) || this.accountVault.getActiveAccount();
      if (matched) {
        await this.accountVault.setTokenHealth(matched.id, 'expired', {
          error: `Token hết hạn hoặc mất xác thực Gateway (${reasonStr || '4004'})`
        });
        if (this.accountVault.activeAccountId === matched.id) {
          this.taskManager.setUser(null, null, null);
          this.taskManager.broadcastEvent('user_update', { user: null });
        }
        this.taskManager.broadcastEvent('accounts_update', this.accountVault.getAccounts());
      }
    };

    this.steamBooster.init();
    this._hydratingPromise = null;
    this._initialHydrationAttempted = false;
    this._runtimePrefs = userRecord.runtimePrefs || {};
  }

  async hydrateActiveDiscord({ autoResumeTasks = false } = {}) {
    if (this._hydratingPromise) return this._hydratingPromise;
    this._initialHydrationAttempted = true;

    this._hydratingPromise = (async () => {
      const activeAcc = this.accountVault.getActiveAccount();
      if (!activeAcc || !activeAcc.token) return false;

      if (this.taskManager.user.token === activeAcc.token && this.taskManager.user.analyticsToken) {
        return true;
      }

      try {
        const res = await discordClient.getCurrentUser(activeAcc.token);
        if (res.success && res.data) {
          await this.accountVault.setTokenHealth(activeAcc.id, 'valid', { error: null, profile: res.data });
          this.taskManager.setUser(activeAcc.token, res.data.analytics_token, res.data);
          this.taskManager.broadcastEvent('accounts_update', this.accountVault.getAccounts());
          this.taskManager.addLog(
            `🔐 Đã tự động nạp Discord @${res.data.username} từ tài khoản web "${this.username}".`,
            'SUCCESS'
          );

          if (autoResumeTasks && this._runtimePrefs?.activePlaytime?.running && this._runtimePrefs?.activePlaytime?.config) {
            if (this.taskManager.playtimeTask.status !== 'running') {
              try {
                await this.taskManager.startPlaytime(this._runtimePrefs.activePlaytime.config);
                this.taskManager.addLog('♻️ Đã tự động khôi phục tiến trình cày giờ AFK sau khi máy chủ khởi động lại.', 'INFO');
              } catch (e) {
                this.taskManager.addLog(`⚠️ Không thể tự động khôi phục cày giờ: ${e.message}`, 'WARN');
              }
            }
          }
          return true;
        } else {
          const isExpired = res.status === 401;
          await this.accountVault.setTokenHealth(activeAcc.id, isExpired ? 'expired' : 'error', {
            error: isExpired ? 'Token đã hết hạn hoặc bị đổi mật khẩu (401).' : (res.message || 'Không kiểm tra được token')
          });
          if (isExpired) {
            this.taskManager.setUser(null, null, null);
            this.taskManager.broadcastEvent('user_update', { user: null });
          }
          this.taskManager.broadcastEvent('accounts_update', this.accountVault.getAccounts());
          this.taskManager.addLog(
            `⚠️ Token Discord đã lưu (@${activeAcc.username}) ${isExpired ? 'đã hết hạn/đổi mật khẩu (401)' : `lỗi kết nối (${res.message || res.status})`}. Vui lòng dán Token mới.`,
            isExpired ? 'ERROR' : 'WARN'
          );
          return false;
        }
      } catch (e) {
        await this.accountVault.setTokenHealth(activeAcc.id, 'error', { error: e.message });
        this.taskManager.broadcastEvent('accounts_update', this.accountVault.getAccounts());
        this.taskManager.addLog(`⚠️ Lỗi nạp lại tài khoản Discord @${activeAcc.username}: ${e.message}`, 'WARN');
        return false;
      } finally {
        this._hydratingPromise = null;
      }
    })();

    return this._hydratingPromise;
  }

  destroy() {
    if (this.questService) this.questService.destroy();
    if (this.taskManager) this.taskManager.destroy();
    if (this.steamBooster) this.steamBooster.destroy();
  }
}

class ContextManager {
  constructor() {
    this.contexts = new Map();
  }

  async getContextForUser(userRecord, { hydrateDiscord = true } = {}) {
    if (!userRecord || !userRecord.id) return null;
    let ctx = this.contexts.get(userRecord.id);
    if (!ctx) {
      ctx = new UserContext(userRecord);
      this.contexts.set(userRecord.id, ctx);
    }
    if (hydrateDiscord && !ctx._initialHydrationAttempted && !ctx.taskManager.user.token && ctx.accountVault.getActiveAccount()) {
      await ctx.hydrateActiveDiscord({ autoResumeTasks: false });
    }
    return ctx;
  }

  getExistingContext(webUserId) {
    return this.contexts.get(webUserId) || null;
  }

  async restoreBackgroundContextsOnBoot() {
    try {
      const users = await storage.listUsers();
      for (const u of users) {
        if (u.disabled) continue;
        const shouldAutoBoot =
          Boolean(u.runtimePrefs?.activePlaytime?.running) ||
          Boolean(u.steamConfig?.refreshToken || u.steamConfig?.username) ||
          (u.role === 'admin' && (u.discordAccounts || []).length > 0);

        if (shouldAutoBoot) {
          const ctx = new UserContext(u);
          this.contexts.set(u.id, ctx);
          ctx.hydrateActiveDiscord({ autoResumeTasks: Boolean(u.runtimePrefs?.activePlaytime?.running) }).catch(() => {});
          console.log(`[ContextManager] 🚀 Đã khởi tạo nền cho tài khoản web: ${u.username}`);
        }
      }
    } catch (err) {
      console.warn('[ContextManager] Lỗi khôi phục phiên người dùng khi khởi động:', err.message);
    }
  }

  destroyContext(webUserId) {
    const ctx = this.contexts.get(webUserId);
    if (ctx) {
      ctx.destroy();
      this.contexts.delete(webUserId);
    }
  }

  getStats() {
    let activePlaytimeCount = 0;
    let activeStreamCount = 0;
    let activeSteamCount = 0;
    let activeQuestRunnersCount = 0;
    for (const ctx of this.contexts.values()) {
      if (ctx.taskManager?.playtimeTask?.status === 'running') activePlaytimeCount++;
      if (ctx.streamService?.status?.running) activeStreamCount++;
      if (ctx.steamBooster?.isLoggedOn) activeSteamCount++;
      if (ctx.questService?.getOverviewStatus()?.activeAccounts?.some(a => a.running)) activeQuestRunnersCount++;
    }
    return {
      loadedContexts: this.contexts.size,
      activePlaytimeCount,
      activeStreamCount,
      activeSteamCount,
      activeQuestRunnersCount
    };
  }
}

module.exports = new ContextManager();
