const axios = require('axios');
const crypto = require('crypto');
const DiscordGatewayManager = require('./gateway');

const DISCORD_API_BASE = 'https://discord.com/api/v9';
const DEFAULT_DESKTOP_BUILD_NUMBER = 688956;
const BUILD_REFRESH_TTL_MS = 6 * 60 * 60 * 1000;

function createRateLimitBucket() {
  return {
    globalCooldownUntil: 0,
    browserRelayPreferredUntil: 0,
    consecutiveGlobal429: 0,
    nextRequestAllowedAt: 0,
    gateQueue: Promise.resolve(),
  };
}

// Shared outbound-IP rate-limit state for all contexts/accounts hitting live Discord from this host process
const SHARED_LIVE_IP_BUCKET = createRateLimitBucket();

// Desktop Electron Client Profile (required by Discord for /quests/@me, /heartbeat, /enroll, /claim-reward)
const DESKTOP_SUPER_PROPERTIES = {
  os: 'Windows',
  browser: 'Discord Client',
  release_channel: 'stable',
  client_version: '1.0.9228',
  os_version: '10.0.26100',
  os_sdk_version: '26100',
  os_arch: 'x64',
  app_arch: 'x64',
  system_locale: 'vi',
  has_client_mods: false,
  browser_user_agent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9228 Chrome/138.0.7204.251 Electron/37.6.0 Safari/537.36',
  browser_version: '37.6.0',
  client_build_number: DEFAULT_DESKTOP_BUILD_NUMBER,
  native_build_number: 72186,
  client_event_source: null,
};

// Mobile iOS Client Profile (used strictly for WATCH_VIDEO_ON_MOBILE /video-progress calls)
const MOBILE_SUPER_PROPERTIES = {
  os: 'iOS',
  browser: 'Discord iOS',
  release_channel: 'stable',
  client_version: '320.0',
  os_version: '18.3',
  os_arch: 'arm64',
  system_locale: 'vi',
  browser_user_agent: 'Discord-iOS/320.0 (iPhone; iOS 18.3; Scale/3.00)',
  browser_version: '320.0',
  client_build_number: 95420,
  native_build_number: 95420,
  client_event_source: null,
};
const MOBILE_SUPER_PROPERTIES_B64 = Buffer.from(JSON.stringify(MOBILE_SUPER_PROPERTIES)).toString('base64');

const TASK_PRIORITY = [
  'WATCH_VIDEO',
  'WATCH_VIDEO_ON_MOBILE',
  'PLAY_ON_DESKTOP',
  'PLAY_ACTIVITY',
  'STREAM_ON_DESKTOP',
];

const SUPPORTED_TASK_TYPES = new Set(TASK_PRIORITY);

const SPEED_PROFILES = {
  safe_human: {
    id: 'safe_human',
    label: 'Chuẩn Người Thật (Khuyên dùng)',
    description: 'Video 30s chạy ~34-37s • Game nhịp chuẩn ~60s/lần • Tối đa 1 Video/lượt',
    enrollDelayRange: [1400, 2800],
    postEnrollDelayRange: [1800, 3200],
    staggerDelayRange: [2200, 3600],
    interQuestCooldownRange: [3500, 7000],
    videoIntervalRange: [9500, 14000],
    playbackFactorRange: [0.92, 0.98],
    completionBufferRange: [2500, 5000],
    heartbeatIntervalRange: [55000, 63000],
    maxConcurrentVideos: 1,
  },
  relaxed_stealth: {
    id: 'relaxed_stealth',
    label: 'Siêu Cẩn Trọng (Chậm rãi)',
    description: 'Video 30s chạy ~37-42s • Game nhịp 60-68s/lần • Nghỉ 6-12s giữa mỗi nhiệm vụ',
    enrollDelayRange: [2200, 4000],
    postEnrollDelayRange: [2500, 4200],
    staggerDelayRange: [3000, 5000],
    interQuestCooldownRange: [6000, 12000],
    videoIntervalRange: [11000, 15500],
    playbackFactorRange: [0.86, 0.93],
    completionBufferRange: [4000, 7000],
    heartbeatIntervalRange: [60000, 68000],
    maxConcurrentVideos: 1,
  },
  balanced_fast: {
    id: 'balanced_fast',
    label: 'Nhịp Nhanh Hợp Lệ (1.0x Thực Tế)',
    description: 'Video 1.0x thực tế • Game nhịp ~45-55s/lần • Không bao giờ vượt tốc',
    enrollDelayRange: [900, 1600],
    postEnrollDelayRange: [1000, 1800],
    staggerDelayRange: [1500, 2500],
    interQuestCooldownRange: [400, 900],
    videoIntervalRange: [7000, 10000],
    playbackFactorRange: [1.0, 1.0],
    completionBufferRange: [1500, 2500],
    heartbeatIntervalRange: [45000, 55000],
    maxConcurrentVideos: 2,
  },
};

function randomBetween(min, max) {
  if (max <= min) return min;
  return min + Math.random() * (max - min);
}

function randomInt(min, max) {
  return Math.floor(randomBetween(min, max + 1));
}

function sleepAbortable(ms, signal) {
  const waitMs = Math.max(0, Math.floor(ms));
  if (signal?.aborted) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve(true);
    }, waitMs);

    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      resolve(false);
    };

    const cleanup = () => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function resolveQuestAssetUrl(questId, rawAsset) {
  if (!rawAsset || typeof rawAsset !== 'string') return null;
  if (rawAsset.startsWith('http://') || rawAsset.startsWith('https://')) {
    return rawAsset;
  }
  if (rawAsset.startsWith('mp:')) {
    return `https://media.discordapp.net/${rawAsset.slice(3)}`;
  }
  if (rawAsset.startsWith('quests/')) {
    return `https://cdn.discordapp.com/${rawAsset}`;
  }
  return `https://cdn.discordapp.com/quests/${questId}/${rawAsset}`;
}

function sanitizeQuestText(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();
  if (!trimmed || /^(placeholder|todo|n\/a)$/i.test(trimmed)) return null;
  return trimmed;
}

class QuestService {
  constructor({ webUserId, storage = null, accountVault, streamService = null, initialQuestPrefs = {}, onStatusChange = null, onLog = null, apiBase = null, httpClient = null, createGateway = null } = {}) {
    this.webUserId = webUserId || 'default';
    this.storage = storage || null;
    this.accountVault = accountVault;
    const _ctorOpts = arguments[0] && typeof arguments[0] === 'object' ? arguments[0] : {};
    this.streamService = streamService;
    this.webhookService = _ctorOpts.webhookService || null;
    this.onStatusChange = onStatusChange;
    this.onLog = onLog;
    this.apiBase = apiBase || DISCORD_API_BASE;
    this.http = httpClient || axios;
    this.createGateway = createGateway || (() => new DiscordGatewayManager());
    this.hasActiveRelayClients =
      typeof _ctorOpts.hasActiveRelayClients === 'function' ? _ctorOpts.hasActiveRelayClients : null;
    this.onRelayRequest = typeof _ctorOpts.onRelayRequest === 'function' ? _ctorOpts.onRelayRequest : null;
    this.enableBrowserRelay = Boolean(_ctorOpts.enableBrowserRelay);
    this.preferBrowserRelay = Boolean(_ctorOpts.preferBrowserRelay);
    this.pendingRelayRequests = new Map();
    this._rateLimitDelays = _ctorOpts.rateLimitDelays || null;
    this._isolatedRateLimitBucket = Boolean(_ctorOpts.isolatedRateLimitBucket);
    this._instanceRateLimitBucket = createRateLimitBucket();
    this._autopilotTimer = null;
    this._autopilotRunning = false;
    this._autopilotAccountDelayMs =
      typeof _ctorOpts.autopilotAccountDelayMs === 'number' ? _ctorOpts.autopilotAccountDelayMs : 1500;
    this._initAutopilotState(_ctorOpts.initialAutopilotPrefs || {});

    // Live Discord desktop build number cache (refreshed lazily when targeting live Discord API)
    this.currentBuildNumber = DEFAULT_DESKTOP_BUILD_NUMBER;
    this._lastBuildCheckAt = 0;
    this._buildCheckPromise = null;

    // Persistent per-WebUser region filter configuration (VN vs All regions + per-account snapshots)
    const savedAllowedByAcc = {};
    if (initialQuestPrefs?.vnAllowedByAccount && typeof initialQuestPrefs.vnAllowedByAccount === 'object') {
      for (const [accId, ids] of Object.entries(initialQuestPrefs.vnAllowedByAccount)) {
        if (Array.isArray(ids) && ids.length > 0) {
          savedAllowedByAcc[String(accId)] = new Set(ids.map(String));
        }
      }
    }

    this.regionPrefs = {
      regionMode: initialQuestPrefs?.regionMode === 'all' ? 'all' : 'vn_only',
      vnAllowedIds: new Set(
        Array.isArray(initialQuestPrefs?.vnAllowedIds) ? initialQuestPrefs.vnAllowedIds.map(String) : []
      ),
      vnBlockedIds: new Set(
        Array.isArray(initialQuestPrefs?.vnBlockedIds) ? initialQuestPrefs.vnBlockedIds.map(String) : []
      ),
      vnSyncedAt: initialQuestPrefs?.vnSyncedAt || null,
      vnSyncSource: initialQuestPrefs?.vnSyncSource || null,
      vnAllowedByAccount: new Map(Object.entries(savedAllowedByAcc)),
      vnSyncedAtByAccount: new Map(
        Object.entries(
          initialQuestPrefs?.vnSyncedAtByAccount && typeof initialQuestPrefs.vnSyncedAtByAccount === 'object'
            ? initialQuestPrefs.vnSyncedAtByAccount
            : {}
        ).map(([k, v]) => [String(k), String(v)])
      ),
      vnSyncSourceByAccount: new Map(
        Object.entries(
          initialQuestPrefs?.vnSyncSourceByAccount && typeof initialQuestPrefs.vnSyncSourceByAccount === 'object'
            ? initialQuestPrefs.vnSyncSourceByAccount
            : {}
        ).map(([k, v]) => [String(k), String(v)])
      ),
    };
    if (this.regionPrefs.vnAllowedIds.size === 0 && this.regionPrefs.vnAllowedByAccount.size > 0) {
      this._recomputeUnionVnAllowedIds();
    }

    // Vault accountId -> persistent session telemetry UUIDs for realistic client headers
    this.accountClientIds = new Map();
    // Vault accountId -> Map<questId, rawQuestObject> imported from user client or direct browser VN probe
    this.syncedQuestsByAccount = new Map();
    this._hydrateSyncedQuestsFromPrefs(initialQuestPrefs?.syncedActiveQuestsByAccount);
    // Vault accountId -> { questAccessSuspendedUntil, questEnrollmentBlockedUntil }
    this.accountRestrictions = new Map();
    // Vault accountId -> Runner state + live jobs
    this.runners = new Map();
    // Vault accountId -> Last normalized quest catalog cache
    this.questCatalogCache = new Map();
    this._destroyed = false;
  }

  _isQuestActiveNotExpired(rawQuest, nowMs = Date.now()) {
    const exp = rawQuest?.config?.expires_at || rawQuest?.config?.expiresAt;
    if (!exp) return true;
    const t = new Date(exp).getTime();
    return Number.isNaN(t) || t > nowMs;
  }

  _selectTopActiveSyncedQuests(rawQuestsIterable, maxCount = 30, nowMs = Date.now()) {
    const active = [];
    for (const item of rawQuestsIterable || []) {
      const coerced = this._coerceImportedQuestToRaw(item);
      if (!coerced || coerced.preview || !this._isQuestActiveNotExpired(coerced, nowMs)) continue;
      active.push(coerced);
    }
    const statusPriority = (q) => {
      const us = q.user_status;
      if (us?.claimed_at) return 2;
      if (us?.completed_at) return 1;
      return 0;
    };
    active.sort((a, b) => statusPriority(a) - statusPriority(b));
    return active.slice(0, maxCount);
  }

  _hydrateSyncedQuestsFromPrefs(savedMap) {
    if (!savedMap || typeof savedMap !== 'object') return;
    const nowMs = Date.now();
    for (const [accId, items] of Object.entries(savedMap)) {
      if (!Array.isArray(items) || items.length === 0) continue;
      const syncMap = new Map();
      for (const coerced of this._selectTopActiveSyncedQuests(items, 30, nowMs)) {
        syncMap.set(coerced.id, coerced);
      }
      if (syncMap.size > 0) {
        this.syncedQuestsByAccount.set(String(accId), syncMap);
      }
    }
  }

  _recomputeUnionVnAllowedIds() {
    const nextUnion = new Set();
    for (const idSet of this.regionPrefs.vnAllowedByAccount.values()) {
      if (!idSet) continue;
      for (const qid of idSet) {
        const s = String(qid);
        if (!this.regionPrefs.vnBlockedIds.has(s)) {
          nextUnion.add(s);
        }
      }
    }
    this.regionPrefs.vnAllowedIds = nextUnion;
  }

  _getEffectiveAllowlist(accountId = null) {
    const accKey = accountId ? String(accountId) : null;
    const accSet = accKey ? this.regionPrefs.vnAllowedByAccount.get(accKey) : null;
    const hasAccountAllowlist = Boolean(accSet && accSet.size > 0);
    return {
      allowSet: hasAccountAllowlist ? accSet : this.regionPrefs.vnAllowedIds,
      hasAccountAllowlist,
    };
  }

  getRegionConfig(accountId = null) {
    const accKey = accountId ? String(accountId) : null;
    const { allowSet, hasAccountAllowlist } = this._getEffectiveAllowlist(accKey);
    const effectiveSyncedAt =
      (accKey && this.regionPrefs.vnSyncedAtByAccount.get(accKey)) || this.regionPrefs.vnSyncedAt;
    const effectiveSyncSource =
      (accKey && this.regionPrefs.vnSyncSourceByAccount.get(accKey)) || this.regionPrefs.vnSyncSource;
    return {
      regionMode: this.regionPrefs.regionMode,
      vnAllowedIds: Array.from(allowSet),
      vnBlockedIds: Array.from(this.regionPrefs.vnBlockedIds),
      vnAllowedCount: allowSet.size,
      vnBlockedCount: this.regionPrefs.vnBlockedIds.size,
      vnSyncedAt: effectiveSyncedAt,
      vnSyncSource: effectiveSyncSource,
      hasVnAllowlist: allowSet.size > 0,
      hasAccountAllowlist,
      globalVnAllowedCount: this.regionPrefs.vnAllowedIds.size,
    };
  }

  async _persistRegionPrefs() {
    if (!this.storage || !this.webUserId) return;
    try {
      const vnAllowedByAccount = {};
      for (const [accId, idSet] of this.regionPrefs.vnAllowedByAccount.entries()) {
        if (idSet && idSet.size > 0) {
          vnAllowedByAccount[accId] = Array.from(idSet);
        }
      }
      const vnSyncedAtByAccount = Object.fromEntries(this.regionPrefs.vnSyncedAtByAccount.entries());
      const vnSyncSourceByAccount = Object.fromEntries(this.regionPrefs.vnSyncSourceByAccount.entries());

      const nowMs = Date.now();
      const syncedActiveQuestsByAccount = {};
      for (const [accId, syncMap] of this.syncedQuestsByAccount.entries()) {
        if (!syncMap || syncMap.size === 0) continue;
        const activeList = this._selectTopActiveSyncedQuests(syncMap.values(), 30, nowMs);
        if (activeList.length > 0) {
          syncedActiveQuestsByAccount[accId] = activeList;
        }
      }

      const questPrefs = {
        regionMode: this.regionPrefs.regionMode,
        vnAllowedIds: Array.from(this.regionPrefs.vnAllowedIds),
        vnBlockedIds: Array.from(this.regionPrefs.vnBlockedIds),
        vnSyncedAt: this.regionPrefs.vnSyncedAt,
        vnSyncSource: this.regionPrefs.vnSyncSource,
        vnAllowedByAccount,
        vnSyncedAtByAccount,
        vnSyncSourceByAccount,
        syncedActiveQuestsByAccount,
      };
      if (typeof this.storage.updateUserRuntimePrefs === 'function') {
        await this.storage.updateUserRuntimePrefs(this.webUserId, { questPrefs });
        return;
      }
      const user = await this.storage.getUserById(this.webUserId);
      if (!user) return;
      await this.storage.updateUser(this.webUserId, {
        runtimePrefs: {
          ...(user.runtimePrefs || {}),
          questPrefs,
        },
      });
    } catch (err) {
      this.log(`⚠️ Không thể lưu cấu hình vùng VN vào DB: ${err.message}`, 'WARN');
    }
  }

  async setRegionMode(regionMode = 'vn_only') {
    this.regionPrefs.regionMode = regionMode === 'all' ? 'all' : 'vn_only';
    await this._persistRegionPrefs();
    this.log(
      this.regionPrefs.regionMode === 'vn_only'
        ? '🇻🇳 Đã bật chế độ lọc: Chỉ hiển thị nhiệm vụ Khu Vực Việt Nam.'
        : '🌍 Đã chuyển chế độ hiển thị: Tất cả khu vực (bao gồm US từ server Render).',
      'INFO'
    );
    return { success: true, regionConfig: this.getRegionConfig() };
  }

  async toggleExcludeQuestRegion(questId, exclude = true) {
    const qid = String(questId || '').trim();
    if (!qid) throw new Error('Thiếu Quest ID.');
    if (exclude) {
      this.regionPrefs.vnBlockedIds.add(qid);
      this.regionPrefs.vnAllowedIds.delete(qid);
      for (const idSet of this.regionPrefs.vnAllowedByAccount.values()) {
        idSet?.delete(qid);
      }
      this.regionPrefs.regionMode = 'vn_only';
      this.log(`🚫 Đã ẩn nhiệm vụ ${qid} khỏi danh sách khu vực Việt Nam.`, 'INFO');
    } else {
      this.regionPrefs.vnBlockedIds.delete(qid);
    }
    await this._persistRegionPrefs();
    return { success: true, regionConfig: this.getRegionConfig() };
  }

  async clearVnRegionFilter() {
    this.regionPrefs.vnAllowedIds.clear();
    this.regionPrefs.vnBlockedIds.clear();
    this.regionPrefs.vnSyncedAt = null;
    this.regionPrefs.vnSyncSource = null;
    this.regionPrefs.vnAllowedByAccount.clear();
    this.regionPrefs.vnSyncedAtByAccount.clear();
    this.regionPrefs.vnSyncSourceByAccount.clear();
    await this._persistRegionPrefs();
    this.log('🧹 Đã đặt lại bộ lọc danh sách nhiệm vụ Việt Nam.', 'INFO');
    return { success: true, regionConfig: this.getRegionConfig() };
  }

  _applyRegionFilter(normalizedQuests, runner = null, accountId = null) {
    if (this.regionPrefs.regionMode !== 'vn_only') {
      return {
        visibleQuests: normalizedQuests,
        hiddenOutOfRegionTotal: 0,
        hiddenOutOfRegionUncompleted: 0,
      };
    }

    const { allowSet } = this._getEffectiveAllowlist(accountId);
    const hasAllowlist = allowSet.size > 0;
    const hasBlocked = this.regionPrefs.vnBlockedIds.size > 0;
    if (!hasAllowlist && !hasBlocked) {
      return {
        visibleQuests: normalizedQuests,
        hiddenOutOfRegionTotal: 0,
        hiddenOutOfRegionUncompleted: 0,
      };
    }

    const visibleQuests = [];
    let hiddenOutOfRegionTotal = 0;
    let hiddenOutOfRegionUncompleted = 0;

    for (const q of normalizedQuests) {
      const liveJob = runner ? runner.jobs.get(q.id) : null;
      const isRunningNow =
        liveJob && (liveJob.status === 'running' || liveJob.status === 'enrolling' || liveJob.status === 'queued');

      let allowed = true;
      if (hasBlocked && this.regionPrefs.vnBlockedIds.has(q.id)) {
        allowed = false;
      } else if (hasAllowlist && !allowSet.has(q.id)) {
        allowed = false;
      }

      if (allowed || isRunningNow) {
        visibleQuests.push(q);
      } else {
        hiddenOutOfRegionTotal++;
        if (q.statusCategory === 'uncompleted') {
          hiddenOutOfRegionUncompleted++;
        }
      }
    }

    return {
      visibleQuests,
      hiddenOutOfRegionTotal,
      hiddenOutOfRegionUncompleted,
    };
  }

  log(message, level = 'INFO') {
    if (this.onLog) {
      this.onLog(`[Quests] ${message}`, level);
    } else {
      console.log(`[Quests:${level}] ${message}`);
    }
  }

  _cleanToken(token) {
    return String(token || '')
      .trim()
      .replace(/^['"]|['"]$/g, '')
      .replace(/^(Authorization:|Bearer|Bot)\s+/i, '')
      .trim();
  }

  _getAccountClientIds(accountId = null) {
    const key = accountId ? String(accountId) : '_default';
    let entry = this.accountClientIds.get(key);
    if (!entry) {
      entry = {
        clientLaunchId: crypto.randomUUID(),
        heartbeatSessionId: crypto.randomUUID(),
      };
      this.accountClientIds.set(key, entry);
    }
    return entry;
  }

  buildDesktopSuperProperties(accountId = null) {
    const ids = this._getAccountClientIds(accountId);
    return {
      ...DESKTOP_SUPER_PROPERTIES,
      client_build_number: this.currentBuildNumber || DEFAULT_DESKTOP_BUILD_NUMBER,
      client_launch_id: ids.clientLaunchId,
      client_heartbeat_session_id: ids.heartbeatSessionId,
    };
  }

  getDesktopHeaders(token, accountId = null) {
    const propsB64 = Buffer.from(JSON.stringify(this.buildDesktopSuperProperties(accountId))).toString('base64');
    return {
      Authorization: this._cleanToken(token),
      'Content-Type': 'application/json',
      'User-Agent': DESKTOP_SUPER_PROPERTIES.browser_user_agent,
      'X-Super-Properties': propsB64,
      'X-Discord-Locale': 'vi',
      'X-Discord-Timezone': 'Asia/Saigon',
      'Accept-Language': 'vi,en-US;q=0.9,en;q=0.8',
      'X-Debug-Options': 'bugReporterEnabled',
      Origin: 'https://discord.com',
      Referer: 'https://discord.com/quest-home',
      Accept: '*/*',
    };
  }

  getMobileHeaders(token) {
    return {
      Authorization: this._cleanToken(token),
      'Content-Type': 'application/json',
      'User-Agent': MOBILE_SUPER_PROPERTIES.browser_user_agent,
      'X-Super-Properties': MOBILE_SUPER_PROPERTIES_B64,
      'X-Discord-Locale': 'vi',
      'X-Discord-Timezone': 'Asia/Saigon',
      'Accept-Language': 'vi,en-US;q=0.9,en;q=0.8',
      Accept: '*/*',
    };
  }

  /**
   * Lazily keep client_build_number aligned with live Discord desktop/web bundle (TTL 6h).
   * Falls back silently to DEFAULT_DESKTOP_BUILD_NUMBER on timeout or offline mocks.
   */
  async _ensureLatestBuildNumber() {
    if (this.apiBase !== DISCORD_API_BASE || this._destroyed) {
      return this.currentBuildNumber;
    }
    if (this._lastBuildCheckAt > 0 && Date.now() - this._lastBuildCheckAt < BUILD_REFRESH_TTL_MS) {
      return this.currentBuildNumber;
    }
    if (this._buildCheckPromise) {
      return this._buildCheckPromise;
    }

    this._buildCheckPromise = (async () => {
      try {
        const loginRes = await this.http.get('https://discord.com/login', {
          timeout: 4500,
          headers: { 'User-Agent': DESKTOP_SUPER_PROPERTIES.browser_user_agent },
        });
        const html = typeof loginRes.data === 'string' ? loginRes.data : '';
        const scripts = [...html.matchAll(/src="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
        if (scripts.length === 0) return this.currentBuildNumber;

        const webBundle = scripts.find((s) => /\/assets\/web\.[^/]+\.js/i.test(s));
        const candidates = webBundle
          ? [webBundle, ...scripts.slice(-4).reverse().filter((s) => s !== webBundle)]
          : scripts.slice(-5).reverse();

        for (const assetPath of candidates.slice(0, 4)) {
          try {
            const jsRes = await this.http.get(`https://discord.com${assetPath}`, {
              timeout: 4500,
              headers: { 'User-Agent': DESKTOP_SUPER_PROPERTIES.browser_user_agent },
            });
            const jsText = typeof jsRes.data === 'string' ? jsRes.data : '';
            const m =
              jsText.match(/buildNumber["':\s]+["']?(\d{6,7})["']?/) ||
              jsText.match(/parseInt\("(\d{6,7})",10\)/);
            if (m) {
              const parsed = parseInt(m[1], 10);
              if (Number.isFinite(parsed) && parsed >= 600000) {
                if (parsed !== this.currentBuildNumber) {
                  this.log(`🔄 Đã tự đồng bộ Discord client_build_number mới nhất: #${parsed}`, 'INFO');
                }
                this.currentBuildNumber = parsed;
                return parsed;
              }
            }
          } catch {}
        }
      } catch {
        // Silent fallback so quest scanning never fails due to asset probe timeout
      } finally {
        this._lastBuildCheckAt = Date.now();
        this._buildCheckPromise = null;
      }
      return this.currentBuildNumber;
    })();

    return this._buildCheckPromise;
  }

  _resolveVaultAccount(accountId = null) {
    if (!this.accountVault) {
      throw new Error('AccountVault chưa được khởi tạo.');
    }
    let acc = accountId ? this.accountVault.getAccountById(accountId) : null;
    if (!acc && !accountId) {
      acc = this.accountVault.getActiveAccount();
    }
    if (!acc) {
      throw new Error(
        accountId
          ? `Không tìm thấy tài khoản Discord ID "${accountId}" trong Két tài khoản.`
          : 'Chưa có tài khoản Discord nào trong Két. Vui lòng dán Token trước!'
      );
    }
    if (!acc.token) {
      throw new Error(`Tài khoản @${acc.username} chưa có Token hợp lệ.`);
    }
    return acc;
  }

  _getOrCreateRunner(account) {
    let runner = this.runners.get(account.id);
    if (!runner) {
      runner = {
        accountId: account.id,
        userId: String(account.userId),
        username: account.username,
        label: account.label || account.username,
        speedProfile: 'safe_human',
        maxConcurrent: 1,
        autoClaim: false,
        jobs: new Map(),
        questGateway: null,
        gatewayToken: null,
        gatewayReadyPromise: null,
        lastCompletedJobAt: 0,
        fullyStoppedAt: null,
        _pumpActive: false,
      };
      this.runners.set(account.id, runner);
    } else {
      runner.userId = String(account.userId);
      runner.username = account.username;
      runner.label = account.label || account.username;
    }
    return runner;
  }

  _coerceImportedQuestToRaw(item) {
    if (!item || typeof item !== 'object') return null;

    // Accept full quest object, Discord client QuestsStore camelCase object, OR bare config object from GET /quests/{id}
    const hasNestedConfig = Boolean(item.config && typeof item.config === 'object');
    const rawCfg = hasNestedConfig ? item.config : item;
    if (!rawCfg || typeof rawCfg !== 'object') return null;

    const questId = item.id || rawCfg.id;
    const rawTasks =
      rawCfg.task_config_v2?.tasks ||
      rawCfg.taskConfigV2?.tasks ||
      rawCfg.task_config?.tasks ||
      null;
    if (!questId || !rawTasks || typeof rawTasks !== 'object') return null;

    const tasks = {};
    for (const [key, t] of Object.entries(rawTasks)) {
      if (!t || typeof t !== 'object') continue;
      const tm = t.messages || {};
      tasks[key] = {
        ...t,
        type: t.type || key,
        target: t.target,
        applications: t.applications,
        external_ids: t.external_ids ?? t.externalIds,
        event_name: t.event_name ?? t.eventName,
        messages: t.messages
          ? {
              ...tm,
              video_title: tm.video_title ?? tm.videoTitle,
              task_title: tm.task_title ?? tm.taskTitle,
              task_description: tm.task_description ?? tm.taskDescription,
            }
          : undefined,
      };
    }

    const rawAssets = rawCfg.assets || {};
    const rawMsgs = rawCfg.messages || {};
    const rawRewardsCfg = rawCfg.rewards_config || rawCfg.rewardsConfig || {};
    const rewards = Array.isArray(rawRewardsCfg.rewards)
      ? rawRewardsCfg.rewards.map((r) => ({
          ...r,
          sku_id: r.sku_id ?? r.skuId,
          asset: r.asset,
          asset_video: r.asset_video ?? r.assetVideo,
          orb_quantity: r.orb_quantity ?? r.orbQuantity,
          premium_orb_quantity: r.premium_orb_quantity ?? r.premiumOrbQuantity,
          messages: r.messages
            ? {
                ...r.messages,
                name: r.messages.name,
                name_with_article: r.messages.name_with_article ?? r.messages.nameWithArticle,
              }
            : undefined,
        }))
      : [];

    const rawCosponsor = rawCfg.cosponsor_metadata || rawCfg.cosponsorMetadata || null;
    const us = hasNestedConfig ? (item.user_status || item.userStatus || null) : null;
    let normalizedUserStatus = null;
    if (us && typeof us === 'object') {
      const progressOut = {};
      if (us.progress && typeof us.progress === 'object') {
        for (const [pk, pv] of Object.entries(us.progress)) {
          if (!pv || typeof pv !== 'object') continue;
          progressOut[pk] = {
            ...pv,
            value: pv.value ?? 0,
            event_name: pv.event_name ?? pv.eventName ?? pk,
            completed_at: pv.completed_at ?? pv.completedAt ?? null,
          };
        }
      }
      normalizedUserStatus = {
        user_id: us.user_id ?? us.userId ?? null,
        quest_id: String(us.quest_id ?? us.questId ?? questId),
        enrolled_at: us.enrolled_at ?? us.enrolledAt ?? null,
        completed_at: us.completed_at ?? us.completedAt ?? null,
        claimed_at: us.claimed_at ?? us.claimedAt ?? null,
        stream_progress_seconds: us.stream_progress_seconds ?? us.streamProgressSeconds ?? 0,
        progress: progressOut,
      };
    }

    return {
      id: String(questId),
      preview: Boolean(item.preview),
      traffic_metadata_sealed: item.traffic_metadata_sealed ?? item.trafficMetadataSealed ?? null,
      config: {
        id: String(rawCfg.id || questId),
        config_version: rawCfg.config_version ?? rawCfg.configVersion ?? 2,
        starts_at: rawCfg.starts_at ?? rawCfg.startsAt ?? null,
        expires_at: rawCfg.expires_at ?? rawCfg.expiresAt ?? null,
        features: Array.isArray(rawCfg.features) ? rawCfg.features : [],
        application: rawCfg.application || null,
        assets: {
          ...rawAssets,
          hero: rawAssets.hero,
          hero_video: rawAssets.hero_video ?? rawAssets.heroVideo,
          game_tile: rawAssets.game_tile ?? rawAssets.gameTile,
          logotype: rawAssets.logotype,
        },
        messages: {
          ...rawMsgs,
          quest_name: rawMsgs.quest_name ?? rawMsgs.questName,
          game_title: rawMsgs.game_title ?? rawMsgs.gameTitle,
          game_publisher: rawMsgs.game_publisher ?? rawMsgs.gamePublisher,
        },
        task_config_v2: {
          join_operator: rawCfg.task_config_v2?.join_operator ?? rawCfg.taskConfigV2?.joinOperator ?? 'or',
          tasks,
        },
        rewards_config: {
          assignment_method: rawRewardsCfg.assignment_method ?? rawRewardsCfg.assignmentMethod ?? 1,
          rewards,
          rewards_expire_at: rawRewardsCfg.rewards_expire_at ?? rawRewardsCfg.rewardsExpireAt ?? null,
          platforms: rawRewardsCfg.platforms ?? [],
        },
        cosponsor_metadata: rawCosponsor
          ? {
              ...rawCosponsor,
              name: rawCosponsor.name,
              logotype: rawCosponsor.logotype,
              redemption_instructions: rawCosponsor.redemption_instructions ?? rawCosponsor.redemptionInstructions,
            }
          : null,
      },
      user_status: normalizedUserStatus,
    };
  }

  /**
   * Normalize raw Discord Quest object and merge live job state if currently queued/running.
   */
  normalizeQuest(rawQuest, excludedSet = new Set(), liveJob = null) {
    if (!rawQuest || rawQuest.preview === true) return null;
    const questId = String(rawQuest.id);
    if (excludedSet.has(questId)) return null;

    const cfg = rawQuest.config || {};
    const messages = cfg.messages || {};
    const app = cfg.application || {};
    const assets = cfg.assets || {};
    const tasksMap = cfg.task_config_v2?.tasks || cfg.task_config?.tasks || {};
    const taskKeys = Object.keys(tasksMap);

    let chosenTaskType = null;
    for (const candidate of TASK_PRIORITY) {
      if (tasksMap[candidate]) {
        chosenTaskType = candidate;
        break;
      }
    }
    if (!chosenTaskType && taskKeys.length > 0) {
      chosenTaskType = taskKeys[0];
    }

    const chosenTask = chosenTaskType ? tasksMap[chosenTaskType] : null;
    const isVideo = chosenTaskType === 'WATCH_VIDEO' || chosenTaskType === 'WATCH_VIDEO_ON_MOBILE';
    const isSupported = Boolean(chosenTaskType && SUPPORTED_TASK_TYPES.has(chosenTaskType));

    const rawTarget = Number(chosenTask?.target || 0);
    const targetSeconds = rawTarget > 0 ? rawTarget : (isVideo ? 30 : 900);
    const taskApp = (chosenTask?.applications && chosenTask.applications[0]) || {};
    const applicationId = taskApp.id || app.id || null;
    const appName = app.name || taskApp.name || null;

    const us = rawQuest.user_status || null;
    const enrolledAt = us?.enrolled_at || null;
    const completedAt = us?.completed_at || null;
    const claimedAt = us?.claimed_at || null;

    const rawTaskProgress = Number(
      us?.progress?.[chosenTaskType]?.value ?? us?.stream_progress_seconds ?? 0
    );
    let currentSeconds = completedAt
      ? targetSeconds
      : Math.min(targetSeconds, Math.max(0, Math.floor(rawTaskProgress)));

    if (liveJob && !completedAt && !claimedAt) {
      currentSeconds = Math.max(currentSeconds, Math.min(targetSeconds, Math.floor(liveJob.currentSeconds || 0)));
    }

    const rewardsList = Array.isArray(cfg.rewards_config?.rewards) ? cfg.rewards_config.rewards : [];
    const primaryReward = rewardsList[0] || {};
    const orbQuantity = primaryReward.orb_quantity || null;
    const premiumOrbQuantity = primaryReward.premium_orb_quantity || null;
    const rewardDisplayOrbs = orbQuantity || premiumOrbQuantity || null;
    const rewardName =
      primaryReward.messages?.name ||
      (rewardDisplayOrbs ? `${rewardDisplayOrbs} Orbs` : 'Phần thưởng Quest');

    const now = new Date();
    const startsAt = cfg.starts_at ? new Date(cfg.starts_at) : null;
    const expiresAt = cfg.expires_at ? new Date(cfg.expires_at) : null;
    const isNotStarted = Boolean(startsAt && startsAt.getTime() > now.getTime());
    const isExpired = Boolean(expiresAt && expiresAt.getTime() <= now.getTime());

    let statusCategory = 'uncompleted';
    if (claimedAt) {
      statusCategory = 'claimed';
    } else if (completedAt || (liveJob && liveJob.completed)) {
      statusCategory = 'claimable';
    } else if (isExpired || isNotStarted) {
      statusCategory = 'expired';
    }

    const questName = messages.quest_name || messages.game_title || appName || 'Discord Quest';
    const gameTitle = messages.game_title || appName || questName;
    const publisher =
      cfg.cosponsor_metadata?.name || messages.game_publisher || appName || 'Discord';

    const progressPercent =
      targetSeconds > 0 ? Math.min(100, Math.round((currentSeconds / targetSeconds) * 100)) : 0;

    let unsupportedReason = null;
    if (!isSupported) {
      if (chosenTaskType === 'ACHIEVEMENT_IN_ACTIVITY') {
        unsupportedReason = 'Cần mở Activity chơi mini-game tương tác trực tiếp trong Discord';
      } else if (chosenTaskType === 'ACHIEVEMENT_IN_GAME') {
        unsupportedReason = 'Cần đạt thành tựu trực tiếp trong game';
      } else if (chosenTaskType === 'PLAY_ON_XBOX' || chosenTaskType === 'PLAY_ON_PLAYSTATION') {
        unsupportedReason = 'Nhiệm vụ dành riêng cho máy Console (Xbox/PlayStation)';
      } else {
        unsupportedReason = `Loại nhiệm vụ ${chosenTaskType || 'này'} chưa hỗ trợ cày tự động từ xa`;
      }
    }

    return {
      id: questId,
      questName,
      gameTitle,
      publisher,
      taskDescription:
        sanitizeQuestText(chosenTask?.messages?.task_description) ||
        sanitizeQuestText(chosenTask?.messages?.task_title) ||
        sanitizeQuestText(chosenTask?.messages?.video_title) ||
        (isVideo
          ? `Xem video quảng cáo ${gameTitle} trong ${targetSeconds} giây`
          : `Chơi ${gameTitle} trong ${Math.round(targetSeconds / 60)} phút`),
      applicationId: applicationId ? String(applicationId) : null,
      taskType: chosenTaskType || 'UNKNOWN',
      availableTaskTypes: taskKeys,
      isVideo,
      supported: isSupported,
      unsupportedReason,
      targetSeconds,
      currentSeconds,
      progressPercent,
      enrolledAt,
      completedAt: completedAt || (liveJob?.completed ? new Date().toISOString() : null),
      claimedAt,
      startsAt: cfg.starts_at || null,
      expiresAt: cfg.expires_at || null,
      statusCategory,
      isSynced: Boolean(rawQuest._syncedFromLocal),
      orbQuantity,
      premiumOrbQuantity,
      rewardOrbs: rewardDisplayOrbs,
      rewardName,
      rewardType: primaryReward.type || null,
      heroImage: resolveQuestAssetUrl(questId, assets.hero),
      gameTileImage: resolveQuestAssetUrl(questId, assets.game_tile),
      trafficMetadataSealed: rawQuest.traffic_metadata_sealed || null,
      // Live job merge
      jobStatus: liveJob ? liveJob.status : null,
      etaSeconds: liveJob ? this._computeEtaSeconds(liveJob) : null,
      jobError: liveJob ? liveJob.error : null,
    };
  }

  _computeCounts(normalizedQuests) {
    const counts = {
      uncompleted: 0,
      claimable: 0,
      claimed: 0,
      expired: 0,
      activeTotal: 0,
      total: normalizedQuests.length,
    };
    for (const q of normalizedQuests) {
      if (counts[q.statusCategory] !== undefined) {
        counts[q.statusCategory]++;
      }
    }
    counts.activeTotal = counts.uncompleted + counts.claimable + counts.claimed;
    return counts;
  }

  async _handleUnauthorizedAccount(account, statusCode, message) {
    if (statusCode === 401) {
      if (this.accountVault && typeof this.accountVault.setTokenHealth === 'function') {
        try {
          await this.accountVault.setTokenHealth(account.id, 'expired', {
            error: `Token hết hạn hoặc bị đổi mật khẩu (${message || '401'})`,
          });
        } catch {}
      }
      if (this.webhookService && typeof this.webhookService.notify === 'function') {
        this.webhookService.notify({
          eventType: 'tokenExpired',
          dedupeKey: `token_expired:${account.id || account.userId || account.username}`,
          cooldownMs: 30 * 60 * 1000,
          title: `🚨 Discord Token Hết Hạn (@${account.username})`,
          description: `Tài khoản **@${account.username}** bị từ chối xác thực (\`401 Unauthorized\`). Hãy cập nhật token mới trong Két Tài Khoản.`,
          color: 0xff0055,
          fields: [
            { name: 'Discord User', value: `@${account.username}`, inline: true },
            { name: 'Lỗi', value: String(message || '401 Unauthorized').slice(0, 180), inline: true },
          ],
        }).catch(() => {});
      }
    }
  }

  /**
   * Import quests (or lock strictly to Vietnam-region active Quest IDs) from Discord Share Links or QuestsStore JSON
   * without touching any user tokens.
   */
  async syncQuestsForAccount(accountId = null, { rawInput = '', mode = 'merge' } = {}) {
    const account = this._resolveVaultAccount(accountId);
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) {
      throw new Error('Vui lòng dán ít nhất 1 Link nhiệm vụ hoặc dữ liệu JSON từ Discord Console.');
    }

    await this._ensureLatestBuildNumber();

    let syncMap = this.syncedQuestsByAccount.get(account.id);
    if (!syncMap) {
      syncMap = new Map();
      this.syncedQuestsByAccount.set(account.id, syncMap);
    }

    let importedCount = 0;
    let firstFetchError = null;
    let isVnLockSnapshot = mode === 'vn_lock';
    const capturedIds = new Set();

    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new Error('Dữ liệu JSON không hợp lệ. Vui lòng copy lại nguyên vẹn kết quả từ Discord Console.');
      }

      if (parsed && !Array.isArray(parsed) && parsed.vnSnapshot === true) {
        isVnLockSnapshot = true;
      }

      if (parsed && !Array.isArray(parsed) && Array.isArray(parsed.vnQuestIds)) {
        for (const idVal of parsed.vnQuestIds) {
          const sId = String(idVal || '').trim();
          if (/^\d{16,22}$/.test(sId)) {
            capturedIds.add(sId);
          }
        }
      }

      const items = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed.quests) ? parsed.quests : [parsed]);

      for (const item of items) {
        if (typeof item === 'string' && /^\d{16,22}$/.test(item.trim())) {
          capturedIds.add(item.trim());
          importedCount++;
          continue;
        }
        const raw = this._coerceImportedQuestToRaw(item);
        if (raw && !raw.preview) {
          syncMap.set(raw.id, raw);
          capturedIds.add(raw.id);
          importedCount++;
        }
      }
    } else {
      const idSet = new Set();
      for (const m of trimmed.matchAll(/discord\.com\/quests\/(\d{16,22})/gi)) {
        idSet.add(m[1]);
      }
      for (const m of trimmed.matchAll(/\b(\d{17,22})\b/g)) {
        idSet.add(m[1]);
      }

      const questIds = Array.from(idSet).slice(0, 30);
      const headers = this.getDesktopHeaders(account.token, account.id);

      for (const qid of questIds) {
        try {
          const res = await this.http.get(`${this.apiBase}/quests/${qid}`, {
            headers,
            timeout: 10000,
          });
          const raw = this._coerceImportedQuestToRaw(res.data);
          if (raw && !raw.preview) {
            syncMap.set(raw.id, raw);
            capturedIds.add(raw.id);
            importedCount++;
          }
        } catch (err) {
          const status = err.response?.status;
          const msg = err.response?.data?.message || err.message;
          await this._handleUnauthorizedAccount(account, status, msg);
          if (status === 401) {
            throw new Error(`Token tài khoản @${account.username} đã hết hạn (401).`);
          }
          if (!firstFetchError) firstFetchError = msg;
          this.log(`⚠️ [@${account.username}] Không lấy được thông tin Quest ${qid}: ${msg}`, 'WARN');
        }
      }
    }

    if (importedCount === 0 && capturedIds.size === 0) {
      throw new Error(
        firstFetchError
          ? `Không đồng bộ được nhiệm vụ nào (${firstFetchError}). Hãy thử dán JSON từ lệnh F12 trong Discord.`
          : 'Không tìm thấy nhiệm vụ hợp lệ trong dữ liệu đã dán (hỗ trợ link discord.com/quests/... hoặc JSON từ Console).'
      );
    }

    if (isVnLockSnapshot && capturedIds.size > 0) {
      this.regionPrefs.vnAllowedByAccount.set(account.id, new Set(capturedIds));
      for (const id of capturedIds) {
        this.regionPrefs.vnBlockedIds.delete(id);
      }
      this._recomputeUnionVnAllowedIds();
      this.regionPrefs.regionMode = 'vn_only';
      const nowIso = new Date().toISOString();
      this.regionPrefs.vnSyncedAt = nowIso;
      this.regionPrefs.vnSyncSource = 'manual_f12_lock';
      this.regionPrefs.vnSyncedAtByAccount.set(account.id, nowIso);
      this.regionPrefs.vnSyncSourceByAccount.set(account.id, 'manual_f12_lock');
      await this._persistRegionPrefs();
      this.log(
        `🇻🇳 [@${account.username}] Đã khóa danh sách khu vực Việt Nam theo ${capturedIds.size} Quest ID thực tế trên máy VN.`,
        'SUCCESS'
      );
    } else if (this.regionPrefs.vnAllowedIds.size > 0 && capturedIds.size > 0) {
      const accAllow = this.regionPrefs.vnAllowedByAccount.get(account.id);
      for (const id of capturedIds) {
        this.regionPrefs.vnAllowedIds.add(id);
        accAllow?.add(id);
        this.regionPrefs.vnBlockedIds.delete(id);
      }
      await this._persistRegionPrefs();
    } else if (syncMap.size > 0 && importedCount > 0) {
      await this._persistRegionPrefs();
    }

    this.log(`🛰️ [@${account.username}] Đã đồng bộ ${Math.max(importedCount, capturedIds.size)} nhiệm vụ từ máy người dùng.`, 'SUCCESS');
    const refreshed = await this.fetchQuestsForAccount(account.id);
    return {
      ...refreshed,
      importedCount: Math.max(importedCount, capturedIds.size),
    };
  }

  async clearSyncedQuests(accountId = null) {
    const account = this._resolveVaultAccount(accountId);
    this.syncedQuestsByAccount.delete(account.id);
    this.regionPrefs.vnAllowedByAccount.delete(account.id);
    this.regionPrefs.vnSyncedAtByAccount.delete(account.id);
    this.regionPrefs.vnSyncSourceByAccount.delete(account.id);
    this._recomputeUnionVnAllowedIds();
    await this._persistRegionPrefs();
    this.log(`🧹 [@${account.username}] Đã xóa bộ nhớ nhiệm vụ đồng bộ của tài khoản này.`, 'INFO');
    return this.fetchQuestsForAccount(account.id);
  }

  _normalizeRestrictionsAndStopIfSuspended(account, runner, payload = {}) {
    const suspendedUntil = payload.quest_access_suspended_until || null;
    const enrollBlockedUntil = payload.quest_enrollment_blocked_until || null;
    this.accountRestrictions.set(account.id, {
      questAccessSuspendedUntil: suspendedUntil,
      questEnrollmentBlockedUntil: enrollBlockedUntil,
    });

    const isSuspendedNow = Boolean(suspendedUntil && new Date(suspendedUntil).getTime() > Date.now());
    const isEnrollBlockedNow = Boolean(enrollBlockedUntil && new Date(enrollBlockedUntil).getTime() > Date.now());
    if (isSuspendedNow) {
      if (runner) {
        const st = this.getRunnerStatus(account.id);
        if (st.running) {
          this.stopQuests(account.id);
        }
      }
      this.log(
        `🚨 [@${account.username}] Tài khoản đang bị Discord tạm đình chỉ quyền Nhiệm Vụ đến ${new Date(suspendedUntil).toLocaleString('vi-VN')}.`,
        'WARN'
      );
      if (this.webhookService && typeof this.webhookService.notify === 'function') {
        this.webhookService.notify({
          eventType: 'questRestricted',
          dedupeKey: `quest_suspended:${account.id}:${suspendedUntil}`,
          cooldownMs: 6 * 60 * 60 * 1000,
          title: `⚠️ Cảnh Báo Đình Chỉ Quest (@${account.username})`,
          description: `Discord tạm đình chỉ quyền Nhiệm Vụ của **@${account.username}** đến **${new Date(suspendedUntil).toLocaleString('vi-VN')}**. Tool đã tự động ngắt runner để bảo vệ tài khoản.`,
          color: 0xffaa00,
        }).catch(() => {});
      }
    } else if (isEnrollBlockedNow && this.webhookService && typeof this.webhookService.notify === 'function') {
      this.webhookService.notify({
        eventType: 'questRestricted',
        dedupeKey: `quest_enroll_blocked:${account.id}:${enrollBlockedUntil}`,
        cooldownMs: 6 * 60 * 60 * 1000,
        title: `🛡️ Giới Hạn Đăng Ký Quest (@${account.username})`,
        description: `Tài khoản **@${account.username}** đang bị giới hạn đăng ký nhiệm vụ mới đến **${new Date(enrollBlockedUntil).toLocaleString('vi-VN')}**.`,
        color: 0xffaa00,
      }).catch(() => {});
    }

    return { suspendedUntil, enrollBlockedUntil, isSuspendedNow };
  }

  _sortNormalizedQuests(quests) {
    const order = { uncompleted: 0, claimable: 1, claimed: 2, expired: 3 };
    quests.sort((a, b) => {
      const aActive = a.jobStatus === 'running' || a.jobStatus === 'enrolling' || a.jobStatus === 'queued';
      const bActive = b.jobStatus === 'running' || b.jobStatus === 'enrolling' || b.jobStatus === 'queued';
      if (aActive !== bActive) return aActive ? -1 : 1;
      if (order[a.statusCategory] !== order[b.statusCategory]) {
        return order[a.statusCategory] - order[b.statusCategory];
      }
      if (a.supported !== b.supported) return a.supported ? -1 : 1;
      return a.isVideo === b.isVideo ? 0 : (a.isVideo ? -1 : 1);
    });
    return quests;
  }

  async _updateSyncedQuestUserStatus(accountId, questId, patch = {}, { persist = false } = {}) {
    const syncMap = this.syncedQuestsByAccount.get(String(accountId));
    const qid = String(questId || '');
    if (!syncMap || !qid) return;
    const raw = syncMap.get(qid);
    if (!raw || !raw.config) return;

    const prevStatus =
      raw.user_status && typeof raw.user_status === 'object'
        ? raw.user_status
        : {
            user_id: null,
            quest_id: qid,
            enrolled_at: null,
            completed_at: null,
            claimed_at: null,
            stream_progress_seconds: 0,
            progress: {},
          };

    const nextProgress = { ...(prevStatus.progress || {}) };
    if (patch.progress && typeof patch.progress === 'object') {
      for (const [k, v] of Object.entries(patch.progress)) {
        if (!v || typeof v !== 'object') continue;
        nextProgress[k] = {
          ...(nextProgress[k] || {}),
          ...v,
        };
      }
    }

    raw.user_status = {
      ...prevStatus,
      enrolled_at: patch.enrolled_at ?? prevStatus.enrolled_at,
      completed_at: patch.completed_at ?? prevStatus.completed_at,
      claimed_at: patch.claimed_at ?? prevStatus.claimed_at,
      stream_progress_seconds: patch.stream_progress_seconds ?? prevStatus.stream_progress_seconds,
      progress: nextProgress,
    };

    if (persist) {
      await this._persistRegionPrefs();
    }
  }

  /**
   * Build minimal CORS-safe headers so the user's browser (in Vietnam) can probe or relay Discord directly.
   */
  async getBrowserProbeContext(accountId = null) {
    const account = this._resolveVaultAccount(accountId);
    await this._ensureLatestBuildNumber();
    const propsB64 = Buffer.from(JSON.stringify(this.buildDesktopSuperProperties(account.id))).toString('base64');
    const cleanAuth = this._cleanToken(account.token);
    return {
      accountId: account.id,
      username: account.username,
      regionMode: this.regionPrefs.regionMode,
      regionConfig: this.getRegionConfig(account.id),
      headers: {
        Authorization: cleanAuth,
        'X-Super-Properties': propsB64,
        'X-Discord-Locale': 'vi',
      },
      mobileHeaders: {
        Authorization: cleanAuth,
        'X-Super-Properties': MOBILE_SUPER_PROPERTIES_B64,
        'X-Discord-Locale': 'vi',
      },
    };
  }

  /**
   * Ingest a live /quests/@me payload fetched directly by the user's browser from their Vietnam IP.
   */
  async ingestDirectVietnamPayload(accountId = null, payload = {}, { clientCountry = 'VN', syncSource = 'browser_vn_auto' } = {}) {
    const account = this._resolveVaultAccount(accountId);
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.quests)) {
      throw new Error('Dữ liệu nhiệm vụ từ trình duyệt Việt Nam không hợp lệ.');
    }

    const runner = this.runners.get(account.id);
    const { suspendedUntil, enrollBlockedUntil, isSuspendedNow } =
      this._normalizeRestrictionsAndStopIfSuspended(account, runner, payload);

    const rawQuests = payload.quests;
    const excludedIds = new Set(
      (Array.isArray(payload.excluded_quests) ? payload.excluded_quests : []).map((q) => String(q.id))
    );

    const capturedIds = new Set();
    const mergedRawMap = new Map();
    for (const rq of rawQuests) {
      if (!rq || !rq.id || rq.preview === true) continue;
      const qid = String(rq.id);
      if (excludedIds.has(qid)) continue;
      mergedRawMap.set(qid, rq);
      if (!this.regionPrefs.vnBlockedIds.has(qid)) {
        capturedIds.add(qid);
      }
    }

    const previousCatalog = this.questCatalogCache.get(account.id) || [];

    if (!(isSuspendedNow && capturedIds.size === 0)) {
      if (capturedIds.size > 0) {
        this.regionPrefs.vnAllowedByAccount.set(account.id, new Set(capturedIds));
        this._recomputeUnionVnAllowedIds();
        const nowIso = new Date().toISOString();
        this.regionPrefs.vnSyncedAt = nowIso;
        this.regionPrefs.vnSyncSource = syncSource;
        this.regionPrefs.vnSyncedAtByAccount.set(account.id, nowIso);
        this.regionPrefs.vnSyncSourceByAccount.set(account.id, syncSource);
      }

      const nextSyncMap = new Map();
      for (const coerced of this._selectTopActiveSyncedQuests(mergedRawMap.values(), 30)) {
        if (!this.regionPrefs.vnBlockedIds.has(coerced.id)) {
          nextSyncMap.set(coerced.id, coerced);
        }
      }
      if (nextSyncMap.size > 0) {
        this.syncedQuestsByAccount.set(account.id, nextSyncMap);
      } else {
        this.syncedQuestsByAccount.delete(account.id);
      }

      await this._persistRegionPrefs();
    }

    const allQuests = [];
    for (const rq of mergedRawMap.values()) {
      const liveJob = runner ? runner.jobs.get(String(rq.id)) : null;
      const norm = this.normalizeQuest(rq, excludedIds, liveJob);
      if (norm) allQuests.push(norm);
    }

    const { allowSet } = this._getEffectiveAllowlist(account.id);
    const {
      visibleQuests: quests,
      hiddenOutOfRegionTotal: directHiddenTotal,
      hiddenOutOfRegionUncompleted: directHiddenUncompleted,
    } = this._applyRegionFilter(allQuests, runner, account.id);

    let hiddenOutOfRegionTotal = directHiddenTotal;
    let hiddenOutOfRegionUncompleted = directHiddenUncompleted;
    if (this.regionPrefs.regionMode === 'vn_only' && allowSet.size > 0 && previousCatalog.length > 0) {
      let prevForeignTotal = 0;
      let prevForeignUncompleted = 0;
      for (const prevQ of previousCatalog) {
        if (!allowSet.has(prevQ.id) || this.regionPrefs.vnBlockedIds.has(prevQ.id)) {
          prevForeignTotal++;
          if (prevQ.statusCategory === 'uncompleted') {
            prevForeignUncompleted++;
          }
        }
      }
      hiddenOutOfRegionTotal = Math.max(hiddenOutOfRegionTotal, prevForeignTotal);
      hiddenOutOfRegionUncompleted = Math.max(hiddenOutOfRegionUncompleted, prevForeignUncompleted);
    }

    this._sortNormalizedQuests(quests);
    const counts = this._computeCounts(quests);
    this.questCatalogCache.set(account.id, quests);

    const activeSyncSize = this.syncedQuestsByAccount.get(account.id)?.size || 0;
    this.log(
      `🇻🇳 [@${account.username}] Đồng bộ trực tiếp từ IP Việt Nam (${clientCountry || 'VN'}): ${counts.uncompleted} nhiệm vụ chưa xong (${activeSyncSize} đang lưu).`,
      'INFO'
    );

    return {
      success: true,
      vnDirectSynced: true,
      clientCountry: clientCountry || 'VN',
      vnSyncSource: syncSource,
      account: {
        id: account.id,
        userId: account.userId,
        username: account.username,
        global_name: account.global_name,
        label: account.label || account.username,
        tokenStatus: account.tokenStatus || 'valid',
      },
      quests,
      counts,
      syncedCount: activeSyncSize,
      hiddenOutOfRegionTotal,
      hiddenOutOfRegionUncompleted,
      regionConfig: this.getRegionConfig(account.id),
      clientBuildNumber: this.currentBuildNumber,
      questAccessSuspendedUntil: suspendedUntil,
      questEnrollmentBlockedUntil: enrollBlockedUntil,
      runnerStatus: this.getRunnerStatus(account.id),
    };
  }

  /**
   * Fetch all quests directly for ANY vault account without switching global activeAccountId.
   */
  async fetchQuestsForAccount(accountId = null, options = {}) {
    const account = this._resolveVaultAccount(accountId);
    const runner = this.runners.get(account.id);
    const maxWaitMs = Math.max(0, Number(options.maxWaitMs || 0));

    try {
      await this._ensureLatestBuildNumber();
      const res = await this._getWithRateLimit(
        `${this.apiBase}/quests/@me`,
        this.getDesktopHeaders(account.token, account.id),
        null,
        `[@${account.username}] Fetch Quests`,
        { accountId: account.id, maxAttempts: 3, maxWaitMs }
      );

      if (!res) throw new Error('Quá trình tải bị hủy.');
      const payload = res.data || {};
      const { suspendedUntil, enrollBlockedUntil } =
        this._normalizeRestrictionsAndStopIfSuspended(account, runner, payload);

      const rawQuests = Array.isArray(payload.quests) ? payload.quests : [];
      const excludedIds = new Set(
        (Array.isArray(payload.excluded_quests) ? payload.excluded_quests : []).map((q) =>
          String(q.id)
        )
      );

      // Merge /quests/@me with per-account locally synced quests (server version takes precedence for user_status)
      const mergedRawMap = new Map();
      for (const rq of rawQuests) {
        if (rq && rq.id) {
          mergedRawMap.set(String(rq.id), rq);
        }
      }
      const syncMap = this.syncedQuestsByAccount.get(account.id);
      if (syncMap && syncMap.size > 0) {
        for (const [qid, syncedRaw] of syncMap.entries()) {
          if (!mergedRawMap.has(qid) && !excludedIds.has(qid)) {
            mergedRawMap.set(qid, { ...syncedRaw, _syncedFromLocal: true });
          }
        }
      }

      const allQuests = [];
      for (const rq of mergedRawMap.values()) {
        const liveJob = runner ? runner.jobs.get(String(rq.id)) : null;
        const norm = this.normalizeQuest(rq, excludedIds, liveJob);
        if (norm) allQuests.push(norm);
      }

      const {
        visibleQuests: quests,
        hiddenOutOfRegionTotal,
        hiddenOutOfRegionUncompleted,
      } = this._applyRegionFilter(allQuests, runner, account.id);

      this._sortNormalizedQuests(quests);

      const counts = this._computeCounts(quests);
      this.questCatalogCache.set(account.id, quests);

      return {
        success: true,
        account: {
          id: account.id,
          userId: account.userId,
          username: account.username,
          global_name: account.global_name,
          label: account.label || account.username,
          tokenStatus: account.tokenStatus || 'valid',
        },
        quests,
        counts,
        syncedCount: syncMap ? syncMap.size : 0,
        hiddenOutOfRegionTotal,
        hiddenOutOfRegionUncompleted,
        regionConfig: this.getRegionConfig(account.id),
        clientBuildNumber: this.currentBuildNumber,
        questAccessSuspendedUntil: suspendedUntil,
        questEnrollmentBlockedUntil: enrollBlockedUntil,
        runnerStatus: this.getRunnerStatus(account.id),
      };
    } catch (error) {
      const status = error.response?.status || null;
      const msg = error.response?.data?.message || error.message;
      await this._handleUnauthorizedAccount(account, status, msg);

      if (status === 429) {
        const retryAfterSec =
          error.retryAfterSec ||
          Math.max(1, Math.ceil((this._parseRateLimitError(error, 1).waitMs || 30000) / 1000));
        const cached = this.questCatalogCache.get(account.id);
        if (Array.isArray(cached) && cached.length > 0) {
          return {
            success: true,
            fromCache: true,
            rateLimited: true,
            retryAfterSec,
            warning: `IP dùng chung của Render đang tạm bị Discord giới hạn 429 (~${retryAfterSec}s). Đang hiển thị danh sách Quest đã lưu gần nhất.`,
            account: {
              id: account.id,
              userId: account.userId,
              username: account.username,
              global_name: account.global_name,
              label: account.label || account.username,
              tokenStatus: account.tokenStatus || 'valid',
            },
            quests: cached,
            counts: this._computeCounts(cached),
            syncedCount: this.syncedQuestsByAccount.get(account.id)?.size || 0,
            hiddenOutOfRegionTotal: 0,
            hiddenOutOfRegionUncompleted: 0,
            regionConfig: this.getRegionConfig(account.id),
            clientBuildNumber: this.currentBuildNumber,
            questAccessSuspendedUntil: null,
            questEnrollmentBlockedUntil: null,
            runnerStatus: this.getRunnerStatus(account.id),
          };
        }

        return {
          success: false,
          status: 429,
          retryAfterSec,
          isGlobalRateLimit: Boolean(error.isGlobalRateLimit),
          message: `IP dùng chung của Render đang bị Discord tạm khóa REST (429 Global IP) trong ~${retryAfterSec}s (${Math.max(1, Math.ceil(retryAfterSec / 60))} phút). Token @${account.username} vẫn còn hạn 🟢 — hãy đợi hết thời gian chờ rồi bấm "Quét lại", hoặc chạy trên máy tính bằng Chay_Tool_May_Tinh.bat để không dùng chung IP Render.`,
          quests: [],
          counts: { uncompleted: 0, claimable: 0, claimed: 0, expired: 0, activeTotal: 0, total: 0 },
          syncedCount: this.syncedQuestsByAccount.get(account.id)?.size || 0,
          hiddenOutOfRegionTotal: 0,
          hiddenOutOfRegionUncompleted: 0,
          regionConfig: this.getRegionConfig(account.id),
          clientBuildNumber: this.currentBuildNumber,
          questAccessSuspendedUntil: null,
          questEnrollmentBlockedUntil: null,
        };
      }

      return {
        success: false,
        status,
        message:
          status === 401
            ? `Token tài khoản @${account.username} đã hết hạn (401). Vui lòng cập nhật lại Token.`
            : `Lỗi tải danh sách nhiệm vụ cho @${account.username}: ${msg}`,
        quests: [],
        counts: { uncompleted: 0, claimable: 0, claimed: 0, expired: 0, activeTotal: 0, total: 0 },
        syncedCount: this.syncedQuestsByAccount.get(account.id)?.size || 0,
        hiddenOutOfRegionTotal: 0,
        hiddenOutOfRegionUncompleted: 0,
        regionConfig: this.getRegionConfig(account.id),
        clientBuildNumber: this.currentBuildNumber,
        questAccessSuspendedUntil: null,
        questEnrollmentBlockedUntil: null,
      };
    }
  }

  _checkAccountRestrictionsOrThrow(account, targetQuests = null) {
    const restr = this.accountRestrictions.get(account.id);
    if (!restr) return;

    const nowMs = Date.now();
    if (restr.questAccessSuspendedUntil && new Date(restr.questAccessSuspendedUntil).getTime() > nowMs) {
      const dateStr = new Date(restr.questAccessSuspendedUntil).toLocaleDateString('vi-VN');
      throw new Error(
        `Tài khoản @${account.username} đang bị Discord tạm đình chỉ quyền Nhiệm Vụ đến ${dateStr}. Đã chặn chạy tự động để bảo vệ tài khoản!`
      );
    }

    if (
      Array.isArray(targetQuests) &&
      targetQuests.length > 0 &&
      targetQuests.every((q) => !q.enrolledAt) &&
      restr.questEnrollmentBlockedUntil &&
      new Date(restr.questEnrollmentBlockedUntil).getTime() > nowMs
    ) {
      const dateStr = new Date(restr.questEnrollmentBlockedUntil).toLocaleString('vi-VN');
      throw new Error(
        `Tài khoản @${account.username} đang bị tạm giới hạn nhận nhiệm vụ mới đến ${dateStr}.`
      );
    }
  }

  _computeEtaSeconds(job) {
    if (!job || job.completed || job.status === 'completed' || job.status === 'stopped') return 0;
    const remaining = Math.max(0, (job.targetSeconds || 0) - (job.currentSeconds || 0));
    if (job.playbackFactor && job.playbackFactor > 0 && job.isVideo) {
      return Math.ceil(remaining / job.playbackFactor) + 2;
    }
    return Math.ceil(remaining);
  }

  _serializeJob(job) {
    const pct =
      job.targetSeconds > 0
        ? Math.min(100, Math.round(((job.currentSeconds || 0) / job.targetSeconds) * 100))
        : 0;
    return {
      questId: job.questId,
      questName: job.questName,
      gameTitle: job.gameTitle,
      applicationId: job.applicationId,
      taskType: job.taskType,
      isVideo: job.isVideo,
      targetSeconds: job.targetSeconds,
      currentSeconds: Math.min(job.targetSeconds, Math.floor(job.currentSeconds || 0)),
      progressPercent: job.completed ? 100 : pct,
      etaSeconds: this._computeEtaSeconds(job),
      status: job.status,
      completed: Boolean(job.completed),
      lastMessage: job.lastMessage || null,
      error: job.error || null,
      startedAt: job.startedAt,
      updatedAt: job.updatedAt,
    };
  }

  getRunnerStatus(accountId) {
    const runner = this.runners.get(accountId);
    if (!runner) {
      return {
        accountId,
        running: false,
        speedProfile: 'safe_human',
        maxConcurrent: 1,
        autoClaim: false,
        activeCount: 0,
        queuedCount: 0,
        completedCount: 0,
        gatewayConnected: false,
        fullyStoppedAt: null,
        jobs: [],
      };
    }

    const jobs = Array.from(runner.jobs.values()).map((j) => this._serializeJob(j));
    const activeCount = jobs.filter((j) => j.status === 'running' || j.status === 'enrolling').length;
    const queuedCount = jobs.filter((j) => j.status === 'queued').length;
    const completedCount = jobs.filter((j) => j.status === 'completed').length;

    return {
      accountId: runner.accountId,
      userId: runner.userId,
      username: runner.username,
      label: runner.label,
      running: activeCount + queuedCount > 0,
      speedProfile: runner.speedProfile,
      maxConcurrent: runner.maxConcurrent,
      autoClaim: runner.autoClaim,
      activeCount,
      queuedCount,
      completedCount,
      gatewayConnected: Boolean(runner.questGateway?.isConnected),
      fullyStoppedAt: runner.fullyStoppedAt || null,
      jobs,
    };
  }

  getOverviewStatus(focusAccountId = null) {
    const activeAccounts = [];
    for (const [accId, runner] of this.runners.entries()) {
      const st = this.getRunnerStatus(accId);
      if (st.running || st.jobs.length > 0) {
        activeAccounts.push(st);
      }
    }
    return {
      speedProfiles: Object.values(SPEED_PROFILES),
      focusRunner: focusAccountId ? this.getRunnerStatus(focusAccountId) : null,
      activeAccounts,
      autopilot: this.getAutopilotStatus(),
    };
  }

  _broadcastUpdate(runner) {
    if (this.onStatusChange && !this._destroyed) {
      this.onStatusChange({
        accountId: runner.accountId,
        runner: this.getRunnerStatus(runner.accountId),
        overview: this.getOverviewStatus(runner.accountId),
      });
    }
  }

  /**
   * Ensure a dedicated Gateway session is connected ONLY while PLAY_ON_DESKTOP/PLAY_ACTIVITY/STREAM_ON_DESKTOP
   * jobs are active on this specific account, and update op:3 activities with all currently active game quests.
   */
  async _syncQuestGatewayPresence(account, runner) {
    const activeGameJobs = Array.from(runner.jobs.values()).filter(
      (j) => !j.isVideo && !j.completed && (j.status === 'running' || j.status === 'enrolling') && j.applicationId
    );

    if (activeGameJobs.length === 0) {
      if (runner.questGateway) {
        try {
          if (typeof runner.questGateway.clearPresence === 'function') {
            runner.questGateway.clearPresence();
          }
        } catch {}
        try {
          runner.questGateway.disconnect();
        } catch {}
        runner.questGateway = null;
        runner.gatewayToken = null;
        runner.gatewayReadyPromise = null;
        this.log(`🔌 [@${account.username}] Đã ngắt Gateway cày Game (không còn nhiệm vụ game nào đang chạy).`, 'INFO');
      }
      return;
    }

    const activities = activeGameJobs.map((j) => ({
      name: j.gameTitle || j.questName,
      type: 0,
      application_id: String(j.applicationId),
      timestamps: { start: j.startedAt || Date.now() },
    }));

    if (!runner.questGateway || runner.gatewayToken !== account.token) {
      if (runner.questGateway) {
        try {
          runner.questGateway.disconnect();
        } catch {}
      }
      const gw = this.createGateway();
      gw.setLogger((msg, type) => this.log(`[@${account.username}] ${msg}`, type));
      gw.onAuthFailure = async (_tok, reasonStr) => {
        await this._handleUnauthorizedAccount(account, 401, reasonStr);
      };
      runner.questGateway = gw;
      runner.gatewayToken = account.token;
      gw.sendActivitiesList(activities);

      runner.gatewayReadyPromise = new Promise((resolve) => {
        const started = Date.now();
        const checkReady = () => {
          if (this._destroyed || gw !== runner.questGateway) return resolve(false);
          if (gw.isConnected) return resolve(true);
          if (Date.now() - started >= 10000) return resolve(false);
          setTimeout(checkReady, 250);
        };
        gw.connect(account.token);
        checkReady();
      });

      await runner.gatewayReadyPromise;
    } else {
      runner.questGateway.sendActivitiesList(activities);
    }
  }

  /**
   * Start farming 1 or multiple quests concurrently on a chosen Vault account.
   */
  async startQuests(accountId = null, { questIds = [], speedProfile = 'safe_human', maxConcurrent = 1, autoClaim = false } = {}) {
    const account = this._resolveVaultAccount(accountId);
    const runner = this._getOrCreateRunner(account);

    if (!Array.isArray(questIds) || questIds.length === 0) {
      throw new Error('Vui lòng chọn ít nhất 1 nhiệm vụ để cày.');
    }

    this._checkAccountRestrictionsOrThrow(account);

    const profile = SPEED_PROFILES[speedProfile] ? SPEED_PROFILES[speedProfile] : SPEED_PROFILES.safe_human;
    runner.speedProfile = profile.id;
    runner.maxConcurrent = Math.max(1, Math.min(3, parseInt(maxConcurrent, 10) || 1));
    runner.autoClaim = Boolean(autoClaim);

    // Clear stale finished/stopped entries before queueing fresh requests
    for (const [qid, j] of runner.jobs.entries()) {
      if (j.status === 'completed' || j.status === 'stopped' || j.status === 'error') {
        if (questIds.includes(qid)) {
          runner.jobs.delete(qid);
        }
      }
    }

    let catalog = this.questCatalogCache.get(account.id);
    const missingAny = questIds.some((id) => !catalog || !catalog.find((q) => q.id === String(id)));
    if (missingAny) {
      const fetched = await this.fetchQuestsForAccount(account.id);
      if (!fetched.success) {
        throw new Error(fetched.message || 'Không tải được danh sách nhiệm vụ của tài khoản.');
      }
      catalog = fetched.quests;
    }

    this._checkAccountRestrictionsOrThrow(account);

    const eligibleQuests = [];
    for (const rawId of questIds) {
      const qid = String(rawId);
      const existing = runner.jobs.get(qid);
      if (existing && (existing.status === 'running' || existing.status === 'enrolling' || existing.status === 'queued')) {
        continue;
      }
      const q = (catalog || []).find((item) => item.id === qid);
      if (!q) continue;
      if (q.statusCategory === 'claimed' || q.statusCategory === 'expired' || q.statusCategory === 'claimable') {
        continue;
      }
      if (!q.supported) {
        this.log(`⚠️ Bỏ qua "${q.questName}" (@${account.username}): ${q.unsupportedReason}`, 'WARN');
        continue;
      }
      eligibleQuests.push(q);
    }

    if (eligibleQuests.length === 0) {
      throw new Error('Các nhiệm vụ được chọn đều đã hoàn thành, đang chạy hoặc chưa hỗ trợ.');
    }

    this._checkAccountRestrictionsOrThrow(account, eligibleQuests);

    const queuedIds = [];
    for (const q of eligibleQuests) {
      runner.jobs.set(q.id, {
        questId: q.id,
        questName: q.questName,
        gameTitle: q.gameTitle,
        applicationId: q.applicationId,
        taskType: q.taskType,
        isVideo: q.isVideo,
        targetSeconds: q.targetSeconds,
        initialSeconds: q.currentSeconds || 0,
        currentSeconds: q.currentSeconds || 0,
        enrolledAt: q.enrolledAt,
        expiresAt: q.expiresAt || null,
        trafficMetadataSealed: q.trafficMetadataSealed || null,
        playbackFactor: randomBetween(profile.playbackFactorRange[0], profile.playbackFactorRange[1]),
        status: 'queued',
        completed: false,
        error: null,
        lastMessage: 'Đang chờ đến lượt...',
        startedAt: Date.now(),
        updatedAt: Date.now(),
        abortController: new AbortController(),
      });
      queuedIds.push(q.id);
    }

    runner.fullyStoppedAt = null;
    this.log(
      `🚀 [@${account.username}] Đã xếp hàng ${queuedIds.length} nhiệm vụ (Tốc độ: ${profile.label}, Song song tối đa: ${runner.maxConcurrent}).`,
      'INFO'
    );
    this._broadcastUpdate(runner);
    if (runner._pumpActive && typeof runner._kickPump === 'function') {
      runner._kickPump();
    } else {
      this._pumpRunner(account, runner);
    }

    return {
      success: true,
      queuedIds,
      runner: this.getRunnerStatus(account.id),
    };
  }

  async _pumpRunner(account, runner) {
    if (runner._pumpActive || this._destroyed) return;
    runner._pumpActive = true;

    try {
      const runningPromises = new Set();

      const launchNext = () => {
        if (this._destroyed) return;
        const activeJobs = Array.from(runner.jobs.values()).filter(
          (j) => j.status === 'running' || j.status === 'enrolling'
        );
        const activeJobsCount = activeJobs.length;
        let activeVideoCount = activeJobs.filter((j) => j.isVideo).length;

        let availableSlots = runner.maxConcurrent - activeJobsCount;
        if (availableSlots <= 0) return;

        const profile = SPEED_PROFILES[runner.speedProfile] || SPEED_PROFILES.safe_human;
        const maxVideos = profile.maxConcurrentVideos || 1;
        let batchIdx = 0;

        for (const job of runner.jobs.values()) {
          if (availableSlots <= 0) break;
          if (job.status !== 'queued' || job.abortController.signal.aborted) continue;
          if (job.isVideo && activeVideoCount >= maxVideos) continue;

          availableSlots--;
          if (job.isVideo) activeVideoCount++;

          let initialStaggerMs = 0;
          if (batchIdx > 0) {
            initialStaggerMs = randomInt(profile.staggerDelayRange[0], profile.staggerDelayRange[1]) * batchIdx;
          } else if (runner.lastCompletedJobAt > 0 && Array.isArray(profile.interQuestCooldownRange)) {
            initialStaggerMs = randomInt(profile.interQuestCooldownRange[0], profile.interQuestCooldownRange[1]);
          }
          batchIdx++;

          job.status = 'enrolling';
          job.lastMessage = initialStaggerMs > 0 ? 'Đang chờ giãn nhịp an toàn...' : 'Đang khởi tạo...';
          job.updatedAt = Date.now();

          const p = this._runSingleQuestJob(account, runner, job, initialStaggerMs).finally(() => {
            runningPromises.delete(p);
          });
          runningPromises.add(p);
        }
      };

      runner._kickPump = launchNext;
      launchNext();
      while (runningPromises.size > 0) {
        await Promise.race(Array.from(runningPromises));
        launchNext();
      }
    } finally {
      runner._kickPump = null;
      runner._pumpActive = false;
      await this._syncQuestGatewayPresence(account, runner).catch(() => {});
      const stillHasPending = Array.from(runner.jobs.values()).some(
        (j) => j.status === 'running' || j.status === 'enrolling' || j.status === 'queued'
      );
      if (!stillHasPending) {
        runner.fullyStoppedAt = Date.now();
        runner.lastCompletedJobAt = 0;
        const completedJobs = Array.from(runner.jobs.values()).filter((j) => j.status === 'completed');
        this.log(
          `🛑 [@${account.username}] Đã hoàn tất danh sách — Không còn nhiệm vụ nào đang chạy. Đã ngắt sạch kết nối & dừng hoàn toàn 100% (0 tiến trình ngầm).`,
          'INFO'
        );
        if (completedJobs.length > 1 && this.webhookService && typeof this.webhookService.notify === 'function') {
          const catalog = this.questCatalogCache.get(account.id) || [];
          const completedIds = new Set(completedJobs.map((j) => j.questId));
          const orbsEarned = catalog
            .filter((q) => completedIds.has(q.id))
            .reduce((acc, q) => acc + (Number(q.rewardOrbs) || 0), 0);
          const summaryLines = completedJobs.slice(0, 6).map((j) => `• **${j.questName}**`);
          if (completedJobs.length > 6) {
            summaryLines.push(`• ... và ${completedJobs.length - 6} nhiệm vụ khác`);
          }
          this.webhookService.notify({
            eventType: 'questCompleted',
            dedupeKey: `quest_batch:${account.id}:${completedJobs.map((j) => j.questId).sort().join(',')}`,
            cooldownMs: 30 * 60 * 1000,
            title: `🏆 Tổng Kết Hoàn Thành ${completedJobs.length} Nhiệm Vụ (@${account.username})`,
            description: `${summaryLines.join('\n')}${runner.autoClaim ? '\n\n🎁 Đã hoàn tất danh sách (Auto-Claim bật).' : '\n\n👉 Vào Discord > **Khám phá > Nhiệm vụ** để Claim Orbs ngay!'}`,
            color: 0x00ff9d,
            fields: [
              { name: 'Tài khoản', value: `@${account.username}`, inline: true },
              { name: 'Tổng nhiệm vụ xong', value: `${completedJobs.length}`, inline: true },
              { name: 'Tổng Orbs ước tính', value: `${orbsEarned > 0 ? orbsEarned : 0} Orbs`, inline: true },
            ],
          }).catch(() => {});
        }
      }
      this._broadcastUpdate(runner);
    }
  }

  _getRateLimitBucket() {
    if (!this._isolatedRateLimitBucket && this.apiBase === DISCORD_API_BASE && this.http === axios) {
      return SHARED_LIVE_IP_BUCKET;
    }
    return this._instanceRateLimitBucket;
  }

  _getHeaderIgnoreCase(headers, targetName) {
    if (!headers || typeof headers !== 'object') return undefined;
    const lowerTarget = String(targetName).toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (String(k).toLowerCase() === lowerTarget) {
        return v;
      }
    }
    return undefined;
  }

  _parseRetryAfterMs(headers = {}, data = {}) {
    const candidatesMs = [];
    const bodyRetry = Number(data?.retry_after);
    if (Number.isFinite(bodyRetry) && bodyRetry > 0) {
      candidatesMs.push(Math.ceil(bodyRetry * 1000));
    }

    const headerResetAfter = Number(this._getHeaderIgnoreCase(headers, 'x-ratelimit-reset-after'));
    if (Number.isFinite(headerResetAfter) && headerResetAfter > 0) {
      candidatesMs.push(Math.ceil(headerResetAfter * 1000));
    }

    const rawRetryHeader = this._getHeaderIgnoreCase(headers, 'retry-after');
    if (rawRetryHeader !== undefined && rawRetryHeader !== null) {
      const asNum = Number(rawRetryHeader);
      if (Number.isFinite(asNum) && asNum > 0) {
        candidatesMs.push(Math.ceil(asNum * 1000));
      } else {
        const parsedDateMs = Date.parse(String(rawRetryHeader));
        if (Number.isFinite(parsedDateMs) && parsedDateMs > Date.now()) {
          candidatesMs.push(parsedDateMs - Date.now());
        }
      }
    }

    return candidatesMs.length > 0 ? Math.max(...candidatesMs) : 0;
  }

  _parseRateLimitError(err, attempt = 1) {
    const status = err?.response?.status ?? err?.status ?? null;
    const data = err?.response?.data || {};
    const headers = err?.response?.headers || {};
    const msg = String(data?.message || err?.message || '');

    const isRateLimit = status === 429 || /rate.?limit|exceeding global rate limits|exceeding our rate limits/i.test(msg);
    const isGlobalHeader = String(this._getHeaderIgnoreCase(headers, 'x-ratelimit-global') || '').toLowerCase() === 'true';
    const isGlobal =
      Boolean(data?.global === true) ||
      isGlobalHeader ||
      /global rate limit|exceeding global rate limits|exceeding our rate limits frequently|temporarily.*blocked/i.test(msg);

    const globalSchedule = this._rateLimitDelays?.globalMs || [25000, 45000, 75000, 120000, 180000];
    const routeSchedule = this._rateLimitDelays?.routeMs || [5000, 12000, 25000, 45000, 75000];
    const schedule = isGlobal ? globalSchedule : routeSchedule;
    const scheduleMs = schedule[Math.min(Math.max(attempt - 1, 0), schedule.length - 1)] || 5000;
    const headerOrBodyMs = this._parseRetryAfterMs(headers, data);
    const jitterMs =
      typeof this._rateLimitDelays?.jitterMs === 'number'
        ? this._rateLimitDelays.jitterMs
        : randomInt(1200, 3000);

    // For real global IP limits, honor the longer of Discord Retry-After or backoff floor (capped at 5 min)
    const baseMs = isRateLimit ? Math.max(headerOrBodyMs, scheduleMs) : 0;
    const waitMs = isRateLimit ? Math.min(5 * 60 * 1000, baseMs + jitterMs) : 0;

    return {
      isRateLimit,
      isGlobal,
      status,
      msg,
      waitMs,
    };
  }

  async _acquireRateLimitSlot(signal, { minGapMs = null } = {}) {
    const bucket = this._getRateLimitBucket();
    const defaultGap = this.apiBase === DISCORD_API_BASE && this.http === axios ? 380 : 0;
    const gapMs = minGapMs !== null ? minGapMs : (this._rateLimitDelays?.minGapMs ?? defaultGap);

    const run = async () => {
      if (signal?.aborted || this._destroyed) return false;
      const now = Date.now();
      const targetAt = Math.max(now, bucket.globalCooldownUntil || 0, bucket.nextRequestAllowedAt || 0);
      if (targetAt > now) {
        const ok = await sleepAbortable(targetAt - now, signal);
        if (!ok) return false;
      }
      bucket.nextRequestAllowedAt = Date.now() + gapMs;
      return true;
    };

    const next = bucket.gateQueue.then(run, run);
    bucket.gateQueue = next.catch(() => false);
    return next;
  }

  _canUseBrowserRelay() {
    if (this._destroyed || !(this.enableBrowserRelay || this.preferBrowserRelay)) return false;
    if (typeof this.onRelayRequest !== 'function') return false;
    if (typeof this.hasActiveRelayClients === 'function' && !this.hasActiveRelayClients()) {
      return false;
    }
    return true;
  }

  submitRelayResult(payload = {}) {
    const requestId = String(payload?.requestId || '').trim();
    if (!requestId) {
      return { accepted: false, message: 'Thiếu requestId.' };
    }
    const pending = this.pendingRelayRequests.get(requestId);
    if (!pending) {
      return { accepted: false, duplicate: true };
    }
    this.pendingRelayRequests.delete(requestId);
    clearTimeout(pending.timer);
    if (pending.signal && pending.onAbort) {
      try { pending.signal.removeEventListener('abort', pending.onAbort); } catch {}
    }
    pending.resolve(payload);
    return { accepted: true };
  }

  async _tryBrowserRelay({ method = 'POST', url, accountId, useMobileProfile = false, body = null, label = '', signal = null, timeoutMs = null } = {}) {
    if (!this._canUseBrowserRelay() || !accountId || !url || signal?.aborted) {
      return { ok: false, skipped: true };
    }

    const effectiveTimeoutMs =
      typeof timeoutMs === 'number'
        ? timeoutMs
        : (typeof this._rateLimitDelays?.relayTimeoutMs === 'number' ? this._rateLimitDelays.relayTimeoutMs : 9500);

    const requestId = crypto.randomUUID();
    const resPayload = await new Promise((resolve) => {
      const cleanup = () => {
        const entry = this.pendingRelayRequests.get(requestId);
        if (entry) {
          this.pendingRelayRequests.delete(requestId);
          clearTimeout(entry.timer);
          if (entry.signal && entry.onAbort) {
            try { entry.signal.removeEventListener('abort', entry.onAbort); } catch {}
          }
        }
      };

      const onAbort = () => {
        cleanup();
        resolve({ aborted: true });
      };

      const timer = setTimeout(() => {
        cleanup();
        resolve({ timedOut: true });
      }, Math.max(250, effectiveTimeoutMs));

      if (signal) {
        if (signal.aborted) {
          clearTimeout(timer);
          resolve({ aborted: true });
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      this.pendingRelayRequests.set(requestId, { resolve, timer, signal, onAbort });
      try {
        this.onRelayRequest({
          requestId,
          accountId: String(accountId),
          method: String(method).toUpperCase(),
          url,
          body,
          useMobileProfile: Boolean(useMobileProfile),
          label,
        });
      } catch (emitErr) {
        cleanup();
        resolve({ transportError: emitErr.message });
      }
    });

    if (!resPayload || resPayload.aborted || resPayload.timedOut || resPayload.transportError || !resPayload.status) {
      return { ok: false, fallbackToServer: true, timedOut: Boolean(resPayload?.timedOut) };
    }

    const status = Number(resPayload.status);
    if (resPayload.ok || (status >= 200 && status < 300)) {
      const bucket = this._getRateLimitBucket();
      if (bucket.globalCooldownUntil > Date.now() || bucket.consecutiveGlobal429 > 0) {
        bucket.browserRelayPreferredUntil = Math.max(bucket.browserRelayPreferredUntil, Date.now() + 8 * 60 * 1000);
      }
      return {
        ok: true,
        response: {
          status,
          data: resPayload.data || {},
          headers: resPayload.headers || {},
          _viaBrowserRelay: true,
        },
      };
    }

    const errMsg = resPayload.data?.message || resPayload.errorMessage || `Discord HTTP ${status}`;
    const relayErr = new Error(errMsg);
    relayErr.response = {
      status,
      data: resPayload.data || {},
      headers: resPayload.headers || {},
    };
    relayErr._viaBrowserRelay = true;
    return { ok: false, fallbackToServer: false, error: relayErr };
  }

  _makeQuestWaitHandler(runner, job) {
    return ({ waitSecStr, isGlobal }) => {
      job.lastMessage = isGlobal
        ? `⏳ IP máy chủ dính giới hạn Discord (429) — đang đợi ${waitSecStr}s để tự chạy tiếp...`
        : `⏳ Gặp giới hạn 429 — tạm nghỉ ${waitSecStr}s...`;
      job.updatedAt = Date.now();
      this._broadcastUpdate(runner);
    };
  }

  async _getWithRateLimit(url, headers, signal, label, options = {}) {
    return this._requestWithRateLimit('get', url, null, headers, signal, label, options);
  }

  async _postWithRateLimit(url, body, headers, signal, label, options = {}) {
    return this._requestWithRateLimit('post', url, body, headers, signal, label, options);
  }

  async _requestWithRateLimit(method, url, body, headers, signal, label, options = {}) {
    const maxAttempts = Math.max(1, Number(options.maxAttempts || 6));
    const maxWaitMs = Math.max(0, Number(options.maxWaitMs || 0));
    const accountId = options.accountId || null;
    const useMobileProfile = Boolean(options.useMobileProfile);
    const onWaiting = typeof options.onWaiting === 'function' ? options.onWaiting : null;
    const upperMethod = String(method || 'post').toUpperCase();

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (signal?.aborted || this._destroyed) return null;

      const bucket = this._getRateLimitBucket();
      const now = Date.now();
      const shouldPreferRelay =
        this.preferBrowserRelay || bucket.globalCooldownUntil > now || bucket.browserRelayPreferredUntil > now;
      const willTryRelayFirst = shouldPreferRelay && accountId && this._canUseBrowserRelay();

      if (!willTryRelayFirst && maxWaitMs > 0 && bucket.globalCooldownUntil > now && (bucket.globalCooldownUntil - now) > maxWaitMs) {
        const remainingSec = Math.max(1, Math.ceil((bucket.globalCooldownUntil - now) / 1000));
        const cooldownErr = new Error(`Discord Global IP rate limit cooldown (${remainingSec}s remaining)`);
        cooldownErr.response = {
          status: 429,
          data: { message: cooldownErr.message, global: true, retry_after: remainingSec },
          headers: {},
        };
        cooldownErr.retryAfterSec = remainingSec;
        cooldownErr.isGlobalRateLimit = true;
        throw cooldownErr;
      }

      let directRelayAttempted = false;
      try {
        if (willTryRelayFirst) {
          directRelayAttempted = true;
          const relayFirst = await this._tryBrowserRelay({
            method: upperMethod,
            url,
            accountId,
            useMobileProfile,
            body,
            label,
            signal,
          });
          if (relayFirst.ok) {
            return relayFirst.response;
          }
          if (relayFirst.error) {
            throw relayFirst.error;
          }
        }

        const slotOk = await this._acquireRateLimitSlot(signal);
        if (!slotOk) return null;

        if (upperMethod === 'GET') {
          const res = await this.http.get(url, { headers, timeout: 12000, signal });
          bucket.consecutiveGlobal429 = 0;
          return res;
        }
        const res = await this.http.post(url, body, { headers, timeout: 12000, signal });
        bucket.consecutiveGlobal429 = 0;
        return res;
      } catch (err) {
        if (signal?.aborted || err.name === 'CanceledError' || err.code === 'ERR_CANCELED') {
          return null;
        }

        let activeErr = err;
        let rl = this._parseRateLimitError(activeErr, attempt);
        if (!rl.isRateLimit) {
          throw activeErr;
        }

        if (rl.isGlobal) {
          bucket.consecutiveGlobal429++;
          bucket.globalCooldownUntil = Math.max(bucket.globalCooldownUntil || 0, Date.now() + rl.waitMs);
          bucket.browserRelayPreferredUntil = Math.max(
            bucket.browserRelayPreferredUntil || 0,
            Date.now() + 8 * 60 * 1000
          );
        }

        if (!activeErr._viaBrowserRelay && !directRelayAttempted && accountId && this._canUseBrowserRelay()) {
          this.log(`🌐 ${label} gặp giới hạn 429 trên IP máy chủ -> chuyển qua trình duyệt Việt Nam...`, 'WARN');
          const relayRes = await this._tryBrowserRelay({
            method: upperMethod,
            url,
            accountId,
            useMobileProfile,
            body,
            label,
            signal,
          });
          if (relayRes.ok) {
            this.log(`✅ ${label} đã vượt giới hạn 429 qua IP trình duyệt thành công!`, 'SUCCESS');
            return relayRes.response;
          }
          if (relayRes.error) {
            activeErr = relayRes.error;
            rl = this._parseRateLimitError(activeErr, attempt);
            if (!rl.isRateLimit) {
              throw activeErr;
            }
          }
        }

        if (maxWaitMs > 0 && rl.waitMs > maxWaitMs) {
          activeErr.retryAfterSec = Math.max(1, Math.ceil(rl.waitMs / 1000));
          activeErr.isGlobalRateLimit = Boolean(rl.isGlobal);
          this.log(
            `⏳ ${label} gặp rate-limit 429${rl.isGlobal ? ' (Global IP)' : ''} cần đợi ${activeErr.retryAfterSec}s -> trả kết quả ngay thay vì treo màn hình.`,
            'WARN'
          );
          throw activeErr;
        }

        if (attempt < maxAttempts) {
          const waitSecStr = (rl.waitMs / 1000).toFixed(1);
          this.log(
            `⏳ ${label} gặp rate-limit 429${rl.isGlobal ? ' (Global IP)' : ''} [lần ${attempt}/${maxAttempts}] -> tạm nghỉ ${waitSecStr}s...`,
            'WARN'
          );
          if (onWaiting) {
            try {
              onWaiting({ waitMs: rl.waitMs, waitSecStr, attempt, maxAttempts, isGlobal: rl.isGlobal });
            } catch {}
          }
          const ok = await sleepAbortable(rl.waitMs, signal);
          if (!ok) return null;
          continue;
        }

        activeErr.retryAfterSec = Math.max(1, Math.ceil(rl.waitMs / 1000));
        activeErr.isGlobalRateLimit = Boolean(rl.isGlobal);
        throw activeErr;
      }
    }
    return null;
  }

  async _runSingleQuestJob(account, runner, job, initialStaggerMs = 0) {
    const signal = job.abortController.signal;
    const profile = SPEED_PROFILES[runner.speedProfile] || SPEED_PROFILES.safe_human;

    try {
      if (initialStaggerMs > 0) {
        const ok = await sleepAbortable(initialStaggerMs, signal);
        if (!ok) {
          job.status = 'stopped';
          job.lastMessage = 'Đã dừng';
          this._broadcastUpdate(runner);
          return;
        }
      }

      // 1. Accept / Enroll Quest (human delay before clicking Enroll)
      if (!job.enrolledAt) {
        job.status = 'enrolling';
        job.lastMessage = 'Đang nhận nhiệm vụ...';
        this._broadcastUpdate(runner);

        const preEnrollMs = randomInt(profile.enrollDelayRange[0], profile.enrollDelayRange[1]);
        if (!(await sleepAbortable(preEnrollMs, signal))) {
          job.status = 'stopped';
          this._broadcastUpdate(runner);
          return;
        }

        const enrollBody = {
          location: 11,
          is_targeted: false,
          metadata_raw: null,
        };
        if (job.trafficMetadataSealed) {
          enrollBody.traffic_metadata_sealed = job.trafficMetadataSealed;
        }

        const enrollRes = await this._postWithRateLimit(
          `${this.apiBase}/quests/${job.questId}/enroll`,
          enrollBody,
          this.getDesktopHeaders(account.token, account.id),
          signal,
          `[@${account.username}][${job.questName}] Enroll`,
          {
            accountId: account.id,
            onWaiting: this._makeQuestWaitHandler(runner, job),
          }
        );
        if (!enrollRes) {
          job.status = 'stopped';
          this._broadcastUpdate(runner);
          return;
        }
        job.enrolledAt = enrollRes.data?.enrolled_at || new Date().toISOString();
        this._updateSyncedQuestUserStatus(account.id, job.questId, { enrolled_at: job.enrolledAt }, { persist: true }).catch(() => {});
        this.log(`✅ [@${account.username}] Đã nhận nhiệm vụ "${job.questName}" (${job.taskType}).`, 'INFO');

        const postEnrollMs = randomInt(profile.postEnrollDelayRange[0], profile.postEnrollDelayRange[1]);
        if (!(await sleepAbortable(postEnrollMs, signal))) {
          job.status = 'stopped';
          this._broadcastUpdate(runner);
          return;
        }
      }

      // 2. Run Video or Desktop Game Progress Loop
      job.status = 'running';
      job.startedAt = Date.now();
      job.updatedAt = Date.now();
      job.lastMessage = job.isVideo ? 'Đang xem video theo nhịp thực tế...' : 'Đang mô phỏng chơi game...';
      this._broadcastUpdate(runner);

      if (job.isVideo) {
        await this._executeVideoLoop(account, runner, job, profile, signal);
      } else {
        await this._executeGameHeartbeatLoop(account, runner, job, profile, signal);
      }

      if (signal.aborted) {
        job.status = 'stopped';
        job.lastMessage = 'Đã dừng bởi người dùng';
        this._broadcastUpdate(runner);
        return;
      }

      if (job.completed) {
        const doneAtIso = new Date().toISOString();
        job.status = 'completed';
        job.currentSeconds = job.targetSeconds;
        job.lastMessage = 'Hoàn thành 100%!';
        runner.lastCompletedJobAt = Date.now();
        this._updateSyncedQuestUserStatus(
          account.id,
          job.questId,
          {
            completed_at: doneAtIso,
            progress: { [job.taskType]: { value: job.targetSeconds, completed_at: doneAtIso } },
          },
          { persist: true }
        ).catch(() => {});
        this.log(`🎉 [@${account.username}] Đã cày xong 100% nhiệm vụ "${job.questName}"!`, 'SUCCESS');

        let autoClaimNote = '👉 Vào Discord > **Khám phá > Nhiệm vụ** để bấm Claim Orbs!';
        if (runner.autoClaim) {
          const claimRes = await this.claimQuestReward(account.id, job.questId);
          if (claimRes.success) {
            job.lastMessage = 'Hoàn thành & Đã nhận thưởng!';
            autoClaimNote = '🎁 Đã tự động Claim phần thưởng vào tài khoản!';
          } else if (claimRes.captchaRequired) {
            job.lastMessage = 'Xong 100% (Cần nhận trực tiếp trên Discord vì CAPTCHA)';
            autoClaimNote = '🛡️ Discord yêu cầu CAPTCHA khi Claim — vui lòng vào Discord nhận trực tiếp!';
          }
        }
        if (this.webhookService && typeof this.webhookService.notify === 'function') {
          const catalog = this.questCatalogCache.get(account.id) || [];
          const qMeta = catalog.find((q) => q.id === job.questId);
          const orbVal = Number(qMeta?.rewardOrbs) || 0;
          const remainingCount = Array.from(runner.jobs.values()).filter(
            (j) => j.questId !== job.questId && (j.status === 'running' || j.status === 'enrolling' || j.status === 'queued')
          ).length;
          this.webhookService.notify({
            eventType: 'questCompleted',
            dedupeKey: `quest_single:${account.id}:${job.questId}`,
            cooldownMs: 30 * 60 * 1000,
            title: `🏆 Xong Nhiệm Vụ: ${job.questName} (@${account.username})`,
            description: `${autoClaimNote}${remainingCount > 0 ? `\n\n⏳ Còn **${remainingCount}** nhiệm vụ khác đang tiếp tục cày trong hàng đợi.` : ''}`,
            color: 0x05ffa1,
            fields: [
              { name: 'Tài khoản', value: `@${account.username}`, inline: true },
              { name: 'Loại', value: job.taskType || (job.isVideo ? 'VIDEO' : 'GAME'), inline: true },
              { name: 'Phần thưởng', value: orbVal > 0 ? `${orbVal} Orbs` : (qMeta?.rewardName || 'Quest Reward'), inline: true },
            ],
          }).catch(() => {});
        }
        this._broadcastUpdate(runner);
      }
    } catch (err) {
      if (signal.aborted) {
        job.status = 'stopped';
        job.lastMessage = 'Đã dừng';
      } else {
        const status = err.response?.status;
        const msg = err.response?.data?.message || err.message;
        const rl = this._parseRateLimitError(err, 1);
        await this._handleUnauthorizedAccount(account, status, msg);
        job.status = 'error';
        job.error = rl.isRateLimit
          ? `${msg} (Lỗi giới hạn IP 429 tạm thời — chờ ít phút hoặc giữ tab web mở để trình duyệt tự relay qua IP Việt Nam)`
          : msg;
        job.lastMessage = `Lỗi: ${job.error}`;
        this.log(`❌ [@${account.username}] Lỗi khi cày "${job.questName}": ${msg}`, 'ERROR');

        // Only abort remaining quests on true account/quest bans (HTTP 403 / suspension), never on temporary HTTP 429 rate limits
        if (!rl.isRateLimit && (status === 403 || /suspend|ineligible/i.test(String(msg || '')))) {
          this.stopQuests(account.id);
        }
      }
      this._broadcastUpdate(runner);
    }
  }

  async _executeVideoLoop(account, runner, job, profile, signal) {
    const playStartWall = Date.now();
    const baseSec = Math.max(0, Math.min(job.targetSeconds, Math.floor(job.currentSeconds || 0)));
    const maxRuntimeMs = Math.max(60000, (job.targetSeconds - baseSec) * 1800 + 45000);
    const headers =
      job.taskType === 'WATCH_VIDEO_ON_MOBILE'
        ? this.getMobileHeaders(account.token)
        : this.getDesktopHeaders(account.token, account.id);

    // Smooth UI ticker updates local elapsed counter once per second without spamming HTTP
    const uiTicker = setInterval(() => {
      if (signal.aborted || job.completed) return;
      const wallElapsed = (Date.now() - playStartWall) / 1000;
      const estimated = Math.min(job.targetSeconds, Math.floor(baseSec + wallElapsed * job.playbackFactor));
      if (estimated > job.currentSeconds) {
        job.currentSeconds = estimated;
        job.updatedAt = Date.now();
        this._broadcastUpdate(runner);
      }
    }, 1000);

    try {
      while (!signal.aborted && !job.completed) {
        if (Date.now() - playStartWall > maxRuntimeMs) {
          throw new Error('Quá thời gian an toàn tối đa cho video — Đã tự động dừng để bảo vệ tài khoản.');
        }
        if (job.expiresAt && new Date(job.expiresAt).getTime() <= Date.now()) {
          throw new Error('Nhiệm vụ vừa hết hạn — Đã tự động dừng an toàn.');
        }

        const wallElapsed = (Date.now() - playStartWall) / 1000;
        const effectiveTarget = baseSec + wallElapsed * job.playbackFactor;

        if (effectiveTarget >= job.targetSeconds) {
          // Wait natural human completion buffer before sending final video-progress = targetSeconds
          const bufferMs = randomInt(profile.completionBufferRange[0], profile.completionBufferRange[1]);
          if (!(await sleepAbortable(bufferMs, signal))) return;

          const finalRes = await this._postWithRateLimit(
            `${this.apiBase}/quests/${job.questId}/video-progress`,
            { timestamp: job.targetSeconds },
            headers,
            signal,
            `[@${account.username}][${job.questName}] Video-Final`,
            {
              accountId: account.id,
              useMobileProfile: job.taskType === 'WATCH_VIDEO_ON_MOBILE',
              onWaiting: this._makeQuestWaitHandler(runner, job),
            }
          );
          if (!finalRes) return;

          const serverDone = Boolean(
            finalRes.data?.completed_at || finalRes.data?.progress?.[job.taskType]?.completed_at
          );
          job.completed = serverDone || finalRes.status === 200;
          job.currentSeconds = job.targetSeconds;
          return;
        }

        // Wait a realistic jittered interval before next video-progress update
        const remainingWallMs = Math.ceil(((job.targetSeconds - effectiveTarget) / job.playbackFactor) * 1000);
        const intervalMs = Math.min(
          Math.max(1200, remainingWallMs),
          randomInt(profile.videoIntervalRange[0], profile.videoIntervalRange[1])
        );
        if (!(await sleepAbortable(intervalMs, signal))) return;

        // Strictly never send a timestamp ahead of real wall-clock time
        const nowWallElapsed = (Date.now() - playStartWall) / 1000;
        const safeTimestamp = Math.min(
          job.targetSeconds,
          Math.floor(baseSec + nowWallElapsed * job.playbackFactor)
        );
        if (safeTimestamp <= baseSec && job.targetSeconds > baseSec) {
          continue;
        }

        // Hold final completion back by natural buffer if it hit exact target inside this tick
        if (safeTimestamp >= job.targetSeconds) {
          const bufferMs = randomInt(profile.completionBufferRange[0], profile.completionBufferRange[1]);
          if (!(await sleepAbortable(bufferMs, signal))) return;
        }

        const res = await this._postWithRateLimit(
          `${this.apiBase}/quests/${job.questId}/video-progress`,
          { timestamp: safeTimestamp },
          headers,
          signal,
          `[@${account.username}][${job.questName}] Video`,
          {
            accountId: account.id,
            useMobileProfile: job.taskType === 'WATCH_VIDEO_ON_MOBILE',
            onWaiting: this._makeQuestWaitHandler(runner, job),
          }
        );
        if (!res) return;

        const srvVal = Number(res.data?.progress?.[job.taskType]?.value ?? safeTimestamp);
        job.currentSeconds = Math.max(job.currentSeconds, Math.min(job.targetSeconds, Math.floor(srvVal)));
        job.updatedAt = Date.now();
        this._updateSyncedQuestUserStatus(account.id, job.questId, {
          progress: res.data?.progress || { [job.taskType]: { value: job.currentSeconds } },
          completed_at: res.data?.completed_at || null,
        }).catch(() => {});
        this._broadcastUpdate(runner);

        if (res.data?.completed_at || res.data?.progress?.[job.taskType]?.completed_at || safeTimestamp >= job.targetSeconds) {
          if (safeTimestamp < job.targetSeconds) {
            job.completed = Boolean(
              res.data?.completed_at || res.data?.progress?.[job.taskType]?.completed_at
            );
          } else {
            job.completed = true;
          }
          if (job.completed) return;
        }
      }
    } finally {
      clearInterval(uiTicker);
    }
  }

  async _executeGameHeartbeatLoop(account, runner, job, profile, signal) {
    // 1. Connect/update dedicated Gateway presence for this account's active games
    await this._syncQuestGatewayPresence(account, runner);

    // Wait realistic warmup after setting op:3 Playing activity
    const warmupOk = await sleepAbortable(randomInt(2000, 3200), signal);
    if (!warmupOk) return;

    const loopStartWall = Date.now();
    const maxRuntimeMs = Math.max(120000, (job.targetSeconds - (job.currentSeconds || 0)) * 1650 + 180000);
    let stagnantHeartbeats = 0;
    let heartbeatsSent = 0;
    let activityUseStreamKeyFallback = false;

    const buildHeartbeatBody = (isTerminal = false) => {
      if (job.taskType === 'STREAM_ON_DESKTOP') {
        const activeStreamKey =
          this.streamService?.status?.running &&
          this.streamService?.streamerClient?.user?.id === account.userId &&
          this.streamService?.streamKey
            ? this.streamService.streamKey
            : `call:${account.userId}:1`;
        return {
          stream_key: activeStreamKey,
          terminal: Boolean(isTerminal),
        };
      }
      if (job.taskType === 'PLAY_ACTIVITY') {
        const body = {
          terminal: Boolean(isTerminal),
        };
        if (job.applicationId) body.application_id = String(job.applicationId);
        if (activityUseStreamKeyFallback || !job.applicationId) {
          body.stream_key = `call:${account.userId}:1`;
        }
        return body;
      }
      return {
        application_id: String(job.applicationId),
        terminal: Boolean(isTerminal),
      };
    };

    const headers = this.getDesktopHeaders(account.token, account.id);

    try {
      while (!signal.aborted && !job.completed) {
        if (Date.now() - loopStartWall > maxRuntimeMs) {
          throw new Error('Quá thời gian cày tối đa — Đã tự động dừng an toàn.');
        }
        if (job.expiresAt && new Date(job.expiresAt).getTime() <= Date.now()) {
          throw new Error('Nhiệm vụ vừa hết hạn — Đã tự động dừng an toàn.');
        }

        const prevSeconds = job.currentSeconds || 0;
        let res;
        const hbOpts = {
          accountId: account.id,
          onWaiting: this._makeQuestWaitHandler(runner, job),
        };
        try {
          res = await this._postWithRateLimit(
            `${this.apiBase}/quests/${job.questId}/heartbeat`,
            buildHeartbeatBody(false),
            headers,
            signal,
            `[@${account.username}][${job.questName}] Heartbeat`,
            hbOpts
          );
        } catch (hbErr) {
          if (
            job.taskType === 'PLAY_ACTIVITY' &&
            !activityUseStreamKeyFallback &&
            hbErr.response?.status === 400
          ) {
            activityUseStreamKeyFallback = true;
            res = await this._postWithRateLimit(
              `${this.apiBase}/quests/${job.questId}/heartbeat`,
              buildHeartbeatBody(false),
              headers,
              signal,
              `[@${account.username}][${job.questName}] Heartbeat`,
              hbOpts
            );
          } else {
            throw hbErr;
          }
        }
        if (!res) return;

        heartbeatsSent++;
        const data = res.data || {};
        const rawSrvVal = data.progress?.[job.taskType]?.value ?? data.stream_progress_seconds;
        const srvVal = rawSrvVal !== undefined && rawSrvVal !== null ? Number(rawSrvVal) : prevSeconds;
        const srvDone = Boolean(data.completed_at || data.progress?.[job.taskType]?.completed_at);

        job.currentSeconds = srvDone
          ? job.targetSeconds
          : Math.max(job.currentSeconds, Math.min(job.targetSeconds, Math.floor(srvVal)));
        job.updatedAt = Date.now();
        this._updateSyncedQuestUserStatus(account.id, job.questId, {
          progress: data.progress || { [job.taskType]: { value: job.currentSeconds } },
          stream_progress_seconds: data.stream_progress_seconds,
          completed_at: data.completed_at || null,
        }).catch(() => {});
        this._broadcastUpdate(runner);

        if (srvDone || job.currentSeconds >= job.targetSeconds) {
          // Match Discord QuestProgressManager: stop immediately on completion without post-completion terminal heartbeat
          job.completed = true;
          job.currentSeconds = job.targetSeconds;
          return;
        }

        if (heartbeatsSent >= 2 && srvVal <= prevSeconds) {
          stagnantHeartbeats++;
          if (stagnantHeartbeats >= 3) {
            throw new Error(
              'Tiến độ nhiệm vụ không tăng sau 3 nhịp liên tiếp — Đã tự động dừng hẳn để tránh cảnh báo Discord!'
            );
          }
        } else {
          stagnantHeartbeats = 0;
        }

        const remainingSec = Math.max(1, job.targetSeconds - job.currentSeconds);
        const baseWaitMs = randomInt(profile.heartbeatIntervalRange[0], profile.heartbeatIntervalRange[1]);
        const waitMs =
          remainingSec * 1000 < baseWaitMs
            ? (remainingSec + randomInt(2, 5)) * 1000
            : baseWaitMs;
        if (!(await sleepAbortable(waitMs, signal))) return;
      }
    } finally {
      if (signal.aborted && !job.completed && heartbeatsSent > 0 && !this._destroyed) {
        const bucket = this._getRateLimitBucket();
        if (!(bucket.globalCooldownUntil > Date.now())) {
          try {
            await this.http.post(
              `${this.apiBase}/quests/${job.questId}/heartbeat`,
              buildHeartbeatBody(true),
              { headers, timeout: 5000 }
            );
          } catch {}
        }
      }
      await this._syncQuestGatewayPresence(account, runner).catch(() => {});
    }
  }

  /**
   * Stop either a single quest job or all jobs for a specific account.
   */
  stopQuests(accountId = null, { questId = null } = {}) {
    const account = this._resolveVaultAccount(accountId);
    const runner = this.runners.get(account.id);
    if (!runner) {
      return { success: true, stoppedCount: 0, runner: this.getRunnerStatus(account.id) };
    }

    let stoppedCount = 0;
    for (const [qid, job] of runner.jobs.entries()) {
      if (questId && qid !== String(questId)) continue;
      if (job.status === 'queued' || job.status === 'enrolling' || job.status === 'running') {
        job.status = 'stopped';
        job.lastMessage = 'Đã dừng';
        job.abortController.abort();
        stoppedCount++;
      }
    }

    this._syncQuestGatewayPresence(account, runner).catch(() => {});
    this._broadcastUpdate(runner);
    if (stoppedCount > 0) {
      this.log(
        questId
          ? `⏹ [@${account.username}] Đã dừng nhiệm vụ ${questId}.`
          : `⏹ [@${account.username}] Đã dừng toàn bộ ${stoppedCount} nhiệm vụ đang chạy.`,
        'WARN'
      );
    }

    return {
      success: true,
      stoppedCount,
      runner: this.getRunnerStatus(account.id),
    };
  }

  /**
   * Claim quest reward via /quests/{id}/claim-reward.
   * Never attempts to solve or bypass any CAPTCHA challenge returned by Discord.
   */
  async claimQuestReward(accountId = null, questId) {
    const account = this._resolveVaultAccount(accountId);
    if (!questId) throw new Error('Thiếu Quest ID để nhận thưởng.');

    try {
      const res = await this._postWithRateLimit(
        `${this.apiBase}/quests/${questId}/claim-reward`,
        { platform: 0, location: 11 },
        this.getDesktopHeaders(account.token, account.id),
        null,
        `[@${account.username}] Claim Quest ${questId}`,
        { accountId: account.id, maxAttempts: 4 }
      );
      if (!res) {
        return { success: false, message: 'Yêu cầu nhận thưởng đã bị hủy.' };
      }
      await this._updateSyncedQuestUserStatus(
        account.id,
        questId,
        { claimed_at: res.data?.claimed_at || new Date().toISOString() },
        { persist: true }
      ).catch(() => {});
      this.log(`🎁 [@${account.username}] Đã nhận thưởng Quest ${questId} thành công!`, 'SUCCESS');
      return { success: true, data: res.data };
    } catch (err) {
      const status = err.response?.status;
      const errData = err.response?.data || {};
      await this._handleUnauthorizedAccount(account, status, errData.message || err.message);

      // Strict anti-bypass guard: surface CAPTCHA requirement cleanly to the user
      if (status === 400 && (errData.captcha_key || errData.captcha_sitekey || errData.captcha_service)) {
        const msg =
          'Nhiệm vụ đã xong 100%! Discord yêu cầu bạn bấm nhận Orbs trực tiếp trong app Discord (có bước xác minh CAPTCHA).';
        this.log(`⚠️ [@${account.username}] ${msg}`, 'WARN');
        return { success: false, captchaRequired: true, message: msg };
      }

      const msg = errData.message || err.message;
      this.log(`❌ [@${account.username}] Lỗi nhận thưởng Quest ${questId}: ${msg}`, 'ERROR');
      return { success: false, status, message: msg };
    }
  }

  _normalizeAutopilotInterval(rawMinutes) {
    const allowed = [60, 180, 360, 720];
    const num = Number(rawMinutes);
    return allowed.includes(num) ? num : 180;
  }

  _initAutopilotState(prefs = {}) {
    this.autopilot = {
      enabled: Boolean(prefs?.enabled),
      intervalMinutes: this._normalizeAutopilotInterval(prefs?.intervalMinutes),
      speedProfile: SPEED_PROFILES[prefs?.speedProfile] ? prefs.speedProfile : 'safe_human',
      maxConcurrent: Math.max(1, Math.min(3, parseInt(prefs?.maxConcurrent, 10) || 1)),
      autoClaim: Boolean(prefs?.autoClaim),
      lastScanAt: prefs?.lastScanAt || null,
      nextScanAt: null,
      lastSummary: prefs?.lastSummary || null,
      scanning: false,
    };
  }

  getAutopilotStatus() {
    return {
      enabled: Boolean(this.autopilot.enabled),
      intervalMinutes: this.autopilot.intervalMinutes,
      speedProfile: this.autopilot.speedProfile,
      maxConcurrent: this.autopilot.maxConcurrent,
      autoClaim: Boolean(this.autopilot.autoClaim),
      lastScanAt: this.autopilot.lastScanAt || null,
      nextScanAt: this.autopilot.nextScanAt || null,
      lastSummary: this.autopilot.lastSummary || null,
      scanning: Boolean(this.autopilot.scanning),
      allowedIntervals: [60, 180, 360, 720],
    };
  }

  async _persistAutopilotPrefs() {
    if (!this.storage || !this.webUserId || typeof this.storage.updateUserRuntimePrefs !== 'function') {
      return;
    }
    try {
      await this.storage.updateUserRuntimePrefs(this.webUserId, {
        questAutopilot: {
          enabled: Boolean(this.autopilot.enabled),
          intervalMinutes: this.autopilot.intervalMinutes,
          speedProfile: this.autopilot.speedProfile,
          maxConcurrent: this.autopilot.maxConcurrent,
          autoClaim: Boolean(this.autopilot.autoClaim),
          lastScanAt: this.autopilot.lastScanAt || null,
          lastSummary: this.autopilot.lastSummary || null,
        },
      });
    } catch {}
  }

  initAutopilotIfEnabled() {
    if (!this.autopilot.enabled || this._destroyed || this._autopilotTimer) return;
    this.log(`🤖 Đã kích hoạt Quest Autopilot 24/7 (Chu kỳ ${this.autopilot.intervalMinutes} phút/lần).`, 'INFO');
    this._scheduleAutopilotTimer({ delayMs: Math.min(45000, this.autopilot.intervalMinutes * 60 * 1000) });
  }

  _scheduleAutopilotTimer({ delayMs } = {}) {
    if (this._autopilotTimer) {
      clearTimeout(this._autopilotTimer);
      this._autopilotTimer = null;
    }
    if (!this.autopilot.enabled || this._destroyed) {
      this.autopilot.nextScanAt = null;
      return;
    }
    const waitMs = Math.max(50, Number(delayMs) || this.autopilot.intervalMinutes * 60 * 1000);
    this.autopilot.nextScanAt = new Date(Date.now() + waitMs).toISOString();
    this._autopilotTimer = setTimeout(async () => {
      this._autopilotTimer = null;
      if (this._destroyed || !this.autopilot.enabled) return;
      try {
        await this.runAutopilotCycle();
      } catch {} finally {
        if (!this._destroyed && this.autopilot.enabled) {
          this._scheduleAutopilotTimer({ delayMs: this.autopilot.intervalMinutes * 60 * 1000 });
        }
      }
    }, waitMs);
    if (typeof this._autopilotTimer.unref === 'function') {
      this._autopilotTimer.unref();
    }
  }

  async configureAutopilot(config = {}) {
    if (config.intervalMinutes !== undefined) {
      const n = Number(config.intervalMinutes);
      if (![60, 180, 360, 720].includes(n)) {
        throw new Error('Chu kỳ Autopilot chỉ chấp nhận: 60, 180, 360 hoặc 720 phút.');
      }
      this.autopilot.intervalMinutes = n;
    }
    if (config.speedProfile !== undefined) {
      this.autopilot.speedProfile = SPEED_PROFILES[config.speedProfile] ? config.speedProfile : 'safe_human';
    }
    if (config.maxConcurrent !== undefined) {
      this.autopilot.maxConcurrent = Math.max(1, Math.min(3, parseInt(config.maxConcurrent, 10) || 1));
    }
    if (config.autoClaim !== undefined) {
      this.autopilot.autoClaim = Boolean(config.autoClaim);
    }
    if (config.enabled !== undefined) {
      this.autopilot.enabled = Boolean(config.enabled);
    }

    if (this.autopilot.enabled) {
      const quickDelay = config.scanNow ? 200 : this.autopilot.intervalMinutes * 60 * 1000;
      this._scheduleAutopilotTimer({ delayMs: quickDelay });
      this.log(
        `🤖 Quest Autopilot 24/7: BẬT (${this.autopilot.intervalMinutes} phút/lần, Tốc độ: ${SPEED_PROFILES[this.autopilot.speedProfile]?.label || this.autopilot.speedProfile}).`,
        'SUCCESS'
      );
    } else {
      if (this._autopilotTimer) {
        clearTimeout(this._autopilotTimer);
        this._autopilotTimer = null;
      }
      this.autopilot.nextScanAt = null;
      this.log('⏸️ Đã tắt Quest Autopilot 24/7.', 'INFO');
    }

    await this._persistAutopilotPrefs();
    if (this.onStatusChange && !this._destroyed) {
      this.onStatusChange({ accountId: null, overview: this.getOverviewStatus() });
    }
    return {
      success: true,
      autopilot: this.getAutopilotStatus(),
    };
  }

  async runAutopilotCycle({ force = false } = {}) {
    if (this._destroyed || (!this.autopilot.enabled && !force)) {
      return { skipped: true, reason: 'disabled' };
    }
    if (this._autopilotRunning) {
      return { skipped: true, reason: 'already_running' };
    }
    this._autopilotRunning = true;
    this.autopilot.scanning = true;
    if (this.onStatusChange && !this._destroyed) {
      this.onStatusChange({ accountId: null, overview: this.getOverviewStatus() });
    }

    const summary = {
      scannedAccounts: 0,
      startedAccounts: 0,
      queuedJobs: 0,
      skippedBusy: 0,
      skippedExpired: 0,
      skippedRestricted: 0,
      errors: 0,
    };

    try {
      const accounts = this.accountVault ? this.accountVault.getAccounts() : [];
      this.log(`🤖 [Autopilot] Bắt đầu quét nhiệm vụ mới trên ${accounts.length} tài khoản trong Két...`, 'INFO');

      for (const acc of accounts) {
        if (this._destroyed || (!this.autopilot.enabled && !force)) break;
        summary.scannedAccounts++;

        if (acc.tokenStatus === 'expired') {
          summary.skippedExpired++;
          continue;
        }
        const st = this.getRunnerStatus(acc.id);
        if (st.running) {
          summary.skippedBusy++;
          continue;
        }

        const cachedRestrict = this.accountRestrictions.get(acc.id);
        if (cachedRestrict?.questAccessSuspendedUntil && new Date(cachedRestrict.questAccessSuspendedUntil).getTime() > Date.now()) {
          summary.skippedRestricted++;
          continue;
        }

        try {
          const bucket = this._getRateLimitBucket();
          if (bucket.globalCooldownUntil > Date.now()) {
            const waitSec = Math.ceil((bucket.globalCooldownUntil - Date.now()) / 1000);
            this.log(`⏸️ [Autopilot] Tạm dừng quét các acc còn lại do Discord IP đang cooldown ${waitSec}s...`, 'WARN');
            break;
          }

          const fetched = await this.fetchQuestsForAccount(acc.id);
          if (!fetched?.success) {
            summary.errors++;
            if (fetched?.status === 429) break;
            continue;
          }

          const restr = fetched.restrictions || this.accountRestrictions.get(acc.id) || {};
          const suspended = restr.questAccessSuspendedUntil && new Date(restr.questAccessSuspendedUntil).getTime() > Date.now();
          if (suspended) {
            summary.skippedRestricted++;
            continue;
          }
          const enrollBlocked = restr.questEnrollmentBlockedUntil && new Date(restr.questEnrollmentBlockedUntil).getTime() > Date.now();

          const eligible = (fetched.quests || []).filter((q) => {
            if (q.statusCategory !== 'uncompleted' || !q.supported) return false;
            if (enrollBlocked && !q.enrolledAt) return false;
            return true;
          });

          if (eligible.length > 0) {
            const started = await this.startQuests(acc.id, {
              questIds: eligible.map((q) => q.id),
              speedProfile: this.autopilot.speedProfile,
              maxConcurrent: this.autopilot.maxConcurrent,
              autoClaim: this.autopilot.autoClaim,
            });
            if (started?.success && Array.isArray(started.queuedIds) && started.queuedIds.length > 0) {
              summary.startedAccounts++;
              summary.queuedJobs += started.queuedIds.length;
              this.log(
                `🤖 [Autopilot] Đã tự khởi chạy ${started.queuedIds.length} nhiệm vụ mới cho @${acc.username}.`,
                'SUCCESS'
              );
            }
          }
        } catch (err) {
          summary.errors++;
          this.log(`⚠️ [Autopilot] Bỏ qua @${acc.username}: ${err.message}`, 'WARN');
        }

        if (this._autopilotAccountDelayMs > 0) {
          await sleepAbortable(this._autopilotAccountDelayMs, null).catch(() => {});
        }
      }

      this.autopilot.lastScanAt = new Date().toISOString();
      this.autopilot.lastSummary = summary;
      this.log(
        `✅ [Autopilot] Quét xong ${summary.scannedAccounts} tài khoản: khởi chạy ${summary.queuedJobs} quest trên ${summary.startedAccounts} acc (Bận: ${summary.skippedBusy}, Giới hạn: ${summary.skippedRestricted}, Hết hạn: ${summary.skippedExpired}).`,
        'INFO'
      );
      await this._persistAutopilotPrefs();
      return { skipped: false, summary };
    } finally {
      this._autopilotRunning = false;
      this.autopilot.scanning = false;
      if (this.onStatusChange && !this._destroyed) {
        this.onStatusChange({ accountId: null, overview: this.getOverviewStatus() });
      }
    }
  }

  destroy() {
    this._destroyed = true;
    if (this._autopilotTimer) {
      clearTimeout(this._autopilotTimer);
      this._autopilotTimer = null;
    }
    this.autopilot.scanning = false;
    this.autopilot.nextScanAt = null;
    for (const runner of this.runners.values()) {
      for (const job of runner.jobs.values()) {
        try {
          job.abortController.abort();
        } catch {}
      }
      if (runner.questGateway) {
        try {
          runner.questGateway.disconnect();
        } catch {}
        runner.questGateway = null;
      }
    }
    for (const pending of this.pendingRelayRequests.values()) {
      clearTimeout(pending.timer);
      if (pending.signal && pending.onAbort) {
        try { pending.signal.removeEventListener('abort', pending.onAbort); } catch {}
      }
      try { pending.resolve({ aborted: true }); } catch {}
    }
    this.pendingRelayRequests.clear();
    this.runners.clear();
    this.questCatalogCache.clear();
    this.syncedQuestsByAccount.clear();
    this.accountRestrictions.clear();
    this.accountClientIds.clear();
  }
}

module.exports = {
  QuestService,
  SPEED_PROFILES,
  TASK_PRIORITY,
  SUPPORTED_TASK_TYPES,
  AUTOPILOT_INTERVALS: [60, 180, 360, 720],
  DEFAULT_DESKTOP_BUILD_NUMBER,
  DESKTOP_SUPER_PROPERTIES,
  MOBILE_SUPER_PROPERTIES,
};
