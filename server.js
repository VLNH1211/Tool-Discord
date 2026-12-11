const express = require('express');
const cors = require('cors');
const path = require('path');

// --- PROCESS-LEVEL CRASH GUARDS (PREVENTS EXIT STATUS 1 ON NETWORK DROPS) ---
process.on('uncaughtException', (err) => {
  console.error('⚠️ [CRASH GUARD] Uncaught Exception intercepted:', err.message || err);
});

process.on('unhandledRejection', (reason) => {
  console.error('⚠️ [CRASH GUARD] Unhandled Promise Rejection intercepted:', reason);
});

const storage = require('./services/storage');
const authService = require('./services/authService');
const contextManager = require('./services/contextManager');
const detectables = require('./services/detectables');
const discordClient = require('./services/discordClient');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('trust proxy', 1);
app.use(cors());
app.use(express.json({ limit: '5mb' }));

// Disable caching for frontend scripts and HTML so updates apply immediately
app.use((req, res, next) => {
  const reqPath = req.path || '';
  if (reqPath.endsWith('.js') || reqPath.endsWith('.html') || reqPath === '/') {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  next();
});

app.use(express.static(path.join(__dirname, 'public'), { etag: false, maxAge: 0 }));

// --- PUBLIC HEALTH & WEB AUTH ENDPOINTS ---

app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    version: '6.0.0',
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    storageMode: storage.mode,
    ...contextManager.getStats()
  });
});

app.get('/ping', (req, res) => {
  res.send('pong');
});

function isCloudHosting() {
  return Boolean(process.env.RENDER || process.env.CLOUD_SAFE_MODE === 'true');
}

app.get('/api/auth/web/config', async (req, res) => {
  try {
    const config = await authService.getPublicConfig();
    res.json({
      success: true,
      ...config,
      isCloudHost: isCloudHosting(),
      superPropertiesB64: discordClient.superPropertiesB64,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/auth/web/register', async (req, res) => {
  try {
    const { username, password, displayName, inviteCode } = req.body;
    const { user, sessionToken, isFirstAdmin } = await authService.register({
      username,
      password,
      displayName,
      inviteCode
    });

    authService.setSessionCookie(req, res, sessionToken);
    const ctx = await contextManager.getContextForUser(user);

    res.json({
      success: true,
      isFirstAdmin,
      webUser: authService.sanitizeUser(user),
      accounts: ctx.accountVault.getAccounts(),
      storageMode: storage.mode
    });
  } catch (err) {
    const status = err.message.includes('Admin') || err.message.includes('Mã mời') ? 403 : 400;
    res.status(status).json({ success: false, message: err.message });
  }
});

app.post('/api/auth/web/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    const { user, sessionToken } = await authService.login({ username, password });

    authService.setSessionCookie(req, res, sessionToken);
    const ctx = await contextManager.getContextForUser(user);

    res.json({
      success: true,
      webUser: authService.sanitizeUser(user),
      accounts: ctx.accountVault.getAccounts(),
      storageMode: storage.mode
    });
  } catch (err) {
    res.status(401).json({ success: false, message: err.message });
  }
});

app.post('/api/auth/web/logout', (req, res) => {
  authService.clearSessionCookie(req, res);
  res.json({ success: true });
});

// --- AUTHENTICATION MIDDLEWARE FOR ALL PROTECTED API ROUTES ---

async function requireWebAuth(req, res, next) {
  try {
    const user = await authService.resolveAuthenticatedUser(req);
    if (!user) {
      return res.status(401).json({
        success: false,
        requireWebAuth: true,
        message: 'Phiên đăng nhập đã hết hạn hoặc chưa đăng nhập tài khoản web.'
      });
    }
    req.webUser = user;
    req.ctx = await contextManager.getContextForUser(user);
    next();
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
}

function requireAdmin(req, res, next) {
  if (!req.webUser || req.webUser.role !== 'admin') {
    return res.status(403).json({
      success: false,
      message: 'Chỉ tài khoản Quản trị viên (Admin) mới có quyền truy cập chức năng này.'
    });
  }
  next();
}

app.use('/api', requireWebAuth);

// --- AUTHENTICATED WEB ACCOUNT INFO ---

app.get('/api/auth/web/me', (req, res) => {
  res.json({
    success: true,
    webUser: authService.sanitizeUser(req.webUser),
    storageMode: storage.mode
  });
});

app.post('/api/auth/web/change-password', async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    const { user, sessionToken } = await authService.changePassword(
      req.webUser.id,
      currentPassword,
      newPassword
    );
    authService.setSessionCookie(req, res, sessionToken);
    res.json({
      success: true,
      message: 'Đã đổi mật khẩu thành công!',
      webUser: authService.sanitizeUser(user)
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// --- SSE ENDPOINT (PER WEB USER) ---

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  res.write(': connected\n\n');
  req.ctx.taskManager.addSSEClient(res);

  req.on('close', () => {
    req.ctx.taskManager.removeSSEClient(res);
  });
});

// --- STATUS & SETTINGS (PER WEB USER) ---

app.get('/api/status', (req, res) => {
  const { taskManager, accountVault, streamService, steamBooster, gateway, questService } = req.ctx;
  res.json({
    webUser: authService.sanitizeUser(req.webUser),
    storageMode: storage.mode,
    user: taskManager.user.profile,
    hasToken: Boolean(taskManager.user.token),
    hasAnalyticsToken: Boolean(taskManager.user.analyticsToken),
    settings: taskManager.settings,
    diversity: taskManager.getDiversityStatus(),
    playtime: taskManager.getPlaytimeStatus(),
    quest: taskManager.getQuestStatus(),
    questsOverview: questService ? questService.getOverviewStatus() : null,
    purge: taskManager.getPurgeStatus(),
    stream: streamService.getStatus(),
    autoResponder: gateway.getAutoResponderSettings(),
    accounts: accountVault.getAccounts(),
    steam: steamBooster.getStatus(),
    totalGamesLoaded: detectables.getAllGames().length,
    isCloudHost: isCloudHosting(),
    superPropertiesB64: discordClient.superPropertiesB64,
  });
});

app.post('/api/settings', (req, res) => {
  req.ctx.taskManager.updateSettings(req.body);
  res.json({ success: true, settings: req.ctx.taskManager.settings });
});

// --- DISCORD TOKEN & MULTI-ACCOUNT VAULT (SAVED PER WEB USER) ---

function sanitizeAndValidateBrowserProfile(cleanToken, rawProfile) {
  if (!rawProfile || typeof rawProfile !== 'object') return null;
  const userId = String(rawProfile.id || '').trim();
  const username = String(rawProfile.username || '').trim();
  if (!/^\d{17,21}$/.test(userId) || !username || username.length > 64) {
    return null;
  }

  // Verify token's leading Base64 user-id segment matches the submitted profile ID
  if (cleanToken && !cleanToken.startsWith('mfa.')) {
    const parts = cleanToken.split('.');
    if (parts.length === 3 && parts[0]) {
      try {
        const padded = parts[0].replace(/-/g, '+').replace(/_/g, '/');
        const decodedId = Buffer.from(padded, 'base64').toString('utf8').trim();
        if (decodedId !== userId) {
          return null;
        }
      } catch {
        return null;
      }
    }
  }

  return {
    id: userId,
    username,
    global_name: rawProfile.global_name ? String(rawProfile.global_name).slice(0, 64) : null,
    discriminator: rawProfile.discriminator ? String(rawProfile.discriminator) : '0',
    avatar: rawProfile.avatar ? String(rawProfile.avatar).slice(0, 128) : null,
    analytics_token: rawProfile.analytics_token ? String(rawProfile.analytics_token) : null,
    email: rawProfile.email ? String(rawProfile.email).slice(0, 128) : null,
    phone: rawProfile.phone ? String(rawProfile.phone).slice(0, 32) : null,
    verified: rawProfile.verified !== undefined ? Boolean(rawProfile.verified) : null,
  };
}

async function resolveCurrentUserWithFallback(ctx, token, { accountId = null, browserProfile = null } = {}) {
  // Fast-path: caller already verified /users/@me directly from clean browser IP (avoids Render IP touch)
  if (browserProfile) {
    const verified = sanitizeAndValidateBrowserProfile(token, browserProfile);
    if (verified) {
      return { success: true, data: verified, viaBrowserVerify: true };
    }
    return {
      success: false,
      status: 400,
      message: 'Dữ liệu xác thực trình duyệt không khớp với Token Discord.',
    };
  }

  const relayExistingViaBrowser = async () => {
    const relay = await ctx.questService._tryBrowserRelay({
      method: 'GET',
      url: 'https://discord.com/api/v9/users/@me?with_analytics_token=true',
      accountId,
      label: 'Verify Token (@me)',
      timeoutMs: 9000,
    });
    if (relay.ok && relay.response?.data?.id) {
      return { success: true, data: relay.response.data, viaBrowserRelay: true };
    }
    if (relay.error?.response) {
      const st = relay.error.response.status;
      return {
        success: false,
        status: st,
        message: st === 401 ? 'Invalid Discord Token or token has expired.' : relay.error.message,
        data: relay.error.response.data,
      };
    }
    return null;
  };

  // On cloud hosting, relay existing Vault account checks via connected browser IP first
  if (isCloudHosting() && accountId && ctx?.questService?._canUseBrowserRelay()) {
    const relayedFirst = await relayExistingViaBrowser();
    if (relayedFirst) return relayedFirst;
  }

  const result = await discordClient.getCurrentUser(token);
  if (result.success) {
    return result;
  }

  const isRateLimit = result.status === 429 || /rate.?limit/i.test(String(result.message || ''));
  if (isRateLimit && accountId && ctx?.questService?._canUseBrowserRelay()) {
    const relayedFallback = await relayExistingViaBrowser();
    if (relayedFallback) return relayedFallback;
  }

  return result;
}

app.post('/api/auth/login', async (req, res) => {
  try {
    const { token, label, browserProfile } = req.body;
    const { taskManager, accountVault } = req.ctx;

    if (!token) {
      return res.status(400).json({ success: false, message: 'Vui lòng cung cấp Discord User Token.' });
    }

    const cleanToken = String(token)
      .trim()
      .replace(/^['"]|['"]$/g, '')
      .replace(/^(Authorization:|Bearer|Bot)\s+/i, '')
      .trim();

    if (browserProfile && !enforceSameOriginNoStore(req, res)) return;

    taskManager.addLog('Đang xác thực Discord Token và lưu vào tài khoản web của bạn...', 'INFO');
    const result = await resolveCurrentUserWithFallback(req.ctx, cleanToken, { browserProfile });

    if (!result.success) {
      const isRateLimit = result.status === 429 || /rate.?limit/i.test(String(result.message || ''));
      taskManager.addLog(`Xác thực Discord Token thất bại: ${result.message}`, 'ERROR');
      return res.status(result.status || 400).json({
        ...result,
        ...(isRateLimit ? { canBrowserVerify: true, superPropertiesB64: discordClient.superPropertiesB64 } : {}),
      });
    }

    const profile = result.data;
    const analyticsToken = profile.analytics_token;
    if (result.viaBrowserVerify) {
      taskManager.addLog(`🌐 Đã xác thực Token @${profile.username} trực tiếp qua IP sạch của trình duyệt (tránh IP cloud Render)!`, 'INFO');
    }

    if (!analyticsToken) {
      taskManager.addLog('Cảnh báo: Discord không trả về analytics_token cho tài khoản này.', 'WARN');
    } else {
      taskManager.addLog(`✅ Đã lưu Discord @${profile.username} vào tài khoản "${req.webUser.username}"!`, 'SUCCESS');
    }

    const savedAccount = await accountVault.addOrUpdateAccount(cleanToken, profile, label || 'Tài khoản chính', true);
    taskManager.setUser(cleanToken, analyticsToken, profile);

    res.json({
      success: true,
      profile,
      hasAnalyticsToken: Boolean(analyticsToken),
      account: savedAccount,
      accounts: accountVault.getAccounts()
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/auth/logout', (req, res) => {
  const { taskManager, gateway } = req.ctx;
  taskManager.setUser(null, null, null);
  gateway.disconnect();
  taskManager.addLog('Đã ngắt kết nối tài khoản Discord đang chọn.', 'INFO');
  res.json({ success: true });
});

app.get('/api/accounts', (req, res) => {
  res.json({ success: true, accounts: req.ctx.accountVault.getAccounts() });
});

app.post('/api/accounts/verify', async (req, res) => {
  try {
    const { accountId } = req.body || {};
    const { taskManager, accountVault } = req.ctx;
    const targets = accountId
      ? accountVault.accounts.filter(a => a.id === accountId || a.userId === accountId)
      : [...accountVault.accounts];

    if (accountId && targets.length === 0) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản cần kiểm tra.' });
    }

    let valid = 0;
    let expired = 0;
    let error = 0;

    for (let i = 0; i < targets.length; i++) {
      const acc = targets[i];
      if (!acc.token) {
        await accountVault.setTokenHealth(acc.id, 'expired', { error: 'Thiếu Token.' });
        expired++;
        continue;
      }

      const check = await resolveCurrentUserWithFallback(req.ctx, acc.token, { accountId: acc.id });
      if (check.success && check.data) {
        await accountVault.setTokenHealth(acc.id, 'valid', { error: null, profile: check.data });
        if (acc.isActive) {
          taskManager.setUser(acc.token, check.data.analytics_token, check.data);
          taskManager.broadcastEvent('user_update', { user: check.data });
        }
        valid++;
      } else if (check.status === 401) {
        await accountVault.setTokenHealth(acc.id, 'expired', {
          error: 'Token đã hết hạn hoặc bị đổi mật khẩu (401).'
        });
        if (acc.isActive) {
          taskManager.setUser(null, null, null);
          taskManager.broadcastEvent('user_update', { user: null });
        }
        expired++;
      } else {
        await accountVault.setTokenHealth(acc.id, 'error', {
          error: check.message || `Lỗi HTTP ${check.status || 'mạng'}`
        });
        error++;
      }

      if (i < targets.length - 1) {
        await new Promise(r => setTimeout(r, 150));
      }
    }

    const updatedAccounts = accountVault.getAccounts();
    taskManager.broadcastEvent('accounts_update', updatedAccounts);
    taskManager.addLog(
      `🔍 Kiểm tra ${targets.length} Discord Token: ${valid} còn hạn, ${expired} hết hạn${error ? `, ${error} lỗi mạng` : ''}.`,
      expired > 0 ? 'WARN' : 'SUCCESS'
    );

    res.json({
      success: true,
      summary: { total: targets.length, valid, expired, error },
      accounts: updatedAccounts,
      user: taskManager.user.profile
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/accounts/add', async (req, res) => {
  try {
    const { token, label, browserProfile } = req.body;
    const { taskManager, accountVault } = req.ctx;
    if (!token) {
      return res.status(400).json({ success: false, message: 'Vui lòng cung cấp Discord User Token.' });
    }
    const cleanToken = String(token)
      .trim()
      .replace(/^['"]|['"]$/g, '')
      .replace(/^(Authorization:|Bearer|Bot)\s+/i, '')
      .trim();

    if (browserProfile && !enforceSameOriginNoStore(req, res)) return;

    const result = await resolveCurrentUserWithFallback(req.ctx, cleanToken, { browserProfile });
    if (!result.success) {
      const isRateLimit = result.status === 429 || /rate.?limit/i.test(String(result.message || ''));
      return res.status(result.status || 400).json({
        ...result,
        ...(isRateLimit ? { canBrowserVerify: true, superPropertiesB64: discordClient.superPropertiesB64 } : {}),
      });
    }
    const profile = result.data;
    const savedAccount = await accountVault.addOrUpdateAccount(cleanToken, profile, label || 'Tài khoản phụ', false);
    taskManager.addLog(`Đã thêm tài khoản Discord phụ @${profile.username} vào tài khoản "${req.webUser.username}".`, 'SUCCESS');
    taskManager.broadcastEvent('accounts_update', accountVault.getAccounts());
    res.json({
      success: true,
      account: savedAccount,
      accounts: accountVault.getAccounts()
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/accounts/switch', async (req, res) => {
  try {
    const { accountId } = req.body;
    const { taskManager, accountVault } = req.ctx;
    let acc = accountVault.getAccountById(accountId) || accountVault.accounts.find(a => a.userId === accountId);

    if (!acc) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản Discord trong kho của bạn!' });
    }

    acc = await accountVault.setActiveAccount(acc.id);
    const effectiveToken = acc.token;
    if (!effectiveToken) {
      await accountVault.setTokenHealth(acc.id, 'expired', { error: 'Tài khoản này chưa có Token được lưu.' });
      taskManager.setUser(null, null, null);
      taskManager.broadcastEvent('user_update', { user: null });
      taskManager.broadcastEvent('accounts_update', accountVault.getAccounts());
      return res.status(400).json({
        success: false,
        expired: true,
        message: 'Tài khoản này chưa có Token được lưu.',
        accounts: accountVault.getAccounts()
      });
    }

    taskManager.addLog(`Đang chuyển sang tài khoản Discord @${acc.username}...`, 'INFO');
    const result = await resolveCurrentUserWithFallback(req.ctx, effectiveToken, { accountId: acc.id });
    if (!result.success) {
      const isExpired = result.status === 401;
      await accountVault.setTokenHealth(acc.id, isExpired ? 'expired' : 'error', {
        error: isExpired
          ? 'Token Discord của tài khoản này đã hết hạn hoặc bị đổi mật khẩu.'
          : (result.message || 'Lỗi xác thực Discord API.')
      });
      if (isExpired) {
        taskManager.setUser(null, null, null);
        taskManager.broadcastEvent('user_update', { user: null });
      }
      const updatedAccounts = accountVault.getAccounts();
      taskManager.broadcastEvent('accounts_update', updatedAccounts);
      taskManager.addLog(`❌ Chuyển sang @${acc.username} thất bại: Token ${isExpired ? 'đã hết hạn/đổi mật khẩu (401)' : result.message}`, 'ERROR');
      return res.status(400).json({
        success: false,
        expired: isExpired,
        message: isExpired
          ? 'Token Discord của tài khoản này đã hết hạn hoặc bị đổi mật khẩu.'
          : (result.message || 'Không thể kết nối Discord API.'),
        accounts: updatedAccounts
      });
    }

    const profile = result.data;
    await accountVault.setTokenHealth(acc.id, 'valid', { error: null, profile });
    taskManager.setUser(effectiveToken, profile.analytics_token, profile);
    const updatedAccounts = accountVault.getAccounts();
    taskManager.broadcastEvent('accounts_update', updatedAccounts);
    taskManager.addLog(`Đã chuyển đổi sang tài khoản Discord @${profile.username} thành công!`, 'SUCCESS');

    res.json({
      success: true,
      profile,
      accounts: updatedAccounts
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.delete('/api/accounts/:id', async (req, res) => {
  const { accountVault, taskManager, gateway } = req.ctx;
  const deletingActive = accountVault.activeAccountId === req.params.id;
  await accountVault.removeAccount(req.params.id);

  if (deletingActive) {
    const nextAcc = accountVault.getActiveAccount();
    if (nextAcc && nextAcc.token) {
      const check = await resolveCurrentUserWithFallback(req.ctx, nextAcc.token, { accountId: nextAcc.id });
      if (check.success) {
        await accountVault.setTokenHealth(nextAcc.id, 'valid', { error: null, profile: check.data });
        taskManager.setUser(nextAcc.token, check.data.analytics_token, check.data);
      } else {
        await accountVault.setTokenHealth(nextAcc.id, check.status === 401 ? 'expired' : 'error', {
          error: check.status === 401 ? 'Token đã hết hạn hoặc bị đổi mật khẩu.' : check.message
        });
        taskManager.setUser(null, null, null);
      }
    } else {
      taskManager.setUser(null, null, null);
      gateway.disconnect();
    }
  }

  res.json({
    success: true,
    user: taskManager.user.profile,
    accounts: accountVault.getAccounts()
  });
});

// --- PROFILE & IDENTITY MANAGEMENT ---

app.post('/api/profile/update', async (req, res) => {
  const { taskManager } = req.ctx;
  if (!taskManager.user.token) {
    return res.status(401).json({ success: false, message: 'Chưa gắn Discord Token.' });
  }

  taskManager.addLog('Đang cập nhật hồ sơ cá nhân trên Discord...', 'INFO');
  const result = await discordClient.updateProfile(taskManager.user.token, req.body);
  if (result.success) {
    taskManager.addLog('✅ Cập nhật hồ sơ thành công!', 'SUCCESS');
  } else {
    taskManager.addLog(`❌ Cập nhật hồ sơ thất bại: ${result.message}`, 'ERROR');
  }
  res.json(result);
});

app.post('/api/profile/hypesquad', async (req, res) => {
  const { taskManager } = req.ctx;
  if (!taskManager.user.token) {
    return res.status(401).json({ success: false, message: 'Chưa gắn Discord Token.' });
  }

  const { houseId } = req.body;
  const houseNames = { 0: 'Rời khỏi', 1: 'Bravery (Dũng Cảm - Tím)', 2: 'Brilliance (Sáng Chói - Cam)', 3: 'Balance (Cân Bằng - Xanh)' };
  taskManager.addLog(`Đang đổi nhà HypeSquad sang: ${houseNames[houseId] || houseId}...`, 'INFO');

  const result = await discordClient.setHypeSquad(taskManager.user.token, houseId);
  if (result.success) {
    taskManager.addLog(`✅ Đã cập nhật huy hiệu HypeSquad: ${houseNames[houseId]}!`, 'SUCCESS');
  } else {
    taskManager.addLog(`❌ Đổi HypeSquad thất bại: ${result.message}`, 'ERROR');
  }
  res.json(result);
});

// --- RICH PRESENCE STUDIO ---

function ensurePresenceGatewayConnected(ctx) {
  if (ctx?.taskManager?.user?.token && ctx?.gateway && !ctx.gateway.ws) {
    ctx.gateway.connect(ctx.taskManager.user.token);
  }
}

app.post('/api/presence/spotify', (req, res) => {
  ensurePresenceGatewayConnected(req.ctx);
  req.ctx.gateway.setSpotifyPresence(req.body);
  res.json({ success: true });
});

app.post('/api/presence/streaming', (req, res) => {
  ensurePresenceGatewayConnected(req.ctx);
  req.ctx.gateway.setStreamingPresence(req.body);
  res.json({ success: true });
});

app.post('/api/presence/custom', (req, res) => {
  ensurePresenceGatewayConnected(req.ctx);
  req.ctx.gateway.setCustomPresence(req.body);
  res.json({ success: true });
});

app.post('/api/presence/clear', (req, res) => {
  req.ctx.gateway.clearPresence();
  res.json({ success: true });
});

// --- GATEWAY VOICE PRESENCE (OPCODE 4 JOIN/LEAVE) ---

app.post('/api/gateway/voice/join', (req, res) => {
  try {
    const { guildId, channelId, selfMute, selfDeaf, selfVideo } = req.body;
    if (!channelId) {
      return res.status(400).json({ success: false, message: 'Thiếu channelId!' });
    }
    ensurePresenceGatewayConnected(req.ctx);
    const result = req.ctx.gateway.joinVoiceChannel(guildId, channelId, selfMute, selfDeaf, selfVideo);
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/gateway/voice/leave', (req, res) => {
  try {
    const { guildId } = req.body;
    const result = req.ctx.gateway.leaveVoiceChannel(guildId);
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

// --- AFK AUTO RESPONDER ---

app.get('/api/auto-responder', (req, res) => {
  res.json({ success: true, settings: req.ctx.gateway.getAutoResponderSettings() });
});

app.post('/api/auto-responder', (req, res) => {
  req.ctx.gateway.updateAutoResponderSettings(req.body);
  if (req.ctx.gateway.autoResponder?.enabled) {
    ensurePresenceGatewayConnected(req.ctx);
  }
  res.json({ success: true, settings: req.ctx.gateway.getAutoResponderSettings() });
});

// --- GHOST MESSAGE PURGER ---

app.post('/api/messages/purge-start', async (req, res) => {
  try {
    const result = await req.ctx.taskManager.startMessagePurge(req.body);
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/messages/purge-stop', (req, res) => {
  req.ctx.taskManager.stopMessagePurge();
  res.json({ success: true });
});

// --- HEADLESS STREAMER & SCREEN SHARE AFK ---

app.get('/api/stream/status', (req, res) => {
  res.json({ success: true, status: req.ctx.streamService.getStatus() });
});

app.get('/api/stream/badge-check', async (req, res) => {
  try {
    const { taskManager, streamService } = req.ctx;
    const token = streamService.streamerToken || taskManager.user.token;
    if (!token) {
      return res.status(400).json({ success: false, message: 'Chưa có Token tài khoản Streamer.' });
    }
    const result = await streamService.checkBadgeAndPrivacyStatus(token);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/stream/checkpoint', async (req, res) => {
  try {
    const result = await req.ctx.streamService.performStreamCheckpoint({ reason: 'manual' });
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/stream/presence', (req, res) => {
  const { gameTitle, gameId } = req.body;
  const result = req.ctx.streamService.updateStreamPresence(gameTitle || 'VALORANT', gameId || '700136079562375258');
  res.json(result);
});

app.post('/api/stream/spectate', (req, res) => {
  const result = req.ctx.streamService.ensureViewerSpectating();
  res.json(result);
});

app.post('/api/stream/spectator/toggle', (req, res) => {
  const { userId } = req.body;
  const result = req.ctx.streamService.toggleSpectatorWatching(userId);
  res.json(result);
});

app.post('/api/stream/start', async (req, res) => {
  try {
    const { taskManager, accountVault, streamService } = req.ctx;
    let { streamerToken, viewerToken, guildId, channelId, resolution, fps, mode, gameTitle, gameId } = req.body;

    if (!streamerToken) {
      streamerToken = taskManager.user.token;
    }

    if (!streamerToken) {
      return res.status(400).json({
        success: false,
        message: 'Chưa có Token tài khoản chính (Streamer). Vui lòng gắn Token Discord trước!'
      });
    }

    const rawViewerInput = typeof viewerToken === 'string' ? viewerToken.trim() : '';
    let viewerAccountId = null;
    let customViewerToken = null;
    if (viewerToken) {
      const vaultAcc = accountVault.getAccount(viewerToken);
      if (vaultAcc && vaultAcc.token) {
        viewerToken = vaultAcc.token;
        viewerAccountId = vaultAcc.id;
      } else if (rawViewerInput) {
        customViewerToken = rawViewerInput;
      }
    }

    const activeAcc = accountVault.getActiveAccount();
    const streamerAccMatch = (accountVault.accounts || []).find((a) => a.token === streamerToken) || activeAcc;
    const streamPersistConfig = {
      streamerAccountId: streamerAccMatch?.id || null,
      viewerAccountId,
      customViewerToken,
      guildId: guildId || null,
      channelId,
      resolution: resolution || '320x192',
      fps: 2,
      mode: mode || 'aead_dave',
      gameTitle: gameTitle || 'VALORANT',
      gameId: gameId || '700136079562375258',
    };

    const result = await streamService.startStream({
      streamerToken,
      viewerToken,
      guildId,
      channelId,
      resolution: resolution || '320x192',
      fps: 2,
      mode: mode || 'aead_dave',
      gameTitle: gameTitle || 'VALORANT',
      gameId: gameId || '700136079562375258'
    });
    if (result?.success && req.webUser?.id) {
      const activeStreamState = {
        running: true,
        config: streamPersistConfig,
        updatedAt: new Date().toISOString(),
      };
      req.ctx._runtimePrefs = { ...(req.ctx._runtimePrefs || {}), activeStream: activeStreamState };
      await storage.updateUserRuntimePrefs(req.webUser.id, { activeStream: activeStreamState }).catch(() => {});
    }
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/stream/stop', async (req, res) => {
  const result = req.ctx.streamService.stopStream();
  if (req.webUser?.id) {
    const clearedState = { running: false, config: null, updatedAt: new Date().toISOString() };
    req.ctx._runtimePrefs = { ...(req.ctx._runtimePrefs || {}), activeStream: clearedState };
    await storage.updateUserRuntimePrefs(req.webUser.id, { activeStream: clearedState }).catch(() => {});
  }
  res.json(result);
});

// --- FRIENDS & RELATIONSHIPS ---

app.get('/api/friends', async (req, res) => {
  const { taskManager } = req.ctx;
  if (!taskManager.user.token) {
    return res.status(401).json({ success: false, message: 'Chưa gắn Discord Token.' });
  }
  const result = await discordClient.getRelationships(taskManager.user.token);
  res.json(result);
});

app.post('/api/friends/remove-batch', async (req, res) => {
  try {
    const { userIds, delayMs } = req.body;
    if (!Array.isArray(userIds) || userIds.length === 0) {
      return res.status(400).json({ success: false, message: 'Danh sách người dùng không hợp lệ.' });
    }
    const result = await req.ctx.taskManager.batchRemoveRelationships(userIds, delayMs);
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

// --- SERVERS & GUILDS ---

app.get('/api/servers', async (req, res) => {
  const { taskManager } = req.ctx;
  if (!taskManager.user.token) {
    return res.status(401).json({ success: false, message: 'Chưa gắn Discord Token.' });
  }
  const result = await discordClient.getGuilds(taskManager.user.token);
  res.json(result);
});

app.post('/api/servers/leave-batch', async (req, res) => {
  try {
    const { guildIds, delayMs } = req.body;
    if (!Array.isArray(guildIds) || guildIds.length === 0) {
      return res.status(400).json({ success: false, message: 'Danh sách Server không hợp lệ.' });
    }
    const result = await req.ctx.taskManager.batchLeaveGuilds(guildIds, delayMs);
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

// --- SECURITY & DEVICE SESSIONS ---

async function fetchSecurityResourceWithRelay(ctx, url, clientMethod, token, extractData = (d) => d) {
  const activeAccId = ctx.accountVault?.getActiveAccount()?.id || null;
  if (isCloudHosting() && activeAccId && ctx.questService?._canUseBrowserRelay()) {
    const relay = await ctx.questService._tryBrowserRelay({
      method: 'GET',
      url,
      accountId: activeAccId,
      label: `Security Audit (${url.split('/').pop()})`,
      timeoutMs: 9000,
    });
    if (relay.ok) {
      return { success: true, data: extractData(relay.response?.data), viaBrowserRelay: true };
    }
    if (relay.error?.response) {
      return {
        success: false,
        message: relay.error.response.data?.message || relay.error.message,
        status: relay.error.response.status,
      };
    }
  }
  return clientMethod(token);
}

app.get('/api/security/sessions', async (req, res) => {
  const { taskManager } = req.ctx;
  if (!taskManager.user.token) {
    return res.status(401).json({ success: false, message: 'Chưa gắn Discord Token.' });
  }
  const result = await fetchSecurityResourceWithRelay(
    req.ctx,
    'https://discord.com/api/v9/users/@me/sessions',
    discordClient.getAuthSessions.bind(discordClient),
    taskManager.user.token,
    (d) => d?.user_sessions || d || []
  );
  res.json(result);
});

app.get('/api/security/oauth', async (req, res) => {
  const { taskManager } = req.ctx;
  if (!taskManager.user.token) {
    return res.status(401).json({ success: false, message: 'Chưa gắn Discord Token.' });
  }
  const result = await fetchSecurityResourceWithRelay(
    req.ctx,
    'https://discord.com/api/v9/oauth2/tokens',
    discordClient.getOAuthTokens.bind(discordClient),
    taskManager.user.token,
    (d) => d || []
  );
  res.json(result);
});

app.post('/api/security/revoke-oauth', async (req, res) => {
  const { taskManager } = req.ctx;
  if (!taskManager.user.token) {
    return res.status(401).json({ success: false, message: 'Chưa gắn Discord Token.' });
  }
  const { tokenId } = req.body;
  const result = await discordClient.revokeOAuthToken(taskManager.user.token, tokenId);
  if (result.success) {
    taskManager.addLog(`🛡️ Đã hủy ủy quyền Bot/App OAuth ID: ${tokenId}`, 'SUCCESS');
  }
  res.json(result);
});

// --- DETECTABLES / GAMES ---

app.get('/api/games', (req, res) => {
  const { q, limit } = req.query;
  if (q) {
    const results = detectables.searchGames(q, limit ? parseInt(limit) : 40);
    return res.json({ success: true, games: results });
  }
  const presets = detectables.getPresets();
  res.json({ success: true, games: presets });
});

// --- DISCORD QUESTS (MULTI-ACCOUNT & SAFE PACING) ---

app.get('/api/quests', async (req, res) => {
  try {
    const accountId = req.query.accountId ? String(req.query.accountId).trim() : null;
    const result = await req.ctx.questService.fetchQuestsForAccount(accountId);
    if (result.status === 401) {
      req.ctx.taskManager.broadcastEvent('accounts_update', req.ctx.accountVault.getAccounts());
    }
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message, quests: [] });
  }
});

app.get('/api/quests/status', (req, res) => {
  try {
    const accountId = req.query.accountId ? String(req.query.accountId).trim() : null;
    res.json({
      success: true,
      ...req.ctx.questService.getOverviewStatus(accountId),
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/quests/start', async (req, res) => {
  try {
    const { accountId, questIds, questId, speedProfile, maxConcurrent, autoClaim } = req.body || {};
    const ids = Array.isArray(questIds) ? questIds : (questId ? [questId] : []);
    const result = await req.ctx.questService.startQuests(accountId || null, {
      questIds: ids,
      speedProfile: speedProfile || 'safe_human',
      maxConcurrent: parseInt(maxConcurrent, 10) || 3,
      autoClaim: Boolean(autoClaim),
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/quests/stop', (req, res) => {
  try {
    const { accountId, questId } = req.body || {};
    const result = req.ctx.questService.stopQuests(accountId || null, {
      questId: questId ? String(questId) : null,
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/quests/claim', async (req, res) => {
  try {
    const { accountId, questId } = req.body || {};
    const result = await req.ctx.questService.claimQuestReward(accountId || null, questId);
    if (result.status === 401) {
      req.ctx.taskManager.broadcastEvent('accounts_update', req.ctx.accountVault.getAccounts());
    }
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/quests/sync', async (req, res) => {
  try {
    const { accountId, rawInput, mode } = req.body || {};
    const result = await req.ctx.questService.syncQuestsForAccount(accountId || null, {
      rawInput,
      mode: mode || 'merge',
    });
    if (result.status === 401) {
      req.ctx.taskManager.broadcastEvent('accounts_update', req.ctx.accountVault.getAccounts());
    }
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/quests/sync/clear', async (req, res) => {
  try {
    const { accountId } = req.body || {};
    const result = await req.ctx.questService.clearSyncedQuests(accountId || null);
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/quests/region', async (req, res) => {
  try {
    const { accountId, regionMode, clearAllowlist } = req.body || {};
    if (clearAllowlist) {
      await req.ctx.questService.clearVnRegionFilter();
    } else if (regionMode) {
      await req.ctx.questService.setRegionMode(regionMode);
    }
    if (accountId) {
      const refreshed = await req.ctx.questService.fetchQuestsForAccount(accountId);
      return res.json(refreshed);
    }
    res.json({ success: true, regionConfig: req.ctx.questService.getRegionConfig() });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/quests/region/exclude', async (req, res) => {
  try {
    const { accountId, questId, exclude } = req.body || {};
    const updateRes = await req.ctx.questService.toggleExcludeQuestRegion(questId, exclude !== false);
    if (accountId) {
      const refreshed = await req.ctx.questService.fetchQuestsForAccount(accountId);
      return res.json({ ...refreshed, regionConfig: updateRes.regionConfig });
    }
    res.json(updateRes);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

function enforceSameOriginNoStore(req, res) {
  res.removeHeader('Access-Control-Allow-Origin');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Vary', 'Origin');

  const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    res.status(403).json({ success: false, message: 'Cross-origin request denied.' });
    return false;
  }

  const originHeader = String(req.headers.origin || '').trim();
  if (originHeader) {
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      const expectedHost = String(req.get('host') || '').trim().toLowerCase();
      if (!expectedHost || originHost !== expectedHost) {
        res.status(403).json({ success: false, message: 'Origin mismatch.' });
        return false;
      }
    } catch {
      res.status(403).json({ success: false, message: 'Invalid Origin header.' });
      return false;
    }
  }
  return true;
}

function extractCfClientCountry(req) {
  const raw = String(req.headers['cf-ipcountry'] || '').trim().toUpperCase();
  if (!raw || raw === 'XX' || raw === 'T1') {
    return { clientCountry: null, isVietnamIp: null };
  }
  return { clientCountry: raw, isVietnamIp: raw === 'VN' };
}

app.get('/api/quests/vn-probe-context', async (req, res) => {
  if (!enforceSameOriginNoStore(req, res)) return;
  try {
    const accountId = req.query.accountId ? String(req.query.accountId).trim() : null;
    const { clientCountry, isVietnamIp } = extractCfClientCountry(req);
    const ctxData = await req.ctx.questService.getBrowserProbeContext(accountId);
    res.json({
      success: true,
      clientCountry,
      isVietnamIp,
      ...ctxData,
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/quests/vn-direct-sync', async (req, res) => {
  if (!enforceSameOriginNoStore(req, res)) return;
  try {
    const { accountId, payload, syncSource } = req.body || {};
    const { clientCountry } = extractCfClientCountry(req);
    const result = await req.ctx.questService.ingestDirectVietnamPayload(
      accountId ? String(accountId).trim() : null,
      payload,
      {
        clientCountry: clientCountry || 'VN',
        syncSource: typeof syncSource === 'string' && syncSource ? syncSource : 'browser_vn_auto',
      }
    );
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/quests/relay-response', (req, res) => {
  if (!enforceSameOriginNoStore(req, res)) return;
  try {
    const { requestId, ok, status, data, headers, errorMessage } = req.body || {};
    const result = req.ctx.questService.submitRelayResult({
      requestId,
      ok,
      status,
      data,
      headers,
      errorMessage,
    });
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

// --- QUEST AUTOPILOT 24/7 & DISCORD WEBHOOK ALERTS ---

app.get('/api/quests/autopilot', (req, res) => {
  res.json({
    success: true,
    autopilot: req.ctx.questService.getAutopilotStatus(),
  });
});

app.post('/api/quests/autopilot', async (req, res) => {
  if (!enforceSameOriginNoStore(req, res)) return;
  try {
    const result = await req.ctx.questService.configureAutopilot(req.body || {});
    req.ctx._runtimePrefs = {
      ...(req.ctx._runtimePrefs || {}),
      questAutopilot: result.autopilot,
    };
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/quests/autopilot/scan', async (req, res) => {
  if (!enforceSameOriginNoStore(req, res)) return;
  try {
    const result = await req.ctx.questService.runAutopilotCycle({ force: true });
    res.json({
      success: true,
      ...result,
      autopilot: req.ctx.questService.getAutopilotStatus(),
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.get('/api/notifications/config', (req, res) => {
  res.json({
    success: true,
    config: req.ctx.webhookService.getSafeConfig(),
  });
});

app.post('/api/notifications/config', async (req, res) => {
  if (!enforceSameOriginNoStore(req, res)) return;
  try {
    const config = await req.ctx.webhookService.updateConfig(req.body || {});
    res.json({ success: true, config });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/notifications/test', async (req, res) => {
  if (!enforceSameOriginNoStore(req, res)) return;
  try {
    await req.ctx.webhookService.sendTest();
    res.json({ success: true, message: 'Đã gửi tin nhắn test thành công đến Discord Webhook!' });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

// --- GAME DIVERSITY BOOSTER ---

app.post('/api/diversity/start', async (req, res) => {
  try {
    const { targetCount, delayMs, jitterMs } = req.body;
    const result = await req.ctx.taskManager.startDiversity({
      targetCount: parseInt(targetCount) || 100,
      delayMs: parseInt(delayMs) || 1200,
      jitterMs: parseInt(jitterMs) || 500
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/diversity/pause', (req, res) => {
  req.ctx.taskManager.pauseDiversity();
  res.json({ success: true });
});

app.post('/api/diversity/resume', (req, res) => {
  req.ctx.taskManager.resumeDiversity();
  res.json({ success: true });
});

app.post('/api/diversity/stop', (req, res) => {
  req.ctx.taskManager.stopDiversity();
  res.json({ success: true });
});

app.post('/api/diversity/turbo-inject', async (req, res) => {
  try {
    const { targetCount } = req.body;
    const result = await req.ctx.taskManager.turboInjectDiversity({
      targetCount: parseInt(targetCount) || 100
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

// --- PLAYTIME HOURS BOOSTER ---

app.get('/api/playtime/multi-games', (req, res) => {
  const count = Math.min(Math.max(parseInt(req.query.count) || 30, 2), 40);
  const games = req.ctx.taskManager.getMultiGameList(count);
  res.json({ success: true, games, count: games.length });
});

app.post('/api/playtime/start', async (req, res) => {
  try {
    const { mode, gameCount, gameId, gameName, executable, intervalSec, targetHours, speedMultiplier, autoHourlyInject, autoInjectHours } = req.body;
    const result = await req.ctx.taskManager.startPlaytime({
      mode,
      gameCount,
      gameId,
      gameName,
      executable,
      intervalSec,
      targetHours,
      speedMultiplier,
      autoHourlyInject,
      autoInjectHours
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/playtime/auto-inject-settings', (req, res) => {
  const { enabled, hours } = req.body;
  const result = req.ctx.taskManager.updateAutoInjectSettings({ enabled, hours });
  res.json(result);
});

app.post('/api/playtime/turbo-inject', async (req, res) => {
  try {
    const { mode, gameCount, gameId, gameName, executable, hoursToAdd } = req.body;
    const result = await req.ctx.taskManager.turboInjectPlaytime({
      mode,
      gameCount,
      gameId,
      gameName,
      executable,
      hoursToAdd
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.post('/api/playtime/stop', (req, res) => {
  req.ctx.taskManager.stopPlaytime();
  res.json({ success: true });
});

// --- LOGS ---

app.post('/api/logs/clear', (req, res) => {
  req.ctx.taskManager.clearLogs();
  res.json({ success: true });
});

// --- STEAM 24/7 PLAYTIME BOOSTER API (PER WEB USER) ---

app.get('/api/steam/status', (req, res) => {
  res.json(req.ctx.steamBooster.getStatus());
});

app.post('/api/steam/guard', (req, res) => {
  const { code } = req.body;
  res.json(req.ctx.steamBooster.submitGuardCode(code));
});

app.post('/api/steam/reconnect', (req, res) => {
  res.json(req.ctx.steamBooster.reconnect());
});

app.post('/api/steam/config', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ success: false, message: 'Vui lòng cung cấp cả tài khoản và mật khẩu Steam.' });
  }
  req.ctx.steamBooster.saveConfig(username, password);
  req.ctx.steamBooster.attemptLogin();
  res.json({ success: true, message: 'Đã lưu cấu hình tài khoản Steam vào tài khoản web và đang kết nối...' });
});

app.post('/api/steam/qr/start', async (req, res) => {
  try {
    const result = await req.ctx.steamBooster.startQrLogin();
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/steam/qr/status', (req, res) => {
  res.json(req.ctx.steamBooster.getQrStatus());
});

app.post('/api/steam/qr/cancel', (req, res) => {
  res.json(req.ctx.steamBooster.cancelQrLogin());
});

app.post('/api/steam/start', (req, res) => {
  res.json(req.ctx.steamBooster.startBot());
});

app.post('/api/steam/stop', (req, res) => {
  res.json(req.ctx.steamBooster.stopBot());
});

app.post('/api/steam/toggle', (req, res) => {
  res.json(req.ctx.steamBooster.toggleBot());
});

app.get('/api/steam/accounts', (req, res) => {
  res.json(req.ctx.steamBooster.getSavedAccounts());
});

app.post('/api/steam/accounts/switch', (req, res) => {
  res.json(req.ctx.steamBooster.switchAccount(req.body.id));
});

app.post('/api/steam/accounts/delete', (req, res) => {
  res.json(req.ctx.steamBooster.deleteSavedAccount(req.body.id));
});

// --- ADMIN PANEL ENDPOINTS (/api/admin/*) ---

app.get('/api/admin/overview', requireAdmin, async (req, res) => {
  try {
    const config = await storage.getConfig();
    const users = await storage.listUsers();
    const userDtos = users.map(u => {
      const ctx = contextManager.getExistingContext(u.id);
      return {
        ...authService.sanitizeUser(u),
        isPlayingAfk: ctx ? ctx.taskManager?.playtimeTask?.status === 'running' : false,
        isStreaming: ctx ? Boolean(ctx.streamService?.status?.running) : false
      };
    });

    res.json({
      success: true,
      storageMode: storage.mode,
      pgError: storage.pgError || null,
      config,
      runtimeStats: contextManager.getStats(),
      users: userDtos
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/admin/config', requireAdmin, async (req, res) => {
  try {
    const { allowRegistration, requireInviteCode, inviteCode } = req.body;
    const updated = await storage.updateConfig({
      ...(allowRegistration !== undefined ? { allowRegistration: Boolean(allowRegistration) } : {}),
      ...(requireInviteCode !== undefined ? { requireInviteCode: Boolean(requireInviteCode) } : {}),
      ...(inviteCode !== undefined ? { inviteCode: String(inviteCode).trim() } : {})
    });
    res.json({ success: true, config: updated });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/admin/users', requireAdmin, async (req, res) => {
  try {
    const { username, password, displayName, role } = req.body;
    const cleanUsername = String(username || '').trim().toLowerCase();
    if (!/^[a-z0-9_.-]{3,32}$/.test(cleanUsername)) {
      return res.status(400).json({ success: false, message: 'Username phải dài 3-32 ký tự (chữ thường, số, ., _, -).' });
    }
    if (!password || String(password).length < 6) {
      return res.status(400).json({ success: false, message: 'Mật khẩu phải từ 6 ký tự trở lên.' });
    }
    const existing = await storage.getUserByUsername(cleanUsername);
    if (existing) {
      return res.status(400).json({ success: false, message: `Tài khoản "${cleanUsername}" đã tồn tại.` });
    }
    const created = await storage.createUser({
      username: cleanUsername,
      displayName: (displayName || cleanUsername).trim(),
      passwordHash: authService.hashPassword(password),
      role: role === 'admin' ? 'admin' : 'user'
    });
    res.json({ success: true, user: authService.sanitizeUser(created) });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

app.patch('/api/admin/users/:id', requireAdmin, async (req, res) => {
  try {
    const targetId = req.params.id;
    const target = await storage.getUserById(targetId);
    if (!target) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy người dùng.' });
    }

    const { disabled, role, newPassword, displayName } = req.body;
    if (targetId === req.webUser.id && (disabled === true || (role && role !== 'admin'))) {
      return res.status(400).json({ success: false, message: 'Không thể tự khóa hoặc hạ quyền chính tài khoản Admin đang đăng nhập!' });
    }

    const updates = {};
    if (disabled !== undefined) updates.disabled = Boolean(disabled);
    if (role === 'admin' || role === 'user') updates.role = role;
    if (displayName !== undefined) updates.displayName = String(displayName).trim();
    if (newPassword) {
      if (String(newPassword).length < 6) {
        return res.status(400).json({ success: false, message: 'Mật khẩu mới phải từ 6 ký tự.' });
      }
      updates.passwordHash = authService.hashPassword(newPassword);
      updates.tokenVersion = (target.tokenVersion || 1) + 1;
    } else if (disabled === true) {
      updates.tokenVersion = (target.tokenVersion || 1) + 1;
    }

    const updated = await storage.updateUser(targetId, updates);
    if (updated.disabled) {
      contextManager.destroyContext(targetId);
    }

    res.json({ success: true, user: authService.sanitizeUser(updated) });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.delete('/api/admin/users/:id', requireAdmin, async (req, res) => {
  try {
    const targetId = req.params.id;
    if (targetId === req.webUser.id) {
      return res.status(400).json({ success: false, message: 'Không thể tự xóa tài khoản Admin của chính mình!' });
    }
    contextManager.destroyContext(targetId);
    await storage.deleteUser(targetId);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/admin/backup', requireAdmin, async (req, res) => {
  try {
    const backup = await storage.exportBackup();
    const dateStr = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Disposition', `attachment; filename="mission-control-backup-${dateStr}.json"`);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(JSON.stringify(backup, null, 2));
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/admin/restore', requireAdmin, async (req, res) => {
  try {
    const result = await storage.importBackup(req.body);
    // Reload active contexts after restore
    for (const user of await storage.listUsers()) {
      contextManager.destroyContext(user.id);
    }
    await contextManager.restoreBackgroundContextsOnBoot();
    res.json({
      success: true,
      message: `Đã khôi phục thành công ${result.importedCount} tài khoản web và kho Token!`,
      ...result
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// --- SERVER STARTUP ---

async function start() {
  console.log('--- KHỞI ĐỘNG SAMURAI // DISCORD MISSION CONTROL SUITE v6.0 (MULTI-USER) ---');
  await storage.init();
  await authService.bootstrapAdminFromEnv();
  await detectables.init();
  await contextManager.restoreBackgroundContextsOnBoot();

  app.listen(PORT, () => {
    console.log(`\n================================================================`);
    console.log(`[SAMURAI SUITE v6.0 CYBERPUNK] Multi-User Dashboard: http://localhost:${PORT}`);
    console.log(`[STORAGE ENGINE] Mode: ${storage.mode.toUpperCase()}`);
    console.log(`================================================================\n`);
  });
}

if (require.main === module) {
  start();
}

module.exports = {
  app,
  enforceSameOriginNoStore,
  extractCfClientCountry,
};
