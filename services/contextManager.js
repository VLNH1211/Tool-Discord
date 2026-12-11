const storage = require('./storage');
const DiscordGatewayManager = require('./gateway');
const StreamService = require('./streamService');
const AccountVault = require('./accountVault');
const TaskManager = require('./taskManager');
const SteamBoosterService = require('./steamBooster');
const { QuestService } = require('./questService');
const { WebhookService } = require('./webhookService');
const discordClient = require('./discordClient');

function isCloudSafeMode() {
  return Boolean(process.env.RENDER || process.env.CLOUD_SAFE_MODE === 'true');
}

class UserContext {
  constructor(userRecord) {
    this.webUserId = userRecord.id;
    this.username = userRecord.username;
    this.gateway = new DiscordGatewayManager();
    this.streamService = new StreamService();
    this.webhookService = new WebhookService({
      webUserId: userRecord.id,
      storage,
      initialConfig: userRecord.runtimePrefs?.notifications || {},
    });
    this.streamService.webhookService = this.webhookService;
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
      webhookService: this.webhookService,
      initialQuestPrefs: userRecord.runtimePrefs?.questPrefs || {},
      initialAutopilotPrefs: userRecord.runtimePrefs?.questAutopilot || {},
      hasActiveRelayClients: () => Boolean(this.taskManager?.sseClients?.size > 0),
      onRelayRequest: (payload) => this.taskManager.broadcastEvent('quest_relay_request', payload),
      onStatusChange: (payload) => this.taskManager.broadcastEvent('quest_update', payload),
      onLog: (msg, level = 'INFO') => this.taskManager.addLog(msg, level)
    });
    this.taskManager.questService = this.questService;
    this.taskManager.webhookService = this.webhookService;
    this.webhookService.onLog = (msg, level = 'INFO') => this.taskManager.addLog(msg, level);
    this.accountVault.onTokenHealthChange = (acc, status, errMsg) => {
      if (status === 'expired' && this.webhookService) {
        this.webhookService.notify({
          eventType: 'tokenExpired',
          dedupeKey: `token_expired:${acc?.id || acc?.userId || acc?.username || 'active'}`,
          cooldownMs: 30 * 60 * 1000,
          title: `🚨 Discord Token Hết Hạn (@${acc?.username || 'unknown'})`,
          description: `Tài khoản **@${acc?.username || 'unknown'}** gặp lỗi xác thực \`401/4004\`. Hãy mở Két Tài Khoản để cập nhật token mới.`,
          color: 0xff0055,
          fields: [
            { name: 'Tài khoản Web', value: this.username, inline: true },
            { name: 'Discord', value: `@${acc?.username || 'unknown'}`, inline: true },
            { name: 'Chi tiết', value: String(errMsg || 'HTTP 401 Unauthorized').slice(0, 200), inline: false },
          ],
        }).catch(() => {});
      }
    };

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
      const cleanFailed = String(failedToken || '').trim();
      const matched = cleanFailed ? this.accountVault.accounts.find(a => a.token === cleanFailed) : null;
      if (matched) {
        await this.accountVault.setTokenHealth(matched.id, 'expired', {
          error: `Token hết hạn hoặc mất xác thực Gateway (${reasonStr || '4004'})`
        });
        if (this.accountVault.activeAccountId === matched.id && this.taskManager?.user?.token === cleanFailed) {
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

      // On cloud hosting when idle (no unattended task auto-resume), hydrate UI from cached Vault record without calling Discord from datacenter IP
      if (isCloudSafeMode() && !autoResumeTasks && activeAcc.userId && activeAcc.username && activeAcc.tokenStatus !== 'expired') {
        this.taskManager.setUser(activeAcc.token, null, {
          id: activeAcc.userId,
          username: activeAcc.username,
          global_name: activeAcc.global_name || activeAcc.username,
          avatar: activeAcc.avatar || null,
          email: activeAcc.email || null,
          phone: activeAcc.phone || null,
          verified: activeAcc.verified ?? null,
        });
        this.taskManager.broadcastEvent('accounts_update', this.accountVault.getAccounts());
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

          if (autoResumeTasks && this._runtimePrefs?.activeStream?.running && this._runtimePrefs?.activeStream?.config) {
            if (!this.streamService.isRunning) {
              const sc = this._runtimePrefs.activeStream.config;
              const streamerAcc = (sc.streamerAccountId && this.accountVault.getAccount(sc.streamerAccountId))
                || this.accountVault.getAccount(activeAcc.id)
                || this.accountVault.getActiveAccount();
              const viewerAcc = sc.viewerAccountId ? this.accountVault.getAccount(sc.viewerAccountId) : null;
              const streamerToken = streamerAcc?.token || activeAcc.token;
              const viewerToken = viewerAcc?.token || sc.customViewerToken || null;
              if (streamerToken && sc.channelId) {
                this.streamService.startStream({
                  streamerToken,
                  viewerToken,
                  guildId: sc.guildId || null,
                  channelId: sc.channelId,
                  resolution: sc.resolution || '320x192',
                  fps: 2,
                  mode: sc.mode || 'aead_dave',
                  gameTitle: sc.gameTitle || 'VALORANT',
                  gameId: sc.gameId || '700136079562375258',
                }).then(() => {
                  this.taskManager.addLog('📺 Đã tự động khôi phục Auto Streamer 24/7 sau khi máy chủ khởi động lại.', 'SUCCESS');
                }).catch((e) => {
                  this.taskManager.addLog(`⚠️ Không thể tự động khôi phục Stream 24/7: ${e.message}`, 'WARN');
                  this.webhookService?.notify({
                    eventType: 'streamAlert',
                    dedupeKey: `stream_autoresume_fail:${sc.channelId}`,
                    cooldownMs: 30 * 60 * 1000,
                    title: '⚠️ Auto-Resume Stream 24/7 Thất Bại',
                    description: `Không thể tự động bật lại Go Live trên kênh \`${sc.channelId}\` sau khi khởi động lại: ${e.message}`,
                    color: 0xffaa00,
                  }).catch(() => {});
                });
              }
            }
          }

          if (autoResumeTasks && this.questService) {
            this.questService.initAutopilotIfEnabled();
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
        const hasAutoStream = Boolean(u.runtimePrefs?.activeStream?.running);
        const hasAutoPlaytime = Boolean(u.runtimePrefs?.activePlaytime?.running);
        const hasQuestAutopilot = Boolean(u.runtimePrefs?.questAutopilot?.enabled);
        const shouldAutoBoot =
          hasAutoPlaytime ||
          hasAutoStream ||
          hasQuestAutopilot ||
          Boolean(u.steamConfig?.refreshToken || u.steamConfig?.username) ||
          (u.role === 'admin' && (u.discordAccounts || []).length > 0);

        if (shouldAutoBoot) {
          const ctx = new UserContext(u);
          this.contexts.set(u.id, ctx);
          ctx.hydrateActiveDiscord({ autoResumeTasks: hasAutoPlaytime || hasAutoStream }).catch(() => {});
          if (hasQuestAutopilot) {
            ctx.questService.initAutopilotIfEnabled();
          }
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
