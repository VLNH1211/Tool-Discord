const axios = require('axios');
const DiscordGatewayManager = require('./gateway');

const DISCORD_API_BASE = 'https://discord.com/api/v9';

// Desktop Electron Client Profile (required by Discord for /quests/*/heartbeat, /enroll, /claim-reward)
const DESKTOP_SUPER_PROPERTIES = {
  os: 'Windows',
  browser: 'Discord Client',
  release_channel: 'stable',
  client_version: '1.0.9188',
  os_version: '10.0.22631',
  os_arch: 'x64',
  app_arch: 'x64',
  system_locale: 'vi',
  has_client_mods: false,
  browser_user_agent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9188 Chrome/130.0.6723.191 Electron/33.4.0 Safari/537.36',
  browser_version: '33.4.0',
  client_build_number: 388142,
  native_build_number: 60542,
  client_event_source: null,
};
const DESKTOP_SUPER_PROPERTIES_B64 = Buffer.from(JSON.stringify(DESKTOP_SUPER_PROPERTIES)).toString('base64');

// Mobile iOS Client Profile (used strictly for WATCH_VIDEO_ON_MOBILE /video-progress calls)
const MOBILE_SUPER_PROPERTIES = {
  os: 'iOS',
  browser: 'Discord iOS',
  release_channel: 'stable',
  client_version: '268.0',
  os_version: '18.2',
  os_arch: 'arm64',
  system_locale: 'vi',
  browser_user_agent: 'Discord-iOS/268.0 (iPhone; iOS 18.2; Scale/3.00)',
  browser_version: '268.0',
  client_build_number: 71942,
  native_build_number: 71942,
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
    description: 'Video 30s chạy ~33-36s • Game nhịp 25-32s/lần • Không bao giờ vượt tốc',
    enrollDelayRange: [1400, 2800],
    postEnrollDelayRange: [1800, 3200],
    staggerDelayRange: [2200, 3600],
    videoIntervalRange: [8000, 12000],
    playbackFactorRange: [0.92, 0.98],
    completionBufferRange: [2500, 5000],
    heartbeatIntervalRange: [25000, 32000],
  },
  relaxed_stealth: {
    id: 'relaxed_stealth',
    label: 'Siêu Cẩn Trọng (Chậm rãi)',
    description: 'Video 30s chạy ~36-41s • Game nhịp 32-42s/lần • Trễ ngẫu nhiên cao',
    enrollDelayRange: [2200, 4000],
    postEnrollDelayRange: [2500, 4200],
    staggerDelayRange: [3000, 5000],
    videoIntervalRange: [10000, 15000],
    playbackFactorRange: [0.86, 0.93],
    completionBufferRange: [4000, 7000],
    heartbeatIntervalRange: [32000, 42000],
  },
  balanced_fast: {
    id: 'balanced_fast',
    label: 'Nhịp Nhanh Hợp Lệ (1.0x Thực Tế)',
    description: 'Video 30s chạy ~32-33s • Game nhịp 20-24s/lần • Chuẩn 1.0x thời gian thực',
    enrollDelayRange: [900, 1600],
    postEnrollDelayRange: [1000, 1800],
    staggerDelayRange: [1500, 2500],
    videoIntervalRange: [6500, 9000],
    playbackFactorRange: [1.0, 1.0],
    completionBufferRange: [1500, 2500],
    heartbeatIntervalRange: [20000, 24000],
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

class QuestService {
  constructor({ webUserId, accountVault, streamService = null, onStatusChange = null, onLog = null, apiBase = null, httpClient = null, createGateway = null } = {}) {
    this.webUserId = webUserId || 'default';
    this.accountVault = accountVault;
    this.streamService = streamService;
    this.onStatusChange = onStatusChange;
    this.onLog = onLog;
    this.apiBase = apiBase || DISCORD_API_BASE;
    this.http = httpClient || axios;
    this.createGateway = createGateway || (() => new DiscordGatewayManager());

    // Vault accountId -> Runner state + live jobs
    this.runners = new Map();
    // Vault accountId -> Last normalized quest catalog cache
    this.questCatalogCache = new Map();
    this._destroyed = false;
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

  getDesktopHeaders(token) {
    return {
      Authorization: this._cleanToken(token),
      'Content-Type': 'application/json',
      'User-Agent': DESKTOP_SUPER_PROPERTIES.browser_user_agent,
      'X-Super-Properties': DESKTOP_SUPER_PROPERTIES_B64,
      'X-Discord-Locale': 'vi',
      'X-Discord-Timezone': 'Asia/Saigon',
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
      Accept: '*/*',
    };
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
        maxConcurrent: 3,
        autoClaim: false,
        jobs: new Map(),
        questGateway: null,
        gatewayToken: null,
        gatewayReadyPromise: null,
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
    const applicationId =
      (chosenTask?.applications && chosenTask.applications[0]?.id) || app.id || null;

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
    const isNotStarted = Boolean(startsAt && startsAt > now);
    const isExpired = Boolean(expiresAt && expiresAt <= now);

    let statusCategory = 'uncompleted';
    if (claimedAt) {
      statusCategory = 'claimed';
    } else if (completedAt || (liveJob && liveJob.completed)) {
      statusCategory = 'claimable';
    } else if (isExpired || isNotStarted) {
      statusCategory = 'expired';
    }

    const questName = messages.quest_name || messages.game_title || app.name || 'Discord Quest';
    const gameTitle = messages.game_title || app.name || questName;
    const publisher =
      cfg.cosponsor_metadata?.name || messages.game_publisher || app.name || 'Discord';

    const progressPercent =
      targetSeconds > 0 ? Math.min(100, Math.round((currentSeconds / targetSeconds) * 100)) : 0;

    return {
      id: questId,
      questName,
      gameTitle,
      publisher,
      taskDescription:
        chosenTask?.messages?.task_description ||
        chosenTask?.messages?.task_title ||
        (isVideo
          ? `Xem video trong ${targetSeconds} giây`
          : `Chơi ${gameTitle} trong ${Math.round(targetSeconds / 60)} phút`),
      applicationId: applicationId ? String(applicationId) : null,
      taskType: chosenTaskType || 'UNKNOWN',
      availableTaskTypes: taskKeys,
      isVideo,
      supported: isSupported,
      unsupportedReason: isSupported
        ? null
        : `Loại nhiệm vụ ${chosenTaskType || 'này'} chưa hỗ trợ cày tự động từ xa`,
      targetSeconds,
      currentSeconds,
      progressPercent,
      enrolledAt,
      completedAt: completedAt || (liveJob?.completed ? new Date().toISOString() : null),
      claimedAt,
      startsAt: cfg.starts_at || null,
      expiresAt: cfg.expires_at || null,
      statusCategory,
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
      total: normalizedQuests.length,
    };
    for (const q of normalizedQuests) {
      if (counts[q.statusCategory] !== undefined) {
        counts[q.statusCategory]++;
      }
    }
    return counts;
  }

  async _handleUnauthorizedAccount(account, statusCode, message) {
    if (statusCode === 401 && this.accountVault && typeof this.accountVault.setTokenHealth === 'function') {
      try {
        await this.accountVault.setTokenHealth(account.id, 'expired', {
          error: `Token hết hạn hoặc bị đổi mật khẩu (${message || '401'})`,
        });
      } catch {}
    }
  }

  /**
   * Fetch all quests directly for ANY vault account without switching global activeAccountId.
   */
  async fetchQuestsForAccount(accountId = null) {
    const account = this._resolveVaultAccount(accountId);
    const runner = this.runners.get(account.id);

    try {
      const res = await this.http.get(`${this.apiBase}/quests/@me`, {
        headers: this.getDesktopHeaders(account.token),
        timeout: 12000,
      });

      const payload = res.data || {};
      const rawQuests = Array.isArray(payload.quests) ? payload.quests : [];
      const excludedIds = new Set(
        (Array.isArray(payload.excluded_quests) ? payload.excluded_quests : []).map((q) =>
          String(q.id)
        )
      );

      const quests = [];
      for (const rq of rawQuests) {
        const liveJob = runner ? runner.jobs.get(String(rq.id)) : null;
        const norm = this.normalizeQuest(rq, excludedIds, liveJob);
        if (norm) quests.push(norm);
      }

      // Sort: running/queued first, then uncompleted, claimable, claimed, expired
      const order = { uncompleted: 0, claimable: 1, claimed: 2, expired: 3 };
      quests.sort((a, b) => {
        const aActive = a.jobStatus === 'running' || a.jobStatus === 'enrolling' || a.jobStatus === 'queued';
        const bActive = b.jobStatus === 'running' || b.jobStatus === 'enrolling' || b.jobStatus === 'queued';
        if (aActive !== bActive) return aActive ? -1 : 1;
        if (order[a.statusCategory] !== order[b.statusCategory]) {
          return order[a.statusCategory] - order[b.statusCategory];
        }
        return (a.isVideo === b.isVideo) ? 0 : (a.isVideo ? -1 : 1);
      });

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
        questEnrollmentBlockedUntil: payload.quest_enrollment_blocked_until || null,
        runnerStatus: this.getRunnerStatus(account.id),
      };
    } catch (error) {
      const status = error.response?.status || null;
      const msg = error.response?.data?.message || error.message;
      await this._handleUnauthorizedAccount(account, status, msg);

      return {
        success: false,
        status,
        message:
          status === 401
            ? `Token tài khoản @${account.username} đã hết hạn (401). Vui lòng cập nhật lại Token.`
            : `Lỗi tải danh sách nhiệm vụ cho @${account.username}: ${msg}`,
        quests: [],
        counts: { uncompleted: 0, claimable: 0, claimed: 0, expired: 0, total: 0 },
      };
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
        maxConcurrent: 3,
        autoClaim: false,
        activeCount: 0,
        queuedCount: 0,
        completedCount: 0,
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
  async startQuests(accountId = null, { questIds = [], speedProfile = 'safe_human', maxConcurrent = 3, autoClaim = false } = {}) {
    const account = this._resolveVaultAccount(accountId);
    const runner = this._getOrCreateRunner(account);

    if (!Array.isArray(questIds) || questIds.length === 0) {
      throw new Error('Vui lòng chọn ít nhất 1 nhiệm vụ để cày.');
    }

    const profile = SPEED_PROFILES[speedProfile] ? SPEED_PROFILES[speedProfile] : SPEED_PROFILES.safe_human;
    runner.speedProfile = profile.id;
    runner.maxConcurrent = Math.max(1, Math.min(5, parseInt(maxConcurrent, 10) || 3));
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

    const queuedIds = [];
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

      runner.jobs.set(qid, {
        questId: qid,
        questName: q.questName,
        gameTitle: q.gameTitle,
        applicationId: q.applicationId,
        taskType: q.taskType,
        isVideo: q.isVideo,
        targetSeconds: q.targetSeconds,
        initialSeconds: q.currentSeconds || 0,
        currentSeconds: q.currentSeconds || 0,
        enrolledAt: q.enrolledAt,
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
      queuedIds.push(qid);
    }

    if (queuedIds.length === 0) {
      throw new Error('Các nhiệm vụ được chọn đều đã hoàn thành, đang chạy hoặc chưa hỗ trợ.');
    }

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
      let staggerIndex = 0;
      const runningPromises = new Set();

      const launchNext = () => {
        if (this._destroyed) return;
        const activeJobsCount = Array.from(runner.jobs.values()).filter(
          (j) => j.status === 'running' || j.status === 'enrolling'
        ).length;

        let availableSlots = runner.maxConcurrent - activeJobsCount;
        if (availableSlots <= 0) return;

        for (const job of runner.jobs.values()) {
          if (availableSlots <= 0) break;
          if (job.status !== 'queued' || job.abortController.signal.aborted) continue;

          availableSlots--;
          const profile = SPEED_PROFILES[runner.speedProfile] || SPEED_PROFILES.safe_human;
          const initialStaggerMs =
            staggerIndex === 0
              ? 0
              : randomInt(profile.staggerDelayRange[0], profile.staggerDelayRange[1]) * staggerIndex;
          staggerIndex++;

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
      this._broadcastUpdate(runner);
    }
  }

  async _postWithRateLimit(url, body, headers, signal, label) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (signal?.aborted || this._destroyed) return null;
      try {
        return await this.http.post(url, body, { headers, timeout: 12000, signal });
      } catch (err) {
        if (signal?.aborted || err.name === 'CanceledError' || err.code === 'ERR_CANCELED') {
          return null;
        }
        const status = err.response?.status;
        if (status === 429 && attempt < 3) {
          const retrySec = Number(err.response?.data?.retry_after || 5);
          const waitMs = Math.ceil(retrySec * 1000) + randomInt(1200, 2200);
          this.log(`⏳ ${label} gặp rate-limit 429 -> tạm nghỉ ${(waitMs / 1000).toFixed(1)}s...`, 'WARN');
          const ok = await sleepAbortable(waitMs, signal);
          if (!ok) return null;
          continue;
        }
        throw err;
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
          this.getDesktopHeaders(account.token),
          signal,
          `[@${account.username}][${job.questName}] Enroll`
        );
        if (!enrollRes) {
          job.status = 'stopped';
          this._broadcastUpdate(runner);
          return;
        }
        job.enrolledAt = enrollRes.data?.enrolled_at || new Date().toISOString();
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
        job.status = 'completed';
        job.currentSeconds = job.targetSeconds;
        job.lastMessage = 'Hoàn thành 100%!';
        this.log(`🎉 [@${account.username}] Đã cày xong 100% nhiệm vụ "${job.questName}"!`, 'SUCCESS');

        if (runner.autoClaim) {
          const claimRes = await this.claimQuestReward(account.id, job.questId);
          if (claimRes.success) {
            job.lastMessage = 'Hoàn thành & Đã nhận thưởng!';
          } else if (claimRes.captchaRequired) {
            job.lastMessage = 'Xong 100% (Cần nhận trực tiếp trên Discord vì CAPTCHA)';
          }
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
        await this._handleUnauthorizedAccount(account, status, msg);
        job.status = 'error';
        job.error = msg;
        job.lastMessage = `Lỗi: ${msg}`;
        this.log(`❌ [@${account.username}] Lỗi khi cày "${job.questName}": ${msg}`, 'ERROR');
      }
      this._broadcastUpdate(runner);
    }
  }

  async _executeVideoLoop(account, runner, job, profile, signal) {
    const playStartWall = Date.now();
    const baseSec = Math.max(0, Math.min(job.targetSeconds, Math.floor(job.currentSeconds || 0)));
    const headers =
      job.taskType === 'WATCH_VIDEO_ON_MOBILE'
        ? this.getMobileHeaders(account.token)
        : this.getDesktopHeaders(account.token);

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
            `[@${account.username}][${job.questName}] Video-Final`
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
          `[@${account.username}][${job.questName}] Video`
        );
        if (!res) return;

        const srvVal = Number(res.data?.progress?.[job.taskType]?.value ?? safeTimestamp);
        job.currentSeconds = Math.max(job.currentSeconds, Math.min(job.targetSeconds, Math.floor(srvVal)));
        job.updatedAt = Date.now();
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
          stream_key: `call:${account.userId}:1`,
          terminal: Boolean(isTerminal),
        };
        if (job.applicationId) body.application_id = String(job.applicationId);
        return body;
      }
      return {
        application_id: String(job.applicationId),
        terminal: Boolean(isTerminal),
      };
    };

    const headers = this.getDesktopHeaders(account.token);

    try {
      while (!signal.aborted && !job.completed) {
        const res = await this._postWithRateLimit(
          `${this.apiBase}/quests/${job.questId}/heartbeat`,
          buildHeartbeatBody(false),
          headers,
          signal,
          `[@${account.username}][${job.questName}] Heartbeat`
        );
        if (!res) return;

        const data = res.data || {};
        const srvVal = Number(
          data.progress?.[job.taskType]?.value ?? data.stream_progress_seconds ?? job.currentSeconds
        );
        const srvDone = Boolean(data.completed_at || data.progress?.[job.taskType]?.completed_at);

        job.currentSeconds = srvDone
          ? job.targetSeconds
          : Math.max(job.currentSeconds, Math.min(job.targetSeconds, Math.floor(srvVal)));
        job.updatedAt = Date.now();
        this._broadcastUpdate(runner);

        if (srvDone || job.currentSeconds >= job.targetSeconds) {
          // Send final terminal:true heartbeat gracefully
          await this._postWithRateLimit(
            `${this.apiBase}/quests/${job.questId}/heartbeat`,
            buildHeartbeatBody(true),
            headers,
            signal,
            `[@${account.username}][${job.questName}] Final-Heartbeat`
          ).catch(() => {});
          job.completed = true;
          job.currentSeconds = job.targetSeconds;
          return;
        }

        const waitMs = randomInt(profile.heartbeatIntervalRange[0], profile.heartbeatIntervalRange[1]);
        if (!(await sleepAbortable(waitMs, signal))) return;
      }
    } finally {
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
      const res = await this.http.post(
        `${this.apiBase}/quests/${questId}/claim-reward`,
        { platform: 0, location: 11 },
        { headers: this.getDesktopHeaders(account.token), timeout: 12000 }
      );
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

  destroy() {
    this._destroyed = true;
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
    this.runners.clear();
  }
}

module.exports = {
  QuestService,
  SPEED_PROFILES,
  TASK_PRIORITY,
  SUPPORTED_TASK_TYPES,
  DESKTOP_SUPER_PROPERTIES,
  MOBILE_SUPER_PROPERTIES,
};
