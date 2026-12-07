const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { Client } = require('discord.js-selfbot-v13');
const ffmpegPath = require('ffmpeg-static');
const discordClient = require('./discordClient');
const {
  DaveVoiceConnection,
  SUPPORTED_ENCRYPTION_MODES,
  OPUS_SILENCE_FRAME,
  getMaxDaveProtocolVersion,
  splitAnnexBNalus,
} = require('./daveRtcClient');

const execFileAsync = promisify(execFile);

// Valid 16x16 black JPEG Data URI fallback used when posting Go Live stream preview thumbnails
const DEFAULT_ECO_PREVIEW_JPEG_URI =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYwLjMxLjEwMgD/2wBDAAgUFBcUFxsbGxsbGyAeICEhISAgICAhISEkJCQqKiokJCQhISQkKCgqKi4vLisrKisvLzIyMjw8OTlGRkhWVmf/xABLAAEBAAAAAAAAAAAAAAAAAAAACAEBAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIABAAEAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AJ/AB//Z';
const STREAM_CHECKPOINT_INTERVAL_MS = 2 * 60 * 60 * 1000;
const STREAM_CHECKPOINT_GAP_MS = 2500;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function formatDiscordRawUser(u) {
  if (!u) return null;
  const username = u.username || `user_${String(u.id || '').slice(-4)}`;
  const displayName = u.global_name || u.globalName || u.displayName || username;
  const tag =
    u.discriminator && u.discriminator !== '0'
      ? `${username}#${u.discriminator}`
      : displayName || username;
  let avatar = null;
  if (typeof u.displayAvatarURL === 'function') {
    try {
      avatar = u.displayAvatarURL({ format: 'png', size: 64 });
    } catch {}
  }
  if (!avatar && u.id && u.avatar) {
    avatar = `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64`;
  }
  return { id: String(u.id), username, displayName, tag, avatar };
}

class StreamService {
  constructor() {
    this.isRunning = false;
    this.streamerClient = null;
    this.viewerClient = null;
    this.streamerToken = null;
    this.streamerAnalyticsToken = null;
    this.analyticsEnabled = null;
    this.viewerToken = null;
    this.viewerUserId = null;
    this.viewerUsername = null;
    this.discordClient = discordClient;
    this.previewThumbnailUri = DEFAULT_ECO_PREVIEW_JPEG_URI;
    this.maxViewers = 0;
    this.scienceEventsSent = 0;
    this.lastScienceOk = null;
    this.streamPreviewUploaded = false;
    this._viewerScienceNotified = false;
    this.streamSegmentStartTime = null;
    this.streamCheckpointsCount = 0;
    this.lastCheckpointAt = null;
    this.nextCheckpointAt = null;
    this.streamerCheckpointInFlight = false;
    this.checkpointIntervalMs = STREAM_CHECKPOINT_INTERVAL_MS;
    this.checkpointGapMs = STREAM_CHECKPOINT_GAP_MS;
    this.profileStreamingBadge = null;
    this.badgeLastCheckedAt = null;
    this._resetStreamerStreamWaiter = null;
    this._waitForStreamerStream = null;
    this._resetViewerStreamWaiter = null;
    this._waitForViewerStream = null;

    this.voiceRtc = null;
    this.streamRtc = null;
    this.viewerVoiceRtc = null;
    this.viewerStreamRtc = null;

    this.activeStreamerRawHandler = null;
    this.activeViewerRawHandler = null;

    this.mediaLoopTimer = null;
    this.opusLoopTimer = null;
    this.scienceHeartbeatTimer = null;
    this.checkpointTimer = null;
    this.pingInterval = null;
    this.spectatorRefreshInterval = null;
    this.viewerReconnectTimer = null;
    this.viewerReconnectInFlight = false;
    this.viewerReconnectAttempts = 0;
    this.viewerPermanentError = false;
    this.viewerMissingTicks = 0;
    this.viewerRtcUnhealthyTicks = 0;
    this.viewerNotWatchingTicks = 0;
    this.watcherListKnown = false;
    this.activeWatcherIds = new Set();

    this.streamerReconnectTimer = null;
    this.streamerReconnectInFlight = false;
    this.streamerReconnectAttempts = 0;

    this.streamKey = null;
    this.guildId = null;
    this.channelId = null;
    this.channelName = null;
    this.mode = 'aead_dave';
    this.gameTitle = 'VALORANT';
    this.gameId = '700136079562375258';
    this.fps = 2;
    this.resolution = '320x192';
    this.startTime = null;
    this._lastImmediateKeyframeAt = 0;

    this.streamerSessionId = null;
    this.streamerVoiceServer = null;
    this.streamerStreamCreate = null;
    this.streamerStreamServer = null;
    this.viewerSessionId = null;
    this.viewerVoiceServer = null;
    this.viewerStreamCreate = null;
    this.viewerStreamServer = null;

    this.spectators = new Map();
    this.h264AccessUnits = [];
    this.frameCursor = 0;

    this.status = {
      running: false,
      streamerState: 'offline', // 'offline' | 'connecting' | 'reconnecting' | 'streaming' | 'error'
      viewerState: 'offline',   // 'offline' | 'connecting' | 'reconnecting' | 'watching' | 'error'
      streamKey: null,
      channelId: null,
      guildId: null,
      channelName: null,
      mode: 'aead_dave',
      gameTitle: 'VALORANT',
      spectators: [],
      watcherCount: 0,
      watchingCount: 0,
      startTime: null,
      elapsedSeconds: 0,
      lastError: null,
      viewerUserId: null,
      viewerUsername: null,
      viewerReconnectAttempts: 0,
      // Real AEAD + DAVE protocol metrics
      protocolSummary: `Voice v8 • DAVE v${getMaxDaveProtocolVersion()} • Siêu tiết kiệm 2 FPS (<2 MB/h)`,
      rtcConnected: false,
      voiceRtcConnected: false,
      viewerVoiceRtcConnected: false,
      viewerRtcConnected: false,
      encryptionMode: null,
      daveProtocolVersion: null,
      daveReady: false,
      daveCanEncrypt: false,
      davePrivacyCode: null,
      daveStats: null,
      viewerDaveReady: false,
      viewerDavePrivacyCode: null,
      viewerDaveStats: null,
      rtcEndpoint: null,
      udpPacketsSent: 0,
      videoFramesSent: 0,
      scienceEventsSent: 0,
      lastScienceOk: null,
      analyticsEnabled: null,
      streamPreviewUploaded: false,
      maxViewers: 0,
      streamCheckpointsCount: 0,
      lastCheckpointAt: null,
      nextCheckpointAt: null,
      profileStreamingBadge: null,
      badgeLastCheckedAt: null,
    };

    this.onStatusChange = null;
    this.onLog = null;
    this.webhookService = null;
  }

  // Compatibility getter for callers inspecting .state.running
  get state() {
    return this.status;
  }

  log(message, type = 'info') {
    const line = `[StreamService] ${message}`;
    if (type === 'error') console.error(line);
    else console.log(line);
    if (this.onLog) this.onLog(message, type);
  }

  emitStatus() {
    this._syncMetricsToStatus();
    if (this.onStatusChange) {
      this.onStatusChange(this.getStatus());
    }
  }

  _syncMetricsToStatus() {
    const streamStat = this.streamRtc ? this.streamRtc.getStatus() : null;
    const voiceStat = this.voiceRtc ? this.voiceRtc.getStatus() : null;
    const viewerStat = this.viewerStreamRtc ? this.viewerStreamRtc.getStatus() : null;
    const viewerVoiceStat = this.viewerVoiceRtc ? this.viewerVoiceRtc.getStatus() : null;

    this.status.voiceRtcConnected = Boolean(voiceStat?.ready);
    this.status.rtcConnected = Boolean(streamStat?.ready);
    this.status.viewerVoiceRtcConnected = Boolean(viewerVoiceStat?.ready);
    this.status.viewerRtcConnected = Boolean(viewerStat?.ready);
    this.status.viewerUserId = this.viewerUserId || null;
    this.status.viewerUsername = this.viewerUsername || null;
    this.status.viewerReconnectAttempts = this.viewerReconnectAttempts || 0;
    this.status.encryptionMode = streamStat?.encryptionMode || voiceStat?.encryptionMode || null;
    this.status.daveProtocolVersion = streamStat?.daveProtocolVersion ?? voiceStat?.daveProtocolVersion ?? null;
    this.status.daveReady = Boolean(streamStat?.daveReady);
    this.status.daveCanEncrypt = Boolean(streamStat?.daveCanEncrypt);
    this.status.davePrivacyCode = streamStat?.davePrivacyCode || voiceStat?.davePrivacyCode || null;
    this.status.daveStats = streamStat?.daveStats || null;
    this.status.viewerDaveReady = Boolean(viewerStat?.daveReady);
    this.status.viewerDavePrivacyCode = viewerStat?.davePrivacyCode || null;
    this.status.viewerDaveStats = viewerStat?.daveStats || null;
    this.status.rtcEndpoint = streamStat?.endpoint || voiceStat?.endpoint || null;
    this.status.udpPacketsSent =
      (streamStat?.udpPacketsSent || 0) +
      (voiceStat?.udpPacketsSent || 0) +
      (viewerStat?.udpPacketsSent || 0) +
      (viewerVoiceStat?.udpPacketsSent || 0);
    this.status.videoFramesSent = streamStat?.videoFramesSent || 0;
    this.status.viewerVideoPacketsReceived = viewerStat?.videoPacketsReceived || 0;
    this.status.scienceEventsSent = this.scienceEventsSent || 0;
    this.status.lastScienceOk = this.lastScienceOk;
    this.status.analyticsEnabled = this.analyticsEnabled;
    this.status.streamPreviewUploaded = Boolean(this.streamPreviewUploaded);
    this.status.maxViewers = this.maxViewers || 0;
    this.status.streamCheckpointsCount = this.streamCheckpointsCount || 0;
    this.status.lastCheckpointAt = this.lastCheckpointAt;
    this.status.nextCheckpointAt = this.nextCheckpointAt;
    this.status.profileStreamingBadge = this.profileStreamingBadge;
    this.status.badgeLastCheckedAt = this.badgeLastCheckedAt;
  }

  _getCurrentViewerCount() {
    let specCount = 0;
    for (const s of this.spectators.values()) {
      if (!s.isMainStreamer && (s.watching || s.isWatching)) {
        specCount++;
      }
    }
    const count = Math.max(this.activeWatcherIds.size, specCount);
    if (count > this.maxViewers) {
      this.maxViewers = count;
    }
    return count;
  }

  _buildStreamScienceContext(overrides = {}) {
    const numViewers =
      overrides.numViewers !== undefined ? Number(overrides.numViewers) : this._getCurrentViewerCount();
    const maxViewers = Math.max(this.maxViewers || 0, numViewers);
    const segStart = this.streamSegmentStartTime || this.startTime;
    const durationSeconds = segStart ? Math.max(0, Math.floor((Date.now() - segStart) / 1000)) : 0;
    return {
      guildId: this.guildId,
      channelId: this.channelId,
      streamKey: this.streamKey,
      mediaSessionId: this.streamRtc?.mediaSessionId || null,
      rtcConnectionId: this.streamRtc?.rtcConnectionId || null,
      voiceMediaSessionId: this.voiceRtc?.mediaSessionId || null,
      voiceRtcConnectionId: this.voiceRtc?.rtcConnectionId || null,
      applicationId: this.gameId,
      gameTitle: this.gameTitle,
      resolution: 720,
      frameRate: 30,
      numViewers,
      maxViewers,
      durationSeconds,
      durationMs: durationSeconds * 1000,
      ...overrides,
    };
  }

  async _uploadStreamPreview() {
    if (!this.isRunning || !this.streamerToken || !this.streamKey) return false;
    try {
      const wasUploaded = this.streamPreviewUploaded;
      const res = await this.discordClient.postStreamPreview(
        this.streamerToken,
        this.streamKey,
        this.previewThumbnailUri || DEFAULT_ECO_PREVIEW_JPEG_URI
      );
      if (res?.success) {
        this.streamPreviewUploaded = true;
        if (!wasUploaded) {
          this.log('🖼️ Đã gửi ảnh Stream Preview (/streams/preview) lên Discord thành công.');
        }
        this.emitStatus();
        return true;
      }
      this.log(`⚠️ Upload Stream Preview chưa thành công (${res?.status || 'no_status'}: ${res?.message || 'unknown'})`, 'warn');
      return false;
    } catch (err) {
      this.log(`⚠️ Lỗi upload Stream Preview: ${err.message}`, 'warn');
      return false;
    }
  }

  async _sendStreamScience(phase, { snapshot = null, exitReason = null } = {}) {
    const token = snapshot?.token || this.streamerToken;
    const analyticsToken = snapshot?.analyticsToken || this.streamerAnalyticsToken;
    if (!token || !analyticsToken) return false;
    try {
      const ctx = snapshot?.ctx || this._buildStreamScienceContext({ exitReason });
      const events = this.discordClient.createStreamScienceEvents(phase, ctx);
      if (!events || events.length === 0) return false;
      const res = await this.discordClient.sendScienceEvents(token, analyticsToken, events);
      const ok = Boolean(res?.success);
      if (!snapshot || this.isRunning) {
        this.lastScienceOk = ok;
        if (ok) {
          this.scienceEventsSent += events.length;
        }
        this.emitStatus();
      }
      return ok;
    } catch {
      if (!snapshot || this.isRunning) {
        this.lastScienceOk = false;
        this.emitStatus();
      }
      return false;
    }
  }

  _scheduleNextCheckpoint(delayMs = null) {
    if (this.checkpointTimer) {
      clearTimeout(this.checkpointTimer);
      this.checkpointTimer = null;
    }
    if (!this.isRunning) {
      this.nextCheckpointAt = null;
      return;
    }
    const waitMs = Math.max(50, Number(delayMs) || this.checkpointIntervalMs || STREAM_CHECKPOINT_INTERVAL_MS);
    this.nextCheckpointAt = Date.now() + waitMs;
    this.checkpointTimer = setTimeout(() => {
      this.checkpointTimer = null;
      this.performStreamCheckpoint({ reason: 'auto_2h' }).catch(() => {});
    }, waitMs);
  }

  async checkBadgeAndPrivacyStatus(explicitToken = null) {
    const token = explicitToken || this.streamerToken;
    if (!token || typeof this.discordClient.getStreamingBadgeStatus !== 'function') {
      return { success: false, message: 'Chưa có Token tài khoản Streamer.' };
    }
    const userId = this.streamerClient?.user?.id || null;
    const res = await this.discordClient.getStreamingBadgeStatus(token, userId);
    if (res?.success) {
      if (this.streamerToken === token) {
        this.analyticsEnabled = Boolean(res.analyticsEnabled);
        this.profileStreamingBadge = res.matchedBadge || null;
        this.badgeLastCheckedAt = res.checkedAt || Date.now();
        this.emitStatus();
      }
    }
    return res;
  }

  async _initStreamScienceAndPreview({ isCheckpoint = false } = {}) {
    if (!this.isRunning || !this.streamerToken) return;
    if (this.scienceHeartbeatTimer) {
      clearInterval(this.scienceHeartbeatTimer);
      this.scienceHeartbeatTimer = null;
    }

    try {
      if (!isCheckpoint || !this.streamerAnalyticsToken) {
        const profileRes = await this.discordClient.getCurrentUser(this.streamerToken);
        if (!this.isRunning) return;

        this.streamerAnalyticsToken = profileRes?.data?.analytics_token || null;
        this.analyticsEnabled = Boolean(this.streamerAnalyticsToken);
        if (!this.streamerAnalyticsToken) {
          this.log(
            '⚠️ CẢNH BÁO: Acc Streamer đang TẮT "Use data to personalize my Discord experience" (analytics_token=null) -> Discord sẽ KHÔNG tính giờ huy hiệu Stream!',
            'warn'
          );
        }
      }

      await this._uploadStreamPreview();
      if (!this.isRunning) return;

      if (this.streamerAnalyticsToken) {
        const ok = await this._sendStreamScience('started');
        if (ok) {
          this.log(
            `📡 Đã gửi Science Go Live telemetry (context=stream, participant=sender${isCheckpoint ? ', checkpoint' : ''}) tới Discord.`
          );
        }
      }

      if (!this.isRunning) return;
      this._scheduleNextCheckpoint();
      this.scienceHeartbeatTimer = setInterval(() => {
        if (!this.isRunning || !this.streamRtc?.ready || this.streamerCheckpointInFlight) return;
        if (this.streamerAnalyticsToken) {
          this._sendStreamScience('heartbeat').catch(() => {});
        }
        this._uploadStreamPreview().catch(() => {});
      }, 300000);

      if (!isCheckpoint && typeof this.discordClient.getStreamingBadgeStatus === 'function') {
        this.checkBadgeAndPrivacyStatus(this.streamerToken).catch(() => {});
      }
      this.emitStatus();
    } catch (err) {
      this.log(`⚠️ Khởi tạo Go Live Science telemetry gặp lỗi nhỏ: ${err.message}`, 'warn');
    }
  }

  _upsertSpectator(uid, userLike = null, overrides = {}) {
    const cleanId = String(uid);
    const existing = this.spectators.get(cleanId) || {};
    const parsed = formatDiscordRawUser(userLike);
    const fallbackShort = `user_${cleanId.slice(-4)}`;
    const username = parsed?.username || existing.username || fallbackShort;
    const displayName = parsed?.displayName || existing.displayName || parsed?.tag || existing.tag || username;
    const tag = parsed?.tag || existing.tag || displayName;
    const avatar =
      parsed?.avatar ||
      existing.avatar ||
      `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(cleanId) % 5n)}.png`;

    const isMainStreamer =
      overrides.isMainStreamer !== undefined
        ? Boolean(overrides.isMainStreamer)
        : Boolean(existing.isMainStreamer);
    const isViewerAccount =
      overrides.isViewerAccount !== undefined
        ? Boolean(overrides.isViewerAccount)
        : Boolean(existing.isViewerAccount);
    const watching =
      overrides.watching !== undefined ? Boolean(overrides.watching) : Boolean(existing.watching);

    const entry = {
      id: cleanId,
      userId: cleanId,
      username,
      displayName,
      tag,
      avatar,
      isMainStreamer,
      isViewerAccount,
      isViewerBot: isViewerAccount,
      watching,
      isWatching: watching,
    };
    this.spectators.set(cleanId, entry);
    return entry;
  }

  _resolveEffectiveFps() {
    // Ultra-eco mode caps stream frame rate to 2 FPS (~1.8 kbps H.264) to stay under 5 GB/month cloud limits
    return 2;
  }

  _triggerImmediateKeyframe(force = false) {
    const now = Date.now();
    if (!force && now - this._lastImmediateKeyframeAt < 1500) {
      return;
    }
    this._lastImmediateKeyframeAt = now;
    this.frameCursor = 0;
    if (this.isRunning && this.streamRtc?.ready && this.h264AccessUnits.length > 0) {
      this.streamRtc.sendH264AccessUnit(this.h264AccessUnits[0], this._resolveEffectiveFps());
    }
  }

  getStatus() {
    this._syncMetricsToStatus();
    const allSpecs = Array.from(this.spectators.values());
    const uiSpecs = allSpecs
      .filter((s) => !s.isMainStreamer)
      .map((s) => ({
        ...s,
        id: s.userId,
        isViewerBot: Boolean(s.isViewerAccount),
        isWatching: Boolean(
          s.watching ||
          (s.isViewerAccount && this.status.viewerState === 'watching' && this.spectators.has(s.userId))
        ),
      }));
    const watchingList = uiSpecs.filter((s) => s.isWatching);
    return {
      ...this.status,
      spectators: uiSpecs,
      spectatorCount: watchingList.length,
      voiceMembersCount: uiSpecs.length,
      watcherCount: uiSpecs.length,
      watchingCount: watchingList.length,
      elapsedSeconds: this.startTime ? Math.floor((Date.now() - this.startTime) / 1000) : 0,
    };
  }

  /**
   * Generates a tiny static-black H.264 Baseline Annex-B asset ONCE (320x192 @ 2 FPS, ~1.8 kbps)
   * and splits it into complete Access Units ready for DAVE + AEAD RTP transmission.
   */
  async ensureIdleH264AccessUnits(_fps = 2) {
    const assetDir = path.join(__dirname, '../assets');
    if (!fs.existsSync(assetDir)) fs.mkdirSync(assetDir, { recursive: true });

    // Remove legacy high-bitrate 66KB asset if present so server/local runs never fall back to it
    const legacyPath = path.join(assetDir, 'stream_idle_baseline.h264');
    if (fs.existsSync(legacyPath)) {
      try { fs.unlinkSync(legacyPath); } catch {}
    }

    const h264Path = path.join(assetDir, 'stream_eco_black_v2.h264');
    if (!fs.existsSync(h264Path) || fs.statSync(h264Path).size < 512) {
      if (!ffmpegPath) {
        throw new Error('Không tìm thấy ffmpeg-static để tạo frame H.264 siêu tiết kiệm.');
      }
      this.log('Đang biên dịch bitstream H.264 Eco (320x192 đen tĩnh, 2 FPS, ~1.8 kbps)...');
      await execFileAsync(ffmpegPath, [
        '-y',
        '-f', 'lavfi',
        '-i', 'color=c=black:s=320x192:r=2',
        '-t', '6',
        '-c:v', 'libx264',
        '-profile:v', 'baseline',
        '-level', '3.1',
        '-bf', '0',
        '-slices', '1',
        '-preset', 'ultrafast',
        '-pix_fmt', 'yuv420p',
        '-g', '6',
        '-keyint_min', '6',
        '-x264-params', 'repeat-headers=1:aud=1:slices=1:scenecut=0',
        '-crf', '36',
        '-maxrate', '24k',
        '-bufsize', '24k',
        '-an',
        '-f', 'h264',
        h264Path,
      ]);
      this.log(`Đã tạo xong H.264 Eco cache: ${h264Path} (${fs.statSync(h264Path).size} bytes)`);
    }

    const raw = fs.readFileSync(h264Path);
    const aus = this._groupH264BufferIntoAccessUnits(raw);
    if (aus.length === 0) {
      throw new Error('Không phân tích được frame H.264 Access Unit từ stream_eco_black_v2.h264');
    }
    this.h264AccessUnits = aus;
    this.frameCursor = 0;
    this.log(`Đã nạp ${aus.length} H.264 Eco Access Units (${raw.length} bytes — Siêu tiết kiệm <2 MB/h)`);

    // Ensure cached static-black JPEG preview matches 320x192 stream dimensions
    const previewPath = path.join(assetDir, 'stream_preview_eco.jpg');
    try {
      if ((!fs.existsSync(previewPath) || fs.statSync(previewPath).size < 100) && ffmpegPath) {
        await execFileAsync(ffmpegPath, [
          '-y',
          '-f', 'lavfi',
          '-i', 'color=c=black:s=320x192:d=0.1',
          '-frames:v', '1',
          '-f', 'mjpeg',
          '-q:v', '8',
          previewPath,
        ]);
      }
      if (fs.existsSync(previewPath) && fs.statSync(previewPath).size >= 100) {
        const jpgBuf = fs.readFileSync(previewPath);
        this.previewThumbnailUri = `data:image/jpeg;base64,${jpgBuf.toString('base64')}`;
      }
    } catch {
      this.previewThumbnailUri = DEFAULT_ECO_PREVIEW_JPEG_URI;
    }
  }

  _groupH264BufferIntoAccessUnits(annexBBuf) {
    const nalus = splitAnnexBNalus(annexBBuf);
    const hasAud = nalus.some((n) => (n[0] & 0x1f) === 9);
    const accessUnits = [];
    const sc = Buffer.from([0x00, 0x00, 0x00, 0x01]);
    let current = [];
    let hasSlice = false;

    for (const nalu of nalus) {
      const nalType = nalu[0] & 0x1f;
      const isSlice = nalType === 1 || nalType === 5;
      const startsNewAu = hasAud ? (nalType === 9) : (nalType === 7 || nalType === 9 || isSlice);

      if (hasSlice && startsNewAu) {
        accessUnits.push(Buffer.concat(current.flatMap((n) => [sc, n])));
        current = [];
        hasSlice = false;
      }
      // Strip AUD(9) and x264 text SEI(6) so keyframes are pure SPS(7)+PPS(8)+IDR(5)
      if (nalType !== 9 && nalType !== 6) {
        current.push(nalu);
        if (isSlice) hasSlice = true;
      }
    }

    if (current.length > 0 && hasSlice) {
      accessUnits.push(Buffer.concat(current.flatMap((n) => [sc, n])));
    }
    return accessUnits;
  }

  async startStream({
    streamerToken,
    viewerToken = null,
    guildId,
    channelId,
    resolution = '320x192',
    fps = 2,
    mode = 'aead_dave',
    gameTitle = 'VALORANT',
    gameId = '700136079562375258',
  }) {
    if (this.isRunning) {
      throw new Error('Stream đã đang chạy rồi! Hãy bấm Dừng trước khi khởi động lại.');
    }

    const cleanChannelId = String(channelId || '').trim();
    if (!/^\d{15,22}$/.test(cleanChannelId)) {
      throw new Error('Vui lòng nhập Voice Channel ID hợp lệ (15-22 chữ số, không còn ID cố định).');
    }
    if (!streamerToken) {
      throw new Error('Thiếu Token tài khoản chính (Streamer)!');
    }

    const cleanGuildId = guildId ? String(guildId).trim() : null;
    if (cleanGuildId && !/^\d{15,22}$/.test(cleanGuildId)) {
      throw new Error('Guild Server ID không hợp lệ (để trống nếu muốn tự nhận diện từ Channel ID).');
    }

    this.stopStream();

    this.isRunning = true;
    this.streamerToken = String(streamerToken).trim();
    this.streamerAnalyticsToken = null;
    this.analyticsEnabled = null;
    this.maxViewers = 0;
    this.scienceEventsSent = 0;
    this.lastScienceOk = null;
    this.streamPreviewUploaded = false;
    this._viewerScienceNotified = false;
    this.streamSegmentStartTime = null;
    this.streamCheckpointsCount = 0;
    this.lastCheckpointAt = null;
    this.nextCheckpointAt = null;
    this.streamerCheckpointInFlight = false;
    this.profileStreamingBadge = null;
    this.badgeLastCheckedAt = null;
    const cleanViewerToken = viewerToken ? String(viewerToken).trim() : null;
    this.viewerToken = (cleanViewerToken && cleanViewerToken !== this.streamerToken) ? cleanViewerToken : null;
    this.channelId = cleanChannelId;
    this.guildId = cleanGuildId;
    this.channelName = `VC ${cleanChannelId}`;
    this.mode = mode || 'aead_dave';
    this.gameTitle = gameTitle || 'VALORANT';
    this.gameId = gameId || '700136079562375258';
    this.fps = this._resolveEffectiveFps();
    this.resolution = resolution || '320x192';
    this.startTime = Date.now();
    this.spectators.clear();
    this.activeWatcherIds.clear();
    this.watcherListKnown = false;
    this.viewerPermanentError = false;
    this.viewerReconnectAttempts = 0;
    this.viewerMissingTicks = 0;
    this.viewerRtcUnhealthyTicks = 0;
    this.viewerNotWatchingTicks = 0;
    this.streamerReconnectAttempts = 0;

    this.status = {
      ...this.status,
      running: true,
      streamerState: 'connecting',
      viewerState: this.viewerToken ? 'connecting' : 'offline',
      channelId: cleanChannelId,
      guildId: cleanGuildId,
      channelName: this.channelName,
      mode: this.mode,
      gameTitle: this.gameTitle,
      startTime: this.startTime,
      lastError: null,
      viewerUserId: null,
      viewerUsername: null,
      viewerReconnectAttempts: 0,
      rtcConnected: false,
      voiceRtcConnected: false,
      viewerVoiceRtcConnected: false,
      viewerRtcConnected: false,
      encryptionMode: null,
      daveProtocolVersion: null,
      daveReady: false,
      daveCanEncrypt: false,
      davePrivacyCode: null,
      viewerDaveReady: false,
      viewerDavePrivacyCode: null,
      daveStats: null,
      viewerDaveStats: null,
      rtcEndpoint: null,
      udpPacketsSent: 0,
      videoFramesSent: 0,
      scienceEventsSent: 0,
      lastScienceOk: null,
      analyticsEnabled: null,
      streamPreviewUploaded: false,
      maxViewers: 0,
      streamCheckpointsCount: 0,
      lastCheckpointAt: null,
      nextCheckpointAt: null,
      profileStreamingBadge: null,
      badgeLastCheckedAt: null,
    };
    this.emitStatus();

    try {
      await this.ensureIdleH264AccessUnits(this.fps);

      // 1. Login Streamer Account via Main Discord Gateway
      this.streamerClient = new Client({ checkUpdate: false });
      const streamerReady = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Hết thời gian chờ đăng nhập Streamer Gateway')), 15000);
        this.streamerClient.once('ready', () => {
          clearTimeout(timer);
          resolve();
        });
      });

      this.streamerClient.on('error', (err) => {
        this.log(`Streamer Gateway Client error: ${err?.message || err}`, 'warn');
      });
      this.streamerClient.on('shardError', (err) => {
        this.log(`Streamer Gateway Shard error: ${err?.message || err}`, 'warn');
      });

      this.log('Đang đăng nhập Discord Gateway cho Streamer...');
      await this.streamerClient.login(this.streamerToken);
      await streamerReady;

      const streamerUser = this.streamerClient.user;
      this.log(`Streamer đăng nhập: ${streamerUser.tag} (${streamerUser.id})`);
      this._attachStreamerClientLifecycle(this.streamerClient);

      // Resolve channel & guild metadata automatically
      let channel = this.streamerClient.channels.cache.get(cleanChannelId);
      if (!channel && this.streamerClient.channels?.fetch) {
        try {
          channel = await this.streamerClient.channels.fetch(cleanChannelId);
        } catch {}
      }
      if (channel) {
        this.guildId = channel.guildId || channel.guild?.id || this.guildId;
        this.channelName = channel.name ? `🔊 ${channel.name}` : this.channelName;
        this.status.guildId = this.guildId;
        this.status.channelName = this.channelName;
      }

      if (!this.guildId) {
        throw new Error(`Không tìm thấy Server (Guild) chứa kênh thoại ${cleanChannelId}. Hãy nhập Guild ID thủ công.`);
      }

      this._upsertSpectator(streamerUser.id, streamerUser, {
        isMainStreamer: true,
        isViewerAccount: false,
        watching: true,
      });

      await this._connectStreamerVoiceAndGoLive({ resetVoiceFirst: false });

      // Refresh spectator list & 24/7 Viewer/Streamer Health Watchdog every 10s
      await this.refreshSpectators(true);
      this.spectatorRefreshInterval = setInterval(() => this.refreshSpectators(), 10000);

      // 7. Connect Viewer Account (full Voice v8 + Stream Watch v8 + AEAD + DAVE MLS)
      if (this.viewerToken) {
        await this.initViewer(this.viewerToken);
      }

      return { success: true, status: this.getStatus() };
    } catch (error) {
      this.log(`❌ Lỗi khởi động Stream AEAD+DAVE: ${error.message}`, 'error');
      const errMsg = error.message;
      this.stopStream();
      this.status.streamerState = 'error';
      this.status.lastError = errMsg;
      this.emitStatus();
      throw error;
    }
  }

  _attachStreamerClientLifecycle(client) {
    if (!client) return;
    let bootCompleted = true;

    client.on('ready', () => {
      if (!bootCompleted || !this.isRunning || this.streamerClient !== client) return;
      this.log('⚠️ Streamer Gateway vừa mở phiên mới (ready lại) -> tự động tái thiết lập phòng thoại & Go Live...', 'warn');
      this._scheduleStreamerRecovery('streamer_gateway_reidentified', 1500);
    });

    client.on('shardResume', () => {
      if (!this.isRunning || this.streamerClient !== client || !this.guildId || !this.channelId) return;
      try {
        client.ws.broadcast({
          op: 4,
          d: { guild_id: this.guildId, channel_id: this.channelId, self_mute: false, self_deaf: false, self_video: false },
        });
        if (this.streamKey) {
          client.ws.broadcast({ op: 22, d: { stream_key: this.streamKey, paused: false } });
        }
        this.updateStreamPresence(this.gameTitle, this.gameId);
      } catch {}
    });

    client.on('invalidated', () => {
      if (!this.isRunning || this.streamerClient !== client) return;
      this.log('⚠️ Streamer Gateway invalidated -> đang khởi tạo lại phiên...', 'warn');
      this._scheduleStreamerRecovery('streamer_gateway_invalidated', 3000, { forceRelogin: true });
    });
  }

  async _connectStreamerVoiceAndGoLive({ resetVoiceFirst = false } = {}) {
    if (!this.isRunning || !this.streamerClient?.user) return;
    const streamerUser = this.streamerClient.user;
    const cleanChannelId = this.channelId;

    // Tear down any previous RTC connections cleanly before handshaking
    if (this.streamRtc) {
      try { this.streamRtc.destroy(); } catch {}
      this.streamRtc = null;
    }
    if (this.voiceRtc) {
      try { this.voiceRtc.destroy(); } catch {}
      this.voiceRtc = null;
    }

    const shardSessionId = this.streamerClient.ws?.shards?.first()?.sessionId || null;
    this.log(`Gateway Shard Session: ${shardSessionId ? shardSessionId.slice(0, 8) + '...' : 'unknown'}`);
    let signaling = null;

    for (let attempt = 1; attempt <= 2; attempt++) {
      if (attempt === 2 || (attempt === 1 && resetVoiceFirst)) {
        if (attempt === 2) {
          this.log('⚠️ Voice WS trả về 4006 -> đang xả phiên thoại cũ (channel_id=null) và thử kết nối lại sạch sẽ...', 'warn');
        }
        if (this.voiceRtc) {
          try { this.voiceRtc.destroy(); } catch {}
          this.voiceRtc = null;
        }
        this.streamerClient.ws.broadcast({
          op: 4,
          d: { guild_id: this.guildId, channel_id: null, self_mute: false, self_deaf: false, self_video: false },
        });
        await sleep(700);
      }

      signaling = this._attachStreamerRawListener(streamerUser.id, shardSessionId);
      this.log(`Đang kết nối Kênh thoại ${this.channelName} (${cleanChannelId})${attempt > 1 ? ` [Lần ${attempt}]` : ''}...`);
      this.streamerClient.ws.broadcast({
        op: 4,
        d: {
          guild_id: this.guildId,
          channel_id: cleanChannelId,
          self_mute: false,
          self_deaf: false,
          self_video: false,
        },
      });

      const { sessionId, voiceServer } = await signaling.waitForVoice(15000);
      this.streamerSessionId = sessionId;
      this.streamerVoiceServer = voiceServer;

      const voiceRtc = new DaveVoiceConnection({
        kind: 'voice',
        label: 'VOICE-MAIN',
        userId: streamerUser.id,
        serverId: this.guildId,
        channelId: cleanChannelId,
        daveGroupId: cleanChannelId,
        sessionId,
        token: voiceServer.token,
        endpoint: voiceServer.endpoint,
        enableVideo: false,
        logger: (msg) => this.log(msg),
      });
      this.voiceRtc = voiceRtc;
      voiceRtc.on('daveReady', () => this.emitStatus());
      voiceRtc.on('close', ({ code, reason }) => {
        if (this.voiceRtc !== voiceRtc || !this.isRunning) return;
        this.log(`Parent Voice RTC ngắt kết nối (code=${code} ${reason}) -> lên lịch phục hồi...`, 'error');
        this.status.streamerState = 'reconnecting';
        this.emitStatus();
        this._scheduleStreamerRecovery(`voice_rtc_close_${code}`, 2500);
      });

      try {
        await voiceRtc.connect(15000);
        break;
      } catch (connErr) {
        if (attempt === 1 && String(connErr.message || '').includes('4006')) {
          continue;
        }
        throw connErr;
      }
    }

    this.log(`Parent Voice RTC đã sẵn sàng (mode=${this.voiceRtc.encryptionMode}, dave_v=${this.voiceRtc.daveProtocolVersion})`);
    this.emitStatus();

    await this._launchGoLiveAndConnectRtc({ isCheckpoint: false });
  }

  async _launchGoLiveAndConnectRtc({ isCheckpoint = false } = {}) {
    if (!this.isRunning || !this.streamerClient?.user) return;
    const streamerUser = this.streamerClient.user;
    const cleanChannelId = this.channelId;

    if (this.streamRtc) {
      const staleRtc = this.streamRtc;
      this.streamRtc = null;
      try { staleRtc.destroy(); } catch {}
    }

    if (typeof this._resetStreamerStreamWaiter === 'function') {
      this._resetStreamerStreamWaiter();
    } else {
      const shardSessionId = this.streamerClient.ws?.shards?.first()?.sessionId || null;
      this._attachStreamerRawListener(streamerUser.id, shardSessionId);
    }

    // 5. Create Go Live Stream (op 18 STREAM_CREATE) -> wait for STREAM_CREATE + STREAM_SERVER_UPDATE
    this.log(`Đang gửi STREAM_CREATE (${isCheckpoint ? 'Checkpoint Go Live RTC' : 'Go Live RTC'})...`);
    this.streamerClient.ws.broadcast({
      op: 18,
      d: {
        type: 'guild',
        guild_id: this.guildId,
        channel_id: cleanChannelId,
        preferred_region: null,
      },
    });

    const { streamCreate, streamServer } = await this._waitForStreamerStream(15000);
    if (!this.isRunning) return;

    this.streamerStreamCreate = streamCreate;
    this.streamerStreamServer = streamServer;
    this.streamKey = streamCreate.stream_key || `guild:${this.guildId}:${cleanChannelId}:${streamerUser.id}`;
    this.status.streamKey = this.streamKey;

    this.streamerClient.ws.broadcast({
      op: 22,
      d: { stream_key: this.streamKey, paused: false },
    });

    const rtcServerId = String(streamCreate.rtc_server_id || this.guildId);
    const streamDaveGroupId = streamCreate.rtc_server_id
      ? (BigInt(streamCreate.rtc_server_id) - 1n).toString()
      : (streamCreate.rtc_channel_id || cleanChannelId);

    // 6. Connect Stream RTC (Voice Gateway v8 + AEAD + DAVE MLS + H264 Video)
    const streamRtc = new DaveVoiceConnection({
      kind: 'stream',
      label: 'STREAM-GO-LIVE',
      userId: streamerUser.id,
      serverId: rtcServerId,
      channelId: streamCreate.rtc_channel_id || cleanChannelId,
      daveGroupId: streamDaveGroupId,
      sessionId: this.streamerSessionId,
      token: streamServer.token,
      endpoint: streamServer.endpoint,
      enableVideo: true,
      knownPeerIds: Array.from(this.activeWatcherIds),
      videoConfig: {
        width: 320,
        height: 192,
        fps: this._resolveEffectiveFps(),
        maxBitrate: 32000,
      },
      logger: (msg) => this.log(msg),
    });
    this.streamRtc = streamRtc;
    streamRtc.on('daveReady', () => {
      this._triggerImmediateKeyframe(true);
      this.emitStatus();
    });
    streamRtc.on('sinkWants', () => this._triggerImmediateKeyframe(false));
    streamRtc.on('rtcpFeedback', () => this._triggerImmediateKeyframe(false));
    streamRtc.on('close', ({ code, reason }) => {
      if (this.streamRtc !== streamRtc || !this.isRunning || this.streamerCheckpointInFlight) return;
      this.log(`Stream Go Live RTC ngắt kết nối (code=${code} ${reason}) -> tự động phục hồi...`, 'error');
      this.status.streamerState = 'reconnecting';
      this.status.lastError = `Stream RTC đóng (${code} ${reason}) - đang tự nối lại...`;
      this.emitStatus();
      this._scheduleStreamerRecovery(`stream_rtc_close_${code}`, 2500);
    });

    await streamRtc.connect(15000);
    if (!this.isRunning) return;

    streamRtc.setVideoState(true, 320, 192, this._resolveEffectiveFps(), 32000);
    streamRtc.setSpeaking(2);
    this.voiceRtc?.setSpeaking(0);

    this.streamSegmentStartTime = Date.now();
    this._viewerScienceNotified = false;
    this._startMediaLoops();
    this.updateStreamPresence(this.gameTitle, this.gameId);

    this.status.streamerState = 'streaming';
    this.status.lastError = null;
    this.streamerReconnectAttempts = 0;
    this.emitStatus();
    this.log(
      `✅ Streamer Go Live AEAD+DAVE thành công! mode=${streamRtc.encryptionMode}, dave_v=${streamRtc.daveProtocolVersion}, streamKey=${this.streamKey}`
    );
    this._initStreamScienceAndPreview({ isCheckpoint }).catch(() => {});
  }

  async performStreamCheckpoint({ reason = 'auto_2h' } = {}) {
    if (!this.isRunning || !this.streamerClient?.user) {
      return { success: false, skipped: true, message: 'Stream chưa hoạt động.' };
    }
    if (this.streamerCheckpointInFlight || this.streamerReconnectInFlight) {
      return { success: false, skipped: true, message: 'Đang chốt phiên hoặc đang khôi phục kết nối.' };
    }
    if (reason === 'auto_2h' && this._getCurrentViewerCount() < 1) {
      this.log('⏸️ Tạm hoãn chốt phiên 2h vì hiện có 0 khán giả -> kiểm tra lại sau 5 phút.', 'warn');
      this._scheduleNextCheckpoint(300000);
      return { success: false, skipped: true, reason: 'no_viewers', message: 'Chờ có khán giả để chốt phiên.' };
    }

    if (this.checkpointTimer) {
      clearTimeout(this.checkpointTimer);
      this.checkpointTimer = null;
    }
    this.nextCheckpointAt = null;
    this.streamerCheckpointInFlight = true;

    try {
      const segStart = this.streamSegmentStartTime || this.startTime;
      const segmentSec = segStart ? Math.max(0, Math.floor((Date.now() - segStart) / 1000)) : 0;
      const exitReason = reason === 'auto_2h' ? 'checkpoint' : 'manual_checkpoint';
      const oldKey = this.streamKey;

      const endedSnapshot =
        this.streamerToken && this.streamerAnalyticsToken && oldKey
          ? {
              token: this.streamerToken,
              analyticsToken: this.streamerAnalyticsToken,
              ctx: this._buildStreamScienceContext({
                streamKey: oldKey,
                exitReason,
                durationSeconds: segmentSec,
                durationMs: segmentSec * 1000,
              }),
            }
          : null;

      this.log(`🔄 Đang chốt phiên Stream (${segmentSec}s) để Discord ghi nhận video_stream_ended...`);

      const oldStreamRtc = this.streamRtc;
      this.streamRtc = null;
      if (oldStreamRtc) {
        try { oldStreamRtc.destroy(); } catch {}
      }

      if (this.pingInterval) {
        clearInterval(this.pingInterval);
        this.pingInterval = null;
      }
      const oldViewerStreamRtc = this.viewerStreamRtc;
      this.viewerStreamRtc = null;
      if (oldViewerStreamRtc) {
        try { oldViewerStreamRtc.destroy(); } catch {}
      }
      this.status.viewerRtcConnected = false;

      if (oldKey && this.streamerClient?.ws?.status === 0) {
        try {
          this.streamerClient.ws.broadcast({ op: 19, d: { stream_key: oldKey } });
        } catch {}
      }

      if (endedSnapshot) {
        await Promise.race([
          this._sendStreamScience('ended', { snapshot: endedSnapshot, exitReason }),
          sleep(4000),
        ]);
      }

      await sleep(Math.max(20, this.checkpointGapMs));
      if (!this.isRunning) return { success: false, stopped: true };

      await this._launchGoLiveAndConnectRtc({ isCheckpoint: true });

      this.streamCheckpointsCount += 1;
      this.lastCheckpointAt = Date.now();
      this.emitStatus();
      this.log(`✅ Đã chốt phiên #${this.streamCheckpointsCount} thành công và tự mở lại Go Live sạch sẽ!`);

      if (this.viewerToken && this.viewerClient?.user && this.viewerVoiceRtc?.ready) {
        try {
          await this._connectViewerStreamOnly();
        } catch (vErr) {
          this.log(`⚠️ Viewer nối lại sau checkpoint gặp lỗi nhỏ (${vErr.message}) -> tự phục hồi...`, 'warn');
          this._scheduleViewerRecovery('checkpoint_rewatch', 1000);
        }
      }

      this.checkBadgeAndPrivacyStatus().catch(() => {});
      return {
        success: true,
        checkpointsCount: this.streamCheckpointsCount,
        flushedSeconds: segmentSec,
        status: this.getStatus(),
      };
    } catch (err) {
      this.log(`⚠️ Lỗi khi chốt phiên Stream: ${err.message} -> kích hoạt phục hồi tự động...`, 'warn');
      this._scheduleStreamerRecovery('checkpoint_error', 2000);
      return { success: false, message: err.message };
    } finally {
      this.streamerCheckpointInFlight = false;
    }
  }

  _scheduleStreamerRecovery(reason = 'unknown', delayMs = 2500, { forceRelogin = false } = {}) {
    if (!this.isRunning || !this.streamerToken) return;
    if (this.streamerReconnectInFlight || this.streamerReconnectTimer) return;

    this.streamerReconnectAttempts += 1;
    const waitMs = Math.min(60000, Math.max(1000, delayMs) * Math.min(4, Math.max(1, this.streamerReconnectAttempts)));
    this.streamerReconnectTimer = setTimeout(() => {
      this.streamerReconnectTimer = null;
      this._recoverStreamer(reason, { forceRelogin }).catch(() => {});
    }, waitMs);
  }

  async _recoverStreamer(reason = 'unknown', { forceRelogin = false } = {}) {
    if (!this.isRunning || !this.streamerToken || this.streamerReconnectInFlight) return;
    this.streamerReconnectInFlight = true;
    try {
      this.status.streamerState = 'reconnecting';
      this.emitStatus();
      this.log(`🔄 Phục hồi Streamer Go Live #${this.streamerReconnectAttempts} (${reason})...`, 'warn');

      if (forceRelogin || !this.streamerClient?.user || this.streamerClient.ws?.status !== 0) {
        if (this.streamerClient) {
          try { this.streamerClient.destroy(); } catch {}
          this.streamerClient = null;
        }
        this.streamerClient = new Client({ checkUpdate: false });
        const readyPromise = new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Streamer reconnect login timeout')), 15000);
          this.streamerClient.once('ready', () => { clearTimeout(timer); resolve(); });
        });
        this.streamerClient.on('error', (err) => this.log(`Streamer Gateway Client error: ${err?.message || err}`, 'warn'));
        this.streamerClient.on('shardError', (err) => this.log(`Streamer Gateway Shard error: ${err?.message || err}`, 'warn'));
        await this.streamerClient.login(this.streamerToken);
        await readyPromise;
        this._attachStreamerClientLifecycle(this.streamerClient);
      }

      await this._connectStreamerVoiceAndGoLive({ resetVoiceFirst: true });

      if (this.viewerToken) {
        this._scheduleViewerRecovery('streamer_recovered', 1000);
      }
    } catch (err) {
      this.status.lastError = `Lỗi phục hồi Streamer: ${err.message}`;
      this.log(`❌ Lỗi phục hồi Streamer: ${err.message}`, 'error');
      this.streamerReconnectInFlight = false;
      this._scheduleStreamerRecovery('retry_after_error', 5000, { forceRelogin: true });
      return;
    }
    this.streamerReconnectInFlight = false;
  }

  _attachStreamerRawListener(streamerUserId, shardSessionId = null) {
    let resolveVoice;
    let resolveStream;
    let voiceResolved = false;
    let streamResolved = false;

    const voicePromise = new Promise((resolve) => { resolveVoice = resolve; });
    let streamPromise = new Promise((resolve) => { resolveStream = resolve; });

    this.streamerSessionId = null;
    this.streamerVoiceServer = null;
    this.streamerStreamCreate = null;
    this.streamerStreamServer = null;

    const resetStreamWaiter = () => {
      this.streamerStreamCreate = null;
      this.streamerStreamServer = null;
      streamResolved = false;
      streamPromise = new Promise((resolve) => { resolveStream = resolve; });
    };
    this._resetStreamerStreamWaiter = resetStreamWaiter;

    const tryResolveVoice = () => {
      if (!voiceResolved && this.streamerSessionId && this.streamerVoiceServer) {
        voiceResolved = true;
        resolveVoice({ sessionId: this.streamerSessionId, voiceServer: this.streamerVoiceServer });
      }
    };

    const tryResolveStream = () => {
      if (!streamResolved && this.streamerStreamCreate && this.streamerStreamServer) {
        streamResolved = true;
        resolveStream({ streamCreate: this.streamerStreamCreate, streamServer: this.streamerStreamServer });
      }
    };

    const handler = (packet) => {
      if (!packet || !packet.t || !packet.d) return;
      const d = packet.d;

      if (packet.t === 'VOICE_STATE_UPDATE' && d.guild_id === this.guildId) {
        if (d.user_id === streamerUserId) {
          const sessPreview = d.session_id ? `${d.session_id.slice(0, 8)}...` : 'none';
          const sameShard = !shardSessionId || !d.session_id || d.session_id === shardSessionId;
          this.log(
            `[GW] VOICE_STATE_UPDATE ch=${d.channel_id || 'null'}, sess=${sessPreview}, matchShard=${sameShard}, selfStream=${Boolean(d.self_stream)}`
          );
          if (d.channel_id === this.channelId && d.session_id && sameShard) {
            this.streamerSessionId = d.session_id;
            tryResolveVoice();
          } else if (voiceResolved && !d.channel_id) {
            this.log('⚠️ Discord vừa rời/kết thúc trạng thái kênh thoại trên Main Gateway (channel_id=null)!', 'warn');
          }
        }
        // Track spectators joining/leaving this voice channel
        if (d.user_id !== streamerUserId) {
          const viewerId = this.viewerUserId || this.viewerClient?.user?.id;
          const isViewerAcc = Boolean(viewerId && d.user_id === viewerId);
          if (d.channel_id === this.channelId) {
            if (isViewerAcc) {
              this.viewerMissingTicks = 0;
              if (this.viewerSessionId && d.session_id && d.session_id !== this.viewerSessionId) {
                this.log('⚠️ Phát hiện Gateway session của nick phụ thay đổi -> đang đồng bộ lại kết nối RTC...', 'warn');
                this._scheduleViewerRecovery('viewer_session_changed', 1000);
              }
            }
            const existing = this.spectators.get(d.user_id);
            this._upsertSpectator(d.user_id, d.member?.user || null, {
              isMainStreamer: false,
              isViewerAccount: isViewerAcc,
              watching: existing?.watching || (isViewerAcc && this.status.viewerState === 'watching'),
            });
            this.voiceRtc?.addConnectedClients([d.user_id]);
            this.emitStatus();
          } else {
            this.spectators.delete(d.user_id);
            this.activeWatcherIds.delete(String(d.user_id));
            if (isViewerAcc && this.isRunning && this.viewerToken && !this.viewerReconnectInFlight) {
              this.status.viewerState = 'reconnecting';
              this.status.viewerRtcConnected = false;
              this.status.viewerVoiceRtcConnected = false;
              this.log(
                `⚠️ Nick phụ (${this.viewerUsername || d.user_id}) vừa rời/rớt khỏi phòng thoại (channel=${d.channel_id || 'null'}) -> đang tự động đưa vào lại!`,
                'warn'
              );
              this._scheduleViewerRecovery('voice_state_left', 1200);
            }
            this.emitStatus();
          }
        }
      } else if (packet.t === 'VOICE_SERVER_UPDATE' && d.guild_id === this.guildId) {
        this.log(`[GW] VOICE_SERVER_UPDATE ep=${d.endpoint || 'none'}, hasToken=${Boolean(d.token)}`);
        if (d.endpoint && d.token) {
          this.streamerVoiceServer = { endpoint: d.endpoint, token: d.token };
          tryResolveVoice();
        }
      } else if (packet.t === 'STREAM_CREATE') {
        if (d.stream_key && d.stream_key.endsWith(`:${streamerUserId}`)) {
          this.streamerStreamCreate = d;
          this._updateWatchersFromList(d.viewer_ids || []);
          tryResolveStream();
        }
      } else if (packet.t === 'STREAM_UPDATE') {
        if (d.stream_key === this.streamKey && Array.isArray(d.viewer_ids)) {
          this._updateWatchersFromList(d.viewer_ids);
        }
      } else if (packet.t === 'STREAM_SERVER_UPDATE') {
        if (d.stream_key && d.stream_key.endsWith(`:${streamerUserId}`) && d.endpoint && d.token) {
          this.streamerStreamServer = d;
          tryResolveStream();
        }
      } else if (packet.t === 'STREAM_DELETE') {
        if (d.stream_key && d.stream_key === this.streamKey) {
          if (this.streamerCheckpointInFlight) {
            return;
          }
          this.log(`Discord gửi STREAM_DELETE (reason=${d.reason || 'unknown'})`, 'error');
          if (this.isRunning && this.streamerToken && !this.streamerReconnectInFlight) {
            this.status.streamerState = 'reconnecting';
            this.status.lastError = `Stream bị ngắt (${d.reason || 'STREAM_DELETE'}) - đang tự phát lại...`;
            this.emitStatus();
            this._scheduleStreamerRecovery(`stream_delete_${d.reason || 'unknown'}`, 2000);
          } else if (d.unavailable) {
            this.status.lastError = `Stream bị ngắt: ${d.reason || 'STREAM_DELETE'}`;
            this.emitStatus();
          }
        }
      }
    };

    if (this.activeStreamerRawHandler) {
      try { this.streamerClient.off('raw', this.activeStreamerRawHandler); } catch {}
    }
    this.activeStreamerRawHandler = handler;
    this.streamerClient.on('raw', handler);

    const waitForStream = (ms = 15000) =>
      Promise.race([
        streamPromise,
        sleep(ms).then(() => {
          throw new Error('Timeout chờ STREAM_CREATE / STREAM_SERVER_UPDATE từ Discord');
        }),
      ]);
    this._waitForStreamerStream = waitForStream;

    return {
      waitForVoice: (ms = 15000) =>
        Promise.race([
          voicePromise,
          sleep(ms).then(() => {
            throw new Error('Timeout chờ VOICE_STATE_UPDATE / VOICE_SERVER_UPDATE từ Discord');
          }),
        ]),
      waitForStream,
      resetStreamWaiter,
    };
  }

  _updateWatchersFromList(viewerIds = []) {
    const activeSet = new Set(viewerIds.map(String));
    this.watcherListKnown = true;
    this.activeWatcherIds = activeSet;
    if (activeSet.size > 0) {
      this.streamRtc?.addConnectedClients(Array.from(activeSet));
      this.viewerStreamRtc?.addConnectedClients(Array.from(activeSet));
      this._triggerImmediateKeyframe();
    }
    const viewerId = this.viewerUserId || this.viewerClient?.user?.id;
    for (const [uid, info] of this.spectators.entries()) {
      if (!info.isMainStreamer) {
        const keepBotWatching = info.isViewerAccount && this.status.viewerState === 'watching' && this.spectators.has(uid);
        info.watching = activeSet.has(uid) || keepBotWatching;
        info.isWatching = info.watching;
      }
    }
    for (const vid of activeSet) {
      const cachedUser = this.streamerClient?.users?.cache?.get(vid) || null;
      const isMain = Boolean(this.streamerClient?.user && vid === this.streamerClient.user.id);
      const isViewerAcc = Boolean(viewerId && vid === viewerId);
      this._upsertSpectator(vid, cachedUser, {
        isMainStreamer: isMain,
        isViewerAccount: isViewerAcc,
        watching: true,
      });
    }
    const viewerCount = this._getCurrentViewerCount();
    if (viewerCount >= 1 && !this._viewerScienceNotified && this.streamerAnalyticsToken && this.isRunning) {
      this._viewerScienceNotified = true;
      this._sendStreamScience('heartbeat').catch(() => {});
    }
    this.emitStatus();
  }

  _startMediaLoops() {
    this._stopMediaLoops();
    const targetFps = this._resolveEffectiveFps();
    const intervalMs = Math.max(250, Math.floor(1000 / targetFps));

    this.mediaLoopTimer = setInterval(() => {
      if (!this.isRunning || !this.streamRtc || !this.streamRtc.ready) return;
      if (this.h264AccessUnits.length === 0) return;

      const frame = this.h264AccessUnits[this.frameCursor % this.h264AccessUnits.length];
      this.frameCursor = (this.frameCursor + 1) % this.h264AccessUnits.length;

      // DAVE guard inside sendH264AccessUnit drops if DAVE v>0 isn't canEncrypt yet
      this.streamRtc.sendH264AccessUnit(frame, targetFps);
    }, intervalMs);

    // Send periodic Opus silence keepalive every 3s on parent Voice RTC and Stream RTC
    this.opusLoopTimer = setInterval(() => {
      if (!this.isRunning) return;
      if (this.voiceRtc?.ready) this.voiceRtc.sendOpusFrame(OPUS_SILENCE_FRAME);
      if (this.streamRtc?.ready) this.streamRtc.sendOpusFrame(OPUS_SILENCE_FRAME);
      if (this.viewerVoiceRtc?.ready) this.viewerVoiceRtc.sendOpusFrame(OPUS_SILENCE_FRAME);
      this.emitStatus();
    }, 3000);
  }

  _stopMediaLoops() {
    if (this.mediaLoopTimer) {
      clearInterval(this.mediaLoopTimer);
      this.mediaLoopTimer = null;
    }
    if (this.opusLoopTimer) {
      clearInterval(this.opusLoopTimer);
      this.opusLoopTimer = null;
    }
    if (this.scienceHeartbeatTimer) {
      clearInterval(this.scienceHeartbeatTimer);
      this.scienceHeartbeatTimer = null;
    }
    if (this.checkpointTimer) {
      clearTimeout(this.checkpointTimer);
      this.checkpointTimer = null;
    }
    this.nextCheckpointAt = null;
  }

  _cleanupViewerConnections({ destroyClient = false } = {}) {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }

    const oldStreamRtc = this.viewerStreamRtc;
    const oldVoiceRtc = this.viewerVoiceRtc;
    this.viewerStreamRtc = null;
    this.viewerVoiceRtc = null;

    if (oldStreamRtc) {
      try { oldStreamRtc.destroy(); } catch {}
    }
    if (oldVoiceRtc) {
      try { oldVoiceRtc.destroy(); } catch {}
    }

    if (this.viewerClient) {
      if (this.activeViewerRawHandler) {
        try { this.viewerClient.off('raw', this.activeViewerRawHandler); } catch {}
        this.activeViewerRawHandler = null;
      }

      if (destroyClient) {
        try {
          if (this.streamKey && this.viewerClient.ws?.status === 0) {
            this.viewerClient.ws.broadcast({ op: 19, d: { stream_key: this.streamKey } });
          }
          if (this.guildId && this.viewerClient.ws?.status === 0) {
            this.viewerClient.ws.broadcast({
              op: 4,
              d: { guild_id: this.guildId, channel_id: null, self_mute: false, self_deaf: false },
            });
          }
          this.viewerClient.removeAllListeners();
          this.viewerClient.destroy();
        } catch {}
        this.viewerClient = null;
      }
    }
  }

  _attachViewerClientLifecycle(client) {
    if (!client) return;
    let bootCompleted = true;

    client.on('error', (err) => {
      this.log(`Viewer Gateway Client error: ${err?.message || err}`, 'warn');
    });
    client.on('shardError', (err) => {
      this.log(`Viewer Gateway Shard error: ${err?.message || err}`, 'warn');
    });

    client.on('ready', () => {
      if (!bootCompleted || !this.isRunning || this.viewerClient !== client) return;
      this.log('⚠️ Viewer Gateway vừa mở phiên mới (re-identify) -> tự động vào lại phòng thoại & xem stream...', 'warn');
      this._scheduleViewerRecovery('viewer_gateway_reidentified', 1000);
    });

    client.on('shardResume', () => {
      if (!this.isRunning || this.viewerClient !== client || !this.guildId || !this.channelId) return;
      try {
        this.log('🔄 Viewer Gateway vừa Resume -> tái xác nhận hiện diện kênh thoại & STREAM_WATCH...');
        client.ws.broadcast({
          op: 4,
          d: { guild_id: this.guildId, channel_id: this.channelId, self_mute: true, self_deaf: false, self_video: false },
        });
        if (this.streamKey) {
          client.ws.broadcast({ op: 20, d: { stream_key: this.streamKey } });
          client.ws.broadcast({ op: 21, d: { stream_key: this.streamKey } });
        }
      } catch {}
    });

    client.on('invalidated', () => {
      if (!this.isRunning || this.viewerClient !== client) return;
      this.log('⚠️ Viewer Gateway invalidated -> đăng nhập lại nick phụ...', 'warn');
      this._scheduleViewerRecovery('viewer_gateway_invalidated', 2000, { forceRelogin: true });
    });

    client.on('shardDisconnect', (event) => {
      if (!this.isRunning || this.viewerClient !== client) return;
      if (event && event.code === 1000) return;
      this.log(`⚠️ Viewer Gateway mất kết nối (code=${event?.code || 'unknown'}) -> chờ phục hồi...`, 'warn');
      this._scheduleViewerRecovery(`viewer_gw_disconnect_${event?.code || 'unknown'}`, 3500);
    });
  }

  async _joinViewerVoiceAndStream({ resetVoiceFirst = false } = {}) {
    if (!this.isRunning || !this.viewerClient?.user) {
      throw new Error('Viewer client chưa sẵn sàng');
    }

    const viewerUser = this.viewerClient.user;
    const streamerId = this.streamerClient?.user?.id;
    const client = this.viewerClient;

    this._cleanupViewerConnections({ destroyClient: false });

    if (resetVoiceFirst) {
      try {
        client.ws.broadcast({
          op: 4,
          d: { guild_id: this.guildId, channel_id: null, self_mute: true, self_deaf: false, self_video: false },
        });
        await sleep(600);
      } catch {}
    }

    let resolveViewerVoice;
    let resolveViewerStream;
    let vvDone = false;
    let vsDone = false;
    const viewerVoicePromise = new Promise((r) => { resolveViewerVoice = r; });
    let viewerStreamPromise = new Promise((r) => { resolveViewerStream = r; });

    this.viewerSessionId = null;
    this.viewerVoiceServer = null;
    this.viewerStreamCreate = null;
    this.viewerStreamServer = null;

    this._resetViewerStreamWaiter = () => {
      this.viewerStreamCreate = null;
      this.viewerStreamServer = null;
      vsDone = false;
      viewerStreamPromise = new Promise((r) => { resolveViewerStream = r; });
    };
    this._waitForViewerStream = (ms = 15000) =>
      Promise.race([
        viewerStreamPromise,
        sleep(ms).then(() => { throw new Error('Viewer timeout chờ STREAM_SERVER_UPDATE'); }),
      ]);

    const viewerShardSessionId = client.ws?.shards?.first()?.sessionId || null;

    this.activeViewerRawHandler = (packet) => {
      if (!packet?.t || !packet?.d) return;
      if (this.viewerClient !== client || !this.isRunning) return;
      const d = packet.d;

      if (packet.t === 'VOICE_STATE_UPDATE' && d.guild_id === this.guildId && d.user_id === viewerUser.id) {
        const sameShard = !viewerShardSessionId || !d.session_id || d.session_id === viewerShardSessionId;
        if (!vvDone) {
          if (d.channel_id === this.channelId && d.session_id && sameShard) {
            this.viewerSessionId = d.session_id;
            if (this.viewerVoiceServer) {
              vvDone = true;
              resolveViewerVoice({ sessionId: this.viewerSessionId, voiceServer: this.viewerVoiceServer });
            }
          }
        } else if (!d.channel_id || d.channel_id !== this.channelId) {
          this.log(`⚠️ [Viewer GW] Phát hiện VOICE_STATE_UPDATE rời phòng (ch=${d.channel_id || 'null'}) -> đang tự động vào lại!`, 'warn');
          this.spectators.delete(viewerUser.id);
          this.activeWatcherIds.delete(viewerUser.id);
          this.status.viewerState = 'reconnecting';
          this.status.viewerRtcConnected = false;
          this.status.viewerVoiceRtcConnected = false;
          this.emitStatus();
          this._scheduleViewerRecovery('viewer_gw_voice_left', 1200);
        }
      } else if (packet.t === 'VOICE_SERVER_UPDATE' && d.guild_id === this.guildId) {
        if (d.endpoint && d.token) {
          const endpointChanged = Boolean(
            vvDone &&
            this.viewerVoiceServer &&
            (this.viewerVoiceServer.endpoint !== d.endpoint || this.viewerVoiceServer.token !== d.token)
          );
          this.viewerVoiceServer = { endpoint: d.endpoint, token: d.token };
          if (!vvDone && this.viewerSessionId) {
            vvDone = true;
            resolveViewerVoice({ sessionId: this.viewerSessionId, voiceServer: this.viewerVoiceServer });
          } else if (endpointChanged) {
            this.log(`🔄 Viewer Voice Server chuyển vùng (${d.endpoint}) -> tái kết nối VOICE-VIEWER...`, 'warn');
            this._scheduleViewerRecovery('viewer_voice_server_migrated', 1000);
          }
        }
      } else if (packet.t === 'STREAM_CREATE' && d.stream_key === this.streamKey) {
        this.viewerStreamCreate = d;
        if (!vsDone && this.viewerStreamServer) {
          vsDone = true;
          resolveViewerStream({ streamCreate: this.viewerStreamCreate, streamServer: this.viewerStreamServer });
        }
      } else if (packet.t === 'STREAM_SERVER_UPDATE' && d.stream_key === this.streamKey && d.endpoint && d.token) {
        this.viewerStreamServer = d;
        if (!vsDone && this.viewerStreamCreate) {
          vsDone = true;
          resolveViewerStream({ streamCreate: this.viewerStreamCreate, streamServer: this.viewerStreamServer });
        }
      } else if (packet.t === 'STREAM_DELETE' && d.stream_key === this.streamKey) {
        this.activeWatcherIds.delete(viewerUser.id);
        if (this.streamerCheckpointInFlight) {
          this.log('🔄 [Viewer GW] Chốt phiên 2h -> tạm dừng xem để đợi kênh phát mới...');
          return;
        }
        this.log(`⚠️ [Viewer GW] Nhận STREAM_DELETE (${d.reason || 'unknown'}) -> sẽ tự động xem lại stream...`, 'warn');
        this.status.viewerState = 'reconnecting';
        this.emitStatus();
        this._scheduleViewerRecovery(`viewer_gw_stream_deleted_${d.reason || 'unknown'}`, 1800);
      }
    };
    client.on('raw', this.activeViewerRawHandler);

    // 1. Viewer joins Voice Channel (op 4)
    client.ws.broadcast({
      op: 4,
      d: {
        guild_id: this.guildId,
        channel_id: this.channelId,
        self_mute: true,
        self_deaf: false,
        self_video: false,
      },
    });

    const { sessionId: vSessionId, voiceServer: vVoiceSrv } = await Promise.race([
      viewerVoicePromise,
      sleep(15000).then(() => { throw new Error('Viewer timeout chờ VOICE_SERVER_UPDATE'); }),
    ]);

    if (!this.isRunning) return;

    // 2. Connect Viewer's Parent Voice RTC (AEAD + DAVE)
    const voiceRtc = new DaveVoiceConnection({
      kind: 'voice',
      label: 'VOICE-VIEWER',
      userId: viewerUser.id,
      serverId: this.guildId,
      channelId: this.channelId,
      daveGroupId: this.channelId,
      sessionId: vSessionId,
      token: vVoiceSrv.token,
      endpoint: vVoiceSrv.endpoint,
      enableVideo: false,
      isViewer: true,
      knownPeerIds: streamerId ? [streamerId] : [],
      logger: (msg) => this.log(msg),
    });
    this.viewerVoiceRtc = voiceRtc;
    voiceRtc.on('close', ({ code, reason }) => {
      if (this.viewerVoiceRtc !== voiceRtc || !this.isRunning) return;
      this.log(`⚠️ VOICE-VIEWER RTC đóng (code=${code} ${reason}) -> tự động kết nối lại nick phụ!`, 'warn');
      this.status.viewerVoiceRtcConnected = false;
      this.status.viewerState = 'reconnecting';
      this.emitStatus();
      this._scheduleViewerRecovery(`voice_viewer_close_${code}`, 2000);
    });
    await voiceRtc.connect(15000);

    if (!this.isRunning) return;

    await this._connectViewerStreamOnly();
  }

  async _connectViewerStreamOnly() {
    if (!this.isRunning || !this.viewerClient?.user || !this.streamKey) return;
    const client = this.viewerClient;
    const viewerUser = client.user;
    const streamerId = this.streamerClient?.user?.id;
    const vSessionId = this.viewerSessionId;

    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
    if (this.viewerStreamRtc) {
      const oldStream = this.viewerStreamRtc;
      this.viewerStreamRtc = null;
      try { oldStream.destroy(); } catch {}
    }
    if (typeof this._resetViewerStreamWaiter === 'function') {
      this._resetViewerStreamWaiter();
    }

    // 3. Viewer watches Go Live Stream (op 20 STREAM_WATCH + op 21 STREAM_PING)
    client.ws.broadcast({
      op: 20,
      d: { stream_key: this.streamKey },
    });

    const { streamCreate: vsc, streamServer: vss } = await this._waitForViewerStream(15000);

    if (!this.isRunning) return;

    const vRtcServerId = String(vsc.rtc_server_id || this.guildId);
    const vStreamDaveGroupId = vsc.rtc_server_id
      ? (BigInt(vsc.rtc_server_id) - 1n).toString()
      : (vsc.rtc_channel_id || this.channelId);

    // 4. Connect Viewer's Stream RTC (AEAD + DAVE MLS subscriber)
    const streamRtc = new DaveVoiceConnection({
      kind: 'stream',
      label: 'STREAM-VIEWER',
      userId: viewerUser.id,
      serverId: vRtcServerId,
      channelId: vsc.rtc_channel_id || this.channelId,
      daveGroupId: vStreamDaveGroupId,
      sessionId: vSessionId,
      token: vss.token,
      endpoint: vss.endpoint,
      enableVideo: true,
      isViewer: true,
      knownPeerIds: streamerId ? [streamerId] : [],
      logger: (msg) => this.log(msg),
    });
    this.viewerStreamRtc = streamRtc;
    streamRtc.on('daveReady', () => this.emitStatus());
    streamRtc.on('firstVideoPacket', () => this.emitStatus());
    streamRtc.on('close', ({ code, reason }) => {
      if (this.viewerStreamRtc !== streamRtc || !this.isRunning || this.streamerCheckpointInFlight) return;
      this.log(`⚠️ STREAM-VIEWER RTC đóng (code=${code} ${reason}) -> tự động xem lại stream!`, 'warn');
      this.status.viewerRtcConnected = false;
      this.status.viewerState = 'reconnecting';
      this.emitStatus();
      this._scheduleViewerRecovery(`stream_viewer_close_${code}`, 2000);
    });
    await streamRtc.connect(15000);

    // Ask Discord SFU for video stream immediately and trigger a fresh IDR keyframe from Streamer
    streamRtc.sendMediaSinkWants({ any: 100 });
    this._triggerImmediateKeyframe(true);
    setTimeout(() => this._triggerImmediateKeyframe(true), 2000);

    client.ws.broadcast({ op: 21, d: { stream_key: this.streamKey } });
    this.pingInterval = setInterval(() => {
      if (this.viewerClient && this.streamKey && this.isRunning && this.viewerClient.ws?.status === 0) {
        try {
          this.viewerClient.ws.broadcast({ op: 21, d: { stream_key: this.streamKey } });
        } catch {}
      }
    }, 15000);

    this.viewerMissingTicks = 0;
    this.viewerRtcUnhealthyTicks = 0;
    this.viewerNotWatchingTicks = 0;
    this.viewerReconnectAttempts = 0;
    this._upsertSpectator(viewerUser.id, viewerUser, {
      isMainStreamer: false,
      isViewerAccount: true,
      watching: true,
    });

    this.status.viewerState = 'watching';
    const viewerCount = this._getCurrentViewerCount();
    if (viewerCount >= 1 && !this._viewerScienceNotified && this.streamerAnalyticsToken && this.isRunning) {
      this._viewerScienceNotified = true;
      this._sendStreamScience('heartbeat').catch(() => {});
    }
    this.emitStatus();
    this.log(`✅ Viewer AEAD+DAVE đã kết nối Stream thành công (${viewerUser.tag})!`);
  }

  async initViewer(viewerToken, { isRecovery = false } = {}) {
    if (!viewerToken) return;
    this.viewerToken = String(viewerToken).trim();
    this.viewerPermanentError = false;

    try {
      this.status.viewerState = isRecovery ? 'reconnecting' : 'connecting';
      this.emitStatus();

      this._cleanupViewerConnections({ destroyClient: true });

      const client = new Client({ checkUpdate: false });
      this.viewerClient = client;

      const viewerReady = new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('Viewer login timeout')), 15000);
        client.once('ready', () => {
          clearTimeout(t);
          resolve();
        });
      });

      client.on('error', (err) => this.log(`Viewer Gateway Client error: ${err?.message || err}`, 'warn'));
      client.on('shardError', (err) => this.log(`Viewer Gateway Shard error: ${err?.message || err}`, 'warn'));

      this.log(`${isRecovery ? '🔄 Đang đăng nhập lại' : 'Đang đăng nhập'} Discord Gateway cho Khán giả (Viewer AEAD+DAVE)...`);
      await client.login(this.viewerToken);
      await viewerReady;

      if (!this.isRunning || this.viewerClient !== client) {
        try { client.destroy(); } catch {}
        return;
      }

      const viewerUser = client.user;
      const streamerId = this.streamerClient?.user?.id;
      if (streamerId && viewerUser.id === streamerId) {
        const permErr = new Error('Token Khán giả trùng với Token Streamer chính! Cần dùng nick phụ khác để xem.');
        permErr.permanent = true;
        throw permErr;
      }

      this.viewerUserId = String(viewerUser.id);
      this.viewerUsername = viewerUser.tag || viewerUser.username;
      this.log(`Viewer đăng nhập: ${viewerUser.tag} (${viewerUser.id})`);
      this._attachViewerClientLifecycle(client);

      this._upsertSpectator(viewerUser.id, viewerUser, {
        isMainStreamer: false,
        isViewerAccount: true,
        watching: false,
      });

      await this._joinViewerVoiceAndStream({ resetVoiceFirst: false });
    } catch (error) {
      const msg = String(error?.message || error || 'Unknown viewer error');
      const isPermanent = Boolean(error?.permanent) || /Incorrect login details|invalid token|401/i.test(msg);
      if (isPermanent) {
        this.viewerPermanentError = true;
        this.status.viewerState = 'error';
        this.status.lastError = `Viewer lỗi: ${msg}`;
        this.log(`❌ Lỗi Viewer (cấu hình/token): ${msg}`, 'error');
        this.emitStatus();
      } else {
        this.status.viewerState = 'reconnecting';
        this.log(`❌ Lỗi Viewer AEAD+DAVE (${msg}) -> sẽ tự động thử lại...`, 'error');
        this.emitStatus();
        if (!isRecovery && this.isRunning && this.viewerToken) {
          this._scheduleViewerRecovery('init_viewer_failed', 5000, { forceRelogin: true });
        }
      }
      if (isRecovery) throw error;
    }
  }

  _scheduleViewerRecovery(reason = 'unknown', delayMs = 2000, { forceRelogin = false } = {}) {
    if (!this.isRunning || !this.viewerToken || this.viewerPermanentError) return;
    if (this.viewerReconnectInFlight || this.viewerReconnectTimer) return;

    const nextAttempt = this.viewerReconnectAttempts + 1;
    const backoffMs =
      nextAttempt <= 1
        ? Math.max(200, delayMs)
        : Math.min(60000, 3000 * Math.pow(2, Math.min(4, nextAttempt - 2)));

    this.viewerReconnectTimer = setTimeout(() => {
      this.viewerReconnectTimer = null;
      this._recoverViewer(reason, { forceRelogin }).catch(() => {});
    }, backoffMs);
  }

  async _recoverViewer(reason = 'unknown', { forceRelogin = false } = {}) {
    if (!this.isRunning || !this.viewerToken || this.viewerPermanentError || this.viewerReconnectInFlight) return;
    this.viewerReconnectInFlight = true;
    this.viewerReconnectAttempts += 1;

    try {
      this.status.viewerState = 'reconnecting';
      this.emitStatus();
      this.log(`🔄 Đang tự động đưa nick phụ vào lại phòng (#${this.viewerReconnectAttempts}, lý do: ${reason})...`, 'warn');

      if (this.viewerReconnectAttempts >= 3 && this.webhookService) {
        this.webhookService.notify({
          eventType: 'streamAlert',
          dedupeKey: `stream_viewer_alert:${this.channelId}`,
          cooldownMs: 900000,
          title: '📺 CẢNH BÁO NICK PHỤ STREAM MẤT KẾT NỐI',
          description: `Nick phụ (@${this.viewerUsername || 'khán giả'}) đang thử tự động kết nối lại phòng **${this.channelName || this.channelId}** lần thứ **#${this.viewerReconnectAttempts}**.`,
          color: 0xffae00,
          fields: [
            { name: 'Lý do gần nhất', value: String(reason), inline: true },
            { name: 'Kênh thoại', value: String(this.channelName || this.channelId), inline: true },
          ],
        }).catch(() => {});
      }

      const canReuseClient =
        !forceRelogin &&
        this.viewerReconnectAttempts % 3 !== 0 &&
        this.viewerClient?.user &&
        this.viewerClient.ws?.status === 0;

      if (canReuseClient) {
        await this._joinViewerVoiceAndStream({ resetVoiceFirst: true });
      } else {
        await this.initViewer(this.viewerToken, { isRecovery: true });
      }
    } catch (err) {
      this.log(`⚠️ Kết nối lại nick phụ #${this.viewerReconnectAttempts} thất bại (${err.message}) -> thử lại sau...`, 'warn');
      this.viewerReconnectInFlight = false;
      this._scheduleViewerRecovery('retry_after_failure', 5000, { forceRelogin: true });
      return;
    }

    this.viewerReconnectInFlight = false;
  }

  async refreshSpectators(logMembers = false) {
    if (!this.streamerClient || !this.guildId || !this.channelId || !this.isRunning) return;
    try {
      const guild = this.streamerClient.guilds.cache.get(this.guildId);
      if (!guild) return;

      const voiceStates = guild.voiceStates.cache.filter((vs) => vs.channelId === this.channelId);
      const streamerId = this.streamerClient.user?.id;
      const viewerId = this.viewerUserId || this.viewerClient?.user?.id;
      const activeIds = new Set();

      for (const [uid, vs] of voiceStates) {
        activeIds.add(uid);
        let member = vs.member;
        if (!member) {
          try { member = await guild.members.fetch(uid); } catch {}
        }
        const existing = this.spectators.get(uid);
        const isViewerAcc = uid === viewerId;
        const keepWatching = existing
          ? Boolean(existing.watching || (isViewerAcc && this.status.viewerState === 'watching'))
          : uid === streamerId || (isViewerAcc && this.status.viewerState === 'watching');
        this._upsertSpectator(uid, member?.user || null, {
          isMainStreamer: uid === streamerId,
          isViewerAccount: isViewerAcc,
          watching: keepWatching,
        });
      }

      // Truthful room membership: never keep phantom spectators who are not in the voice channel
      for (const uid of Array.from(this.spectators.keys())) {
        if (!activeIds.has(uid) && uid !== streamerId) {
          this.spectators.delete(uid);
        }
      }

      this._auditConnectionHealth(activeIds, streamerId);

      if (logMembers) {
        this.log(`Phòng thoại đang có ${this.spectators.size} thành viên.`);
      }
      this.emitStatus();
    } catch {}
  }

  _auditConnectionHealth(activeIds, streamerId) {
    if (!this.isRunning || this.streamerCheckpointInFlight) return;

    // 1. Audit Streamer room membership
    if (streamerId && this.streamerToken && !this.streamerReconnectInFlight && !this.streamerReconnectTimer) {
      if (!activeIds.has(streamerId) || !this.voiceRtc?.ready || !this.streamRtc?.ready) {
        this.streamerMissingTicks = (this.streamerMissingTicks || 0) + 1;
        if (this.streamerMissingTicks >= 3 && this.status.streamerState !== 'connecting') {
          this.streamerMissingTicks = 0;
          this.log('⚠️ Watchdog: Streamer mất trạng thái phòng thoại hoặc RTC -> đang phục hồi Streamer...', 'warn');
          this._scheduleStreamerRecovery('watchdog_streamer_unhealthy', 500);
        }
      } else {
        this.streamerMissingTicks = 0;
      }
    }

    // 2. Audit Viewer 24/7 room membership + RTC + Go Live watcher registration
    if (!this.viewerToken || this.viewerPermanentError || this.viewerReconnectInFlight || this.viewerReconnectTimer) {
      return;
    }

    const viewerId = this.viewerUserId || this.viewerClient?.user?.id;
    if (!this.viewerClient || !viewerId) {
      if (this.status.viewerState !== 'connecting') {
        this._scheduleViewerRecovery('watchdog_no_viewer_client', 2000, { forceRelogin: true });
      }
      return;
    }

    if (!activeIds.has(viewerId)) {
      this.viewerMissingTicks += 1;
      if (this.viewerMissingTicks >= 2 && this.status.viewerState !== 'connecting') {
        this.viewerMissingTicks = 0;
        this.status.viewerState = 'reconnecting';
        this.log(`⚠️ Watchdog: Không thấy nick phụ (@${this.viewerUsername || viewerId}) trong phòng thoại sau 20s -> tự động vào lại!`, 'warn');
        this._scheduleViewerRecovery('watchdog_absent_from_voice', 200);
      }
      return;
    }

    this.viewerMissingTicks = 0;

    if (!this.viewerVoiceRtc?.ready || !this.viewerStreamRtc?.ready || this.status.viewerState !== 'watching') {
      this.viewerRtcUnhealthyTicks += 1;
      if (this.viewerRtcUnhealthyTicks >= 2 && this.status.viewerState !== 'connecting') {
        this.viewerRtcUnhealthyTicks = 0;
        this.log('⚠️ Watchdog: Nick phụ ở phòng nhưng RTC chưa sẵn sàng -> tái thiết lập AEAD+DAVE...', 'warn');
        this._scheduleViewerRecovery('watchdog_rtc_unhealthy', 200);
      }
      return;
    }

    this.viewerRtcUnhealthyTicks = 0;

    if (this.watcherListKnown && this.streamKey && !this.activeWatcherIds.has(viewerId)) {
      this.viewerNotWatchingTicks += 1;
      if (this.viewerNotWatchingTicks === 2) {
        this.log('⚠️ Watchdog: Discord chưa ghi nhận nick phụ trong danh sách xem -> gửi lại STREAM_WATCH (op 20)...', 'warn');
        try {
          this.viewerClient.ws.broadcast({ op: 20, d: { stream_key: this.streamKey } });
          this.viewerClient.ws.broadcast({ op: 21, d: { stream_key: this.streamKey } });
          this.viewerStreamRtc?.sendMediaSinkWants({ any: 100 });
          this._triggerImmediateKeyframe();
        } catch {}
      } else if (this.viewerNotWatchingTicks >= 4) {
        this.viewerNotWatchingTicks = 0;
        this.log('⚠️ Watchdog: Nick phụ vẫn chưa được tính xem stream -> kết nối lại Viewer RTC!', 'warn');
        this._scheduleViewerRecovery('watchdog_not_in_watcher_list', 200);
      }
    } else {
      this.viewerNotWatchingTicks = 0;
    }
  }

  toggleSpectatorWatching(userId) {
    const entry = this.spectators.get(String(userId));
    if (!entry) return { success: false, message: 'Không tìm thấy user trong phòng.' };

    if (entry.isViewerAccount && this.viewerClient && this.streamKey) {
      if (entry.watching) {
        if (this.viewerStreamRtc) {
          try { this.viewerStreamRtc.destroy(); } catch {}
          this.viewerStreamRtc = null;
        }
        this.viewerClient.ws.broadcast({ op: 19, d: { stream_key: this.streamKey } });
        entry.watching = false;
        entry.isWatching = false;
        this.status.viewerState = 'connected';
      } else {
        this.viewerClient.ws.broadcast({ op: 20, d: { stream_key: this.streamKey } });
        this.viewerClient.ws.broadcast({ op: 21, d: { stream_key: this.streamKey } });
        entry.watching = true;
        entry.isWatching = true;
        this.status.viewerState = 'watching';
      }
      this.emitStatus();
      return { success: true, isWatching: entry.watching, entry };
    }

    entry.watching = !entry.watching;
    entry.isWatching = entry.watching;
    this.emitStatus();
    return { success: true, isWatching: entry.watching, entry };
  }

  ensureViewerSpectating() {
    if (!this.isRunning || !this.streamKey) {
      return { success: false, message: 'Stream chưa bật.' };
    }
    if (!this.viewerToken && !this.viewerClient) {
      return { success: false, message: 'Không có tài khoản Khán giả được cấu hình.' };
    }

    const viewerId = this.viewerUserId || this.viewerClient?.user?.id;
    const isInRoom = Boolean(viewerId && this.spectators.has(viewerId));
    const isHealthy = Boolean(
      this.viewerClient?.ws?.status === 0 &&
      this.viewerVoiceRtc?.ready &&
      this.viewerStreamRtc?.ready &&
      isInRoom
    );

    if (!isHealthy && this.viewerToken) {
      this._scheduleViewerRecovery('manual_ensure_spectating', 50);
      return {
        success: true,
        reconnecting: true,
        message: 'Nick phụ đang không ổn định/rời phòng -> đã kích hoạt tự động đưa nick phụ vào lại!',
      };
    }

    try {
      this.viewerClient.ws.broadcast({ op: 20, d: { stream_key: this.streamKey } });
      this.viewerClient.ws.broadcast({ op: 21, d: { stream_key: this.streamKey } });
      this.viewerStreamRtc?.sendMediaSinkWants({ any: 100 });
      this._triggerImmediateKeyframe(true);
      if (viewerId && this.spectators.has(viewerId)) {
        this.spectators.get(viewerId).watching = true;
      }
      this.status.viewerState = 'watching';
      this.emitStatus();
      return { success: true, message: 'Đã gửi lại STREAM_WATCH + STREAM_PING + MediaSinkWants.' };
    } catch (e) {
      return { success: false, message: e.message };
    }
  }

  updateStreamPresence(gameTitle, gameId) {
    if (gameTitle) this.gameTitle = gameTitle;
    if (gameId) this.gameId = gameId;
    this.status.gameTitle = this.gameTitle;

    if (!this.streamerClient?.user || !this.isRunning) {
      return { success: false, message: 'Streamer chưa online.' };
    }

    const title = this.gameTitle || 'VALORANT';
    const isTwitchPresence = title.toLowerCase().includes('twitch');
    const presence = {
      status: 'online',
      activities: [
        {
          name: title,
          type: isTwitchPresence ? 'STREAMING' : 'PLAYING',
          url: isTwitchPresence ? 'https://twitch.tv/discord' : undefined,
          details: isTwitchPresence ? `Đang phát trực tiếp ${title}` : undefined,
          state: isTwitchPresence ? 'Voice AEAD + DAVE E2EE' : undefined,
          application_id: this.gameId || '700136079562375258',
          timestamps: { start: this.startTime || Date.now() },
        },
      ],
    };

    try {
      this.streamerClient.user.setPresence(presence);
      this.emitStatus();
      return { success: true, gameTitle: title };
    } catch (err) {
      return { success: false, message: err.message };
    }
  }

  stopStream() {
    if (this.streamerToken && this.streamerAnalyticsToken && this.streamKey) {
      const snapshot = {
        token: this.streamerToken,
        analyticsToken: this.streamerAnalyticsToken,
        ctx: this._buildStreamScienceContext({ exitReason: 'user_closed' }),
      };
      this._sendStreamScience('ended', { snapshot, exitReason: 'user_closed' }).catch(() => {});
    }

    this.isRunning = false;
    this._stopMediaLoops();

    if (this.viewerReconnectTimer) {
      clearTimeout(this.viewerReconnectTimer);
      this.viewerReconnectTimer = null;
    }
    if (this.streamerReconnectTimer) {
      clearTimeout(this.streamerReconnectTimer);
      this.streamerReconnectTimer = null;
    }
    this.viewerReconnectInFlight = false;
    this.streamerReconnectInFlight = false;
    this.viewerReconnectAttempts = 0;
    this.streamerReconnectAttempts = 0;
    this.viewerMissingTicks = 0;
    this.viewerRtcUnhealthyTicks = 0;
    this.viewerNotWatchingTicks = 0;
    this.streamerMissingTicks = 0;
    this.viewerPermanentError = false;
    this.watcherListKnown = false;
    this.activeWatcherIds.clear();

    if (this.spectatorRefreshInterval) {
      clearInterval(this.spectatorRefreshInterval);
      this.spectatorRefreshInterval = null;
    }

    this._cleanupViewerConnections({ destroyClient: true });

    for (const rtc of [this.streamRtc, this.voiceRtc]) {
      if (rtc) {
        try { rtc.destroy(); } catch {}
      }
    }
    this.streamRtc = null;
    this.voiceRtc = null;

    if (this.streamerClient) {
      try {
        if (this.activeStreamerRawHandler) {
          this.streamerClient.off('raw', this.activeStreamerRawHandler);
        }
        if (this.streamKey) {
          this.streamerClient.ws.broadcast({ op: 19, d: { stream_key: this.streamKey } });
        }
        if (this.guildId) {
          this.streamerClient.ws.broadcast({
            op: 4,
            d: { guild_id: this.guildId, channel_id: null, self_mute: false, self_deaf: false },
          });
        }
        if (this.streamerClient.user) {
          this.streamerClient.user.setPresence({ activities: [] });
        }
        this.streamerClient.removeAllListeners();
        this.streamerClient.destroy();
      } catch {}
      this.streamerClient = null;
    }
    this.activeStreamerRawHandler = null;

    this.streamerToken = null;
    this.streamerAnalyticsToken = null;
    this.analyticsEnabled = null;
    this.viewerToken = null;
    this.viewerUserId = null;
    this.viewerUsername = null;
    this.streamKey = null;
    this.startTime = null;
    this.streamSegmentStartTime = null;
    this.maxViewers = 0;
    this.scienceEventsSent = 0;
    this.lastScienceOk = null;
    this.streamPreviewUploaded = false;
    this._viewerScienceNotified = false;
    this.streamCheckpointsCount = 0;
    this.lastCheckpointAt = null;
    this.nextCheckpointAt = null;
    this.streamerCheckpointInFlight = false;
    this.profileStreamingBadge = null;
    this.badgeLastCheckedAt = null;
    this.spectators.clear();

    this.status = {
      ...this.status,
      running: false,
      streamerState: 'offline',
      viewerState: 'offline',
      streamKey: null,
      startTime: null,
      elapsedSeconds: 0,
      viewerUserId: null,
      viewerUsername: null,
      viewerReconnectAttempts: 0,
      rtcConnected: false,
      voiceRtcConnected: false,
      viewerVoiceRtcConnected: false,
      viewerRtcConnected: false,
      encryptionMode: null,
      daveProtocolVersion: null,
      daveReady: false,
      daveCanEncrypt: false,
      davePrivacyCode: null,
      viewerDaveReady: false,
      viewerDavePrivacyCode: null,
      daveStats: null,
      viewerDaveStats: null,
      rtcEndpoint: null,
      udpPacketsSent: 0,
      videoFramesSent: 0,
      scienceEventsSent: 0,
      lastScienceOk: null,
      analyticsEnabled: null,
      streamPreviewUploaded: false,
      maxViewers: 0,
      streamCheckpointsCount: 0,
      lastCheckpointAt: null,
      nextCheckpointAt: null,
      profileStreamingBadge: null,
      badgeLastCheckedAt: null,
    };

    this.emitStatus();
    this.log('Đã dừng toàn bộ Stream AEAD+DAVE và ngắt kết nối RTC sạch sẽ.');
    return { success: true };
  }
}

module.exports = StreamService;
