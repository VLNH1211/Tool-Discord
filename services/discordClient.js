const axios = require('axios');
const crypto = require('crypto');
const WebSocket = require('ws');
const { v4: uuidv4 } = require('uuid');

const DISCORD_API_BASE = (process.env.DISCORD_API_BASE || 'https://discord.com/api/v9').replace(/\/+$/, '');
const DISCORD_GATEWAY_URL = 'wss://gateway.discord.gg/?v=9&encoding=json';

const CLIENT_LAUNCH_ID = uuidv4();
const LAUNCH_SIGNATURE = uuidv4();
const HEARTBEAT_SESSION_ID = uuidv4();

// Desktop client properties encoded as Base64 for X-Super-Properties (matching Discord Stable Desktop)
const DEFAULT_SUPER_PROPERTIES = {
  os: 'Windows',
  browser: 'Discord Client',
  release_channel: 'stable',
  client_version: '1.0.9253',
  os_version: '10.0.26200',
  os_arch: 'x64',
  app_arch: 'x64',
  system_locale: 'vi',
  has_client_mods: false,
  browser_user_agent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9253 Chrome/148.0.7778.280 Electron/42.7.1 Safari/537.36',
  browser_version: '42.7.1',
  os_sdk_version: '26200',
  client_build_number: 695694,
  native_build_number: 88414,
  client_event_source: null,
  client_app_state: 'focused',
  client_launch_id: CLIENT_LAUNCH_ID,
  launch_signature: LAUNCH_SIGNATURE,
  client_heartbeat_session_id: HEARTBEAT_SESSION_ID
};

const SUPER_PROPERTIES_B64 = Buffer.from(JSON.stringify(DEFAULT_SUPER_PROPERTIES)).toString('base64');
const DISCORD_SESSION_COOKIE_NAMES = new Set([
  '__dcfduid',
  '__sdcfduid',
  '_cfuvid',
  '__cfruid',
  'cf_clearance'
]);
const COOKIE_SYNC_TTL_MS = 6 * 60 * 60 * 1000;

class DiscordClient {
  constructor() {
    this.currentBuildNumber = DEFAULT_SUPER_PROPERTIES.client_build_number;
    this.superPropertiesB64 = SUPER_PROPERTIES_B64;
    this.userAgent = DEFAULT_SUPER_PROPERTIES.browser_user_agent;
    this.scienceSequence = 0;
    this.cookies = new Map();
    this._cookieSyncPromise = null;
    this._lastCookieSyncAt = 0;
  }

  getSuperProperties(overrides = {}) {
    return {
      ...DEFAULT_SUPER_PROPERTIES,
      system_locale: 'vi',
      client_build_number: this.currentBuildNumber || DEFAULT_SUPER_PROPERTIES.client_build_number,
      ...overrides
    };
  }

  getSuperPropertiesB64(overrides = {}) {
    if (!overrides || Object.keys(overrides).length === 0) {
      return this.superPropertiesB64;
    }
    return Buffer.from(JSON.stringify(this.getSuperProperties(overrides))).toString('base64');
  }

  setClientBuildNumber(buildNumber) {
    const parsed = parseInt(buildNumber, 10);
    if (!Number.isFinite(parsed) || parsed < 600000) return this.currentBuildNumber;
    this.currentBuildNumber = parsed;
    this.superPropertiesB64 = Buffer.from(JSON.stringify(this.getSuperProperties())).toString('base64');
    return this.currentBuildNumber;
  }

  captureCookiesFromHeaders(headers = {}) {
    if (!headers || typeof headers !== 'object') return 0;
    let rawSetCookie = null;
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'set-cookie') {
        rawSetCookie = headers[key];
        break;
      }
    }
    if (!rawSetCookie) return 0;
    const list = Array.isArray(rawSetCookie) ? rawSetCookie : [rawSetCookie];
    let captured = 0;
    for (const item of list) {
      const firstPart = String(item || '').split(';')[0].trim();
      const eqIdx = firstPart.indexOf('=');
      if (eqIdx <= 0) continue;
      const name = firstPart.slice(0, eqIdx).trim();
      const value = firstPart.slice(eqIdx + 1).trim();
      if (DISCORD_SESSION_COOKIE_NAMES.has(name) && value) {
        this.cookies.set(name, value);
        captured++;
      }
    }
    return captured;
  }

  getCookieHeader() {
    if (this.cookies.size === 0) return '';
    const pairs = [];
    for (const [k, v] of this.cookies.entries()) {
      pairs.push(`${k}=${v}`);
    }
    pairs.push('locale=vi');
    return pairs.join('; ');
  }

  async ensureSessionCookies({ force = false } = {}) {
    if (!force && this.cookies.size >= 2 && Date.now() - this._lastCookieSyncAt < COOKIE_SYNC_TTL_MS) {
      return this.getCookieHeader();
    }
    if (this._cookieSyncPromise) {
      return this._cookieSyncPromise;
    }

    this._cookieSyncPromise = (async () => {
      try {
        const res = await axios.get('https://discord.com/login', {
          timeout: 4500,
          headers: {
            'User-Agent': this.userAgent,
            'Accept-Language': 'vi,en-US;q=0.9,en;q=0.8'
          }
        });
        this.captureCookiesFromHeaders(res?.headers);
      } catch (_) {
        // Silent fallback on offline or timeout
      } finally {
        this._lastCookieSyncAt = Date.now();
        this._cookieSyncPromise = null;
      }
      return this.getCookieHeader();
    })();

    return this._cookieSyncPromise;
  }

  _cleanToken(userToken) {
    return String(userToken || '')
      .trim()
      .replace(/^['"]|['"]$/g, '')
      .replace(/^(Authorization:|Bearer|Bot)\s+/i, '')
      .trim();
  }

  _isCloudflareRateLimit(data) {
    return typeof data === 'string' && /1015|cloudflare|rate limited/i.test(data);
  }

  getHeaders(userToken, extraHeaders = {}) {
    const cleanToken = this._cleanToken(userToken);
    const cookieHeader = this.getCookieHeader();
    const headers = {
      'Authorization': cleanToken,
      'Content-Type': 'application/json',
      'User-Agent': this.userAgent,
      'X-Super-Properties': this.getSuperPropertiesB64(),
      'X-Discord-Locale': 'vi',
      'X-Discord-Timezone': 'Asia/Saigon',
      'Accept-Language': 'vi,en-US;q=0.9,en;q=0.8',
      'X-Debug-Options': 'bugReporterEnabled',
      'Origin': 'https://discord.com',
      'Referer': 'https://discord.com/channels/@me',
      'Accept': '*/*'
    };
    if (cookieHeader) {
      headers['Cookie'] = cookieHeader;
    }
    return {
      ...headers,
      ...(extraHeaders || {})
    };
  }

  _parseRetryAfterSeconds(response) {
    if (!response) return null;
    const bodyRetry = Number(response.data?.retry_after);
    if (Number.isFinite(bodyRetry) && bodyRetry > 0) return bodyRetry;
    const headers = response.headers || {};
    for (const key of Object.keys(headers)) {
      const lk = key.toLowerCase();
      if (lk === 'retry-after' || lk === 'x-ratelimit-reset-after') {
        const val = Number(headers[key]);
        if (Number.isFinite(val) && val > 0) return val;
      }
    }
    return null;
  }

  /**
   * Verify a Discord token and fetch user profile via short-lived Gateway IDENTIFY -> READY.
   * Bypasses Cloudflare/shared-IP REST 429 limits on GET /users/@me.
   */
  verifyTokenViaGateway(userToken, options = {}) {
    const cleanToken = this._cleanToken(userToken);
    if (!cleanToken) {
      return Promise.resolve({
        success: false,
        status: 401,
        authErrorSource: 'empty_token',
        message: 'Invalid Discord Token or token has expired.',
        verifiedVia: 'gateway'
      });
    }

    const timeoutMs = Math.max(2000, Number(options.timeoutMs || 10000));
    const socketFactory = typeof options.createWebSocket === 'function'
      ? options.createWebSocket
      : (url, wsOpts) => new WebSocket(url, wsOpts);

    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      let ws = null;

      const cleanup = (closeCode = null) => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (!ws) return;
        const sock = ws;
        ws = null;
        try {
          if (typeof sock.removeAllListeners === 'function') {
            sock.removeAllListeners();
            if (typeof sock.on === 'function') sock.on('error', () => {});
          }
          if (closeCode !== null && typeof sock.close === 'function' && sock.readyState === WebSocket.OPEN) {
            sock.close(closeCode);
          } else if (typeof sock.terminate === 'function') {
            sock.terminate();
          } else if (typeof sock.close === 'function') {
            sock.close();
          }
        } catch (_) {}
      };

      const finish = (result, closeCode = null) => {
        if (settled) return;
        settled = true;
        cleanup(closeCode);
        resolve(result);
      };

      timer = setTimeout(() => {
        finish({
          success: false,
          status: null,
          message: 'Gateway verification timed out',
          verifiedVia: 'gateway'
        });
      }, timeoutMs);

      try {
        ws = socketFactory(DISCORD_GATEWAY_URL, {
          headers: {
            Origin: 'https://discord.com',
            'User-Agent': this.userAgent
          }
        });
      } catch (err) {
        finish({
          success: false,
          status: null,
          message: err?.message || 'Gateway connection error',
          verifiedVia: 'gateway'
        });
        return;
      }

      ws.on('message', (raw) => {
        if (settled) return;
        let payload;
        try {
          payload = typeof raw === 'string' ? JSON.parse(raw) : JSON.parse(raw.toString());
        } catch (_) {
          return;
        }

        const { op, t, d } = payload || {};
        if (op === 10) {
          const identifyPayload = {
            op: 2,
            d: {
              token: cleanToken,
              capabilities: 30717,
              properties: this.getSuperProperties(),
              compress: false,
              client_state: {
                guild_versions: {}
              },
              presence: {
                activities: [],
                status: 'online',
                afk: false
              }
            }
          };
          try {
            ws.send(JSON.stringify(identifyPayload));
          } catch (sendErr) {
            finish({
              success: false,
              status: null,
              message: sendErr?.message || 'Gateway connection error',
              verifiedVia: 'gateway'
            });
          }
        } else if (op === 0 && t === 'READY') {
          if (d?.user?.id) {
            const profile = {
              ...d.user,
              analytics_token: d.analytics_token || d.user?.analytics_token || null
            };
            finish({ success: true, data: profile, verifiedVia: 'gateway' }, 1000);
          } else {
            finish({
              success: false,
              status: null,
              message: 'Gateway READY payload missing user profile',
              verifiedVia: 'gateway'
            });
          }
        } else if (op === 9) {
          finish({
            success: false,
            status: null,
            message: 'Gateway INVALID_SESSION (op:9)',
            verifiedVia: 'gateway'
          });
        }
      });

      ws.on('close', (code) => {
        if (code === 4004) {
          finish({
            success: false,
            status: 401,
            authErrorSource: 'gateway_4004',
            message: 'Invalid Discord Token or token has expired.',
            verifiedVia: 'gateway'
          });
        } else {
          finish({
            success: false,
            status: null,
            message: `Gateway closed (${code})`,
            verifiedVia: 'gateway'
          });
        }
      });

      ws.on('error', (err) => {
        finish({
          success: false,
          status: null,
          message: err?.message || 'Gateway connection error',
          verifiedVia: 'gateway'
        });
      });
    });
  }

  /**
   * Fetch current user profile and analytics_token (with short-429 retry + Gateway fallback)
   */
  async getCurrentUser(userToken, options = {}) {
    const maxAttempts = Math.max(1, Number(options.maxAttempts || 2));

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await axios.get(`${DISCORD_API_BASE}/users/@me?with_analytics_token=true`, {
          headers: this.getHeaders(userToken),
          timeout: 10000
        });
        this.captureCookiesFromHeaders(response?.headers);

        return {
          success: true,
          data: response.data,
          verifiedVia: 'rest'
        };
      } catch (error) {
        const status = error.response ? error.response.status : null;
        const data = error.response ? error.response.data : null;
        const retrySec = status === 429 ? this._parseRetryAfterSeconds(error.response) : null;

        if (status === 429 && attempt < maxAttempts && retrySec !== null && retrySec <= 8) {
          await new Promise((r) => setTimeout(r, Math.ceil(retrySec * 1000) + 500));
          continue;
        }

        if (status === 429 && options.allowGatewayFallback !== false) {
          const gwRes = await this.verifyTokenViaGateway(userToken, options);
          if ((gwRes.success && gwRes.data) || gwRes.status === 401) {
            return gwRes;
          }
        }

        let message = error.message;
        if (status === 401) {
          message = 'Invalid Discord Token or token has expired.';
        } else if (status === 429) {
          const secLabel = retrySec ? Math.ceil(retrySec) : 'a few';
          message = `Rate limited by Discord. Retry after ${secLabel} seconds.`;
        } else if (data && data.message) {
          message = data.message;
        }

        return {
          success: false,
          status,
          authErrorSource: status === 401 ? 'rest_401' : null,
          retryAfter: retrySec,
          isCloudflareIpLimit: status === 429 && this._isCloudflareRateLimit(data),
          message,
          data
        };
      }
    }
  }

  /**
   * Send Science telemetry events
   */
  async sendScienceEvents(userToken, analyticsToken, events) {
    if (!analyticsToken) {
      throw new Error('Analytics token is missing. Please refresh your profile first.');
    }

    const enrichedEvents = (Array.isArray(events) ? events : []).map((ev) => ({
      type: ev.type,
      properties: {
        client_heartbeat_session_id: HEARTBEAT_SESSION_ID,
        launch_signature: LAUNCH_SIGNATURE,
        client_launch_id: CLIENT_LAUNCH_ID,
        event_sequence_number: ++this.scienceSequence,
        client_app_state: 'focused',
        ...(ev.properties || {})
      }
    }));

    const payload = {
      token: analyticsToken,
      events: enrichedEvents
    };

    try {
      const response = await axios.post(`${DISCORD_API_BASE}/science`, payload, {
        headers: {
          ...this.getHeaders(userToken),
          Origin: 'https://discord.com',
          Referer: 'https://discord.com/channels/@me'
        },
        timeout: 12000
      });

      // Discord science returns 204 No Content on success
      return {
        success: true,
        status: response.status
      };
    } catch (error) {
      const status = error.response ? error.response.status : null;
      const retryAfter = error.response?.data?.retry_after;
      return {
        success: false,
        status,
        retryAfter,
        message: error.response?.data?.message || error.message
      };
    }
  }

  /**
   * Build Game Diversity Spoof Payload (Launch + Initial Heartbeat + Final Heartbeat)
   * Sends complete lifecycle with realistic 3-minute playtime duration and session closure
   */
  createGameDiversityEvents(game, sessionId = uuidv4()) {
    const now = Date.now();
    const gameId = String(game.id);
    const gameName = game.name;
    const gameExecutable = game.executable || 'game.exe';

    return [
      {
        type: 'launch_game',
        properties: {
          client_track_timestamp: now - 180000,
          client_send_timestamp: now,
          game_id: gameId,
          game_name: gameName,
          game_executable: gameExecutable,
          verified: true
        }
      },
      {
        type: 'running_game_heartbeat',
        properties: {
          client_track_timestamp: now - 90000,
          client_heartbeat_session_id: sessionId,
          event_sequence_number: 1,
          game_id: gameId,
          game_name: gameName,
          game_executable: gameExecutable,
          game_detection_enabled: true,
          initial_heartbeat: true,
          final_heartbeat: false,
          duration_tracked_ms: 90000,
          client_app_state: 'focused',
          client_send_timestamp: now
        }
      },
      {
        type: 'running_game_heartbeat',
        properties: {
          client_track_timestamp: now,
          client_heartbeat_session_id: sessionId,
          event_sequence_number: 2,
          game_id: gameId,
          game_name: gameName,
          game_executable: gameExecutable,
          game_detection_enabled: true,
          initial_heartbeat: false,
          final_heartbeat: true,
          duration_tracked_ms: 180000,
          client_app_state: 'focused',
          client_send_timestamp: now
        }
      }
    ];
  }

  /**
   * Generate valid 146-byte Windows PE executable fingerprint encrypted with Discord career key
   */
  generatePEFingerprint(userId) {
    try {
      const uid = String(userId || '');
      const sha256 = (data) => crypto.createHash('sha256').update(data).digest();
      const guid = uuidv4();
      const machineUserHash = sha256(guid + uid);
      const headerHash = sha256('pe_header_' + uid);
      const sectionHash = sha256('pe_section_' + uid);
      const certHash = sha256('pe_cert_' + uid);

      const buf = Buffer.alloc(146);
      buf[0] = 1;
      buf[1] = 1;
      buf.writeBigUInt64LE(65432100n, 2);
      buf.writeUInt32LE(1690000000, 10);
      buf.writeUInt32LE(0x02500000, 14);
      headerHash.copy(buf, 18);
      machineUserHash.copy(buf, 50);
      sectionHash.copy(buf, 82);
      certHash.copy(buf, 114);

      const key = sha256(uid + 'https://discord.com/careers');
      for (let i = 1; i < buf.length; i++) {
        buf[i] ^= key[(i - 1) & 31];
      }

      return buf.toString('base64');
    } catch (e) {
      return '';
    }
  }

  /**
   * Build Playtime Continuous Heartbeat Event with PE Fingerprint
   */
  createPlaytimeHeartbeatEvent(game, sessionId, sequenceNumber, isInitial = false, durationMs = 60000, isFinal = false, userId = null) {
    const now = Date.now();
    const gameId = String(game.id);
    const gameName = game.name;
    const gameExecutable = game.executable || 'game.exe';
    const fingerprint = this.generatePEFingerprint(userId);

    const events = [];

    if (isInitial) {
      events.push({
        type: 'launch_game',
        properties: {
          client_track_timestamp: now - 500,
          client_send_timestamp: now,
          game_id: gameId,
          game_name: gameName,
          game_executable: gameExecutable,
          verified: true,
          detection_method: 'verified_game',
          executable_fingerprint: fingerprint,
          client_app_state: 'focused'
        }
      });
    }

    events.push({
      type: 'running_game_heartbeat',
      properties: {
        client_track_timestamp: now,
        client_heartbeat_session_id: sessionId,
        event_sequence_number: sequenceNumber,
        game_id: gameId,
        game_name: gameName,
        game_executable: gameExecutable,
        game_detection_enabled: true,
        initial_heartbeat: isInitial,
        final_heartbeat: isFinal,
        duration_tracked_ms: durationMs,
        client_app_state: 'focused',
        client_send_timestamp: now
      }
    });

    return events;
  }

  /**
   * Build Verified Sliced History Events for Turbo & Auto-hourly Injection
   * Slices hours into realistic daily sessions (max 20h/day) across past days
   * to bypass Discord's single-day anomaly filters and ensure 100% badge progression.
   */
  buildSlicedHistoryEvents(game, userId, totalHours, options = {}) {
    const maxHoursPerDay = options.maxHoursPerDay || 20;
    const startDayOffset = Math.max(0, parseInt(options.startDayOffset) || 0);
    const hours = Math.max(1, parseInt(totalHours) || 10);
    const days = Math.ceil(hours / maxHoursPerDay);
    const hoursPerDay = hours / days;
    const durationMs = Math.floor(hoursPerDay * 3600 * 1000);
    const fingerprint = this.generatePEFingerprint(userId);
    const now = Date.now();
    const events = [];
    const exeName = game.executable || `${game.name.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'game'}.exe`;

    for (let d = days - 1; d >= 0; d--) {
      // Each daily session has its own independent heartbeat session ID, signature, and internal sequence
      const heartbeatId = uuidv4();
      const signature = uuidv4();
      const sid = uuidv4();
      let seq = 0;

      const targetDay = d + startDayOffset;
      // Add realistic jitter (5-45 minutes) to ensure natural time boundaries
      const jitterMs = ((d * 41 + 17) % 40) * 60000;
      const dayEnd = now - (targetDay * 86400000) - jitterMs;
      const dayStart = dayEnd - durationMs;

      events.push({
        type: 'launch_game',
        properties: {
          client_track_timestamp: dayStart,
          client_heartbeat_session_id: heartbeatId,
          event_sequence_number: ++seq,
          game: game.name,
          game_id: String(game.id),
          verified: true,
          elevated: false,
          is_launcher: false,
          game_platform: 'desktop',
          detection_method: 'verified_game',
          is_overlay_enabled: false,
          is_overlay_game_enabled: true,
          is_overlay_game_source: 'OOP_DEFAULT_DATABASE',
          fullscreen_type: 'UNKNOWN',
          hardware_display_count: 1,
          overlay_method: 'Disabled',
          activity_status_enabled: true,
          activity_status_shared_guilds: [],
          current_user_status: 'online',
          game_detection_enabled: true,
          executable_path: exeName,
          voice_channel_id: null,
          voice_channel_type: null,
          voice_channel_bitrate: null,
          voice_channel_guild_id: null,
          hidden_by_distributor: false,
          game_metadata: null,
          executable_fingerprint: fingerprint,
          client_performance_cpu: null,
          client_performance_memory: null,
          cpu_core_count: null,
          accessibility_features: 0,
          rendered_locale: 'en-US',
          launch_signature: signature,
          client_rtc_state: null,
          client_app_state: 'focused',
          client_send_timestamp: now
        }
      });

      events.push({
        type: 'running_game_heartbeat',
        properties: {
          client_track_timestamp: dayStart,
          client_heartbeat_session_id: heartbeatId,
          event_sequence_number: ++seq,
          game_id: String(game.id),
          game_name: game.name,
          game_metadata: null,
          game_executable: exeName,
          game_detection_enabled: true,
          initial_heartbeat: true,
          final_heartbeat: false,
          game_session_id: sid,
          duration_tracked_ms: 0,
          rtc_connection_id: null,
          media_session_id: null,
          launch_signature: signature,
          discord_window_state: 'focused',
          client_app_state: 'focused',
          client_send_timestamp: now
        }
      });

      events.push({
        type: 'running_game_heartbeat',
        properties: {
          client_track_timestamp: dayEnd,
          client_heartbeat_session_id: heartbeatId,
          event_sequence_number: ++seq,
          game_id: String(game.id),
          game_name: game.name,
          game_metadata: null,
          game_executable: exeName,
          game_detection_enabled: true,
          initial_heartbeat: false,
          final_heartbeat: true,
          game_session_id: sid,
          duration_tracked_ms: durationMs,
          rtc_connection_id: null,
          media_session_id: null,
          launch_signature: signature,
          discord_window_state: 'focused',
          client_app_state: 'focused',
          client_send_timestamp: now
        }
      });
    }

    return events;
  }

  getCleanBrowserHeaders(userToken) {
    let cleanToken = (userToken || '').trim().replace(/^['"]|['"]$/g, '').replace(/^(Authorization:|Bearer|Bot)\s+/i, '').trim();
    return {
      'Authorization': cleanToken,
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
      'Accept': '*/*',
      'Accept-Language': 'vi,en-US;q=0.9,en;q=0.8',
      'Content-Type': 'application/json'
    };
  }

  /**
   * Fetch Active Quests for the user (VÔ HIỆU HÓA HOÀN TOÀN)
   */
  async getQuests(userToken) {
    return {
      success: false,
      message: 'Tính năng Discord Quests đã bị vô hiệu hóa an toàn vĩnh viễn để bảo vệ tài khoản.',
      quests: []
    };
  }

  /**
   * Enroll user into a Discord Quest (VÔ HIỆU HÓA HOÀN TOÀN)
   */
  async enrollQuest(userToken, questId) {
    return {
      success: false,
      message: 'Tính năng Discord Quests đã bị vô hiệu hóa an toàn vĩnh viễn để bảo vệ tài khoản.'
    };
  }

  /**
   * Claim reward for a completed Discord Quest (VÔ HIỆU HÓA HOÀN TOÀN)
   */
  async claimQuest(userToken, questId, platform = 'desktop') {
    return {
      success: false,
      message: 'Tính năng Discord Quests đã bị vô hiệu hóa an toàn vĩnh viễn để bảo vệ tài khoản.'
    };
  }

  /**
   * Send heartbeat to Discord Quest endpoint (VÔ HIỆU HÓA HOÀN TOÀN)
   */
  async sendQuestHeartbeat(userToken, questId, streamKey = 'heartbeat', terminal = false) {
    return {
      success: false,
      message: 'Tính năng Discord Quests đã bị vô hiệu hóa an toàn vĩnh viễn để bảo vệ tài khoản.'
    };
  }

  /**
   * Send video progress for Video-based Quests (VÔ HIỆU HÓA HOÀN TOÀN)
   */
  async sendQuestVideoProgress(userToken, questId, timestamp = 30) {
    return {
      success: false,
      message: 'Tính năng Discord Quests đã bị vô hiệu hóa an toàn vĩnh viễn để bảo vệ tài khoản.'
    };
  }

  // ==========================================
  // PROFILE & IDENTITY MANAGEMENT
  // ==========================================

  /**
   * Update Profile (Display Name / Global Name, Bio, Pronouns, Accent Color)
   */
  async updateProfile(userToken, { global_name, bio, pronouns, accent_color }) {
    const results = {};
    try {
      // 1. Update basic user info (global_name / Display Name)
      if (global_name !== undefined) {
        const resUser = await axios.patch(`${DISCORD_API_BASE}/users/@me`, {
          global_name: global_name ? global_name.trim() : null
        }, {
          headers: this.getHeaders(userToken),
          timeout: 10000
        });
        results.user = resUser.data;
      }

      // 2. Update extended profile info (Bio / About Me, Pronouns, Accent Color)
      const profilePayload = {};
      if (bio !== undefined) profilePayload.bio = bio;
      if (pronouns !== undefined) profilePayload.pronouns = pronouns;
      if (accent_color !== undefined) profilePayload.accent_color = accent_color;

      if (Object.keys(profilePayload).length > 0) {
        const resProfile = await axios.patch(`${DISCORD_API_BASE}/users/@me/profile`, profilePayload, {
          headers: this.getHeaders(userToken),
          timeout: 10000
        });
        results.profile = resProfile.data;
      }

      return { success: true, data: results };
    } catch (error) {
      return {
        success: false,
        message: error.response?.data?.message || error.message,
        status: error.response?.status
      };
    }
  }

  /**
   * Join or Switch HypeSquad House
   * houseId: 1 = Bravery (Purple), 2 = Brilliance (Orange), 3 = Balance (Cyan), 0 = Leave
   */
  async setHypeSquad(userToken, houseId) {
    try {
      if (houseId === 0 || !houseId) {
        // Leave HypeSquad
        await axios.delete(`${DISCORD_API_BASE}/hypesquad/online`, {
          headers: this.getHeaders(userToken),
          timeout: 10000
        });
        return { success: true, houseId: 0, message: 'Đã rời khỏi HypeSquad' };
      } else {
        // Join/Switch HypeSquad House
        await axios.post(`${DISCORD_API_BASE}/hypesquad/online`, {
          house_id: parseInt(houseId)
        }, {
          headers: this.getHeaders(userToken),
          timeout: 10000
        });
        return { success: true, houseId: parseInt(houseId) };
      }
    } catch (error) {
      return {
        success: false,
        message: error.response?.data?.message || error.message,
        status: error.response?.status
      };
    }
  }

  // ==========================================
  // RELATIONSHIPS & FRIENDS MANAGEMENT
  // ==========================================

  /**
   * Get all relationships (Friends, Incoming, Outgoing, Blocked)
   */
  async getRelationships(userToken) {
    try {
      const response = await axios.get(`${DISCORD_API_BASE}/users/@me/relationships`, {
        headers: this.getHeaders(userToken),
        timeout: 10000
      });
      return {
        success: true,
        data: response.data || []
      };
    } catch (error) {
      return {
        success: false,
        message: error.response?.data?.message || error.message,
        status: error.response?.status
      };
    }
  }

  /**
   * Remove friend, cancel request, or unblock user
   */
  async removeRelationship(userToken, targetUserId) {
    try {
      await axios.delete(`${DISCORD_API_BASE}/users/@me/relationships/${targetUserId}`, {
        headers: this.getHeaders(userToken),
        timeout: 10000
      });
      return { success: true, targetUserId };
    } catch (error) {
      return {
        success: false,
        message: error.response?.data?.message || error.message,
        status: error.response?.status
      };
    }
  }

  // ==========================================
  // SERVERS & GUILDS MANAGEMENT
  // ==========================================

  /**
   * Get list of all joined guilds
   */
  async getGuilds(userToken) {
    try {
      const response = await axios.get(`${DISCORD_API_BASE}/users/@me/guilds`, {
        headers: this.getHeaders(userToken),
        timeout: 10000
      });
      return {
        success: true,
        data: response.data || []
      };
    } catch (error) {
      return {
        success: false,
        message: error.response?.data?.message || error.message,
        status: error.response?.status
      };
    }
  }

  /**
   * Leave a server / guild
   */
  async leaveGuild(userToken, guildId) {
    try {
      await axios.delete(`${DISCORD_API_BASE}/users/@me/guilds/${guildId}`, {
        headers: this.getHeaders(userToken),
        timeout: 10000
      });
      return { success: true, guildId };
    } catch (error) {
      return {
        success: false,
        message: error.response?.data?.message || error.message,
        status: error.response?.status
      };
    }
  }

  // ==========================================
  // CHAT & MESSAGING AUTOMATOR
  // ==========================================

  /**
   * Fetch messages from a channel (DM or Guild Channel)
   */
  async getMessages(userToken, channelId, before = null, limit = 100) {
    try {
      let url = `${DISCORD_API_BASE}/channels/${channelId}/messages?limit=${limit}`;
      if (before) {
        url += `&before=${before}`;
      }
      const response = await axios.get(url, {
        headers: this.getHeaders(userToken),
        timeout: 10000
      });
      return {
        success: true,
        data: response.data || []
      };
    } catch (error) {
      return {
        success: false,
        message: error.response?.data?.message || error.message,
        status: error.response?.status
      };
    }
  }

  /**
   * Delete a specific message
   */
  async deleteMessage(userToken, channelId, messageId) {
    try {
      await axios.delete(`${DISCORD_API_BASE}/channels/${channelId}/messages/${messageId}`, {
        headers: this.getHeaders(userToken),
        timeout: 10000
      });
      return { success: true, messageId };
    } catch (error) {
      return {
        success: false,
        message: error.response?.data?.message || error.message,
        status: error.response?.status
      };
    }
  }

  /**
   * Send a message to a channel / DM
   */
  async sendMessage(userToken, channelId, content) {
    try {
      const response = await axios.post(`${DISCORD_API_BASE}/channels/${channelId}/messages`, {
        content: content
      }, {
        headers: this.getHeaders(userToken),
        timeout: 10000
      });
      return {
        success: true,
        data: response.data
      };
    } catch (error) {
      return {
        success: false,
        message: error.response?.data?.message || error.message,
        status: error.response?.status
      };
    }
  }

  // ==========================================
  // SECURITY & AUDIT
  // ==========================================

  /**
   * Get authorized OAuth2 applications / bots
   */
  async getOAuthTokens(userToken) {
    try {
      const response = await axios.get(`${DISCORD_API_BASE}/oauth2/tokens`, {
        headers: this.getHeaders(userToken),
        timeout: 10000
      });
      return {
        success: true,
        data: response.data || []
      };
    } catch (error) {
      return {
        success: false,
        message: error.response?.data?.message || error.message,
        status: error.response?.status
      };
    }
  }

  /**
   * Revoke an authorized OAuth2 application
   */
  async revokeOAuthToken(userToken, tokenId) {
    try {
      await axios.delete(`${DISCORD_API_BASE}/oauth2/tokens/${tokenId}`, {
        headers: this.getHeaders(userToken),
        timeout: 10000
      });
      return { success: true, tokenId };
    } catch (error) {
      return {
        success: false,
        message: error.response?.data?.message || error.message,
        status: error.response?.status
      };
    }
  }

  /**
   * Get active user login sessions
   */
  async getAuthSessions(userToken) {
    try {
      const response = await axios.get(`${DISCORD_API_BASE}/users/@me/sessions`, {
        headers: this.getHeaders(userToken),
        timeout: 10000
      });
      return {
        success: true,
        data: response.data?.user_sessions || response.data || []
      };
    } catch (error) {
      return {
        success: false,
        message: error.response?.data?.message || error.message,
        status: error.response?.status
      };
    }
  }

  /**
   * Upload or refresh Go Live stream preview thumbnail (/streams/{streamKey}/preview)
   */
  async postStreamPreview(userToken, streamKey, thumbnailDataUri) {
    if (!userToken || !streamKey || !thumbnailDataUri) {
      return { success: false, status: null, message: 'Missing preview parameters' };
    }
    try {
      const encodedKey = encodeURIComponent(String(streamKey));
      const response = await axios.post(
        `${DISCORD_API_BASE}/streams/${encodedKey}/preview`,
        { thumbnail: thumbnailDataUri },
        {
          headers: this.getHeaders(userToken),
          timeout: 10000
        }
      );
      return {
        success: true,
        status: response.status
      };
    } catch (error) {
      return {
        success: false,
        status: error.response ? error.response.status : null,
        message: error.response?.data?.message || error.message
      };
    }
  }

  /**
   * Build Discord Desktop Go Live / Science lifecycle telemetry events
   * ('started' | 'heartbeat' | 'ended')
   * Matches Discord Desktop & Vencord isBadgeEvent filter:
   * context === 'stream' && participant_type !== 'receiver'
   */
  createStreamScienceEvents(phase, ctx = {}) {
    const now = Date.now();
    const guildId = ctx.guildId ? String(ctx.guildId) : null;
    const channelId = ctx.channelId ? String(ctx.channelId) : null;
    const streamKey = ctx.streamKey || null;
    const mediaSessionId = ctx.mediaSessionId || null;
    const rtcConnectionId = ctx.rtcConnectionId || null;
    const applicationId = ctx.applicationId ? String(ctx.applicationId) : null;
    const gameTitle = ctx.gameTitle || null;
    const durationSec = Math.max(0, Math.floor(Number(ctx.durationSeconds) || 0));
    const durationMs = Math.max(
      0,
      Math.round(Number(ctx.durationMs) || durationSec * 1000)
    );

    const base = {
      client_track_timestamp: now,
      client_send_timestamp: now,
      client_heartbeat_session_id: HEARTBEAT_SESSION_ID,
      launch_signature: LAUNCH_SIGNATURE,
      client_launch_id: CLIENT_LAUNCH_ID,
      client_app_state: 'focused',
      context: 'stream',
      participant_type: 'sender',
      guild_id: guildId,
      channel_id: channelId,
      channel_type: 2,
      stream_key: streamKey,
      media_session_id: mediaSessionId,
      rtc_connection_id: rtcConnectionId,
      stream_type: 'screen',
      stream_source: 'screen',
      source_type: applicationId ? 'application' : 'screen',
      application_id: applicationId,
      game_name: gameTitle,
      resolution: Number(ctx.resolution) || 720,
      frame_rate: Number(ctx.frameRate) || 30,
      audio_enabled: true,
      sound: true,
      preview_disabled: false,
      num_viewers: Math.max(0, Number(ctx.numViewers) || 0),
      max_viewers: Math.max(0, Number(ctx.maxViewers) || 0)
    };

    if (phase === 'started') {
      return [
        {
          type: 'media_session_joined',
          properties: {
            client_track_timestamp: now - 250,
            client_send_timestamp: now,
            client_heartbeat_session_id: HEARTBEAT_SESSION_ID,
            launch_signature: LAUNCH_SIGNATURE,
            client_launch_id: CLIENT_LAUNCH_ID,
            client_app_state: 'focused',
            guild_id: guildId,
            channel_id: channelId,
            channel_type: 2,
            media_session_id: ctx.voiceMediaSessionId || mediaSessionId,
            rtc_connection_id: ctx.voiceRtcConnectionId || rtcConnectionId,
            context: 'stream',
            participant_type: 'sender',
            stream_key: streamKey
          }
        },
        {
          type: 'video_stream_started',
          properties: { ...base }
        }
      ];
    }

    if (phase === 'heartbeat') {
      return [
        {
          type: 'video_stream_heartbeat',
          properties: {
            ...base,
            duration: durationSec,
            duration_ms: durationMs,
            total_duration_ms: durationMs
          }
        }
      ];
    }

    if (phase === 'ended') {
      return [
        {
          type: 'video_stream_ended',
          properties: {
            ...base,
            duration: durationSec,
            duration_ms: durationMs,
            exit_reason: ctx.exitReason || 'user_closed'
          }
        }
      ];
    }

    return [];
  }

  /**
   * Inspect Streamer account's Data & Privacy personalization state (analytics_token)
   * and current Streaming badge tier from Discord profile / badge directory.
   */
  async getStreamingBadgeStatus(userToken, explicitUserId = null) {
    if (!userToken) {
      return { success: false, message: 'Missing Discord token' };
    }

    const meRes = await this.getCurrentUser(userToken);
    if (!meRes?.success || !meRes.data) {
      return {
        success: false,
        status: meRes?.status || null,
        message: meRes?.message || 'Could not fetch current Discord user'
      };
    }

    const userId = String(explicitUserId || meRes.data.id || '');
    const analyticsEnabled = Boolean(meRes.data.analytics_token);
    const headers = this.getHeaders(userToken);

    const [profileRes, dirRes] = await Promise.allSettled([
      axios.get(
        `${DISCORD_API_BASE}/users/${userId}/profile?with_mutual_guilds=false&with_mutual_friends_count=false`,
        { headers, timeout: 10000 }
      ),
      axios.get(`${DISCORD_API_BASE}/users/@me/badges`, { headers, timeout: 10000 })
    ]);

    const streamTiers = [
      { level: 1, name: 'Newcomer', at: 1 },
      { level: 2, name: 'Fledgling', at: 5 },
      { level: 3, name: 'Breakout', at: 20 },
      { level: 4, name: 'Standout', at: 75 },
      { level: 5, name: 'Trendsetter', at: 150 },
      { level: 6, name: 'Headliner', at: 300 },
      { level: 7, name: 'Star', at: 500 },
      { level: 8, name: 'Sensation', at: 1000 },
      { level: 9, name: 'Visionary', at: 2000 },
      { level: 10, name: 'Phenomenon', at: 5000 }
    ];

    const profileBadges =
      profileRes.status === 'fulfilled' && Array.isArray(profileRes.value?.data?.badges)
        ? profileRes.value.data.badges
        : [];
    const dirBody = dirRes.status === 'fulfilled' ? dirRes.value?.data : null;
    const dirList = Array.isArray(dirBody)
      ? dirBody
      : Array.isArray(dirBody?.badges)
        ? dirBody.badges
        : Array.isArray(dirBody?.directory_badges)
          ? dirBody.directory_badges
          : [];

    let matchedBadge = null;
    for (const b of profileBadges) {
      const id = String(b?.id || '').toLowerCase();
      const desc = String(b?.description || '').toLowerCase();
      const isStream =
        id.includes('stream') ||
        id.includes('golive') ||
        id.includes('go_live') ||
        (desc.includes('stream') && !desc.includes('booster'));
      if (isStream) {
        matchedBadge = {
          id: b.id,
          description: b.description || '',
          icon: b.icon || null
        };
        for (let i = streamTiers.length - 1; i >= 0; i--) {
          const t = streamTiers[i];
          if (
            id.includes(t.name.toLowerCase()) ||
            desc.includes(t.name.toLowerCase()) ||
            desc.includes(`${t.at} hour`) ||
            id.includes(`tier_${t.level}`) ||
            id.includes(`lvl${t.level}`)
          ) {
            matchedBadge.tier = t;
            break;
          }
        }
        if (!matchedBadge.tier) matchedBadge.tier = streamTiers[0];
        break;
      }
    }

    let directoryStreaming = null;
    for (const entry of dirList) {
      const bid = String(entry?.badge_id || entry?.id || '').toLowerCase();
      const name = String(entry?.name || entry?.title || '').toLowerCase();
      if (bid.includes('stream') || name.includes('stream')) {
        directoryStreaming = entry;
        break;
      }
    }

    return {
      success: true,
      userId,
      username: meRes.data.username || null,
      analyticsEnabled,
      hasStreamingBadge: Boolean(matchedBadge),
      matchedBadge,
      directoryStreaming,
      profileBadgesCount: profileBadges.length,
      checkedAt: Date.now()
    };
  }
}

module.exports = new DiscordClient();
