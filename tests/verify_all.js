/* eslint-disable no-console */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const axios = require('axios');

const ROOT = path.join(__dirname, '..');

function logPass(label) {
  console.log(`[PASS] ${label}`);
}

async function testDomParityAndUiFormatting() {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');

  // 1. Check duplicate static IDs in HTML
  const idCounts = new Map();
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
    const id = m[1];
    idCounts.set(id, (idCounts.get(id) || 0) + 1);
  }
  const duplicates = [...idCounts.entries()].filter(([, c]) => c > 1);
  assert.strictEqual(duplicates.length, 0, `Duplicate HTML IDs found: ${JSON.stringify(duplicates)}`);

  // 2. Check all getElementById references in app.js & inline HTML exist in HTML (except dynamic/runtime IDs)
  const allowedDynamicIds = new Set([
    'btnExpiredRelogin',
    'btnLogout',
    'questActiveAccountName',
    'streamResolution',
    'toastContainer',
  ]);
  const missingIds = new Set();
  for (const src of [appJs, html]) {
    for (const m of src.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)) {
      const id = m[1];
      if (!idCounts.has(id) && !allowedDynamicIds.has(id)) {
        missingIds.add(id);
      }
    }
  }
  assert.strictEqual(missingIds.size, 0, `Missing static HTML IDs referenced in JS: ${[...missingIds].join(', ')}`);

  // 3. Verify all new Suite v5.2 DOM IDs & filter pills exist
  const requiredV52Ids = [
    'streamDaveDiagText',
    'streamScienceStatusText',
    'streamCheckpointStatusText',
    'streamProfileBadgeStatusText',
    'btnStreamCheckpoint',
    'btnCheckStreamBadge',
    'webhookUrlInput',
    'webhookStatusBadge',
    'webhookMaskedPreview',
    'webhookEnabledToggle',
    'webhookEvtQuest',
    'webhookEvtToken',
    'webhookEvtRestrict',
    'webhookEvtStream',
    'btnSaveWebhookConfig',
    'btnTestWebhook',
    'btnClearWebhook',
    'questAutopilotEnabledToggle',
    'questAutopilotIntervalSelect',
    'questAutopilotAutoClaimToggle',
    'questAutopilotStatusBadge',
    'questAutopilotLastScanText',
    'btnSaveQuestAutopilot',
    'btnRunAutopilotScanNow',
    'questStatOrbsReady',
  ];
  for (const id of requiredV52Ids) {
    assert(idCounts.has(id), `Expected v5.2 HTML id="${id}" missing`);
  }
  for (const lf of ['ALL', 'QUEST', 'STREAM', 'STEAM', 'PLAYTIME', 'ERROR']) {
    assert(html.includes(`data-logfilter="${lf}"`), `Missing log filter button data-logfilter="${lf}"`);
  }

  // Verify SAMURAI branding assets exist & are valid non-empty files
  for (const relAsset of ['public/img/samurai-emblem.png', 'public/img/samurai-mark.png', 'public/favicon.svg']) {
    const absAsset = path.join(ROOT, relAsset);
    assert(fs.existsSync(absAsset) && fs.statSync(absAsset).size > 200, `Missing SAMURAI branding asset: ${relAsset}`);
  }

  // 4. Verify Achievement count-based progress formatting (fixes 0s / 5s bug)
  const formatMock = {
    formatQuestSeconds(totalSec) {
      const s = Math.max(0, Math.floor(Number(totalSec) || 0));
      const m = String(Math.floor(s / 60)).padStart(2, '0');
      const rem = String(s % 60).padStart(2, '0');
      return `${m}:${rem}`;
    },
    _isCountBasedQuestTask(taskType) {
      return taskType === 'ACHIEVEMENT_IN_ACTIVITY' || taskType === 'ACHIEVEMENT_IN_GAME';
    },
    _formatQuestProgressText(q, curSec, targetSec) {
      const cur = Number.isFinite(curSec) ? curSec : (Number(q?.currentSeconds) || 0);
      const target = Number.isFinite(targetSec) ? targetSec : (Number(q?.targetSeconds) || 0);
      if (this._isCountBasedQuestTask(q?.taskType)) {
        return `${Math.floor(cur)} / ${Math.floor(target)} mục tiêu`;
      }
      return `${this.formatQuestSeconds(cur)} / ${this.formatQuestSeconds(target)}`;
    },
  };
  // Sanity-check that real app.js contains the exact method bodies
  assert(appJs.includes('_isCountBasedQuestTask(taskType)'), 'app.js missing _isCountBasedQuestTask');
  assert(appJs.includes("return `${Math.floor(cur)} / ${Math.floor(target)} mục tiêu`;"), 'app.js missing goal formatter');
  assert(!appJs.includes('https://discord.com/api/'), 'app.js must NEVER call https://discord.com/api/ directly from the browser');
  assert.strictEqual(formatMock._formatQuestProgressText({ taskType: 'ACHIEVEMENT_IN_ACTIVITY' }, 0, 5), '0 / 5 mục tiêu');
  assert.strictEqual(formatMock._formatQuestProgressText({ taskType: 'ACHIEVEMENT_IN_GAME' }, 2, 5), '2 / 5 mục tiêu');
  assert.strictEqual(formatMock._formatQuestProgressText({ taskType: 'WATCH_VIDEO' }, 15, 30), '00:15 / 00:30');

  // Verify Hugging Face Spaces Docker packaging & iframe-safe session cookie configuration
  const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
  const dockerignore = fs.readFileSync(path.join(ROOT, '.dockerignore'), 'utf8');
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert(dockerfile.includes('node:22-bookworm-slim'), 'Dockerfile must use glibc bookworm-slim image');
  assert(dockerfile.includes('USER 1000'), 'Dockerfile must run as UID 1000 for Hugging Face Spaces');
  assert(dockerfile.includes('PORT=7860') && dockerfile.includes('EXPOSE 7860'), 'Dockerfile must expose port 7860');
  assert(dockerfile.includes('npm install') && !dockerfile.includes('npm ci'), 'Dockerfile must use npm install (package-lock.json is gitignored)');
  assert(dockerignore.includes('node_modules') && dockerignore.includes('data'), '.dockerignore must exclude node_modules and data');
  assert(readme.startsWith('---') && readme.includes('sdk: docker') && readme.includes('app_port: 7860'), 'README.md must declare HF Spaces Docker YAML frontmatter on port 7860');

  const authService = require('../services/authService');
  const prevSpaceId = process.env.SPACE_ID;
  try {
    process.env.SPACE_ID = 'u/s';
    let capturedCookie = null;
    authService.setSessionCookie(
      { secure: false, headers: { 'x-forwarded-proto': 'https' } },
      { cookie: (name, val, opts) => { capturedCookie = { name, val, opts }; } },
      'tok_hf_123'
    );
    assert.strictEqual(capturedCookie?.opts?.sameSite, 'none', 'HF Spaces HTTPS cookie must use SameSite=None');
    assert.strictEqual(capturedCookie?.opts?.secure, true, 'HF Spaces HTTPS cookie must set Secure=true');
  } finally {
    if (prevSpaceId === undefined) delete process.env.SPACE_ID;
    else process.env.SPACE_ID = prevSpaceId;
  }

  logPass('DOM ID parity, v5.2 elements & Achievement progress formatting');
}

function testStorageRuntimePrefsEncryption() {
  delete process.env.DATABASE_URL;
  const storage = require('../services/storage');
  storage.signingSecret = 'unit-test-secret-key-at-least-32-chars!!';
  storage.cryptoKey = crypto.createHash('sha256').update(storage.signingSecret).digest();

  const rawPrefs = {
    activePlaytime: { running: false, config: null },
    activeStream: {
      running: true,
      config: {
        streamerAccountId: 'acc1',
        viewerAccountId: null,
        customViewerToken: 'my_super_secret_viewer_token_xyz',
        channelId: '123456789012345678',
      },
    },
    notifications: {
      enabled: true,
      webhookUrl: 'https://discord.com/api/webhooks/123456789012345678/abcDEF1234567890',
      events: { questCompleted: true },
    },
  };

  const serialized = storage._serializeRuntimePrefs(rawPrefs);
  assert.strictEqual(serialized.activeStream.config.customViewerToken, undefined, 'Plaintext viewer token must be stripped');
  assert(
    typeof serialized.activeStream.config.customViewerTokenEnc === 'string' &&
      serialized.activeStream.config.customViewerTokenEnc.startsWith('enc:v1:'),
    'customViewerTokenEnc must be AES-256-GCM encrypted'
  );
  assert.strictEqual(serialized.notifications.webhookUrl, undefined, 'Plaintext webhook URL must be stripped');
  assert(
    typeof serialized.notifications.webhookUrlEnc === 'string' &&
      serialized.notifications.webhookUrlEnc.startsWith('enc:v1:'),
    'webhookUrlEnc must be AES-256-GCM encrypted'
  );

  const hydrated = storage._hydrateRuntimePrefs(serialized);
  assert.strictEqual(hydrated.activeStream.config.customViewerToken, 'my_super_secret_viewer_token_xyz');
  assert.strictEqual(
    hydrated.notifications.webhookUrlEnc,
    'https://discord.com/api/webhooks/123456789012345678/abcDEF1234567890'
  );

  // Tampered ciphertext must cleanly return empty string rather than crashing
  const tampered = storage.decryptSecret(`${serialized.notifications.webhookUrlEnc.slice(0, -4)}ffff`);
  assert.strictEqual(tampered, '');

  logPass('Storage AES-256-GCM runtimePrefs encryption & tamper guard');
}

async function testWebhookServiceValidationAndDelivery() {
  const { WebhookService, validateDiscordWebhookUrl, maskWebhookUrl } = require('../services/webhookService');

  const invalidUrls = [
    'http://discord.com/api/webhooks/123456789012345678/abcDEF123456',
    'https://evil.com/api/webhooks/123456789012345678/abcDEF123456',
    'https://127.0.0.1/api/webhooks/123456789012345678/abcDEF123456',
    'https://169.254.169.254/latest/meta-data',
    'https://discord.com/channels/123/456',
  ];
  for (const u of invalidUrls) {
    assert.throws(() => validateDiscordWebhookUrl(u), /Webhook|HTTPS|Discord/);
  }
  assert.strictEqual(validateDiscordWebhookUrl(''), null);

  const validUrls = [
    'https://discord.com/api/webhooks/123456789012345678/tokenABC_123-xyz',
    'https://canary.discord.com/api/v10/webhooks/123456789012345678/tokenABC_123-xyz',
    'https://ptb.discord.com/api/webhooks/123456789012345678/tokenABC_123-xyz',
    'https://discordapp.com/api/webhooks/123456789012345678/tokenABC_123-xyz',
  ];
  for (const u of validUrls) {
    const normalized = validateDiscordWebhookUrl(u);
    assert(typeof normalized === 'string' && normalized.startsWith('https://'), `Should accept valid Discord webhook: ${u}`);
  }

  const masked = maskWebhookUrl('https://discord.com/api/webhooks/123456789012345678/secretToken1234567890');
  assert(!masked.includes('secretToken1234567890'), 'Masked URL must never reveal secret token');
  assert(masked.includes('123456789012345678'), 'Masked URL keeps webhook channel ID');

  let persistedPatch = null;
  const mockStorage = {
    async updateUserRuntimePrefs(_uid, patch) {
      persistedPatch = patch;
    },
  };
  const sentRequests = [];
  const mockHttp = {
    async post(url, body) {
      sentRequests.push({ url, body });
      return { status: 204, data: '' };
    },
  };

  const svc = new WebhookService({
    webUserId: 'u1',
    storage: mockStorage,
    httpClient: mockHttp,
    initialConfig: {},
  });

  await assert.rejects(
    () => svc.updateConfig({ webhookUrl: 'https://evil.com/api/webhooks/123456789012345678/secretToken123456', enabled: true }),
    /Webhook|Discord/
  );

  const safeCfg = await svc.updateConfig({
    webhookUrl: 'https://discord.com/api/webhooks/123456789012345678/secretToken1234567890',
    enabled: true,
    events: { questCompleted: true, tokenExpired: false, questRestricted: true, streamAlert: true },
  });
  assert.strictEqual(safeCfg.enabled, true);
  assert.strictEqual(safeCfg.hasWebhook, true);
  assert(persistedPatch?.notifications?.webhookUrlEnc);

  const rTest = await svc.sendTest();
  assert.strictEqual(rTest.success, true);
  assert.strictEqual(sentRequests.length, 1);

  const rDisabledEvt = await svc.notify({ eventType: 'tokenExpired', title: 'skip' });
  assert.strictEqual(rDisabledEvt.skipped, true);
  assert.strictEqual(rDisabledEvt.reason, 'event_muted');

  const rQuest1 = await svc.notify({ eventType: 'questCompleted', dedupeKey: 'q:1', cooldownMs: 60000, title: 'Done' });
  assert.strictEqual(rQuest1.success, true);
  const rQuestDup = await svc.notify({ eventType: 'questCompleted', dedupeKey: 'q:1', cooldownMs: 60000, title: 'Done' });
  assert.strictEqual(rQuestDup.skipped, true);
  assert.strictEqual(rQuestDup.reason, 'cooldown');

  logPass('WebhookService SSRF allowlist, masking, persistence, toggles & dedupe');
}

async function testDaveStatsAndStreamWatchdog() {
  const { DaveVoiceConnection } = require('../services/daveRtcClient');
  const StreamService = require('../services/streamService');

  const conn = new DaveVoiceConnection({
    userId: '111',
    channelId: '222',
    guildId: '333',
    token: 'fake',
    log: () => {},
  });
  const st0 = conn.getStatus();
  assert(st0.daveStats && typeof st0.daveStats === 'object', 'DaveVoiceConnection.getStatus must include daveStats');
  assert.strictEqual(st0.daveStats.transitionsExecuted, 0);

  // Verify binary opcode 29 (DaveMlsAnnounceCommitTransition) transitionId=0 & transitionsExecuted stats
  let ackedTransitionId = null;
  let ackOp = null;
  conn._sendJson = (op, data) => {
    ackOp = op;
    if (data && data.transition_id !== undefined) ackedTransitionId = data.transition_id;
  };
  conn._sendBinary = () => {};
  conn._initDave(1);
  assert(conn.dave, 'DaveSessionManager must be initialized by _initDave');
  conn.dave.session = {
    protocolVersion: 1,
    processCommit: () => true,
    prepareTransition: () => {},
    executeTransition: () => {},
    canEncrypt: () => true,
  };
  // Binary payload passed to _handleBinaryMessage(op, payload): transition_id (2 bytes BE) + commit bytes
  const commitMsg = Buffer.from([0x00, 0x00, 0xaa, 0xbb]);
  conn._handleBinaryMessage(29, commitMsg);
  assert.strictEqual(conn.daveStats.commitsHandled, 1);
  assert.strictEqual(ackOp, null, 'transition_id=0 executes locally without DaveTransitionReady');
  // Non-zero transition_id=7 sends DaveTransitionReady (op 23) and awaits op 22 executeTransition
  const commitMsgNz = Buffer.from([0x00, 0x07, 0xaa, 0xbb]);
  conn._handleBinaryMessage(29, commitMsgNz);
  assert.strictEqual(ackOp, 23, 'Non-zero transition_id must send DaveTransitionReady (op 23)');
  assert.strictEqual(ackedTransitionId, 7);
  assert(conn.daveStats.transitionsExecuted >= 1, 'Expected transitionsExecuted >= 1 after transitionId=0');

  // StreamService watchdog alert after >= 3 viewer reconnect attempts + stopStream cleanup
  const stream = new StreamService();
  const alerts = [];
  stream.webhookService = {
    async notify(payload) {
      alerts.push(payload);
      return { success: true };
    },
  };
  stream.isRunning = true;
  stream.viewerReconnectAttempts = 2; // next attempt becomes 3
  stream.viewerToken = 'vtok';
  stream.channelId = 'ch1';
  stream.channelName = 'Test Voice';
  stream.guildId = 'g1';
  stream.viewerUsername = 'alt_viewer';
  stream._cleanupViewerConnections = () => {};
  stream.initViewer = async () => {
    throw new Error('Synthetic viewer failure');
  };
  stream._joinViewerVoiceAndStream = async () => {
    throw new Error('Synthetic viewer failure');
  };
  await stream._recoverViewer('test_drop', { forceRelogin: false });
  assert.strictEqual(stream.viewerReconnectAttempts, 3);
  assert.strictEqual(alerts.length, 1);
  assert.strictEqual(alerts[0].eventType, 'streamAlert');

  stream.stopStream();
  const afterStop = stream.getStatus();
  assert.strictEqual(afterStop.daveStats, null);
  assert.strictEqual(afterStop.viewerDaveStats, null);

  // Verify Ultra-Eco 2 FPS black-frame H.264 stream mode (~1.8 kbps, <4KB total asset, legacy removed)
  assert.strictEqual(stream._resolveEffectiveFps(), 2);
  await stream.ensureIdleH264AccessUnits(15);
  const ecoAssetPath = path.join(ROOT, 'assets', 'stream_eco_black_v2.h264');
  const legacyAssetPath = path.join(ROOT, 'assets', 'stream_idle_baseline.h264');
  assert(fs.existsSync(ecoAssetPath), 'Ultra-eco H264 cache file must exist');
  assert(!fs.existsSync(legacyAssetPath), 'Legacy 66KB H264 cache must be cleaned up');
  const ecoSize = fs.statSync(ecoAssetPath).size;
  assert(ecoSize >= 512 && ecoSize < 4096, `Ultra-eco H264 asset should be <4KB, got ${ecoSize}B`);
  assert(stream.h264AccessUnits.length >= 6, 'Ultra-eco H264 loop must parse multiple Access Units');

  logPass('DAVE stats diagnostics, tid=0 handling, Stream watchdog, stopStream cleanup & Ultra-Eco 2 FPS mode');
}

async function testQuestAutopilotVnFilterSafetyAndWebhooks() {
  const { QuestService } = require('../services/questService');
  const AccountVault = require('../services/accountVault');

  const runtimePatches = [];
  const mockStorage = {
    async updateUser() {},
    async updateUserRuntimePrefs(_uid, patch) {
      runtimePatches.push(patch);
    },
  };
  const vault = new AccountVault({
    webUserId: 'u_q1',
    storage: mockStorage,
    initialAccounts: [
      { id: 'acc_ok', userId: '1001', username: 'valid_runner', token: 'tok_ok', tokenStatus: 'valid', isActive: true },
      { id: 'acc_exp', userId: '1002', username: 'expired_acc', token: 'tok_exp', tokenStatus: 'expired', isActive: false },
    ],
  });

  const webhookAlerts = [];
  const mockWebhook = {
    async notify(payload) {
      webhookAlerts.push(payload);
      return { sent: true };
    },
  };

  // Remote catalog: q_vn_vid (supported VN), q_foreign_vid (US-only blocked by VN), q_mini (ACHIEVEMENT_IN_ACTIVITY unsupported)
  const sampleQuests = [
    {
      id: '900000000000000001',
      config: {
        application: { id: 'app1', name: 'VN Video Promo' },
        messages: { quest_name: 'VN Watch Video', game_title: 'VN Video Promo' },
        task_config_v2: { tasks: { WATCH_VIDEO: { type: 'WATCH_VIDEO', target: 30 } } },
        rewards_config: { rewards: [{ type: 4, orb_quantity: 700 }] },
      },
      user_status: null,
    },
    {
      id: '900000000000000002',
      config: {
        application: { id: 'app2', name: 'US Only Promo' },
        messages: { quest_name: 'US Only Quest', game_title: 'US Only Promo' },
        task_config_v2: { tasks: { WATCH_VIDEO: { type: 'WATCH_VIDEO', target: 30 } } },
        rewards_config: { rewards: [{ type: 4, orb_quantity: 700 }] },
      },
      user_status: null,
    },
    {
      id: '900000000000000003',
      config: {
        application: { id: 'app3', name: 'Dune: Part Three' },
        messages: { quest_name: 'Dune Mini-Game', game_title: 'Dune: Part Three' },
        task_config_v2: { tasks: { ACHIEVEMENT_IN_ACTIVITY: { type: 'ACHIEVEMENT_IN_ACTIVITY', target: 5 } } },
        rewards_config: { rewards: [{ type: 4, orb_quantity: 700 }] },
      },
      user_status: null,
    },
  ];

  const mockHttp = {
    async get(url) {
      if (url.endsWith('/quests/@me')) {
        return { status: 200, data: { quests: sampleQuests } };
      }
      return { status: 200, data: {} };
    },
    async post() {
      return { status: 200, data: {} };
    },
  };

  const qs = new QuestService({
    webUserId: 'u_q1',
    storage: mockStorage,
    accountVault: vault,
    webhookService: mockWebhook,
    httpClient: mockHttp,
    autopilotAccountDelayMs: 0,
  });

  // Ingest direct VN probe containing ONLY quest 1 & 3 (excludes US-only quest 2)
  await qs.ingestDirectVietnamPayload('acc_ok', { quests: [sampleQuests[0], sampleQuests[2]] });
  const fetched = await qs.fetchQuestsForAccount('acc_ok');
  const ids = fetched.quests.map((q) => q.id);
  assert(ids.includes('900000000000000001'), 'VN quest should remain');
  assert(!ids.includes('900000000000000002'), 'Foreign quest must be filtered out in vn_only mode');
  const miniQ = fetched.quests.find((q) => q.id === '900000000000000003');
  assert(miniQ && miniQ.supported === false, 'ACHIEVEMENT_IN_ACTIVITY must remain unsupported');

  // Test invalid vs valid Autopilot intervals
  await assert.rejects(() => qs.configureAutopilot({ enabled: true, intervalMinutes: 5 }), /60, 180, 360/);
  const cfg = await qs.configureAutopilot({ enabled: true, intervalMinutes: 60, maxConcurrent: 1, scanNow: false });
  assert.strictEqual(cfg.autopilot.enabled, true);
  assert.strictEqual(cfg.autopilot.intervalMinutes, 60);
  assert(runtimePatches.some((p) => p.questAutopilot && p.questAutopilot.enabled === true));

  // Stub startQuests to avoid waiting on actual video timers while verifying Autopilot filters & queueing
  const autopilotStarted = [];
  qs.startQuests = async (accId, opts) => {
    autopilotStarted.push({ accId, ...opts });
    return { success: true, queuedIds: opts.questIds };
  };

  const cycleRes = await qs.runAutopilotCycle();
  assert.strictEqual(cycleRes.skipped, false);
  assert.strictEqual(cycleRes.summary.skippedExpired, 1, 'Expired Vault account must be skipped');
  assert.strictEqual(autopilotStarted.length, 1);
  assert.deepStrictEqual(autopilotStarted[0].questIds, ['900000000000000001']);

  // Trigger 401 & Quest Restriction alerts via helper paths
  await qs._handleUnauthorizedAccount({ id: 'acc_ok', username: 'valid_runner' }, 401, 'Unauthorized');
  qs._normalizeRestrictionsAndStopIfSuspended(
    { id: 'acc_ok', username: 'valid_runner' },
    null,
    { quest_access_suspended_until: new Date(Date.now() + 3600000).toISOString() }
  );
  assert(webhookAlerts.some((a) => a.eventType === 'tokenExpired'), 'Expected tokenExpired webhook');
  assert(webhookAlerts.some((a) => a.eventType === 'questRestricted'), 'Expected questRestricted webhook');

  // Verify instant per-quest completion webhook fires immediately even while another quest is still running
  webhookAlerts.length = 0;
  const mockRunner = qs._getOrCreateRunner(vault.getAccount('acc_ok'));
  mockRunner.jobs.set('900000000000000001', {
    questId: '900000000000000001',
    questName: 'VN Watch Video',
    taskType: 'WATCH_VIDEO',
    isVideo: true,
    targetSeconds: 30,
    currentSeconds: 0,
    enrolledAt: new Date().toISOString(),
    status: 'running',
    completed: false,
    abortController: new AbortController(),
  });
  mockRunner.jobs.set('900000000000000002', {
    questId: '900000000000000002',
    questName: 'Desktop Game 15m',
    taskType: 'PLAY_ON_DESKTOP',
    isVideo: false,
    targetSeconds: 900,
    currentSeconds: 10,
    status: 'running',
    completed: false,
    abortController: new AbortController(),
  });
  qs._executeVideoLoop = async (_acc, _r, job) => {
    job.completed = true;
    job.currentSeconds = job.targetSeconds;
  };
  await qs._runSingleQuestJob(vault.getAccount('acc_ok'), mockRunner, mockRunner.jobs.get('900000000000000001'), 0);
  const doneAlert = webhookAlerts.find((a) => a.eventType === 'questCompleted');
  assert(doneAlert, 'Expected immediate questCompleted webhook right when 1 quest completes while others run');
  assert(doneAlert.title.includes('VN Watch Video') && doneAlert.description.includes('1'));

  // Verify 429 Global Rate Limit header parsing, non-aborting error guard & Browser Clean-IP Relay fallback
  const rlParsed = qs._parseRateLimitError({
    response: {
      status: 429,
      headers: { 'Retry-After': '42', 'X-RateLimit-Global': 'true' },
      data: { message: 'You are being blocked from accessing our API temporarily due to exceeding global rate limits.' },
    },
  }, 1);
  assert.strictEqual(rlParsed.isRateLimit, true);
  assert.strictEqual(rlParsed.isGlobal, true);
  assert(rlParsed.waitMs >= 42000, 'Expected Retry-After header (42s) to be respected over default 5s');

  // Verify server-side 429 retry recovery (2 consecutive 429s then 200 OK succeeds server-to-server)
  let s2sPostCalls = 0;
  const s2sRetryHttp = {
    async get() { return { status: 200, data: { quests: sampleQuests } }; },
    async post() {
      s2sPostCalls++;
      if (s2sPostCalls <= 2) {
        const err = new Error('You are being blocked from accessing our API temporarily due to exceeding global rate limits.');
        err.response = {
          status: 429,
          headers: { 'retry-after': '0.01', 'x-ratelimit-global': 'true' },
          data: { message: 'You are being blocked from accessing our API temporarily due to exceeding global rate limits.' },
        };
        throw err;
      }
      return { status: 200, data: { enrolled_at: '2026-12-15T04:00:00.000Z' } };
    },
  };
  const qsRetryOk = new QuestService({
    webUserId: 'u_s2s_retry',
    storage: mockStorage,
    accountVault: vault,
    httpClient: s2sRetryHttp,
    rateLimitDelays: { globalMs: [5, 5, 5, 5, 5], routeMs: [5, 5, 5, 5, 5], jitterMs: 0, minGapMs: 0 },
  });
  const s2sRes = await qsRetryOk._postWithRateLimit(
    'https://discord.com/api/v9/quests/900000000000000001/enroll',
    { location: 11 },
    {},
    null,
    '[S2S 429 Recovery] Enroll',
    { accountId: 'acc_ok', maxAttempts: 4 }
  );
  assert.strictEqual(s2sPostCalls, 3, 'Server-to-server 429 backoff should recover cleanly on 3rd attempt');
  assert.strictEqual(s2sRes._viaBrowserRelay, undefined);
  assert.strictEqual(s2sRes.data.enrolled_at, '2026-12-15T04:00:00.000Z');

  // Verify exhausted 429 global rate limit does NOT kill sibling queued quests (unlike real 403 suspended bans)
  const rlFastHttp = {
    async get() { return { status: 200, data: { quests: sampleQuests } }; },
    async post() {
      const err = new Error('You are being blocked from accessing our API temporarily due to exceeding global rate limits.');
      err.response = {
        status: 429,
        headers: { 'x-ratelimit-global': 'true' },
        data: { message: 'You are being blocked from accessing our API temporarily due to exceeding global rate limits.' },
      };
      throw err;
    },
  };
  const qsNoRelay = new QuestService({
    webUserId: 'u_norelay',
    storage: mockStorage,
    accountVault: vault,
    httpClient: rlFastHttp,
    rateLimitDelays: { globalMs: [1, 1, 1, 1, 1], routeMs: [1, 1, 1, 1, 1], jitterMs: 0, minGapMs: 0 },
  });
  const nrRunner = qsNoRelay._getOrCreateRunner(vault.getAccount('acc_ok'));
  nrRunner.jobs.set('q_fail429', {
    questId: 'q_fail429',
    questName: 'The Game Awards',
    taskType: 'WATCH_VIDEO',
    isVideo: true,
    targetSeconds: 29,
    currentSeconds: 0,
    enrolledAt: null,
    status: 'enrolling',
    completed: false,
    abortController: new AbortController(),
  });
  nrRunner.jobs.set('q_sibling', {
    questId: 'q_sibling',
    questName: 'Marvels Iron Man Video',
    taskType: 'WATCH_VIDEO',
    isVideo: true,
    targetSeconds: 179,
    currentSeconds: 0,
    enrolledAt: null,
    status: 'queued',
    completed: false,
    abortController: new AbortController(),
  });
  await qsNoRelay._runSingleQuestJob(vault.getAccount('acc_ok'), nrRunner, nrRunner.jobs.get('q_fail429'), 0);
  assert.strictEqual(nrRunner.jobs.get('q_fail429').status, 'error');
  assert.strictEqual(nrRunner.jobs.get('q_sibling').status, 'queued', 'HTTP 429 global rate limit must NOT abort sibling queued quests');

  // Verify browser relay stays strictly disabled even when RENDER=true, and Autopilot executes server-to-server
  const prevRenderEnv = process.env.RENDER;
  process.env.RENDER = 'true';
  let qsRenderS2s = null;
  try {
    let s2sRenderGets = 0;
    const renderAcc = { id: 'acc_render_ok', userId: '1002', username: 'render_ok', token: 'tok_r', tokenStatus: 'valid' };
    const vaultRender = {
      getAccounts: () => [renderAcc],
      getAccount: (id) => (id === 'acc_render_ok' ? renderAcc : null),
      getAccountById: (id) => (id === 'acc_render_ok' ? renderAcc : null),
      getActiveAccount: () => renderAcc,
    };
    qsRenderS2s = new QuestService({
      webUserId: 'u_render_s2s',
      storage: mockStorage,
      accountVault: vaultRender,
      httpClient: {
        async get() { s2sRenderGets++; return { status: 200, data: { quests: sampleQuests } }; },
        async post() { return { status: 200, data: {} }; },
      },
      autopilotAccountDelayMs: 0,
    });
    assert.strictEqual(qsRenderS2s.enableBrowserRelay, false, 'enableBrowserRelay must stay false even on RENDER=true');
    assert.strictEqual(qsRenderS2s.preferBrowserRelay, false, 'preferBrowserRelay must stay false even on RENDER=true');
    await qsRenderS2s.configureAutopilot({ enabled: true, intervalMinutes: 60, scanNow: false });
    qsRenderS2s.startQuests = async (_accId, opts) => ({ success: true, queuedIds: opts.questIds });
    const renderCycle = await qsRenderS2s.runAutopilotCycle();
    assert.strictEqual(renderCycle.skipped, false, 'Autopilot must run server-to-server when RENDER=true');
    assert(s2sRenderGets >= 1, 'Autopilot must fetch server-to-server directly');
  } finally {
    if (qsRenderS2s) qsRenderS2s.destroy();
    if (prevRenderEnv === undefined) delete process.env.RENDER;
    else process.env.RENDER = prevRenderEnv;
  }

  // Verify interactive HTTP quest fetch fast-fails (or serves cache) on 300s Global 429 without blocking Render HTTP
  let fastFailHttpGets = 0;
  const fastFailAcc = {
    id: 'acc_fast',
    userId: '1003',
    username: 'fast_user',
    token: 'tok_fast',
    tokenStatus: 'valid',
  };
  const vaultFast = {
    getAccounts: () => [fastFailAcc],
    getAccount: (id) => (id === 'acc_fast' ? fastFailAcc : null),
    getAccountById: (id) => (id === 'acc_fast' ? fastFailAcc : null),
    getActiveAccount: () => fastFailAcc,
  };
  const qsFast = new QuestService({
    webUserId: 'u_fast',
    storage: mockStorage,
    accountVault: vaultFast,
    httpClient: {
      async get(url) {
        if (!String(url).includes('/quests/@me')) return { status: 200, data: '' };
        fastFailHttpGets++;
        const err = new Error('Too Many Requests');
        err.response = {
          status: 429,
          headers: { 'retry-after': '300', 'x-ratelimit-global': 'true' },
          data: { message: 'You are being rate limited.', global: true, retry_after: 300 },
        };
        throw err;
      },
      async post() { return { status: 200, data: {} }; },
    },
  });
  const tStartFast1 = Date.now();
  const fastRes1 = await qsFast.fetchQuestsForAccount('acc_fast', { maxWaitMs: 12000 });
  const elapsedFast1 = Date.now() - tStartFast1;
  assert(elapsedFast1 < 1500, `Interactive 300s 429 fetch must fast-fail in <1.5s, took ${elapsedFast1}ms`);
  assert.strictEqual(fastRes1.success, false);
  assert.strictEqual(fastRes1.status, 429);
  assert.strictEqual(fastRes1.isGlobalRateLimit, true);
  assert(fastRes1.retryAfterSec >= 290, `Expected retryAfterSec >= 290, got ${fastRes1.retryAfterSec}`);
  assert.strictEqual(fastFailHttpGets, 1);

  const tStartFast2 = Date.now();
  const fastRes2 = await qsFast.fetchQuestsForAccount('acc_fast', { maxWaitMs: 12000 });
  const elapsedFast2 = Date.now() - tStartFast2;
  assert(elapsedFast2 < 500, `Second immediate fetch during cooldown must fast-fail in <0.5s, took ${elapsedFast2}ms`);
  assert.strictEqual(fastRes2.status, 429);
  assert.strictEqual(fastFailHttpGets, 1, 'Second fetch during globalCooldownUntil must not hit http.get again');

  const cachedSample = sampleQuests
    .slice(0, 1)
    .map((rq) => qsFast.normalizeQuest(rq, new Set(), null))
    .filter(Boolean);
  assert.strictEqual(cachedSample.length, 1);
  qsFast.questCatalogCache.set('acc_fast', cachedSample);
  const fastCachedRes = await qsFast.fetchQuestsForAccount('acc_fast', { maxWaitMs: 12000 });
  assert.strictEqual(fastCachedRes.success, true, 'Cooldown fetch with cached catalog should return cached quests');
  assert.strictEqual(fastCachedRes.fromCache, true);
  assert.strictEqual(fastCachedRes.rateLimited, true);
  assert.strictEqual(fastCachedRes.quests.length, cachedSample.length);
  qsFast.destroy();

  // Verify unified Desktop client fingerprint & Discord session cookies between discordClient and QuestService
  const dcUnified = require('../services/discordClient');
  const prevBuildNum = dcUnified.currentBuildNumber;
  const prevCookies = new Map(dcUnified.cookies);
  try {
    dcUnified.cookies.clear();
    dcUnified.setClientBuildNumber(695694);
    qs.currentBuildNumber = 695694;
    const captured = dcUnified.captureCookiesFromHeaders({
      'set-cookie': [
        '__dcfduid=abc123; Path=/; HttpOnly; Secure',
        '__sdcfduid=def456; Path=/; HttpOnly; Secure',
        'unrelated=ignoreme; Path=/',
      ],
    });
    assert.strictEqual(captured, 2, 'Must capture __dcfduid and __sdcfduid cookies only');

    const dcHdrs = dcUnified.getHeaders('tok_unified');
    const qsHdrs = qs.getDesktopHeaders('tok_unified', 'acc_ok');
    assert.strictEqual(dcHdrs['User-Agent'], qsHdrs['User-Agent'], 'User-Agent must match between discordClient and QuestService');
    assert.strictEqual(dcHdrs.Cookie, '__dcfduid=abc123; __sdcfduid=def456; locale=vi');
    assert.strictEqual(qsHdrs.Cookie, dcHdrs.Cookie, 'QuestService must send the exact same Discord session cookies');

    const dcProps = JSON.parse(Buffer.from(dcHdrs['X-Super-Properties'], 'base64').toString('utf8'));
    const qsProps = JSON.parse(Buffer.from(qsHdrs['X-Super-Properties'], 'base64').toString('utf8'));
    assert.strictEqual(dcProps.client_version, qsProps.client_version);
    assert.strictEqual(dcProps.browser_version, qsProps.browser_version);
    assert.strictEqual(dcProps.native_build_number, qsProps.native_build_number);
    assert.strictEqual(dcProps.client_build_number, 695694);
    assert.strictEqual(qsProps.client_build_number, 695694);
    assert.strictEqual(dcProps.client_launch_id, qsProps.client_launch_id, 'client_launch_id must remain unified across REST calls');
  } finally {
    dcUnified.cookies = prevCookies;
    dcUnified.setClientBuildNumber(prevBuildNum);
  }

  qsRetryOk.destroy();
  qsNoRelay.destroy();
  qs.destroy();
  assert.strictEqual(qs._autopilotTimer, null, 'destroy() must clear autopilot timer');

  logPass('QuestService VN filter, unsupported Mini-Game guard, Autopilot, Global 429 Backoff, S2S Render & Webhook alerts');
}

async function testHttpRoutesInMemoryServer() {
  delete process.env.DATABASE_URL;
  const storage = require('../services/storage');

  // Completely isolate storage in memory so real data/ files are NEVER touched
  storage.mode = 'file';
  storage.signingSecret = 'http-test-signing-secret-32-chars-min!!';
  storage.cryptoKey = crypto.createHash('sha256').update(storage.signingSecret).digest();
  storage.fileData = { config: { allowRegistration: true, requireInviteCode: false, inviteCode: '', maxDiscordPerUser: 10 }, users: [] };
  storage._loadFileDb = () => {};
  storage._saveFileDb = () => {};
  storage._initSecrets = async () => {};
  storage.init = async () => {};
  storage.importLegacyDataIntoUser = async () => false;

  const discordClient = require('../services/discordClient');
  const origGetCurrentUser = discordClient.getCurrentUser.bind(discordClient);
  discordClient.getCurrentUser = async () => ({
    success: true,
    data: { id: '999000111', username: 'qa_streamer', global_name: 'QA Streamer', analytics_token: 'qa_analytics' },
  });

  const contextManager = require('../services/contextManager');
  const { app } = require('../server');

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const originHeader = { Origin: baseUrl };

    // 1. /health reports v6.0.0
    const healthRes = await axios.get(`${baseUrl}/health`);
    assert.strictEqual(healthRes.status, 200);
    assert.strictEqual(healthRes.data.version, '6.0.0');

    // 2. Register web user (in memory) and keep session cookie
    const regRes = await axios.post(`${baseUrl}/api/auth/web/register`, {
      username: 'netrunner_qa',
      password: 'Password123!',
      displayName: 'Netrunner QA',
    });
    assert.strictEqual(regRes.data.success, true);
    const cookie = (regRes.headers['set-cookie'] || [])[0].split(';')[0];
    const authHeaders = { Cookie: cookie, ...originHeader };

    const webUserId = regRes.data.webUser.id;
    const ctx = contextManager.getExistingContext(webUserId);
    assert(ctx, 'UserContext must exist after register');
    ctx.gateway.connect = () => {};

    // Seed an active Discord account in Vault without live Discord call
    await ctx.accountVault.addOrUpdateAccount(
      'fake_streamer_tok_123456',
      { id: '999000111', username: 'qa_streamer', global_name: 'QA Streamer', avatar: null },
      'Main',
      true
    );

    // 3. Notifications routes + DB secret masking + SSRF rejection
    const nInit = await axios.get(`${baseUrl}/api/notifications/config`, { headers: authHeaders });
    assert.strictEqual(nInit.data.config.hasWebhook, false);

    let rejected = false;
    try {
      await axios.post(
        `${baseUrl}/api/notifications/config`,
        { webhookUrl: 'https://evil.com/api/webhooks/1/a', enabled: true },
        { headers: authHeaders }
      );
    } catch (e) {
      rejected = e.response?.status === 400;
    }
    assert.strictEqual(rejected, true, 'Invalid webhook URL must return HTTP 400');

    const secretHook = 'https://discord.com/api/webhooks/123456789012345678/SecretTokenRouteTest99';
    const nSave = await axios.post(
      `${baseUrl}/api/notifications/config`,
      { webhookUrl: secretHook, enabled: true },
      { headers: authHeaders }
    );
    assert.strictEqual(nSave.data.config.hasWebhook, true);
    assert(!JSON.stringify(nSave.data).includes('SecretTokenRouteTest99'), 'Response must never leak webhook secret');

    const getStoredUser = () => storage.fileData.users.find((u) => u.id === webUserId);
    assert(getStoredUser()?.runtime_prefs?.notifications?.webhookUrlEnc?.startsWith('enc:v1:'));
    assert.strictEqual(getStoredUser()?.runtime_prefs?.notifications?.webhookUrl, undefined);

    const webCfgRes = await axios.get(`${baseUrl}/api/auth/web/config`);
    assert.strictEqual(typeof webCfgRes.data.isCloudHost, 'boolean', '/api/auth/web/config must include isCloudHost');
    assert.strictEqual(webCfgRes.data.superPropertiesB64, undefined, '/api/auth/web/config must not expose superPropertiesB64 for cross-origin browser fetches');

    const statusRes = await axios.get(`${baseUrl}/api/status`, { headers: authHeaders });
    assert.strictEqual(typeof statusRes.data.isCloudHost, 'boolean', '/api/status must include isCloudHost');
    assert.strictEqual(statusRes.data.superPropertiesB64, undefined, '/api/status must not expose superPropertiesB64 for cross-origin browser fetches');
    assert(!JSON.stringify(statusRes.data).includes('SecretTokenRouteTest99'), '/api/status must not leak webhook secret');
    assert(!JSON.stringify(statusRes.data).includes('fake_streamer_tok_123456'), '/api/status must not leak Discord token');

    // 4. Quest Autopilot routes (including manual /scan even when periodic schedule is disabled)
    const apSave = await axios.post(
      `${baseUrl}/api/quests/autopilot`,
      { enabled: true, intervalMinutes: 360, scanNow: false },
      { headers: authHeaders }
    );
    assert.strictEqual(apSave.data.autopilot.enabled, true);
    assert.strictEqual(apSave.data.autopilot.intervalMinutes, 360);
    await axios.post(`${baseUrl}/api/quests/autopilot`, { enabled: false }, { headers: authHeaders });
    const origRunCycle = ctx.questService.runAutopilotCycle.bind(ctx.questService);
    ctx.questService.runAutopilotCycle = async (opts) => origRunCycle({ ...opts });
    ctx.questService.accountVault.accounts[0].tokenStatus = 'expired'; // skip external network in /scan test
    const apScan = await axios.post(`${baseUrl}/api/quests/autopilot/scan`, {}, { headers: authHeaders });
    assert.strictEqual(apScan.data.success, true);
    assert.strictEqual(apScan.data.skipped, false, 'Manual Quét ngay must execute cleanly without requiring pre-enabled toggle');
    ctx.questService.accountVault.accounts[0].tokenStatus = 'valid';

    // 5. Stream persistence on start -> encrypted viewer token -> wipe on stop
    ctx.streamService.startStream = async () => ({ success: true, channelName: 'Voice QA' });
    ctx.streamService.stopStream = () => ({ success: true });

    await axios.post(
      `${baseUrl}/api/stream/start`,
      {
        viewerToken: 'custom_alt_viewer_token_xyz',
        guildId: '555666777',
        channelId: '888999000',
      },
      { headers: authHeaders }
    );
    assert.strictEqual(getStoredUser().runtime_prefs.activeStream.running, true);
    assert(getStoredUser().runtime_prefs.activeStream.config.customViewerTokenEnc.startsWith('enc:v1:'));
    assert.strictEqual(getStoredUser().runtime_prefs.activeStream.config.customViewerToken, undefined);

    await axios.post(`${baseUrl}/api/stream/stop`, {}, { headers: authHeaders });
    assert.strictEqual(getStoredUser().runtime_prefs.activeStream.running, false);
    assert.strictEqual(getStoredUser().runtime_prefs.activeStream.config, null);

    // 5b. Stream /checkpoint and /badge-check routes
    let cpCalled = null;
    ctx.streamService.performStreamCheckpoint = async (opts) => {
      cpCalled = opts;
      return { success: true, checkpointsCount: 1, flushedSeconds: 7200 };
    };
    const cpRes = await axios.post(`${baseUrl}/api/stream/checkpoint`, {}, { headers: authHeaders });
    assert.strictEqual(cpRes.data.success, true);
    assert.strictEqual(cpCalled?.reason, 'manual');

    ctx.streamService.checkBadgeAndPrivacyStatus = async () => ({
      success: true,
      analyticsEnabled: true,
      hasStreamingBadge: false,
    });
    const badgeRes = await axios.get(`${baseUrl}/api/stream/badge-check`, { headers: authHeaders });
    assert.strictEqual(badgeRes.data.success, true);
    assert.strictEqual(badgeRes.data.analyticsEnabled, true);

    // 5c. Disabled /relay-response compatibility stub & same-origin guard
    const probeCtxRes = await axios.get(`${baseUrl}/api/quests/vn-probe-context`, { headers: authHeaders });
    assert.strictEqual(probeCtxRes.data.success, true);

    let crossBlocked = false;
    try {
      await axios.post(
        `${baseUrl}/api/quests/relay-response`,
        { requestId: 'req_x', ok: true, status: 200 },
        { headers: { Cookie: cookie, 'Sec-Fetch-Site': 'cross-site' } }
      );
    } catch (e) {
      crossBlocked = e.response?.status === 403;
    }
    assert.strictEqual(crossBlocked, true, '/api/quests/relay-response must block cross-site requests');

    const disabledRelayRes = await axios.post(
      `${baseUrl}/api/quests/relay-response`,
      { requestId: 'req_x', ok: true, status: 200 },
      { headers: authHeaders }
    );
    assert.strictEqual(disabledRelayRes.data.success, true);
    assert.strictEqual(disabledRelayRes.data.disabled, true);

    // 5d. Pure server-to-server Token authentication (/api/auth/login & /api/accounts/verify)
    const mockQaGetCurrentUser = discordClient.getCurrentUser;
    discordClient.getCurrentUser = async () => ({
      success: false,
      status: 429,
      retryAfter: 25,
      message: 'Rate limited by Discord. Retry after 25 seconds.',
    });

    const newUid = '123456789012345678';
    const realFormatTok = `${Buffer.from(newUid, 'utf8').toString('base64')}.XTest1.SigFake99`;

    let login429Res = null;
    try {
      await axios.post(`${baseUrl}/api/auth/login`, { token: realFormatTok, label: 'Acc Mới' }, { headers: authHeaders });
    } catch (e) {
      login429Res = e.response;
    }
    assert.strictEqual(login429Res?.status, 429);
    assert.strictEqual(login429Res?.data?.canBrowserVerify, undefined, '429 login must NOT emit canBrowserVerify for browser CORS');

    discordClient.getCurrentUser = async (tok) => ({
      success: true,
      data: {
        id: tok === realFormatTok ? newUid : '999000111',
        username: tok === realFormatTok ? 'fresh_s2s_user' : 'qa_streamer',
        analytics_token: 'ana_s2s_ok',
      },
    });
    const loginS2sOk = await axios.post(
      `${baseUrl}/api/auth/login`,
      { token: realFormatTok, label: 'Acc Mới' },
      { headers: authHeaders }
    );
    assert.strictEqual(loginS2sOk.data.success, true);
    assert.strictEqual(loginS2sOk.data.profile.username, 'fresh_s2s_user');

    const verifyS2sRes = await axios.post(`${baseUrl}/api/accounts/verify`, {}, { headers: authHeaders });
    assert.strictEqual(verifyS2sRes.data.success, true);
    assert.strictEqual(verifyS2sRes.data.summary.valid, 2, 'Both Vault tokens must verify cleanly server-to-server');

    discordClient.getCurrentUser = mockQaGetCurrentUser;

    // 5d-bis. Real getCurrentUser() Gateway READY fallback on Render Cloudflare 429 & 4004 rejection
    const origAxiosGet = axios.get;
    try {
      axios.get = async () => {
        const err = new Error('Request failed with status code 429');
        err.response = {
          status: 429,
          headers: {},
          data: '<html>Error 1015: You are being rate limited (Cloudflare)</html>',
        };
        throw err;
      };

      const caseARes = await origGetCurrentUser('tok_gw_ok', {
        timeoutMs: 2500,
        createWebSocket: () => {
          const handlers = {};
          const fakeWs = {
            readyState: 1,
            on(ev, fn) { handlers[ev] = fn; },
            send(raw) {
              const pkt = JSON.parse(raw);
              if (pkt.op === 2) {
                assert.strictEqual(pkt.d?.capabilities, 30717, 'Gateway verify IDENTIFY must send capabilities: 30717');
                assert.strictEqual(pkt.d?.token, 'tok_gw_ok');
                setImmediate(() => {
                  handlers.message?.(JSON.stringify({
                    op: 0,
                    t: 'READY',
                    d: {
                      user: { id: '777888999', username: 'gw_verified_user' },
                      analytics_token: 'ana_gw_123',
                    },
                  }));
                });
              }
            },
            removeAllListeners() {},
            close() {},
            terminate() {},
          };
          setImmediate(() => {
            handlers.message?.(JSON.stringify({ op: 10, d: { heartbeat_interval: 41250 } }));
          });
          return fakeWs;
        },
      });
      assert.strictEqual(caseARes.success, true, 'Gateway READY fallback must recover from REST 429');
      assert.strictEqual(caseARes.verifiedVia, 'gateway');
      assert.strictEqual(caseARes.data?.username, 'gw_verified_user');
      assert.strictEqual(caseARes.data?.analytics_token, 'ana_gw_123');

      const caseBRes = await origGetCurrentUser('tok_gw_bad', {
        timeoutMs: 2500,
        createWebSocket: () => {
          const handlers = {};
          const fakeWs = {
            readyState: 1,
            on(ev, fn) { handlers[ev] = fn; },
            send(raw) {
              const pkt = JSON.parse(raw);
              if (pkt.op === 2) {
                setImmediate(() => {
                  handlers.close?.(4004, 'Authentication failed.');
                });
              }
            },
            removeAllListeners() {},
            close() {},
            terminate() {},
          };
          setImmediate(() => {
            handlers.message?.(JSON.stringify({ op: 10, d: { heartbeat_interval: 41250 } }));
          });
          return fakeWs;
        },
      });
      assert.strictEqual(caseBRes.success, false, 'Gateway 4004 fallback must reject invalid token');
      assert.strictEqual(caseBRes.status, 401);
      assert.strictEqual(caseBRes.authErrorSource, 'gateway_4004');
      assert.strictEqual(caseBRes.verifiedVia, 'gateway');

      const caseCRes = await origGetCurrentUser('tok_gw_op9', {
        timeoutMs: 2500,
        createWebSocket: () => {
          const handlers = {};
          const fakeWs = {
            readyState: 1,
            on(ev, fn) { handlers[ev] = fn; },
            send(raw) {
              const pkt = JSON.parse(raw);
              if (pkt.op === 2) {
                setImmediate(() => {
                  handlers.message?.(JSON.stringify({ op: 9, d: false }));
                });
              }
            },
            removeAllListeners() {},
            close() {},
            terminate() {},
          };
          setImmediate(() => {
            handlers.message?.(JSON.stringify({ op: 10, d: { heartbeat_interval: 41250 } }));
          });
          return fakeWs;
        },
      });
      assert.strictEqual(caseCRes.success, false, 'Transient Gateway op:9 must not pretend to succeed');
      assert.strictEqual(caseCRes.status, 429, 'Transient Gateway op:9 must preserve 429 status (never false 401)');
    } finally {
      axios.get = origAxiosGet;
    }

    // 5e. Gateway stale RESUME prevention, Desktop IDENTIFY properties, lazy connect & 4004 race guard
    const DiscordGatewayManager = require('../services/gateway');
    const fakeSockets = [];
    const gwTest = new DiscordGatewayManager({
      createWebSocket: (url) => {
        const fakeWs = {
          url,
          readyState: 1,
          sent: [],
          handlers: {},
          on(ev, fn) { this.handlers[ev] = fn; },
          send(raw) { this.sent.push(JSON.parse(raw)); },
          removeAllListeners() { this.handlers = {}; },
          terminate() {},
          close() {},
        };
        fakeSockets.push(fakeWs);
        return fakeWs;
      },
    });
    gwTest.token = 'old_revoked_token';
    gwTest.sessionId = 'stale_session_123';
    gwTest.lastSequence = 99;
    gwTest.resumeGatewayUrl = 'wss://gateway-us-east1-c.discord.gg/?v=9&encoding=json';

    // Switching to a NEW token must clear stale RESUME state and send full Desktop op:2 IDENTIFY
    gwTest.connect('brand_new_token_abc');
    assert.strictEqual(gwTest.sessionId, null, 'Switching tokens must clear stale sessionId');
    assert.strictEqual(gwTest.lastSequence, null, 'Switching tokens must clear stale lastSequence');
    assert.strictEqual(gwTest.resumeGatewayUrl, null, 'Switching tokens must clear stale resumeGatewayUrl');
    assert.strictEqual(fakeSockets[0].url, 'wss://gateway.discord.gg/?v=9&encoding=json');
    gwTest.handleMessage({ op: 10, d: { heartbeat_interval: 41250 } });
    const idPkt = fakeSockets[0].sent.find((p) => p.op === 2);
    assert(idPkt, 'New token connection must send op:2 IDENTIFY (never stale op:6 RESUME)');
    assert(idPkt.d.properties?.browser_user_agent && idPkt.d.properties?.client_build_number, 'IDENTIFY must use full Desktop properties');
    assert.strictEqual(idPkt.d.properties?.device, undefined, 'IDENTIFY must not send legacy bot-like device=desktop');

    // Reconnecting the SAME active token preserves sessionId for op:6 RESUME
    gwTest.sessionId = 'valid_session_777';
    gwTest.lastSequence = 15;
    gwTest.connect('brand_new_token_abc');
    assert.strictEqual(gwTest.sessionId, 'valid_session_777', 'Same-token reconnect must keep valid sessionId');
    gwTest.handleMessage({ op: 10, d: { heartbeat_interval: 41250 } });
    assert(fakeSockets[1].sent.some((p) => p.op === 6 && p.d.session_id === 'valid_session_777'), 'Same-token reconnect should RESUME');
    gwTest.disconnect();

    // Idle TaskManager.setUser must NOT eagerly open a Gateway WebSocket when no Presence/Playtime/AutoResponder is active
    let eagerConnectCount = 0;
    const origSetUserGatewayConnect = ctx.gateway.connect;
    ctx.gateway.connect = () => { eagerConnectCount++; };
    ctx.taskManager.setUser('idle_new_tok', 'ana_idle', { id: '999000111', username: 'qa_streamer' });
    assert.strictEqual(eagerConnectCount, 0, 'Idle setUser must not eagerly spawn a datacenter Gateway socket');
    ctx.gateway.connect = origSetUserGatewayConnect;

    // ContextManager onAuthFailure with an OLD token must NOT mark a newer active Vault account expired
    const activeBefore4004 = ctx.accountVault.getActiveAccount();
    await ctx.gateway.onAuthFailure('totally_unrelated_old_revoked_token', 'Authentication failed.');
    const activeAfter4004 = ctx.accountVault.getActiveAccount();
    assert.strictEqual(activeAfter4004.tokenStatus, activeBefore4004.tokenStatus, 'Stale token 4004 must never expire newer active account');

    // 6. Boot auto-restore for non-admin user with activeStream.running + questAutopilot.enabled
    const StreamService = require('../services/streamService');
    const origStartStream = StreamService.prototype.startStream;
    let bootStreamArgs = null;
    StreamService.prototype.startStream = async (args) => {
      bootStreamArgs = args;
      return { success: true };
    };
    const nonAdminBootUser = {
      id: 'u_boot_nonadmin',
      username: 'boot_viewer_user',
      display_name: 'Boot User',
      password_hash: 'h',
      role: 'user',
      disabled: false,
      token_version: 1,
      discord_accounts: [
        {
          id: 'b_acc1',
          userId: '777111',
          username: 'qa_streamer',
          token: storage.encryptSecret('boot_streamer_tok'),
          tokenStatus: 'valid',
          isActive: true,
        },
      ],
      active_discord_account_id: 'b_acc1',
      steam_accounts: [],
      steam_config: {},
      playtime_stats: {},
      settings: {},
      runtime_prefs: storage._serializeRuntimePrefs({
        activeStream: {
          running: true,
          config: {
            streamerAccountId: 'b_acc1',
            viewerAccountId: null,
            customViewerToken: 'boot_custom_viewer_tok',
            guildId: 'g_boot',
            channelId: 'ch_boot',
            mode: 'aead_dave',
            gameTitle: 'VALORANT',
          },
        },
        questAutopilot: {
          enabled: true,
          intervalMinutes: 180,
          speedProfile: 'safe_human',
          maxConcurrent: 1,
          autoClaim: false,
        },
      }),
    };
    storage.fileData.users.push(nonAdminBootUser);
    const origGwConnect = DiscordGatewayManager.prototype.connect;
    DiscordGatewayManager.prototype.connect = () => {};
    try {
      await contextManager.restoreBackgroundContextsOnBoot();
      await new Promise((r) => setTimeout(r, 80));
      const bootedCtx = contextManager.getExistingContext('u_boot_nonadmin');
      assert(bootedCtx, 'Non-admin user with activeStream & questAutopilot must auto-boot');
      assert(bootStreamArgs, 'Boot restore must invoke streamService.startStream');
      assert.strictEqual(bootStreamArgs.streamerToken, 'boot_streamer_tok');
      assert.strictEqual(bootStreamArgs.viewerToken, 'boot_custom_viewer_tok');
      assert.strictEqual(bootStreamArgs.channelId, 'ch_boot');
      assert.strictEqual(bootedCtx.questService.autopilot.enabled, true);
      assert(bootedCtx.questService._autopilotTimer, 'Boot restore must start Quest Autopilot timer');
      contextManager.destroyContext('u_boot_nonadmin');
    } finally {
      StreamService.prototype.startStream = origStartStream;
      DiscordGatewayManager.prototype.connect = origGwConnect;
    }

    contextManager.destroyContext(webUserId);
    logPass('Express HTTP v5.2 routes & Boot Auto-Resume (/health, /notifications/*, /quests/autopilot, /stream/start|stop)');
  } finally {
    discordClient.getCurrentUser = origGetCurrentUser;
    await new Promise((resolve) => server.close(resolve));
  }
}

async function testWebRtcSsrcAndDaveUpgrade() {
  const ndc = require('@lng2004/node-datachannel');
  const {
    DaveSessionManager,
    DaveVoiceConnection,
    buildDiscordRemoteAnswerSdp,
  } = require('../services/daveRtcClient');

  // 1. buildDiscordRemoteAnswerSdp: Streamer must use a=recvonly (never a=inactive), preserve all ICE candidates, inject SSRC + FID
  const fakeDiscordSdp = [
    'v=0',
    'm=audio 50001 ICE/SDP',
    'c=IN IP4 66.22.196.100',
    'a=rtcp:50001',
    'a=ice-ufrag:ufrag1',
    'a=ice-pwd:pwd1',
    'a=fingerprint:sha-256 AA:BB:CC',
    'a=candidate:1 1 UDP 2113929215 66.22.196.100 50001 typ host',
    'a=candidate:2 1 UDP 2113929214 66.22.196.101 50001 typ host',
  ].join('\n');

  const streamerAns = buildDiscordRemoteAnswerSdp(fakeDiscordSdp, false);
  assert(!streamerAns.includes('a=inactive'), 'Streamer remote SDP must never emit a=inactive');
  assert(streamerAns.includes('a=recvonly'), 'Streamer remote SDP must emit a=recvonly');
  assert(streamerAns.includes('66.22.196.100 50001 typ host'), 'First ICE candidate must be preserved');
  assert(streamerAns.includes('66.22.196.101 50001 typ host'), 'Second ICE candidate must be preserved');

  const viewerReoffer = buildDiscordRemoteAnswerSdp(fakeDiscordSdp, true, {
    setupRole: 'actpass',
    audioSsrcs: [1001],
    videoStreams: [{ ssrc: 1002, rtxSsrc: 1003 }],
  });
  assert(viewerReoffer.includes('a=sendrecv'), 'Viewer remote SDP must emit a=sendrecv');
  assert(viewerReoffer.includes('a=setup:actpass'), 'Dynamic Viewer reoffer must emit a=setup:actpass');
  assert(viewerReoffer.includes('a=ssrc:1001 cname:discord-audio-1001'), 'Viewer audio SSRC must be embedded');
  assert(viewerReoffer.includes('a=ssrc-group:FID 1002 1003'), 'Viewer video+RTX FID group must be embedded');

  // 2. DaveSessionManager upgrade from protocol_version=0 -> 1 via prepareEpoch + tid=0 clears downgraded
  const dm = new DaveSessionManager(0, '1001', '9001', () => {});
  assert.strictEqual(dm.downgraded, true);
  assert.strictEqual(dm.available, false);
  dm.prepareEpoch({ epoch: 1, protocol_version: 1 });
  assert.strictEqual(dm.protocolVersion, 1);
  assert.strictEqual(dm.downgraded, false, 'prepareEpoch(v1) must clear downgraded state immediately');
  assert.strictEqual(dm.available, true);
  // Also test transition out of downgraded via tid=0 processCommit
  dm.downgraded = true;
  dm.session = {
    protocolVersion: 1,
    processCommit: () => true,
    prepareTransition: () => {},
    executeTransition: () => {},
    setPassthroughMode: () => {},
    reset: () => {},
    status: 1,
    ready: true,
    canEncrypt: true,
  };
  const commitZero = Buffer.from([0x00, 0x00, 0xaa]);
  const cRes = dm.processCommit(commitZero);
  assert.strictEqual(cRes.success, true);
  assert.strictEqual(dm.downgraded, false, 'tid=0 commit in v1 must clear downgraded flag');
  dm.destroy();

  // 3. Real libdatachannel WebRTC loopback:
  //    (a) Streamer DaveVoiceConnection offer contains addSSRC/addRtxSSRC and transmits H264 + Opus to SFU peer (proving no a=inactive drop)
  //    (b) Viewer DaveVoiceConnection receives 0 before op:12 Video, binds remote SSRC via op:12 actpass reoffer, and receives real SRTP video packets!
  function compressSdpLikeDiscord(fullSdp) {
    const lines = fullSdp.split(/\r?\n/).map((l) => l.trim());
    const ufrag = lines.find((l) => l.startsWith('a=ice-ufrag:'));
    const pwd = lines.find((l) => l.startsWith('a=ice-pwd:'));
    const fp = lines.find((l) => l.startsWith('a=fingerprint:'));
    const setup = lines.find((l) => l.startsWith('a=setup:'));
    const cLine = lines.find((l) => l.startsWith('c='));
    const cands = lines.filter((l) => l.startsWith('a=candidate:'));
    const port = cands[0] ? cands[0].split(/\s+/)[5] : '9';
    return [`m=audio ${port} ICE/SDP`, cLine, `a=rtcp:${port}`, setup, ufrag, pwd, fp, ...cands].filter(Boolean).join('\n');
  }

  const streamer = new DaveVoiceConnection({
    kind: 'stream',
    label: 'QA-STREAMER',
    userId: '1001',
    serverId: '9001',
    channelId: '8001',
    sessionId: 's1',
    token: 't1',
    endpoint: '127.0.0.1:443',
    enableVideo: true,
    iceServers: [],
    videoConfig: { width: 320, height: 192, fps: 2, maxBitrate: 32000 },
  });
  const viewer = new DaveVoiceConnection({
    kind: 'stream',
    label: 'QA-VIEWER',
    userId: '2002',
    serverId: '9001',
    channelId: '8001',
    sessionId: 's2',
    token: 't2',
    endpoint: '127.0.0.1:443',
    enableVideo: true,
    isViewer: true,
    iceServers: [],
  });

  const sfuIn = new ndc.PeerConnection('QA_SFU_IN', { iceServers: [] });
  const inA = sfuIn.addTrack((() => { const a = new ndc.Audio('0', 'SendRecv'); a.addOpusCodec(120); return a; })());
  inA.setMediaHandler(new ndc.RtcpReceivingSession());
  const inV = sfuIn.addTrack((() => { const v = new ndc.Video('1', 'SendRecv'); v.addH264Codec(101); return v; })());
  inV.setMediaHandler(new ndc.RtcpReceivingSession());
  let sfuRxA = 0;
  let sfuRxV = 0;
  inA.onMessage(() => { sfuRxA++; });
  inV.onMessage(() => { sfuRxV++; });

  const sfuOut = new ndc.PeerConnection('QA_SFU_OUT', { iceServers: [] });
  const outAudioDef = new ndc.Audio('0', 'SendRecv'); outAudioDef.addOpusCodec(120); outAudioDef.addSSRC(7701, 'sfu-a', 'sfu-as', 'a0');
  const outVideoDef = new ndc.Video('1', 'SendRecv'); outVideoDef.addH264Codec(101); outVideoDef.addRTXCodec(102, 101, 90000); outVideoDef.addSSRC(7702, 'sfu-v', 'sfu-vs', 'v1'); outVideoDef.addRtxSSRC(7702, 7703, 'sfu-v');
  const outA = sfuOut.addTrack(outAudioDef);
  outA.setMediaHandler(new ndc.RtpPacketizer(new ndc.RtpPacketizationConfig(7701, '', 120, 48000)));
  const rcOutV = new ndc.RtpPacketizationConfig(7702, '', 101, 90000);
  const outV = sfuOut.addTrack(outVideoDef);
  outV.setMediaHandler(new ndc.H264RtpPacketizer('StartSequence', rcOutV));

  let streamerOfferSdp = '';
  let streamerVideoCfgPkt = null;
  streamer._sendJson = (op, d) => {
    if (op === 1) {
      streamerOfferSdp = d.sdp;
      sfuIn.setRemoteDescription(d.sdp, 'offer');
    } else if (op === 12 && d?.streams?.length) {
      streamerVideoCfgPkt = d.streams[0];
    }
  };
  sfuIn.onGatheringStateChange((g) => {
    if (g === 'complete') {
      const comp = compressSdpLikeDiscord(sfuIn.localDescription().sdp);
      streamer._handleJsonPacket({ op: 4, d: { dave_protocol_version: 0, sdp: comp, video_codec: 'H264' } });
    }
  });

  let viewerMediaSinkWants = null;
  viewer._sendJson = (op, d) => {
    if (op === 1) {
      sfuOut.setRemoteDescription(d.sdp, 'offer');
    } else if (op === 15) {
      viewerMediaSinkWants = d;
    }
  };
  sfuOut.onGatheringStateChange((g) => {
    if (g === 'complete') {
      const comp = compressSdpLikeDiscord(sfuOut.localDescription().sdp);
      viewer._handleJsonPacket({ op: 4, d: { dave_protocol_version: 0, sdp: comp, video_codec: 'H264' } });
    }
  });

  try {
    const waitReady = Promise.all([
      new Promise((resolve) => streamer.once('ready', resolve)),
      new Promise((resolve) => viewer.once('ready', resolve)),
    ]);

    streamer._handleJsonPacket({
      op: 2,
      d: { ssrc: 5501, ip: '127.0.0.1', port: 50000, modes: ['aead_aes256_gcm_rtpsize'], streams: [{ type: 'video', ssrc: 5502, rtx_ssrc: 5503 }] },
    });
    viewer._handleJsonPacket({
      op: 2,
      d: { ssrc: 6601, ip: '127.0.0.1', port: 50001, modes: ['aead_aes256_gcm_rtpsize'], streams: [] },
    });

    await waitReady;
    await new Promise((r) => setTimeout(r, 40));

    assert(streamerOfferSdp.includes('a=ssrc:5501'), 'Streamer offer must advertise audio SSRC');
    assert(streamerOfferSdp.includes('a=ssrc:5502'), 'Streamer offer must advertise video SSRC');
    assert(streamerOfferSdp.includes('a=ssrc-group:FID 5502 5503'), 'Streamer offer must advertise video RTX FID SSRC');
    assert.strictEqual(streamerVideoCfgPkt?.max_framerate, 2, 'Streamer initial video state must reflect 2 FPS Ultra-Eco config');

    const au = Buffer.from([0, 0, 0, 1, 0x67, 0x42, 0, 0x1e, 0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80, 0, 0, 0, 1, 0x65, 0x88, 0x84]);
    assert.strictEqual(streamer.sendH264AccessUnit(au, 2), true);
    assert.strictEqual(streamer.sendOpusFrame(), true);

    viewer._handleJsonPacket({
      op: 12,
      d: {
        user_id: '1001',
        audio_ssrc: 7701,
        video_ssrc: 7702,
        rtx_ssrc: 7703,
        streams: [{ type: 'video', ssrc: 7702, rtx_ssrc: 7703, active: true }],
      },
    });
    assert.strictEqual(viewerMediaSinkWants?.['7702'], 100);
    outV.sendMessageBinary(au);
    rcOutV.timestamp = (rcOutV.timestamp + 45000) >>> 0;

    await new Promise((r) => setTimeout(r, 120));
    assert(sfuRxV >= 1 && sfuRxA >= 1, `Expected SFU to receive Streamer audio/video (got A=${sfuRxA}, V=${sfuRxV})`);
    assert(viewer.videoPacketsReceived >= 1, `Expected Viewer to receive SRTP video after op:12 SSRC bind (got ${viewer.videoPacketsReceived})`);
  } finally {
    try { streamer.destroy(); } catch {}
    try { viewer.destroy(); } catch {}
    try { sfuIn.close(); } catch {}
    try { sfuOut.close(); } catch {}
  }

  logPass('WebRTC SSRC/RTX signaling, a=recvonly SFU delivery, dynamic Viewer op:12 RX & DAVE epoch upgrade');
}

async function testStreamScienceAndPreviewTelemetry() {
  const realDiscordClient = require('../services/discordClient');
  const StreamService = require('../services/streamService');

  // 1. Direct helper checks on discordClient.createStreamScienceEvents
  const baseCtx = {
    guildId: '111222333',
    channelId: '444555666',
    streamKey: 'guild:111222333:444555666:999',
    mediaSessionId: 'ms_stream_1',
    rtcConnectionId: 'rtc_stream_1',
    voiceMediaSessionId: 'ms_voice_1',
    voiceRtcConnectionId: 'rtc_voice_1',
    applicationId: '700136079562375258',
    gameTitle: 'VALORANT',
    resolution: 720,
    frameRate: 30,
    numViewers: 1,
    maxViewers: 2,
    durationSeconds: 3650,
  };

  const startedEvents = realDiscordClient.createStreamScienceEvents('started', baseCtx);
  assert.strictEqual(startedEvents.length, 2);
  assert.strictEqual(startedEvents[0].type, 'media_session_joined');
  assert.strictEqual(startedEvents[0].properties.media_session_id, 'ms_voice_1');
  assert.strictEqual(startedEvents[0].properties.context, 'stream');
  assert.strictEqual(startedEvents[0].properties.participant_type, 'sender');
  assert.strictEqual(startedEvents[1].type, 'video_stream_started');
  assert.strictEqual(startedEvents[1].properties.context, 'stream');
  assert.strictEqual(startedEvents[1].properties.participant_type, 'sender');
  assert.strictEqual(startedEvents[1].properties.channel_type, 2);
  assert.strictEqual(startedEvents[1].properties.stream_key, baseCtx.streamKey);
  assert.strictEqual(startedEvents[1].properties.num_viewers, 1);

  const hbEvents = realDiscordClient.createStreamScienceEvents('heartbeat', baseCtx);
  assert.strictEqual(hbEvents.length, 1);
  assert.strictEqual(hbEvents[0].type, 'video_stream_heartbeat');
  assert.strictEqual(hbEvents[0].properties.context, 'stream');
  assert.strictEqual(hbEvents[0].properties.participant_type, 'sender');
  assert.strictEqual(hbEvents[0].properties.duration, 3650);
  assert.strictEqual(hbEvents[0].properties.duration_ms, 3650000);
  assert.strictEqual(hbEvents[0].properties.max_viewers, 2);

  const endedEvents = realDiscordClient.createStreamScienceEvents('ended', {
    ...baseCtx,
    exitReason: 'user_closed',
  });
  assert.strictEqual(endedEvents.length, 1);
  assert.strictEqual(endedEvents[0].type, 'video_stream_ended');
  assert.strictEqual(endedEvents[0].properties.context, 'stream');
  assert.strictEqual(endedEvents[0].properties.participant_type, 'sender');
  assert.strictEqual(endedEvents[0].properties.exit_reason, 'user_closed');
  assert.strictEqual(endedEvents[0].properties.duration, 3650);
  assert.strictEqual(endedEvents[0].properties.duration_ms, 3650000);

  // 2. Integrated StreamService lifecycle with mocked discordClient
  const previewCalls = [];
  const scienceCalls = [];
  const mockDiscordClient = {
    async getCurrentUser() {
      return { success: true, data: { id: '999', analytics_token: 'ana_tok_test' } };
    },
    async postStreamPreview(token, streamKey, thumbnailDataUri) {
      previewCalls.push({ token, streamKey, thumbnailDataUri });
      return { success: true, status: 200 };
    },
    createStreamScienceEvents: realDiscordClient.createStreamScienceEvents.bind(realDiscordClient),
    async sendScienceEvents(token, analyticsToken, events) {
      scienceCalls.push({ token, analyticsToken, events });
      return { success: true, status: 204 };
    },
  };

  const stream = new StreamService();
  stream.discordClient = mockDiscordClient;
  stream.isRunning = true;
  stream.streamerToken = 'streamer_tok_qa';
  stream.guildId = '111222333';
  stream.channelId = '444555666';
  stream.streamKey = 'guild:111222333:444555666:999';
  stream.startTime = Date.now() - 4000;
  stream.streamRtc = {
    ready: true,
    mediaSessionId: 'ms_stream_qa',
    rtcConnectionId: 'rtc_stream_qa',
    addConnectedClients() {},
    sendH264AccessUnit() { return true; },
    getStatus: () => ({ ready: true }),
    destroy() {},
  };
  stream.voiceRtc = {
    ready: true,
    mediaSessionId: 'ms_voice_qa',
    rtcConnectionId: 'rtc_voice_qa',
    addConnectedClients() {},
    getStatus: () => ({ ready: true }),
    destroy() {},
  };

  await stream._initStreamScienceAndPreview();
  assert.strictEqual(stream.analyticsEnabled, true);
  assert.strictEqual(stream.streamPreviewUploaded, true, 'Preview JPEG must be marked uploaded');
  assert.strictEqual(previewCalls.length, 1);
  assert(previewCalls[0].thumbnailDataUri.startsWith('data:image/jpeg;base64,/9j/'), 'Preview payload must be valid JPEG Data URI');
  assert.strictEqual(scienceCalls.length, 1);
  assert.deepStrictEqual(
    scienceCalls[0].events.map((e) => e.type),
    ['media_session_joined', 'video_stream_started']
  );
  assert(stream.scienceHeartbeatTimer, 'scienceHeartbeatTimer must be scheduled');
  assert(stream.checkpointTimer, 'checkpointTimer must be scheduled');

  const broadcasts = [];
  stream.streamerClient = {
    user: { id: '999' },
    ws: { status: 0, broadcast: (pkt) => broadcasts.push({ who: 'streamer', pkt }) },
    removeAllListeners() {},
    destroy() {},
  };

  // Auto 2h checkpoint skips cleanly when 0 viewers
  const skippedCp = await stream.performStreamCheckpoint({ reason: 'auto_2h' });
  assert.strictEqual(skippedCp.skipped, true);
  assert.strictEqual(skippedCp.reason, 'no_viewers');
  assert(stream.checkpointTimer, 'Skipped checkpoint must reschedule timer');

  // Viewer joins -> updates maxViewers & triggers immediate heartbeat with num_viewers >= 1
  stream._updateWatchersFromList(['200000000000000002']);
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(stream.maxViewers, 1);
  assert(
    scienceCalls.some((c) => c.events.some((e) => e.type === 'video_stream_heartbeat' && e.properties.num_viewers >= 1)),
    'Joining viewer must immediately dispatch video_stream_heartbeat with num_viewers >= 1'
  );

  // Automatic/manual checkpoint flushes video_stream_ended + op:19 STREAM_DELETE + relaunches cleanly without resetting startTime or viewerReconnectAttempts
  const origStartTime = stream.startTime;
  stream.checkpointGapMs = 10;
  stream.viewerToken = 'vtok_cp';
  stream.viewerClient = {
    user: { id: '200000000000000002' },
    ws: { status: 0, broadcast: (pkt) => broadcasts.push({ who: 'viewer', pkt }) },
    removeAllListeners() {},
    destroy() {},
  };
  stream.viewerVoiceRtc = { ready: true, getStatus: () => ({ ready: true }), destroy() {} };
  let relaunched = 0;
  let rewatched = 0;
  stream._launchGoLiveAndConnectRtc = async ({ isCheckpoint }) => {
    assert.strictEqual(isCheckpoint, true);
    relaunched++;
    stream.streamSegmentStartTime = Date.now();
    await stream._initStreamScienceAndPreview({ isCheckpoint: true });
  };
  stream._connectViewerStreamOnly = async () => {
    rewatched++;
  };

  const cpDone = await stream.performStreamCheckpoint({ reason: 'auto_2h' });
  assert.strictEqual(cpDone.success, true);
  assert.strictEqual(stream.streamCheckpointsCount, 1);
  assert.strictEqual(relaunched, 1);
  assert.strictEqual(rewatched, 1);
  assert.strictEqual(stream.startTime, origStartTime, 'Checkpoint must preserve cumulative uptime startTime');
  assert.strictEqual(stream.viewerReconnectAttempts, 0, 'Checkpoint must not inflate viewerReconnectAttempts');
  assert(broadcasts.some((b) => b.who === 'streamer' && b.pkt.op === 19), 'Checkpoint must emit op 19 STREAM_DELETE');
  assert(
    scienceCalls.some((c) => c.events.some((e) => e.type === 'video_stream_ended' && e.properties.exit_reason === 'checkpoint' && e.properties.context === 'stream')),
    'Checkpoint must flush video_stream_ended with context=stream'
  );

  // stopStream remains synchronous and dispatches video_stream_ended + clears timers
  const callsBeforeStop = scienceCalls.length;
  const stopRes = stream.stopStream();
  assert.strictEqual(stopRes.success, true);
  assert.strictEqual(stream.scienceHeartbeatTimer, null, 'stopStream must clear scienceHeartbeatTimer');
  assert.strictEqual(stream.checkpointTimer, null, 'stopStream must clear checkpointTimer');
  await new Promise((r) => setTimeout(r, 20));
  const endedCall = scienceCalls.slice(callsBeforeStop).find((c) => c.events.some((e) => e.type === 'video_stream_ended'));
  assert(endedCall, 'stopStream must dispatch video_stream_ended telemetry');
  const endedEvt = endedCall.events.find((e) => e.type === 'video_stream_ended');
  assert.strictEqual(endedEvt.properties.exit_reason, 'user_closed');
  assert.strictEqual(endedEvt.properties.max_viewers, 1);

  // 3. Missing analytics_token degrades gracefully without throwing
  const logsNoAna = [];
  const streamNoAna = new StreamService();
  streamNoAna.onLog = (m) => logsNoAna.push(m);
  streamNoAna.isRunning = true;
  streamNoAna.streamerToken = 'tok_no_ana';
  streamNoAna.streamKey = 'guild:1:2:3';
  streamNoAna.discordClient = {
    async getCurrentUser() {
      return { success: true, data: { id: '3', analytics_token: null } };
    },
    async postStreamPreview() {
      return { success: true, status: 200 };
    },
    createStreamScienceEvents: realDiscordClient.createStreamScienceEvents.bind(realDiscordClient),
    async sendScienceEvents() {
      throw new Error('Should not send science events without analytics_token');
    },
  };
  await streamNoAna._initStreamScienceAndPreview();
  assert(logsNoAna.some((l) => l.includes('analytics_token')), 'Missing analytics_token should log a clear Data & Privacy warning');
  streamNoAna.stopStream();

  logPass('Stream Go Live Science lifecycle (/api/v9/science), JPEG preview upload & viewer tracking telemetry');
}

async function main() {
  try {
    await testDomParityAndUiFormatting();
    testStorageRuntimePrefsEncryption();
    await testWebhookServiceValidationAndDelivery();
    await testDaveStatsAndStreamWatchdog();
    await testWebRtcSsrcAndDaveUpgrade();
    await testStreamScienceAndPreviewTelemetry();
    await testQuestAutopilotVnFilterSafetyAndWebhooks();
    await testHttpRoutesInMemoryServer();
    console.log('\nALL_SUITE_V52_TESTS_PASSED');
    process.exit(0);
  } catch (err) {
    console.error('\nTEST_FAILURE:', err);
    process.exit(1);
  }
}

main();
