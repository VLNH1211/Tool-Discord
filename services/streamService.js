const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { Client } = require('discord.js-selfbot-v13');
const ffmpegPath = require('ffmpeg-static');
const {
  DaveVoiceConnection,
  SUPPORTED_ENCRYPTION_MODES,
  OPUS_SILENCE_FRAME,
  getMaxDaveProtocolVersion,
  splitAnnexBNalus,
} = require('./daveRtcClient');

const execFileAsync = promisify(execFile);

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

    this.voiceRtc = null;
    this.streamRtc = null;
    this.viewerVoiceRtc = null;
    this.viewerStreamRtc = null;

    this.activeStreamerRawHandler = null;
    this.activeViewerRawHandler = null;

    this.mediaLoopTimer = null;
    this.opusLoopTimer = null;
    this.pingInterval = null;
    this.spectatorRefreshInterval = null;

    this.streamKey = null;
    this.guildId = null;
    this.channelId = null;
    this.channelName = null;
    this.mode = 'aead_dave';
    this.gameTitle = 'VALORANT';
    this.gameId = '700136079562375258';
    this.fps = 15;
    this.resolution = '1280x720';
    this.startTime = null;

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
      streamerState: 'offline', // 'offline' | 'connecting' | 'streaming' | 'error'
      viewerState: 'offline',   // 'offline' | 'connecting' | 'watching' | 'error'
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
      // Real AEAD + DAVE protocol metrics
      protocolSummary: `Voice v8 • AEAD (${SUPPORTED_ENCRYPTION_MODES[0] || 'none'}) • DAVE v${getMaxDaveProtocolVersion()}`,
      rtcConnected: false,
      voiceRtcConnected: false,
      viewerRtcConnected: false,
      encryptionMode: null,
      daveProtocolVersion: null,
      daveReady: false,
      daveCanEncrypt: false,
      davePrivacyCode: null,
      viewerDaveReady: false,
      viewerDavePrivacyCode: null,
      rtcEndpoint: null,
      udpPacketsSent: 0,
      videoFramesSent: 0,
    };

    this.onStatusChange = null;
    this.onLog = null;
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

    this.status.voiceRtcConnected = Boolean(voiceStat?.ready);
    this.status.rtcConnected = Boolean(streamStat?.ready);
    this.status.viewerRtcConnected = Boolean(viewerStat?.ready);
    this.status.encryptionMode = streamStat?.encryptionMode || voiceStat?.encryptionMode || null;
    this.status.daveProtocolVersion = streamStat?.daveProtocolVersion ?? voiceStat?.daveProtocolVersion ?? null;
    this.status.daveReady = Boolean(streamStat?.daveReady);
    this.status.daveCanEncrypt = Boolean(streamStat?.daveCanEncrypt);
    this.status.davePrivacyCode = streamStat?.davePrivacyCode || voiceStat?.davePrivacyCode || null;
    this.status.viewerDaveReady = Boolean(viewerStat?.daveReady);
    this.status.viewerDavePrivacyCode = viewerStat?.davePrivacyCode || null;
    this.status.rtcEndpoint = streamStat?.endpoint || voiceStat?.endpoint || null;
    this.status.udpPacketsSent =
      (streamStat?.udpPacketsSent || 0) +
      (voiceStat?.udpPacketsSent || 0) +
      (viewerStat?.udpPacketsSent || 0);
    this.status.videoFramesSent = streamStat?.videoFramesSent || 0;
    this.status.viewerVideoPacketsReceived = viewerStat?.videoPacketsReceived || 0;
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

  _triggerImmediateKeyframe() {
    this.frameCursor = 0;
    if (this.isRunning && this.streamRtc?.ready && this.h264AccessUnits.length > 0) {
      const targetFps = this.mode === 'aead_dave_keepalive' ? 2 : Math.max(5, Math.min(30, this.fps || 15));
      this.streamRtc.sendH264AccessUnit(this.h264AccessUnits[0], targetFps);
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
        isWatching: Boolean(s.watching || (s.isViewerAccount && this.status.viewerState === 'watching')),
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
   * Generates a lightweight cyclic H.264 Baseline Annex-B asset ONCE (no permanent FFmpeg CPU loop)
   * and splits it into complete Access Units ready for DAVE + AEAD RTP transmission.
   */
  async ensureIdleH264AccessUnits(fps = 15) {
    const assetDir = path.join(__dirname, '../assets');
    if (!fs.existsSync(assetDir)) fs.mkdirSync(assetDir, { recursive: true });

    const h264Path = path.join(assetDir, 'stream_idle_baseline.h264');
    if (!fs.existsSync(h264Path) || fs.statSync(h264Path).size < 4096) {
      if (!ffmpegPath) {
        throw new Error('Không tìm thấy ffmpeg-static để tạo frame H.264 mẫu.');
      }
      const safeFps = Math.max(5, Math.min(30, fps));
      this.log('Đang biên dịch bitstream H.264 Baseline (zero B-frame, single-slice, IDR mỗi 0.33s) lần đầu...');
      await execFileAsync(ffmpegPath, [
        '-y',
        '-f', 'lavfi',
        '-i', `testsrc2=s=640x360:r=${safeFps}`,
        '-t', '2',
        '-c:v', 'libx264',
        '-profile:v', 'baseline',
        '-level', '3.1',
        '-bf', '0',
        '-slices', '1',
        '-preset', 'ultrafast',
        '-pix_fmt', 'yuv420p',
        '-g', '5',
        '-keyint_min', '5',
        '-x264-params', 'repeat-headers=1:aud=1:slices=1:scenecut=0',
        '-b:v', '180k',
        '-maxrate', '240k',
        '-bufsize', '240k',
        '-an',
        '-f', 'h264',
        h264Path,
      ]);
      this.log(`Đã tạo xong H.264 stream cache: ${h264Path} (${fs.statSync(h264Path).size} bytes)`);
    }

    const raw = fs.readFileSync(h264Path);
    const aus = this._groupH264BufferIntoAccessUnits(raw);
    if (aus.length === 0) {
      throw new Error('Không phân tích được frame H.264 Access Unit từ stream_idle_baseline.h264');
    }
    this.h264AccessUnits = aus;
    this.frameCursor = 0;
    this.log(`Đã nạp ${aus.length} H.264 Access Units vào RAM (< ${Math.ceil(raw.length / 1024)} KB)`);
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
    resolution = '1280x720',
    fps = 15,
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
    this.channelId = cleanChannelId;
    this.guildId = cleanGuildId;
    this.channelName = `VC ${cleanChannelId}`;
    this.mode = mode || 'aead_dave';
    this.gameTitle = gameTitle || 'VALORANT';
    this.gameId = gameId || '700136079562375258';
    this.fps = Number(fps) || 15;
    this.resolution = resolution || '1280x720';
    this.startTime = Date.now();
    this.spectators.clear();

    this.status = {
      ...this.status,
      running: true,
      streamerState: 'connecting',
      viewerState: viewerToken ? 'connecting' : 'offline',
      channelId: cleanChannelId,
      guildId: cleanGuildId,
      channelName: this.channelName,
      mode: this.mode,
      gameTitle: this.gameTitle,
      startTime: this.startTime,
      lastError: null,
      rtcConnected: false,
      voiceRtcConnected: false,
      viewerRtcConnected: false,
      encryptionMode: null,
      daveProtocolVersion: null,
      daveReady: false,
      daveCanEncrypt: false,
      davePrivacyCode: null,
      viewerDaveReady: false,
      viewerDavePrivacyCode: null,
      rtcEndpoint: null,
      udpPacketsSent: 0,
      videoFramesSent: 0,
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

      this.log('Đang đăng nhập Discord Gateway cho Streamer...');
      await this.streamerClient.login(streamerToken);
      await streamerReady;

      const streamerUser = this.streamerClient.user;
      this.log(`Streamer đăng nhập: ${streamerUser.tag} (${streamerUser.id})`);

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

      // 2-4. Join Voice Channel + Parent Voice RTC (with clean 4006 session-reset retry once)
      const shardSessionId = this.streamerClient.ws?.shards?.first()?.sessionId || null;
      this.log(`Gateway Shard Session: ${shardSessionId ? shardSessionId.slice(0, 8) + '...' : 'unknown'}`);
      let signaling = null;

      for (let attempt = 1; attempt <= 2; attempt++) {
        if (attempt === 2) {
          this.log('⚠️ Voice WS trả về 4006 -> đang xả phiên thoại cũ (channel_id=null) và thử kết nối lại sạch sẽ...', 'warn');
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

        this.voiceRtc = new DaveVoiceConnection({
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
        this.voiceRtc.on('daveReady', () => this.emitStatus());
        this.voiceRtc.on('close', ({ code, reason }) => {
          this.log(`Parent Voice RTC ngắt kết nối (code=${code} ${reason})`, 'error');
          this.emitStatus();
        });

        try {
          await this.voiceRtc.connect(15000);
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

      // 5. Create Go Live Stream (op 18 STREAM_CREATE) -> wait for STREAM_CREATE + STREAM_SERVER_UPDATE
      this.log('Đang gửi STREAM_CREATE (Go Live RTC)...');
      this.streamerClient.ws.broadcast({
        op: 18,
        d: {
          type: 'guild',
          guild_id: this.guildId,
          channel_id: cleanChannelId,
          preferred_region: null,
        },
      });

      const { streamCreate, streamServer } = await signaling.waitForStream(15000);
      this.streamerStreamCreate = streamCreate;
      this.streamerStreamServer = streamServer;
      this.streamKey = streamCreate.stream_key || `guild:${this.guildId}:${cleanChannelId}:${streamerUser.id}`;
      this.status.streamKey = this.streamKey;

      this.streamerClient.ws.broadcast({
        op: 22,
        d: { stream_key: this.streamKey, paused: false },
      });

      // Current Discord Go Live stream RTC uses media-session ID = BigInt(rtc_server_id) - 1n for DAVE MLS group
      const rtcServerId = String(streamCreate.rtc_server_id || this.guildId);
      const streamDaveGroupId = streamCreate.rtc_server_id
        ? (BigInt(streamCreate.rtc_server_id) - 1n).toString()
        : (streamCreate.rtc_channel_id || cleanChannelId);

      // 6. Connect Stream RTC (Voice Gateway v8 + AEAD + DAVE MLS + H264 Video)
      this.streamRtc = new DaveVoiceConnection({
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
        logger: (msg) => this.log(msg),
      });
      this.streamRtc.on('daveReady', () => {
        this._triggerImmediateKeyframe();
        this.emitStatus();
      });
      this.streamRtc.on('sinkWants', () => this._triggerImmediateKeyframe());
      this.streamRtc.on('rtcpFeedback', () => this._triggerImmediateKeyframe());
      this.streamRtc.on('close', ({ code, reason }) => {
        this.log(`Stream Go Live RTC ngắt kết nối (code=${code} ${reason})`, 'error');
        this.status.streamerState = 'error';
        this.status.lastError = `Stream RTC đóng (${code} ${reason})`;
        this.emitStatus();
      });

      await this.streamRtc.connect(15000);

      // Match video attributes to the encoded 640x360 H.264 Baseline stream
      this.streamRtc.setVideoState(true, 640, 360, this.fps, 2500000);
      this.streamRtc.setSpeaking(2); // SOUNDSHARE flag for Go Live context
      this.voiceRtc.setSpeaking(0);

      // Start DAVE-encrypted H264 + Opus keepalive transport loop
      this._startMediaLoops();

      // Update game/streaming presence if requested
      this.updateStreamPresence(this.gameTitle, this.gameId);

      this.status.streamerState = 'streaming';
      this.emitStatus();
      this.log(
        `✅ Streamer Go Live AEAD+DAVE thành công! mode=${this.streamRtc.encryptionMode}, dave_v=${this.streamRtc.daveProtocolVersion}, streamKey=${this.streamKey}`
      );

      // Refresh spectator list from Guild voiceStates
      await this.refreshSpectators(true);
      this.spectatorRefreshInterval = setInterval(() => this.refreshSpectators(), 10000);

      // 7. Connect Viewer Account (full Voice v8 + Stream Watch v8 + AEAD + DAVE MLS)
      if (viewerToken && viewerToken !== streamerToken) {
        await this.initViewer(viewerToken);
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

  _attachStreamerRawListener(streamerUserId, shardSessionId = null) {
    let resolveVoice;
    let resolveStream;
    let voiceResolved = false;
    let streamResolved = false;

    const voicePromise = new Promise((resolve) => { resolveVoice = resolve; });
    const streamPromise = new Promise((resolve) => { resolveStream = resolve; });

    this.streamerSessionId = null;
    this.streamerVoiceServer = null;
    this.streamerStreamCreate = null;
    this.streamerStreamServer = null;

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
          if (d.channel_id === this.channelId) {
            const existing = this.spectators.get(d.user_id);
            const isViewerAcc = Boolean(this.viewerClient?.user && d.user_id === this.viewerClient.user.id);
            this._upsertSpectator(d.user_id, d.member?.user || null, {
              isMainStreamer: false,
              isViewerAccount: isViewerAcc,
              watching: existing?.watching || isViewerAcc,
            });
            this.voiceRtc?.addConnectedClients([d.user_id]);
            this.emitStatus();
          } else {
            this.spectators.delete(d.user_id);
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
          this.log(`Discord gửi STREAM_DELETE (reason=${d.reason || 'unknown'})`, 'error');
          if (d.unavailable) {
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

    return {
      waitForVoice: (ms = 15000) =>
        Promise.race([
          voicePromise,
          sleep(ms).then(() => {
            throw new Error('Timeout chờ VOICE_STATE_UPDATE / VOICE_SERVER_UPDATE từ Discord');
          }),
        ]),
      waitForStream: (ms = 15000) =>
        Promise.race([
          streamPromise,
          sleep(ms).then(() => {
            throw new Error('Timeout chờ STREAM_CREATE / STREAM_SERVER_UPDATE từ Discord');
          }),
        ]),
    };
  }

  _updateWatchersFromList(viewerIds = []) {
    const activeSet = new Set(viewerIds.map(String));
    if (activeSet.size > 0) {
      this.streamRtc?.addConnectedClients(Array.from(activeSet));
      this.viewerStreamRtc?.addConnectedClients(Array.from(activeSet));
      this._triggerImmediateKeyframe();
    }
    for (const [uid, info] of this.spectators.entries()) {
      if (!info.isMainStreamer) {
        const keepBotWatching = info.isViewerAccount && this.status.viewerState === 'watching';
        info.watching = activeSet.has(uid) || keepBotWatching;
        info.isWatching = info.watching;
      }
    }
    for (const vid of activeSet) {
      const cachedUser = this.streamerClient?.users?.cache?.get(vid) || null;
      const isMain = Boolean(this.streamerClient?.user && vid === this.streamerClient.user.id);
      const isViewerAcc = Boolean(this.viewerClient?.user && vid === this.viewerClient.user.id);
      this._upsertSpectator(vid, cachedUser, {
        isMainStreamer: isMain,
        isViewerAccount: isViewerAcc,
        watching: true,
      });
    }
    this.emitStatus();
  }

  _startMediaLoops() {
    this._stopMediaLoops();
    const targetFps = this.mode === 'aead_dave_keepalive' ? 2 : Math.max(5, Math.min(30, this.fps || 15));
    const intervalMs = Math.max(33, Math.floor(1000 / targetFps));

    this.mediaLoopTimer = setInterval(() => {
      if (!this.isRunning || !this.streamRtc || !this.streamRtc.ready) return;
      if (this.h264AccessUnits.length === 0) return;

      const frame = this.h264AccessUnits[this.frameCursor % this.h264AccessUnits.length];
      this.frameCursor = (this.frameCursor + 1) % this.h264AccessUnits.length;

      // DAVE guard inside sendH264AccessUnit drops if DAVE v>0 isn't canEncrypt yet
      this.streamRtc.sendH264AccessUnit(frame, targetFps);
    }, intervalMs);

    // Send periodic Opus silence keepalive on both parent Voice RTC and Stream RTC
    this.opusLoopTimer = setInterval(() => {
      if (!this.isRunning) return;
      if (this.voiceRtc?.ready) this.voiceRtc.sendOpusFrame(OPUS_SILENCE_FRAME);
      if (this.streamRtc?.ready) this.streamRtc.sendOpusFrame(OPUS_SILENCE_FRAME);
      if (this.viewerVoiceRtc?.ready) this.viewerVoiceRtc.sendOpusFrame(OPUS_SILENCE_FRAME);
      this.emitStatus();
    }, 2000);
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
  }

  async initViewer(viewerToken) {
    try {
      this.status.viewerState = 'connecting';
      this.emitStatus();

      this.viewerClient = new Client({ checkUpdate: false });
      const viewerReady = new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('Viewer login timeout')), 15000);
        this.viewerClient.once('ready', () => {
          clearTimeout(t);
          resolve();
        });
      });

      this.log('Đang đăng nhập Discord Gateway cho Khán giả (Viewer AEAD+DAVE)...');
      await this.viewerClient.login(viewerToken);
      await viewerReady;

      const viewerUser = this.viewerClient.user;
      const streamerId = this.streamerClient?.user?.id;
      if (streamerId && viewerUser.id === streamerId) {
        throw new Error('Token Khán giả trùng với Token Streamer chính! Cần dùng nick phụ khác để xem.');
      }

      this.log(`Viewer đăng nhập: ${viewerUser.tag} (${viewerUser.id})`);
      this._upsertSpectator(viewerUser.id, viewerUser, {
        isMainStreamer: false,
        isViewerAccount: true,
        watching: false,
      });

      let resolveViewerVoice;
      let resolveViewerStream;
      let vvDone = false;
      let vsDone = false;
      const viewerVoicePromise = new Promise((r) => { resolveViewerVoice = r; });
      const viewerStreamPromise = new Promise((r) => { resolveViewerStream = r; });

      this.viewerSessionId = null;
      this.viewerVoiceServer = null;
      this.viewerStreamCreate = null;
      this.viewerStreamServer = null;

      const viewerShardSessionId = this.viewerClient.ws?.shards?.first()?.sessionId || null;

      this.activeViewerRawHandler = (packet) => {
        if (!packet?.t || !packet?.d) return;
        const d = packet.d;
        if (packet.t === 'VOICE_STATE_UPDATE' && d.guild_id === this.guildId && d.user_id === viewerUser.id) {
          const sameShard = !viewerShardSessionId || !d.session_id || d.session_id === viewerShardSessionId;
          if (d.channel_id === this.channelId && d.session_id && sameShard) {
            this.viewerSessionId = d.session_id;
            if (!vvDone && this.viewerVoiceServer) {
              vvDone = true;
              resolveViewerVoice({ sessionId: this.viewerSessionId, voiceServer: this.viewerVoiceServer });
            }
          }
        } else if (packet.t === 'VOICE_SERVER_UPDATE' && d.guild_id === this.guildId) {
          if (d.endpoint && d.token) {
            this.viewerVoiceServer = { endpoint: d.endpoint, token: d.token };
            if (!vvDone && this.viewerSessionId) {
              vvDone = true;
              resolveViewerVoice({ sessionId: this.viewerSessionId, voiceServer: this.viewerVoiceServer });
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
        }
      };
      this.viewerClient.on('raw', this.activeViewerRawHandler);

      // 1. Viewer joins Voice Channel (op 4)
      this.viewerClient.ws.broadcast({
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

      // 2. Connect Viewer's Parent Voice RTC (AEAD + DAVE)
      this.viewerVoiceRtc = new DaveVoiceConnection({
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
      await this.viewerVoiceRtc.connect(15000);

      // 3. Viewer watches Go Live Stream (op 20 STREAM_WATCH + op 21 STREAM_PING)
      this.viewerClient.ws.broadcast({
        op: 20,
        d: { stream_key: this.streamKey },
      });

      const { streamCreate: vsc, streamServer: vss } = await Promise.race([
        viewerStreamPromise,
        sleep(15000).then(() => { throw new Error('Viewer timeout chờ STREAM_SERVER_UPDATE'); }),
      ]);

      const vRtcServerId = String(vsc.rtc_server_id || this.guildId);
      const vStreamDaveGroupId = vsc.rtc_server_id
        ? (BigInt(vsc.rtc_server_id) - 1n).toString()
        : (vsc.rtc_channel_id || this.channelId);

      // 4. Connect Viewer's Stream RTC (AEAD + DAVE MLS subscriber)
      this.viewerStreamRtc = new DaveVoiceConnection({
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
      this.viewerStreamRtc.on('daveReady', () => this.emitStatus());
      this.viewerStreamRtc.on('firstVideoPacket', () => this.emitStatus());
      await this.viewerStreamRtc.connect(15000);

      this.viewerClient.ws.broadcast({ op: 21, d: { stream_key: this.streamKey } });
      this.pingInterval = setInterval(() => {
        if (this.viewerClient && this.streamKey && this.isRunning) {
          try {
            this.viewerClient.ws.broadcast({ op: 21, d: { stream_key: this.streamKey } });
          } catch {}
        }
      }, 15000);

      this._upsertSpectator(viewerUser.id, viewerUser, {
        isMainStreamer: false,
        isViewerAccount: true,
        watching: true,
      });

      this.status.viewerState = 'watching';
      this.emitStatus();
      this.log(`✅ Viewer AEAD+DAVE đã kết nối Stream thành công (${viewerUser.tag})!`);
    } catch (error) {
      this.status.viewerState = 'error';
      this.status.lastError = `Viewer lỗi: ${error.message}`;
      this.log(`❌ Lỗi Viewer AEAD+DAVE: ${error.message}`, 'error');
      this.emitStatus();
    }
  }

  async refreshSpectators(logMembers = false) {
    if (!this.streamerClient || !this.guildId || !this.channelId) return;
    try {
      const guild = this.streamerClient.guilds.cache.get(this.guildId);
      if (!guild) return;

      const voiceStates = guild.voiceStates.cache.filter((vs) => vs.channelId === this.channelId);
      const streamerId = this.streamerClient.user?.id;
      const viewerId = this.viewerClient?.user?.id;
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

      for (const uid of Array.from(this.spectators.keys())) {
        // Keep active connected viewer account even if guild cache lags slightly
        if (!activeIds.has(uid) && !(uid === viewerId && this.status.viewerState === 'watching')) {
          this.spectators.delete(uid);
        }
      }

      if (logMembers) {
        this.log(`Phòng thoại đang có ${this.spectators.size} thành viên.`);
      }
      this.emitStatus();
    } catch {}
  }

  toggleSpectatorWatching(userId) {
    const entry = this.spectators.get(String(userId));
    if (!entry) return { success: false, message: 'Không tìm thấy user trong phòng.' };

    if (entry.isViewerAccount && this.viewerClient && this.streamKey) {
      if (entry.watching) {
        if (this.viewerStreamRtc) {
          this.viewerStreamRtc.destroy();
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
    if (!this.viewerClient || !this.streamKey) {
      return { success: false, message: 'Không có tài khoản Khán giả hoặc Stream chưa bật.' };
    }
    try {
      this.viewerClient.ws.broadcast({ op: 20, d: { stream_key: this.streamKey } });
      this.viewerClient.ws.broadcast({ op: 21, d: { stream_key: this.streamKey } });
      const uid = this.viewerClient.user?.id;
      if (uid && this.spectators.has(uid)) {
        this.spectators.get(uid).watching = true;
      }
      this.status.viewerState = 'watching';
      this.emitStatus();
      return { success: true, message: 'Đã gửi lại STREAM_WATCH + STREAM_PING.' };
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
    const isPlayingOnly = title.toLowerCase().includes('idle') || title.toLowerCase().includes('game');
    const presence = {
      status: 'online',
      activities: [
        {
          name: title,
          type: isPlayingOnly ? 'PLAYING' : 'STREAMING',
          url: isPlayingOnly ? undefined : 'https://twitch.tv/discord',
          details: `Đang phát trực tiếp ${title}`,
          state: 'Voice AEAD + DAVE E2EE',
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
    this.isRunning = false;
    this._stopMediaLoops();

    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
    if (this.spectatorRefreshInterval) {
      clearInterval(this.spectatorRefreshInterval);
      this.spectatorRefreshInterval = null;
    }

    for (const rtc of [this.streamRtc, this.voiceRtc, this.viewerStreamRtc, this.viewerVoiceRtc]) {
      if (rtc) {
        try { rtc.destroy(); } catch {}
      }
    }
    this.streamRtc = null;
    this.voiceRtc = null;
    this.viewerStreamRtc = null;
    this.viewerVoiceRtc = null;

    if (this.viewerClient) {
      try {
        if (this.activeViewerRawHandler) {
          this.viewerClient.off('raw', this.activeViewerRawHandler);
        }
        if (this.streamKey) {
          this.viewerClient.ws.broadcast({ op: 19, d: { stream_key: this.streamKey } });
        }
        if (this.guildId) {
          this.viewerClient.ws.broadcast({
            op: 4,
            d: { guild_id: this.guildId, channel_id: null, self_mute: false, self_deaf: false },
          });
        }
        this.viewerClient.destroy();
      } catch {}
      this.viewerClient = null;
    }
    this.activeViewerRawHandler = null;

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
        this.streamerClient.destroy();
      } catch {}
      this.streamerClient = null;
    }
    this.activeStreamerRawHandler = null;

    this.streamKey = null;
    this.startTime = null;
    this.spectators.clear();

    this.status = {
      ...this.status,
      running: false,
      streamerState: 'offline',
      viewerState: 'offline',
      streamKey: null,
      startTime: null,
      elapsedSeconds: 0,
      rtcConnected: false,
      voiceRtcConnected: false,
      viewerRtcConnected: false,
      encryptionMode: null,
      daveProtocolVersion: null,
      daveReady: false,
      daveCanEncrypt: false,
      davePrivacyCode: null,
      viewerDaveReady: false,
      viewerDavePrivacyCode: null,
      rtcEndpoint: null,
      udpPacketsSent: 0,
      videoFramesSent: 0,
    };

    this.emitStatus();
    this.log('Đã dừng toàn bộ Stream AEAD+DAVE và ngắt kết nối RTC sạch sẽ.');
    return { success: true };
  }
}

module.exports = StreamService;
