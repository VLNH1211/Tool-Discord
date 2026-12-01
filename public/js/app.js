// Discord Mission Control Suite v4.1.0 Pro - Multi-User Frontend Application Logic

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
    this.questFilter = 'active';
    this.cachedQuests = [];
    this.steamPollInterval = null;
    this.dashboardInitialized = false;

    this.init();
  }

  hasActiveDiscord() {
    return Boolean(this.hasDiscordToken || this.user);
  }

  async init() {
    this.setupWebAuthListeners();
    this.setupEventListeners();
    this.setupSteamListeners();
    this.setupAdminListeners();

    const authenticated = await this.checkWebSession();
    if (!authenticated) {
      await this.loadWebAuthConfig();
    }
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

      if (loadingEl) loadingEl.classList.add('hidden');

      if (storageBadge) {
        if (cfg.storageMode === 'postgres') {
          storageBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400"></span><span class="text-emerald-300">PostgreSQL Cloud Sync (Bền vững 100%)</span>`;
        } else {
          storageBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-400"></span><span class="text-amber-300">Local JSON Vault (Cục bộ / Backup JSON)</span>`;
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
      if (btnLogin) btnLogin.className = 'py-2 rounded-xl text-xs font-bold transition-all text-[#949ba4] hover:text-white cursor-pointer';
      if (btnReg) btnReg.className = 'py-2 rounded-xl text-xs font-bold transition-all bg-[#5865f2] text-white shadow cursor-pointer';
      if (loginForm) loginForm.classList.add('hidden');
      if (regForm) regForm.classList.remove('hidden');
      setTimeout(() => document.getElementById('regUsername')?.focus(), 50);
    } else {
      if (btnLogin) btnLogin.className = 'py-2 rounded-xl text-xs font-bold transition-all bg-[#5865f2] text-white shadow cursor-pointer';
      if (btnReg) btnReg.className = 'py-2 rounded-xl text-xs font-bold transition-all text-[#949ba4] hover:text-white cursor-pointer';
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

    if (this.steamPollInterval) clearInterval(this.steamPollInterval);
    this.steamPollInterval = setInterval(() => this.loadSteamStatus(), 15000);
  }

  renderWebUserBadge() {
    if (!this.webUser) return;
    const nameEl = document.getElementById('webUserDisplayName');
    const roleEl = document.getElementById('webUserRoleBadge');
    const adminNavBtn = document.getElementById('navBtnAdminTab');
    const storageEl = document.getElementById('sidebarStorageModeText');

    if (nameEl) nameEl.textContent = this.webUser.displayName || this.webUser.username;
    if (roleEl) {
      if (this.webUser.role === 'admin') {
        roleEl.textContent = 'ADMIN';
        roleEl.className = 'text-[9px] font-mono px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40 font-bold';
      } else {
        roleEl.textContent = 'USER';
        roleEl.className = 'text-[9px] font-mono px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 font-bold';
      }
    }
    if (adminNavBtn) {
      if (this.webUser.role === 'admin') {
        adminNavBtn.classList.remove('hidden');
      } else {
        adminNavBtn.classList.add('hidden');
      }
    }
    if (storageEl) {
      storageEl.textContent = this.storageMode === 'postgres' ? 'PostgreSQL DB' : 'JSON Vault';
      storageEl.className = this.storageMode === 'postgres' ? 'text-emerald-400 font-mono font-bold' : 'text-amber-300 font-mono font-bold';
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
          alertEl.className = 'text-xs p-3 rounded-xl border font-mono bg-rose-500/10 border-rose-500/30 text-rose-300 block';
          alertEl.textContent = `❌ ${data.message || 'Đăng nhập thất bại.'}`;
        }
      } catch (err) {
        if (alertEl) {
          alertEl.className = 'text-xs p-3 rounded-xl border font-mono bg-rose-500/10 border-rose-500/30 text-rose-300 block';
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
          alertEl.className = 'text-xs p-3 rounded-xl border font-mono bg-rose-500/10 border-rose-500/30 text-rose-300 block';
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
          alertEl.className = 'text-xs p-3 rounded-xl border font-mono bg-rose-500/10 border-rose-500/30 text-rose-300 block';
          alertEl.textContent = `❌ ${data.message || 'Đăng ký thất bại.'}`;
        }
      } catch (err) {
        if (alertEl) {
          alertEl.className = 'text-xs p-3 rounded-xl border font-mono bg-rose-500/10 border-rose-500/30 text-rose-300 block';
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
          alertBox.className = 'text-xs p-3 rounded-xl border font-mono bg-rose-500/10 border-rose-500/30 text-rose-300 block';
          alertBox.textContent = `❌ ${data.message}`;
        }
      } catch (err) {
        if (alertBox) {
          alertBox.className = 'text-xs p-3 rounded-xl border font-mono bg-rose-500/10 border-rose-500/30 text-rose-300 block';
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
      if (badge) badge.className = 'hidden sm:flex items-center space-x-2 text-xs bg-[#1e1f22] px-3 py-1.5 rounded-full border border-[#3f4147]';
      if (badgeText) {
        badgeText.className = 'text-emerald-400 font-mono';
        badgeText.textContent = 'Đã kết nối SSE';
      }
    };

    this.eventSource.onerror = () => {
      if (badgeText) {
        badgeText.className = 'text-rose-400 font-mono';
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
      if (data.quest) this.updateQuestRunningUI(data.quest);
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

    this.eventSource.addEventListener('quest_status', (e) => {
      this.updateQuestRunningUI(JSON.parse(e.data));
    });

    this.eventSource.addEventListener('purge_status', (e) => {
      this.updatePurgeUI(JSON.parse(e.data));
    });

    this.eventSource.addEventListener('stream_update', (e) => {
      this.updateStreamUI(JSON.parse(e.data));
    });

    this.eventSource.addEventListener('accounts_update', (e) => {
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
      if (data.quest) this.updateQuestRunningUI(data.quest);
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

  // --- DISCORD TOKEN AUTHENTICATION & MULTI-ACCOUNT (SAVED IN SERVER USER ACCOUNT) ---
  async login(token, showToast = true, label = '') {
    const alertBox = document.getElementById('tokenModalAlert');
    const btnSubmit = document.getElementById('btnSubmitToken');
    let cleanToken = (token || '').trim().replace(/^['"]|['"]$/g, '').replace(/^(Authorization:|Bearer|Bot)\s+/i, '').trim();

    if (!cleanToken) {
      if (alertBox) {
        alertBox.className = 'text-xs p-3 rounded-xl border font-mono bg-rose-500/10 border-rose-500/30 text-rose-300 block mb-2';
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
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: cleanToken, label: label || 'Tài khoản chính' })
      });
      const data = await res.json();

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
          alertBox.className = 'text-xs p-3 rounded-xl border font-mono bg-emerald-500/10 border-emerald-500/30 text-emerald-300 block mb-2';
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
          alertBox.className = 'text-xs p-3 rounded-xl border font-mono bg-rose-500/10 border-rose-500/30 text-rose-300 block mb-2';
          alertBox.textContent = `❌ Xác thực thất bại: ${errorMsg}`;
        } else if (showToast) {
          this.showToast(`Xác thực thất bại: ${errorMsg}`, 'error');
        }
      }
    } catch (err) {
      if (alertBox) {
        alertBox.className = 'text-xs p-3 rounded-xl border font-mono bg-rose-500/10 border-rose-500/30 text-rose-300 block mb-2';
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
        dotClass: 'bg-emerald-400',
        avatarDotClass: 'bg-emerald-500 animate-pulse',
        shortLabel: 'Còn hạn',
        emoji: '🟢',
        badgeText: acc.isActive ? '👑 CHÍNH • CÒN HẠN' : '👤 PHỤ • CÒN HẠN',
        badgeClass: acc.isActive ? 'bg-emerald-500 text-white font-mono' : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-mono',
        cardBorderClass: acc.isActive ? 'border-[#5865f2] shadow-xl shadow-indigo-500/10' : 'border-[#383a40]',
        bannerClass: acc.isActive ? 'from-indigo-600 via-indigo-500 to-purple-600' : 'from-[#2c2d31] via-[#35373d] to-[#40434a]',
        tokenPillClass: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20',
        tokenTag: '(Còn hạn)'
      };
    }
    if (status === 'expired') {
      return {
        status: 'expired',
        dotClass: 'bg-rose-500 animate-pulse',
        avatarDotClass: 'bg-rose-500 animate-pulse',
        shortLabel: 'Hết hạn (401)',
        emoji: '🔴',
        badgeText: '🔴 TOKEN HẾT HẠN (401)',
        badgeClass: 'bg-rose-600 text-white font-mono',
        cardBorderClass: 'border-rose-500/80 shadow-xl shadow-rose-500/10',
        bannerClass: 'from-rose-700/80 via-rose-600/70 to-red-700/80',
        tokenPillClass: 'text-rose-300 bg-rose-500/15 border-rose-500/40',
        tokenTag: '(Hết hạn)'
      };
    }
    if (status === 'error') {
      return {
        status: 'error',
        dotClass: 'bg-amber-400',
        avatarDotClass: 'bg-amber-400',
        shortLabel: 'Lỗi kiểm tra',
        emoji: '🟡',
        badgeText: '🟡 LỖI KIỂM TRA',
        badgeClass: 'bg-amber-500/90 text-black font-mono',
        cardBorderClass: 'border-amber-500/60',
        bannerClass: 'from-amber-700/60 via-[#35373d] to-[#40434a]',
        tokenPillClass: 'text-amber-300 bg-amber-500/10 border-amber-500/30',
        tokenTag: '(Lỗi kiểm tra)'
      };
    }
    return {
      status: 'unknown',
      dotClass: 'bg-amber-400',
      avatarDotClass: acc?.isActive ? 'bg-amber-400' : 'bg-gray-500',
      shortLabel: 'Chưa kiểm tra',
      emoji: '🟡',
      badgeText: acc?.isActive ? '👑 CHÍNH • CHƯA CHECK' : '👤 PHỤ • CHƯA CHECK',
      badgeClass: 'bg-black/50 text-amber-200 border border-amber-400/30 font-mono',
      cardBorderClass: acc?.isActive ? 'border-[#5865f2] shadow-xl shadow-indigo-500/10' : 'border-[#383a40]',
      bannerClass: acc?.isActive ? 'from-indigo-600 via-indigo-500 to-purple-600' : 'from-[#2c2d31] via-[#35373d] to-[#40434a]',
      tokenPillClass: 'text-amber-300 bg-amber-500/10 border-amber-500/20',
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
          <button id="btnExpiredRelogin" class="flex items-center space-x-2 bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/60 text-rose-200 px-3 py-1 rounded-xl text-xs font-bold transition-all cursor-pointer" title="Token đã hết hạn hoặc bị đổi mật khẩu — Bấm để dán lại Token mới">
            <img src="${avatarUrl}" class="w-6 h-6 rounded-full border border-rose-400/70 object-cover opacity-75">
            <div class="flex flex-col text-left leading-tight">
              <span class="max-w-[110px] truncate text-white">@${this.escapeHtml(activeAcc.username)}</span>
              <span class="text-[10px] text-rose-300 font-mono flex items-center space-x-1">
                <span class="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse inline-block"></span>
                <span>Hết hạn • Dán lại</span>
              </span>
            </div>
          </button>`;
        document.getElementById('btnExpiredRelogin')?.addEventListener('click', () => {
          this.openTokenModal(activeAcc.label || activeAcc.username, activeAcc.username);
        });
        return;
      }

      area.innerHTML = `
        <button id="btnLoginModal" onclick="window.discordApp?.openTokenModal()" class="flex items-center space-x-2 bg-[#5865f2] hover:bg-[#4752c4] text-white px-4 py-2 rounded-lg font-bold text-xs sm:text-sm transition-all shadow-md hover:shadow-indigo-500/25 cursor-pointer">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z"></path></svg>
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
      <div class="flex items-center space-x-2.5 bg-[#1e1f22] pl-2 pr-2.5 py-1 rounded-xl border ${isExpired ? 'border-rose-500/70' : 'border-[#383a40]'}">
        <img src="${avatarUrl}" alt="Avatar" class="w-7 h-7 rounded-full border ${isExpired ? 'border-rose-500/70' : 'border-emerald-500/60'} object-cover">
        <div class="flex flex-col leading-tight">
          <div class="flex items-center space-x-1">
            <span class="text-xs font-bold text-white max-w-[100px] truncate">${this.escapeHtml(displayName)}</span>
            <span class="text-[10px] text-[#949ba4] font-mono">@${this.escapeHtml(profile.username)}</span>
          </div>
          <span class="text-[10px] ${isExpired ? 'text-rose-400' : 'text-emerald-400'} font-mono flex items-center space-x-1">
            <span class="w-1.5 h-1.5 rounded-full ${isExpired ? 'bg-rose-500 animate-pulse' : 'bg-emerald-400'} inline-block"></span>
            <span>${isExpired ? 'Token Hết Hạn (401)' : 'Token Còn Hạn'}</span>
          </span>
        </div>
        <button id="btnLogout" title="Ngắt kết nối Discord hiện tại" class="ml-1 text-[#949ba4] hover:text-amber-400 p-1 rounded transition-colors cursor-pointer">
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

    // Populate Quests account dropdown
    const questSelect = document.getElementById('questAccountSelect');
    if (questSelect) {
      const curVal = questSelect.value;
      questSelect.innerHTML = '';
      (this.accounts || []).forEach(acc => {
        const meta = this.getTokenHealthMeta(acc);
        const opt = document.createElement('option');
        opt.value = acc.id;
        opt.textContent = `${meta.emoji} ${acc.label || acc.username} (@${acc.username}) ${meta.status === 'expired' ? '[Hết hạn]' : (acc.isActive ? '[👑 Đang cày]' : '')}`;
        if (acc.isActive) opt.selected = true;
        questSelect.appendChild(opt);
      });
      if (curVal && !questSelect.value) questSelect.value = curVal;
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
        <span class="text-[11px] text-[#949ba4] px-2 py-0.5 font-mono">0 tài khoản</span>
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
              ? 'bg-rose-500/20 text-rose-200 border border-rose-500/80 shadow-sm'
              : 'bg-[#5865f2] text-white shadow-sm ring-1 ring-indigo-300/40')
            : (meta.status === 'expired'
              ? 'bg-[#2b2d31] hover:bg-[#383a40] text-rose-300 border border-rose-500/50'
              : 'bg-[#2b2d31] hover:bg-[#383a40] text-[#949ba4] hover:text-white');
          return `
            <button class="nav-account-btn flex items-center space-x-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${btnStyle}" data-id="${acc.id}" title="@${this.escapeHtml(acc.username)} — ${meta.shortLabel}">
              <img src="${avatarUrl}" class="w-4 h-4 rounded-full object-cover ${meta.status === 'expired' ? 'opacity-65 grayscale' : ''}">
              <span class="max-w-[70px] truncate">${this.escapeHtml(acc.username)}</span>
              <span class="w-2 h-2 rounded-full ${meta.dotClass}" title="${meta.shortLabel}"></span>
            </button>
          `;
        }).join('')}
        <button onclick="window.discordApp?.openTokenModal()" class="text-xs px-2 py-1 text-[#949ba4] hover:text-white hover:bg-[#2b2d31] rounded-lg transition-all" title="Thêm tài khoản khác">+</button>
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
        <div class="col-span-full bg-[#242629] p-8 rounded-2xl border border-dashed border-[#3f4147] text-center space-y-3">
          <div class="w-12 h-12 mx-auto rounded-full bg-[#1e1f22] flex items-center justify-center text-[#949ba4]">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z"></path></svg>
          </div>
          <h4 class="text-sm font-bold text-white">Chưa có tài khoản nào được kết nối</h4>
          <p class="text-xs text-[#949ba4] max-w-sm mx-auto">Thêm tài khoản chính và tài khoản phụ để bắt đầu điều khiển và cày 5.000 giờ tự động.</p>
          <button onclick="window.discordApp?.openTokenModal()" class="bg-[#5865f2] hover:bg-[#4752c4] text-white text-xs px-4 py-2 rounded-xl font-bold shadow-md transition-all">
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
          <div class="bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 px-3 py-1.5 rounded-xl flex items-center justify-between text-xs font-medium">
            <span class="flex items-center space-x-1.5">
              <span class="w-2 h-2 rounded-full bg-emerald-400"></span>
              <span>Token còn hạn (${isVerified ? 'Email đã xác thực' : 'Chưa verify Gmail'})</span>
            </span>
            ${checkedTime ? `<span class="text-[10px] font-mono opacity-80">${checkedTime}</span>` : ''}
          </div>
        `;
      } else if (meta.status === 'expired') {
        tokenBoxHtml = `
          <div class="bg-rose-500/15 text-rose-300 border border-rose-500/50 px-3 py-2 rounded-xl space-y-1 text-xs">
            <div class="font-bold flex items-center justify-between">
              <span class="flex items-center space-x-1.5"><span class="w-2 h-2 rounded-full bg-rose-500 animate-pulse"></span><span>Token đã hết hạn / đổi mật khẩu</span></span>
              ${checkedTime ? `<span class="text-[10px] font-mono opacity-80">${checkedTime}</span>` : ''}
            </div>
            <div class="text-[11px] text-rose-200/80">${this.escapeHtml(acc.tokenError || 'Discord trả về 401 Unauthorized. Hãy lấy Token mới dán lại.')}</div>
          </div>
        `;
      } else {
        tokenBoxHtml = `
          <div class="bg-amber-500/10 text-amber-300 border border-amber-500/30 px-3 py-1.5 rounded-xl flex items-center justify-between text-xs">
            <span class="flex items-center space-x-1.5">
              <span class="w-2 h-2 rounded-full bg-amber-400"></span>
              <span>${meta.status === 'error' ? this.escapeHtml(acc.tokenError || 'Lỗi kiểm tra') : 'Chưa kiểm tra hạn Token'}</span>
            </span>
            <button class="btn-card-verify text-[10px] font-mono underline hover:text-white cursor-pointer" data-id="${acc.id}">Kiểm tra</button>
          </div>
        `;
      }

      let primaryActionHtml = '';
      if (meta.status === 'expired') {
        primaryActionHtml = `
          <button class="btn-card-relogin w-full bg-rose-600 hover:bg-rose-500 text-white py-2.5 rounded-xl text-xs font-bold transition-all shadow-md flex items-center justify-center space-x-1.5 cursor-pointer" data-id="${acc.id}">
            <span>🔑 Dán lại Token mới cho @${this.escapeHtml(acc.username)}</span>
          </button>
        `;
      } else if (!acc.isActive) {
        primaryActionHtml = `
          <button class="btn-card-switch w-full bg-[#5865f2] hover:bg-[#4752c4] text-white py-2.5 rounded-xl text-xs font-bold transition-all shadow-md flex items-center justify-center space-x-1.5 cursor-pointer" data-id="${acc.id}">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"></path></svg>
            <span>Kích hoạt làm Tài khoản chính</span>
          </button>
        `;
      } else {
        primaryActionHtml = `
          <div class="w-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 py-2 rounded-xl text-xs font-bold text-center font-mono flex items-center justify-center space-x-1.5">
            <span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
            <span>✓ ĐANG ĐIỀU KHIỂN CHÍNH</span>
          </div>
        `;
      }

      return `
        <div class="bg-[#242629] rounded-2xl border ${meta.cardBorderClass} overflow-hidden flex flex-col justify-between transition-all hover:border-[#5865f2]/60">
          <!-- Banner Header -->
          <div class="h-20 bg-gradient-to-r ${meta.bannerClass} px-4 py-3 flex items-start justify-between relative">
            <span class="text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full shadow-sm flex items-center space-x-1 ${meta.badgeClass}">
              <span>${meta.badgeText}</span>
            </span>
            <div class="flex items-center space-x-1.5">
              <button class="btn-card-verify bg-black/40 hover:bg-indigo-600/80 text-gray-200 hover:text-white px-2 py-1.5 rounded-lg text-[10px] font-mono transition-colors cursor-pointer" data-id="${acc.id}" title="Kiểm tra xem Token này còn hạn hay đã hết hạn">
                🔍 Check
              </button>
              <button class="btn-del-account bg-black/40 hover:bg-rose-600/80 text-gray-300 hover:text-white p-1.5 rounded-lg transition-colors cursor-pointer" data-id="${acc.id}" title="Xóa tài khoản khỏi danh sách">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path></svg>
              </button>
            </div>
          </div>

          <!-- Profile Body -->
          <div class="px-5 pb-5 pt-0 space-y-4">
            <!-- Avatar & ID Badge Row -->
            <div class="flex items-end justify-between -mt-9">
              <div class="relative">
                <img src="${avatarUrl}" class="w-16 h-16 rounded-2xl border-4 border-[#242629] object-cover shadow-xl bg-[#1e1f22] ${meta.status === 'expired' ? 'opacity-70 grayscale' : ''}">
                <span class="absolute bottom-1 right-1 w-3.5 h-3.5 rounded-full border-2 border-[#242629] ${meta.avatarDotClass}" title="${meta.shortLabel}"></span>
              </div>
              <div class="bg-[#1e1f22] border border-[#3f4147] px-3 py-1.5 rounded-xl text-right shadow-sm mb-0.5">
                <span class="text-[9px] text-[#949ba4] font-mono block uppercase tracking-wider">Discord ID</span>
                <span class="text-xs font-mono text-white font-bold tracking-tight">${acc.userId || 'N/A'}</span>
              </div>
            </div>

            <!-- Identity info -->
            <div>
              <h3 class="text-lg font-black text-white truncate">${this.escapeHtml(acc.global_name || acc.username)}</h3>
              <div class="text-xs text-indigo-400 font-mono font-bold">@${this.escapeHtml(acc.username)}</div>
            </div>

            <!-- Email, Token Status & Phone Block -->
            <div class="space-y-2 text-xs pt-2 border-t border-[#383a40]">
              <div class="flex items-center justify-between">
                <span class="text-[#949ba4]">Hộp thư Email:</span>
                <span class="font-mono text-white text-xs truncate max-w-[210px]" title="${this.escapeHtml(emailDisplay)}">${this.escapeHtml(emailDisplay)}</span>
              </div>

              <div>${tokenBoxHtml}</div>

              <div class="flex items-center justify-between text-xs pt-0.5">
                <span class="text-[#949ba4]">Số điện thoại:</span>
                <span class="font-mono text-gray-300">${this.escapeHtml(phoneDisplay)}</span>
              </div>
              <div class="flex items-center justify-between text-xs pt-0.5">
                <span class="text-[#949ba4]">Token đã lưu:</span>
                <span class="font-mono text-[11px] px-2 py-0.5 rounded border ${meta.tokenPillClass}">${this.escapeHtml(acc.tokenPreview || 'Đã mã hóa')} ${meta.tokenTag}</span>
              </div>
            </div>

            <!-- Card Actions -->
            <div class="pt-3 border-t border-[#383a40] space-y-2">
              ${primaryActionHtml}
              
              <div class="grid grid-cols-2 gap-2 text-xs">
                <button class="btn-card-farm bg-[#1e1f22] hover:bg-[#383a40] text-indigo-300 hover:text-white py-2 px-2.5 rounded-xl border border-[#3f4147] transition-all font-semibold flex items-center justify-center space-x-1 cursor-pointer" data-id="${acc.id}">
                  <span>⏳ Cày 5000h</span>
                </button>
                <button class="btn-card-viewer bg-[#1e1f22] hover:bg-[#383a40] text-emerald-300 hover:text-white py-2 px-2.5 rounded-xl border border-[#3f4147] transition-all font-semibold flex items-center justify-center space-x-1 cursor-pointer" data-id="${acc.id}">
                  <span>📺 Khán giả Stream</span>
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
    tbody.innerHTML = `<tr><td colspan="4" class="p-6 text-center text-[#949ba4]"><div class="inline-block animate-spin h-5 w-5 border-b-2 border-indigo-400"></div> Đang quét danh sách bạn bè...</td></tr>`;

    try {
      const res = await fetch('/api/friends');
      const data = await res.json();
      this.friendsList = data.data || [];
      this.renderFriendsTable();
    } catch (e) {
      tbody.innerHTML = `<tr><td colspan="4" class="p-6 text-center text-rose-400">Lỗi: ${e.message}</td></tr>`;
    }
  }

  renderFriendsTable() {
    const tbody = document.getElementById('friendsTableBody');
    const filtered = this.friendsList.filter(f => String(f.type) === String(this.currentFriendFilter));

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" class="p-6 text-center text-[#949ba4]">Không có mục nào trong danh mục này.</td></tr>`;
      return;
    }

    const typeNames = {
      '1': '<span class="text-emerald-400 font-bold">Bạn Bè</span>',
      '2': '<span class="text-rose-400 font-bold">Đã Chặn</span>',
      '3': '<span class="text-amber-400 font-bold">Lời Mời Đến</span>',
      '4': '<span class="text-blue-400 font-bold">Lời Mời Đã Gửi</span>'
    };

    tbody.innerHTML = filtered.map(f => {
      const u = f.user || {};
      const avatarUrl = u.avatar
        ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=32`
        : 'https://cdn.discordapp.com/embed/avatars/0.png';

      return `
        <tr class="hover:bg-white/[0.02]">
          <td class="p-3"><input type="checkbox" class="friend-checkbox" value="${u.id}"></td>
          <td class="p-3 flex items-center space-x-2.5">
            <img src="${avatarUrl}" class="w-6 h-6 rounded-full object-cover">
            <div>
              <span class="font-bold text-white">${this.escapeHtml(u.global_name || u.username)}</span>
              <span class="text-[#949ba4] text-[10px] block">@${this.escapeHtml(u.username)}</span>
            </div>
          </td>
          <td class="p-3 font-mono text-[#949ba4]">${u.id}</td>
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
    tbody.innerHTML = `<tr><td colspan="4" class="p-6 text-center text-[#949ba4]"><div class="inline-block animate-spin h-5 w-5 border-b-2 border-indigo-400"></div> Đang quét các Server đã tham gia...</td></tr>`;

    try {
      const res = await fetch('/api/servers');
      const data = await res.json();
      this.serversList = data.data || [];
      this.renderServersTable();
    } catch (e) {
      tbody.innerHTML = `<tr><td colspan="4" class="p-6 text-center text-rose-400">Lỗi: ${e.message}</td></tr>`;
    }
  }

  renderServersTable() {
    const tbody = document.getElementById('serversTableBody');
    if (!this.serversList || this.serversList.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" class="p-6 text-center text-[#949ba4]">Không tìm thấy Server nào.</td></tr>`;
      return;
    }

    tbody.innerHTML = this.serversList.map(s => {
      const iconUrl = s.icon
        ? `https://cdn.discordapp.com/icons/${s.id}/${s.icon}.png?size=32`
        : 'https://cdn.discordapp.com/embed/avatars/0.png';

      return `
        <tr class="hover:bg-white/[0.02]">
          <td class="p-3"><input type="checkbox" class="server-checkbox" value="${s.id}"></td>
          <td class="p-3 flex items-center space-x-2.5">
            <img src="${iconUrl}" class="w-6 h-6 rounded-lg object-cover">
            <span class="font-bold text-white">${this.escapeHtml(s.name)}</span>
          </td>
          <td class="p-3 font-mono text-[#949ba4]">${s.id}</td>
          <td class="p-3 font-mono text-[11px]">${s.owner ? '<span class="text-amber-400 font-bold">Owner 👑</span>' : '<span class="text-gray-400">Thành viên</span>'}</td>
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
      container.innerHTML = `<div class="col-span-full text-center py-6 text-xs text-[#949ba4]">Vui lòng dán Token Discord trước để quét thiết bị.</div>`;
      return;
    }
    container.innerHTML = `<div class="col-span-full text-center py-6 text-xs text-[#949ba4]">Đang quét các phiên đăng nhập...</div>`;

    const res = await fetch('/api/security/sessions');
    const data = await res.json();
    const sessions = data.data || [];

    if (sessions.length === 0) {
      container.innerHTML = `<div class="col-span-full text-center py-6 text-xs text-[#949ba4]">Không tìm thấy phiên đăng nhập mở rộng.</div>`;
      return;
    }

    container.innerHTML = sessions.map(s => `
      <div class="bg-[#1e1f22] p-3 rounded-xl border border-[#383a40] space-y-1 text-xs font-mono">
        <div class="flex items-center justify-between">
          <span class="font-bold text-white">${this.escapeHtml(s.client_info?.os || 'Desktop')}</span>
          <span class="text-[10px] text-emerald-400 font-bold">${s.current_session ? 'Hiện tại' : ''}</span>
        </div>
        <div class="text-[11px] text-[#949ba4]">Client: ${this.escapeHtml(s.client_info?.client || 'Discord Client')}</div>
        <div class="text-[10px] text-gray-500">Hoạt động: ${s.approx_last_used_time ? new Date(s.approx_last_used_time).toLocaleString('vi-VN') : 'Gần đây'}</div>
      </div>
    `).join('');
  }

  async loadOAuth() {
    const container = document.getElementById('oauthTokensList');
    if (!this.hasActiveDiscord()) {
      container.innerHTML = `<div class="text-center py-6 text-xs text-[#949ba4]">Vui lòng dán Token Discord trước để quét ứng dụng OAuth2.</div>`;
      return;
    }
    container.innerHTML = `<div class="text-center py-6 text-xs text-[#949ba4]">Đang quét các ứng dụng OAuth2...</div>`;

    const res = await fetch('/api/security/oauth');
    const data = await res.json();
    const tokens = data.data || [];

    if (tokens.length === 0) {
      container.innerHTML = `<div class="text-center py-6 text-xs text-[#949ba4]">Không có ứng dụng nào được cấp quyền ủy quyền.</div>`;
      return;
    }

    container.innerHTML = tokens.map(t => {
      const app = t.application || {};
      const iconUrl = app.icon
        ? `https://cdn.discordapp.com/app-icons/${app.id}/${app.icon}.png?size=32`
        : 'https://cdn.discordapp.com/embed/avatars/0.png';

      return `
        <div class="flex items-center justify-between bg-[#1e1f22] p-2.5 rounded-xl border border-[#383a40]">
          <div class="flex items-center space-x-2.5">
            <img src="${iconUrl}" class="w-7 h-7 rounded-lg object-cover">
            <div>
              <span class="text-xs font-bold text-white">${this.escapeHtml(app.name || 'Bot')}</span>
              <span class="text-[10px] text-[#949ba4] block">Scopes: ${(t.scopes || []).join(', ')}</span>
            </div>
          </div>
          <button class="btn-revoke-oauth bg-rose-600/20 hover:bg-rose-600 text-rose-300 hover:text-white px-2 py-1 rounded text-xs font-bold transition-all" data-id="${t.id}">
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
      badge.className = 'text-xs font-mono px-2.5 py-0.5 rounded-full bg-yellow-500/20 text-yellow-300 border border-yellow-500/30';
    } else if (isRunning) {
      btnPause.textContent = 'Tạm dừng';
      btnPause.onclick = () => this.pauseDiversity();
      badge.textContent = 'Đang chạy (Live)';
      badge.className = 'text-xs font-mono px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 pulse-indicator';
    } else if (status.status === 'completed') {
      badge.textContent = 'Hoàn thành!';
      badge.className = 'text-xs font-mono px-2.5 py-0.5 rounded-full bg-blue-500/20 text-blue-300 border border-blue-500/30';
    } else {
      badge.textContent = 'Sẵn sàng';
      badge.className = 'text-xs font-mono px-2.5 py-0.5 rounded-full bg-gray-500/20 text-gray-300 border border-gray-500/30';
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
      <button class="playtime-preset-chip text-xs px-3 py-1.5 rounded-lg border border-[#3f4147] transition-all ${idx === 0 ? 'bg-[#5865f2] text-white font-bold' : 'bg-[#1e1f22] text-[#dbdee1] hover:bg-[#383a40]'}"
        data-id="${p.id}" data-name="${p.name}" data-exe="${p.executable}">
        ${p.name}
      </button>
    `).join('');

    container.querySelectorAll('.playtime-preset-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        container.querySelectorAll('.playtime-preset-chip').forEach(b => {
          b.className = 'playtime-preset-chip text-xs px-3 py-1.5 rounded-lg border border-[#3f4147] transition-all bg-[#1e1f22] text-[#dbdee1] hover:bg-[#383a40]';
        });
        btn.className = 'playtime-preset-chip text-xs px-3 py-1.5 rounded-lg border border-[#3f4147] transition-all bg-[#5865f2] text-white font-bold';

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
      <div class="flex items-center space-x-1.5 p-1.5 rounded-lg bg-[#2b2d31] border border-[#383a40] text-[11px] hover:border-indigo-500/50 transition-all select-none" title="${g.name} (${g.executable})">
        <span class="w-4 h-4 rounded-full bg-indigo-500/20 text-indigo-300 font-mono text-[9px] flex items-center justify-center font-bold flex-shrink-0">${i + 1}</span>
        <span class="text-gray-200 font-medium truncate">${g.name}</span>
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
        btnMulti.className = 'px-3.5 py-1.5 rounded-lg text-xs font-black transition-all flex items-center space-x-2 bg-[#5865f2] text-white shadow-md cursor-pointer';
        btnSingle.className = 'px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center space-x-1.5 text-[#949ba4] hover:text-white cursor-pointer';
      } else {
        btnMulti.className = 'px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center space-x-2 text-[#949ba4] hover:text-white cursor-pointer';
        btnSingle.className = 'px-3.5 py-1.5 rounded-lg text-xs font-black transition-all flex items-center space-x-1.5 bg-[#5865f2] text-white shadow-md cursor-pointer';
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
        speedTag.innerHTML = `<span>⚡ Tốc độ tích lũy:</span> <strong class="text-amber-300 font-black">+30.0 Giờ / 1h thực</strong> <span class="text-[#949ba4] font-normal">(+720h / ngày)</span>`;
      } else {
        speedTag.innerHTML = `<span>⚡ Tốc độ tích lũy:</span> <strong class="text-indigo-300 font-bold">+1.0 Giờ / 1h thực</strong> <span class="text-[#949ba4] font-normal">(+24h / ngày)</span>`;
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
      badge.className = 'text-xs font-mono px-3 py-1 rounded-xl bg-amber-500/20 text-amber-300 border border-amber-500/40 flex items-center space-x-1.5 animate-pulse';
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
    if (spinner) spinner.className = 'inline-block animate-spin text-amber-400 text-sm';
    if (gameLabel) gameLabel.textContent = game.name;
    if (batchLabel) batchLabel.textContent = `Đợt 1 / ${totalBatches}`;
    if (percentText) percentText.textContent = '10%';
    if (bar) bar.style.width = '10%';
    if (detailText) detailText.textContent = `Đang nạp: ${Math.round(targetHours / totalBatches).toLocaleString()} / ${targetHours.toLocaleString()} Giờ`;
    if (statusText) {
      statusText.className = 'text-amber-400 font-semibold flex items-center space-x-1.5';
      statusText.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-400 animate-ping"></span><span>Đang gửi Science Telemetry đợt 1...</span>`;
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
          statusText.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-400 animate-ping"></span><span>Đang gửi Science Telemetry đợt ${simulatedBatch}...</span>`;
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
          statusText.className = 'text-rose-400 font-semibold flex items-center space-x-1.5';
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
          statusText.className = 'text-emerald-400 font-bold flex items-center space-x-1.5';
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
        statusText.className = 'text-rose-400 font-semibold flex items-center space-x-1.5';
        statusText.innerHTML = `<span>❌ Lỗi mạng: ${this.escapeHtml(e.message)}</span>`;
      }
      if (spinner) spinner.className = 'hidden';
      this.showToast(`Lỗi: ${e.message}`, 'error');
    } finally {
      clearInterval(ticker);
      if (badge) {
        badge.className = 'text-xs font-mono px-3 py-1 rounded-xl bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 flex items-center space-x-1.5 font-bold';
        badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400"></span><span>Đã hoàn tất</span>`;
        setTimeout(() => {
          badge.className = 'text-xs font-mono px-3 py-1 rounded-xl bg-amber-500/10 text-amber-300 border border-amber-500/30 flex items-center space-x-1.5';
          badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-400 animate-pulse"></span><span>Sẵn sàng bơm</span>`;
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
      badge.className = 'text-xs font-mono px-3 py-1 rounded-xl bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 flex items-center space-x-1.5 animate-pulse';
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
          badge.className = 'text-xs font-mono px-3 py-1 rounded-xl bg-indigo-500/10 text-indigo-300 border border-indigo-500/30 flex items-center space-x-1.5';
          badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-indigo-400 animate-pulse"></span><span>Sẵn sàng nạp</span>`;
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
        badge.className = 'text-xs font-mono px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-bold';
        badge.textContent = 'Đang cày (Active)';
      } else {
        badge.className = 'text-xs font-mono px-2.5 py-0.5 rounded-full bg-gray-500/20 text-gray-300 border border-gray-500/30';
        badge.textContent = 'Sẵn sàng';
      }
    }

    const cloudBadge = document.getElementById('playtimeCloudBadge');
    if (cloudBadge) {
      if (isRunning) {
        cloudBadge.className = 'text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 flex items-center space-x-1.5 font-bold';
        cloudBadge.innerHTML = '<span class="w-2 h-2 rounded-full bg-emerald-400 animate-ping"></span><span>Cloud 24/7 Running</span>';
      } else {
        cloudBadge.className = 'text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-gray-500/10 text-gray-400 border border-gray-500/20 flex items-center space-x-1';
        cloudBadge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-gray-500"></span><span>Cloud 24/7 Standby</span>';
      }
    }

    // Auto Hourly Inject UI
    const autoBadge = document.getElementById('autoInjectStatusBadge');
    if (autoBadge) {
      if (status.autoHourlyInject) {
        autoBadge.className = 'bg-emerald-500/20 text-emerald-300 text-[10px] px-2 py-0.5 rounded-full font-bold border border-emerald-500/30';
        autoBadge.textContent = 'Đang bật';
      } else {
        autoBadge.className = 'bg-gray-500/20 text-gray-400 text-[10px] px-2 py-0.5 rounded-full font-bold border border-gray-500/30';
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
          statusText.className = 'text-amber-400 font-semibold flex items-center space-x-1.5';
          statusText.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-400 animate-ping"></span><span>${this.escapeHtml(turbo.message || 'Đang gửi Science Telemetry...')}</span>`;
          if (spinner) spinner.className = 'inline-block animate-spin text-amber-400 text-sm';
        } else if (turbo.status === 'completed') {
          statusText.className = 'text-emerald-400 font-bold flex items-center space-x-1.5';
          statusText.innerHTML = `<span>✅ ${this.escapeHtml(turbo.message || 'Hoàn tất bơm 100%')}</span>`;
          if (spinner) spinner.className = 'hidden';
          if (bar) bar.style.width = '100%';
          if (percentText) percentText.textContent = '100%';
        } else if (turbo.status === 'error') {
          statusText.className = 'text-rose-400 font-semibold flex items-center space-x-1.5';
          statusText.innerHTML = `<span>❌ ${this.escapeHtml(turbo.message || 'Lỗi bơm giờ')}</span>`;
          if (spinner) spinner.className = 'hidden';
        }
      }

      if (turboBadge) {
        if (turbo.status === 'running') {
          turboBadge.className = 'text-xs font-mono px-3 py-1 rounded-xl bg-amber-500/20 text-amber-300 border border-amber-500/40 flex items-center space-x-1.5 animate-pulse';
          turboBadge.innerHTML = `<span class="inline-block animate-spin mr-1">↻</span><span>Đang bơm (${turbo.percent}%)...</span>`;
        } else if (turbo.status === 'completed') {
          turboBadge.className = 'text-xs font-mono px-3 py-1 rounded-xl bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 flex items-center space-x-1.5 font-bold';
          turboBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400"></span><span>Hoàn tất 100%</span>`;
          setTimeout(() => {
            turboBadge.className = 'text-xs font-mono px-3 py-1 rounded-xl bg-amber-500/10 text-amber-300 border border-amber-500/30 flex items-center space-x-1.5';
            turboBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-400 animate-pulse"></span><span>Sẵn sàng bơm</span>`;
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

    const resolution = document.getElementById('streamResolution')?.value || '720p';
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
          fps: 15,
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
        this.showToast('🎉 Đã kích hoạt Opcode 20 (STREAM_WATCH) cho nick phụ vào danh sách Spectators!', 'success');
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
        btnStart.className = 'flex-1 bg-[#313338] text-gray-400 py-2.5 rounded-lg font-bold text-xs cursor-not-allowed';
        btnStart.innerHTML = '<span>● Đang Stream 24/7</span>';
      }
      if (btnStop) {
        btnStop.disabled = false;
        btnStop.className = 'bg-[#da373c] hover:bg-[#c02e33] text-white px-5 py-2.5 rounded-lg font-bold text-xs shadow-md transition-all cursor-pointer';
      }
      if (badge) {
        badge.className = 'text-xs font-mono px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30';
        badge.textContent = 'Đang phát Go Live';
      }
    } else {
      if (btnStart) {
        btnStart.disabled = false;
        btnStart.className = 'flex-1 bg-[#5865f2] hover:bg-[#4752c4] text-white py-2.5 rounded-lg font-bold text-xs shadow-md transition-all flex items-center justify-center space-x-2 cursor-pointer';
        btnStart.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg><span>Bắt đầu Treo Stream 24/7 (Headless)</span>';
      }
      if (btnStop) {
        btnStop.disabled = true;
        btnStop.className = 'disabled:opacity-40 disabled:cursor-not-allowed bg-[#da373c] text-white px-5 py-2.5 rounded-lg font-bold text-xs';
      }
      if (badge) {
        badge.className = 'text-xs font-mono px-3 py-1 rounded-full bg-gray-500/20 text-gray-300 border border-gray-500/30';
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
        loopInfo.className = 'text-[11px] text-rose-400 mt-1 font-mono break-words';
        loopInfo.textContent = status.lastError;
      } else if (status.running) {
        loopInfo.className = 'text-[11px] text-emerald-300 mt-1 font-mono';
        const rxInfo = typeof status.viewerVideoPacketsReceived === 'number' ? ` • RX: ${status.viewerVideoPacketsReceived}` : '';
        loopInfo.textContent = `Frames: ${status.videoFramesSent || 0} • TX: ${status.udpPacketsSent || 0}${rxInfo}`;
      } else {
        loopInfo.className = 'text-[11px] text-[#949ba4] mt-1 font-mono';
        loopInfo.textContent = status.protocolSummary || 'Voice v8 • AEAD + DAVE E2EE';
      }
    }

    const encIndicator = document.getElementById('streamEncryptionIndicator');
    if (encIndicator) {
      if (status.rtcConnected) {
        const aead = status.encryptionMode || 'aead';
        const daveVer = status.daveProtocolVersion ?? 0;
        if (daveVer > 0 && status.daveCanEncrypt) {
          encIndicator.className = 'font-semibold text-emerald-400 font-mono text-right';
          encIndicator.textContent = `${aead} + DAVE v${daveVer} 🔒`;
        } else if (daveVer > 0) {
          encIndicator.className = 'font-semibold text-amber-300 font-mono text-right';
          encIndicator.textContent = `${aead} + DAVE v${daveVer} (MLS Sync...)`;
        } else {
          encIndicator.className = 'font-semibold text-cyan-300 font-mono text-right';
          encIndicator.textContent = `${aead} (No DAVE)`;
        }
      } else if (status.running) {
        encIndicator.className = 'font-semibold text-amber-400 font-mono text-right';
        encIndicator.textContent = 'Đang bắt tay AEAD/DAVE...';
      } else {
        encIndicator.className = 'font-semibold text-gray-400 font-mono text-right';
        encIndicator.textContent = 'Chờ kết nối';
      }
    }

    if (streamerIndicator) {
      if (status.streamerState === 'streaming') {
        streamerIndicator.className = 'font-semibold text-emerald-400 font-mono';
        streamerIndicator.textContent = status.rtcConnected ? '● Go Live RTC + DAVE' : '● Đang Stream Go Live';
      } else if (status.streamerState === 'connected') {
        streamerIndicator.className = 'font-semibold text-blue-400 font-mono';
        streamerIndicator.textContent = 'Đã vào phòng';
      } else if (status.streamerState === 'connecting' || status.streamerState === 'logging_in') {
        streamerIndicator.className = 'font-semibold text-amber-400 font-mono';
        streamerIndicator.textContent = 'Đang kết nối RTC...';
      } else if (status.streamerState === 'error') {
        streamerIndicator.className = 'font-semibold text-rose-400 font-mono';
        streamerIndicator.textContent = 'Lỗi kết nối';
      } else {
        streamerIndicator.className = 'font-semibold text-gray-400 font-mono';
        streamerIndicator.textContent = 'Chưa kết nối';
      }
    }

    if (viewerIndicator) {
      if (status.viewerState === 'watching' || status.viewerState === 'connected') {
        viewerIndicator.className = 'font-semibold text-emerald-400 font-mono';
        viewerIndicator.textContent = status.viewerRtcConnected ? '● Đang xem (RTC+DAVE)' : '● Đã vào làm khán giả';
      } else if (status.viewerState === 'connecting' || status.viewerState === 'logging_in') {
        viewerIndicator.className = 'font-semibold text-amber-400 font-mono';
        viewerIndicator.textContent = 'Đang kết nối RTC...';
      } else if (status.viewerState === 'disabled') {
        viewerIndicator.className = 'font-semibold text-amber-300 font-mono';
        viewerIndicator.textContent = 'Chờ vào thủ công';
      } else if (status.viewerState === 'error') {
        viewerIndicator.className = 'font-semibold text-rose-400 font-mono';
        viewerIndicator.textContent = 'Lỗi kết nối nick phụ';
      } else {
        viewerIndicator.className = 'font-semibold text-gray-400 font-mono';
        viewerIndicator.textContent = 'Chưa vào phòng';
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
        liveGameIndicator.className = 'font-bold text-amber-300 font-mono';
        liveGameIndicator.textContent = status.gameTitle || 'VALORANT';
      } else {
        liveGameIndicator.className = 'font-semibold text-gray-400 font-mono';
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
        specBadgeEl.className = 'text-[10px] text-emerald-400 font-mono flex items-center space-x-1';
        specBadgeEl.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span><span>Đang tính giờ</span>';
      } else if (status.running) {
        specBadgeEl.className = 'text-[10px] text-amber-400 font-mono flex items-center space-x-1';
        specBadgeEl.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-amber-400"></span><span>Chờ người xem</span>';
      } else {
        specBadgeEl.className = 'text-[10px] text-gray-500 font-mono';
        specBadgeEl.textContent = 'Ngoại tuyến';
      }
    }

    if (specListEl) {
      if (!status.running) {
        specListEl.innerHTML = '<div class="text-[11px] text-[#949ba4] italic text-center py-2">Chưa bật luồng stream...</div>';
      } else if (specs.length === 0) {
        specListEl.innerHTML = '<div class="text-[11px] text-amber-300/80 italic text-center py-2">Đang chờ tài khoản phụ / bạn bè vào xem...</div>';
      } else {
        specListEl.innerHTML = specs.map(s => {
          const safeName = this.escapeHtml(s.displayName || s.username || 'User');
          const safeUser = this.escapeHtml(s.username || s.displayName || 'user');
          const avatarUrl = s.avatar || 'https://cdn.discordapp.com/embed/avatars/0.png';
          const isBot = Boolean(s.isViewerBot);
          const isWatching = Boolean(s.isWatching || isBot);

          const badgeHtml = isBot
            ? '<span class="text-[10px] px-2 py-0.5 rounded-full font-bold border bg-purple-500/20 text-purple-300 border-purple-500/30">🤖 Acc Phụ • Đang xem</span>'
            : isWatching
            ? `<button onclick="window.discordApp?.toggleSpectator('${s.id}')" title="Nhấn để đổi trạng thái" class="cursor-pointer text-[10px] px-2 py-0.5 rounded-full font-bold border bg-emerald-500/20 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/30 transition-colors">👁️ Đang xem stream</button>`
            : `<button onclick="window.discordApp?.toggleSpectator('${s.id}')" title="Nhấn để đánh dấu đang xem stream" class="cursor-pointer text-[10px] px-2 py-0.5 rounded-full font-medium border bg-blue-500/10 text-blue-300 border-blue-500/20 hover:bg-blue-500/20 transition-colors">🎧 Trong phòng thoại</button>`;

          const indicatorDot = isWatching
            ? '<span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" title="Đang xem stream (Đang tính giờ Huy hiệu)"></span>'
            : '<span class="w-2 h-2 rounded-full bg-blue-400/60" title="Có mặt trong kênh thoại"></span>';

          return `
            <div class="flex items-center justify-between p-2 rounded-lg bg-[#2b2d31] border border-[#383a40]">
              <div class="flex items-center space-x-2">
                <img src="${avatarUrl}" class="w-6 h-6 rounded-full border border-gray-600 object-cover" onerror="this.src='https://cdn.discordapp.com/embed/avatars/0.png'">
                <div class="flex flex-col">
                  <span class="text-xs font-bold text-white leading-none">${safeName}</span>
                  <span class="text-[10px] text-[#949ba4] font-mono leading-none mt-0.5">@${safeUser}</span>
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

  // --- BADGES: QUESTS ---
  async loadQuests() {
    return; // Đã vô hiệu hóa hoàn toàn
    const grid = document.getElementById('questsGrid');
    if (!grid) return;
    grid.innerHTML = `<div class="col-span-full text-center py-8 text-[#949ba4]"><div class="inline-block animate-spin h-6 w-6 border-b-2 border-amber-400 mb-2"></div><p>Đang quét Discord Quests từ máy chủ...</p></div>`;

    try {
      const activeAcc = (this.accounts || []).find(a => a.isActive);
      let accToken = null;
      try {
        const permAccounts = (typeof this.getPermanentAccounts === 'function') ? this.getPermanentAccounts() : [];
        const permAcc = activeAcc ? permAccounts.find(a => a.id === activeAcc.id || a.userId === activeAcc.userId) : null;
        let storedToken = null;
        if (typeof this.getStoredToken === 'function' && activeAcc) {
          storedToken = this.getStoredToken(activeAcc.userId) || this.getStoredToken(activeAcc.id);
        }
        if (!storedToken && activeAcc) {
          const rawTokens = JSON.parse(localStorage.getItem('discord_tokens_vault') || '{}');
          storedToken = rawTokens[String(activeAcc.userId)] || rawTokens[String(activeAcc.id)] || null;
        }
        accToken = permAcc?.token || storedToken || activeAcc?.token || null;
      } catch (err) {}

      const effectiveToken = accToken || this.token || localStorage.getItem('discord_user_token');
      if (effectiveToken) {
        this.token = effectiveToken;
        localStorage.setItem('discord_user_token', effectiveToken);
      }

      const headers = {};
      if (effectiveToken) headers['Authorization'] = effectiveToken;

      const res = await fetch('/api/quests', { headers });
      const data = await res.json();

      if (!data.success) {
        grid.innerHTML = `<div class="col-span-full text-center py-8 text-rose-400">❌ ${this.escapeHtml(data.message || 'Lỗi tải danh sách Quests.')}</div>`;
        return;
      }

      this.cachedQuests = data.quests || [];
      this.renderQuestsGrid();
    } catch (e) {
      grid.innerHTML = `<div class="col-span-full text-center py-6 text-rose-400">Lỗi tải Quests: ${e.message}</div>`;
    }
  }

  renderQuestsGrid() {
    const grid = document.getElementById('questsGrid');
    if (!grid) return;

    const allQuests = this.cachedQuests || [];
    const now = new Date();

    const btnFilterActive = document.getElementById('filterActiveQuests');
    const btnFilterAll = document.getElementById('filterAllQuests');
    const countText = document.getElementById('questFilterCountText');

    let filtered = allQuests;
    if (this.questFilter === 'active') {
      filtered = allQuests.filter(q => {
        const expiresAt = q.config?.expires_at ? new Date(q.config.expires_at) : null;
        return !expiresAt || expiresAt >= now;
      });
      if (btnFilterActive && btnFilterAll) {
        btnFilterActive.className = 'bg-amber-500/20 text-amber-300 border border-amber-500/40 px-3 py-1 rounded-lg font-bold hover:bg-amber-500/30 transition-all cursor-pointer';
        btnFilterAll.className = 'bg-[#1e1f22] text-[#949ba4] border border-[#3f4147] px-3 py-1 rounded-lg hover:text-white transition-all cursor-pointer';
      }
    } else {
      if (btnFilterActive && btnFilterAll) {
        btnFilterActive.className = 'bg-[#1e1f22] text-[#949ba4] border border-[#3f4147] px-3 py-1 rounded-lg hover:text-white transition-all cursor-pointer';
        btnFilterAll.className = 'bg-amber-500/20 text-amber-300 border border-amber-500/40 px-3 py-1 rounded-lg font-bold hover:bg-amber-500/30 transition-all cursor-pointer';
      }
    }

    if (countText) {
      countText.textContent = `Đang hiển thị: ${filtered.length} / ${allQuests.length} Quests`;
    }

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="col-span-full text-center py-8 text-[#949ba4]">Hiện không có Quest nào khả dụng hoặc bạn đã hoàn thành hết!</div>`;
      return;
    }

    // Sort: uncompleted first
    filtered.sort((a, b) => {
      const aDone = Boolean(a.user_status?.completed_at);
      const bDone = Boolean(b.user_status?.completed_at);
      if (aDone === bDone) return 0;
      return aDone ? 1 : -1;
    });

    grid.innerHTML = filtered.map(q => {
      const questName = q.config?.messages?.quest_name || q.config?.messages?.game_title || 'Discord Quest';
      const gameTitle = q.config?.messages?.game_title || q.config?.application?.name || 'Game';
      const appId = q.config?.application?.id || '';
      const tasksObj = q.config?.task_config_v2?.tasks || q.config?.task_config?.tasks || {};
      const isVideo = Boolean(tasksObj.WATCH_VIDEO);
      const taskObj = tasksObj.WATCH_VIDEO || tasksObj.PLAY_ON_DESKTOP || Object.values(tasksObj)[0];
      const targetSeconds = taskObj?.target || (isVideo ? 30 : 900);
      const targetMins = Math.round(targetSeconds / 60);
      const isCompleted = Boolean(q.user_status?.completed_at);
      const isClaimed = Boolean(q.user_status?.claimed_at);
      const expiresAt = q.config?.expires_at ? new Date(q.config.expires_at) : null;
      const isExpired = expiresAt && expiresAt < now;

      let actionButton = '';
      if (isClaimed) {
        actionButton = `<button disabled class="w-full bg-[#1e1f22] text-[#949ba4] py-2 rounded-xl text-xs font-semibold border border-[#3f4147] cursor-not-allowed">✅ Đã nhận thưởng</button>`;
      } else if (isCompleted) {
        actionButton = `<button class="btn-claim-quest w-full bg-emerald-500 hover:bg-emerald-600 text-black py-2 rounded-xl text-xs font-bold transition-all shadow-md cursor-pointer" data-id="${q.id}">🎁 Bấm Nhận Thưởng Ngay</button>`;
      } else if (isExpired) {
        actionButton = `<button disabled class="w-full bg-[#1e1f22] text-stone-500 py-2 rounded-xl text-xs font-semibold border border-[#3f4147] cursor-not-allowed">⏳ Đã hết hạn chiến dịch</button>`;
      } else if (isVideo) {
        actionButton = `<button class="btn-farm-quest w-full bg-indigo-500 hover:bg-indigo-600 text-white py-2 rounded-xl text-xs font-bold transition-all shadow-md cursor-pointer flex items-center justify-center space-x-1.5"
          data-id="${q.id}" data-name="${this.escapeHtml(questName)}" data-appid="${appId}" data-gamename="${this.escapeHtml(gameTitle)}" data-target="${targetSeconds}">
          <span>🎬 Xem Trailer (${targetSeconds}s & Nhận Quà)</span>
        </button>`;
      } else {
        actionButton = `<button class="btn-farm-quest w-full bg-amber-500 hover:bg-amber-600 text-black py-2 rounded-xl text-xs font-bold transition-all shadow-md cursor-pointer flex items-center justify-center space-x-1.5"
          data-id="${q.id}" data-name="${this.escapeHtml(questName)}" data-appid="${appId}" data-gamename="${this.escapeHtml(gameTitle)}" data-target="${targetSeconds}">
          <span>⚡ Tự Động Cày (${targetMins} phút)</span>
        </button>`;
      }

      const statusBadge = isCompleted 
        ? '<span class="text-emerald-400 font-semibold">Hoàn thành 100%</span>' 
        : (isExpired 
          ? '<span class="text-stone-500 font-semibold">Đã kết thúc</span>' 
          : (isVideo 
            ? '<span class="text-indigo-400 font-semibold">🎬 Trailer 30s</span>' 
            : '<span class="text-amber-300 font-semibold">🎮 Đang mở</span>'));

      return `
        <div class="bg-[#242629] rounded-2xl border ${isExpired ? 'border-[#2f3136] opacity-60' : (isVideo ? 'border-indigo-500/30 hover:border-indigo-500/60' : 'border-[#383a40] hover:border-amber-500/40')} p-5 flex flex-col justify-between space-y-4 shadow-lg transition-all group">
          <div>
            <div class="flex items-center justify-between text-[11px] mb-1">
              <span class="${isVideo ? 'text-indigo-400' : 'text-amber-400'} font-mono font-bold">AppID: ${appId || 'Web/Trailer'}</span>
              ${statusBadge}
            </div>
            <h3 class="text-base font-bold text-white group-hover:text-amber-300 transition-colors">${this.escapeHtml(questName)}</h3>
            <p class="text-xs text-[#949ba4] mt-1">Trò chơi: <strong class="text-indigo-300">${this.escapeHtml(gameTitle)}</strong></p>
          </div>
          ${actionButton}
        </div>
      `;
    }).join('');

    // Wire Farm buttons
    grid.querySelectorAll('.btn-farm-quest').forEach(btn => {
      btn.addEventListener('click', async () => {
        this.showToast(`🚀 Bắt đầu cày Quest: "${btn.dataset.name}"...`, 'info');
        btn.disabled = true;
        btn.innerHTML = `<span class="inline-block animate-spin mr-1">↻</span><span>Đang chạy...</span>`;
        const res = await fetch('/api/quests/start-farm', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': this.token || ''
          },
          body: JSON.stringify({
            questId: btn.dataset.id,
            questName: btn.dataset.name,
            applicationId: btn.dataset.appid,
            gameName: btn.dataset.gamename,
            targetSeconds: parseInt(btn.dataset.target) || 900
          })
        });
        const result = await res.json();
        if (!result.success) {
          this.showToast(result.message || 'Lỗi cày quest', 'error');
          btn.disabled = false;
          btn.textContent = '⚡ Tự Động Cày';
        }
      });
    });

    // Wire Claim buttons
    grid.querySelectorAll('.btn-claim-quest').forEach(btn => {
      btn.addEventListener('click', async () => {
        this.showToast('🎁 Đang nhận phần thưởng Quest...', 'info');
        const res = await fetch('/api/quests/claim', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': this.token || ''
          },
          body: JSON.stringify({ questId: btn.dataset.id })
        });
        const result = await res.json();
        if (result.success) {
          this.showToast('🎉 Nhận thưởng thành công!', 'success');
          this.loadQuests();
        } else {
          this.showToast(`Lỗi nhận thưởng: ${result.message}`, 'error');
        }
      });
    });
  }

  updateQuestRunningUI(status) {
    if (!status) return;

    const btnAuto = document.getElementById('btnAutoFarmAllQuests');
    const btnStop = document.getElementById('btnStopQuestFarm');
    const banner = document.getElementById('questQueueBanner');
    const titleEl = document.getElementById('questQueueCurrentTitle');
    const countBadge = document.getElementById('questQueueCountBadge');
    const timeProgress = document.getElementById('questQueueTimeProgress');
    const progressBar = document.getElementById('questQueueProgressBar');

    const isRunning = status.status === 'running';

    if (btnAuto) {
      if (isRunning) {
        btnAuto.disabled = true;
        btnAuto.classList.add('opacity-50', 'cursor-not-allowed');
        btnAuto.innerHTML = `
          <span class="inline-block animate-spin mr-1.5">↻</span>
          <span>Đang Cày Song Song...</span>
        `;
      } else {
        btnAuto.disabled = false;
        btnAuto.classList.remove('opacity-50', 'cursor-not-allowed');
        btnAuto.innerHTML = `<span>⚡ Cày Song Song Tất Cả Quests (Cùng Lúc)</span>`;
      }
    }

    if (btnStop) {
      btnStop.disabled = false;
    }

    if (banner) {
      if (isRunning) {
        banner.classList.remove('hidden');
        const activeList = status.activeQuests || [];
        const runningItems = activeList.filter(q => !q.completed);
        const doneItems = activeList.filter(q => q.completed);

        if (titleEl) {
          if (status.mode === 'parallel' && activeList.length > 0) {
            titleEl.textContent = `🚀 Đang cày song song ${runningItems.length}/${activeList.length} nhiệm vụ cùng lúc!`;
          } else {
            titleEl.textContent = status.questName ? `Đang cày: ${status.questName}` : 'Đang cày nhiệm vụ...';
          }
        }
        if (countBadge) {
          countBadge.classList.remove('hidden');
          if (status.mode === 'parallel' && activeList.length > 0) {
            countBadge.textContent = `⚡ Song Song: ${doneItems.length} xong / ${activeList.length} Quests`;
          } else {
            countBadge.textContent = `Nhiệm vụ ${status.queueIndex || 1} / ${status.queueTotal || 1}`;
          }
        }
        if (timeProgress) {
          const currentM = Math.floor((status.elapsedSeconds || 0) / 60);
          const totalM = Math.ceil((status.targetSeconds || 900) / 60);
          const remainingSec = Math.max(0, (status.targetSeconds || 900) - (status.elapsedSeconds || 0));
          const remM = Math.floor(remainingSec / 60);
          const remS = remainingSec % 60;
          timeProgress.textContent = `⏱️ Tiến độ: ${status.elapsedSeconds || 0}s / ${status.targetSeconds || 900}s (~${currentM}/${totalM} phút) • Còn lại: ~${remM}m ${remS}s • Tự nhận thưởng khi 100%`;
        }
        if (progressBar) {
          progressBar.style.width = `${status.percentage || 0}%`;
        }
      } else if (status.status === 'completed') {
        if (status.queueTotal > 0) {
          banner.classList.remove('hidden');
          if (titleEl) {
            titleEl.textContent = '🏆🎉 ĐÃ HOÀN THÀNH TẤT CẢ NHIỆM VỤ SONG SONG & TỰ ĐỘNG NHẬN THƯỞNG!';
          }
          if (countBadge) countBadge.textContent = `100% Hoàn tất`;
          if (timeProgress) timeProgress.textContent = 'Toàn bộ phần thưởng (Orbs, Avatar...) đã được nạp vào tài khoản Discord!';
          if (progressBar) progressBar.style.width = '100%';
        } else {
          banner.classList.add('hidden');
        }
        if (btnAuto) {
          btnAuto.disabled = false;
          btnAuto.classList.remove('opacity-50', 'cursor-not-allowed');
          btnAuto.innerHTML = `<span>⚡ Cày Song Song Tất Cả Quests (Cùng Lúc)</span>`;
        }
        setTimeout(() => this.loadQuests(), 1500);
      } else if (status.status === 'stopped') {
        banner.classList.remove('hidden');
        if (titleEl) titleEl.textContent = '⏹ Đã dừng tiến trình cày Quests';
        if (timeProgress) timeProgress.textContent = 'Đã tạm dừng. Bấm "⚡ Cày Song Song Tất Cả Quests" để tiếp tục.';
        if (progressBar) progressBar.style.width = '0%';
      } else {
        banner.classList.add('hidden');
      }
    }

    // Update individual buttons in grid
    const grid = document.getElementById('questsGrid');
    if (grid) {
      const activeMap = new Map();
      if (status.activeQuests && status.activeQuests.length > 0) {
        status.activeQuests.forEach(q => activeMap.set(q.id, q));
      }

      grid.querySelectorAll('.btn-farm-quest').forEach(btn => {
        const questId = btn.dataset.id;
        if (isRunning) {
          if (status.mode === 'parallel' && activeMap.has(questId)) {
            const item = activeMap.get(questId);
            btn.disabled = true;
            if (item.completed) {
              btn.className = 'btn-farm-quest w-full bg-emerald-500 text-black py-2.5 rounded-xl text-xs font-bold transition-all shadow-md flex items-center justify-center space-x-1';
              btn.innerHTML = `<span>✅ Hoàn thành 100% & Đã Claim</span>`;
            } else {
              const p = item.percentage || 0;
              btn.className = 'btn-farm-quest w-full bg-gradient-to-r from-amber-500 via-orange-500 to-amber-600 text-black p-2 rounded-xl text-xs font-bold transition-all shadow-lg cursor-wait flex flex-col items-center justify-center space-y-1.5 border border-amber-300';
              btn.innerHTML = `
                <div class="flex items-center justify-between w-full px-1 text-[11px] font-mono">
                  <span class="flex items-center"><span class="inline-block animate-spin mr-1">↻</span>Đang cày:</span>
                  <span>${item.elapsedSeconds || 0}s / ${item.targetSeconds || 900}s (${p}%)</span>
                </div>
                <div class="w-full bg-black/30 h-2 rounded-full overflow-hidden p-0.5">
                  <div class="bg-white h-full rounded-full transition-all duration-300" style="width: ${p}%"></div>
                </div>
              `;
            }
          } else if (questId === status.questId) {
            btn.disabled = true;
            btn.className = 'btn-farm-quest w-full bg-amber-600 text-black py-2 rounded-xl text-xs font-bold transition-all shadow-md cursor-wait flex items-center justify-center space-x-1.5';
            btn.innerHTML = `<span class="inline-block animate-spin mr-1">↻</span><span>Đang cày (${status.percentage || 0}%)</span>`;
          } else {
            btn.disabled = true;
            btn.classList.add('opacity-40', 'cursor-not-allowed');
          }
        } else {
          btn.disabled = false;
          btn.classList.remove('opacity-40', 'cursor-not-allowed');
        }
      });
    }
  }

  async startAutoFarmAllQuests() {
    const activeAcc = (this.accounts || []).find(a => a.isActive);
    let accToken = null;
    try {
      const permAccounts = (typeof this.getPermanentAccounts === 'function') ? this.getPermanentAccounts() : [];
      const permAcc = activeAcc ? permAccounts.find(a => a.id === activeAcc.id || a.userId === activeAcc.userId) : null;
      let storedToken = null;
      if (typeof this.getStoredToken === 'function' && activeAcc) {
        storedToken = this.getStoredToken(activeAcc.userId) || this.getStoredToken(activeAcc.id);
      }
      if (!storedToken && activeAcc) {
        const rawTokens = JSON.parse(localStorage.getItem('discord_tokens_vault') || '{}');
        storedToken = rawTokens[String(activeAcc.userId)] || rawTokens[String(activeAcc.id)] || null;
      }
      accToken = permAcc?.token || storedToken || activeAcc?.token || null;
    } catch (err) {}

    const effectiveToken = accToken || this.token || localStorage.getItem('discord_user_token');
    if (effectiveToken) {
      this.token = effectiveToken;
      localStorage.setItem('discord_user_token', effectiveToken);
    }

    if (!this.token) {
      this.openTokenModal();
      return;
    }

    const btnAuto = document.getElementById('btnAutoFarmAllQuests');
    if (btnAuto) {
      btnAuto.disabled = true;
      btnAuto.classList.add('opacity-50', 'cursor-not-allowed');
      btnAuto.innerHTML = `<span class="inline-block animate-spin mr-1.5">↻</span><span>Đang khởi động...</span>`;
    }

    this.showToast('🚀 Đang quét & kích hoạt cày song song tất cả Discord Quests...', 'info');
    try {
      const res = await fetch('/api/quests/start-farm-all', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': this.token
        },
        body: JSON.stringify({ userToken: this.token })
      });
      const data = await res.json();
      if (!data.success) {
        this.showToast(data.message || 'Lỗi bắt đầu cày Quests', 'error');
        if (btnAuto) {
          btnAuto.disabled = false;
          btnAuto.classList.remove('opacity-50', 'cursor-not-allowed');
          btnAuto.innerHTML = `<span>⚡ Cày Song Song Tất Cả Quests (Cùng Lúc)</span>`;
        }
      } else if (data.total === 0) {
        this.showToast(data.message || 'Tài khoản hiện tại không có nhiệm vụ nào cần cày.', 'info');
        if (btnAuto) {
          btnAuto.disabled = false;
          btnAuto.classList.remove('opacity-50', 'cursor-not-allowed');
          btnAuto.innerHTML = `<span>⚡ Cày Song Song Tất Cả Quests (Cùng Lúc)</span>`;
        }
        await this.loadQuests();
      } else {
        const msg = data.videoTotal 
          ? `🔥 Đang chạy song song ${data.total} nhiệm vụ (${data.videoTotal} video trailer + ${data.gameTotal || (data.total - data.videoTotal)} game)!` 
          : (data.message || `Đang chạy song song ${data.total} nhiệm vụ!`);
        this.showToast(msg, 'success');
        if (btnAuto) {
          btnAuto.disabled = true;
          btnAuto.classList.add('opacity-80', 'cursor-wait');
          btnAuto.innerHTML = `<span class="inline-block animate-spin mr-1.5">↻</span><span>⚡ Đang cày song song (${data.total} Quests)...</span>`;
        }
      }
    } catch (e) {
      this.showToast(`Lỗi: ${e.message}`, 'error');
      if (btnAuto) {
        btnAuto.disabled = false;
        btnAuto.classList.remove('opacity-50', 'cursor-not-allowed');
        btnAuto.innerHTML = `<span>⚡ Cày Song Song Tất Cả Quests (Cùng Lúc)</span>`;
      }
    }
  }

  async stopQuestFarm() {
    const btnStop = document.getElementById('btnStopQuestFarm');
    if (btnStop) {
      btnStop.innerHTML = `<span class="inline-block animate-spin mr-1">↻</span><span>Đang dừng...</span>`;
    }
    this.showToast('⏹ Đang dừng tiến trình cày Quests...', 'warn');
    try {
      const res = await fetch('/api/quests/stop-farm', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': this.token || ''
        }
      });
      const data = await res.json();
      if (data.success) {
        this.showToast('Đã dừng toàn bộ tiến trình cày Quests thành công!', 'info');
        this.updateQuestRunningUI({ status: 'stopped' });
      }
    } catch (e) {
      this.showToast(`Lỗi: ${e.message}`, 'error');
    } finally {
      if (btnStop) {
        btnStop.innerHTML = `<span>⏹ Dừng Lại</span>`;
      }
    }
  }

  // --- TERMINAL & LOGS ---
  appendLog(log, live = true) {
    this.logs.push(log);
    this.updateLogCount();

    // Prefer log.timestamp formatted in user's browser local timezone (hour12: false), fallback to log.time
    let displayTime = '';
    if (log.timestamp) {
      displayTime = new Date(log.timestamp).toLocaleTimeString('vi-VN', { hour12: false });
    } else if (log.time) {
      displayTime = log.time;
    } else {
      displayTime = new Date().toLocaleTimeString('vi-VN', { hour12: false });
    }

    const container = document.getElementById('terminalOutput');
    const div = document.createElement('div');
    div.className = 'log-entry';
    div.innerHTML = `
      <span class="text-[#949ba4] font-mono text-[11px] select-none">[${displayTime}]</span>
      <span class="log-badge badge-${log.level}">${log.level}</span>
      <span class="flex-1 font-mono text-xs text-[#dbdee1]">${this.escapeHtml(log.message)}</span>
    `;

    container.appendChild(div);
    if (live && this.autoScroll) this.scrollToBottom();
  }

  updateLogCount() {
    document.getElementById('logCounterBadge').textContent = `${this.logs.length} events`;
  }

  scrollToBottom() {
    const el = document.getElementById('terminalOutput');
    el.scrollTop = el.scrollHeight;
  }

  clearLogs() {
    fetch('/api/logs/clear', { method: 'POST' });
  }

  // --- TOKEN MODAL ---
  openTokenModal(prefillLabel = '', forUsername = '') {
    const modal = document.getElementById('tokenModal');
    if (!modal) return;
    modal.classList.remove('hidden');
    const alertBox = document.getElementById('tokenModalAlert');
    if (alertBox) {
      if (forUsername) {
        alertBox.className = 'text-xs p-3 rounded-xl border font-mono bg-amber-500/10 border-amber-500/30 text-amber-200 block mb-2';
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

    // Sidebar Tabs Navigation (Mục 1 -> 7 bên trái)
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const targetTab = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach(b => {
          b.className = 'tab-btn w-full px-3.5 py-3 rounded-xl font-bold text-xs transition-all flex items-center justify-between text-[#949ba4] hover:text-white hover:bg-[#2e3035]/70 border border-transparent text-left cursor-pointer group';
        });
        btn.className = 'tab-btn active w-full px-3.5 py-3 rounded-xl font-bold text-xs transition-all flex items-center justify-between text-white bg-gradient-to-r from-[#5865f2]/25 to-[#5865f2]/10 border border-[#5865f2]/50 shadow-md text-left cursor-pointer group';

        document.querySelectorAll('.tab-content').forEach(c => c.classList.add('hidden'));
        document.getElementById(targetTab)?.classList.remove('hidden');

        // Tab-specific loaders
        if (targetTab === 'tab-badges') this.loadQuests();
        if (targetTab === 'tab-friends') this.loadFriends();
        if (targetTab === 'tab-servers') this.loadServers();
        if (targetTab === 'tab-security') {
          this.renderAccountsVault();
          this.loadSessions();
          this.loadOAuth();
        }
        if (targetTab === 'tab-steam') {
          this.loadSteamStatus();
        }
        if (targetTab === 'tab-admin') {
          this.loadAdminOverview();
        }
      });
    });

    // Subtabs for Badges
    document.querySelectorAll('.subtab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.subtab;
        document.querySelectorAll('.subtab-btn').forEach(b => {
          b.className = 'subtab-btn px-3.5 py-1.5 rounded-lg bg-[#1e1f22] text-[#949ba4] hover:text-white text-xs font-bold transition-all';
        });
        btn.className = 'subtab-btn active px-3.5 py-1.5 rounded-lg bg-[#5865f2] text-white text-xs font-bold transition-all';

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
          b.className = 'diversity-target-btn bg-[#232428] hover:bg-[#383a40] text-xs px-3 py-1.5 rounded-lg border border-[#3f4147] transition-all font-mono';
        });
        btn.className = 'diversity-target-btn bg-[#5865f2] text-white text-xs px-3 py-1.5 rounded-lg border border-indigo-400 font-bold font-mono';
        this.diversityTarget = parseInt(btn.dataset.target) || 100;
        document.getElementById('btnStartDiversity').innerHTML = `<span>Bắt đầu Boost (${this.diversityTarget} Games)</span>`;
      });
    });

    document.getElementById('btnStartDiversity').addEventListener('click', () => this.startDiversity());
    document.getElementById('btnStopDiversity').addEventListener('click', () => this.stopDiversity());

    // Playtime Target Hours Buttons
    document.querySelectorAll('.playtime-target-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.playtime-target-btn').forEach(b => {
          b.className = 'playtime-target-btn bg-[#232428] hover:bg-[#383a40] text-xs px-2.5 py-1.5 rounded-lg border border-[#3f4147] transition-all font-mono';
        });
        btn.className = 'playtime-target-btn bg-[#5865f2] text-white text-xs px-3 py-1.5 rounded-lg border border-indigo-400 font-bold font-mono';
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

    // Quests Controls
    document.getElementById('questAccountSelect')?.addEventListener('change', async (e) => {
      const accountId = e.target.value;
      if (!accountId) return;
      const select = e.target;
      try {
        select.disabled = true;
        this.showToast('Đang chuyển tài khoản và nạp Discord Quests...', 'info');
        await this.switchAccount(accountId);
      } finally {
        select.disabled = false;
      }
    });
    document.getElementById('btnRunQuickVideoQuest')?.addEventListener('click', async () => {
      const input = document.getElementById('quickVideoQuestId');
      const val = input?.value?.trim();
      if (!val) {
        this.showToast('Vui lòng dán Quest ID hoặc link video vào ô!', 'error');
        input?.focus();
        return;
      }
      const btn = document.getElementById('btnRunQuickVideoQuest');
      const originalHtml = btn.innerHTML;
      try {
        btn.disabled = true;
        btn.innerHTML = `<span class="inline-block animate-spin mr-1">↻</span><span>Đang xử lý...</span>`;
        this.showToast('🎬 Đang kích hoạt video quest và nhận quà...', 'info');

        const res = await fetch('/api/quests/instant-video', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': this.token
          },
          body: JSON.stringify({ questId: val, duration: 30 })
        });
        const data = await res.json();
        if (data.success) {
          this.showToast(data.message || '🎉 Đã hoàn tất video quest và nhận quà thành công!', 'success');
          input.value = '';
          await this.loadQuests();
        } else {
          this.showToast(data.message || 'Lỗi xử lý video quest.', 'error');
        }
      } catch (err) {
        this.showToast(`Lỗi: ${err.message}`, 'error');
      } finally {
        btn.disabled = false;
        btn.innerHTML = originalHtml;
      }
    });
    document.getElementById('btnRefreshQuests')?.addEventListener('click', () => this.loadQuests());
    document.getElementById('btnAutoFarmAllQuests')?.addEventListener('click', () => this.startAutoFarmAllQuests());
    document.getElementById('btnStopQuestFarm')?.addEventListener('click', () => this.stopQuestFarm());
    document.getElementById('filterActiveQuests')?.addEventListener('click', () => {
      this.questFilter = 'active';
      this.renderQuestsGrid();
    });
    document.getElementById('filterAllQuests')?.addEventListener('click', () => {
      this.questFilter = 'all';
      this.renderQuestsGrid();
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
          b.className = 'friend-filter-btn px-3 py-1 rounded text-[#949ba4] hover:text-white';
        });
        btn.className = 'friend-filter-btn active px-3 py-1 rounded bg-[#5865f2] text-white font-bold';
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

    // Security Controls
    document.getElementById('btnRefreshSessions').addEventListener('click', () => this.loadSessions());
    document.getElementById('btnRefreshOAuth').addEventListener('click', () => this.loadOAuth());

    // Terminal Controls
    document.getElementById('btnClearLogs').addEventListener('click', () => this.clearLogs());
    const btnAutoScroll = document.getElementById('btnAutoScroll');
    btnAutoScroll.addEventListener('click', () => {
      this.autoScroll = !this.autoScroll;
      btnAutoScroll.textContent = `Auto-scroll: ${this.autoScroll ? 'ON' : 'OFF'}`;
      btnAutoScroll.className = this.autoScroll
        ? 'bg-[#2b2d31] hover:bg-[#383a40] text-emerald-400 px-2.5 py-1 rounded-lg border border-[#3f4147] font-mono'
        : 'bg-[#2b2d31] hover:bg-[#383a40] text-[#949ba4] px-2.5 py-1 rounded-lg border border-[#3f4147] font-mono';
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
        success: 'bg-[#1e1f22]/95 border-emerald-500/60 text-emerald-200 shadow-emerald-500/10',
        error: 'bg-[#1e1f22]/95 border-rose-500/60 text-rose-200 shadow-rose-500/10',
        warn: 'bg-[#1e1f22]/95 border-amber-500/60 text-amber-200 shadow-amber-500/10',
        info: 'bg-[#1e1f22]/95 border-indigo-500/60 text-indigo-200 shadow-indigo-500/10'
      };
      const icons = {
        success: '✓',
        error: '✕',
        warn: '⚠',
        info: '⚡'
      };

      const colorClass = bgColors[type] || bgColors.info;
      const icon = icons[type] || icons.info;

      toast.className = `pointer-events-auto flex items-center space-x-3 p-3.5 rounded-xl border-2 backdrop-blur-md shadow-2xl text-xs font-semibold transition-all duration-300 transform translate-y-3 opacity-0 ${colorClass}`;
      toast.innerHTML = `
        <span class="w-6 h-6 rounded-lg flex items-center justify-center font-bold text-xs bg-white/10 shrink-0">${icon}</span>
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
            liveBadge.className = 'bg-amber-500/10 text-amber-400 border border-amber-500/20 text-xs px-2.5 py-0.5 rounded-full font-mono';
            liveBadge.textContent = 'Tạm dừng: Nhường quyền PC';
          }
          if (statusText) statusText.textContent = 'Đang nhường quyền chơi PC';
          if (subStatus) subStatus.textContent = 'Tự động tiếp tục sau khi thoát game';
        } else {
          if (liveBadge) {
            liveBadge.className = 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-xs px-2.5 py-0.5 rounded-full font-mono';
            liveBadge.textContent = 'Đang cày 32/32 game 24/7';
          }
          if (statusText) statusText.textContent = 'Đang vận hành 32 game Steam';
          if (subStatus) subStatus.textContent = 'Tốc độ: +32h/giờ (+768h/ngày)';
        }
      } else if (data.steamGuardWaiting) {
        if (liveBadge) {
          liveBadge.className = 'bg-amber-500/10 text-amber-400 border border-amber-500/20 text-xs px-2.5 py-0.5 rounded-full font-mono animate-pulse';
          liveBadge.textContent = 'Chờ mã Steam Guard';
        }
        if (statusText) statusText.textContent = 'Yêu cầu mã 2FA Steam Guard';
        if (subStatus) subStatus.textContent = 'Nhập mã ở banner phía trên';
      } else if (data.configured) {
        if (liveBadge) {
          liveBadge.className = 'bg-blue-500/10 text-blue-400 border border-blue-500/20 text-xs px-2.5 py-0.5 rounded-full font-mono';
          liveBadge.textContent = 'Đang kết nối Steam...';
        }
        if (statusText) statusText.textContent = data.statusText || 'Đang kết nối';
        if (subStatus) subStatus.textContent = 'Kết nối mạng lưới Steam Network';
      } else {
        if (liveBadge) {
          liveBadge.className = 'bg-rose-500/10 text-rose-400 border border-rose-500/20 text-xs px-2.5 py-0.5 rounded-full font-mono';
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
            <div class="bg-[#1e1f22] p-2.5 rounded-xl border border-[#3f4147] flex flex-col justify-between space-y-1.5 hover:border-emerald-500/40 transition-all">
              <div class="flex items-center justify-between">
                <span class="text-[10px] font-mono text-[#949ba4]">#${idx + 1}</span>
                <span class="bg-emerald-500/20 text-emerald-300 text-[9px] font-mono px-1.5 py-0.5 rounded border border-emerald-500/30 font-bold">+${gameHours}h</span>
              </div>
              <div class="text-xs font-bold text-white truncate" title="${g.name}">${g.name}</div>
              <div class="flex items-center justify-between text-[10px] font-mono">
                <span class="text-[#949ba4]">ID: ${g.appId}</span>
                <span class="text-emerald-400 flex items-center space-x-1">
                  <span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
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
          toggleBtn.className = 'bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 text-xs px-4 py-2 rounded-xl font-bold font-mono transition-all flex items-center space-x-1.5 cursor-pointer shadow-md';
          toggleIcon.textContent = '⏹';
          toggleText.textContent = 'Tắt Bot (Dừng Cày)';
        } else {
          toggleBtn.className = 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 text-xs px-4 py-2 rounded-xl font-bold font-mono transition-all flex items-center space-x-1.5 cursor-pointer shadow-md';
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
      container.innerHTML = '<div class="col-span-full text-center py-6 text-xs text-[#949ba4]">Chưa có tài khoản nào được lưu. Đăng nhập để tự động lưu vào Vault.</div>';
      return;
    }

    container.innerHTML = accounts.map(a => {
      const isActive = Boolean(a.isActive);
      return `
        <div class="bg-[#1e1f22] p-4 rounded-xl border ${isActive ? 'border-emerald-500/50 bg-emerald-500/[0.03]' : 'border-[#3f4147]'} flex flex-col justify-between space-y-3 shadow-md">
          <div class="flex items-center justify-between">
            <div class="flex items-center space-x-2.5">
              <div class="w-8 h-8 rounded-full bg-gradient-to-tr from-indigo-500 to-purple-600 flex items-center justify-center text-white font-bold text-xs uppercase shadow">
                ${a.username ? a.username.charAt(0) : 'S'}
              </div>
              <div class="leading-tight">
                <div class="text-xs font-bold text-white flex items-center space-x-1.5">
                  <span>@${a.username}</span>
                  ${isActive ? '<span class="bg-emerald-500/20 text-emerald-300 text-[9px] font-mono px-1.5 py-0.5 rounded border border-emerald-500/30">Đang Cày</span>' : ''}
                </div>
                <div class="text-[10px] text-[#949ba4] font-mono">${a.steamId64 ? 'SteamID: ' + a.steamId64 : 'Đã lưu mật khẩu'}</div>
              </div>
            </div>
            ${isActive ? '<span class="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse"></span>' : ''}
          </div>

          <div class="flex items-center justify-between pt-1 border-t border-white/[0.05]">
            ${isActive ? 
              '<span class="text-[10px] text-emerald-400 font-mono">Phiên đang hoạt động</span>' : 
              `<button onclick="window.switchSteamAccount('${a.id}')" class="bg-indigo-600/30 hover:bg-indigo-600/50 text-indigo-300 text-[11px] px-3 py-1 rounded-lg border border-indigo-500/40 font-mono transition-all cursor-pointer">⚡ Chuyển Sang</button>`
            }
            <button onclick="window.deleteSteamAccount('${a.id}')" class="text-[10px] text-rose-400 hover:text-rose-300 px-2 py-1 rounded font-mono hover:bg-rose-500/10 transition-all cursor-pointer" title="Xóa khỏi danh sách">Xóa</button>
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
      statusBadge.className = 'text-xs font-bold font-mono text-indigo-400';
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
        statusBadge.className = 'text-xs font-bold font-mono text-indigo-400';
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
          statusBadge.className = 'text-xs font-bold font-mono text-indigo-400';
        }
        if (overlay) overlay.classList.add('hidden');
      } else if (qrStatus.state === 'scanned') {
        if (statusBadge) {
          statusBadge.textContent = 'Đã quét mã! Vui lòng bấm Xác nhận (Sign In) trên điện thoại.';
          statusBadge.className = 'text-xs font-bold font-mono text-amber-400 animate-pulse';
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
          statusBadge.className = 'text-xs font-bold font-mono text-emerald-400';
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
          statusBadge.className = 'text-xs font-bold font-mono text-rose-400';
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
          dbBadge.className = 'text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30';
        }
        if (dbDesc) {
          dbDesc.textContent = 'Dữ liệu tài khoản Web, Token Discord & Steam được đồng bộ trực tiếp vào PostgreSQL — an toàn tuyệt đối qua mọi lần Render cập nhật code.';
        }
      } else {
        if (dbBadge) {
          dbBadge.textContent = 'Local JSON Vault (Cảnh báo Render Free)';
          dbBadge.className = 'text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30';
        }
        if (dbDesc) {
          dbDesc.innerHTML = 'Đang lưu trên file JSON cục bộ (<code>data/web_database.json</code>). Nếu chạy trên Render Free, hãy gắn biến môi trường <code>DATABASE_URL</code> (PostgreSQL) hoặc dùng nút <strong>Tải File Sao Lưu (.JSON)</strong> bên dưới trước khi deploy bản mới.' + (data.pgError ? ` <span class="text-rose-400 font-mono block mt-1">Lỗi PG: ${this.escapeHtml(data.pgError)}</span>` : '');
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
      tbody.innerHTML = `<tr><td colspan="5" class="p-6 text-center text-[#949ba4]">Chưa có người dùng nào.</td></tr>`;
      return;
    }

    tbody.innerHTML = users.map(u => {
      const isSelf = this.webUser && u.id === this.webUser.id;
      const roleBadge = u.role === 'admin'
        ? `<span class="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/30 font-mono text-[10px] font-bold">ADMIN</span>`
        : `<span class="px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 font-mono text-[10px] font-bold">USER</span>`;
      const statusHtml = u.disabled
        ? `<span class="text-rose-400 font-mono">🔒 Đã khóa</span>`
        : `<span class="${u.isPlayingAfk ? 'text-emerald-400 font-bold' : 'text-[#949ba4]'} font-mono">${u.isPlayingAfk ? '🟢 Đang cày AFK' : '⚪ Rảnh'}</span>`;
      const discordInfo = u.discordCount > 0
        ? `<span class="text-emerald-300 font-mono font-bold">${u.discordCount} token</span> <span class="text-[#949ba4] text-[10px]">(${this.escapeHtml(u.activeDiscordUsername || '')})</span>`
        : `<span class="text-[#949ba4]">Chưa dán token</span>`;

      return `
        <tr class="hover:bg-[#1e1f22]/60 transition-colors">
          <td class="px-4 py-3">
            <div class="font-bold text-white">${this.escapeHtml(u.displayName || u.username)} ${isSelf ? '<span class="text-[10px] text-emerald-400">(Bạn)</span>' : ''}</div>
            <div class="text-[11px] text-[#949ba4] font-mono">@${this.escapeHtml(u.username)}</div>
          </td>
          <td class="px-4 py-3">${roleBadge}</td>
          <td class="px-4 py-3">${discordInfo}</td>
          <td class="px-4 py-3">${statusHtml}</td>
          <td class="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
            <button onclick="window.discordApp?.adminResetPass('${u.id}', '${this.escapeHtml(u.username)}')" class="px-2.5 py-1 rounded-lg bg-[#313338] hover:bg-[#383a40] text-amber-300 border border-[#3f4147] text-[11px] cursor-pointer">Đổi MK</button>
            ${!isSelf ? `
              <button onclick="window.discordApp?.adminToggleRole('${u.id}', '${u.role === 'admin' ? 'user' : 'admin'}')" class="px-2.5 py-1 rounded-lg bg-[#313338] hover:bg-[#383a40] text-indigo-300 border border-[#3f4147] text-[11px] cursor-pointer">${u.role === 'admin' ? 'Hạ User' : 'Lên Admin'}</button>
              <button onclick="window.discordApp?.adminToggleDisable('${u.id}', ${!u.disabled})" class="px-2.5 py-1 rounded-lg bg-[#313338] hover:bg-[#383a40] ${u.disabled ? 'text-emerald-400' : 'text-amber-400'} border border-[#3f4147] text-[11px] cursor-pointer">${u.disabled ? 'Mở Khóa' : 'Khóa'}</button>
              <button onclick="window.discordApp?.adminDeleteUser('${u.id}', '${this.escapeHtml(u.username)}')" class="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 border border-rose-500/30 text-[11px] cursor-pointer">Xóa</button>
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
