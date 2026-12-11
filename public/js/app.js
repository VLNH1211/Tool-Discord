// SAMURAI // Discord Mission Control Suite v6.0 - Multi-User Frontend Application Logic

class App {
  constructor() {
    this.webUser = null;
    this.webAuthConfig = null;
    this.storageMode = 'file';
    this.user = null;
    this.hasDiscordToken = false;
    this.accounts = [];
    this.autoScroll = true;
    this.activeLogFilter = 'ALL';
    this.notificationsConfig = null;
    this.questAutopilot = null;
    this.diversityTarget = 100;
    this.selectedPlaytimeGame = {
      id: '1402418586244612216',
      name: 'Warframe',
      executable: 'warframe.x64.exe'
    };
    this.playtimeMode = 'multi'; // 'multi' (30 games) | 'single'
    this.multiGamesList = [];
    this.friendsList = [];
    this.currentFriendFilter = '1'; // 1: Friends, 4: Outgoing, 3: Incoming, 2: Blocked
    this.serversList = [];
    this.logs = [];
    this.eventSource = null;
    this.searchTimeout = null;
    this.questFilter = 'uncompleted';
    this.selectedQuestAccountId = null;
    this.cachedQuests = [];
    this.questCounts = { uncompleted: 0, claimable: 0, claimed: 0, expired: 0, total: 0 };
    this.selectedQuestIds = new Set();
    this.questOverview = null;
    this.questRunnersByAccount = new Map();
    this._questRefreshDebounce = null;
    this._questLoadSeq = 0;
    this._lastVnProbeByAccount = new Map();
    this._questRelayContextCache = new Map();
    this._tabRelayNonce = Math.random().toString(36).slice(2) + '_' + Date.now();
    this.lastVnProbeState = null;
    this.questRegionConfig = { regionMode: 'vn_only', hasVnAllowlist: false, vnAllowedCount: 0, vnBlockedCount: 0 };
    this.isCloudHost = !['localhost', '127.0.0.1'].includes(window.location.hostname);
    this.desktopSuperPropertiesB64 = null;
    this.steamPollInterval = null;
    this.dashboardInitialized = false;

    this.init();
  }

  hasActiveDiscord() {
    return Boolean(this.hasDiscordToken || this.user);
  }

  async init() {
    this.initCyberFx();
    this.setupWebAuthListeners();
    this.setupEventListeners();
    this.setupSteamListeners();
    this.setupAdminListeners();

    const authenticated = await this.checkWebSession();
    if (!authenticated) {
      await this.loadWebAuthConfig();
    }
  }

  initCyberFx() {
    try {
      const saved = localStorage.getItem('cyberpunkFxMode') || 'max';
      const isLite = saved === 'lite';
      document.body.classList.toggle('cp-fx-lite', isLite);
      const label = document.getElementById('cyberFxLabel');
      if (label) label.textContent = isLite ? 'FX: LITE' : 'FX: MAX';
    } catch (_) {}
  }

  toggleCyberFx() {
    const isLite = document.body.classList.toggle('cp-fx-lite');
    try {
      localStorage.setItem('cyberpunkFxMode', isLite ? 'lite' : 'max');
    } catch (_) {}
    const label = document.getElementById('cyberFxLabel');
    if (label) label.textContent = isLite ? 'FX: LITE' : 'FX: MAX';
    this.showToast(
      isLite ? 'Đã bật chế độ HUD LITE (Giảm hiệu ứng quét, siêu mượt).' : 'Đã bật chế độ HUD MAX (Full Cyberpunk Scanlines & Glow).',
      'info'
    );
  }

  // --- WEB AUTHENTICATION GATE ---
  async checkWebSession() {
    try {
      const res = await fetch('/api/auth/web/me');
      if (res.ok) {
        const data = await res.json();
        if (data.success && data.webUser) {
          this.enterDashboard(data.webUser, data.storageMode);
          return true;
        }
      }
    } catch (e) {
      console.warn('Web session check error:', e);
    }
    this.showAuthGate();
    return false;
  }

  async loadWebAuthConfig() {
    const loadingEl = document.getElementById('authLoadingState');
    const loginForm = document.getElementById('formWebLogin');
    const regForm = document.getElementById('formWebRegister');
    const setupBanner = document.getElementById('firstAdminSetupBanner');
    const regDisabledNotice = document.getElementById('regDisabledNotice');
    const regFields = document.getElementById('regFieldsContainer');
    const inviteBox = document.getElementById('regInviteCodeBox');
    const storageBadge = document.getElementById('authStorageBadge');

    try {
      const res = await fetch('/api/auth/web/config');
      const cfg = await res.json();
      this.webAuthConfig = cfg;
      if (typeof cfg.isCloudHost === 'boolean') this.isCloudHost = cfg.isCloudHost;
      if (cfg.superPropertiesB64) this.desktopSuperPropertiesB64 = cfg.superPropertiesB64;

      if (loadingEl) loadingEl.classList.add('hidden');

      if (storageBadge) {
        if (cfg.storageMode === 'postgres') {
          storageBadge.innerHTML = `<span class="w-2 h-2 bg-[#05ffa1]"></span><span class="text-[#05ffa1]">PostgreSQL Cloud Sync (Bền vững 100%)</span>`;
        } else {
          storageBadge.innerHTML = `<span class="w-2 h-2 bg-[#ffae00]"></span><span class="text-[#ffae00]">Local JSON Vault (Cục bộ / Backup JSON)</span>`;
        }
      }

      if (!cfg.initialized) {
        // First time setup: default to Register tab as Admin
        if (setupBanner) setupBanner.classList.remove('hidden');
        this.switchWebAuthTab('register');
        if (regDisabledNotice) regDisabledNotice.classList.add('hidden');
        if (regFields) regFields.classList.remove('hidden');
        if (inviteBox) inviteBox.classList.add('hidden');
      } else {
        if (setupBanner) setupBanner.classList.add('hidden');
        this.switchWebAuthTab('login');
        if (cfg.allowRegistration === false) {
          if (regDisabledNotice) regDisabledNotice.classList.remove('hidden');
          if (regFields) regFields.classList.add('hidden');
        } else {
          if (regDisabledNotice) regDisabledNotice.classList.add('hidden');
          if (regFields) regFields.classList.remove('hidden');
          if (inviteBox) {
            if (cfg.requireInviteCode) inviteBox.classList.remove('hidden');
            else inviteBox.classList.add('hidden');
          }
        }
      }
    } catch (e) {
      if (loadingEl) loadingEl.classList.add('hidden');
      if (loginForm) loginForm.classList.remove('hidden');
      if (regForm) regForm.classList.add('hidden');
    }
  }

  switchWebAuthTab(tab) {
    const btnLogin = document.getElementById('tabBtnWebLogin');
    const btnReg = document.getElementById('tabBtnWebRegister');
    const loginForm = document.getElementById('formWebLogin');
    const regForm = document.getElementById('formWebRegister');

    if (tab === 'register') {
      if (btnLogin) btnLogin.className = 'py-2.5 text-xs font-bold uppercase tracking-wider transition-all text-[#94a3b8] hover:text-[#8fb5d9] cp-chamfer-sm cursor-pointer';
      if (btnReg) btnReg.className = 'py-2.5 text-xs font-bold uppercase tracking-wider transition-all cp-btn-yellow cp-chamfer-sm cursor-pointer';
      if (loginForm) loginForm.classList.add('hidden');
      if (regForm) regForm.classList.remove('hidden');
      setTimeout(() => document.getElementById('regUsername')?.focus(), 50);
    } else {
      if (btnLogin) btnLogin.className = 'py-2.5 text-xs font-bold uppercase tracking-wider transition-all cp-btn-yellow cp-chamfer-sm cursor-pointer';
      if (btnReg) btnReg.className = 'py-2.5 text-xs font-bold uppercase tracking-wider transition-all text-[#94a3b8] hover:text-[#8fb5d9] cp-chamfer-sm cursor-pointer';
      if (loginForm) loginForm.classList.remove('hidden');
      if (regForm) regForm.classList.add('hidden');
      setTimeout(() => document.getElementById('loginUsername')?.focus(), 50);
    }
  }

  showAuthGate() {
    document.getElementById('webAuthScreen')?.classList.remove('hidden');
    document.getElementById('appHeader')?.classList.add('hidden');
    document.getElementById('appMain')?.classList.add('hidden');
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    this._questRelayContextCache.clear();
    if (this.steamPollInterval) {
      clearInterval(this.steamPollInterval);
      this.steamPollInterval = null;
    }
  }

  enterDashboard(webUser, storageMode = 'file') {
    this.webUser = webUser;
    this.storageMode = storageMode || 'file';

    document.getElementById('webAuthScreen')?.classList.add('hidden');
    document.getElementById('appHeader')?.classList.remove('hidden');
    document.getElementById('appMain')?.classList.remove('hidden');

    this.renderWebUserBadge();
    this.updateOnboardingBanner();

    if (!this.dashboardInitialized) {
      this.dashboardInitialized = true;
      this.loadPresets();
      this.loadMultiGames();
    }

    this.initSSE();
    this.fetchInitialStatus();
    this.loadSteamStatus();
    this.loadNotificationsConfig();
    this.loadQuestAutopilot();

    if (this.steamPollInterval) clearInterval(this.steamPollInterval);
    this.steamPollInterval = setInterval(() => this.loadSteamStatus(), 15000);
  }

  renderWebUserBadge() {
    if (!this.webUser) return;
    const nameEl = document.getElementById('webUserDisplayName');
    const roleEl = document.getElementById('webUserRoleBadge');
    const adminNavBtn = document.getElementById('navBtnAdminTab');
    const mobileAdminBtn = document.getElementById('mobileNavBtnAdminTab');
    const storageEl = document.getElementById('sidebarStorageModeText');

    if (nameEl) nameEl.textContent = this.webUser.displayName || this.webUser.username;
    if (roleEl) {
      if (this.webUser.role === 'admin') {
        roleEl.textContent = 'ADMIN';
        roleEl.className = 'text-[9px] font-mono px-1.5 py-0.5 bg-[#ff2e63]/20 text-[#ff5c8d] border border-[#ff2e63]/45 font-bold';
      } else {
        roleEl.textContent = 'USER';
        roleEl.className = 'text-[9px] font-mono px-1.5 py-0.5 bg-[#8fb5d9]/15 text-[#8fb5d9] border border-[#8fb5d9]/40 font-bold';
      }
    }
    const isAdmin = this.webUser.role === 'admin';
    if (adminNavBtn) adminNavBtn.classList.toggle('hidden', !isAdmin);
    if (mobileAdminBtn) mobileAdminBtn.classList.toggle('hidden', !isAdmin);
    if (storageEl) {
      storageEl.textContent = this.storageMode === 'postgres' ? 'PostgreSQL DB' : 'JSON Vault';
      storageEl.className = this.storageMode === 'postgres' ? 'text-[#05ffa1] font-mono font-bold' : 'text-[#ff5c6c] font-mono font-bold';
    }
  }

  updateOnboardingBanner() {
    const banner = document.getElementById('noDiscordTokenBanner');
    const unameEl = document.getElementById('onboardingWebUsername');
    if (!banner || !this.webUser) return;

    if (unameEl) unameEl.textContent = this.webUser.username;

    if (!this.hasDiscordToken && (!this.accounts || this.accounts.length === 0)) {
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }
  }

  setupWebAuthListeners() {
    document.getElementById('tabBtnWebLogin')?.addEventListener('click', () => this.switchWebAuthTab('login'));
    document.getElementById('tabBtnWebRegister')?.addEventListener('click', () => this.switchWebAuthTab('register'));

    document.querySelectorAll('.btn-toggle-pass').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = document.getElementById(btn.dataset.togglePass);
        if (!target) return;
        target.type = target.type === 'password' ? 'text' : 'password';
        btn.textContent = target.type === 'password' ? 'Hiện' : 'Ẩn';
      });
    });

    document.getElementById('formWebLogin')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('loginUsername')?.value.trim();
      const password = document.getElementById('loginPassword')?.value || '';
      const alertEl = document.getElementById('webLoginAlert');
      const btn = document.getElementById('btnWebLoginSubmit');

      if (alertEl) alertEl.classList.add('hidden');
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Đang xác thực...';
      }

      try {
        const res = await fetch('/api/auth/web/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password })
        });
        const data = await res.json();
        if (data.success) {
          this.accounts = data.accounts || [];
          this.hasDiscordToken = (this.accounts || []).some(a => a.isActive && a.hasToken);
          this.enterDashboard(data.webUser, data.storageMode);
          this.showToast(`Chào mừng trở lại, ${data.webUser.displayName || data.webUser.username}!`, 'success');
        } else if (alertEl) {
          alertEl.className = 'cp-chamfer-sm text-xs p-3 border font-mono bg-[#ff2e63]/12 border-[#ff2e63]/45 text-[#ff84ab] block';
          alertEl.textContent = `❌ ${data.message || 'Đăng nhập thất bại.'}`;
        }
      } catch (err) {
        if (alertEl) {
          alertEl.className = 'cp-chamfer-sm text-xs p-3 border font-mono bg-[#ff2e63]/12 border-[#ff2e63]/45 text-[#ff84ab] block';
          alertEl.textContent = `❌ Lỗi kết nối: ${err.message}`;
        }
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = 'Đăng Nhập Vào Bảng Điều Khiển';
        }
      }
    });

    document.getElementById('formWebRegister')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('regUsername')?.value.trim();
      const displayName = document.getElementById('regDisplayName')?.value.trim();
      const password = document.getElementById('regPassword')?.value || '';
      const confirm = document.getElementById('regPasswordConfirm')?.value || '';
      const inviteCode = document.getElementById('regInviteCode')?.value.trim() || '';
      const alertEl = document.getElementById('webRegisterAlert');
      const btn = document.getElementById('btnWebRegisterSubmit');

      if (alertEl) alertEl.classList.add('hidden');
      if (password !== confirm) {
        if (alertEl) {
          alertEl.className = 'cp-chamfer-sm text-xs p-3 border font-mono bg-[#ff2e63]/12 border-[#ff2e63]/45 text-[#ff84ab] block';
          alertEl.textContent = '❌ Mật khẩu nhập lại không khớp!';
        }
        return;
      }

      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Đang tạo tài khoản...';
      }

      try {
        const res = await fetch('/api/auth/web/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, displayName, password, inviteCode })
        });
        const data = await res.json();
        if (data.success) {
          this.accounts = data.accounts || [];
          this.hasDiscordToken = (this.accounts || []).some(a => a.isActive && a.hasToken);
          this.enterDashboard(data.webUser, data.storageMode);
          this.showToast(
            data.isFirstAdmin
              ? `👑 Đã khởi tạo Admin "${data.webUser.username}" thành công!`
              : `✅ Đăng ký thành công! Hãy dán Token Discord của bạn để lưu vào tài khoản.`,
            'success'
          );
        } else if (alertEl) {
          alertEl.className = 'cp-chamfer-sm text-xs p-3 border font-mono bg-[#ff2e63]/12 border-[#ff2e63]/45 text-[#ff84ab] block';
          alertEl.textContent = `❌ ${data.message || 'Đăng ký thất bại.'}`;
        }
      } catch (err) {
        if (alertEl) {
          alertEl.className = 'cp-chamfer-sm text-xs p-3 border font-mono bg-[#ff2e63]/12 border-[#ff2e63]/45 text-[#ff84ab] block';
          alertEl.textContent = `❌ Lỗi kết nối: ${err.message}`;
        }
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = 'Tạo Tài Khoản & Đăng Nhập Ngay';
        }
      }
    });

    document.getElementById('btnWebLogout')?.addEventListener('click', () => this.logoutWeb());

    // Quick Onboarding Token Banner Save
    document.getElementById('btnQuickSaveDiscordToken')?.addEventListener('click', async () => {
      const token = document.getElementById('quickBannerToken')?.value.trim();
      const label = document.getElementById('quickBannerLabel')?.value.trim() || 'Tài khoản chính';
      if (!token) {
        this.showToast('Vui lòng dán mã Discord User Token trước!', 'warn');
        document.getElementById('quickBannerToken')?.focus();
        return;
      }
      await this.login(token, true, label);
      const qInput = document.getElementById('quickBannerToken');
      if (qInput) qInput.value = '';
    });

    // Change Password Modal
    const cpModal = document.getElementById('changePasswordModal');
    document.getElementById('btnOpenChangePass')?.addEventListener('click', () => {
      cpModal?.classList.remove('hidden');
      document.getElementById('changePassAlert')?.classList.add('hidden');
      document.getElementById('inputCurWebPass').value = '';
      document.getElementById('inputNewWebPass').value = '';
    });
    const closeCp = () => cpModal?.classList.add('hidden');
    document.getElementById('btnCloseChangePassModal')?.addEventListener('click', closeCp);
    document.getElementById('btnCancelChangePass')?.addEventListener('click', closeCp);
    document.getElementById('btnSubmitChangePass')?.addEventListener('click', async () => {
      const currentPassword = document.getElementById('inputCurWebPass')?.value || '';
      const newPassword = document.getElementById('inputNewWebPass')?.value || '';
      const alertBox = document.getElementById('changePassAlert');
      try {
        const res = await fetch('/api/auth/web/change-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ currentPassword, newPassword })
        });
        const data = await res.json();
        if (data.success) {
          this.showToast('✅ Đã đổi mật khẩu Web thành công!', 'success');
          closeCp();
        } else if (alertBox) {
          alertBox.className = 'cp-chamfer-sm text-xs p-3 border font-mono bg-[#ff2e63]/12 border-[#ff2e63]/45 text-[#ff84ab] block';
          alertBox.textContent = `❌ ${data.message}`;
        }
      } catch (err) {
        if (alertBox) {
          alertBox.className = 'cp-chamfer-sm text-xs p-3 border font-mono bg-[#ff2e63]/12 border-[#ff2e63]/45 text-[#ff84ab] block';
          alertBox.textContent = `❌ Lỗi: ${err.message}`;
        }
      }
    });
  }

  async logoutWeb() {
    try {
      await fetch('/api/auth/web/logout', { method: 'POST' });
    } catch (e) {}
    this.webUser = null;
    this.user = null;
    this.hasDiscordToken = false;
    this.accounts = [];
    this.logs = [];
    const term = document.getElementById('terminalOutput');
    if (term) term.innerHTML = '';
    this.showAuthGate();
    await this.loadWebAuthConfig();
    this.showToast('Đã đăng xuất khỏi tài khoản Web (Các tiến trình 24/7 vẫn tiếp tục chạy trên Server).', 'info');
  }

  // --- SSE CONNECTION ---
  initSSE() {
    if (this.eventSource) {
      this.eventSource.close();
    }

    const badge = document.getElementById('sseStatusBadge');
    const badgeText = document.getElementById('sseStatusText');

    this.eventSource = new EventSource('/api/events');

    this.eventSource.onopen = () => {
      if (badge) badge.className = 'hidden sm:flex items-center space-x-2 text-[11px] bg-[#0b0c10] px-3 py-1.5 border border-[#05ffa1]/35 cp-chamfer-sm whitespace-nowrap';
      if (badgeText) {
        badgeText.className = 'text-[#05ffa1] font-mono';
        badgeText.textContent = 'Đã kết nối SSE';
      }
    };

    this.eventSource.onerror = () => {
      if (badge) badge.className = 'hidden sm:flex items-center space-x-2 text-[11px] bg-[#0b0c10] px-3 py-1.5 border border-[#ff2e63]/50 cp-chamfer-sm whitespace-nowrap';
      if (badgeText) {
        badgeText.className = 'text-[#ff5c8d] font-mono';
        badgeText.textContent = 'Mất kết nối - Đang kết nối lại...';
      }
    };

    this.eventSource.addEventListener('init', (e) => {
      const data = JSON.parse(e.data);
      if (data.user) {
        this.user = data.user;
        this.hasDiscordToken = true;
      }
      this.renderUserProfile(data.user || null);
      if (data.diversity) this.updateDiversityUI(data.diversity);
      if (data.playtime) this.updatePlaytimeUI(data.playtime);
      if (data.questsOverview) this.handleQuestUpdate({ overview: data.questsOverview });
      if (data.purge) this.updatePurgeUI(data.purge);
      if (data.stream) this.updateStreamUI(data.stream);
      if (data.autoResponder) this.updateAutoResponderUI(data.autoResponder);
      if (data.accounts) {
        this.accounts = data.accounts || [];
        this.renderAccountsVault();
      }
      if (data.logs) {
        const container = document.getElementById('terminalOutput');
        if (container) container.innerHTML = '';
        this.logs = [];
        data.logs.forEach(log => this.appendLog(log, false));
        this.scrollToBottom();
      }
      this.updateOnboardingBanner();
    });

    this.eventSource.addEventListener('log', (e) => {
      const log = JSON.parse(e.data);
      this.appendLog(log, true);
    });

    this.eventSource.addEventListener('logs_cleared', () => {
      document.getElementById('terminalOutput').innerHTML = '';
      this.logs = [];
      this.updateLogCount();
    });

    this.eventSource.addEventListener('diversity_status', (e) => {
      this.updateDiversityUI(JSON.parse(e.data));
    });

    this.eventSource.addEventListener('playtime_status', (e) => {
      this.updatePlaytimeUI(JSON.parse(e.data));
    });

    this.eventSource.addEventListener('quest_update', (e) => {
      this.handleQuestUpdate(JSON.parse(e.data));
    });

    this.eventSource.addEventListener('quest_relay_request', (e) => {
      this.handleQuestRelayRequest(JSON.parse(e.data));
    });

    this.eventSource.addEventListener('purge_status', (e) => {
      this.updatePurgeUI(JSON.parse(e.data));
    });

    this.eventSource.addEventListener('stream_update', (e) => {
      this.updateStreamUI(JSON.parse(e.data));
    });

    this.eventSource.addEventListener('accounts_update', (e) => {
      this._questRelayContextCache.clear();
      this.accounts = JSON.parse(e.data);
      this.renderAccountsVault();
      this.updateOnboardingBanner();
    });

    this.eventSource.addEventListener('user_update', (e) => {
      const data = JSON.parse(e.data);
      this.user = data.user || null;
      this.hasDiscordToken = Boolean(data.user);
      this.renderUserProfile(data.user);
      this.updateOnboardingBanner();
    });
  }

  async fetchInitialStatus() {
    try {
      const res = await fetch('/api/status');
      if (res.status === 401) {
        this.showAuthGate();
        await this.loadWebAuthConfig();
        return;
      }
      const data = await res.json();
      if (typeof data.isCloudHost === 'boolean') this.isCloudHost = data.isCloudHost;
      if (data.superPropertiesB64) this.desktopSuperPropertiesB64 = data.superPropertiesB64;
      if (data.webUser) {
        this.webUser = data.webUser;
        this.storageMode = data.storageMode || this.storageMode;
        this.renderWebUserBadge();
      }
      this.user = data.user || null;
      this.hasDiscordToken = Boolean(data.hasToken || data.user);
      this.renderUserProfile(data.user || null);
      if (data.diversity) this.updateDiversityUI(data.diversity);
      if (data.playtime) this.updatePlaytimeUI(data.playtime);
      if (data.questsOverview) this.handleQuestUpdate({ overview: data.questsOverview });
      if (data.purge) this.updatePurgeUI(data.purge);
      if (data.stream) this.updateStreamUI(data.stream);
      if (data.autoResponder) this.updateAutoResponderUI(data.autoResponder);
      if (data.accounts) {
        this.accounts = data.accounts || [];
        this.renderAccountsVault();
      }
      this.updateOnboardingBanner();
    } catch (e) {
      console.warn('Status fetch error:', e);
    }
  }

  async verifyTokenInBrowser(cleanToken, superPropsB64 = null) {
    try {
      const discordHeaders = {
        Authorization: cleanToken,
        'X-Discord-Locale': 'vi',
        ...(superPropsB64 ? { 'X-Super-Properties': superPropsB64 } : {})
      };
      const dRes = await fetch('https://discord.com/api/v9/users/@me?with_analytics_token=true', {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        headers: discordHeaders
      });
      if (dRes.status === 401) {
        return { ok: false, status: 401, message: 'Token không hợp lệ hoặc đã hết hạn (Mã 401).' };
      }
      if (dRes.ok) {
        const profile = await dRes.json();
        if (profile?.id) {
          return { ok: true, profile };
        }
        return { ok: false, status: dRes.status, message: 'Dữ liệu hồ sơ Discord không hợp lệ.' };
      }
      let errJson = {};
      try { errJson = await dRes.json(); } catch {}
      return {
        ok: false,
        status: dRes.status,
        message: errJson.message || `Discord HTTP ${dRes.status}`
      };
    } catch (browserErr) {
      return {
        ok: false,
        networkError: true,
        message: browserErr.message
      };
    }
  }

  // --- DISCORD TOKEN AUTHENTICATION & MULTI-ACCOUNT (SAVED IN SERVER USER ACCOUNT) ---
  async login(token, showToast = true, label = '') {
    const alertBox = document.getElementById('tokenModalAlert');
    const btnSubmit = document.getElementById('btnSubmitToken');
    let cleanToken = (token || '').trim().replace(/^['"]|['"]$/g, '').replace(/^(Authorization:|Bearer|Bot)\s+/i, '').trim();

    if (!cleanToken) {
      if (alertBox) {
        alertBox.className = 'cp-chamfer-sm text-xs p-3 border font-mono bg-[#ff2e63]/12 border-[#ff2e63]/45 text-[#ff84ab] block mb-2';
        alertBox.textContent = 'Vui lòng dán chuỗi User Token hợp lệ.';
      } else {
        this.showToast('Vui lòng dán chuỗi User Token hợp lệ.', 'error');
      }
      return;
    }

    if (btnSubmit) {
      btnSubmit.disabled = true;
      btnSubmit.innerHTML = `<span class="inline-block animate-spin mr-1">↻</span> Đang lưu vào tài khoản...`;
    }

    try {
      const submitLogin = async (browserProfile = null) => {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token: cleanToken,
            label: label || 'Tài khoản chính',
            ...(browserProfile ? { browserProfile } : {})
          })
        });
        const data = await res.json();
        return { res, data };
      };

      let res = null;
      let data = null;

      if (this.isCloudHost) {
        if (!this.desktopSuperPropertiesB64) {
          try {
            const cfgRes = await fetch('/api/auth/web/config', { cache: 'no-store' });
            const cfgData = await cfgRes.json();
            if (cfgData?.superPropertiesB64) {
              this.desktopSuperPropertiesB64 = cfgData.superPropertiesB64;
            }
          } catch {}
        }

        if (alertBox) {
          alertBox.className = 'cp-chamfer-sm text-xs p-3 border font-mono bg-[#8fb5d9]/12 border-[#8fb5d9]/45 text-[#c8fbff] block mb-2';
          alertBox.textContent = '🌐 Đang xác thực Token trực tiếp qua IP sạch của trình duyệt (bảo vệ chống Discord reset 401)...';
        }

        const browserCheck = await this.verifyTokenInBrowser(cleanToken, this.desktopSuperPropertiesB64);
        if (browserCheck.ok) {
          ({ res, data } = await submitLogin(browserCheck.profile));
        } else if (browserCheck.status === 401) {
          data = { success: false, status: 401, message: browserCheck.message };
        } else if (!browserCheck.networkError) {
          data = { success: false, status: browserCheck.status, message: browserCheck.message };
        } else {
          // Only fall back to server verify if browser network/CORS shield blocked discord.com
          ({ res, data } = await submitLogin(null));
        }
      } else {
        ({ res, data } = await submitLogin(null));

        // On local/non-cloud server 429, fall back to direct browser verify via CORS
        if (!data.success && (res.status === 429 || data.canBrowserVerify)) {
          if (alertBox) {
            alertBox.className = 'cp-chamfer-sm text-xs p-3 border font-mono bg-[#ffae00]/12 border-[#ffae00]/45 text-[#ffdf85] block mb-2';
            alertBox.textContent = '🌐 Server đang dính giới hạn 429 — đang tự xác thực trực tiếp qua IP trình duyệt...';
          }
          const browserCheck = await this.verifyTokenInBrowser(cleanToken, data.superPropertiesB64 || this.desktopSuperPropertiesB64);
          if (browserCheck.ok) {
            ({ res, data } = await submitLogin(browserCheck.profile));
          } else if (browserCheck.networkError) {
            data = {
              success: false,
              message: `Server dính 429 và trình duyệt chưa gọi trực tiếp được discord.com (${browserCheck.message}). Hãy thử tắt AdBlock/Shield hoặc đợi 1 phút.`
            };
          } else {
            data = { success: false, status: browserCheck.status, message: browserCheck.message };
          }
        }
      }

      if (data.requireWebAuth) {
        this.showAuthGate();
        return;
      }

      if (data.success) {
        this.user = data.profile;
        this.hasDiscordToken = true;
        this.renderUserProfile(data.profile);
        if (data.accounts) {
          this.accounts = data.accounts;
          this.renderAccountsVault();
        }
        this.updateOnboardingBanner();

        if (alertBox) {
          alertBox.className = 'cp-chamfer-sm text-xs p-3 border font-mono bg-[#05ffa1]/10 border-[#05ffa1]/45 text-[#05ffa1] block mb-2';
          alertBox.textContent = `✅ Đã lưu Discord @${data.profile.username} vào tài khoản web của bạn!`;
        }
        if (showToast) {
          this.showToast(`✅ Đã lưu Token Discord @${data.profile.username} vào tài khoản web!`, 'success');
        }

        setTimeout(() => {
          this.closeTokenModal();
        }, 500);
      } else {
        const errorMsg = data.message || 'Token không hợp lệ hoặc đã hết hạn (Mã 401).';
        if (alertBox) {
          alertBox.className = 'cp-chamfer-sm text-xs p-3 border font-mono bg-[#ff2e63]/12 border-[#ff2e63]/45 text-[#ff84ab] block mb-2';
          alertBox.textContent = `❌ Xác thực thất bại: ${errorMsg}`;
        } else if (showToast) {
          this.showToast(`Xác thực thất bại: ${errorMsg}`, 'error');
        }
      }
    } catch (err) {
      if (alertBox) {
        alertBox.className = 'cp-chamfer-sm text-xs p-3 border font-mono bg-[#ff2e63]/12 border-[#ff2e63]/45 text-[#ff84ab] block mb-2';
        alertBox.textContent = `❌ Lỗi kết nối: ${err.message}`;
      }
    } finally {
      if (btnSubmit) {
        btnSubmit.disabled = false;
        btnSubmit.innerHTML = `<span>💾 Lưu Vào Tài Khoản Web &amp; Kết Nối</span>`;
      }
    }
  }

  async logout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    this.user = null;
    this.hasDiscordToken = false;
    this.renderUserProfile(null);
    this.updateOnboardingBanner();
    this.showToast('Đã ngắt kết nối phiên Discord hiện tại.', 'info');
  }

  getTokenHealthMeta(acc) {
    const status = acc?.tokenStatus || 'unknown';
    if (status === 'valid') {
      return {
        status: 'valid',
        dotClass: 'bg-[#05ffa1]',
        avatarDotClass: 'bg-[#05ffa1] animate-pulse',
        shortLabel: 'Còn hạn',
        emoji: '🟢',
        badgeText: acc.isActive ? 'CHÍNH // ONLINE' : 'PHỤ // ONLINE',
        badgeClass: acc.isActive
          ? 'bg-[#e6192e] text-white font-mono font-bold'
          : 'bg-[#05ffa1]/15 text-[#05ffa1] border border-[#05ffa1]/40 font-mono',
        cardBorderClass: acc.isActive
          ? 'border-[#ff2a3c] shadow-[0_0_24px_rgba(230, 25, 46,0.14)]'
          : 'border-[#8fb5d9]/25',
        bannerClass: acc.isActive
          ? 'from-[#162742] via-[#10203a] to-[#1a1807]'
          : 'from-[#0d1322] via-[#11192d] to-[#0b0c10]',
        tokenPillClass: 'text-[#05ffa1] bg-[#05ffa1]/10 border-[#05ffa1]/30',
        tokenTag: '(Còn hạn)'
      };
    }
    if (status === 'expired') {
      return {
        status: 'expired',
        dotClass: 'bg-[#ff2e63] animate-pulse',
        avatarDotClass: 'bg-[#ff2e63] animate-pulse',
        shortLabel: 'Hết hạn (401)',
        emoji: '🔴',
        badgeText: 'TOKEN HẾT HẠN (401)',
        badgeClass: 'bg-[#ff2e63] text-white font-mono font-bold',
        cardBorderClass: 'border-[#ff2e63]/80 shadow-[0_0_24px_rgba(255,42,109,0.16)]',
        bannerClass: 'from-[#3d0a1a] via-[#2b0915] to-[#12060d]',
        tokenPillClass: 'text-[#ff84ab] bg-[#ff2e63]/15 border-[#ff2e63]/45',
        tokenTag: '(Hết hạn)'
      };
    }
    if (status === 'error') {
      return {
        status: 'error',
        dotClass: 'bg-[#ffae00]',
        avatarDotClass: 'bg-[#ffae00]',
        shortLabel: 'Lỗi kiểm tra',
        emoji: '🟡',
        badgeText: 'LỖI KIỂM TRA',
        badgeClass: 'bg-[#ffae00] text-[#050507] font-mono font-bold',
        cardBorderClass: 'border-[#ffae00]/60',
        bannerClass: 'from-[#2e2007] via-[#1c160b] to-[#12141b]',
        tokenPillClass: 'text-[#ffae00] bg-[#ffae00]/10 border-[#ffae00]/35',
        tokenTag: '(Lỗi kiểm tra)'
      };
    }
    return {
      status: 'unknown',
      dotClass: 'bg-[#ffae00]',
      avatarDotClass: acc?.isActive ? 'bg-[#ffae00]' : 'bg-[#94a3b8]',
      shortLabel: 'Chưa kiểm tra',
      emoji: '🟡',
      badgeText: acc?.isActive ? 'CHÍNH // CHƯA CHECK' : 'PHỤ // CHƯA CHECK',
      badgeClass: 'bg-[#07080c]/80 text-[#ff5c6c] border border-[#ff2a3c]/35 font-mono',
      cardBorderClass: acc?.isActive
        ? 'border-[#ff2a3c] shadow-[0_0_24px_rgba(230, 25, 46,0.14)]'
        : 'border-[#8fb5d9]/25',
      bannerClass: acc?.isActive
        ? 'from-[#162742] via-[#10203a] to-[#1a1807]'
        : 'from-[#0d1322] via-[#11192d] to-[#0b0c10]',
      tokenPillClass: 'text-[#ffae00] bg-[#ffae00]/10 border-[#ffae00]/30',
      tokenTag: '(Chưa check)'
    };
  }

  async verifyVaultTokens(accountId = null) {
    const btnAll = document.getElementById('btnVerifyAllTokens');
    if (btnAll && !accountId) {
      btnAll.disabled = true;
      btnAll.innerHTML = `<span class="inline-block animate-spin">↻</span><span>Đang quét Discord...</span>`;
    }
    try {
      const res = await fetch('/api/accounts/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(accountId ? { accountId } : {})
      });
      const data = await res.json();
      if (data.success) {
        this.accounts = data.accounts || [];
        if (data.user !== undefined) {
          this.user = data.user;
          this.hasDiscordToken = Boolean(data.user);
        }
        this.renderAccountsVault();
        this.updateOnboardingBanner();
        const s = data.summary || {};
        this.showToast(
          `Kiểm tra xong ${s.total || 0} Token: ${s.valid || 0} còn hạn 🟢, ${s.expired || 0} hết hạn 🔴`,
          s.expired > 0 ? 'warn' : 'success'
        );
      } else {
        this.showToast(data.message || 'Không kiểm tra được Token.', 'error');
      }
    } catch (e) {
      this.showToast(`Lỗi kiểm tra Token: ${e.message}`, 'error');
    } finally {
      if (btnAll && !accountId) {
        btnAll.disabled = false;
        btnAll.innerHTML = `<span>🔍 Kiểm Tra Hạn Token</span>`;
      }
    }
  }

  async switchAccount(accountId) {
    try {
      const res = await fetch('/api/accounts/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId })
      });
      const data = await res.json();
      if (data.accounts) {
        this.accounts = data.accounts;
      }
      if (data.success) {
        this.user = data.profile;
        this.hasDiscordToken = true;
        this.renderAccountsVault();
        this.updateOnboardingBanner();
        this.showToast(`Đã chuyển sang tài khoản Discord @${data.profile.username} (Token còn hạn 🟢)!`, 'success');
      } else {
        if (data.expired) {
          this.user = null;
          this.hasDiscordToken = false;
        }
        this.renderAccountsVault();
        this.updateOnboardingBanner();
        this.showToast(data.message || 'Lỗi chuyển tài khoản.', 'error');
      }
    } catch (e) {
      this.showToast(`Lỗi chuyển tài khoản: ${e.message}`, 'error');
    }
  }

  async deleteAccountFromVault(accountId) {
    if (!confirm('Bạn có chắc muốn xóa Token Discord này khỏi tài khoản Web của bạn?')) return;
    const res = await fetch(`/api/accounts/${accountId}`, { method: 'DELETE' });
    const data = await res.json();
    if (data.success) {
      this.accounts = data.accounts || [];
      this.user = data.user || null;
      this.hasDiscordToken = Boolean(this.user);
      this.renderAccountsVault();
      this.updateOnboardingBanner();
      this.showToast('Đã xóa Token Discord khỏi tài khoản.', 'info');
    }
  }

  renderUserProfile(profile) {
    const area = document.getElementById('userProfileArea');
    if (!area) return;
    const activeAcc = (this.accounts || []).find(a => a.isActive);

    if (!profile) {
      if (activeAcc && activeAcc.tokenStatus === 'expired') {
        const avatarUrl = activeAcc.avatar
          ? `https://cdn.discordapp.com/avatars/${activeAcc.userId}/${activeAcc.avatar}.png?size=64`
          : 'https://cdn.discordapp.com/embed/avatars/0.png';
        area.innerHTML = `
          <button id="btnExpiredRelogin" class="flex items-center space-x-2 bg-[#ff2e63]/15 hover:bg-[#ff2e63]/25 border border-[#ff2e63]/70 text-[#ffd1df] px-3 py-1 cp-chamfer-sm text-xs font-bold transition-all cursor-pointer" title="Token đã hết hạn hoặc bị đổi mật khẩu — Bấm để dán lại Token mới">
            <img src="${avatarUrl}" class="w-6 h-6 border border-[#ff2e63]/80 object-cover opacity-75">
            <div class="flex flex-col text-left leading-tight">
              <span class="max-w-[110px] truncate text-white">@${this.escapeHtml(activeAcc.username)}</span>
              <span class="text-[10px] text-[#ff84ab] font-mono flex items-center space-x-1">
                <span class="w-1.5 h-1.5 bg-[#ff2e63] animate-pulse inline-block"></span>
                <span>401 • Dán lại</span>
              </span>
            </div>
          </button>`;
        document.getElementById('btnExpiredRelogin')?.addEventListener('click', () => {
          this.openTokenModal(activeAcc.label || activeAcc.username, activeAcc.username);
        });
        return;
      }

      area.innerHTML = `
        <button id="btnLoginModal" onclick="window.discordApp?.openTokenModal()" class="flex items-center space-x-2 cp-btn-yellow cp-chamfer-sm px-4 py-2 text-xs sm:text-sm cursor-pointer">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z"/></svg>
          <span>+ Dán Discord Token</span>
        </button>`;
      return;
    }

    const avatarUrl = profile.avatar
      ? `https://cdn.discordapp.com/avatars/${profile.id}/${profile.avatar}.png?size=64`
      : 'https://cdn.discordapp.com/embed/avatars/0.png';

    const displayName = profile.global_name || profile.username;
    const isExpired = activeAcc?.tokenStatus === 'expired';

    area.innerHTML = `
      <div class="flex items-center space-x-2.5 bg-[#07080c] pl-2 pr-2.5 py-1 cp-chamfer-sm border ${isExpired ? 'border-[#ff2e63]/80' : 'border-[#8fb5d9]/35'}">
        <img src="${avatarUrl}" alt="Avatar" class="w-7 h-7 border ${isExpired ? 'border-[#ff2e63]/80' : 'border-[#05ffa1]/70'} object-cover">
        <div class="flex flex-col leading-tight">
          <div class="flex items-center space-x-1">
            <span class="text-xs font-bold text-[#f4f7fb] max-w-[100px] truncate">${this.escapeHtml(displayName)}</span>
            <span class="text-[10px] text-[#8fb5d9] font-mono">@${this.escapeHtml(profile.username)}</span>
          </div>
          <span class="text-[10px] ${isExpired ? 'text-[#ff5c8d]' : 'text-[#05ffa1]'} font-mono flex items-center space-x-1">
            <span class="w-1.5 h-1.5 ${isExpired ? 'bg-[#ff2e63] animate-pulse' : 'bg-[#05ffa1]'} inline-block"></span>
            <span>${isExpired ? 'Token Hết Hạn (401)' : 'Token Còn Hạn'}</span>
          </span>
        </div>
        <button id="btnLogout" title="Ngắt kết nối Discord hiện tại" aria-label="Ngắt kết nối Discord" class="ml-1 text-[#94a3b8] hover:text-[#ff5c6c] p-1 transition-colors cursor-pointer">
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636"/></svg>
        </button>
      </div>`;

    document.getElementById('btnLogout')?.addEventListener('click', () => this.logout());

    const streamerLabel = document.getElementById('streamerActiveUserLabel');
    if (streamerLabel) {
      streamerLabel.textContent = `@${profile.username} (${profile.id})`;
    }
  }

  async syncAccountsWithServer() {
    try {
      const res = await fetch('/api/accounts');
      const data = await res.json();
      if (data.success) {
        this.accounts = data.accounts || [];
        this.renderAccountsVault();
        this.updateOnboardingBanner();
      }
    } catch (e) {
      console.warn('Sync accounts error:', e);
    }
  }

  renderAccountsVault() {
    this.renderUserProfile(this.user || null);
    this.renderNavbarAccountSwitcher();
    this.renderAccountCards();

    // Populate Stream viewer dropdown
    const viewerSelect = document.getElementById('streamViewerAccountSelect');
    if (viewerSelect) {
      const curVal = viewerSelect.value;
      viewerSelect.innerHTML = '<option value="">-- Chọn từ Két tài khoản hoặc tự vào phòng --</option>';
      (this.accounts || []).forEach(acc => {
        const meta = this.getTokenHealthMeta(acc);
        const opt = document.createElement('option');
        opt.value = acc.id;
        opt.textContent = `${meta.emoji} ${acc.label || acc.username} (@${acc.username}) ${meta.status === 'expired' ? '[Hết hạn]' : (acc.isActive ? '[👑 Chính]' : '[👤 Phụ]')}`;
        viewerSelect.appendChild(opt);
      });
      if (curVal) viewerSelect.value = curVal;
    }

    // Populate Playtime account dropdown
    const playtimeSelect = document.getElementById('playtimeAccountSelect');
    if (playtimeSelect) {
      const curVal = playtimeSelect.value;
      playtimeSelect.innerHTML = '';
      (this.accounts || []).forEach(acc => {
        const meta = this.getTokenHealthMeta(acc);
        const opt = document.createElement('option');
        opt.value = acc.id;
        opt.textContent = `${meta.emoji} ${acc.label || acc.username} (@${acc.username}) ${meta.status === 'expired' ? '[Hết hạn]' : (acc.isActive ? '[👑 Đang chọn]' : '')}`;
        if (acc.isActive) opt.selected = true;
        playtimeSelect.appendChild(opt);
      });
      if (curVal) playtimeSelect.value = curVal;
    }

    // Populate Quests account dropdown (preserves independent selectedQuestAccountId!)
    const questSelect = document.getElementById('questAccountSelect');
    if (questSelect) {
      const list = this.accounts || [];
      if (list.length === 0) {
        questSelect.innerHTML = '<option value="">-- Chưa có Token Discord nào --</option>';
        this.selectedQuestAccountId = null;
      } else {
        const stillExists = list.some(a => a.id === this.selectedQuestAccountId);
        const curSelectExists = list.some(a => a.id === questSelect.value);
        const activeFallback = list.find(a => a.isActive)?.id || list[0].id;
        const preferredId = stillExists ? this.selectedQuestAccountId : (curSelectExists ? questSelect.value : activeFallback);
        this.selectedQuestAccountId = preferredId;

        questSelect.innerHTML = '';
        list.forEach(acc => {
          const meta = this.getTokenHealthMeta(acc);
          const runner = this.questRunnersByAccount?.get(acc.id);
          const activeJobs = runner ? (runner.activeCount + runner.queuedCount) : 0;
          const opt = document.createElement('option');
          opt.value = acc.id;
          const statusTag = meta.status === 'expired' ? '[Hết hạn]' : (acc.isActive ? '[Nick Chính]' : '');
          const runTag = activeJobs > 0 ? `[Đang cày ${activeJobs}]` : '';
          opt.textContent = `${meta.emoji} ${acc.label || acc.username} (@${acc.username}) ${statusTag} ${runTag}`.trim();
          if (acc.id === preferredId) opt.selected = true;
          questSelect.appendChild(opt);
        });
      }
      this.renderQuestMultiAccountStrip();
    }

    // Update active labels
    const activeAcc = (this.accounts || []).find(a => a.isActive);
    if (activeAcc) {
      const meta = this.getTokenHealthMeta(activeAcc);
      const suffix = meta.status === 'expired' ? ' [Hết hạn]' : '';
      const playtimeUserLabel = document.getElementById('playtimeActiveUserLabel');
      if (playtimeUserLabel) {
        playtimeUserLabel.textContent = `@${activeAcc.username} (${activeAcc.userId})${suffix}`;
      }
      const streamerLabel = document.getElementById('streamerActiveUserLabel');
      if (streamerLabel) {
        streamerLabel.textContent = `@${activeAcc.username} (${activeAcc.userId})${suffix}`;
      }
      const questActiveBadge = document.getElementById('questActiveAccountName');
      if (questActiveBadge) {
        questActiveBadge.textContent = `@${activeAcc.username} (${activeAcc.userId})${suffix}`;
      }
    }
  }

  renderNavbarAccountSwitcher() {
    const nav = document.getElementById('navAccountSwitcher');
    if (!nav) return;

    if (!this.accounts || this.accounts.length === 0) {
      nav.innerHTML = `
        <span class="text-[11px] text-[#94a3b8] px-2 py-0.5 font-mono">0 tài khoản</span>
      `;
      return;
    }

    nav.innerHTML = `
      <div class="flex items-center space-x-1.5">
        ${this.accounts.map(acc => {
          const meta = this.getTokenHealthMeta(acc);
          const avatarUrl = acc.avatar
            ? `https://cdn.discordapp.com/avatars/${acc.userId}/${acc.avatar}.png?size=32`
            : 'https://cdn.discordapp.com/embed/avatars/0.png';
          const btnStyle = acc.isActive
            ? (meta.status === 'expired'
              ? 'bg-[#ff2e63]/20 text-[#ffd1df] border border-[#ff2e63]/80'
              : 'cp-btn-yellow cp-chamfer-sm')
            : (meta.status === 'expired'
              ? 'bg-[#12141b] hover:bg-[#191c26] text-[#ff84ab] border border-[#ff2e63]/50'
              : 'bg-[#12141b] hover:bg-[#191c26] text-[#94a3b8] hover:text-[#8fb5d9] border border-[#8fb5d9]/20');
          return `
            <button class="nav-account-btn flex items-center space-x-1.5 px-2.5 py-1 text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${btnStyle}" data-id="${acc.id}" title="@${this.escapeHtml(acc.username)} — ${meta.shortLabel}">
              <img src="${avatarUrl}" class="w-4 h-4 object-cover ${meta.status === 'expired' ? 'opacity-65 grayscale' : ''}">
              <span class="max-w-[72px] truncate">${this.escapeHtml(acc.username)}</span>
              <span class="w-2 h-2 ${meta.dotClass}" title="${meta.shortLabel}"></span>
            </button>
          `;
        }).join('')}
        <button onclick="window.discordApp?.openTokenModal()" class="text-xs px-2 py-1 text-[#8fb5d9] hover:text-[#ff5c6c] hover:bg-[#191c26] transition-all cursor-pointer font-mono font-bold" title="Thêm tài khoản khác">+</button>
      </div>
    `;

    nav.querySelectorAll('.nav-account-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.id;
        this.switchAccount(id);
      });
    });
  }

  renderAccountCards() {
    const container = document.getElementById('vaultAccountsCards');
    if (!container) return;

    if (!this.accounts || this.accounts.length === 0) {
      container.innerHTML = `
        <div class="col-span-full cp-card p-8 border-dashed border-[#8fb5d9]/35 text-center space-y-3">
          <div class="w-12 h-12 mx-auto bg-[#07080c] border border-[#8fb5d9]/30 flex items-center justify-center text-[#8fb5d9] cp-chamfer-sm">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z"/></svg>
          </div>
          <h4 class="text-sm font-bold text-[#f4f7fb]">Chưa có tài khoản nào được kết nối</h4>
          <p class="text-xs text-[#94a3b8] max-w-sm mx-auto">Thêm tài khoản chính và tài khoản phụ để bắt đầu điều khiển và cày 5.000 giờ tự động.</p>
          <button onclick="window.discordApp?.openTokenModal()" class="cp-btn-yellow cp-chamfer-sm text-xs px-4 py-2 uppercase tracking-wider cursor-pointer">
            + Thêm Tài Khoản Đầu Tiên
          </button>
        </div>
      `;
      return;
    }

    container.innerHTML = this.accounts.map(acc => {
      const meta = this.getTokenHealthMeta(acc);
      const avatarUrl = acc.avatar
        ? `https://cdn.discordapp.com/avatars/${acc.userId}/${acc.avatar}.png?size=128`
        : 'https://cdn.discordapp.com/embed/avatars/0.png';

      const isVerified = acc.verified !== false;
      const emailDisplay = acc.email || 'Chưa cung cấp';
      const phoneDisplay = acc.phone || 'Chưa liên kết SĐT';
      const checkedTime = acc.lastCheckedAt
        ? new Date(acc.lastCheckedAt).toLocaleTimeString('vi-VN', { hour12: false })
        : null;

      let tokenBoxHtml = '';
      if (meta.status === 'valid') {
        tokenBoxHtml = `
          <div class="bg-[#05ffa1]/10 text-[#05ffa1] border border-[#05ffa1]/30 px-3 py-1.5 flex items-center justify-between text-xs font-medium">
            <span class="flex items-center space-x-1.5">
              <span class="w-2 h-2 bg-[#05ffa1]"></span>
              <span>Token còn hạn (${isVerified ? 'Email đã xác thực' : 'Chưa verify Gmail'})</span>
            </span>
            ${checkedTime ? `<span class="text-[10px] font-mono opacity-80">${checkedTime}</span>` : ''}
          </div>
        `;
      } else if (meta.status === 'expired') {
        tokenBoxHtml = `
          <div class="bg-[#ff2e63]/15 text-[#ffd1df] border border-[#ff2e63]/55 px-3 py-2 space-y-1 text-xs">
            <div class="font-bold flex items-center justify-between">
              <span class="flex items-center space-x-1.5"><span class="w-2 h-2 bg-[#ff2e63] animate-pulse"></span><span>Token đã hết hạn / đổi mật khẩu</span></span>
              ${checkedTime ? `<span class="text-[10px] font-mono opacity-80">${checkedTime}</span>` : ''}
            </div>
            <div class="text-[11px] text-[#ffb8ce]">${this.escapeHtml(acc.tokenError || 'Discord trả về 401 Unauthorized. Hãy lấy Token mới dán lại.')}</div>
          </div>
        `;
      } else {
        tokenBoxHtml = `
          <div class="bg-[#ffae00]/10 text-[#ffae00] border border-[#ffae00]/35 px-3 py-1.5 flex items-center justify-between text-xs">
            <span class="flex items-center space-x-1.5">
              <span class="w-2 h-2 bg-[#ffae00]"></span>
              <span>${meta.status === 'error' ? this.escapeHtml(acc.tokenError || 'Lỗi kiểm tra') : 'Chưa kiểm tra hạn Token'}</span>
            </span>
            <button class="btn-card-verify text-[10px] font-mono underline hover:text-white cursor-pointer" data-id="${acc.id}">Kiểm tra</button>
          </div>
        `;
      }

      let primaryActionHtml = '';
      if (meta.status === 'expired') {
        primaryActionHtml = `
          <button class="btn-card-relogin w-full cp-btn-crimson cp-chamfer-sm py-2.5 text-xs flex items-center justify-center space-x-1.5 cursor-pointer" data-id="${acc.id}">
            <span>🔑 Dán lại Token mới cho @${this.escapeHtml(acc.username)}</span>
          </button>
        `;
      } else if (!acc.isActive) {
        primaryActionHtml = `
          <button class="btn-card-switch w-full cp-btn-yellow cp-chamfer-sm py-2.5 text-xs uppercase flex items-center justify-center space-x-1.5 cursor-pointer" data-id="${acc.id}">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>
            <span>Kích hoạt làm Tài khoản chính</span>
          </button>
        `;
      } else {
        primaryActionHtml = `
          <div class="w-full bg-[#05ffa1]/12 border border-[#05ffa1]/45 text-[#05ffa1] py-2 text-xs font-bold text-center font-mono flex items-center justify-center space-x-1.5">
            <span class="w-2 h-2 bg-[#05ffa1] animate-pulse"></span>
            <span>ĐANG ĐIỀU KHIỂN CHÍNH</span>
          </div>
        `;
      }

      return `
        <div class="cp-card ${acc.isActive ? 'cp-reticle' : ''} ${meta.cardBorderClass} overflow-hidden flex flex-col justify-between transition-all hover:border-[#8fb5d9]/65">
          <!-- Banner Header -->
          <div class="h-20 bg-gradient-to-r ${meta.bannerClass} px-4 py-3 flex items-start justify-between relative border-b border-[#8fb5d9]/20">
            <span class="text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 flex items-center space-x-1 ${meta.badgeClass} cp-chamfer-sm">
              <span>${meta.badgeText}</span>
            </span>
            <div class="flex items-center space-x-1.5">
              <button class="btn-card-verify bg-[#07080c]/80 hover:bg-[#8fb5d9]/25 text-[#dce4f0] hover:text-[#8fb5d9] border border-[#8fb5d9]/30 px-2 py-1 text-[10px] font-mono transition-colors cursor-pointer" data-id="${acc.id}" title="Kiểm tra hạn Token">
                Check
              </button>
              <button class="btn-del-account bg-[#07080c]/80 hover:bg-[#ff2e63]/80 text-[#94a3b8] hover:text-white border border-[#ff2e63]/30 p-1.5 transition-colors cursor-pointer" data-id="${acc.id}" title="Xóa tài khoản khỏi danh sách">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
              </button>
            </div>
          </div>

          <!-- Profile Body -->
          <div class="px-5 pb-5 pt-0 space-y-4">
            <div class="flex items-end justify-between -mt-8">
              <div class="relative">
                <img src="${avatarUrl}" class="w-16 h-16 border-2 border-[#8fb5d9]/60 object-cover shadow-xl bg-[#07080c] cp-chamfer-sm ${meta.status === 'expired' ? 'opacity-70 grayscale' : ''}">
                <span class="absolute bottom-1 right-1 w-3.5 h-3.5 border-2 border-[#0b0c10] ${meta.avatarDotClass}" title="${meta.shortLabel}"></span>
              </div>
              <div class="bg-[#07080c] border border-[#8fb5d9]/25 px-3 py-1.5 text-right mb-0.5">
                <span class="text-[9px] text-[#8fb5d9] font-mono block uppercase tracking-wider">Discord ID</span>
                <span class="text-xs font-mono text-[#f4f7fb] font-bold tracking-tight cp-tabular">${acc.userId || 'N/A'}</span>
              </div>
            </div>

            <div>
              <h3 class="text-lg font-bold text-[#f4f7fb] truncate">${this.escapeHtml(acc.global_name || acc.username)}</h3>
              <div class="text-xs text-[#8fb5d9] font-mono font-bold">@${this.escapeHtml(acc.username)}</div>
            </div>

            <div class="space-y-2 text-xs pt-2 border-t border-[#8fb5d9]/15">
              <div class="flex items-center justify-between">
                <span class="text-[#94a3b8]">Hộp thư Email:</span>
                <span class="font-mono text-[#f4f7fb] text-xs truncate max-w-[210px]" title="${this.escapeHtml(emailDisplay)}">${this.escapeHtml(emailDisplay)}</span>
              </div>

              <div>${tokenBoxHtml}</div>

              <div class="flex items-center justify-between text-xs pt-0.5">
                <span class="text-[#94a3b8]">Số điện thoại:</span>
                <span class="font-mono text-[#dce4f0]">${this.escapeHtml(phoneDisplay)}</span>
              </div>
              <div class="flex items-center justify-between text-xs pt-0.5">
                <span class="text-[#94a3b8]">Token đã lưu:</span>
                <span class="font-mono text-[11px] px-2 py-0.5 border ${meta.tokenPillClass}">${this.escapeHtml(acc.tokenPreview || 'Đã mã hóa')} ${meta.tokenTag}</span>
              </div>
            </div>

            <div class="pt-3 border-t border-[#8fb5d9]/15 space-y-2">
              ${primaryActionHtml}
              <div class="grid grid-cols-2 gap-2 text-xs">
                <button class="btn-card-farm bg-[#07080c] hover:bg-[#8fb5d9]/15 text-[#8fb5d9] py-2 px-2.5 border border-[#8fb5d9]/30 transition-all font-semibold flex items-center justify-center space-x-1 cursor-pointer" data-id="${acc.id}">
                  <span>⏳ Cày 5000h</span>
                </button>
                <button class="btn-card-viewer bg-[#07080c] hover:bg-[#05ffa1]/15 text-[#05ffa1] py-2 px-2.5 border border-[#05ffa1]/30 transition-all font-semibold flex items-center justify-center space-x-1 cursor-pointer" data-id="${acc.id}">
                  <span>📺 Khán giả</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      `;
    }).join('');

    // Attach card event listeners
    container.querySelectorAll('.btn-card-switch').forEach(btn => {
      btn.addEventListener('click', () => this.switchAccount(btn.dataset.id));
    });

    container.querySelectorAll('.btn-card-verify').forEach(btn => {
      btn.addEventListener('click', () => this.verifyVaultTokens(btn.dataset.id));
    });

    container.querySelectorAll('.btn-card-relogin').forEach(btn => {
      btn.addEventListener('click', () => {
        const acc = this.accounts.find(a => a.id === btn.dataset.id);
        this.openTokenModal(acc?.label || acc?.username || '', acc?.username || '');
      });
    });

    container.querySelectorAll('.btn-del-account').forEach(btn => {
      btn.addEventListener('click', () => this.deleteAccountFromVault(btn.dataset.id));
    });

    container.querySelectorAll('.btn-card-farm').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.id;
        const acc = this.accounts.find(a => a.id === id);
        if (!acc) return;
        if (!acc.isActive) {
          await this.switchAccount(id);
        }
        // Jump to subtab playtime
        document.querySelector('[data-tab="tab-badges"]')?.click();
        document.querySelector('[data-subtab="sub-playtime"]')?.click();
      });
    });

    container.querySelectorAll('.btn-card-viewer').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.id;
        const viewerSelect = document.getElementById('streamViewerAccountSelect');
        if (viewerSelect) {
          viewerSelect.value = id;
        }
        // Jump to subtab stream
        document.querySelector('[data-tab="tab-badges"]')?.click();
        document.querySelector('[data-subtab="sub-stream"]')?.click();
        this.showToast('Đã chọn tài khoản này làm Khán giả (Viewer) cho Stream!', 'success');
      });
    });
  }

  // --- RICH PRESENCE STUDIO ---
  async setSpotifyPresence() {
    const song = document.getElementById('spotifySong').value.trim() || 'Starboy';
    const artist = document.getElementById('spotifyArtist').value.trim() || 'The Weeknd';
    const album = document.getElementById('spotifyAlbum').value.trim() || 'Starboy';
    const durationSec = parseInt(document.getElementById('spotifyDuration').value) || 230;

    await fetch('/api/presence/spotify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ song, artist, album, durationSec })
    });
    alert(`Đã kích hoạt giả lập Spotify: "${song}" - ${artist}`);
  }

  async clearPresence() {
    await fetch('/api/presence/clear', { method: 'POST' });
    alert('Đã xóa bỏ trạng thái hiển thị trên hồ sơ!');
  }

  async setStreamingPresence() {
    const title = document.getElementById('streamTitle').value.trim() || 'Live Coding';
    const twitchUrl = document.getElementById('streamUrl').value.trim() || 'https://twitch.tv/discord';

    await fetch('/api/presence/streaming', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, twitchUrl })
    });
    alert(`Đã bật trạng thái Streaming (Tím): "${title}"`);
  }

  async setCustomGamePresence() {
    const gameName = document.getElementById('customPresName').value.trim() || 'Visual Studio Code';
    const details = document.getElementById('customPresDetails').value.trim();
    const button1Label = document.getElementById('customPresBtn1Label').value.trim();
    const button1Url = document.getElementById('customPresBtn1Url').value.trim();
    const button2Label = document.getElementById('customPresBtn2Label').value.trim();
    const button2Url = document.getElementById('customPresBtn2Url').value.trim();

    await fetch('/api/presence/custom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        gameName,
        details,
        state: 'Pro Mode',
        button1Label,
        button1Url,
        button2Label,
        button2Url
      })
    });
    alert(`Đã kích hoạt Custom Presence: "${gameName}"`);
  }

  async setHypeSquadHouse(houseId) {
    if (!this.hasActiveDiscord()) {
      this.openTokenModal();
      return;
    }
    const res = await fetch('/api/profile/hypesquad', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ houseId })
    });
    const data = await res.json();
    if (data.success) {
      alert('Đã cập nhật nhà HypeSquad thành công! Làm mới Discord để xem huy hiệu mới.');
    } else {
      alert(`Lỗi đổi HypeSquad: ${data.message}`);
    }
  }

  async saveProfileInfo() {
    if (!this.hasActiveDiscord()) {
      this.openTokenModal();
      return;
    }
    const global_name = document.getElementById('profileGlobalName').value.trim();
    const bio = document.getElementById('profileBio').value.trim();

    const payload = {};
    if (global_name) payload.global_name = global_name;
    if (bio) payload.bio = bio;

    const res = await fetch('/api/profile/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (data.success) {
      alert('Đã cập nhật hồ sơ cá nhân thành công!');
    } else {
      alert(`Lỗi cập nhật hồ sơ: ${data.message}`);
    }
  }

  // --- GHOST MESSAGE PURGER ---
  async startMessagePurge() {
    if (!this.hasActiveDiscord()) {
      this.openTokenModal();
      return;
    }
    const channelId = document.getElementById('purgeChannelId').value.trim();
    const delayMs = parseInt(document.getElementById('purgeDelayMs').value) || 1200;

    if (!channelId) {
      alert('Vui lòng nhập Channel ID hoặc DM ID cần xóa tin nhắn!');
      return;
    }

    const res = await fetch('/api/messages/purge-start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelId, delayMs })
    });
    const data = await res.json();
    if (!data.success) alert(data.message);
  }

  async stopMessagePurge() {
    await fetch('/api/messages/purge-stop', { method: 'POST' });
  }

  updatePurgeUI(status) {
    const isRunning = status.status === 'running';
    document.getElementById('btnStartPurge').disabled = isRunning;
    document.getElementById('btnStopPurge').disabled = !isRunning;
    document.getElementById('purgeScannedCount').textContent = status.totalScanned || 0;
    document.getElementById('purgeDeletedCount').textContent = status.totalDeleted || 0;
  }

  // --- AFK AUTO RESPONDER ---
  async saveAutoResponderSettings() {
    const enabled = document.getElementById('autoResponderToggle').checked;
    const message = document.getElementById('autoResponderMessage').value.trim();
    const cooldownMinutes = parseInt(document.getElementById('autoResponderCooldown').value) || 15;

    await fetch('/api/auto-responder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled, message, cooldownMinutes })
    });
    alert('Đã lưu cấu hình AFK Auto-Responder!');
  }

  updateAutoResponderUI(settings) {
    if (settings.enabled !== undefined) {
      document.getElementById('autoResponderToggle').checked = Boolean(settings.enabled);
    }
    if (settings.message) {
      document.getElementById('autoResponderMessage').value = settings.message;
    }
    if (settings.cooldownMinutes) {
      document.getElementById('autoResponderCooldown').value = settings.cooldownMinutes;
    }
  }

  // --- FRIENDS MANAGER ---
  async loadFriends() {
    if (!this.hasActiveDiscord()) return;
    const tbody = document.getElementById('friendsTableBody');
    tbody.innerHTML = `<tr><td colspan="4" class="p-6 text-center text-[#8fb5d9] font-mono"><div class="inline-block animate-spin h-5 w-5 border-b-2 border-[#8fb5d9] mr-2"></div>Đang quét danh sách bạn bè...</td></tr>`;

    try {
      const res = await fetch('/api/friends');
      const data = await res.json();
      this.friendsList = data.data || [];
      this.renderFriendsTable();
    } catch (e) {
      tbody.innerHTML = `<tr><td colspan="4" class="p-6 text-center text-[#ff5c8d] font-mono">Lỗi: ${e.message}</td></tr>`;
    }
  }

  renderFriendsTable() {
    const tbody = document.getElementById('friendsTableBody');
    const filtered = this.friendsList.filter(f => String(f.type) === String(this.currentFriendFilter));

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" class="p-6 text-center text-[#94a3b8]">Không có mục nào trong danh mục này.</td></tr>`;
      return;
    }

    const typeNames = {
      '1': '<span class="text-[#05ffa1] font-bold">Bạn Bè</span>',
      '2': '<span class="text-[#ff5c8d] font-bold">Đã Chặn</span>',
      '3': '<span class="text-[#ff5c6c] font-bold">Lời Mời Đến</span>',
      '4': '<span class="text-[#8fb5d9] font-bold">Lời Mời Đã Gửi</span>'
    };

    tbody.innerHTML = filtered.map(f => {
      const u = f.user || {};
      const avatarUrl = u.avatar
        ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=32`
        : 'https://cdn.discordapp.com/embed/avatars/0.png';

      return `
        <tr class="hover:bg-[#8fb5d9]/[0.04] transition-colors">
          <td class="p-3"><input type="checkbox" class="friend-checkbox accent-[#ff2a3c]" value="${u.id}"></td>
          <td class="p-3 flex items-center space-x-2.5">
            <img src="${avatarUrl}" class="w-6 h-6 border border-[#8fb5d9]/35 object-cover">
            <div>
              <span class="font-bold text-[#f4f7fb]">${this.escapeHtml(u.global_name || u.username)}</span>
              <span class="text-[#94a3b8] text-[10px] font-mono block">@${this.escapeHtml(u.username)}</span>
            </div>
          </td>
          <td class="p-3 font-mono text-[#94a3b8]">${u.id}</td>
          <td class="p-3 font-mono text-[11px]">${typeNames[String(f.type)] || f.type}</td>
        </tr>
      `;
    }).join('');
  }

  async batchUnfriend() {
    const checked = Array.from(document.querySelectorAll('.friend-checkbox:checked')).map(cb => cb.value);
    if (checked.length === 0) {
      alert('Vui lòng chọn ít nhất một người dùng từ bảng!');
      return;
    }
    if (!confirm(`Bạn có chắc muốn gỡ / hủy kết bạn với ${checked.length} người này?`)) return;

    const res = await fetch('/api/friends/remove-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userIds: checked })
    });
    const data = await res.json();
    if (data.success) {
      alert(`Đã hoàn tất gỡ ${data.count} người dùng!`);
      this.loadFriends();
    }
  }

  // --- SERVERS MANAGER ---
  async loadServers() {
    if (!this.hasActiveDiscord()) return;
    const tbody = document.getElementById('serversTableBody');
    tbody.innerHTML = `<tr><td colspan="4" class="p-6 text-center text-[#8fb5d9] font-mono"><div class="inline-block animate-spin h-5 w-5 border-b-2 border-[#8fb5d9] mr-2"></div>Đang quét các Server đã tham gia...</td></tr>`;

    try {
      const res = await fetch('/api/servers');
      const data = await res.json();
      this.serversList = data.data || [];
      this.renderServersTable();
    } catch (e) {
      tbody.innerHTML = `<tr><td colspan="4" class="p-6 text-center text-[#ff5c8d] font-mono">Lỗi: ${e.message}</td></tr>`;
    }
  }

  renderServersTable() {
    const tbody = document.getElementById('serversTableBody');
    if (!this.serversList || this.serversList.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" class="p-6 text-center text-[#94a3b8]">Không tìm thấy Server nào.</td></tr>`;
      return;
    }

    tbody.innerHTML = this.serversList.map(s => {
      const iconUrl = s.icon
        ? `https://cdn.discordapp.com/icons/${s.id}/${s.icon}.png?size=32`
        : 'https://cdn.discordapp.com/embed/avatars/0.png';

      return `
        <tr class="hover:bg-[#8fb5d9]/[0.04] transition-colors">
          <td class="p-3"><input type="checkbox" class="server-checkbox accent-[#ff2a3c]" value="${s.id}"></td>
          <td class="p-3 flex items-center space-x-2.5">
            <img src="${iconUrl}" class="w-6 h-6 border border-[#8fb5d9]/35 object-cover">
            <span class="font-bold text-[#f4f7fb]">${this.escapeHtml(s.name)}</span>
          </td>
          <td class="p-3 font-mono text-[#94a3b8]">${s.id}</td>
          <td class="p-3 font-mono text-[11px]">${s.owner ? '<span class="text-[#ff5c6c] font-bold">OWNER</span>' : '<span class="text-[#94a3b8]">Thành viên</span>'}</td>
        </tr>
      `;
    }).join('');
  }

  async batchLeaveServers() {
    const checked = Array.from(document.querySelectorAll('.server-checkbox:checked')).map(cb => cb.value);
    if (checked.length === 0) {
      alert('Vui lòng chọn ít nhất một Server từ bảng!');
      return;
    }
    if (!confirm(`Bạn có chắc muốn RỜI HÀNG LOẠT ${checked.length} server này?`)) return;

    const res = await fetch('/api/servers/leave-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ guildIds: checked })
    });
    const data = await res.json();
    if (data.success) {
      alert(`Đã hoàn tất rời ${data.count} server!`);
      this.loadServers();
    }
  }

  // --- SECURITY & SESSIONS ---
  async loadSessions() {
    const container = document.getElementById('activeSessionsList');
    if (!this.hasActiveDiscord()) {
      container.innerHTML = `<div class="col-span-full text-center py-6 text-xs text-[#94a3b8]">Vui lòng dán Token Discord trước để quét thiết bị.</div>`;
      return;
    }
    container.innerHTML = `<div class="col-span-full text-center py-6 text-xs text-[#8fb5d9] font-mono">Đang quét các phiên đăng nhập...</div>`;

    const res = await fetch('/api/security/sessions');
    const data = await res.json();
    const sessions = data.data || [];

    if (sessions.length === 0) {
      container.innerHTML = `<div class="col-span-full text-center py-6 text-xs text-[#94a3b8]">Không tìm thấy phiên đăng nhập mở rộng.</div>`;
      return;
    }

    container.innerHTML = sessions.map(s => `
      <div class="bg-[#07080c] p-3 border border-[#8fb5d9]/25 space-y-1 text-xs font-mono">
        <div class="flex items-center justify-between">
          <span class="font-bold text-[#f4f7fb]">${this.escapeHtml(s.client_info?.os || 'Desktop')}</span>
          <span class="text-[10px] text-[#05ffa1] font-bold">${s.current_session ? 'HIỆN TẠI' : ''}</span>
        </div>
        <div class="text-[11px] text-[#8fb5d9]">Client: ${this.escapeHtml(s.client_info?.client || 'Discord Client')}</div>
        <div class="text-[10px] text-[#94a3b8]">Hoạt động: ${s.approx_last_used_time ? new Date(s.approx_last_used_time).toLocaleString('vi-VN') : 'Gần đây'}</div>
      </div>
    `).join('');
  }

  async loadOAuth() {
    const container = document.getElementById('oauthTokensList');
    if (!this.hasActiveDiscord()) {
      container.innerHTML = `<div class="text-center py-6 text-xs text-[#94a3b8]">Vui lòng dán Token Discord trước để quét ứng dụng OAuth2.</div>`;
      return;
    }
    container.innerHTML = `<div class="text-center py-6 text-xs text-[#8fb5d9] font-mono">Đang quét các ứng dụng OAuth2...</div>`;

    const res = await fetch('/api/security/oauth');
    const data = await res.json();
    const tokens = data.data || [];

    if (tokens.length === 0) {
      container.innerHTML = `<div class="text-center py-6 text-xs text-[#94a3b8]">Không có ứng dụng nào được cấp quyền ủy quyền.</div>`;
      return;
    }

    container.innerHTML = tokens.map(t => {
      const app = t.application || {};
      const iconUrl = app.icon
        ? `https://cdn.discordapp.com/app-icons/${app.id}/${app.icon}.png?size=32`
        : 'https://cdn.discordapp.com/embed/avatars/0.png';

      return `
        <div class="flex items-center justify-between bg-[#07080c] p-2.5 border border-[#8fb5d9]/25">
          <div class="flex items-center space-x-2.5 min-w-0">
            <img src="${iconUrl}" class="w-7 h-7 border border-[#8fb5d9]/35 object-cover shrink-0">
            <div class="min-w-0">
              <span class="text-xs font-bold text-[#f4f7fb] block truncate">${this.escapeHtml(app.name || 'Bot')}</span>
              <span class="text-[10px] text-[#94a3b8] font-mono block truncate">Scopes: ${(t.scopes || []).join(', ')}</span>
            </div>
          </div>
          <button class="btn-revoke-oauth cp-btn-crimson px-2.5 py-1 text-xs font-bold shrink-0 cursor-pointer" data-id="${t.id}">
            Hủy Quyền
          </button>
        </div>
      `;
    }).join('');

    container.querySelectorAll('.btn-revoke-oauth').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm('Bạn có chắc muốn hủy quyền ứng dụng này?')) return;
        const res2 = await fetch('/api/security/revoke-oauth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tokenId: btn.dataset.id })
        });
        const data2 = await res2.json();
        if (data2.success) {
          alert('Đã hủy quyền ứng dụng thành công!');
          this.loadOAuth();
        }
      });
    });
  }

  // --- BADGES: GAME DIVERSITY ---
  async startDiversity() {
    if (!this.hasActiveDiscord()) {
      this.openTokenModal();
      return;
    }
    const res = await fetch('/api/diversity/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetCount: this.diversityTarget })
    });
    const data = await res.json();
    if (!data.success) alert(data.message);
  }

  async pauseDiversity() { await fetch('/api/diversity/pause', { method: 'POST' }); }
  async resumeDiversity() { await fetch('/api/diversity/resume', { method: 'POST' }); }
  async stopDiversity() { await fetch('/api/diversity/stop', { method: 'POST' }); }

  updateDiversityUI(status) {
    const isRunning = status.status === 'running';
    const isPaused = status.status === 'paused';
    const btnStart = document.getElementById('btnStartDiversity');
    const btnPause = document.getElementById('btnPauseDiversity');
    const btnStop = document.getElementById('btnStopDiversity');
    const badge = document.getElementById('diversityStateBadge');

    btnStart.disabled = isRunning || isPaused;
    btnPause.disabled = !isRunning && !isPaused;
    btnStop.disabled = !isRunning && !isPaused;

    if (isPaused) {
      btnPause.textContent = 'Tiếp tục';
      btnPause.onclick = () => this.resumeDiversity();
      badge.textContent = 'Tạm dừng';
      badge.className = 'text-xs font-mono px-2.5 py-0.5 bg-[#ffae00]/15 text-[#ffae00] border border-[#ffae00]/40';
    } else if (isRunning) {
      btnPause.textContent = 'Tạm dừng';
      btnPause.onclick = () => this.pauseDiversity();
      badge.textContent = 'Đang chạy (Live)';
      badge.className = 'text-xs font-mono px-2.5 py-0.5 bg-[#05ffa1]/15 text-[#05ffa1] border border-[#05ffa1]/45 pulse-indicator';
    } else if (status.status === 'completed') {
      badge.textContent = 'Hoàn thành!';
      badge.className = 'text-xs font-mono px-2.5 py-0.5 bg-[#8fb5d9]/15 text-[#8fb5d9] border border-[#8fb5d9]/45';
    } else {
      badge.textContent = 'Sẵn sàng';
      badge.className = 'text-xs font-mono px-2.5 py-0.5 bg-[#191c26] text-[#94a3b8] border border-[#8fb5d9]/25';
    }

    const pct = status.target > 0 ? Math.round((status.current / status.target) * 100) : 0;
    document.getElementById('diversityProgressBar').style.width = `${pct}%`;
    document.getElementById('diversityProgressText').textContent = `${status.current} / ${status.target} Games (${pct}%)`;
  }

  // --- BADGES: PLAYTIME ---
  loadPresets() {
    const presets = [
      { id: '1402418586244612216', name: 'Warframe', executable: 'warframe.x64.exe' },
      { id: '730', name: 'Counter-Strike 2', executable: 'cs2.exe' },
      { id: '700136079562375258', name: 'VALORANT', executable: 'VALORANT-Win64-Shipping.exe' },
      { id: '424424351650070529', name: 'Grand Theft Auto V', executable: 'gta5.exe' },
      { id: '356860074901241856', name: 'League of Legends', executable: 'League of Legends.exe' },
      { id: '356875221078245376', name: 'Minecraft', executable: 'javaw.exe' },
      { id: '564177579848564757', name: 'Cyberpunk 2077', executable: 'Cyberpunk2077.exe' }
    ];

    const container = document.getElementById('playtimePresetContainer');
    container.innerHTML = presets.map((p, idx) => `
      <button class="playtime-preset-chip text-xs px-3 py-1.5 border transition-all cursor-pointer ${idx === 0 ? 'cp-btn-yellow cp-chamfer-sm font-bold' : 'bg-[#07080c] text-[#dce4f0] border-[#8fb5d9]/25 hover:border-[#8fb5d9] hover:text-[#8fb5d9]'}"
        data-id="${p.id}" data-name="${p.name}" data-exe="${p.executable}">
        ${p.name}
      </button>
    `).join('');

    container.querySelectorAll('.playtime-preset-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        container.querySelectorAll('.playtime-preset-chip').forEach(b => {
          b.className = 'playtime-preset-chip text-xs px-3 py-1.5 border transition-all cursor-pointer bg-[#07080c] text-[#dce4f0] border-[#8fb5d9]/25 hover:border-[#8fb5d9] hover:text-[#8fb5d9]';
        });
        btn.className = 'playtime-preset-chip text-xs px-3 py-1.5 border transition-all cursor-pointer cp-btn-yellow cp-chamfer-sm font-bold';

        this.selectedPlaytimeGame = { id: btn.dataset.id, name: btn.dataset.name, executable: btn.dataset.exe };
        if (this.playtimeMode === 'single') {
          document.getElementById('playtimeSelectedGameTitle').textContent = this.selectedPlaytimeGame.name;
          document.getElementById('playtimeSelectedGameDetails').textContent = `ID: ${this.selectedPlaytimeGame.id} | ${this.selectedPlaytimeGame.executable}`;
        }
      });
    });
  }

  async loadMultiGames() {
    try {
      const res = await fetch('/api/playtime/multi-games?count=30');
      const data = await res.json();
      if (data && data.success && Array.isArray(data.games)) {
        this.multiGamesList = data.games;
        this.renderMultiGamesGrid();
      }
    } catch (e) {
      console.warn('loadMultiGames error:', e);
    }
  }

  renderMultiGamesGrid() {
    const grid = document.getElementById('playtimeMultiGameGrid');
    if (!grid || !this.multiGamesList || this.multiGamesList.length === 0) return;
    grid.innerHTML = this.multiGamesList.map((g, i) => `
      <div class="flex items-center space-x-1.5 p-1.5 bg-[#12141b] border border-[#8fb5d9]/20 text-[11px] hover:border-[#ff2a3c]/60 transition-all select-none" title="${g.name} (${g.executable})">
        <span class="w-4 h-4 bg-[#8fb5d9]/15 text-[#8fb5d9] font-mono text-[9px] flex items-center justify-center font-bold flex-shrink-0">${i + 1}</span>
        <span class="text-[#dce4f0] font-medium truncate">${g.name}</span>
      </div>
    `).join('');
  }

  setPlaytimeMode(mode) {
    this.playtimeMode = mode === 'single' ? 'single' : 'multi';
    const isMulti = this.playtimeMode === 'multi';

    const btnMulti = document.getElementById('btnModeMultiGame');
    const btnSingle = document.getElementById('btnModeSingleGame');
    const multiView = document.getElementById('playtimeMultiGameView');
    const singleView = document.getElementById('playtimeSingleGameView');
    const speedTag = document.getElementById('playtimeModeSpeedTag');
    const startBtnText = document.getElementById('btnStartPlaytimeText');
    const gameTitle = document.getElementById('playtimeSelectedGameTitle');
    const gameDetails = document.getElementById('playtimeSelectedGameDetails');

    if (btnMulti && btnSingle) {
      if (isMulti) {
        btnMulti.className = 'px-3.5 py-1.5 text-xs font-bold transition-all flex items-center space-x-2 cp-btn-yellow cp-chamfer-sm cursor-pointer';
        btnSingle.className = 'px-3.5 py-1.5 text-xs font-bold transition-all flex items-center space-x-1.5 text-[#94a3b8] hover:text-[#8fb5d9] cursor-pointer';
      } else {
        btnMulti.className = 'px-3.5 py-1.5 text-xs font-bold transition-all flex items-center space-x-2 text-[#94a3b8] hover:text-[#8fb5d9] cursor-pointer';
        btnSingle.className = 'px-3.5 py-1.5 text-xs font-bold transition-all flex items-center space-x-1.5 cp-btn-yellow cp-chamfer-sm cursor-pointer';
      }
    }

    if (multiView && singleView) {
      if (isMulti) {
        multiView.classList.remove('hidden');
        singleView.classList.add('hidden');
      } else {
        multiView.classList.add('hidden');
        singleView.classList.remove('hidden');
      }
    }

    if (speedTag) {
      if (isMulti) {
        speedTag.innerHTML = `<span>Tốc độ:</span> <strong class="text-[#ff5c6c] font-bold">+30.0 Giờ / 1h thực</strong> <span class="text-[#94a3b8] font-normal">(+720h / ngày)</span>`;
      } else {
        speedTag.innerHTML = `<span>Tốc độ:</span> <strong class="text-[#8fb5d9] font-bold">+1.0 Giờ / 1h thực</strong> <span class="text-[#94a3b8] font-normal">(+24h / ngày)</span>`;
      }
    }

    if (startBtnText) {
      startBtnText.textContent = isMulti ? 'Bắt đầu AFK Cày 30 Games (x30 Tốc Độ)' : 'Bắt đầu AFK Farm (1 Game)';
    }

    if (gameTitle && gameDetails) {
      if (isMulti) {
        gameTitle.textContent = 'Warframe (Cày Đa Game 30 Games)';
        gameDetails.textContent = 'Trạng thái hiển thị Discord: Warframe | Chạy song song 30 games (+30.0h/1h)';
      } else {
        gameTitle.textContent = this.selectedPlaytimeGame ? this.selectedPlaytimeGame.name : 'Warframe';
        gameDetails.textContent = this.selectedPlaytimeGame ? `ID: ${this.selectedPlaytimeGame.id} | ${this.selectedPlaytimeGame.executable}` : 'ID: 1402418586244612216 | warframe.x64.exe';
      }
    }
  }

  async startPlaytime() {
    if (!this.hasActiveDiscord()) { this.openTokenModal(); return; }
    const intervalSec = parseInt(document.getElementById('playtimeIntervalSelect')?.value) || 30;
    const speedMultiplier = parseInt(document.getElementById('playtimeSpeedMultiplier')?.value) || 1;
    const targetHours = this.targetPlaytimeHours || 5000;
    const autoHourlyInject = document.getElementById('autoInjectToggle')?.checked ?? true;
    const autoInjectHours = parseInt(document.getElementById('autoInjectHoursSelect')?.value) || 10;

    const mode = this.playtimeMode || 'multi';
    const isMulti = mode === 'multi';

    const res = await fetch('/api/playtime/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode,
        gameCount: 30,
        gameId: this.selectedPlaytimeGame.id,
        gameName: this.selectedPlaytimeGame.name,
        executable: this.selectedPlaytimeGame.executable,
        intervalSec,
        speedMultiplier,
        targetHours,
        autoHourlyInject,
        autoInjectHours
      })
    });
    const data = await res.json();
    if (!data.success) {
      alert(data.message);
    } else {
      const modeDesc = isMulti ? '🚀 Đa Game (30 Games song song - +30h/1h)' : `"${this.selectedPlaytimeGame.name}"`;
      const turboNote = speedMultiplier > 1 ? ` (⚡ Turbo ${speedMultiplier}x)` : '';
      const autoNote = autoHourlyInject ? ` (⚡ Tự động nạp: +${autoInjectHours}h/1h)` : '';
      this.showToast(`Bắt đầu cày ${targetHours}h [${modeDesc}]${turboNote}${autoNote}!`, 'success');
    }
  }

  async updateAutoInjectSettings(enabled, hours) {
    try {
      const res = await fetch('/api/playtime/auto-inject-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, hours })
      });
      const data = await res.json();
      if (data && data.success) {
        this.showToast(`Đã ${enabled ? 'BẬT' : 'TẮT'} tự động bơm mỗi 1h nạp thêm +${hours}h!`, 'info');
      }
    } catch (e) {
      console.error('updateAutoInjectSettings error:', e);
    }
  }

  async turboInject(hours) {
    if (!this.hasActiveDiscord()) { this.openTokenModal(); return; }
    const targetHours = parseInt(hours);
    if (!targetHours || targetHours <= 0) {
      this.showToast('Vui lòng nhập số giờ hợp lệ (> 0)!', 'error');
      return;
    }

    const game = this.selectedPlaytimeGame || {
      id: '700136079562375258',
      name: 'VALORANT',
      executable: 'VALORANT-Win64-Shipping.exe'
    };

    // Calculate smart batch size matching backend logic
    let chunkSize = 5000;
    if (targetHours <= 1000) {
      chunkSize = Math.max(50, Math.ceil(targetHours / 5));
    } else if (targetHours <= 5000) {
      chunkSize = 1000;
    } else {
      chunkSize = 5000;
    }
    const totalBatches = Math.max(1, Math.ceil(targetHours / chunkSize));

    const badge = document.getElementById('turboInjectStatusBadge');
    if (badge) {
      badge.className = 'text-xs font-mono px-3 py-1 bg-[#e6192e]/15 text-[#ff5c6c] border border-[#ff2a3c]/45 flex items-center space-x-1.5 animate-pulse';
      badge.innerHTML = `<span class="inline-block animate-spin mr-1">↻</span><span>Đang bơm +${targetHours.toLocaleString()}h...</span>`;
    }

    // Immediately reveal and initialize the dedicated progress box
    const turboBox = document.getElementById('turboPlaytimeProgressBox');
    const spinner = document.getElementById('turboPlaytimeSpinner');
    const gameLabel = document.getElementById('turboPlaytimeGameLabel');
    const batchLabel = document.getElementById('turboPlaytimeBatchLabel');
    const percentText = document.getElementById('turboPlaytimePercentText');
    const bar = document.getElementById('turboPlaytimeProgressBar');
    const detailText = document.getElementById('turboPlaytimeDetailText');
    const statusText = document.getElementById('turboPlaytimeStatusText');

    if (turboBox) turboBox.classList.remove('hidden');
    if (spinner) spinner.className = 'inline-block animate-spin text-[#ff5c6c] text-sm';
    if (gameLabel) gameLabel.textContent = game.name;
    if (batchLabel) batchLabel.textContent = `Đợt 1 / ${totalBatches}`;
    if (percentText) percentText.textContent = '10%';
    if (bar) bar.style.width = '10%';
    if (detailText) detailText.textContent = `Đang nạp: ${Math.round(targetHours / totalBatches).toLocaleString()} / ${targetHours.toLocaleString()} Giờ`;
    if (statusText) {
      statusText.className = 'text-[#ff5c6c] font-semibold flex items-center space-x-1.5';
      statusText.innerHTML = `<span class="w-2 h-2 bg-[#e6192e] animate-ping"></span><span>Đang gửi Science Telemetry đợt 1...</span>`;
    }

    this.showToast(`⚡ Đang kích hoạt gói bơm siêu tốc +${targetHours.toLocaleString()} giờ lên Discord...`, 'info');

    // Smooth active client ticker advancing the progress bar through batches during the request
    let simulatedBatch = 1;
    const tickerInterval = Math.max(250, Math.min(500, Math.floor(2500 / totalBatches)));
    const ticker = setInterval(() => {
      if (simulatedBatch < totalBatches) {
        simulatedBatch++;
        const currentHours = Math.round((simulatedBatch / totalBatches) * targetHours);
        const percent = Math.min(95, Math.round((simulatedBatch / totalBatches) * 100));
        if (batchLabel) batchLabel.textContent = `Đợt ${simulatedBatch} / ${totalBatches}`;
        if (percentText) percentText.textContent = `${percent}%`;
        if (bar) bar.style.width = `${percent}%`;
        if (detailText) detailText.textContent = `Đang nạp: ${currentHours.toLocaleString()} / ${targetHours.toLocaleString()} Giờ`;
        if (statusText) {
          statusText.innerHTML = `<span class="w-2 h-2 bg-[#e6192e] animate-ping"></span><span>Đang gửi Science Telemetry đợt ${simulatedBatch}...</span>`;
        }
      }
    }, tickerInterval);

    try {
      const res = await fetch('/api/playtime/turbo-inject', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          mode: this.playtimeMode || 'multi',
          gameCount: 30,
          gameId: game.id,
          gameName: game.name,
          executable: game.executable,
          hoursToAdd: targetHours
        })
      });
      clearInterval(ticker);
      const data = await res.json();

      if (!data.success) {
        if (statusText) {
          statusText.className = 'text-[#ff5c8d] font-semibold flex items-center space-x-1.5';
          statusText.innerHTML = `<span>❌ ${this.escapeHtml(data.message || 'Lỗi bơm giờ')}</span>`;
        }
        if (spinner) spinner.className = 'hidden';
        this.showToast(data.message || 'Lỗi bơm giờ.', 'error');
      } else {
        // Instant 100% completion snap!
        if (batchLabel) batchLabel.textContent = `Đợt ${totalBatches} / ${totalBatches}`;
        if (percentText) percentText.textContent = '100%';
        if (bar) bar.style.width = '100%';
        if (detailText) detailText.textContent = `Đã nạp thành công: +${(data.addedHours || targetHours).toLocaleString()} Giờ!`;
        if (statusText) {
          statusText.className = 'text-[#05ffa1] font-bold flex items-center space-x-1.5';
          statusText.innerHTML = `<span>✅ Hoàn tất bơm 100% (+${(data.addedHours || targetHours).toLocaleString()}h lên Discord)!</span>`;
        }
        if (spinner) spinner.className = 'hidden';

        // Update top overview playtime bar and displays
        const targetOverview = this.targetPlaytimeHours || 5000;
        const totalHrs = parseFloat(data.totalAccumulatedHours) || targetHours;
        const totalHoursEl = document.getElementById('playtimeTotalHoursDisplay');
        if (totalHoursEl) totalHoursEl.textContent = `${totalHrs.toFixed(2)}h`;
        const accTextEl = document.getElementById('playtimeAccumulatedText');
        const overviewPct = Math.min(100, (totalHrs / targetOverview) * 100).toFixed(1);
        if (accTextEl) accTextEl.textContent = `${totalHrs.toFixed(2)} / ${targetOverview.toLocaleString()} Giờ (${overviewPct}%)`;
        const topBarEl = document.getElementById('playtimeProgressBar');
        if (topBarEl) topBarEl.style.width = `${overviewPct}%`;

        this.showToast(`👑 Bơm thành công +${(data.addedHours || targetHours).toLocaleString()} giờ! Tổng tích lũy: ${data.totalAccumulatedHours}h. Hãy mở Discord kiểm tra huy hiệu!`, 'success');

        // Immediately sync complete server status
        try {
          const sRes = await fetch('/api/status');
          const sData = await sRes.json();
          if (sData.playtime) this.updatePlaytimeUI(sData.playtime);
        } catch (_) {}
      }
    } catch (e) {
      clearInterval(ticker);
      if (statusText) {
        statusText.className = 'text-[#ff5c8d] font-semibold flex items-center space-x-1.5';
        statusText.innerHTML = `<span>❌ Lỗi mạng: ${this.escapeHtml(e.message)}</span>`;
      }
      if (spinner) spinner.className = 'hidden';
      this.showToast(`Lỗi: ${e.message}`, 'error');
    } finally {
      clearInterval(ticker);
      if (badge) {
        badge.className = 'text-xs font-mono px-3 py-1 bg-[#05ffa1]/15 text-[#05ffa1] border border-[#05ffa1]/40 flex items-center space-x-1.5 font-bold';
        badge.innerHTML = `<span class="w-2 h-2 bg-[#05ffa1]"></span><span>Đã hoàn tất</span>`;
        setTimeout(() => {
          badge.className = 'text-xs font-mono px-3 py-1 bg-[#e6192e]/12 text-[#ff5c6c] border border-[#ff2a3c]/40 flex items-center space-x-1.5';
          badge.innerHTML = `<span class="w-2 h-2 bg-[#e6192e] animate-pulse"></span><span>Sẵn sàng bơm</span>`;
        }, 5000);
      }
    }
  }

  async turboInjectDiversity(count) {
    if (!this.hasActiveDiscord()) { this.openTokenModal(); return; }
    const targetCount = parseInt(count);
    if (!targetCount || targetCount <= 0) {
      this.showToast('Vui lòng chọn hoặc nhập số games hợp lệ (> 0)!', 'error');
      return;
    }

    const badge = document.getElementById('turboDiversityStatusBadge');
    if (badge) {
      badge.className = 'text-xs font-mono px-3 py-1 bg-[#e6192e]/15 text-[#ff5c6c] border border-[#ff2a3c]/45 flex items-center space-x-1.5 animate-pulse';
      badge.innerHTML = `<span class="inline-block animate-spin mr-1">↻</span><span>Đang nạp +${targetCount.toLocaleString()} games...</span>`;
    }

    this.showToast(`🎮 Đang kích hoạt gói bơm siêu tốc +${targetCount.toLocaleString()} games lên Discord...`, 'info');

    try {
      const res = await fetch('/api/diversity/turbo-inject', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          targetCount
        })
      });
      const data = await res.json();
      if (!data.success) {
        this.showToast(data.message || 'Lỗi bơm game đa dạng.', 'error');
      } else {
        this.showToast(`👑 Đã bắt đầu nạp +${data.target.toLocaleString()} games! Tiến trình sẽ cập nhật trực tiếp trên thanh trạng thái.`, 'success');
      }
    } catch (e) {
      this.showToast(`Lỗi: ${e.message}`, 'error');
    } finally {
      if (badge) {
        setTimeout(() => {
          badge.className = 'text-xs font-mono px-3 py-1 bg-[#8fb5d9]/12 text-[#8fb5d9] border border-[#8fb5d9]/35 flex items-center space-x-1.5';
          badge.innerHTML = `<span class="w-2 h-2 bg-[#8fb5d9] animate-pulse"></span><span>Sẵn sàng nạp</span>`;
        }, 5000);
      }
    }
  }

  async stopPlaytime() { await fetch('/api/playtime/stop', { method: 'POST' }); }

  updatePlaytimeUI(status) {
    if (!status) return;
    const isRunning = status.status === 'running';
    const btnStart = document.getElementById('btnStartPlaytime');
    const btnStop = document.getElementById('btnStopPlaytime');
    if (btnStart) btnStart.disabled = isRunning;
    if (btnStop) btnStop.disabled = !isRunning;

    const sessionSec = status.elapsedSeconds || 0;
    const hrs = String(Math.floor(sessionSec / 3600)).padStart(2, '0');
    const mins = String(Math.floor((sessionSec % 3600) / 60)).padStart(2, '0');
    const secs = String(sessionSec % 60).padStart(2, '0');
    const timerEl = document.getElementById('playtimeBigTimer');
    if (timerEl) timerEl.textContent = `${hrs}:${mins}:${secs}`;

    const totalAccumulatedSec = status.accumulatedSeconds || sessionSec;
    const totalHours = (totalAccumulatedSec / 3600).toFixed(2);
    const targetHours = status.targetHours || this.targetPlaytimeHours || 5000;
    const percent = Math.min(100, (totalHours / targetHours) * 100).toFixed(2);

    const totalHoursEl = document.getElementById('playtimeTotalHoursDisplay');
    if (totalHoursEl) totalHoursEl.textContent = `${totalHours}h`;

    const accTextEl = document.getElementById('playtimeAccumulatedText');
    if (accTextEl) accTextEl.textContent = `${totalHours} / ${targetHours.toLocaleString()} Giờ (${percent}%)`;

    const barEl = document.getElementById('playtimeProgressBar');
    if (barEl) barEl.style.width = `${percent}%`;

    const heartbeatEl = document.getElementById('playtimeHeartbeatCounter');
    if (heartbeatEl) heartbeatEl.textContent = status.totalHeartbeats || 0;

    const gameTitle = document.getElementById('playtimeSelectedGameTitle');
    const gameDetails = document.getElementById('playtimeSelectedGameDetails');
    if (gameTitle && gameDetails) {
      const isMulti = (status.mode === 'multi') || (!status.mode && this.playtimeMode === 'multi');
      if (isMulti) {
        const count = status.gameCount || (this.multiGamesList?.length || 30);
        const mainName = status.game?.name || 'Warframe';
        gameTitle.textContent = `${mainName} (Cày Đa Game ${count} Games)`;
        const effective = status.effectiveSpeed || (count * (status.speedMultiplier || 1));
        gameDetails.textContent = `Trạng thái hiển thị Discord: ${mainName} | Chạy song song ${count} games (+${effective}.0h/1h)`;
      } else if (status.game) {
        gameTitle.textContent = status.game.name;
        gameDetails.textContent = `ID: ${status.game.id} | ${status.game.executable}`;
      }
    }

    const badge = document.getElementById('playtimeStateBadge');
    if (badge) {
      if (isRunning) {
        badge.className = 'text-xs font-mono px-2.5 py-0.5 bg-[#05ffa1]/15 text-[#05ffa1] border border-[#05ffa1]/45 font-bold';
        badge.textContent = 'Đang cày (Active)';
      } else {
        badge.className = 'text-xs font-mono px-2.5 py-0.5 bg-[#191c26] text-[#94a3b8] border border-[#8fb5d9]/25';
        badge.textContent = 'Sẵn sàng';
      }
    }

    const cloudBadge = document.getElementById('playtimeCloudBadge');
    if (cloudBadge) {
      if (isRunning) {
        cloudBadge.className = 'text-[11px] font-mono px-2.5 py-0.5 bg-[#05ffa1]/15 text-[#05ffa1] border border-[#05ffa1]/45 flex items-center space-x-1.5 font-bold';
        cloudBadge.innerHTML = '<span class="w-2 h-2 bg-[#05ffa1] animate-ping"></span><span>Cloud 24/7 Running</span>';
      } else {
        cloudBadge.className = 'text-[11px] font-mono px-2.5 py-0.5 bg-[#07080c] text-[#94a3b8] border border-[#8fb5d9]/25 flex items-center space-x-1.5';
        cloudBadge.innerHTML = '<span class="w-1.5 h-1.5 bg-[#8fb5d9]"></span><span>Cloud 24/7 Standby</span>';
      }
    }

    // Auto Hourly Inject UI
    const autoBadge = document.getElementById('autoInjectStatusBadge');
    if (autoBadge) {
      if (status.autoHourlyInject) {
        autoBadge.className = 'bg-[#05ffa1]/15 text-[#05ffa1] text-[10px] px-2 py-0.5 font-mono font-bold border border-[#05ffa1]/35';
        autoBadge.textContent = 'Đang bật';
      } else {
        autoBadge.className = 'bg-[#191c26] text-[#94a3b8] text-[10px] px-2 py-0.5 font-mono font-bold border border-[#8fb5d9]/20';
        autoBadge.textContent = 'Đã tắt';
      }
    }

    const autoToggle = document.getElementById('autoInjectToggle');
    if (autoToggle && typeof status.autoHourlyInject === 'boolean' && document.activeElement !== autoToggle) {
      autoToggle.checked = status.autoHourlyInject;
    }

    const autoHoursSelect = document.getElementById('autoInjectHoursSelect');
    if (autoHoursSelect && status.autoInjectHours && document.activeElement !== autoHoursSelect) {
      autoHoursSelect.value = String(status.autoInjectHours);
    }

    const autoStats = document.getElementById('autoInjectStats');
    if (autoStats) {
      const cnt = status.autoInjectCount || 0;
      const th = status.autoInjectTotalHours || 0;
      autoStats.textContent = `${cnt} lần (+${th}h)`;
    }

    const autoCountdown = document.getElementById('autoInjectCountdown');
    if (autoCountdown) {
      if (isRunning && status.autoHourlyInject && status.nextAutoInjectInSeconds > 0) {
        const cMins = String(Math.floor(status.nextAutoInjectInSeconds / 60)).padStart(2, '0');
        const cSecs = String(status.nextAutoInjectInSeconds % 60).padStart(2, '0');
        autoCountdown.textContent = `${cMins}:${cSecs}`;
      } else if (isRunning && status.autoHourlyInject) {
        autoCountdown.textContent = 'Đang nạp...';
      } else {
        autoCountdown.textContent = '--:--';
      }
    }

    // --- REAL-TIME TURBO PLAYTIME PROGRESS TRACKING ---
    const turbo = status.turbo;
    const turboBox = document.getElementById('turboPlaytimeProgressBox');
    if (turbo && turbo.status && turbo.status !== 'idle') {
      if (turboBox) turboBox.classList.remove('hidden');

      const spinner = document.getElementById('turboPlaytimeSpinner');
      const gameLabel = document.getElementById('turboPlaytimeGameLabel');
      const batchLabel = document.getElementById('turboPlaytimeBatchLabel');
      const percentText = document.getElementById('turboPlaytimePercentText');
      const bar = document.getElementById('turboPlaytimeProgressBar');
      const detailText = document.getElementById('turboPlaytimeDetailText');
      const statusText = document.getElementById('turboPlaytimeStatusText');
      const turboBadge = document.getElementById('turboInjectStatusBadge');

      if (gameLabel && turbo.gameName) gameLabel.textContent = turbo.gameName;
      if (batchLabel && turbo.currentBatch) batchLabel.textContent = `Đợt ${turbo.currentBatch} / ${turbo.totalBatches || 1}`;
      
      const newPercent = Number(turbo.percent || 0);
      const curPercent = parseInt(percentText?.textContent) || 0;
      if (percentText && (newPercent >= curPercent || turbo.status === 'completed')) {
        percentText.textContent = `${newPercent}%`;
        if (bar) bar.style.width = `${newPercent}%`;
      }

      if (detailText && turbo.currentHours !== undefined) {
        detailText.textContent = `Đã nạp: ${(turbo.currentHours || 0).toLocaleString()} / ${(turbo.targetHours || 0).toLocaleString()} Giờ`;
      }

      if (statusText) {
        if (turbo.status === 'running') {
          statusText.className = 'text-[#ff5c6c] font-semibold flex items-center space-x-1.5';
          statusText.innerHTML = `<span class="w-2 h-2 bg-[#e6192e] animate-ping"></span><span>${this.escapeHtml(turbo.message || 'Đang gửi Science Telemetry...')}</span>`;
          if (spinner) spinner.className = 'inline-block animate-spin text-[#ff5c6c] text-sm';
        } else if (turbo.status === 'completed') {
          statusText.className = 'text-[#05ffa1] font-bold flex items-center space-x-1.5';
          statusText.innerHTML = `<span>✅ ${this.escapeHtml(turbo.message || 'Hoàn tất bơm 100%')}</span>`;
          if (spinner) spinner.className = 'hidden';
          if (bar) bar.style.width = '100%';
          if (percentText) percentText.textContent = '100%';
        } else if (turbo.status === 'error') {
          statusText.className = 'text-[#ff5c8d] font-semibold flex items-center space-x-1.5';
          statusText.innerHTML = `<span>❌ ${this.escapeHtml(turbo.message || 'Lỗi bơm giờ')}</span>`;
          if (spinner) spinner.className = 'hidden';
        }
      }

      if (turboBadge) {
        if (turbo.status === 'running') {
          turboBadge.className = 'text-xs font-mono px-3 py-1 bg-[#e6192e]/20 text-[#ff5c6c] border border-[#ff2a3c]/45 flex items-center space-x-1.5 animate-pulse';
          turboBadge.innerHTML = `<span class="inline-block animate-spin mr-1">↻</span><span>Đang bơm (${turbo.percent}%)...</span>`;
        } else if (turbo.status === 'completed') {
          turboBadge.className = 'text-xs font-mono px-3 py-1 bg-[#05ffa1]/15 text-[#05ffa1] border border-[#05ffa1]/45 flex items-center space-x-1.5 font-bold';
          turboBadge.innerHTML = `<span class="w-2 h-2 bg-[#05ffa1]"></span><span>Hoàn tất 100%</span>`;
          setTimeout(() => {
            turboBadge.className = 'text-xs font-mono px-3 py-1 bg-[#e6192e]/12 text-[#ff5c6c] border border-[#ff2a3c]/40 flex items-center space-x-1.5';
            turboBadge.innerHTML = `<span class="w-2 h-2 bg-[#e6192e] animate-pulse"></span><span>Sẵn sàng bơm</span>`;
          }, 8000);
        }
      }
    }
  }

  // --- HEADLESS STREAMER & SCREEN SHARE AFK ---
  async startStream() {
    const channelId = document.getElementById('streamChannelId')?.value.trim();
    if (!channelId) {
      this.showToast('Vui lòng nhập Voice Channel ID (ID Kênh thoại)!', 'error');
      document.getElementById('streamChannelId')?.focus();
      return;
    }

    if (!this.hasActiveDiscord()) {
      this.showToast('Chưa có Token Discord tài khoản chính. Vui lòng dán Token trước!', 'error');
      this.openTokenModal();
      return;
    }

    const viewerSelect = document.getElementById('streamViewerAccountSelect')?.value;
    const viewerCustom = document.getElementById('streamViewerTokenCustom')?.value.trim();
    const viewerToken = viewerCustom || viewerSelect || null;

    const resolution = document.getElementById('streamResolution')?.value || '320x192';
    const mode = document.getElementById('streamConnectionMode')?.value || 'aead_dave';
    const gameTitle = document.getElementById('streamGameTitle')?.value?.trim() || 'VALORANT';
    const gameId = document.getElementById('streamGameId')?.value?.trim() || '700136079562375258';

    const btnStart = document.getElementById('btnStartStream');
    if (btnStart) {
      btnStart.disabled = true;
      btnStart.innerHTML = '<span>Đang kết nối...</span>';
    }

    try {
      const res = await fetch('/api/stream/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          viewerToken,
          channelId,
          resolution,
          fps: 2,
          mode,
          gameTitle,
          gameId
        })
      });
      const data = await res.json();
      if (!data.success) {
        this.showToast(data.message || 'Lỗi khi bắt đầu Stream.', 'error');
        if (btnStart) {
          btnStart.disabled = false;
          btnStart.innerHTML = '<span>Bắt đầu Treo Stream 24/7 (Headless)</span>';
        }
      } else {
        this.showToast('Đã khởi chạy tiến trình Headless Streamer!', 'success');
        this.updateStreamUI(data.status);
      }
    } catch (e) {
      this.showToast(`Lỗi kết nối: ${e.message}`, 'error');
      if (btnStart) {
        btnStart.disabled = false;
        btnStart.innerHTML = '<span>Bắt đầu Treo Stream 24/7 (Headless)</span>';
      }
    }
  }

  async stopStream() {
    const btnStop = document.getElementById('btnStopStream');
    if (btnStop) btnStop.disabled = true;
    try {
      const res = await fetch('/api/stream/stop', { method: 'POST' });
      const data = await res.json();
      this.showToast('Đã gửi lệnh dừng Stream.', 'info');
      this.updateStreamUI(data.status || { running: false });
    } catch (e) {
      this.showToast(`Lỗi: ${e.message}`, 'error');
    }
  }

  async updateStreamPresence() {
    const gameTitle = document.getElementById('streamGameTitle')?.value?.trim() || 'VALORANT';
    const gameId = document.getElementById('streamGameId')?.value?.trim() || '700136079562375258';
    const btn = document.getElementById('btnUpdateStreamPresence');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span>Đang cập nhật...</span>';
    }
    try {
      const res = await fetch('/api/stream/presence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameTitle, gameId })
      });
      const data = await res.json();
      if (data.success) {
        this.showToast(`🎮 Đã đổi trạng thái Stream sang game: "${data.gameTitle || gameTitle}"!`, 'success');
      } else {
        this.showToast(data.message || 'Không thể đổi tên game Stream.', 'error');
      }
    } catch (e) {
      this.showToast(`Lỗi: ${e.message}`, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<span>⚡ Đổi Game Stream</span>';
      }
    }
  }

  async ensureSpectating() {
    const btn = document.getElementById('btnEnsureSpectating');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span>Đang kích hoạt...</span>';
    }
    try {
      const res = await fetch('/api/stream/spectate', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        this.showToast(data.message || '🎉 Đã kích hoạt Opcode 20 (STREAM_WATCH) cho nick phụ vào danh sách Spectators!', data.reconnecting ? 'warn' : 'success');
      } else {
        this.showToast(data.message || 'Chưa thể kích hoạt Spectator cho nick phụ.', 'error');
      }
    } catch (e) {
      this.showToast(`Lỗi: ${e.message}`, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<span>👁️ Khán giả xem ngay</span>';
      }
    }
  }

  async checkpointStreamNow() {
    const btn = document.getElementById('btnStreamCheckpoint');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ Đang chốt...';
    }
    try {
      const res = await fetch('/api/stream/checkpoint', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        this.showToast(`✅ Đã chốt phiên #${data.checkpointsCount || 1} (${data.flushedSeconds || 0}s) lên Discord!`, 'success');
        if (data.status) this.updateStreamUI(data.status);
      } else {
        this.showToast(data.message || 'Chưa thể chốt phiên Stream lúc này.', 'warn');
      }
    } catch (e) {
      this.showToast(`Lỗi: ${e.message}`, 'error');
    } finally {
      if (btn) {
        btn.textContent = '↻ Chốt Phiên Ngay';
      }
    }
  }

  async checkStreamBadgeNow() {
    const btn = document.getElementById('btnCheckStreamBadge');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ Đang kiểm tra...';
    }
    try {
      const res = await fetch('/api/stream/badge-check');
      const data = await res.json();
      const statusEl = document.getElementById('streamProfileBadgeStatusText');
      if (!data.success) {
        this.showToast(data.message || 'Không thể kiểm tra Profile Discord.', 'error');
        return;
      }
      if (!data.analyticsEnabled) {
        this.showToast(
          '⚠️ CẢNH BÁO: Acc đang TẮT "Use data to personalize my Discord experience" trong Discord Data & Privacy -> Discord KHÔNG ghi nhận giờ Stream!',
          'error'
        );
      } else if (data.hasStreamingBadge && data.matchedBadge) {
        const tierName = data.matchedBadge.tier?.name || 'Active';
        const tierAt = data.matchedBadge.tier?.at || 1;
        this.showToast(`🏆 ĐÃ CÓ huy hiệu Stream: ${tierName} (${tierAt}h+)!`, 'success');
      } else {
        this.showToast(
          '✓ Data & Privacy đã BẬT! Profile chưa hiện huy hiệu (nếu vừa chốt phiên, chờ Discord xử lý lô 2–24h).',
          'info'
        );
      }
      if (statusEl) {
        if (data.hasStreamingBadge && data.matchedBadge) {
          const t = data.matchedBadge.tier;
          statusEl.className = 'text-[11px] text-[#05ffa1] font-mono text-right font-bold';
          statusEl.textContent = `🏆 ${t?.name || 'Stream'} (${t?.at || 1}h+)`;
        } else {
          statusEl.className = 'text-[11px] text-[#ffae00] font-mono text-right';
          statusEl.textContent = data.analyticsEnabled ? 'Chờ Discord duyệt lô' : 'Bị chặn (Privacy TẮT)';
        }
      }
    } catch (e) {
      this.showToast(`Lỗi kiểm tra huy hiệu: ${e.message}`, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '🔍 Check Huy Hiệu';
      }
    }
  }

  updateStreamUI(status) {
    if (!status) return;

    const btnStart = document.getElementById('btnStartStream');
    const btnStop = document.getElementById('btnStopStream');
    const badge = document.getElementById('streamStateBadge');
    const timer = document.getElementById('streamTimer');
    const loopInfo = document.getElementById('streamLoopInfo');
    const streamerIndicator = document.getElementById('streamerStatusIndicator');
    const viewerIndicator = document.getElementById('viewerStatusIndicator');
    const channelNameEl = document.getElementById('streamChannelName');

    if (status.running) {
      if (btnStart) {
        btnStart.disabled = true;
        btnStart.className = 'flex-1 bg-[#12141b] text-[#94a3b8] border border-[#8fb5d9]/25 py-3 text-xs font-bold uppercase cursor-not-allowed';
        btnStart.innerHTML = '<span>● Đang Stream 24/7</span>';
      }
      if (btnStop) {
        btnStop.disabled = false;
        btnStop.className = 'cp-btn-crimson cp-chamfer-sm px-5 py-3 text-xs uppercase cursor-pointer';
      }
      if (badge) {
        badge.className = 'text-xs font-mono px-3 py-1 bg-[#05ffa1]/15 text-[#05ffa1] border border-[#05ffa1]/45';
        badge.textContent = 'Đang phát Go Live';
      }
    } else {
      if (btnStart) {
        btnStart.disabled = false;
        btnStart.className = 'flex-1 cp-btn-yellow cp-chamfer-sm py-3 text-xs uppercase tracking-wider flex items-center justify-center space-x-2 cursor-pointer';
        btnStart.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg><span>Bắt đầu Treo Stream 24/7 (Headless)</span>';
      }
      if (btnStop) {
        btnStop.disabled = true;
        btnStop.className = 'disabled:opacity-40 disabled:cursor-not-allowed cp-btn-crimson cp-chamfer-sm px-5 py-3 text-xs uppercase';
      }
      if (badge) {
        badge.className = 'text-xs font-mono px-3 py-1 bg-[#191c26] text-[#94a3b8] border border-[#8fb5d9]/25';
        badge.textContent = 'Sẵn sàng';
      }
    }

    if (timer) {
      const totalSec = status.elapsedSeconds || 0;
      const hrs = String(Math.floor(totalSec / 3600)).padStart(2, '0');
      const mins = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
      const secs = String(totalSec % 60).padStart(2, '0');
      timer.textContent = `${hrs}:${mins}:${secs}`;
    }

    if (loopInfo) {
      if (status.lastError) {
        loopInfo.className = 'text-[11px] text-[#ff84ab] mt-1 font-mono break-words';
        loopInfo.textContent = status.lastError;
      } else if (status.running) {
        loopInfo.className = 'text-[11px] text-[#05ffa1] mt-1 font-mono cp-tabular';
        const rxInfo = typeof status.viewerVideoPacketsReceived === 'number' ? ` • RX: ${status.viewerVideoPacketsReceived}` : '';
        loopInfo.textContent = `Frames: ${status.videoFramesSent || 0} • TX: ${status.udpPacketsSent || 0}${rxInfo}`;
      } else {
        loopInfo.className = 'text-[11px] text-[#94a3b8] mt-1 font-mono';
        loopInfo.textContent = status.protocolSummary || 'Voice v8 • AEAD + DAVE Eco (2 FPS • <2 MB/h)';
      }
    }

    const encIndicator = document.getElementById('streamEncryptionIndicator');
    if (encIndicator) {
      if (status.rtcConnected) {
        const aead = status.encryptionMode || 'aead';
        const daveVer = status.daveProtocolVersion ?? 0;
        if (daveVer > 0 && status.daveCanEncrypt) {
          encIndicator.className = 'font-semibold text-[#05ffa1] font-mono text-right';
          encIndicator.textContent = `${aead} + DAVE v${daveVer} 🔒`;
        } else if (daveVer > 0) {
          encIndicator.className = 'font-semibold text-[#ff5c6c] font-mono text-right';
          encIndicator.textContent = `${aead} + DAVE v${daveVer} (MLS Sync...)`;
        } else {
          encIndicator.className = 'font-semibold text-[#8fb5d9] font-mono text-right';
          encIndicator.textContent = `${aead} (No DAVE)`;
        }
      } else if (status.running) {
        encIndicator.className = 'font-semibold text-[#ffae00] font-mono text-right';
        encIndicator.textContent = 'Đang bắt tay AEAD/DAVE...';
      } else {
        encIndicator.className = 'font-semibold text-[#94a3b8] font-mono text-right';
        encIndicator.textContent = 'Chờ kết nối';
      }
    }

    const daveDiagEl = document.getElementById('streamDaveDiagText');
    if (daveDiagEl) {
      const ds = status.daveStats;
      if (ds && status.rtcConnected) {
        const sReady = Boolean(status.daveReady ?? ds.daveReady);
        const sCanEnc = Boolean(status.daveCanEncrypt ?? ds.daveCanEncrypt);
        const daveVer = status.daveProtocolVersion ?? ds.daveProtocolVersion ?? 0;
        const vReady = status.viewerDaveReady ?? status.viewerDaveStats?.daveReady;
        const sState = sReady ? (sCanEnc ? 'EncryptOK' : 'Ready') : (daveVer > 0 ? 'MLS Sync' : 'Off');
        const vState = (status.viewerDaveStats || vReady !== undefined) ? (vReady ? 'OK' : 'Wait') : '--';
        daveDiagEl.className = `text-[11px] font-mono text-right ${sReady ? 'text-[#05ffa1]' : 'text-[#ff5c6c]'}`;
        daveDiagEl.textContent = `S:${sState}(KP:${ds.keyPackagesSent || 0},C:${ds.commitsHandled || 0},T:${ds.transitionsExecuted || 0}) • V:${vState}`;
      } else if (status.running) {
        daveDiagEl.className = 'text-[11px] text-[#ffae00] font-mono text-right';
        daveDiagEl.textContent = 'Đang trao đổi khóa MLS...';
      } else {
        daveDiagEl.className = 'text-[11px] text-[#94a3b8] font-mono text-right';
        daveDiagEl.textContent = '--';
      }
    }

    const scienceEl = document.getElementById('streamScienceStatusText');
    if (scienceEl) {
      if (status.analyticsEnabled === false) {
        scienceEl.className = 'text-[11px] text-[#ff5c6c] font-mono text-right font-bold';
        scienceEl.textContent = '⚠️ Privacy TẮT (ko tính giờ)';
      } else if (status.running) {
        const pv = status.streamPreviewUploaded ? 'Preview OK' : 'Chờ Preview';
        const scOk = status.lastScienceOk === true ? `${status.scienceEventsSent || 0} sk (204)` : (status.analyticsEnabled ? 'Đang gửi...' : 'Kiểm tra...');
        scienceEl.className = `text-[11px] font-mono text-right ${status.lastScienceOk ? 'text-[#05ffa1]' : 'text-[#ffae00]'}`;
        scienceEl.textContent = `${scOk} • ${pv}`;
      } else {
        scienceEl.className = 'text-[11px] text-[#94a3b8] font-mono text-right';
        scienceEl.textContent = '--';
      }
    }

    const cpEl = document.getElementById('streamCheckpointStatusText');
    if (cpEl) {
      if (status.running && status.nextCheckpointAt) {
        const remSec = Math.max(0, Math.floor((status.nextCheckpointAt - Date.now()) / 1000));
        const m = String(Math.floor(remSec / 60)).padStart(2, '0');
        const s = String(remSec % 60).padStart(2, '0');
        cpEl.className = 'text-[11px] text-[#05ffa1] font-mono text-right';
        cpEl.textContent = `Đã chốt: ${status.streamCheckpointsCount || 0} • Còn ${m}:${s}`;
      } else if (status.running) {
        cpEl.className = 'text-[11px] text-[#ffae00] font-mono text-right';
        cpEl.textContent = `Đã chốt: ${status.streamCheckpointsCount || 0}`;
      } else {
        cpEl.className = 'text-[11px] text-[#94a3b8] font-mono text-right';
        cpEl.textContent = '--';
      }
    }

    const badgeStatusEl = document.getElementById('streamProfileBadgeStatusText');
    if (badgeStatusEl && status.profileStreamingBadge !== undefined) {
      if (status.profileStreamingBadge) {
        const t = status.profileStreamingBadge.tier;
        badgeStatusEl.className = 'text-[11px] text-[#05ffa1] font-mono text-right font-bold';
        badgeStatusEl.textContent = `🏆 ${t?.name || 'Stream'} (${t?.at || 1}h+)`;
      } else if (status.analyticsEnabled === false) {
        badgeStatusEl.className = 'text-[11px] text-[#ff5c6c] font-mono text-right';
        badgeStatusEl.textContent = 'Bị chặn (Privacy TẮT)';
      } else if (status.badgeLastCheckedAt) {
        badgeStatusEl.className = 'text-[11px] text-[#ffae00] font-mono text-right';
        badgeStatusEl.textContent = 'Chờ Discord duyệt lô';
      }
    }

    const btnCp = document.getElementById('btnStreamCheckpoint');
    if (btnCp && btnCp.textContent !== '⏳ Đang chốt...') {
      btnCp.disabled = !(status.running && status.rtcConnected);
    }

    if (streamerIndicator) {
      if (status.streamerState === 'streaming') {
        streamerIndicator.className = 'font-semibold text-[#05ffa1] font-mono';
        streamerIndicator.textContent = status.rtcConnected ? '● Go Live RTC + DAVE' : '● Đang Stream Go Live';
      } else if (status.streamerState === 'reconnecting') {
        streamerIndicator.className = 'font-semibold text-[#ffae00] font-mono animate-pulse';
        streamerIndicator.textContent = '↻ Đang tự nối lại Streamer...';
      } else if (status.streamerState === 'connected') {
        streamerIndicator.className = 'font-semibold text-[#8fb5d9] font-mono';
        streamerIndicator.textContent = 'Đã vào phòng';
      } else if (status.streamerState === 'connecting' || status.streamerState === 'logging_in') {
        streamerIndicator.className = 'font-semibold text-[#ff5c6c] font-mono';
        streamerIndicator.textContent = 'Đang kết nối RTC...';
      } else if (status.streamerState === 'error') {
        streamerIndicator.className = 'font-semibold text-[#ff84ab] font-mono';
        streamerIndicator.textContent = 'Lỗi kết nối';
      } else {
        streamerIndicator.className = 'font-semibold text-[#94a3b8] font-mono';
        streamerIndicator.textContent = 'Chưa kết nối';
      }
    }

    if (viewerIndicator) {
      const vTag = status.viewerUsername ? `@${status.viewerUsername} ` : '';
      if (status.viewerState === 'watching' || status.viewerState === 'connected') {
        viewerIndicator.className = 'font-semibold text-[#05ffa1] font-mono';
        viewerIndicator.textContent = status.viewerRtcConnected
          ? `● ${vTag}Đang xem (RTC+DAVE)`
          : `● ${vTag}Đã vào làm khán giả`;
      } else if (status.viewerState === 'reconnecting') {
        viewerIndicator.className = 'font-semibold text-[#ffae00] font-mono animate-pulse';
        const attemptStr = status.viewerReconnectAttempts > 0 ? ` (#${status.viewerReconnectAttempts})` : '';
        viewerIndicator.textContent = `↻ ${vTag}Đang tự vào lại phòng${attemptStr}...`;
      } else if (status.viewerState === 'connecting' || status.viewerState === 'logging_in') {
        viewerIndicator.className = 'font-semibold text-[#ff5c6c] font-mono';
        viewerIndicator.textContent = 'Đang kết nối RTC...';
      } else if (status.viewerState === 'disabled') {
        viewerIndicator.className = 'font-semibold text-[#ff5c6c] font-mono';
        viewerIndicator.textContent = 'Chờ vào thủ công';
      } else if (status.viewerState === 'error') {
        viewerIndicator.className = 'font-semibold text-[#ff84ab] font-mono';
        viewerIndicator.textContent = 'Lỗi kết nối nick phụ';
      } else {
        viewerIndicator.className = 'font-semibold text-[#94a3b8] font-mono';
        viewerIndicator.textContent = 'Chưa vào phòng';
      }
    }

    if (status.running) {
      const chInput = document.getElementById('streamChannelId');
      if (chInput && !chInput.value.trim() && status.channelId) {
        chInput.value = status.channelId;
      }
      const viewerSelect = document.getElementById('streamViewerAccountSelect');
      if (viewerSelect && !viewerSelect.value && status.viewerUserId && Array.isArray(this.accounts)) {
        const matched = this.accounts.find(a => String(a.userId) === String(status.viewerUserId));
        if (matched) viewerSelect.value = matched.id;
      }
    }

    if (channelNameEl) {
      if (status.channelName || status.channelId) {
        channelNameEl.textContent = status.channelName || `#${status.channelId}`;
      } else {
        channelNameEl.textContent = 'Chưa chọn kênh';
      }
    }

    // Live Game Indicator
    const liveGameIndicator = document.getElementById('streamLiveGameIndicator');
    if (liveGameIndicator) {
      if (status.running) {
        liveGameIndicator.className = 'font-bold text-[#ff5c6c] font-mono';
        liveGameIndicator.textContent = status.gameTitle || 'VALORANT';
      } else {
        liveGameIndicator.className = 'font-semibold text-[#94a3b8] font-mono';
        liveGameIndicator.textContent = 'Chưa phát';
      }
    }

    // Spectator Count & List
    const specCountEl = document.getElementById('streamSpectatorCount');
    const specListEl = document.getElementById('streamSpectatorList');
    const specBadgeEl = document.getElementById('streamWatchStatusBadge');

    const specs = Array.isArray(status.spectators) ? status.spectators : [];
    const count = typeof status.spectatorCount === 'number' ? status.spectatorCount : specs.filter(s => s.isWatching || s.isViewerBot).length;
    const totalInRoom = typeof status.voiceMembersCount === 'number' ? status.voiceMembersCount : specs.length;

    if (specCountEl) {
      if (totalInRoom > count) {
        specCountEl.textContent = `${count} đang xem (${totalInRoom} trong phòng)`;
      } else {
        specCountEl.textContent = `${count} đang xem`;
      }
    }

    if (specBadgeEl) {
      if (status.running && count > 0) {
        specBadgeEl.className = 'text-[10px] text-[#05ffa1] font-mono flex items-center space-x-1';
        specBadgeEl.innerHTML = '<span class="w-1.5 h-1.5 bg-[#05ffa1] animate-pulse"></span><span>Đang tính giờ</span>';
      } else if (status.running) {
        specBadgeEl.className = 'text-[10px] text-[#ff5c6c] font-mono flex items-center space-x-1';
        specBadgeEl.innerHTML = '<span class="w-1.5 h-1.5 bg-[#ffaa00]"></span><span>Chờ người xem</span>';
      } else {
        specBadgeEl.className = 'text-[10px] text-[#94a3b8] font-mono';
        specBadgeEl.textContent = 'Ngoại tuyến';
      }
    }

    if (specListEl) {
      if (!status.running) {
        specListEl.innerHTML = '<div class="text-[11px] text-[#94a3b8] italic text-center py-2">Chưa bật luồng stream...</div>';
      } else if (specs.length === 0) {
        specListEl.innerHTML = '<div class="text-[11px] text-[#ff5c6c]/80 italic text-center py-2">Đang chờ tài khoản phụ / bạn bè vào xem...</div>';
      } else {
        specListEl.innerHTML = specs.map(s => {
          const safeName = this.escapeHtml(s.displayName || s.username || 'User');
          const safeUser = this.escapeHtml(s.username || s.displayName || 'user');
          const avatarUrl = s.avatar || 'https://cdn.discordapp.com/embed/avatars/0.png';
          const isBot = Boolean(s.isViewerBot);
          const isWatching = Boolean(s.isWatching || isBot);

          const badgeHtml = isBot
            ? '<span class="text-[10px] px-2 py-0.5 font-bold border bg-[#b86bff]/20 text-[#d6a4ff] border-[#b86bff]/40">🤖 Acc Phụ • Đang xem</span>'
            : isWatching
            ? `<button onclick="window.discordApp?.toggleSpectator('${s.id}')" title="Nhấn để đổi trạng thái" class="cursor-pointer text-[10px] px-2 py-0.5 font-bold border bg-[#05ffa1]/15 text-[#05ffa1] border-[#05ffa1]/40 hover:bg-[#05ffa1]/25 transition-colors">👁️ Đang xem stream</button>`
            : `<button onclick="window.discordApp?.toggleSpectator('${s.id}')" title="Nhấn để đánh dấu đang xem stream" class="cursor-pointer text-[10px] px-2 py-0.5 font-medium border bg-[#8fb5d9]/12 text-[#8fb5d9] border-[#8fb5d9]/35 hover:bg-[#8fb5d9]/20 transition-colors">🎧 Trong phòng thoại</button>`;

          const indicatorDot = isWatching
            ? '<span class="w-2 h-2 bg-[#05ffa1] animate-pulse" title="Đang xem stream"></span>'
            : '<span class="w-2 h-2 bg-[#8fb5d9]/70" title="Có mặt trong kênh thoại"></span>';

          return `
            <div class="flex items-center justify-between p-2 bg-[#12141b] border border-[#8fb5d9]/20">
              <div class="flex items-center space-x-2">
                <img src="${avatarUrl}" class="w-6 h-6 border border-[#8fb5d9]/35 object-cover" onerror="this.src='https://cdn.discordapp.com/embed/avatars/0.png'">
                <div class="flex flex-col">
                  <span class="text-xs font-bold text-[#f4f7fb] leading-none">${safeName}</span>
                  <span class="text-[10px] text-[#94a3b8] font-mono leading-none mt-0.5">@${safeUser}</span>
                </div>
              </div>
              <div class="flex items-center space-x-1.5">
                ${badgeHtml}
                ${indicatorDot}
              </div>
            </div>
          `;
        }).join('');
      }
    }
  }

  async toggleSpectator(userId) {
    if (!userId) return;
    try {
      const res = await fetch('/api/stream/spectator/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId })
      });
      const data = await res.json();
      if (data && data.success) {
        this.showToast(data.isWatching ? 'Đã đánh dấu tài khoản đang xem stream!' : 'Đã chuyển sang trạng thái trong phòng thoại!', 'info');
      }
    } catch (e) {
      console.error('toggleSpectator error:', e);
    }
  }

  // --- DISCORD QUESTS AUTOMATOR (MULTI-ACCOUNT, SAFE PACING, CONCURRENT) ---
  getSelectedQuestAccountId() {
    const select = document.getElementById('questAccountSelect');
    const val = select?.value || this.selectedQuestAccountId;
    if (val && (this.accounts || []).some(a => a.id === val)) {
      this.selectedQuestAccountId = val;
      return val;
    }
    const active = (this.accounts || []).find(a => a.isActive) || (this.accounts || [])[0];
    this.selectedQuestAccountId = active ? active.id : null;
    return this.selectedQuestAccountId;
  }

  formatQuestSeconds(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    if (s < 60) return `${s}s`;
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return `${mins}p ${String(rem).padStart(2, '0')}s`;
  }

  renderQuestMultiAccountStrip() {
    const strip = document.getElementById('questMultiAccountActivity');
    if (!strip) return;

    const activeRunners = Array.from(this.questRunnersByAccount.values()).filter(
      r => r && (r.activeCount + r.queuedCount > 0)
    );

    if (activeRunners.length === 0) {
      strip.classList.add('hidden');
      strip.innerHTML = '';
      return;
    }

    strip.classList.remove('hidden');
    strip.innerHTML =
      `<span class="text-[#8fb5d9] font-mono font-bold">⚡ ĐANG CÀY SONG SONG:</span>` +
      activeRunners.map(r => {
        const isCurrent = r.accountId === this.selectedQuestAccountId;
        const cls = isCurrent
          ? 'cp-btn-yellow cp-chamfer-sm'
          : 'bg-[#07080c] text-[#05ffa1] border-[#05ffa1]/40 hover:bg-[#05ffa1]/15';
        return `<button type="button" data-acc-id="${this.escapeHtml(r.accountId)}" class="btn-switch-quest-view px-2.5 py-1 border font-mono text-[11px] cursor-pointer transition-all ${cls}">@${this.escapeHtml(r.username || r.label)} (${r.activeCount + r.queuedCount} đang chạy)</button>`;
      }).join('');

    strip.querySelectorAll('.btn-switch-quest-view').forEach(btn => {
      btn.addEventListener('click', () => {
        const accId = btn.dataset.accId;
        if (!accId || accId === this.selectedQuestAccountId) return;
        this.selectedQuestAccountId = accId;
        const sel = document.getElementById('questAccountSelect');
        if (sel) sel.value = accId;
        this.selectedQuestIds.clear();
        this.loadQuests();
      });
    });
  }

  isLikelyVietnamBrowserTimezone() {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
      if (['Asia/Saigon', 'Asia/Ho_Chi_Minh', 'Asia/Bangkok', 'Asia/Phnom_Penh', 'Asia/Vientiane'].includes(tz)) {
        return true;
      }
      return new Date().getTimezoneOffset() === -420;
    } catch {
      return new Date().getTimezoneOffset() === -420;
    }
  }

  async tryAutoSyncVietnamQuests(accountId, { force = false } = {}) {
    const now = Date.now();
    const lastProbeAt = this._lastVnProbeByAccount.get(accountId) || 0;
    if (!force && now - lastProbeAt < 3500) {
      return null;
    }

    let probe;
    try {
      const probeRes = await fetch(`/api/quests/vn-probe-context?accountId=${encodeURIComponent(accountId)}`, {
        credentials: 'same-origin',
        cache: 'no-store'
      });
      if (!probeRes.ok) return null;
      probe = await probeRes.json();
    } catch {
      return null;
    }

    if (!probe || !probe.success || !probe.headers?.Authorization) {
      return null;
    }
    if (probe.regionMode !== 'vn_only' && !force) {
      return null;
    }

    const canAutoProbe =
      force ||
      probe.isVietnamIp === true ||
      (probe.isVietnamIp === null && this.isLikelyVietnamBrowserTimezone());

    if (!canAutoProbe) {
      if (probe.isVietnamIp === false) {
        this.lastVnProbeState = { status: 'foreign_ip', country: probe.clientCountry };
      }
      return null;
    }

    try {
      const discordRes = await fetch('https://discord.com/api/v9/quests/@me', {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        headers: probe.headers
      });

      if (discordRes.status === 401) {
        return null;
      }
      if (!discordRes.ok) {
        this.lastVnProbeState = { status: 'http_error', code: discordRes.status };
        return null;
      }

      const vnPayload = await discordRes.json();
      const syncRes = await fetch('/api/quests/vn-direct-sync', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountId,
          payload: vnPayload,
          syncSource: force ? 'browser_vn_manual' : 'browser_vn_auto'
        })
      });
      const syncedData = await syncRes.json();
      if (syncedData && syncedData.success) {
        this._lastVnProbeByAccount.set(accountId, Date.now());
        this.lastVnProbeState = {
          status: 'synced',
          country: probe.clientCountry || 'VN',
          at: Date.now()
        };
        return syncedData;
      }
      return null;
    } catch (err) {
      this.lastVnProbeState = {
        status: 'blocked_by_browser',
        error: err?.message || 'Blocked by browser shield'
      };
      return null;
    }
  }

  async getQuestRelayProbeContext(accountId) {
    const key = String(accountId || '');
    const cached = this._questRelayContextCache.get(key);
    if (cached && Date.now() - cached.fetchedAt < 4 * 60 * 1000) {
      return cached.probe;
    }
    const probeRes = await fetch(`/api/quests/vn-probe-context?accountId=${encodeURIComponent(key)}`, {
      credentials: 'same-origin',
      cache: 'no-store'
    });
    if (!probeRes.ok) return null;
    const probe = await probeRes.json();
    if (!probe?.success || !probe?.headers?.Authorization) return null;
    this._questRelayContextCache.set(key, { fetchedAt: Date.now(), probe });
    return probe;
  }

  async _claimQuestRelayRequest(requestId) {
    const lockKey = `samurai_qrelay_${requestId}`;
    const claimLocal = () => {
      try {
        if (localStorage.getItem(lockKey)) return false;
        localStorage.setItem(lockKey, this._tabRelayNonce);
        setTimeout(() => { try { localStorage.removeItem(lockKey); } catch {} }, 25000);
        return localStorage.getItem(lockKey) === this._tabRelayNonce;
      } catch {
        return true;
      }
    };
    if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
      return navigator.locks.request('samurai_qrelay_coord', async () => claimLocal());
    }
    return claimLocal();
  }

  async handleQuestRelayRequest(reqSpec) {
    if (!reqSpec?.requestId || !reqSpec?.accountId || !reqSpec?.url) return;
    if (!String(reqSpec.url).startsWith('https://discord.com/api/')) return;

    const claimed = await this._claimQuestRelayRequest(reqSpec.requestId);
    if (!claimed) return;

    const postRelayResult = async (payload) => {
      try {
        await fetch('/api/quests/relay-response', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestId: reqSpec.requestId, ...payload })
        });
      } catch {}
    };

    try {
      const probe = await this.getQuestRelayProbeContext(reqSpec.accountId);
      if (!probe) {
        await postRelayResult({ ok: false, status: 0, errorMessage: 'Missing relay probe headers' });
        return;
      }

      const method = String(reqSpec.method || 'POST').toUpperCase();
      const baseHeaders = reqSpec.useMobileProfile && probe.mobileHeaders ? probe.mobileHeaders : probe.headers;
      const discordRes = await fetch(reqSpec.url, {
        method,
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          ...baseHeaders,
          ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {})
        },
        ...(method !== 'GET' && reqSpec.body !== undefined ? { body: JSON.stringify(reqSpec.body) } : {})
      });

      let resData = {};
      try {
        const rawText = await discordRes.text();
        if (rawText) resData = JSON.parse(rawText);
      } catch {}

      if (discordRes.status === 401) {
        this._questRelayContextCache.delete(String(reqSpec.accountId));
      }

      const exposedHeaders = {};
      const retryAfter = discordRes.headers.get('retry-after');
      const resetAfter = discordRes.headers.get('x-ratelimit-reset-after');
      const isGlobalHdr = discordRes.headers.get('x-ratelimit-global');
      if (retryAfter) exposedHeaders['retry-after'] = retryAfter;
      if (resetAfter) exposedHeaders['x-ratelimit-reset-after'] = resetAfter;
      if (isGlobalHdr) exposedHeaders['x-ratelimit-global'] = isGlobalHdr;

      await postRelayResult({
        ok: discordRes.ok,
        status: discordRes.status,
        data: resData,
        headers: exposedHeaders
      });
    } catch (err) {
      await postRelayResult({
        ok: false,
        status: 0,
        errorMessage: err?.message || 'Browser CORS relay blocked'
      });
    }
  }

  async loadQuests({ forceVnProbe = false } = {}) {
    const grid = document.getElementById('questsGrid');
    const accountId = this.getSelectedQuestAccountId();
    if (!accountId) {
      if (grid) {
        grid.innerHTML = `<div class="col-span-full text-center py-8 text-amber-300 text-xs">⚠️ Chưa có Token Discord nào trong Két tài khoản. Vui lòng dán Token trước!</div>`;
      }
      return;
    }

    const seq = ++this._questLoadSeq;

    if (grid) {
      grid.innerHTML = `<div class="col-span-full text-center py-8 text-[#8fb5d9] text-xs font-mono"><div class="inline-block animate-spin h-6 w-6 rounded-full border-2 border-[#8fb5d9] border-t-transparent mb-2"></div><p>Đang quét hợp đồng nhiệm vụ Discord cho tài khoản đã chọn...</p></div>`;
    }

    try {
      const curMode =
        this.questRegionConfig?.regionMode ||
        document.getElementById('questRegionModeSelect')?.value ||
        'vn_only';
      let data = null;
      if (curMode === 'vn_only' || forceVnProbe) {
        data = await this.tryAutoSyncVietnamQuests(accountId, { force: forceVnProbe });
        if (seq !== this._questLoadSeq) return;
      }

      if (!data) {
        const res = await fetch(`/api/quests?accountId=${encodeURIComponent(accountId)}`);
        data = await res.json();
        if (seq !== this._questLoadSeq) return;
      }

      if (!data.success) {
        this.cachedQuests = [];
        this.questCounts = { uncompleted: 0, claimable: 0, claimed: 0, expired: 0, activeTotal: 0, total: 0 };
        this.updateQuestMetadataBadges(data);
        this.renderQuestsSummaryAndGrid();
        if (grid) {
          grid.innerHTML = `<div class="col-span-full text-center py-8 text-rose-400 text-xs">❌ ${this.escapeHtml(data.message || 'Lỗi tải danh sách Quests.')}</div>`;
        }
        return;
      }

      this.cachedQuests = Array.isArray(data.quests) ? data.quests : [];
      this.questCounts = data.counts || { uncompleted: 0, claimable: 0, claimed: 0, expired: 0, activeTotal: this.cachedQuests.length, total: this.cachedQuests.length };
      this.updateQuestMetadataBadges(data);
      if (data.runnerStatus) {
        this.questRunnersByAccount.set(accountId, data.runnerStatus);
      }

      // Drop selected IDs that are no longer uncompleted/supported
      const validIds = new Set(
        this.cachedQuests.filter(q => q.statusCategory === 'uncompleted' && q.supported).map(q => q.id)
      );
      for (const id of Array.from(this.selectedQuestIds)) {
        if (!validIds.has(id)) this.selectedQuestIds.delete(id);
      }

      this.renderAccountsVault();
      this.renderQuestsSummaryAndGrid();
      this.updateQuestRunnerUI();

      if (forceVnProbe && data.vnDirectSynced) {
        this.showToast(`🇻🇳 Đã tự động đồng bộ ${data.counts?.uncompleted ?? 0} nhiệm vụ theo IP Việt Nam!`, 'success');
      } else if (forceVnProbe && this.lastVnProbeState?.status === 'blocked_by_browser') {
        this.showToast('⚠️ Trình duyệt (AdBlock/Tracker Shield) đang chặn kết nối tới discord.com. Tắt khiên chặn cho trang này để lọc tự động!', 'warn');
      }
    } catch (e) {
      if (grid) {
        grid.innerHTML = `<div class="col-span-full text-center py-6 text-rose-400 text-xs">Lỗi tải Quests: ${this.escapeHtml(e.message)}</div>`;
      }
    }
  }

  handleQuestUpdate(payload) {
    if (!payload) return;
    if (payload.overview) {
      this.questOverview = payload.overview;
      (payload.overview.activeAccounts || []).forEach(r => {
        if (r && r.accountId) this.questRunnersByAccount.set(r.accountId, r);
      });
    }
    if (payload.runner && payload.accountId) {
      this.questRunnersByAccount.set(payload.accountId, payload.runner);
    }

    this.renderQuestMultiAccountStrip();

    const currentAccId = this.getSelectedQuestAccountId();
    if (!currentAccId || (payload.accountId && payload.accountId !== currentAccId)) {
      return;
    }

    const runner = this.questRunnersByAccount.get(currentAccId);
    let needReloadCatalog = false;
    let needFullRerender = false;

    if (runner && Array.isArray(runner.jobs) && this.cachedQuests.length > 0) {
      const jobMap = new Map(runner.jobs.map(j => [j.questId, j]));
      this.cachedQuests.forEach(q => {
        const job = jobMap.get(q.id);
        if (!job) return;
        const prevStatus = q.jobStatus || null;
        const wasClaimable = q.statusCategory === 'claimable' || q.statusCategory === 'claimed';
        q.jobStatus = job.status;
        q.currentSeconds = Math.max(q.currentSeconds || 0, job.currentSeconds || 0);
        q.progressPercent = job.progressPercent;
        q.etaSeconds = job.etaSeconds;
        q.jobError = job.error;
        if (prevStatus !== job.status) {
          needFullRerender = true;
        }
        if (job.completed && !wasClaimable) {
          q.statusCategory = 'claimable';
          q.completedAt = new Date().toISOString();
          q.progressPercent = 100;
          this.selectedQuestIds.delete(q.id);
          needReloadCatalog = true;
          needFullRerender = true;
        }
      });

      // Recompute live counts
      const c = { uncompleted: 0, claimable: 0, claimed: 0, expired: 0, activeTotal: 0, total: this.cachedQuests.length };
      this.cachedQuests.forEach(q => {
        if (c[q.statusCategory] !== undefined) c[q.statusCategory]++;
      });
      c.activeTotal = c.uncompleted + c.claimable + c.claimed;
      this.questCounts = c;
    }

    if (payload?.overview?.autopilot) {
      this.updateQuestAutopilotUI(payload.overview.autopilot);
    }
    this.updateQuestRunnerUI();
    if (needFullRerender) {
      this.renderQuestsSummaryAndGrid();
    } else {
      this.patchQuestCardsInPlace();
    }

    if (needReloadCatalog && !this._questRefreshDebounce) {
      this._questRefreshDebounce = setTimeout(() => {
        this._questRefreshDebounce = null;
        if (document.getElementById('tab-quests') && !document.getElementById('tab-quests').classList.contains('hidden')) {
          this.loadQuests();
        }
      }, 1400);
    }
  }

  updateQuestRunnerUI() {
    const accountId = this.getSelectedQuestAccountId();
    const runner = accountId ? this.questRunnersByAccount.get(accountId) : null;

    const banner = document.getElementById('questQueueBanner');
    const titleEl = document.getElementById('questQueueCurrentTitle');
    const countBadge = document.getElementById('questQueueCountBadge');
    const timeProgress = document.getElementById('questQueueTimeProgress');
    const progressBar = document.getElementById('questQueueProgressBar');
    const runningStatEl = document.getElementById('questStatRunning');
    const btnAuto = document.getElementById('btnAutoFarmAllQuests');

    const jobs = runner?.jobs || [];
    const activeJobs = jobs.filter(j => j.status === 'running' || j.status === 'enrolling');
    const queuedJobs = jobs.filter(j => j.status === 'queued');
    const activeTotal = activeJobs.length + queuedJobs.length;

    if (runningStatEl) {
      runningStatEl.textContent = String(activeTotal);
    }

    if (btnAuto) {
      if (activeTotal > 0) {
        btnAuto.innerHTML = `<span class="inline-block animate-spin mr-1">↻</span><span>[FARMING: ${activeTotal} NV]...</span>`;
      } else {
        btnAuto.innerHTML = `<span>⚡ Cày Tất Cả Chưa Xong</span>`;
      }
    }

    if (banner) {
      if (activeTotal > 0) {
        banner.classList.remove('hidden', 'border-[#05ffa1]/45', 'bg-[#05ffa1]/8');
        banner.classList.add('border-[#8fb5d9]/45', 'bg-[#8fb5d9]/6');
        const runningNames = activeJobs.map(j => `${j.questName} (${j.progressPercent}%)`).join(' • ');
        const avgPct = activeJobs.length > 0
          ? Math.round(activeJobs.reduce((acc, j) => acc + (j.progressPercent || 0), 0) / activeJobs.length)
          : 0;
        const maxEta = activeJobs.reduce((m, j) => Math.max(m, j.etaSeconds || 0), 0);

        if (titleEl) {
          titleEl.className = 'text-xs font-bold text-[#8fb5d9] uppercase tracking-wider font-mono';
          titleEl.textContent = `🚀 @${runner.username || ''} // ĐANG CÀY ${activeJobs.length} NHIỆM VỤ${queuedJobs.length > 0 ? ` (+${queuedJobs.length} CHỜ)` : ''}`;
        }
        if (countBadge) {
          countBadge.className = 'cp-chamfer-sm bg-[#8fb5d9]/15 text-[#8fb5d9] border border-[#8fb5d9]/45 px-2.5 py-0.5 text-[10px] font-bold font-mono cp-tabular shrink-0 whitespace-nowrap';
          countBadge.textContent = `⚡ ${activeJobs.length} SONG SONG • TB ${avgPct}%`;
        }
        if (timeProgress) {
          timeProgress.textContent = `${runningNames || 'Đang khởi tạo...'} • Ước tính xong phiên hiện tại: ~${this.formatQuestSeconds(maxEta)}`;
        }
        if (progressBar) {
          progressBar.className = 'cp-progress-fill h-full bg-gradient-to-r from-[#8fb5d9] to-[#ff2a3c] transition-all duration-700';
          progressBar.style.width = `${avgPct}%`;
        }
      } else if (jobs.some(j => j.status === 'completed')) {
        const doneCount = jobs.filter(j => j.status === 'completed').length;
        banner.classList.remove('hidden', 'border-[#8fb5d9]/45', 'bg-[#8fb5d9]/6');
        banner.classList.add('border-[#05ffa1]/45', 'bg-[#05ffa1]/8');
        if (titleEl) {
          titleEl.className = 'text-xs font-bold text-[#05ffa1] uppercase tracking-wider font-mono';
          titleEl.textContent = `✅ ĐÃ HOÀN THÀNH ${doneCount} NHIỆM VỤ (@${runner?.username || 'ACCOUNT'}) — DEAD-STOP 100%`;
        }
        if (countBadge) {
          countBadge.className = 'cp-chamfer-sm bg-[#05ffa1]/15 text-[#05ffa1] border border-[#05ffa1]/45 px-2.5 py-0.5 text-[10px] font-bold font-mono cp-tabular shrink-0 whitespace-nowrap';
          countBadge.textContent = `🛑 0 TIẾN TRÌNH NGẦM`;
        }
        if (timeProgress) timeProgress.textContent = `Đã ngắt sạch kết nối Gateway & dừng mọi bộ đếm (không gửi thêm bất kỳ request nào lên Discord). Bạn có thể bấm Nhận Thưởng!`;
        if (progressBar) {
          progressBar.className = 'cp-progress-fill h-full bg-[#05ffa1] transition-all duration-700';
          progressBar.style.width = '100%';
        }
      } else {
        banner.classList.add('hidden');
      }
    }
  }

  patchQuestCardsInPlace() {
    const grid = document.getElementById('questsGrid');
    if (!grid) return;

    this.updateQuestSelectionToolbar();

    // Update top counters
    const setText = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
    const counts = this.questCounts || { uncompleted: 0, claimable: 0, claimed: 0, expired: 0, activeTotal: 0, total: 0 };
    const activeTotal = counts.activeTotal ?? ((counts.uncompleted || 0) + (counts.claimable || 0) + (counts.claimed || 0));
    const doneTotal = (counts.claimable || 0) + (counts.claimed || 0);
    setText('questStatUncompleted', counts.uncompleted || 0);
    setText('questStatClaimable', counts.claimable || 0);
    setText('questStatTotal', `${doneTotal} / ${activeTotal}`);
    setText('qCountUncompleted', counts.uncompleted || 0);
    setText('qCountClaimable', counts.claimable || 0);
    setText('qCountClaimed', counts.claimed || 0);
    setText('qCountAll', activeTotal);
    setText('qCountExpired', counts.expired || 0);

    const questMap = new Map(this.cachedQuests.map(q => [q.id, q]));
    grid.querySelectorAll('[data-quest-card]').forEach(card => {
      const qid = card.dataset.questCard;
      const q = questMap.get(qid);
      if (!q) return;
      const pctEl = card.querySelector('.q-progress-text');
      const barEl = card.querySelector('.q-progress-bar');
      const statusEl = card.querySelector('.q-status-pill');
      const btnArea = card.querySelector('.q-action-area');

      const pct = q.progressPercent || 0;
      const isActiveJob = q.jobStatus === 'running' || q.jobStatus === 'enrolling' || q.jobStatus === 'queued';
      if (pctEl) {
        const etaStr = isActiveJob && q.etaSeconds > 0 ? ` • còn ~${this.formatQuestSeconds(q.etaSeconds)}` : '';
        pctEl.textContent = `${this._formatQuestProgressText(q, q.currentSeconds, q.targetSeconds)} (${pct}%)${etaStr}`;
      }
      if (barEl) {
        barEl.style.width = `${pct}%`;
      }
      if (statusEl) {
        statusEl.innerHTML = this._buildQuestStatusPillHtml(q);
      }
      if (btnArea && q.jobStatus) {
        const curState = btnArea.dataset.renderedState || '';
        const targetState = `${q.statusCategory}:${q.jobStatus}`;
        if (curState !== targetState) {
          btnArea.dataset.renderedState = targetState;
          btnArea.innerHTML = this._buildQuestActionBtnHtml(q);
          this._bindSingleCardButtons(btnArea);
        }
      }
    });
  }

  updateQuestSelectionToolbar() {
    const selCountEl = document.getElementById('questSelectedCount');
    const btnSel = document.getElementById('btnStartSelectedQuests');
    const btnSelectAll = document.getElementById('btnSelectAllQuests');
    const eligibleIds = this.cachedQuests
      .filter(q => q.statusCategory === 'uncompleted' && q.supported && q.jobStatus !== 'running' && q.jobStatus !== 'enrolling' && q.jobStatus !== 'queued')
      .map(q => q.id);

    const count = this.selectedQuestIds.size;
    if (selCountEl) selCountEl.textContent = String(count);
    if (btnSel) {
      btnSel.disabled = count === 0;
      btnSel.className = count > 0
        ? 'cp-btn-cyan cp-chamfer-sm px-3.5 py-2 text-xs uppercase cursor-pointer'
        : 'cp-btn-cyan cp-chamfer-sm px-3.5 py-2 text-xs uppercase opacity-45 cursor-not-allowed';
    }
    if (btnSelectAll) {
      const allSelected = eligibleIds.length > 0 && eligibleIds.every(id => this.selectedQuestIds.has(id));
      btnSelectAll.textContent = allSelected ? '⬜ Bỏ chọn tất cả' : '☑️ Chọn tất cả';
    }
  }

  _buildQuestStatusPillHtml(q) {
    if (q.jobStatus === 'running') {
      return '<span class="px-2 py-0.5 bg-[#8fb5d9]/15 text-[#8fb5d9] border border-[#8fb5d9]/45 text-[10px] font-mono font-bold animate-pulse">● ĐANG CÀY</span>';
    }
    if (q.jobStatus === 'enrolling') {
      return '<span class="px-2 py-0.5 bg-[#ffaa00]/15 text-[#ffaa00] border border-[#ffaa00]/45 text-[10px] font-mono font-bold">↻ ĐANG NHẬN</span>';
    }
    if (q.jobStatus === 'queued') {
      return '<span class="px-2 py-0.5 bg-[#191c26] text-[#8fb5d9] border border-[#8fb5d9]/35 text-[10px] font-mono font-bold">⏳ HÀNG CHỜ</span>';
    }
    if (q.statusCategory === 'claimed') {
      return '<span class="px-2 py-0.5 bg-[#05ffa1]/12 text-[#05ffa1] border border-[#05ffa1]/35 text-[10px] font-mono font-bold">✓ ĐÃ NHẬN</span>';
    }
    if (q.statusCategory === 'claimable') {
      return '<span class="px-2 py-0.5 bg-[#05ffa1]/20 text-[#05ffa1] border border-[#05ffa1]/60 text-[10px] font-mono font-bold">🎁 XONG 100%</span>';
    }
    if (q.statusCategory === 'expired') {
      return '<span class="px-2 py-0.5 bg-[#12141b] text-[#94a3b8] border border-[#94a3b8]/30 text-[10px] font-mono font-bold">HẾT HẠN</span>';
    }
    return '<span class="px-2 py-0.5 bg-[#ffaa00]/12 text-[#ffaa00] border border-[#ffaa00]/40 text-[10px] font-mono font-bold">CHƯA XONG</span>';
  }

  _buildQuestActionBtnHtml(q) {
    const isVnMode = (this.questRegionConfig?.regionMode || 'vn_only') === 'vn_only';
    const vnExcludeBtn = isVnMode && !this.questRegionConfig?.hasVnAllowlist && q.statusCategory === 'uncompleted'
      ? `<button type="button" class="btn-exclude-quest-vn px-2.5 py-2 text-[11px] font-mono font-semibold bg-[#07080c] hover:bg-[#ff2e63]/20 text-[#94a3b8] hover:text-[#ff5c8d] border border-[#8fb5d9]/25 hover:border-[#ff2e63]/45 transition-all cursor-pointer flex-shrink-0" title="Ẩn nhiệm vụ không có ở Việt Nam" data-id="${this.escapeHtml(q.id)}">🚫 Ngoài VN</button>`
      : '';

    if (q.statusCategory === 'claimed') {
      return `<button disabled class="w-full bg-[#07080c] text-[#94a3b8] py-2 text-xs font-mono font-semibold border border-[#8fb5d9]/20 cursor-not-allowed">✓ Đã nhận ${this.escapeHtml(q.rewardName)}</button>`;
    }
    if (q.statusCategory === 'claimable') {
      return `<button type="button" class="btn-claim-quest w-full cp-btn-emerald cp-chamfer-sm py-2 text-xs uppercase tracking-wider cursor-pointer" data-id="${this.escapeHtml(q.id)}">🎁 Nhận Thưởng (${this.escapeHtml(q.rewardName)})</button>`;
    }
    if (q.statusCategory === 'expired') {
      return `<button disabled class="w-full bg-[#07080c] text-[#94a3b8] py-2 text-xs font-mono font-semibold border border-[#94a3b8]/20 cursor-not-allowed">Chiến dịch đã kết thúc</button>`;
    }
    if (!q.supported) {
      const lockedBtn = `<button disabled class="flex-1 w-full bg-[#07080c] text-[#94a3b8] py-2 text-xs font-semibold border border-[#8fb5d9]/20 cursor-not-allowed truncate px-2">🔒 ${this.escapeHtml(q.unsupportedReason || 'Chưa hỗ trợ')}</button>`;
      return vnExcludeBtn ? `<div class="flex items-center gap-2">${lockedBtn}${vnExcludeBtn}</div>` : lockedBtn;
    }
    if (q.jobStatus === 'running' || q.jobStatus === 'enrolling' || q.jobStatus === 'queued') {
      return `<button type="button" class="btn-stop-single-quest w-full cp-btn-crimson cp-chamfer-sm py-2 text-xs uppercase cursor-pointer" data-id="${this.escapeHtml(q.id)}">⏹ Dừng nhiệm vụ này</button>`;
    }
    const label = q.isVideo
      ? `▶️ Cày Video (${this.formatQuestSeconds(q.targetSeconds - q.currentSeconds)})`
      : `▶️ Cày Game (${Math.max(1, Math.ceil((q.targetSeconds - q.currentSeconds) / 60))} phút)`;
    const mainBtn = `<button type="button" class="btn-farm-single-quest flex-1 w-full cp-btn-yellow cp-chamfer-sm py-2 text-xs uppercase tracking-wide cursor-pointer" data-id="${this.escapeHtml(q.id)}">${label}</button>`;
    return vnExcludeBtn ? `<div class="flex items-center gap-2">${mainBtn}${vnExcludeBtn}</div>` : mainBtn;
  }

  _bindSingleCardButtons(scopeEl) {
    scopeEl.querySelectorAll('.btn-farm-single-quest').forEach(btn => {
      btn.addEventListener('click', () => {
        this.startQuestsByIds([btn.dataset.id]);
      });
    });
    scopeEl.querySelectorAll('.btn-stop-single-quest').forEach(btn => {
      btn.addEventListener('click', () => {
        this.stopQuestFarm(btn.dataset.id);
      });
    });
    scopeEl.querySelectorAll('.btn-claim-quest').forEach(btn => {
      btn.addEventListener('click', () => {
        this.claimQuestReward(btn.dataset.id);
      });
    });
    scopeEl.querySelectorAll('.btn-exclude-quest-vn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.excludeQuestFromVn(btn.dataset.id);
      });
    });
  }

  renderQuestsSummaryAndGrid() {
    const grid = document.getElementById('questsGrid');
    if (!grid) return;

    const counts = this.questCounts || { uncompleted: 0, claimable: 0, claimed: 0, expired: 0, activeTotal: 0, total: 0 };
    const setText = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
    const activeTotal = counts.activeTotal ?? ((counts.uncompleted || 0) + (counts.claimable || 0) + (counts.claimed || 0));
    const doneTotal = (counts.claimable || 0) + (counts.claimed || 0);

    setText('questStatUncompleted', counts.uncompleted || 0);
    setText('questStatClaimable', counts.claimable || 0);
    setText('questStatTotal', `${doneTotal} / ${activeTotal}`);
    setText('qCountUncompleted', counts.uncompleted || 0);
    setText('qCountClaimable', counts.claimable || 0);
    setText('qCountClaimed', counts.claimed || 0);
    setText('qCountAll', activeTotal);
    setText('qCountExpired', counts.expired || 0);

    const badge = document.getElementById('sidebarQuestBadge');
    if (badge) {
      badge.textContent = counts.total > 0 ? `${counts.uncompleted} mở` : 'Orbs';
    }

    const orbsEl = document.getElementById('questStatOrbsReady');
    if (orbsEl) {
      const quests = Array.isArray(this.cachedQuests) ? this.cachedQuests : [];
      const openOrbs = quests
        .filter(q => q.statusCategory === 'uncompleted' || q.statusCategory === 'claimable')
        .reduce((acc, q) => acc + (Number(q.rewardOrbs) || 0), 0);
      const claimOrbs = quests
        .filter(q => q.statusCategory === 'claimable')
        .reduce((acc, q) => acc + (Number(q.rewardOrbs) || 0), 0);
      orbsEl.textContent = claimOrbs > 0
        ? `✨ ${claimOrbs.toLocaleString('vi-VN')} Orbs chờ nhận • ${openOrbs.toLocaleString('vi-VN')} Orbs tổng mở`
        : `✨ ${openOrbs.toLocaleString('vi-VN')} Orbs tiềm năng`;
    }

    document.querySelectorAll('.quest-filter-btn').forEach(btn => {
      const active = btn.dataset.qfilter === this.questFilter;
      btn.className = active
        ? 'quest-filter-btn cp-btn-yellow cp-chamfer-sm px-3 py-1.5 font-bold cursor-pointer'
        : 'quest-filter-btn bg-[#07080c] text-[#94a3b8] border border-[#8fb5d9]/25 px-3 py-1.5 hover:text-[#8fb5d9] transition-all cursor-pointer';
    });

    let filtered = this.cachedQuests || [];
    if (this.questFilter === 'all') {
      filtered = filtered.filter(q => q.statusCategory !== 'expired');
    } else {
      filtered = filtered.filter(q => q.statusCategory === this.questFilter);
    }

    this.updateQuestSelectionToolbar();

    if (filtered.length === 0) {
      const emptyMsg = this.questFilter === 'uncompleted'
        ? 'Tài khoản này không còn nhiệm vụ nào chưa hoàn thành!'
        : (this.questFilter === 'expired'
            ? 'Không có nhiệm vụ nào đã hết hạn trong lịch sử 30 ngày.'
            : 'Không có nhiệm vụ nào trong mục lọc này.');
      grid.innerHTML = `<div class="col-span-full text-center py-10 text-[#94a3b8] text-xs cp-card">${emptyMsg}</div>`;
      return;
    }

    const taskLabelMap = {
      WATCH_VIDEO: '🎬 Xem Video',
      WATCH_VIDEO_ON_MOBILE: '📱 Video Mobile',
      PLAY_ON_DESKTOP: '🎮 Chơi Game Desktop',
      PLAY_ACTIVITY: '🕹️ Hoạt Động',
      STREAM_ON_DESKTOP: '📺 Stream Desktop',
      ACHIEVEMENT_IN_ACTIVITY: '🧩 Mini-Game Activity',
      ACHIEVEMENT_IN_GAME: '🏆 Thành Tựu Game',
      PLAY_ON_XBOX: '🎮 Xbox',
      PLAY_ON_PLAYSTATION: '🎮 PlayStation',
    };

    grid.innerHTML = filtered.map(q => {
      const isSelected = this.selectedQuestIds.has(q.id);
      const isActiveJob = q.jobStatus === 'running' || q.jobStatus === 'enrolling' || q.jobStatus === 'queued';
      const canCheck = q.statusCategory === 'uncompleted' && q.supported && !isActiveJob;
      const expStr = q.expiresAt
        ? `Hết hạn ${new Date(q.expiresAt).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' })}`
        : '';
      const taskBadge = taskLabelMap[q.taskType] || q.taskType;
      const syncedTag = q.isSynced
        ? '<span class="px-1.5 py-0.5 bg-[#05ffa1]/15 text-[10px] font-mono font-bold text-[#05ffa1] border border-[#05ffa1]/40">🛰️ SYNC</span>'
        : '';
      const pct = q.progressPercent || 0;
      const etaStr = isActiveJob && q.etaSeconds > 0 ? ` • còn ~${this.formatQuestSeconds(q.etaSeconds)}` : '';

      const borderCls = isActiveJob
        ? 'border-[#8fb5d9] shadow-[0_0_24px_rgba(143, 181, 217,0.2)] cp-reticle'
        : (isSelected ? 'border-[#ff2a3c] shadow-[0_0_20px_rgba(230, 25, 46,0.14)] cp-reticle' : 'border-[#8fb5d9]/25 hover:border-[#8fb5d9]/65');

      const heroHtml = q.heroImage
        ? `<div class="relative h-32 bg-[#07080c] overflow-hidden border-b border-[#8fb5d9]/25">
             <img src="${this.escapeHtml(q.heroImage)}" alt="" class="w-full h-full object-cover opacity-85" onerror="this.parentElement.style.display='none'">
             <div class="absolute inset-0 bg-gradient-to-t from-[#12141b] via-transparent to-black/45"></div>
             <div class="absolute top-2 left-2 flex items-center space-x-1.5">
               <span class="px-2 py-0.5 bg-[#07080c]/85 text-[10px] font-mono font-bold text-[#8fb5d9] border border-[#8fb5d9]/40">${taskBadge}</span>
               ${syncedTag}
             </div>
             ${q.rewardOrbs ? `<div class="absolute top-2 right-2 px-2.5 py-0.5 bg-[#ffaa00] text-[#050507] text-[10px] font-mono font-bold cp-chamfer-sm shadow">+${q.rewardOrbs} ORBS</div>` : ''}
           </div>`
        : `<div class="px-4 pt-3 flex items-center justify-between">
             <div class="flex items-center space-x-1.5">
               <span class="px-2 py-0.5 bg-[#07080c] text-[10px] font-mono font-bold text-[#8fb5d9] border border-[#8fb5d9]/35">${taskBadge}</span>
               ${syncedTag}
             </div>
             ${q.rewardOrbs ? `<span class="px-2.5 py-0.5 bg-[#ffaa00] text-[#050507] text-[10px] font-mono font-bold cp-chamfer-sm">+${q.rewardOrbs} ORBS</span>` : ''}
           </div>`;

      return `
        <div data-quest-card="${this.escapeHtml(q.id)}" class="cp-card ${borderCls} overflow-hidden flex flex-col justify-between transition-all">
          ${heroHtml}
          <div class="p-4 flex-1 flex flex-col justify-between space-y-3">
            <div class="space-y-1.5">
              <div class="flex items-start justify-between gap-2">
                <label class="flex items-start space-x-2 ${canCheck ? 'cursor-pointer' : ''} flex-1 min-w-0">
                  ${canCheck
                    ? `<input type="checkbox" class="quest-select-cb mt-1 w-4 h-4 accent-[#ff2a3c] flex-shrink-0 cursor-pointer" data-id="${this.escapeHtml(q.id)}" ${isSelected ? 'checked' : ''}>`
                    : ''}
                  <div class="min-w-0">
                    <h3 class="text-sm font-bold text-[#f4f7fb] leading-snug line-clamp-2">${this.escapeHtml(q.questName)}</h3>
                    <div class="text-[11px] text-[#94a3b8] truncate mt-0.5 font-mono">
                      <span>${this.escapeHtml(q.publisher)}</span>
                      ${expStr ? `<span class="mx-1">•</span><span>${expStr}</span>` : ''}
                    </div>
                  </div>
                </label>
                <div class="q-status-pill flex-shrink-0">${this._buildQuestStatusPillHtml(q)}</div>
              </div>

              <p class="text-xs text-[#dce4f0]/80 leading-relaxed line-clamp-2">${this.escapeHtml(q.taskDescription)}</p>
              <div class="text-[11px] text-[#ff5c6c] font-mono font-semibold">🎁 Phần thưởng: ${this.escapeHtml(q.rewardName)}</div>
            </div>

            <div class="space-y-2.5 pt-1">
              <div class="space-y-1">
                <div class="flex items-center justify-between text-[11px] font-mono text-[#94a3b8]">
                  <span>TIẾN ĐỘ</span>
                  <span class="q-progress-text text-[#8fb5d9] cp-tabular">${this._formatQuestProgressText(q, q.currentSeconds, q.targetSeconds)} (${pct}%)${etaStr}</span>
                </div>
                <div class="w-full cp-progress-track h-2">
                  <div class="q-progress-bar h-full cp-progress-fill" style="width: ${pct}%"></div>
                </div>
              </div>

              ${q.jobError ? `<div class="text-[11px] text-[#ff5c8d] font-mono break-words">❌ ${this.escapeHtml(q.jobError)}</div>` : ''}

              <div class="q-action-area" data-rendered-state="${q.statusCategory}:${q.jobStatus || 'idle'}">
                ${this._buildQuestActionBtnHtml(q)}
              </div>
            </div>
          </div>
        </div>
      `;
    }).join('');

    grid.querySelectorAll('.quest-select-cb').forEach(cb => {
      cb.addEventListener('change', () => {
        const id = cb.dataset.id;
        if (cb.checked) this.selectedQuestIds.add(id);
        else this.selectedQuestIds.delete(id);
        this.updateQuestSelectionToolbar();
      });
    });
    this._bindSingleCardButtons(grid);
  }

  toggleSelectAllUncompletedQuests() {
    const eligibleIds = this.cachedQuests
      .filter(q => q.statusCategory === 'uncompleted' && q.supported && q.jobStatus !== 'running' && q.jobStatus !== 'enrolling' && q.jobStatus !== 'queued')
      .map(q => q.id);
    if (eligibleIds.length === 0) return;

    const allSelected = eligibleIds.every(id => this.selectedQuestIds.has(id));
    if (allSelected) {
      this.selectedQuestIds.clear();
    } else {
      eligibleIds.forEach(id => this.selectedQuestIds.add(id));
    }
    this.renderQuestsSummaryAndGrid();
  }

  async startQuestsByIds(questIds) {
    const accountId = this.getSelectedQuestAccountId();
    if (!accountId) {
      this.showToast('Vui lòng chọn tài khoản Discord cần cày nhiệm vụ.', 'error');
      return;
    }
    if (!Array.isArray(questIds) || questIds.length === 0) {
      this.showToast('Chưa có nhiệm vụ hợp lệ nào được chọn.', 'warn');
      return;
    }

    const speedProfile = document.getElementById('questSpeedProfileSelect')?.value || 'safe_human';
    const maxConcurrent = parseInt(document.getElementById('questMaxConcurrentSelect')?.value || '1', 10) || 1;
    const autoClaim = Boolean(document.getElementById('questAutoClaimToggle')?.checked);

    try {
      const res = await fetch('/api/quests/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId, questIds, speedProfile, maxConcurrent, autoClaim })
      });
      const data = await res.json();
      if (!data.success) {
        this.showToast(data.message || 'Không thể khởi chạy nhiệm vụ.', 'error');
        return;
      }
      if (data.runner) {
        this.handleQuestUpdate({ accountId, runner: data.runner });
      }
      this.showToast(`🚀 Đã đưa ${data.queuedIds.length} nhiệm vụ vào tiến trình cày (chống phát hiện)!`, 'success');
    } catch (e) {
      this.showToast(`Lỗi khởi chạy Quests: ${e.message}`, 'error');
    }
  }

  startSelectedQuests() {
    const ids = Array.from(this.selectedQuestIds);
    this.startQuestsByIds(ids);
  }

  startAutoFarmAllQuests() {
    const ids = this.cachedQuests
      .filter(q => q.statusCategory === 'uncompleted' && q.supported && q.jobStatus !== 'running' && q.jobStatus !== 'enrolling' && q.jobStatus !== 'queued')
      .map(q => q.id);
    if (ids.length === 0) {
      this.showToast('Tài khoản này không còn nhiệm vụ chưa xong nào cần cày.', 'info');
      return;
    }
    this.startQuestsByIds(ids);
  }

  async stopQuestFarm(questId = null) {
    const accountId = this.getSelectedQuestAccountId();
    if (!accountId) return;

    try {
      const res = await fetch('/api/quests/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId, questId })
      });
      const data = await res.json();
      if (data.success) {
        if (data.runner) {
          this.handleQuestUpdate({ accountId, runner: data.runner });
        }
        this.showToast(questId ? '⏹ Đã dừng nhiệm vụ đã chọn.' : '⏹ Đã dừng toàn bộ nhiệm vụ trên tài khoản này.', 'warn');
        await this.loadQuests();
      }
    } catch (e) {
      this.showToast(`Lỗi dừng Quests: ${e.message}`, 'error');
    }
  }

  async claimQuestReward(questId) {
    const accountId = this.getSelectedQuestAccountId();
    if (!accountId || !questId) return;

    this.showToast('🎁 Đang gửi yêu cầu nhận phần thưởng...', 'info');
    try {
      const res = await fetch('/api/quests/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId, questId })
      });
      const data = await res.json();
      if (data.success) {
        this.showToast('🎉 Nhận phần thưởng thành công!', 'success');
        await this.loadQuests();
      } else if (data.captchaRequired) {
        this.showToast(data.message, 'warn');
      } else {
        this.showToast(`Lỗi nhận thưởng: ${data.message || 'Không rõ'}`, 'error');
      }
    } catch (e) {
      this.showToast(`Lỗi nhận thưởng: ${e.message}`, 'error');
    }
  }

  updateQuestMetadataBadges(data = {}) {
    const buildBadge = document.getElementById('questBuildBadge');
    if (buildBadge && data.clientBuildNumber) {
      buildBadge.textContent = `Build #${data.clientBuildNumber}`;
      buildBadge.classList.remove('hidden');
    }

    const syncedCount = Number(data.syncedCount || 0);
    const syncedBadge = document.getElementById('questSyncedBadge');
    const clearBtn = document.getElementById('btnClearQuestSync');
    if (syncedBadge) {
      if (syncedCount > 0) {
        syncedBadge.textContent = `${syncedCount} đã đồng bộ`;
        syncedBadge.classList.remove('hidden');
      } else {
        syncedBadge.classList.add('hidden');
      }
    }
    if (clearBtn) {
      clearBtn.classList.toggle('hidden', syncedCount === 0);
    }

    if (data.regionConfig) {
      this.questRegionConfig = data.regionConfig;
    }
    const rc = this.questRegionConfig || { regionMode: 'vn_only', hasVnAllowlist: false, vnAllowedCount: 0, vnBlockedCount: 0 };
    const regionSel = document.getElementById('questRegionModeSelect');
    if (regionSel && document.activeElement !== regionSel) {
      regionSel.value = rc.regionMode || 'vn_only';
    }

    const hiddenUncompleted = Number(data.hiddenOutOfRegionUncompleted || 0);
    const regionStatusEl = document.getElementById('questRegionStatusBadge');
    if (regionStatusEl) {
      if (rc.regionMode === 'all') {
        regionStatusEl.className = 'text-[11px] font-mono text-[#ffaa00] bg-[#ffaa00]/10 border border-[#ffaa00]/40 px-2.5 py-1';
        regionStatusEl.textContent = '🌍 Đang hiện tất cả khu vực (gồm cả US từ server Render)';
      } else if (rc.hasVnAllowlist) {
        regionStatusEl.className = 'text-[11px] font-mono text-[#05ffa1] bg-[#05ffa1]/10 border border-[#05ffa1]/40 px-2.5 py-1';
        if (hiddenUncompleted > 0) {
          regionStatusEl.textContent = `🇻🇳 Đã lọc tự động Khu Vực Việt Nam (${rc.vnAllowedCount} nguồn VN • đã ẩn ${hiddenUncompleted} quest ngoài VN)`;
        } else if (data.vnDirectSynced) {
          regionStatusEl.textContent = `🇻🇳 Tự động lọc đúng IP Việt Nam (${rc.vnAllowedCount} nguồn VN • 0 quảng cáo Mỹ)`;
        } else {
          regionStatusEl.textContent = `🇻🇳 Đã lọc chỉ Khu Vực Việt Nam (${rc.vnAllowedCount} nguồn VN)`;
        }
      } else if (this.lastVnProbeState?.status === 'blocked_by_browser') {
        regionStatusEl.className = 'text-[11px] font-mono text-[#ffae00] bg-[#ffae00]/10 border border-[#ffae00]/40 px-2.5 py-1';
        regionStatusEl.textContent = '⚠️ Trình duyệt chặn kết nối tới discord.com — Tắt AdBlock/Khiên trang này hoặc dùng Console';
      } else if (this.lastVnProbeState?.status === 'foreign_ip') {
        regionStatusEl.className = 'text-[11px] font-mono text-[#ffae00] bg-[#ffae00]/10 border border-[#ffae00]/40 px-2.5 py-1';
        regionStatusEl.textContent = `🌏 Đang truy cập từ IP ${this.lastVnProbeState.country || 'nước ngoài'} — Chưa ghi đè vùng VN`;
      } else if (rc.vnBlockedCount > 0) {
        regionStatusEl.className = 'text-[11px] font-mono text-[#8fb5d9] bg-[#8fb5d9]/10 border border-[#8fb5d9]/40 px-2.5 py-1';
        regionStatusEl.textContent = `🇻🇳 Đã ẩn thủ công ${hiddenUncompleted || rc.vnBlockedCount} quest ngoài VN • Bấm Đồng Bộ Tự Động IP VN`;
      } else {
        regionStatusEl.className = 'text-[11px] font-mono text-[#ffaa00] bg-[#ffaa00]/10 border border-[#ffaa00]/40 px-2.5 py-1';
        regionStatusEl.textContent = '⚠️ Chế độ Chỉ VN bật — Bấm Đồng Bộ Tự Động IP VN để lọc sạch quảng cáo Mỹ';
      }
    }

    const resetBtn = document.getElementById('btnResetVnRegion');
    if (resetBtn) {
      resetBtn.classList.toggle('hidden', !rc.hasVnAllowlist && !rc.vnBlockedCount);
    }

    const vnNotice = document.getElementById('questVnSetupNotice');
    if (vnNotice) {
      vnNotice.classList.toggle('hidden', rc.regionMode !== 'vn_only' || Boolean(rc.hasVnAllowlist));
      const vnDesc = document.getElementById('questVnSetupDesc');
      if (vnDesc && this.lastVnProbeState?.status === 'blocked_by_browser') {
        vnDesc.innerHTML = '🛡️ Trình duyệt (như <strong class="text-[#ff5c6c]">Opera GX AdBlock / Tracker Shield</strong> hoặc tiện ích chặn quảng cáo) vừa chặn kết nối tới <code class="text-[#8fb5d9]">discord.com</code>. Hãy tắt khiên chặn cho trang web này rồi bấm <strong class="text-[#ff5c6c]">⚡ Đồng Bộ Tự Động IP VN</strong> để lọc hoàn toàn tự động — hoặc dùng cách dán Console dự phòng bên dưới.';
      }
    }

    this.renderQuestRestrictionBanner(data);
  }

  renderQuestRestrictionBanner(data = {}) {
    const alertEl = document.getElementById('questRestrictionAlert');
    if (!alertEl) return;

    const nowMs = Date.now();
    const suspendedUntil = data.questAccessSuspendedUntil;
    const enrollBlockedUntil = data.questEnrollmentBlockedUntil;

    if (suspendedUntil && new Date(suspendedUntil).getTime() > nowMs) {
      const endStr = new Date(suspendedUntil).toLocaleString('vi-VN');
      alertEl.className = 'p-4 border text-xs font-semibold leading-relaxed bg-[#ff2e63]/15 border-[#ff2e63]/55 text-[#ffd1df]';
      alertEl.textContent = `🚨 Tài khoản này đang bị Discord tạm đình chỉ quyền Nhiệm Vụ đến ${endStr}. Tool đã tự động khóa cày trên tài khoản này để bảo vệ nick — bạn có thể chuyển sang tài khoản khác ở ô chọn bên trên!`;
      return;
    }

    if (enrollBlockedUntil && new Date(enrollBlockedUntil).getTime() > nowMs) {
      const endStr = new Date(enrollBlockedUntil).toLocaleString('vi-VN');
      alertEl.className = 'p-4 border text-xs font-semibold leading-relaxed bg-[#ffae00]/15 border-[#ffae00]/45 text-[#fff2c2]';
      alertEl.textContent = `⏳ Tài khoản này đang trong thời gian chờ nhận nhiệm vụ mới đến ${endStr}.`;
      return;
    }

    alertEl.className = 'hidden p-4 border text-xs font-medium leading-relaxed';
    alertEl.textContent = '';
  }

  async setQuestRegionMode(regionMode) {
    const accountId = this.getSelectedQuestAccountId();
    try {
      const res = await fetch('/api/quests/region', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId, regionMode })
      });
      const data = await res.json();
      if (data.success) {
        if (data.regionConfig) {
          this.questRegionConfig = data.regionConfig;
        }
        if (regionMode === 'vn_only') {
          await this.loadQuests({ forceVnProbe: true });
          this.showToast('🇻🇳 Đã chuyển sang chế độ Chỉ Khu Vực Việt Nam.', 'info');
          return;
        }
        if (Array.isArray(data.quests)) {
          this.cachedQuests = data.quests;
          this.questCounts = data.counts || this.questCounts;
          this.selectedQuestIds.clear();
          this.updateQuestMetadataBadges(data);
          this.renderQuestsSummaryAndGrid();
          this.updateQuestRunnerUI();
        } else {
          this.updateQuestMetadataBadges(data);
          await this.loadQuests();
        }
        this.showToast('🌍 Đã chuyển sang chế độ Tất Cả Khu Vực.', 'info');
      }
    } catch (e) {
      this.showToast(`Lỗi đổi khu vực: ${e.message}`, 'error');
    }
  }

  async excludeQuestFromVn(questId) {
    const accountId = this.getSelectedQuestAccountId();
    if (!questId) return;
    try {
      const res = await fetch('/api/quests/region/exclude', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId, questId, exclude: true })
      });
      const data = await res.json();
      if (data.success) {
        this.selectedQuestIds.delete(questId);
        if (Array.isArray(data.quests)) {
          this.cachedQuests = data.quests;
          this.questCounts = data.counts || this.questCounts;
          this.updateQuestMetadataBadges(data);
          this.renderQuestsSummaryAndGrid();
          this.updateQuestRunnerUI();
        } else {
          await this.loadQuests();
        }
        this.showToast('🚫 Đã ẩn nhiệm vụ này khỏi khu vực Việt Nam trên mọi tài khoản.', 'info');
      }
    } catch (e) {
      this.showToast(`Lỗi ẩn nhiệm vụ: ${e.message}`, 'error');
    }
  }

  async resetQuestVnFilter() {
    const accountId = this.getSelectedQuestAccountId();
    try {
      const res = await fetch('/api/quests/region', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId, clearAllowlist: true })
      });
      const data = await res.json();
      if (data.success) {
        this._lastVnProbeByAccount.clear();
        this.lastVnProbeState = null;
        if (Array.isArray(data.quests)) {
          this.cachedQuests = data.quests;
          this.questCounts = data.counts || this.questCounts;
          this.updateQuestMetadataBadges(data);
          this.renderQuestsSummaryAndGrid();
          this.updateQuestRunnerUI();
        } else {
          await this.loadQuests();
        }
        this.showToast('🧹 Đã đặt lại bộ lọc danh sách nhiệm vụ Việt Nam.', 'info');
      }
    } catch (e) {
      this.showToast(`Lỗi đặt lại bộ lọc: ${e.message}`, 'error');
    }
  }

  async copyQuestExtractorSnippet(fallbackInputId = 'questSyncInput') {
    const snippet = `(() => { let wp; window.webpackChunkdiscord_app.push([[Symbol()], {}, r => wp = r]); window.webpackChunkdiscord_app.pop(); const s = Object.values(wp.c).map(m => m?.exports?.A || m?.exports?.Z || m?.exports?.default).find(x => x?.quests instanceof Map && typeof x.getQuest === 'function'); if (!s) return console.error('Hãy mở tab Nhiệm Vụ (discord.com/quest-home) trước!'); const now = Date.now(); const payload = { vnSnapshot: true, vnQuestIds: [...s.quests.keys()], quests: [...s.quests.values()].filter(q => !q?.config?.expiresAt || new Date(q.config.expiresAt).getTime() > now) }; const json = JSON.stringify(payload); if (typeof copy === 'function') copy(json); else navigator.clipboard.writeText(json); console.log('✅ Đã copy ' + payload.vnQuestIds.length + ' Quest ID vùng Việt Nam! Quay lại Web Tool dán để khóa.'); })();`;
    try {
      await navigator.clipboard.writeText(snippet);
      this.showToast('📋 Đã copy lệnh quét Quest VN! Mở discord.com/quest-home → F12 → Console → Dán Enter, rồi copy kết quả dán vào ô bên dưới.', 'success');
    } catch {
      const inputEl = document.getElementById(fallbackInputId) || document.getElementById('questSyncInput');
      if (inputEl) {
        inputEl.value = snippet;
        inputEl.select();
      }
      this.showToast('⚠️ Trình duyệt chặn Copy tự động. Đã đặt sẵn lệnh vào ô nhập để bạn bấm Ctrl+C.', 'warn');
    }
  }

  async submitQuestSync(inputId = 'questSyncInput', btnId = 'btnSubmitQuestSync', mode = 'vn_lock') {
    const accountId = this.getSelectedQuestAccountId();
    const inputEl = document.getElementById(inputId);
    const rawInput = inputEl ? inputEl.value.trim() : '';

    if (!accountId) {
      this.showToast('Vui lòng chọn tài khoản Discord trước khi đồng bộ.', 'error');
      return;
    }
    if (!rawInput) {
      this.showToast('Vui lòng dán kết quả từ Discord Console hoặc Link nhiệm vụ trước.', 'warn');
      inputEl?.focus();
      return;
    }

    const btn = document.getElementById(btnId);
    const origBtnText = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '↻ Đang đồng bộ...';
    }

    try {
      const res = await fetch('/api/quests/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId, rawInput, mode })
      });
      const data = await res.json();
      if (!data.success) {
        this.showToast(data.message || 'Đồng bộ thất bại.', 'error');
        return;
      }

      if (inputEl) inputEl.value = '';
      this.cachedQuests = Array.isArray(data.quests) ? data.quests : [];
      this.questCounts = data.counts || this.questCounts;
      this.selectedQuestIds.clear();
      this.updateQuestMetadataBadges(data);
      this.renderQuestsSummaryAndGrid();
      this.updateQuestRunnerUI();
      this.showToast(
        `🇻🇳 Đã đồng bộ & khóa vùng Việt Nam (${data.counts?.uncompleted ?? 0} nhiệm vụ chưa xong • đã ẩn ${data.hiddenOutOfRegionUncompleted || 0} quest nước ngoài)!`,
        'success'
      );
    } catch (e) {
      this.showToast(`Lỗi đồng bộ Quests: ${e.message}`, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origBtnText || '🇻🇳 Đồng Bộ & Chỉ Hiện Việt Nam';
      }
    }
  }

  async clearQuestSync() {
    const accountId = this.getSelectedQuestAccountId();
    if (!accountId) return;
    try {
      const res = await fetch('/api/quests/sync/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId })
      });
      const data = await res.json();
      if (data.success) {
        this.cachedQuests = Array.isArray(data.quests) ? data.quests : [];
        this.questCounts = data.counts || this.questCounts;
        this.updateQuestMetadataBadges(data);
        this.renderQuestsSummaryAndGrid();
        this.showToast('🧹 Đã xóa dữ liệu nhiệm vụ đồng bộ thủ công của tài khoản này.', 'info');
      }
    } catch (e) {
      this.showToast(`Lỗi xóa đồng bộ: ${e.message}`, 'error');
    }
  }

  _buildLogRow(log) {
    let displayTime = '';
    if (log?.timestamp) {
      displayTime = new Date(log.timestamp).toLocaleTimeString('vi-VN', { hour12: false });
    } else if (log?.time) {
      displayTime = log.time;
    } else {
      displayTime = new Date().toLocaleTimeString('vi-VN', { hour12: false });
    }
    const level = this.escapeHtml(log?.level || 'INFO');
    const div = document.createElement('div');
    div.className = 'log-entry';
    div.innerHTML = `
      <span class="text-[#94a3b8] font-mono cp-tabular text-[11px] select-none">[${this.escapeHtml(displayTime)}]</span>
      <span class="log-badge badge-${level}">${level}</span>
      <span class="flex-1 font-mono text-xs text-[#dce4f0]">${this.escapeHtml(log?.message || '')}</span>
    `;
    return div;
  }

  // --- TERMINAL & LOGS ---
  appendLog(log, live = true) {
    this.logs.push(log);
    if (this.logs.length > 300) {
      this.logs.shift();
    }
    this.updateLogCount();

    if (!this.matchesLogFilter(log)) return;
    const container = document.getElementById('terminalOutput');
    if (!container) return;
    container.appendChild(this._buildLogRow(log));
    if (live && this.autoScroll) this.scrollToBottom();
  }

  matchesLogFilter(log, filter = this.activeLogFilter) {
    const f = String(filter || 'ALL').toUpperCase();
    if (f === 'ALL') return true;
    const msg = String(log?.message || '');
    const lvl = String(log?.level || '').toUpperCase();
    if (f === 'ERROR') return lvl === 'ERROR' || lvl === 'WARN';
    if (f === 'QUEST') return lvl === 'QUEST' || /quest|nhiệm vụ|orbs|autopilot|video|heartbeat/i.test(msg);
    if (f === 'STREAM') return /stream|dave|rtc|go live|khán giả|viewer|webrtc|udp|h\.264/i.test(msg);
    if (f === 'STEAM') return /steam|asf|farm/i.test(msg);
    if (f === 'PLAYTIME') return /playtime|cày giờ|afk|diversity|bơm/i.test(msg);
    return true;
  }

  rerenderLogs() {
    document.querySelectorAll('.log-filter-btn').forEach(btn => {
      const isActive = (btn.dataset.logfilter || 'ALL') === this.activeLogFilter;
      btn.className = isActive
        ? 'log-filter-btn cp-btn-yellow px-2.5 py-1 text-[10px] font-mono font-bold cursor-pointer'
        : 'log-filter-btn bg-[#07080c] hover:bg-[#191c26] text-[#94a3b8] hover:text-white px-2.5 py-1 text-[10px] font-mono border border-[#8fb5d9]/20 cursor-pointer';
    });

    const container = document.getElementById('terminalOutput');
    if (container) {
      container.innerHTML = '';
      this.logs.forEach(log => {
        if (!this.matchesLogFilter(log)) return;
        container.appendChild(this._buildLogRow(log));
      });
      if (this.autoScroll) this.scrollToBottom();
    }
    this.updateLogCount();
  }

  updateLogCount() {
    const badge = document.getElementById('logCounterBadge');
    if (!badge) return;
    if (!this.activeLogFilter || this.activeLogFilter === 'ALL') {
      badge.textContent = `${this.logs.length} events`;
    } else {
      const shown = this.logs.filter(l => this.matchesLogFilter(l)).length;
      badge.textContent = `${shown}/${this.logs.length} events`;
    }
  }

  scrollToBottom() {
    const el = document.getElementById('terminalOutput');
    if (el) el.scrollTop = el.scrollHeight;
  }

  clearLogs() {
    fetch('/api/logs/clear', { method: 'POST' });
  }

  _isCountBasedQuestTask(taskType) {
    return taskType === 'ACHIEVEMENT_IN_ACTIVITY' || taskType === 'ACHIEVEMENT_IN_GAME';
  }

  _formatQuestProgressText(q, curSec, targetSec) {
    const cur = Number.isFinite(curSec) ? curSec : (Number(q?.currentSeconds) || 0);
    const target = Number.isFinite(targetSec) ? targetSec : (Number(q?.targetSeconds) || 0);
    if (this._isCountBasedQuestTask(q?.taskType)) {
      return `${Math.floor(cur)} / ${Math.floor(target)} mục tiêu`;
    }
    return `${this.formatQuestSeconds(cur)} / ${this.formatQuestSeconds(target)}`;
  }

  async loadQuestAutopilot() {
    try {
      const res = await fetch('/api/quests/autopilot');
      if (!res.ok) return;
      const data = await res.json();
      if (data.success && data.autopilot) {
        this.questAutopilot = data.autopilot;
        this.updateQuestAutopilotUI(data.autopilot);
      }
    } catch (_) {}
  }

  updateQuestAutopilotUI(autopilot, { preserveControls = false } = {}) {
    if (!autopilot) return;
    this.questAutopilot = autopilot;
    const badge = document.getElementById('questAutopilotStatusBadge');
    const toggle = document.getElementById('questAutopilotEnabledToggle');
    const intervalSel = document.getElementById('questAutopilotIntervalSelect');
    const autoClaimChk = document.getElementById('questAutopilotAutoClaimToggle');
    const lastScanEl = document.getElementById('questAutopilotLastScanText');

    if (!preserveControls) {
      if (toggle) toggle.checked = Boolean(autopilot.enabled);
      if (intervalSel && autopilot.intervalMinutes) intervalSel.value = String(autopilot.intervalMinutes);
      if (autoClaimChk) autoClaimChk.checked = Boolean(autopilot.autoClaim);
    }

    if (badge) {
      if (autopilot.scanning) {
        badge.className = 'text-[10px] font-mono px-2 py-0.5 bg-[#8fb5d9]/20 text-[#8fb5d9] border border-[#8fb5d9]/45 animate-pulse';
        badge.textContent = 'ĐANG QUÉT...';
      } else if (autopilot.enabled) {
        const hrs = Math.round((Number(autopilot.intervalMinutes) || 180) / 60);
        badge.className = 'text-[10px] font-mono px-2 py-0.5 bg-[#05ffa1]/15 text-[#05ffa1] border border-[#05ffa1]/45';
        badge.textContent = `BẬT • ${hrs}H/LẦN`;
      } else {
        badge.className = 'text-[10px] font-mono px-2 py-0.5 bg-[#191c26] text-[#94a3b8] border border-[#8fb5d9]/25';
        badge.textContent = 'TẮT';
      }
    }

    if (lastScanEl) {
      const lastStr = autopilot.lastScanAt ? new Date(autopilot.lastScanAt).toLocaleString('vi-VN') : 'Chưa có';
      const nextStr = autopilot.enabled && autopilot.nextScanAt
        ? ` • Lần tới: ${new Date(autopilot.nextScanAt).toLocaleTimeString('vi-VN', { hour12: false })}`
        : '';
      const sum = autopilot.lastSummary;
      const sumStr = sum ? ` • Lần trước: +${sum.queuedJobs || 0} quest (${sum.scannedAccounts || 0} acc)` : '';
      lastScanEl.textContent = `Tự động quét & cày quest hợp lệ (giữ bộ lọc VN & Hard-Stop 100%). Quét gần nhất: ${lastStr}${nextStr}${sumStr}`;
    }
  }

  async saveQuestAutopilot({ scanNow = null, silent = false } = {}) {
    const enabled = Boolean(document.getElementById('questAutopilotEnabledToggle')?.checked);
    const intervalMinutes = parseInt(document.getElementById('questAutopilotIntervalSelect')?.value, 10) || 180;
    const autoClaim = Boolean(document.getElementById('questAutopilotAutoClaimToggle')?.checked);
    const wasDisabled = !this.questAutopilot?.enabled;

    try {
      const res = await fetch('/api/quests/autopilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          intervalMinutes,
          autoClaim,
          speedProfile: this.getSelectedQuestSpeedProfile?.() || 'safe_human',
          maxConcurrent: this.getSelectedQuestConcurrency?.() || 1,
          scanNow: scanNow !== null ? Boolean(scanNow) : (enabled && wasDisabled),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        if (!silent) this.showToast(data.message || 'Không lưu được Quest Autopilot.', 'error');
        return false;
      }
      this.updateQuestAutopilotUI(data.autopilot);
      if (!silent) {
        this.showToast(enabled ? '🤖 Đã bật Quest Autopilot 24/7!' : '⏸️ Đã tắt Quest Autopilot.', 'success');
      }
      return true;
    } catch (e) {
      if (!silent) this.showToast(`Lỗi lưu Autopilot: ${e.message}`, 'error');
      return false;
    }
  }

  async runAutopilotScanNow() {
    const btn = document.getElementById('btnRunAutopilotScanNow');
    if (btn) btn.disabled = true;
    try {
      const toggleChecked = Boolean(document.getElementById('questAutopilotEnabledToggle')?.checked);
      if (toggleChecked && !this.questAutopilot?.enabled) {
        await this.saveQuestAutopilot({ scanNow: false, silent: true });
      }
      const res = await fetch('/api/quests/autopilot/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return this.showToast(data.message || 'Không thể quét Quest ngay lúc này.', 'warn');
      }
      if (data.autopilot) this.updateQuestAutopilotUI(data.autopilot);
      const queued = data.summary?.queuedJobs || 0;
      const scanned = data.summary?.scannedAccounts || 0;
      this.showToast(`🤖 Quét xong ${scanned} tài khoản: khởi chạy ${queued} nhiệm vụ mới!`, 'success');
      await this.loadQuests();
    } catch (e) {
      this.showToast(`Lỗi quét Autopilot: ${e.message}`, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async loadNotificationsConfig() {
    try {
      const res = await fetch('/api/notifications/config');
      if (!res.ok) return;
      const data = await res.json();
      if (data.success && data.config) {
        this.notificationsConfig = data.config;
        this.updateNotificationsUI(data.config);
      }
    } catch (_) {}
  }

  updateNotificationsUI(cfg) {
    if (!cfg) return;
    this.notificationsConfig = cfg;
    const badge = document.getElementById('webhookStatusBadge');
    const preview = document.getElementById('webhookMaskedPreview');
    const enabledToggle = document.getElementById('webhookEnabledToggle');
    const evtQuest = document.getElementById('webhookEvtQuest');
    const evtToken = document.getElementById('webhookEvtToken');
    const evtRestrict = document.getElementById('webhookEvtRestrict');
    const evtStream = document.getElementById('webhookEvtStream');

    if (enabledToggle) enabledToggle.checked = Boolean(cfg.enabled);
    if (evtQuest) evtQuest.checked = cfg.events?.questCompleted !== false;
    if (evtToken) evtToken.checked = cfg.events?.tokenExpired !== false;
    if (evtRestrict) evtRestrict.checked = cfg.events?.questRestricted !== false;
    if (evtStream) evtStream.checked = cfg.events?.streamAlert !== false;
    if (preview) preview.textContent = cfg.hasWebhook ? (cfg.maskedUrl || 'Đã mã hóa AES') : 'Chưa lưu';

    if (badge) {
      if (cfg.hasWebhook && cfg.enabled) {
        badge.className = 'text-[11px] font-mono px-2.5 py-1 bg-[#05ffa1]/15 text-[#05ffa1] border border-[#05ffa1]/45 shrink-0';
        badge.textContent = 'Đang bật 24/7';
      } else if (cfg.hasWebhook) {
        badge.className = 'text-[11px] font-mono px-2.5 py-1 bg-[#e6192e]/15 text-[#ff5c6c] border border-[#ff2a3c]/45 shrink-0';
        badge.textContent = 'Đã lưu (Đang tắt)';
      } else {
        badge.className = 'text-[11px] font-mono px-2.5 py-1 bg-[#191c26] text-[#94a3b8] border border-[#8fb5d9]/30 shrink-0';
        badge.textContent = 'Chưa cấu hình';
      }
    }
  }

  async saveNotificationsConfig() {
    const urlInput = document.getElementById('webhookUrlInput');
    const rawUrl = urlInput ? urlInput.value.trim() : '';
    const enabled = Boolean(document.getElementById('webhookEnabledToggle')?.checked);
    const events = {
      questCompleted: Boolean(document.getElementById('webhookEvtQuest')?.checked),
      tokenExpired: Boolean(document.getElementById('webhookEvtToken')?.checked),
      questRestricted: Boolean(document.getElementById('webhookEvtRestrict')?.checked),
      streamAlert: Boolean(document.getElementById('webhookEvtStream')?.checked),
    };

    try {
      const payload = { enabled, events };
      if (rawUrl) payload.webhookUrl = rawUrl;
      const res = await fetch('/api/notifications/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return this.showToast(data.message || 'Lưu Webhook thất bại.', 'error');
      }
      if (urlInput) urlInput.value = '';
      this.updateNotificationsUI(data.config);
      this.showToast('🔔 Đã lưu & mã hóa Discord Webhook URL!', 'success');
    } catch (e) {
      this.showToast(`Lỗi lưu Webhook: ${e.message}`, 'error');
    }
  }

  async testWebhookNotification() {
    const btn = document.getElementById('btnTestWebhook');
    if (btn) btn.disabled = true;
    try {
      const res = await fetch('/api/notifications/test', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return this.showToast(data.message || 'Gửi test thất bại.', 'error');
      }
      this.showToast(data.message || 'Đã gửi test Webhook!', 'success');
    } catch (e) {
      this.showToast(`Lỗi test Webhook: ${e.message}`, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async clearWebhookNotification() {
    try {
      const res = await fetch('/api/notifications/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clearWebhook: true, enabled: false }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const urlInput = document.getElementById('webhookUrlInput');
        if (urlInput) urlInput.value = '';
        this.updateNotificationsUI(data.config);
        this.showToast('🗑️ Đã xóa Discord Webhook khỏi tài khoản.', 'info');
      }
    } catch (e) {
      this.showToast(`Lỗi xóa Webhook: ${e.message}`, 'error');
    }
  }

  // --- TOKEN MODAL ---
  openTokenModal(prefillLabel = '', forUsername = '') {
    const modal = document.getElementById('tokenModal');
    if (!modal) return;
    modal.classList.remove('hidden');
    const alertBox = document.getElementById('tokenModalAlert');
    if (alertBox) {
      if (forUsername) {
        alertBox.className = 'cp-chamfer-sm text-xs p-3 border font-mono bg-[#e6192e]/10 border-[#ff2a3c]/45 text-[#ffb8c0] block mb-2';
        alertBox.textContent = `🔑 Dán Token Discord mới cho @${forUsername} để thay thế Token đã hết hạn (401).`;
      } else {
        alertBox.classList.add('hidden');
      }
    }
    const labelInput = document.getElementById('inputAccountLabel');
    if (labelInput) labelInput.value = prefillLabel || '';
    const input = document.getElementById('inputUserToken');
    if (input) {
      input.value = '';
      setTimeout(() => input.focus(), 60);
    }
  }

  closeTokenModal() {
    const modal = document.getElementById('tokenModal');
    if (!modal) return;
    modal.classList.add('hidden');
  }

  // --- EVENT LISTENERS ---
  setupEventListeners() {
    // Global Event Delegation for Login Modal
    document.addEventListener('click', (e) => {
      if (e.target.closest('#btnLoginModal') || e.target.closest('.btn-open-login')) {
        e.preventDefault();
        this.openTokenModal();
      }
      if (e.target.id === 'tokenModal') this.closeTokenModal();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeTokenModal();
    });

    const tokenInput = document.getElementById('inputUserToken');
    if (tokenInput) {
      tokenInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          document.getElementById('btnSubmitToken')?.click();
        }
      });
    }

    // Cyberpunk FX Mode Toggle (Max / Lite)
    document.getElementById('btnToggleCyberFx')?.addEventListener('click', () => this.toggleCyberFx());

    // Unified Main Navigation Switcher (Desktop Sidebar + Mobile Quick Strip synced two-way)
    const DESKTOP_TAB_ACTIVE = 'tab-btn active w-full px-3 py-2.5 font-bold text-xs transition-all flex items-center justify-between text-[#f4f7fb] bg-gradient-to-r from-[#e6192e]/22 via-[#ff2a3c]/8 to-transparent border-l-4 border-[#ff2a3c] border-y border-r border-[#ff2a3c]/40 text-left cursor-pointer group';
    const DESKTOP_TAB_ADMIN_ACTIVE = 'tab-btn active w-full px-3 py-2.5 font-bold text-xs transition-all flex items-center justify-between text-[#f4f7fb] bg-gradient-to-r from-[#ff2e63]/22 via-[#ff2e63]/8 to-transparent border-l-4 border-[#ff2e63] border-y border-r border-[#ff2e63]/45 text-left cursor-pointer group';
    const DESKTOP_TAB_IDLE = 'tab-btn w-full px-3 py-2.5 font-bold text-xs transition-all flex items-center justify-between text-[#94a3b8] hover:text-[#f4f7fb] hover:bg-[#191c26]/85 border border-transparent hover:border-[#ff2a3c]/30 text-left cursor-pointer group';
    const DESKTOP_TAB_ADMIN_IDLE = 'tab-btn w-full px-3 py-2.5 font-bold text-xs transition-all flex items-center justify-between text-[#94a3b8] hover:text-[#f4f7fb] hover:bg-[#ff2e63]/12 border border-transparent hover:border-[#ff2e63]/40 text-left cursor-pointer group';

    const MOBILE_TAB_ACTIVE = 'mobile-tab-btn active shrink-0 px-3 py-1.5 text-[11px] font-bold bg-[#e6192e] text-white border border-[#ff2a3c] cp-chamfer-sm whitespace-nowrap cursor-pointer';
    const MOBILE_TAB_ADMIN_ACTIVE = 'mobile-tab-btn active shrink-0 px-3 py-1.5 text-[11px] font-bold bg-[#ff2e63] text-white border border-[#ff2e63] cp-chamfer-sm whitespace-nowrap cursor-pointer';
    const MOBILE_TAB_IDLE = 'mobile-tab-btn shrink-0 px-3 py-1.5 text-[11px] font-bold bg-[#12141b] text-[#94a3b8] border border-[#8fb5d9]/25 cp-chamfer-sm whitespace-nowrap cursor-pointer';
    const MOBILE_TAB_ADMIN_IDLE = 'mobile-tab-btn shrink-0 px-3 py-1.5 text-[11px] font-bold bg-[#ff2e63]/15 text-[#ff84ab] border border-[#ff2e63]/40 cp-chamfer-sm whitespace-nowrap cursor-pointer';

    const activateMainTab = (targetTab) => {
      if (!targetTab) return;

      document.querySelectorAll('.tab-btn').forEach(b => {
        const isHidden = b.classList.contains('hidden');
        const isAdminBtn = b.dataset.tab === 'tab-admin';
        const isTarget = b.dataset.tab === targetTab;
        const cls = isTarget
          ? (isAdminBtn ? DESKTOP_TAB_ADMIN_ACTIVE : DESKTOP_TAB_ACTIVE)
          : (isAdminBtn ? DESKTOP_TAB_ADMIN_IDLE : DESKTOP_TAB_IDLE);
        b.className = isHidden ? `${cls} hidden` : cls;
      });

      document.querySelectorAll('.mobile-tab-btn').forEach(m => {
        const isHidden = m.classList.contains('hidden');
        const isAdminBtn = m.dataset.mobileTab === 'tab-admin';
        const isTarget = m.dataset.mobileTab === targetTab;
        const cls = isTarget
          ? (isAdminBtn ? MOBILE_TAB_ADMIN_ACTIVE : MOBILE_TAB_ACTIVE)
          : (isAdminBtn ? MOBILE_TAB_ADMIN_IDLE : MOBILE_TAB_IDLE);
        m.className = isHidden ? `${cls} hidden` : cls;
        if (isTarget && !isHidden) {
          m.scrollIntoView({ inline: 'center', block: 'nearest' });
        }
      });

      document.querySelectorAll('.tab-content').forEach(c => c.classList.add('hidden'));
      document.getElementById(targetTab)?.classList.remove('hidden');

      // Tab-specific loaders
      if (targetTab === 'tab-quests') {
        this.renderAccountsVault();
        this.loadQuests();
        this.loadQuestAutopilot();
      }
      if (targetTab === 'tab-friends') this.loadFriends();
      if (targetTab === 'tab-servers') this.loadServers();
      if (targetTab === 'tab-security') {
        this.renderAccountsVault();
        this.loadNotificationsConfig();
      }
      if (targetTab === 'tab-steam') {
        this.loadSteamStatus();
      }
      if (targetTab === 'tab-admin') {
        this.loadAdminOverview();
      }
    };

    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => activateMainTab(btn.dataset.tab));
    });

    document.querySelectorAll('.mobile-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => activateMainTab(btn.dataset.mobileTab));
    });

    // Subtabs for Badges
    document.querySelectorAll('.subtab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.subtab;
        document.querySelectorAll('.subtab-btn').forEach(b => {
          b.className = 'subtab-btn px-4 py-2 text-xs font-bold uppercase tracking-wider transition-all bg-[#07080c] text-[#94a3b8] hover:text-[#8fb5d9] border border-[#8fb5d9]/25 cp-chamfer-sm cursor-pointer';
        });
        btn.className = 'subtab-btn active px-4 py-2 text-xs font-bold uppercase tracking-wider transition-all cp-btn-yellow cp-chamfer-sm cursor-pointer';

        document.querySelectorAll('.subtab-content').forEach(c => c.classList.add('hidden'));
        document.getElementById(target)?.classList.remove('hidden');
        if (target === 'sub-quests' || target === 'subtab-quests') {
          this.renderAccountsVault();
          this.loadQuests();
        }
      });
    });

    // Diversity Controls
    document.querySelectorAll('.diversity-target-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.diversity-target-btn').forEach(b => {
          b.className = 'diversity-target-btn bg-[#07080c] hover:bg-[#191c26] text-xs px-3 py-1.5 border border-[#8fb5d9]/25 text-[#dce4f0] transition-all font-mono cursor-pointer';
        });
        btn.className = 'diversity-target-btn cp-btn-yellow text-xs px-3 py-1.5 font-bold font-mono cursor-pointer';
        this.diversityTarget = parseInt(btn.dataset.target) || 100;
        document.getElementById('btnStartDiversity').innerHTML = `<span>▶ Kích Hoạt Boost (${this.diversityTarget} Games)</span>`;
      });
    });

    document.getElementById('btnStartDiversity').addEventListener('click', () => this.startDiversity());
    document.getElementById('btnStopDiversity').addEventListener('click', () => this.stopDiversity());

    // Playtime Target Hours Buttons
    document.querySelectorAll('.playtime-target-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.playtime-target-btn').forEach(b => {
          b.className = 'playtime-target-btn bg-[#07080c] hover:bg-[#191c26] text-xs px-2.5 py-1.5 border border-[#8fb5d9]/25 text-[#dce4f0] transition-all font-mono cursor-pointer';
        });
        btn.className = 'playtime-target-btn cp-btn-yellow text-xs px-3 py-1.5 font-bold font-mono cursor-pointer';
        this.targetPlaytimeHours = parseInt(btn.dataset.hours) || 5000;
        this.updatePlaytimeUI({ status: 'idle' });
      });
    });

    document.getElementById('playtimeAccountSelect')?.addEventListener('change', (e) => {
      if (e.target.value) {
        this.switchAccount(e.target.value);
      }
    });

    // Mode Selectors (Multi-Game 30 Games vs Single Game)
    document.getElementById('btnModeMultiGame')?.addEventListener('click', () => this.setPlaytimeMode('multi'));
    document.getElementById('btnModeSingleGame')?.addEventListener('click', () => this.setPlaytimeMode('single'));

    // Playtime Controls
    document.getElementById('btnStartPlaytime').addEventListener('click', () => this.startPlaytime());
    document.getElementById('btnStopPlaytime').addEventListener('click', () => this.stopPlaytime());

    // Auto Hourly Inject Settings Listeners
    document.getElementById('autoInjectToggle')?.addEventListener('change', (e) => {
      const hours = parseInt(document.getElementById('autoInjectHoursSelect')?.value) || 10;
      this.updateAutoInjectSettings(e.target.checked, hours);
    });
    document.getElementById('autoInjectHoursSelect')?.addEventListener('change', (e) => {
      const enabled = document.getElementById('autoInjectToggle')?.checked ?? true;
      this.updateAutoInjectSettings(enabled, parseInt(e.target.value) || 10);
    });

    // Turbo Instant Injection Controls
    document.querySelectorAll('.btn-turbo-quick').forEach(btn => {
      btn.addEventListener('click', () => {
        const hours = parseInt(btn.dataset.hours);
        if (hours) this.turboInject(hours);
      });
    });

    document.getElementById('btnExecuteCustomTurbo')?.addEventListener('click', () => {
      const input = document.getElementById('inputCustomTurboHours');
      const hours = parseInt(input?.value);
      if (hours && hours > 0) {
        this.turboInject(hours);
      } else {
        this.showToast('Vui lòng nhập số giờ muốn bơm!', 'error');
        input?.focus();
      }
    });

    // Turbo Diversity Controls
    document.querySelectorAll('.btn-turbo-diversity-quick').forEach(btn => {
      btn.addEventListener('click', () => {
        const count = parseInt(btn.dataset.count);
        if (count) this.turboInjectDiversity(count);
      });
    });

    document.getElementById('btnTurboDiversityCustom')?.addEventListener('click', () => {
      const input = document.getElementById('turboDiversityCustomInput');
      const count = parseInt(input?.value);
      if (count && count > 0) {
        this.turboInjectDiversity(count);
      } else {
        this.showToast('Vui lòng nhập số games muốn bơm!', 'error');
        input?.focus();
      }
    });

    // Headless Stream Controls
    document.getElementById('btnStartStream')?.addEventListener('click', () => this.startStream());
    document.getElementById('btnStopStream')?.addEventListener('click', () => this.stopStream());
    document.getElementById('btnUpdateStreamPresence')?.addEventListener('click', () => this.updateStreamPresence());
    document.getElementById('btnEnsureSpectating')?.addEventListener('click', () => this.ensureSpectating());
    document.getElementById('btnStreamCheckpoint')?.addEventListener('click', () => this.checkpointStreamNow());
    document.getElementById('btnCheckStreamBadge')?.addEventListener('click', () => this.checkStreamBadgeNow());

    // Quests Controls (independent account selection, never mutates Main Account)
    document.getElementById('questAccountSelect')?.addEventListener('change', async (e) => {
      const accountId = e.target.value;
      if (!accountId) return;
      this.selectedQuestAccountId = accountId;
      this.selectedQuestIds.clear();
      await this.loadQuests();
    });
    document.getElementById('btnRefreshQuests')?.addEventListener('click', () => {
      const isVnMode = (this.questRegionConfig?.regionMode || 'vn_only') === 'vn_only';
      this.loadQuests({ forceVnProbe: isVnMode });
    });
    document.getElementById('btnAutoSyncVnNow')?.addEventListener('click', async () => {
      if ((this.questRegionConfig?.regionMode || 'vn_only') !== 'vn_only') {
        await this.setQuestRegionMode('vn_only');
      } else {
        await this.loadQuests({ forceVnProbe: true });
      }
    });
    document.getElementById('btnSelectAllQuests')?.addEventListener('click', () => this.toggleSelectAllUncompletedQuests());
    document.getElementById('btnStartSelectedQuests')?.addEventListener('click', () => this.startSelectedQuests());
    document.getElementById('btnAutoFarmAllQuests')?.addEventListener('click', () => this.startAutoFarmAllQuests());
    document.getElementById('btnStopQuestFarm')?.addEventListener('click', () => this.stopQuestFarm(null));
    document.getElementById('btnCopyQuestSyncScript')?.addEventListener('click', () => this.copyQuestExtractorSnippet('questSyncInput'));
    document.getElementById('btnSubmitQuestSync')?.addEventListener('click', () => this.submitQuestSync('questSyncInput', 'btnSubmitQuestSync', 'vn_lock'));
    document.getElementById('btnQuickCopyVnSnippet')?.addEventListener('click', () => this.copyQuestExtractorSnippet('questVnQuickInput'));
    document.getElementById('btnQuickApplyVnLock')?.addEventListener('click', () => this.submitQuestSync('questVnQuickInput', 'btnQuickApplyVnLock', 'vn_lock'));
    document.getElementById('questRegionModeSelect')?.addEventListener('change', (e) => this.setQuestRegionMode(e.target.value));
    document.getElementById('btnResetVnRegion')?.addEventListener('click', () => this.resetQuestVnFilter());
    document.getElementById('btnClearQuestSync')?.addEventListener('click', () => this.clearQuestSync());
    document.querySelectorAll('.quest-filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.questFilter = btn.dataset.qfilter || 'uncompleted';
        this.renderQuestsSummaryAndGrid();
      });
    });

    // Presence Studio Controls
    document.getElementById('btnSetSpotify').addEventListener('click', () => this.setSpotifyPresence());
    document.getElementById('btnClearSpotify').addEventListener('click', () => this.clearPresence());
    document.getElementById('btnSetStreaming').addEventListener('click', () => this.setStreamingPresence());
    document.getElementById('btnClearStreaming').addEventListener('click', () => this.clearPresence());
    document.getElementById('btnSetCustomPresence').addEventListener('click', () => this.setCustomGamePresence());

    document.querySelectorAll('.btn-hypesquad').forEach(btn => {
      btn.addEventListener('click', () => this.setHypeSquadHouse(parseInt(btn.dataset.house)));
    });
    document.getElementById('btnSaveProfile').addEventListener('click', () => this.saveProfileInfo());

    // Message Purger Controls
    document.getElementById('btnStartPurge').addEventListener('click', () => this.startMessagePurge());
    document.getElementById('btnStopPurge').addEventListener('click', () => this.stopMessagePurge());

    // Auto Responder Controls
    document.getElementById('btnSaveAutoResponder').addEventListener('click', () => this.saveAutoResponderSettings());

    // Friends Manager Controls
    document.getElementById('btnRefreshFriends').addEventListener('click', () => this.loadFriends());
    document.getElementById('btnBatchUnfriend').addEventListener('click', () => this.batchUnfriend());
    document.querySelectorAll('.friend-filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.friend-filter-btn').forEach(b => {
          b.className = 'friend-filter-btn px-3.5 py-1.5 text-[#94a3b8] hover:text-[#8fb5d9] border border-transparent hover:border-[#8fb5d9]/30 cursor-pointer';
        });
        btn.className = 'friend-filter-btn active px-3.5 py-1.5 cp-btn-yellow cp-chamfer-sm font-bold cursor-pointer';
        this.currentFriendFilter = btn.dataset.filter;
        this.renderFriendsTable();
      });
    });
    document.getElementById('selectAllFriends').addEventListener('change', (e) => {
      document.querySelectorAll('.friend-checkbox').forEach(cb => { cb.checked = e.target.checked; });
    });

    // Server Manager Controls
    document.getElementById('btnRefreshServers').addEventListener('click', () => this.loadServers());
    document.getElementById('btnBatchLeaveServers').addEventListener('click', () => this.batchLeaveServers());
    document.getElementById('selectAllServers').addEventListener('change', (e) => {
      document.querySelectorAll('.server-checkbox').forEach(cb => { cb.checked = e.target.checked; });
    });

    // Quest Autopilot Controls (auto-save when checkbox toggles so UI badge always matches server state)
    document.getElementById('btnSaveQuestAutopilot')?.addEventListener('click', () => this.saveQuestAutopilot());
    document.getElementById('btnRunAutopilotScanNow')?.addEventListener('click', () => this.runAutopilotScanNow());
    document.getElementById('questAutopilotEnabledToggle')?.addEventListener('change', () => {
      this.saveQuestAutopilot({ scanNow: false });
    });
    document.getElementById('questAutopilotIntervalSelect')?.addEventListener('change', () => {
      if (document.getElementById('questAutopilotEnabledToggle')?.checked) {
        this.saveQuestAutopilot({ scanNow: false });
      }
    });
    document.getElementById('questAutopilotAutoClaimToggle')?.addEventListener('change', () => {
      if (document.getElementById('questAutopilotEnabledToggle')?.checked) {
        this.saveQuestAutopilot({ scanNow: false });
      }
    });

    // Discord Webhook Alerts Controls
    document.getElementById('btnSaveWebhookConfig')?.addEventListener('click', () => this.saveNotificationsConfig());
    document.getElementById('btnTestWebhook')?.addEventListener('click', () => this.testWebhookNotification());
    document.getElementById('btnClearWebhook')?.addEventListener('click', () => this.clearWebhookNotification());

    // Security Controls
    document.getElementById('btnRefreshSessions').addEventListener('click', () => this.loadSessions());
    document.getElementById('btnRefreshOAuth').addEventListener('click', () => this.loadOAuth());

    // Terminal Controls & Netwatch Module Filters
    document.querySelectorAll('.log-filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.activeLogFilter = btn.dataset.logfilter || 'ALL';
        this.rerenderLogs();
      });
    });
    document.getElementById('btnClearLogs').addEventListener('click', () => this.clearLogs());
    const btnAutoScroll = document.getElementById('btnAutoScroll');
    btnAutoScroll.addEventListener('click', () => {
      this.autoScroll = !this.autoScroll;
      btnAutoScroll.textContent = `Auto-scroll: ${this.autoScroll ? 'ON' : 'OFF'}`;
      btnAutoScroll.className = this.autoScroll
        ? 'bg-[#12141b] hover:bg-[#191c26] text-[#05ffa1] px-2.5 py-1 border border-[#05ffa1]/35 font-mono cursor-pointer'
        : 'bg-[#12141b] hover:bg-[#191c26] text-[#94a3b8] px-2.5 py-1 border border-[#8fb5d9]/25 font-mono cursor-pointer';
    });

    // Token Modal Controls
    document.getElementById('btnCloseTokenModal').addEventListener('click', () => this.closeTokenModal());
    document.getElementById('btnCancelTokenModal').addEventListener('click', () => this.closeTokenModal());
    document.getElementById('btnSubmitToken').addEventListener('click', () => {
      const val = document.getElementById('inputUserToken').value.trim();
      const label = document.getElementById('inputAccountLabel').value.trim();
      this.login(val, true, label);
    });

    const btnToggleVis = document.getElementById('btnToggleTokenVisibility');
    btnToggleVis.addEventListener('click', () => {
      const input = document.getElementById('inputUserToken');
      if (input.type === 'password') {
        input.type = 'text';
        btnToggleVis.textContent = 'Ẩn';
      } else {
        input.type = 'password';
        btnToggleVis.textContent = 'Hiện';
      }
    });
  }

  escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  showToast(message, type = 'info') {
    try {
      let container = document.getElementById('toastContainer');
      if (!container) {
        container = document.createElement('div');
        container.id = 'toastContainer';
        container.className = 'fixed bottom-5 right-5 z-[9999] flex flex-col space-y-2 pointer-events-none max-w-sm w-full px-4';
        document.body.appendChild(container);
      }

      const toast = document.createElement('div');
      const bgColors = {
        success: 'bg-[#09121b]/95 border-[#05ffa1]/65 text-[#c8fff0] shadow-[0_0_24px_rgba(5,255,161,0.16)]',
        error: 'bg-[#140910]/95 border-[#ff2e63]/65 text-[#ffd4e0] shadow-[0_0_24px_rgba(255,42,109,0.2)]',
        warn: 'bg-[#141108]/95 border-[#ffaa00]/65 text-[#fff9b8] shadow-[0_0_24px_rgba(230, 25, 46,0.16)]',
        info: 'bg-[#08121d]/95 border-[#8fb5d9]/65 text-[#c8fbff] shadow-[0_0_24px_rgba(143, 181, 217,0.18)]'
      };
      const iconBadges = {
        success: 'bg-[#05ffa1]/15 text-[#05ffa1] border-[#05ffa1]/50',
        error: 'bg-[#ff2e63]/15 text-[#ff2e63] border-[#ff2e63]/50',
        warn: 'bg-[#ffaa00]/15 text-[#ffaa00] border-[#ffaa00]/50',
        info: 'bg-[#8fb5d9]/15 text-[#8fb5d9] border-[#8fb5d9]/50'
      };
      const icons = {
        success: '✓',
        error: '✕',
        warn: '⚠',
        info: '⚡'
      };

      const colorClass = bgColors[type] || bgColors.info;
      const badgeClass = iconBadges[type] || iconBadges.info;
      const icon = icons[type] || icons.info;

      toast.className = `cp-chamfer-sm pointer-events-auto flex items-center space-x-3 p-3.5 border backdrop-blur-md text-xs font-medium transition-all duration-300 transform translate-y-3 opacity-0 ${colorClass}`;
      toast.innerHTML = `
        <span class="cp-chamfer-sm w-6 h-6 border flex items-center justify-center font-bold text-xs shrink-0 font-mono ${badgeClass}">${icon}</span>
        <span class="flex-1 leading-snug break-words">${this.escapeHtml(message)}</span>
      `;

      container.appendChild(toast);
      requestAnimationFrame(() => {
        toast.classList.remove('translate-y-3', 'opacity-0');
      });

      setTimeout(() => {
        toast.classList.add('opacity-0', 'translate-y-3');
        setTimeout(() => toast.remove(), 350);
      }, 4500);
    } catch (e) {
      console.log('[Toast]:', message);
    }
  }

  // --- STEAM 24/7 BOOSTER CLIENT LOGIC ---
  setupSteamListeners() {
    document.getElementById('btnStartSteamQr')?.addEventListener('click', () => {
      this.startSteamQr();
    });

    document.getElementById('btnCancelSteamQr')?.addEventListener('click', () => {
      this.cancelSteamQr();
    });

    document.getElementById('btnRefreshSteam')?.addEventListener('click', () => {
      this.loadSteamStatus(true);
    });

    document.getElementById('btnReconnectSteam')?.addEventListener('click', () => {
      this.reconnectSteam();
    });

    document.getElementById('btnSubmitSteamGuard')?.addEventListener('click', () => {
      this.submitSteamGuard();
    });

    document.getElementById('btnSaveSteamConfig')?.addEventListener('click', () => {
      this.saveSteamConfig();
    });

    document.getElementById('btnToggleSteamPass')?.addEventListener('click', () => {
      const input = document.getElementById('steamInputPassword');
      const btn = document.getElementById('btnToggleSteamPass');
      if (input && btn) {
        if (input.type === 'password') {
          input.type = 'text';
          btn.textContent = 'Ẩn';
        } else {
          input.type = 'password';
          btn.textContent = 'Hiện';
        }
      }
    });

    document.getElementById('inputSteamGuardCode')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.submitSteamGuard();
    });
  }

  async loadSteamStatus(isManual = false) {
    try {
      const res = await fetch('/api/steam/status');
      if (!res.ok) return;
      const data = await res.json();

      const liveBadge = document.getElementById('steamLiveBadge');
      const statusText = document.getElementById('steamStatusText');
      const subStatus = document.getElementById('steamSubStatus');
      const accountText = document.getElementById('steamAccountText');
      const id64Text = document.getElementById('steamId64Text');
      const hoursGained = document.getElementById('steamHoursGained');
      const uptime = document.getElementById('steamUptime');
      const guardBanner = document.getElementById('steamGuardBanner');
      const guardDomain = document.getElementById('steamGuardDomainText');
      const gamesList = document.getElementById('steamGamesList');

      if (data.isLoggedOn) {
        if (data.isBlockedByLocal) {
          if (liveBadge) {
            liveBadge.className = 'cp-chamfer-sm bg-[#e6192e]/12 text-[#ff5c6c] border border-[#ff2a3c]/45 text-xs px-2.5 py-0.5 font-mono whitespace-nowrap';
            liveBadge.textContent = 'Tạm dừng: Nhường quyền PC';
          }
          if (statusText) statusText.textContent = 'Đang nhường quyền chơi PC';
          if (subStatus) subStatus.textContent = 'Tự động tiếp tục sau khi thoát game';
        } else {
          if (liveBadge) {
            liveBadge.className = 'cp-chamfer-sm bg-[#05ffa1]/12 text-[#05ffa1] border border-[#05ffa1]/45 text-xs px-2.5 py-0.5 font-mono whitespace-nowrap';
            liveBadge.textContent = 'Đang cày 32/32 game 24/7';
          }
          if (statusText) statusText.textContent = 'Đang vận hành 32 game Steam';
          if (subStatus) subStatus.textContent = 'Tốc độ: +32h/giờ (+768h/ngày)';
        }
      } else if (data.steamGuardWaiting) {
        if (liveBadge) {
          liveBadge.className = 'cp-chamfer-sm bg-[#e6192e]/15 text-[#ff5c6c] border border-[#ff2a3c]/50 text-xs px-2.5 py-0.5 font-mono animate-pulse whitespace-nowrap';
          liveBadge.textContent = 'Chờ mã Steam Guard';
        }
        if (statusText) statusText.textContent = 'Yêu cầu mã 2FA Steam Guard';
        if (subStatus) subStatus.textContent = 'Nhập mã ở banner phía trên';
      } else if (data.configured) {
        if (liveBadge) {
          liveBadge.className = 'cp-chamfer-sm bg-[#8fb5d9]/12 text-[#8fb5d9] border border-[#8fb5d9]/45 text-xs px-2.5 py-0.5 font-mono whitespace-nowrap';
          liveBadge.textContent = 'Đang kết nối Steam...';
        }
        if (statusText) statusText.textContent = data.statusText || 'Đang kết nối';
        if (subStatus) subStatus.textContent = 'Kết nối mạng lưới Steam Network';
      } else {
        if (liveBadge) {
          liveBadge.className = 'cp-chamfer-sm bg-[#ff2e63]/12 text-[#ff84ab] border border-[#ff2e63]/45 text-xs px-2.5 py-0.5 font-mono whitespace-nowrap';
          liveBadge.textContent = 'Chưa cấu hình tài khoản';
        }
        if (statusText) statusText.textContent = 'Chưa đăng nhập Steam';
        if (subStatus) subStatus.textContent = 'Nhập tài khoản & mật khẩu bên dưới';
      }

      if (accountText) {
        accountText.textContent = data.username ? '@' + data.username : 'Chưa cấu hình';
      }
      if (id64Text) {
        id64Text.textContent = data.steamId64 ? 'SteamID: ' + data.steamId64 : 'SteamID: --';
      }

      if (hoursGained) {
        hoursGained.textContent = '+' + (data.totalHoursGained || 0).toFixed(2) + ' Giờ';
      }
      if (uptime) {
        const mins = Math.floor((data.uptimeSeconds || 0) / 60);
        const hrs = Math.floor(mins / 60);
        uptime.textContent = 'Uptime: ' + (hrs > 0 ? hrs + 'h ' : '') + (mins % 60) + ' phút';
      }

      // Steam Guard Banner
      if (guardBanner) {
        if (data.steamGuardWaiting) {
          guardBanner.classList.remove('hidden');
          if (guardDomain) {
            guardDomain.textContent = data.steamGuardDomain 
              ? 'Mã xác nhận đã gửi tới địa chỉ email: ' + data.steamGuardDomain 
              : 'Vui lòng mở ứng dụng Steam trên điện thoại để lấy mã Steam Guard Authenticator.';
          }
        } else {
          guardBanner.classList.add('hidden');
        }
      }

      // Render 32 games
      if (gamesList && data.games && data.games.length > 0) {
        const gameHours = (data.uptimeHours || 0).toFixed(2);
        gamesList.innerHTML = data.games.map((g, idx) => {
          return `
            <div class="cp-card bg-[#07080c] p-2.5 border border-[#8fb5d9]/20 flex flex-col justify-between space-y-1.5 hover:border-[#05ffa1]/55 transition-all">
              <div class="flex items-center justify-between">
                <span class="text-[10px] font-mono cp-tabular text-[#94a3b8]">#${idx + 1}</span>
                <span class="cp-chamfer-sm bg-[#05ffa1]/12 text-[#05ffa1] text-[9px] font-mono cp-tabular px-1.5 py-0.5 border border-[#05ffa1]/35 font-bold whitespace-nowrap">+${gameHours}h</span>
              </div>
              <div class="text-xs font-bold text-[#f4f7fb] truncate" title="${this.escapeHtml(g.name)}">${this.escapeHtml(g.name)}</div>
              <div class="flex items-center justify-between text-[10px] font-mono cp-tabular">
                <span class="text-[#627392]">ID: ${g.appId}</span>
                <span class="text-[#05ffa1] flex items-center space-x-1">
                  <span class="w-1.5 h-1.5 rounded-full bg-[#05ffa1] animate-pulse"></span>
                  <span>+1h/h</span>
                </span>
              </div>
            </div>
          `;
        }).join('');
      }


      // Update Bot ON / OFF Toggle Button
      const toggleBtn = document.getElementById('btnToggleSteamBot');
      const toggleIcon = document.getElementById('steamToggleIcon');
      const toggleText = document.getElementById('steamToggleText');

      if (toggleBtn && toggleIcon && toggleText) {
        if (data.isRunning) {
          toggleBtn.className = 'cp-btn-crimson cp-chamfer-sm text-xs px-4 py-2 font-bold font-mono transition-all flex items-center space-x-1.5 cursor-pointer';
          toggleIcon.textContent = '⏹';
          toggleText.textContent = 'Tắt Bot (Dừng Cày)';
        } else {
          toggleBtn.className = 'cp-btn-emerald cp-chamfer-sm text-xs px-4 py-2 font-bold font-mono transition-all flex items-center space-x-1.5 cursor-pointer';
          toggleIcon.textContent = '▶';
          toggleText.textContent = 'Bật Bot (Cày 32 Game)';
        }
      }

      // Render Saved Accounts Vault
      if (data.savedAccounts) {
        this.renderSteamVault(data.savedAccounts);
      }


      if (isManual) {
        this.showToast('Đã làm mới thông tin Steam Cloud Booster', 'info');
      }
    } catch (err) {
      console.warn('[Steam UI] Error loading status:', err);
    }
  }

  async submitSteamGuard() {
    const input = document.getElementById('inputSteamGuardCode');
    const msg = document.getElementById('steamGuardMsg');
    if (!input || !input.value.trim()) {
      this.showToast('Vui lòng nhập mã Steam Guard', 'warn');
      return;
    }

    const code = input.value.trim();
    if (msg) {
      msg.className = 'text-xs font-mono text-indigo-400 block';
      msg.textContent = 'Đang gửi mã xác thực tới máy chủ Steam...';
    }

    try {
      const res = await fetch('/api/steam/guard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code })
      });
      const result = await res.json();

      if (result.success) {
        this.showToast(result.message || 'Xác thực Steam Guard thành công!', 'success');
        input.value = '';
        if (msg) msg.textContent = '';
        setTimeout(() => this.loadSteamStatus(), 1500);
      } else {
        this.showToast(result.message || 'Mã xác thực không hợp lệ', 'error');
        if (msg) {
          msg.className = 'text-xs font-mono text-rose-400 block';
          msg.textContent = result.message;
        }
      }
    } catch (err) {
      this.showToast('Lỗi khi gửi mã: ' + err.message, 'error');
    }
  }

  async saveSteamConfig() {
    const userIn = document.getElementById('steamInputUsername');
    const passIn = document.getElementById('steamInputPassword');
    const alertBox = document.getElementById('steamConfigAlert');

    if (!userIn || !userIn.value.trim() || !passIn || !passIn.value.trim()) {
      this.showToast('Vui lòng điền đủ tài khoản và mật khẩu Steam', 'warn');
      return;
    }

    const username = userIn.value.trim();
    const password = passIn.value.trim();

    if (alertBox) {
      alertBox.className = 'text-xs font-mono text-indigo-400 block';
      alertBox.textContent = 'Đang lưu cấu hình và kết nối Steam...';
    }

    try {
      const res = await fetch('/api/steam/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const result = await res.json();

      if (result.success) {
        this.showToast(result.message || 'Đã lưu cấu hình tài khoản Steam!', 'success');
        if (alertBox) {
          alertBox.className = 'text-xs font-mono text-emerald-400 block';
          alertBox.textContent = 'Đã lưu thành công. Đang kết nối...';
        }
        setTimeout(() => this.loadSteamStatus(), 2000);
      } else {
        this.showToast(result.message || 'Lỗi lưu cấu hình', 'error');
      }
    } catch (err) {
      this.showToast('Lỗi gửi yêu cầu: ' + err.message, 'error');
    }
  }



  // --- STEAM BOT RUNTIME CONTROLS (BẬT / TẮT) ---
  async toggleSteamBot() {
    try {
      const res = await fetch('/api/steam/toggle', { method: 'POST' });
      const result = await res.json();
      if (result.success) {
        this.showToast(result.message || 'Đã thay đổi trạng thái bot Steam!', result.isRunning ? 'success' : 'warn');
        this.loadSteamStatus(true);
      } else {
        this.showToast(result.message || 'Không thể thay đổi trạng thái bot', 'error');
      }
    } catch (e) {
      this.showToast('Lỗi khi chuyển đổi bot: ' + e.message, 'error');
    }
  }

  // --- STEAM ACCOUNTS VAULT CLIENT LOGIC ---
  renderSteamVault(accounts = []) {
    const container = document.getElementById('steamVaultAccountsList');
    const badge = document.getElementById('steamVaultCountBadge');
    if (!container) return;

    if (badge) badge.textContent = accounts.length + ' tài khoản trong Vault';

    if (!accounts || accounts.length === 0) {
      container.innerHTML = '<div class="col-span-full text-center py-6 text-xs text-[#94a3b8] font-mono">// CHƯA CÓ TÀI KHOẢN STEAM TRONG VAULT. ĐĂNG NHẬP ĐỂ TỰ ĐỘNG LƯU.</div>';
      return;
    }

    container.innerHTML = accounts.map(a => {
      const isActive = Boolean(a.isActive);
      const safeUser = this.escapeHtml(a.username || 'steam');
      const safeId = this.escapeHtml(a.id || '');
      return `
        <div class="cp-card bg-[#07080c] p-4 border ${isActive ? 'border-[#05ffa1]/65 bg-[#05ffa1]/[0.04]' : 'border-[#8fb5d9]/22'} flex flex-col justify-between space-y-3">
          <div class="flex items-center justify-between">
            <div class="flex items-center space-x-2.5 min-w-0">
              <div class="cp-chamfer-sm w-8 h-8 bg-[#8fb5d9]/15 border border-[#8fb5d9]/45 flex items-center justify-center text-[#8fb5d9] font-bold font-mono text-xs uppercase shrink-0">
                ${safeUser.charAt(0)}
              </div>
              <div class="leading-tight min-w-0">
                <div class="text-xs font-bold text-[#f4f7fb] flex items-center space-x-1.5 flex-wrap">
                  <span class="truncate">@${safeUser}</span>
                  ${isActive ? '<span class="cp-chamfer-sm bg-[#05ffa1]/15 text-[#05ffa1] text-[9px] font-mono px-1.5 py-0.5 border border-[#05ffa1]/40 uppercase whitespace-nowrap">ACTIVE</span>' : ''}
                </div>
                <div class="text-[10px] text-[#94a3b8] font-mono cp-tabular truncate">${a.steamId64 ? 'SteamID: ' + this.escapeHtml(String(a.steamId64)) : 'Đã lưu mật khẩu'}</div>
              </div>
            </div>
            ${isActive ? '<span class="w-2.5 h-2.5 rounded-full bg-[#05ffa1] animate-pulse shrink-0"></span>' : ''}
          </div>

          <div class="flex items-center justify-between pt-2 border-t border-[#8fb5d9]/15">
            ${isActive ? 
              '<span class="text-[10px] text-[#05ffa1] font-mono uppercase tracking-wider">Phiên đang hoạt động</span>' : 
              `<button onclick="window.switchSteamAccount('${safeId}')" class="cp-btn-cyan cp-chamfer-sm text-[11px] px-3 py-1 font-mono transition-all cursor-pointer">⚡ Chuyển Sang</button>`
            }
            <button onclick="window.deleteSteamAccount('${safeId}')" class="text-[10px] text-[#ff84ab] hover:text-[#ff2e63] px-2 py-1 font-mono hover:bg-[#ff2e63]/12 border border-transparent hover:border-[#ff2e63]/35 transition-all cursor-pointer" title="Xóa khỏi danh sách">Xóa</button>
          </div>
        </div>
      `;
    }).join('');
  }

  async switchSteamAccount(id) {
    try {
      this.showToast('Đang chuyển sang tài khoản...', 'info');
      const res = await fetch('/api/steam/accounts/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id })
      });
      const result = await res.json();
      if (result.success) {
        this.showToast(result.message || 'Đã chuyển tài khoản!', 'success');
        setTimeout(() => this.loadSteamStatus(true), 2000);
      } else {
        this.showToast(result.message || 'Lỗi chuyển tài khoản', 'error');
      }
    } catch (e) {
      this.showToast('Lỗi: ' + e.message, 'error');
    }
  }

  async deleteSteamAccount(id) {
    if (!confirm('Bạn có chắc chắn muốn xóa tài khoản này khỏi danh sách đã lưu?')) return;
    try {
      const res = await fetch('/api/steam/accounts/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id })
      });
      const result = await res.json();
      if (result.success) {
        this.showToast('Đã xóa tài khoản khỏi Vault!', 'success');
        this.loadSteamStatus(true);
      }
    } catch (e) {
      this.showToast('Lỗi xóa: ' + e.message, 'error');
    }
  }

  async startSteamQr() {
    const btn = document.getElementById('btnStartSteamQr');
    const container = document.getElementById('steamQrContainer');
    const qrImg = document.getElementById('steamQrImg');
    const statusBadge = document.getElementById('steamQrStatusBadge');
    const overlay = document.getElementById('steamQrOverlay');

    if (btn) btn.disabled = true;
    if (statusBadge) {
      statusBadge.textContent = 'Đang kết nối Steam Network để tạo mã QR...';
      statusBadge.className = 'text-xs font-bold font-mono text-[#8fb5d9]';
    }
    if (overlay) overlay.classList.add('hidden');

    try {
      this.showToast('Đang tạo mã QR đăng nhập Steam...', 'info');
      const res = await fetch('/api/steam/qr/start', { method: 'POST' });
      const result = await res.json();

      if (!result.success) {
        this.showToast(result.message || 'Không thể tạo mã QR', 'error');
        if (btn) btn.disabled = false;
        return;
      }

      if (container) container.classList.remove('hidden');
      if (qrImg) qrImg.src = result.qrStatus.qrDataUrl;
      if (statusBadge) {
        statusBadge.textContent = 'Mã QR đã sẵn sàng! Vui lòng quét bằng Steam Mobile App.';
        statusBadge.className = 'text-xs font-bold font-mono text-[#8fb5d9]';
      }

      if (btn) btn.disabled = false;

      // Start polling QR status
      if (this.steamQrPollInterval) clearInterval(this.steamQrPollInterval);
      this.steamQrPollInterval = setInterval(() => this.pollSteamQrStatus(), 1500);
    } catch (err) {
      this.showToast('Lỗi tạo mã QR: ' + err.message, 'error');
      if (btn) btn.disabled = false;
    }
  }

  async pollSteamQrStatus() {
    try {
      const res = await fetch('/api/steam/qr/status');
      if (!res.ok) return;
      const qrStatus = await res.json();

      const statusBadge = document.getElementById('steamQrStatusBadge');
      const overlay = document.getElementById('steamQrOverlay');
      const overlayIcon = document.getElementById('steamQrOverlayIcon');
      const overlayText = document.getElementById('steamQrOverlayText');
      const container = document.getElementById('steamQrContainer');

      if (qrStatus.state === 'waiting_for_scan') {
        if (statusBadge) {
          statusBadge.textContent = 'Đang chờ bạn quét mã QR...';
          statusBadge.className = 'text-xs font-bold font-mono text-[#8fb5d9]';
        }
        if (overlay) overlay.classList.add('hidden');
      } else if (qrStatus.state === 'scanned') {
        if (statusBadge) {
          statusBadge.textContent = 'Đã quét mã! Vui lòng bấm Xác nhận (Sign In) trên điện thoại.';
          statusBadge.className = 'text-xs font-bold font-mono text-[#ff5c6c] animate-pulse';
        }
        if (overlay) {
          overlay.classList.remove('hidden');
          if (overlayIcon) overlayIcon.textContent = '📲';
          if (overlayText) overlayText.textContent = 'Đã quét mã QR! Vui lòng bấm Xác nhận trên điện thoại...';
        }
      } else if (qrStatus.state === 'authenticated') {
        if (this.steamQrPollInterval) clearInterval(this.steamQrPollInterval);
        this.steamQrPollInterval = null;

        if (statusBadge) {
          statusBadge.textContent = 'Đăng nhập thành công! Đang kích hoạt cày 32 game...';
          statusBadge.className = 'text-xs font-bold font-mono text-[#05ffa1]';
        }
        if (overlay) {
          overlay.classList.remove('hidden');
          if (overlayIcon) overlayIcon.textContent = '✅';
          if (overlayText) overlayText.textContent = 'Đăng nhập Steam thành công!';
        }

        this.showToast('Đăng nhập Steam bằng mã QR thành công! Bắt đầu cày 32 game.', 'success');
        setTimeout(() => {
          if (container) container.classList.add('hidden');
          this.loadSteamStatus(true);
        }, 2000);
      } else if (qrStatus.state === 'expired' || qrStatus.state === 'error') {
        if (this.steamQrPollInterval) clearInterval(this.steamQrPollInterval);
        this.steamQrPollInterval = null;

        if (statusBadge) {
          statusBadge.textContent = qrStatus.message || 'Mã QR đã hết hạn.';
          statusBadge.className = 'text-xs font-bold font-mono text-[#ff84ab]';
        }
        if (overlay) {
          overlay.classList.remove('hidden');
          if (overlayIcon) overlayIcon.textContent = '❌';
          if (overlayText) overlayText.textContent = qrStatus.message || 'Mã QR đã hết hạn';
        }
      }
    } catch (e) {
      console.warn('[QR Poll error]:', e);
    }
  }

  async cancelSteamQr() {
    if (this.steamQrPollInterval) {
      clearInterval(this.steamQrPollInterval);
      this.steamQrPollInterval = null;
    }
    const container = document.getElementById('steamQrContainer');
    if (container) container.classList.add('hidden');

    try {
      await fetch('/api/steam/qr/cancel', { method: 'POST' });
    } catch (e) {}
  }

  async reconnectSteam() {
    try {
      this.showToast('Đang gửi lệnh tái kết nối Steam...', 'info');
      const res = await fetch('/api/steam/reconnect', { method: 'POST' });
      const result = await res.json();
      this.showToast(result.message || 'Đang kết nối lại Steam...', 'success');
      setTimeout(() => this.loadSteamStatus(), 2000);
    } catch (err) {
      this.showToast('Lỗi tái kết nối: ' + err.message, 'error');
    }
  }

  // --- ADMIN SYSTEM & MULTI-USER MANAGEMENT ---
  setupAdminListeners() {
    document.getElementById('btnRefreshAdminOverview')?.addEventListener('click', () => this.loadAdminOverview());
    document.getElementById('btnAdminSaveConfig')?.addEventListener('click', () => this.saveAdminConfig());
    document.getElementById('btnAdminCreateUser')?.addEventListener('click', () => this.createAdminUser());
    document.getElementById('btnAdminExportBackup')?.addEventListener('click', () => {
      window.location.href = '/api/admin/backup';
    });
    document.getElementById('inputAdminRestoreFile')?.addEventListener('change', (e) => this.restoreAdminBackup(e));
  }

  async loadAdminOverview() {
    if (!this.webUser || this.webUser.role !== 'admin') return;
    try {
      const res = await fetch('/api/admin/overview');
      const data = await res.json();
      if (!data.success) {
        this.showToast(data.message || 'Không thể tải dữ liệu Admin.', 'error');
        return;
      }

      const dbBadge = document.getElementById('adminDbBadge');
      const dbDesc = document.getElementById('adminDbDescription');
      if (data.storageMode === 'postgres') {
        if (dbBadge) {
          dbBadge.textContent = 'PostgreSQL Cloud DB (Hoạt động)';
          dbBadge.className = 'cp-chamfer-sm text-[11px] font-mono px-2.5 py-0.5 bg-[#05ffa1]/15 text-[#05ffa1] border border-[#05ffa1]/45 whitespace-nowrap';
        }
        if (dbDesc) {
          dbDesc.textContent = 'Dữ liệu tài khoản Web, Token Discord & Steam được đồng bộ trực tiếp vào PostgreSQL — an toàn tuyệt đối qua mọi lần Render cập nhật code.';
        }
      } else {
        if (dbBadge) {
          dbBadge.textContent = 'Local JSON Vault (Cảnh báo Render Free)';
          dbBadge.className = 'cp-chamfer-sm text-[11px] font-mono px-2.5 py-0.5 bg-[#ffaa00]/15 text-[#ffaa00] border border-[#ffaa00]/45 whitespace-nowrap';
        }
        if (dbDesc) {
          dbDesc.innerHTML = 'Đang lưu trên file JSON cục bộ (<code>data/web_database.json</code>). Nếu chạy trên Render Free, hãy gắn biến môi trường <code>DATABASE_URL</code> (PostgreSQL) hoặc dùng nút <strong>Tải File Sao Lưu (.JSON)</strong> bên dưới trước khi deploy bản mới.' + (data.pgError ? ` <span class="text-[#ff84ab] font-mono block mt-1">Lỗi PG: ${this.escapeHtml(data.pgError)}</span>` : '');
        }
      }

      const cfg = data.config || {};
      const toggleAllow = document.getElementById('adminToggleAllowReg');
      const toggleInvite = document.getElementById('adminToggleRequireInvite');
      const inputInvite = document.getElementById('adminInputInviteCode');
      if (toggleAllow) toggleAllow.checked = cfg.allowRegistration !== false;
      if (toggleInvite) toggleInvite.checked = Boolean(cfg.requireInviteCode);
      if (inputInvite) inputInvite.value = cfg.inviteCode || '';

      this.renderAdminUsersTable(data.users || []);
    } catch (err) {
      this.showToast(`Lỗi tải Admin Panel: ${err.message}`, 'error');
    }
  }

  async saveAdminConfig() {
    const allowRegistration = Boolean(document.getElementById('adminToggleAllowReg')?.checked);
    const requireInviteCode = Boolean(document.getElementById('adminToggleRequireInvite')?.checked);
    const inviteCode = document.getElementById('adminInputInviteCode')?.value.trim() || '';

    try {
      const res = await fetch('/api/admin/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowRegistration, requireInviteCode, inviteCode })
      });
      const data = await res.json();
      if (data.success) {
        this.showToast('✅ Đã lưu chính sách đăng ký & mã mời!', 'success');
      } else {
        this.showToast(data.message || 'Lỗi lưu cấu hình.', 'error');
      }
    } catch (err) {
      this.showToast(`Lỗi: ${err.message}`, 'error');
    }
  }

  async createAdminUser() {
    const username = document.getElementById('adminCreateUsername')?.value.trim();
    const displayName = document.getElementById('adminCreateDisplayName')?.value.trim();
    const password = document.getElementById('adminCreatePassword')?.value || '';
    const role = document.getElementById('adminCreateRole')?.value || 'user';

    if (!username || !password) {
      this.showToast('Vui lòng nhập đủ Username và Mật khẩu!', 'warn');
      return;
    }

    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, displayName, password, role })
      });
      const data = await res.json();
      if (data.success) {
        this.showToast(`✅ Đã tạo tài khoản "${data.user.username}"!`, 'success');
        document.getElementById('adminCreateUsername').value = '';
        document.getElementById('adminCreateDisplayName').value = '';
        document.getElementById('adminCreatePassword').value = '';
        this.loadAdminOverview();
      } else {
        this.showToast(data.message || 'Lỗi tạo tài khoản.', 'error');
      }
    } catch (err) {
      this.showToast(`Lỗi: ${err.message}`, 'error');
    }
  }

  renderAdminUsersTable(users) {
    const tbody = document.getElementById('adminUsersTableBody');
    const countEl = document.getElementById('adminUserCount');
    if (countEl) countEl.textContent = users.length;
    if (!tbody) return;

    if (!users.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="p-6 text-center text-[#94a3b8] font-mono">// CHƯA CÓ NGƯỜI DÙNG NÀO.</td></tr>`;
      return;
    }

    tbody.innerHTML = users.map(u => {
      const isSelf = this.webUser && u.id === this.webUser.id;
      const roleBadge = u.role === 'admin'
        ? `<span class="cp-chamfer-sm px-2 py-0.5 bg-[#ff2e63]/18 text-[#ff84ab] border border-[#ff2e63]/45 font-mono text-[10px] font-bold uppercase whitespace-nowrap">ADMIN</span>`
        : `<span class="cp-chamfer-sm px-2 py-0.5 bg-[#8fb5d9]/12 text-[#8fb5d9] border border-[#8fb5d9]/40 font-mono text-[10px] font-bold uppercase whitespace-nowrap">USER</span>`;
      const statusHtml = u.disabled
        ? `<span class="text-[#ff84ab] font-mono">🔒 Đã khóa</span>`
        : `<span class="${u.isPlayingAfk ? 'text-[#05ffa1] font-bold' : 'text-[#94a3b8]'} font-mono">${u.isPlayingAfk ? '🟢 Đang cày AFK' : '⚪ Rảnh'}</span>`;
      const discordInfo = u.discordCount > 0
        ? `<span class="text-[#05ffa1] font-mono cp-tabular font-bold">${u.discordCount} token</span> <span class="text-[#94a3b8] text-[10px]">(${this.escapeHtml(u.activeDiscordUsername || '')})</span>`
        : `<span class="text-[#627392] font-mono">Chưa dán token</span>`;

      return `
        <tr class="hover:bg-[#12141b]/80 transition-colors border-b border-[#8fb5d9]/10">
          <td class="px-4 py-3">
            <div class="font-bold text-[#f4f7fb]">${this.escapeHtml(u.displayName || u.username)} ${isSelf ? '<span class="text-[10px] font-mono text-[#05ffa1]">[YOU]</span>' : ''}</div>
            <div class="text-[11px] text-[#94a3b8] font-mono">@${this.escapeHtml(u.username)}</div>
          </td>
          <td class="px-4 py-3">${roleBadge}</td>
          <td class="px-4 py-3">${discordInfo}</td>
          <td class="px-4 py-3">${statusHtml}</td>
          <td class="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
            <button onclick="window.discordApp?.adminResetPass('${u.id}', '${this.escapeHtml(u.username)}')" class="cp-chamfer-sm px-2.5 py-1 bg-[#12141b] hover:bg-[#191c26] text-[#ff5c6c] border border-[#ff2a3c]/35 font-mono text-[11px] cursor-pointer">Đổi MK</button>
            ${!isSelf ? `
              <button onclick="window.discordApp?.adminToggleRole('${u.id}', '${u.role === 'admin' ? 'user' : 'admin'}')" class="cp-chamfer-sm px-2.5 py-1 bg-[#12141b] hover:bg-[#191c26] text-[#8fb5d9] border border-[#8fb5d9]/35 font-mono text-[11px] cursor-pointer">${u.role === 'admin' ? 'Hạ User' : 'Lên Admin'}</button>
              <button onclick="window.discordApp?.adminToggleDisable('${u.id}', ${!u.disabled})" class="cp-chamfer-sm px-2.5 py-1 bg-[#12141b] hover:bg-[#191c26] ${u.disabled ? 'text-[#05ffa1] border-[#05ffa1]/35' : 'text-[#ffae00] border-[#ffae00]/35'} border font-mono text-[11px] cursor-pointer">${u.disabled ? 'Mở Khóa' : 'Khóa'}</button>
              <button onclick="window.discordApp?.adminDeleteUser('${u.id}', '${this.escapeHtml(u.username)}')" class="cp-btn-crimson cp-chamfer-sm px-2.5 py-1 font-mono text-[11px] cursor-pointer">Xóa</button>
            ` : ''}
          </td>
        </tr>
      `;
    }).join('');
  }

  async adminResetPass(id, username) {
    const newPassword = prompt(`Nhập mật khẩu mới cho tài khoản "${username}" (tối thiểu 6 ký tự):`);
    if (!newPassword) return;
    const res = await fetch(`/api/admin/users/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPassword })
    });
    const data = await res.json();
    if (data.success) {
      this.showToast(`✅ Đã đổi mật khẩu cho "${username}"!`, 'success');
    } else {
      this.showToast(data.message || 'Lỗi đổi mật khẩu.', 'error');
    }
  }

  async adminToggleRole(id, nextRole) {
    const res = await fetch(`/api/admin/users/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: nextRole })
    });
    const data = await res.json();
    if (data.success) {
      this.showToast('✅ Đã cập nhật quyền tài khoản!', 'success');
      this.loadAdminOverview();
    } else {
      this.showToast(data.message || 'Lỗi cập nhật quyền.', 'error');
    }
  }

  async adminToggleDisable(id, disabled) {
    const res = await fetch(`/api/admin/users/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ disabled })
    });
    const data = await res.json();
    if (data.success) {
      this.showToast(disabled ? '🔒 Đã khóa tài khoản!' : '🔓 Đã mở khóa tài khoản!', 'info');
      this.loadAdminOverview();
    } else {
      this.showToast(data.message || 'Lỗi thao tác.', 'error');
    }
  }

  async adminDeleteUser(id, username) {
    if (!confirm(`Bạn có chắc muốn XÓA VĨNH VIỄN tài khoản "${username}" cùng toàn bộ Token Discord đã lưu trong đó?`)) return;
    const res = await fetch(`/api/admin/users/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (data.success) {
      this.showToast(`🗑️ Đã xóa tài khoản "${username}".`, 'info');
      this.loadAdminOverview();
    } else {
      this.showToast(data.message || 'Lỗi xóa tài khoản.', 'error');
    }
  }

  async restoreAdminBackup(event) {
    const file = event.target?.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await fetch('/api/admin/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed)
      });
      const data = await res.json();
      if (data.success) {
        this.showToast(data.message || '✅ Đã khôi phục dữ liệu thành công!', 'success');
        this.loadAdminOverview();
        this.syncAccountsWithServer();
      } else {
        this.showToast(data.message || 'Lỗi khôi phục.', 'error');
      }
    } catch (err) {
      this.showToast(`File backup không hợp lệ: ${err.message}`, 'error');
    } finally {
      event.target.value = '';
    }
  }

}

// Instantiate on DOM ready
document.addEventListener('DOMContentLoaded', () => {
  window.discordApp = new App();
  window.app = window.discordApp;
});


window.toggleSteamBot = () => (window.discordApp || window.app)?.toggleSteamBot();
window.switchSteamAccount = (id) => (window.discordApp || window.app)?.switchSteamAccount(id);
window.deleteSteamAccount = (id) => (window.discordApp || window.app)?.deleteSteamAccount(id);
