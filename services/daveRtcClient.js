const crypto = require('node:crypto');
const dgram = require('node:dgram');
const net = require('node:net');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const Davey = require('@snazzah/davey');
const ndc = require('@lng2004/node-datachannel');

const VoiceOpcodes = {
  Identify: 0,
  SelectProtocol: 1,
  Ready: 2,
  Heartbeat: 3,
  SessionDescription: 4,
  Speaking: 5,
  HeartbeatAck: 6,
  Resume: 7,
  Hello: 8,
  Resumed: 9,
  ClientsConnect: 11,
  Video: 12,
  ClientDisconnect: 13,
  SessionUpdate: 14,
  MediaSinkWants: 15,
  VoiceBackendVersion: 16,
  ClientFlags: 18,
  DavePrepareTransition: 21,
  DaveExecuteTransition: 22,
  DaveTransitionReady: 23,
  DavePrepareEpoch: 24,
  DaveMlsExternalSender: 25,
  DaveMlsKeyPackage: 26,
  DaveMlsProposals: 27,
  DaveMlsCommitWelcome: 28,
  DaveMlsAnnounceCommitTransition: 29,
  DaveMlsWelcome: 30,
  DaveMlsInvalidCommitWelcome: 31,
  NoRoute: 32,
};

const RTP_OPUS_PAYLOAD_TYPE = 120;
const RTP_H264_PAYLOAD_TYPE = 101;
const RTP_H264_RTX_PAYLOAD_TYPE = 102;
const RTP_H265_PAYLOAD_TYPE = 103;
const RTP_H265_RTX_PAYLOAD_TYPE = 104;
const RTP_VP8_PAYLOAD_TYPE = 105;
const RTP_VP8_RTX_PAYLOAD_TYPE = 106;
const RTP_VP9_PAYLOAD_TYPE = 107;
const RTP_VP9_RTX_PAYLOAD_TYPE = 108;
const RTP_AV1_PAYLOAD_TYPE = 109;
const RTP_AV1_RTX_PAYLOAD_TYPE = 110;
const NTP_EPOCH_OFFSET_SEC = 2208988800;
const OPUS_SILENCE_FRAME = Buffer.from([0xf8, 0xff, 0xfe]);

const MAX_COUNTER_32 = 0xffffffff;
const TRANSITION_EXPIRY_SEC = 10;
const MTU_PAYLOAD_BYTES = 1180;

const CODEC_PAYLOAD_TYPES = [
  { name: 'opus', type: 'audio', clockRate: 48000, priority: 1000, payload_type: RTP_OPUS_PAYLOAD_TYPE },
  { name: 'H264', type: 'video', clockRate: 90000, priority: 1000, payload_type: RTP_H264_PAYLOAD_TYPE, rtx_payload_type: RTP_H264_RTX_PAYLOAD_TYPE, encode: true, decode: true },
  { name: 'H265', type: 'video', clockRate: 90000, priority: 1000, payload_type: RTP_H265_PAYLOAD_TYPE, rtx_payload_type: RTP_H265_RTX_PAYLOAD_TYPE, encode: true, decode: true },
  { name: 'VP8',  type: 'video', clockRate: 90000, priority: 1000, payload_type: RTP_VP8_PAYLOAD_TYPE,  rtx_payload_type: RTP_VP8_RTX_PAYLOAD_TYPE,  encode: true, decode: true },
  { name: 'VP9',  type: 'video', clockRate: 90000, priority: 1000, payload_type: RTP_VP9_PAYLOAD_TYPE,  rtx_payload_type: RTP_VP9_RTX_PAYLOAD_TYPE,  encode: true, decode: true },
  { name: 'AV1',  type: 'video', clockRate: 90000, priority: 1000, payload_type: RTP_AV1_PAYLOAD_TYPE,  rtx_payload_type: RTP_AV1_RTX_PAYLOAD_TYPE,  encode: true, decode: true },
];

function buildDiscordRemoteAnswerSdp(rawDiscordSdp, isViewer = false, options = {}) {
  let ip = '';
  let port = '';
  let iceUsername = '';
  let icePassword = '';
  let fingerprint = '';
  let parsedSetupRole = '';
  const candidates = [];

  for (const rawLine of String(rawDiscordSdp || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('c=')) ip = line;
    else if (line.startsWith('a=rtcp:')) port = line.split(':')[1].trim().split(/\s+/)[0];
    else if (!port && line.startsWith('m=audio ')) port = line.split(/\s+/)[1] || '';
    else if (line.startsWith('a=ice-ufrag:')) iceUsername = line;
    else if (line.startsWith('a=ice-pwd:')) icePassword = line;
    else if (line.startsWith('a=fingerprint:')) fingerprint = line;
    else if (line.startsWith('a=setup:')) parsedSetupRole = line.slice('a=setup:'.length).trim();
    else if (line.startsWith('a=candidate:')) candidates.push(line);
  }

  const setupRole = options.setupRole || parsedSetupRole || 'passive';
  // CRITICAL: Never emit a=inactive for Streamer! In libdatachannel, a=inactive on the remote SFU answer
  // drops 100% of outgoing audio/video RTP packets even though sendMessageBinary() does not throw.
  // Remote SFU receives our stream -> a=recvonly (or a=sendrecv for Viewer receiving SFU media).
  const direction = isViewer ? 'a=sendrecv' : 'a=recvonly';
  const audioSsrcs = Array.isArray(options.audioSsrcs)
    ? options.audioSsrcs
        .map((s) => Number(s))
        .filter((s) => Number.isFinite(s) && s > 0)
        .map((s) => s >>> 0)
    : [];
  const videoStreams = Array.isArray(options.videoStreams)
    ? options.videoStreams.filter((v) => v && Number.isFinite(Number(v.ssrc)) && Number(v.ssrc) > 0)
    : [];

  const audioSsrcLines = audioSsrcs.flatMap((ssrc) => [
    `a=ssrc:${ssrc} cname:discord-audio-${ssrc}`,
    `a=ssrc:${ssrc} msid:stream-audio audio0`,
  ]);

  const audioSection = [
    `m=audio ${port} UDP/TLS/RTP/SAVPF ${RTP_OPUS_PAYLOAD_TYPE}`,
    ip,
    'a=extmap:1 urn:ietf:params:rtp-hdrext:ssrc-audio-level',
    'a=extmap:3 http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01',
    `a=setup:${setupRole}`,
    'a=mid:0',
    'a=maxptime:60',
    direction,
    iceUsername,
    icePassword,
    fingerprint,
    ...candidates,
    'a=rtcp-mux',
    `a=rtpmap:${RTP_OPUS_PAYLOAD_TYPE} opus/48000/2`,
    `a=fmtp:${RTP_OPUS_PAYLOAD_TYPE} minptime=10;useinbandfec=1;usedtx=1`,
    `a=rtcp-fb:${RTP_OPUS_PAYLOAD_TYPE} transport-cc`,
    `a=rtcp-fb:${RTP_OPUS_PAYLOAD_TYPE} nack`,
    ...audioSsrcLines,
    'a=ice-lite',
  ]
    .filter(Boolean)
    .join('\n');

  const videoPayloads = CODEC_PAYLOAD_TYPES.filter((c) => c.type === 'video');
  const videoPts = videoPayloads.flatMap((el) => [el.payload_type, el.rtx_payload_type]);
  const videoSsrcLines = videoStreams.flatMap((stream) => {
    const vSsrc = Number(stream.ssrc) >>> 0;
    const rtxSsrc = Number(stream.rtxSsrc) > 0 ? Number(stream.rtxSsrc) >>> 0 : 0;
    const lines = [];
    if (rtxSsrc && rtxSsrc !== vSsrc) {
      lines.push(`a=ssrc-group:FID ${vSsrc} ${rtxSsrc}`);
    }
    lines.push(`a=ssrc:${vSsrc} cname:discord-video-${vSsrc}`);
    lines.push(`a=ssrc:${vSsrc} msid:stream-video video1`);
    if (rtxSsrc && rtxSsrc !== vSsrc) {
      lines.push(`a=ssrc:${rtxSsrc} cname:discord-video-${vSsrc}`);
      lines.push(`a=ssrc:${rtxSsrc} msid:stream-video video1`);
    }
    return lines;
  });

  const videoSection = [
    `m=video ${port} UDP/TLS/RTP/SAVPF ${videoPts.join(' ')}`,
    ip,
    'a=extmap:2 http://www.webrtc.org/experiments/rtp-hdrext/abs-send-time',
    'a=extmap:3 http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01',
    'a=extmap:14 urn:ietf:params:rtp-hdrext:toffset',
    'a=extmap:13 urn:3gpp:video-orientation',
    'a=extmap:5 http://www.webrtc.org/experiments/rtp-hdrext/playout-delay',
    `a=setup:${setupRole}`,
    'a=mid:1',
    direction,
    iceUsername,
    icePassword,
    fingerprint,
    ...candidates,
    'a=rtcp-mux',
    'a=ice-lite',
    ...videoSsrcLines,
  ]
    .filter(Boolean)
    .join('\n');

  const videoRtpMap = videoPayloads
    .flatMap((el) => [
      `a=rtpmap:${el.payload_type} ${el.name}/90000`,
      `a=rtpmap:${el.rtx_payload_type} rtx/90000`,
      `a=fmtp:${el.rtx_payload_type} apt=${el.payload_type}`,
      `a=rtcp-fb:${el.payload_type} ccm fir`,
      `a=rtcp-fb:${el.payload_type} nack`,
      `a=rtcp-fb:${el.payload_type} nack pli`,
      `a=rtcp-fb:${el.payload_type} goog-remb`,
      `a=rtcp-fb:${el.payload_type} transport-cc`,
    ])
    .join('\n');

  return [audioSection, videoSection, videoRtpMap].join('\n');
}

const SUPPORTED_ENCRYPTION_MODES = [];
if (crypto.getCiphers().includes('aes-256-gcm')) {
  SUPPORTED_ENCRYPTION_MODES.push('aead_aes256_gcm_rtpsize');
}
if (crypto.getCiphers().includes('chacha20-poly1305')) {
  SUPPORTED_ENCRYPTION_MODES.push('aead_xchacha20_poly1305_rtpsize');
}

function getMaxDaveProtocolVersion() {
  return Davey.DAVE_PROTOCOL_VERSION || 1;
}

function chooseEncryptionMode(serverModes = []) {
  for (const mode of SUPPORTED_ENCRYPTION_MODES) {
    if (serverModes.includes(mode)) {
      return mode;
    }
  }
  throw new Error(
    `Server không hỗ trợ chế độ AEAD tương thích (server=[${serverModes.join(', ')}], client=[${SUPPORTED_ENCRYPTION_MODES.join(', ')}])`
  );
}

// =========================================================================
// Pure-JS HChaCha20 + OpenSSL ChaCha20-Poly1305 for XChaCha20-Poly1305
// =========================================================================
function rotl32(v, n) {
  return ((v << n) | (v >>> (32 - n))) >>> 0;
}

function quarterRound(s, a, b, c, d) {
  s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl32(s[d] ^ s[a], 16);
  s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl32(s[b] ^ s[c], 12);
  s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl32(s[d] ^ s[a], 8);
  s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl32(s[b] ^ s[c], 7);
}

function hChaCha20(key32, nonce16) {
  const s = new Uint32Array(16);
  s[0] = 0x61707865;
  s[1] = 0x3320646e;
  s[2] = 0x79622d32;
  s[3] = 0x6b206574;
  for (let i = 0; i < 8; i++) s[4 + i] = key32.readUInt32LE(i * 4);
  for (let i = 0; i < 4; i++) s[12 + i] = nonce16.readUInt32LE(i * 4);

  for (let i = 0; i < 10; i++) {
    quarterRound(s, 0, 4, 8, 12);
    quarterRound(s, 1, 5, 9, 13);
    quarterRound(s, 2, 6, 10, 14);
    quarterRound(s, 3, 7, 11, 15);
    quarterRound(s, 0, 5, 10, 15);
    quarterRound(s, 1, 6, 11, 12);
    quarterRound(s, 2, 7, 8, 13);
    quarterRound(s, 3, 4, 9, 14);
  }

  const out = Buffer.allocUnsafe(32);
  for (let i = 0; i < 4; i++) out.writeUInt32LE(s[i], i * 4);
  for (let i = 0; i < 4; i++) out.writeUInt32LE(s[12 + i], 16 + i * 4);
  return out;
}

function sealXChaCha20Poly1305(key32, nonce24, aad, plaintext) {
  const subKey = hChaCha20(Buffer.from(key32), nonce24.subarray(0, 16));
  const subNonce = Buffer.alloc(12);
  nonce24.copy(subNonce, 4, 16, 24);
  const cipher = crypto.createCipheriv('chacha20-poly1305', subKey, subNonce, { authTagLength: 16 });
  if (aad && aad.length > 0) cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([encrypted, cipher.getAuthTag()]);
}

function openXChaCha20Poly1305(key32, nonce24, aad, ciphertextWithTag) {
  if (ciphertextWithTag.length < 16) throw new Error('Invalid XChaCha20 ciphertext');
  const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);
  const tag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);
  const subKey = hChaCha20(Buffer.from(key32), nonce24.subarray(0, 16));
  const subNonce = Buffer.alloc(12);
  nonce24.copy(subNonce, 4, 16, 24);
  const decipher = crypto.createDecipheriv('chacha20-poly1305', subKey, subNonce, { authTagLength: 16 });
  if (aad && aad.length > 0) decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

// =========================================================================
// RTP Header + AEAD (_rtpsize) Wire Helpers
// =========================================================================

/**
 * Computes the unencrypted AAD prefix byte length per Discord SRTP / _rtpsize rules:
 * 12-byte base RTP header + CSRCs + optional 4-byte 0xBEDE extension preamble.
 * Individual extension elements AFTER the 4-byte preamble are encrypted.
 */
function getUnencryptedRtpPrefixLength(packet) {
  // RTCP packets (SR=200, RR=201, SDES=202, BYE=203, APP=204, RTPFB=205, PSFB=206) have 8-byte unencrypted header
  if (packet.length >= 8 && packet[1] >= 200 && packet[1] <= 206) {
    return 8;
  }
  if (packet.length < 12) {
    throw new Error(`RTP packet too short (${packet.length} bytes)`);
  }
  const csrcCount = packet[0] & 0x0f;
  const hasExtension = (packet[0] & 0x10) !== 0;
  let len = 12 + csrcCount * 4;
  if (hasExtension) {
    len += 4;
  }
  if (packet.length < len) {
    throw new Error(`RTP packet shorter than unencrypted prefix (${packet.length} < ${len})`);
  }
  return len;
}

/**
 * Encrypts an RTP packet (or prebuilt header+payload buffer) using *_rtpsize AEAD.
 * Appends 16-byte authentication tag + 4-byte BE incremental nonce at tail.
 */
function sealRtpPacketRtpSize(rtpPacket, encryptionMode, secretKey, nonceCounter, nonceBuffer) {
  const aadLen = getUnencryptedRtpPrefixLength(rtpPacket);
  const aad = rtpPacket.subarray(0, aadLen);
  const plaintext = rtpPacket.subarray(aadLen);

  const counter = (nonceCounter >>> 0);
  const nBuf = nonceBuffer || Buffer.alloc(encryptionMode === 'aead_aes256_gcm_rtpsize' ? 12 : 24);
  nBuf.fill(0);
  nBuf.writeUInt32BE(counter, 0);
  const noncePadding = Buffer.from(nBuf.subarray(0, 4));

  const keyBuf = Buffer.isBuffer(secretKey) ? secretKey : Buffer.from(secretKey);

  if (encryptionMode === 'aead_aes256_gcm_rtpsize') {
    const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, nBuf.subarray(0, 12));
    cipher.setAAD(aad);
    const enc = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    return Buffer.concat([aad, enc, noncePadding]);
  }

  if (encryptionMode === 'aead_xchacha20_poly1305_rtpsize') {
    const enc = sealXChaCha20Poly1305(keyBuf, nBuf.subarray(0, 24), aad, plaintext);
    return Buffer.concat([aad, enc, noncePadding]);
  }

  throw new RangeError(`Unsupported AEAD encryption mode: ${encryptionMode}`);
}

/**
 * Decrypts a *_rtpsize AEAD RTP packet (used in protocol unit tests and incoming diagnostics).
 */
function openRtpPacketRtpSize(wirePacket, encryptionMode, secretKey) {
  const aadLen = getUnencryptedRtpPrefixLength(wirePacket);
  if (wirePacket.length < aadLen + 16 + 4) {
    throw new Error('Wire RTP/RTCP packet too short');
  }
  const aad = wirePacket.subarray(0, aadLen);
  const noncePadding = wirePacket.subarray(wirePacket.length - 4);
  const bodyWithTag = wirePacket.subarray(aadLen, wirePacket.length - 4);
  const keyBuf = Buffer.isBuffer(secretKey) ? secretKey : Buffer.from(secretKey);

  if (encryptionMode === 'aead_aes256_gcm_rtpsize') {
    const nBuf = Buffer.alloc(12);
    noncePadding.copy(nBuf, 0);
    const tag = bodyWithTag.subarray(bodyWithTag.length - 16);
    const ciphertext = bodyWithTag.subarray(0, bodyWithTag.length - 16);
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, nBuf);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([aad, decipher.update(ciphertext), decipher.final()]);
  }

  if (encryptionMode === 'aead_xchacha20_poly1305_rtpsize') {
    const nBuf = Buffer.alloc(24);
    noncePadding.copy(nBuf, 0);
    const plain = openXChaCha20Poly1305(keyBuf, nBuf, aad, bodyWithTag);
    return Buffer.concat([aad, plain]);
  }

  throw new RangeError(`Unsupported AEAD encryption mode: ${encryptionMode}`);
}

// =========================================================================
// H.264 Annex-B Splitter + RFC 6184 Packetizer (works on DAVE-encrypted frames)
// =========================================================================

function splitAnnexBNalus(buffer) {
  const nalus = [];
  let i = 0;
  const len = buffer.length;
  let naluStart = -1;

  while (i < len) {
    let scLen = 0;
    if (i + 3 < len && buffer[i] === 0x00 && buffer[i + 1] === 0x00 && buffer[i + 2] === 0x00 && buffer[i + 3] === 0x01) {
      scLen = 4;
    } else if (i + 2 < len && buffer[i] === 0x00 && buffer[i + 1] === 0x00 && buffer[i + 2] === 0x01) {
      scLen = 3;
    }

    if (scLen > 0) {
      if (naluStart >= 0 && i > naluStart) {
        nalus.push(buffer.subarray(naluStart, i));
      }
      i += scLen;
      naluStart = i;
      continue;
    }
    i++;
  }

  if (naluStart >= 0 && len > naluStart) {
    nalus.push(buffer.subarray(naluStart, len));
  } else if (naluStart < 0 && len > 0) {
    nalus.push(buffer);
  }

  return nalus.filter((n) => n.length > 0);
}

/**
 * Splits a raw Annex-B H.264 stream chunk into complete frames (Access Units).
 * Handles arbitrary FFmpeg stdout chunks.
 */
function extractAccessUnitsFromH264Stream(state, chunk) {
  state.buffer = state.buffer.length > 0 ? Buffer.concat([state.buffer, chunk]) : Buffer.from(chunk);
  const startPositions = [];
  const b = state.buffer;

  for (let i = 0; i < b.length - 3; i++) {
    if (b[i] === 0x00 && b[i + 1] === 0x00 && b[i + 2] === 0x00 && b[i + 3] === 0x01) {
      startPositions.push({ offset: i, scLen: 4, nalType: b[i + 4] !== undefined ? b[i + 4] & 0x1f : 0 });
      i += 3;
    } else if (b[i] === 0x00 && b[i + 1] === 0x00 && b[i + 2] === 0x01) {
      startPositions.push({ offset: i, scLen: 3, nalType: b[i + 3] !== undefined ? b[i + 3] & 0x1f : 0 });
      i += 2;
    }
  }

  if (startPositions.length < 2) {
    return [];
  }

  // Group NALUs into Access Units: a new AU starts when an AUD(9), SPS(7), or VCL(1/5) appears
  // after an earlier VCL slice was already seen in the current AU.
  const aus = [];
  let auStartOffset = startPositions[0].offset;
  let seenVcl = false;

  for (let k = 0; k < startPositions.length - 1; k++) {
    const nal = startPositions[k];
    const isSlice = nal.nalType === 1 || nal.nalType === 5;
    const isBoundaryPrefix = nal.nalType === 9 || nal.nalType === 7;

    if (k > 0 && seenVcl && (isSlice || isBoundaryPrefix || nal.nalType === 6)) {
      aus.push(Buffer.from(b.subarray(auStartOffset, nal.offset)));
      auStartOffset = nal.offset;
      seenVcl = isSlice;
    } else if (isSlice) {
      seenVcl = true;
    }
  }

  // Check if the last parsed NALU starts a fresh AU cleanly
  const lastNal = startPositions[startPositions.length - 1];
  const lastIsSlice = lastNal.nalType === 1 || lastNal.nalType === 5;
  const lastIsBoundary = lastNal.nalType === 9 || lastNal.nalType === 7;
  if (seenVcl && (lastIsSlice || lastIsBoundary || lastNal.nalType === 6)) {
    aus.push(Buffer.from(b.subarray(auStartOffset, lastNal.offset)));
    state.buffer = Buffer.from(b.subarray(lastNal.offset));
  } else {
    state.buffer = Buffer.from(b.subarray(auStartOffset));
  }

  return aus;
}

function packetizeH264Nalu(nalu, maxPayload = MTU_PAYLOAD_BYTES) {
  if (nalu.length <= maxPayload) {
    return [nalu];
  }
  const nalHeader = nalu[0];
  const nri = nalHeader & 0x60;
  const nalType = nalHeader & 0x1f;
  const fuIndicator = nri | 28; // FU-A type = 28
  const data = nalu.subarray(1);
  const chunkLimit = maxPayload - 2;
  const fragments = [];

  for (let offset = 0; offset < data.length; offset += chunkLimit) {
    const end = Math.min(offset + chunkLimit, data.length);
    const isStart = offset === 0;
    const isEnd = end === data.length;
    const fuHeader = (isStart ? 0x80 : 0) | (isEnd ? 0x40 : 0) | nalType;
    const pkt = Buffer.allocUnsafe(2 + (end - offset));
    pkt[0] = fuIndicator;
    pkt[1] = fuHeader;
    data.copy(pkt, 2, offset, end);
    fragments.push(pkt);
  }
  return fragments;
}

// =========================================================================
// DAVE MLS Wrapper (tracks transitions, commits, welcomes, passthrough)
// =========================================================================

class DaveSessionManager extends EventEmitter {
  constructor(protocolVersion, userId, groupId, logger = () => {}) {
    super();
    this.protocolVersion = Number(protocolVersion) || 0;
    this.userId = String(userId);
    this.groupId = String(groupId);
    this.logger = logger;
    this.pendingTransitions = new Map();
    this.downgraded = this.protocolVersion === 0;
    this.lastTransitionId = undefined;
    this.reinitializing = false;
    this.externalSender = null;
    this.session = null;
  }

  get available() {
    return this.protocolVersion > 0 && !this.downgraded;
  }

  get ready() {
    return Boolean(this.session?.ready);
  }

  get canEncrypt() {
    return Boolean(this.session?.canEncrypt);
  }

  get voicePrivacyCode() {
    if (!this.protocolVersion || !this.session?.voicePrivacyCode) return null;
    return this.session.voicePrivacyCode;
  }

  reinit() {
    this.pendingTransitions.clear();
    if (this.protocolVersion > 0) {
      if (this.session) {
        this.session.reinit(this.protocolVersion, this.userId, this.groupId);
      } else {
        this.session = new Davey.DAVESession(this.protocolVersion, this.userId, this.groupId);
      }
      if (this.downgraded) {
        this.session.setPassthroughMode(true);
      }
      if (this.externalSender) {
        try {
          this.session.setExternalSender(this.externalSender);
        } catch {}
      }
      const kp = this.session.getSerializedKeyPackage();
      this.emit('keyPackage', kp);
    } else if (this.session) {
      this.session.reset();
      this.session.setPassthroughMode(true);
    }
  }

  setExternalSender(externalSenderBuf) {
    this.externalSender = Buffer.from(externalSenderBuf);
    if (!this.session) throw new Error('DAVE session not initialized');
    this.session.setExternalSender(this.externalSender);
  }

  prepareTransition(data) {
    const tid = data.transition_id;
    const pVer = data.protocol_version;
    this.pendingTransitions.set(tid, pVer);
    try {
      this.session?.prepareTransition(tid, pVer);
    } catch (err) {
      this.logger(`[DAVE] prepareTransition(${tid}, v${pVer}) error: ${err.message}`);
      return false;
    }

    if (pVer === 0) {
      this.session?.setPassthroughMode(true);
    }

    if (tid === 0) {
      this.executeTransition(0);
      return false;
    }
    return true;
  }

  _finalizeTransitionState(transitionId) {
    this.reinitializing = false;
    this.lastTransitionId = transitionId;
    this.pendingTransitions.delete(transitionId);
    this.emit('transitioned', {
      transitionId,
      protocolVersion: this.protocolVersion,
      ready: this.ready,
      canEncrypt: this.canEncrypt,
      privacyCode: this.voicePrivacyCode,
      sessionStatus: this.session?.status ?? null,
    });
  }

  _clearDowngradeIfActive() {
    if (this.protocolVersion > 0 && this.downgraded) {
      this.downgraded = false;
      try {
        this.session?.setPassthroughMode(false, TRANSITION_EXPIRY_SEC);
      } catch {}
    }
  }

  executeTransition(transitionId) {
    if (!this.pendingTransitions.has(transitionId)) {
      return false;
    }
    try {
      const executed = this.session?.executeTransition(transitionId);
      if (transitionId !== 0 && !executed) {
        this.pendingTransitions.delete(transitionId);
        return false;
      }
    } catch (err) {
      if (transitionId !== 0) {
        this.pendingTransitions.delete(transitionId);
        this.logger(`[DAVE] executeTransition(${transitionId}) error: ${err.message}`);
        return false;
      }
    }

    const oldVersion = this.protocolVersion;
    this.protocolVersion = this.pendingTransitions.get(transitionId);
    if (oldVersion !== this.protocolVersion && this.protocolVersion === 0) {
      this.downgraded = true;
    } else {
      this._clearDowngradeIfActive();
    }

    this._finalizeTransitionState(transitionId);
    return true;
  }

  prepareEpoch(data) {
    if (data.epoch === 1) {
      this.protocolVersion = Number(data.protocol_version) || 0;
      this.downgraded = this.protocolVersion === 0;
      this.reinit();
    }
  }

  recoverFromInvalidTransition(transitionId) {
    this.reinitializing = true;
    this.emit('invalidateTransition', transitionId);
    this.reinit();
  }

  processProposals(payload) {
    if (!this.session) throw new Error('DAVE session not initialized');
    const optype = payload.readUInt8(0);
    // Do NOT pass a restrictive recognizedUserIds list here: Discord signs all Op 27 proposals
    // with ExternalSender, and Op 27 often races ahead of Op 11 ClientsConnect when a new viewer joins!
    const res = this.session.processProposals(optype, payload.subarray(1));
    const { commit, welcome } = res || {};
    if (!commit) return null;
    return welcome ? Buffer.concat([commit, welcome]) : commit;
  }

  processCommit(payload) {
    if (!this.session) throw new Error('DAVE session not initialized');
    const transitionId = payload.readUInt16BE(0);
    try {
      const processed = this.session.processCommit(payload.subarray(2));
      if (!processed) {
        return { transitionId, success: false };
      }
      this.session.prepareTransition(transitionId, this.session.protocolVersion);
      if (transitionId === 0) {
        try { this.session.executeTransition(0); } catch {}
        this._clearDowngradeIfActive();
        this._finalizeTransitionState(transitionId);
      } else {
        this.pendingTransitions.set(transitionId, this.protocolVersion);
      }
      return { transitionId, success: true };
    } catch (err) {
      this.logger(`[DAVE] processCommit(${transitionId}) error: ${err.message}`);
      this.recoverFromInvalidTransition(transitionId);
      return { transitionId, success: false };
    }
  }

  processWelcome(payload) {
    if (!this.session) throw new Error('DAVE session not initialized');
    const transitionId = payload.readUInt16BE(0);
    try {
      this.session.processWelcome(payload.subarray(2));
      this.session.prepareTransition(transitionId, this.session.protocolVersion);
      if (transitionId === 0) {
        try { this.session.executeTransition(0); } catch {}
        this._clearDowngradeIfActive();
        this._finalizeTransitionState(transitionId);
      } else {
        this.pendingTransitions.set(transitionId, this.protocolVersion);
      }
      return { transitionId, success: true };
    } catch (err) {
      this.logger(`[DAVE] processWelcome(${transitionId}) error: ${err.message}`);
      this.recoverFromInvalidTransition(transitionId);
      return { transitionId, success: false };
    }
  }

  encryptOpus(opusBuf) {
    if (!this.available || !this.session?.ready || opusBuf.equals(OPUS_SILENCE_FRAME)) {
      return opusBuf;
    }
    if (!this.session.canEncrypt) return null;
    return this.session.encryptOpus(opusBuf);
  }

  encryptVideoH264(annexBFrame) {
    if (!this.available || !this.session?.ready) {
      return annexBFrame;
    }
    if (!this.session.canEncrypt) return null;
    return this.session.encrypt(Davey.MediaType.VIDEO, Davey.Codec.H264, annexBFrame);
  }

  destroy() {
    try {
      this.session?.reset();
    } catch {}
    this.session = null;
  }
}

// =========================================================================
// Unified Voice Gateway v8 + UDP AEAD + DAVE Connection (Voice & Go Live Stream)
// =========================================================================

class DaveVoiceConnection extends EventEmitter {
  constructor(opts) {
    super();
    this.kind = opts.kind || 'voice'; // 'voice' | 'stream'
    this.label = opts.label || this.kind.toUpperCase();
    this.userId = String(opts.userId);
    this.serverId = String(opts.serverId);
    this.channelId = String(opts.channelId);
    this.daveGroupId = String(opts.daveGroupId || opts.channelId);
    this.sessionId = opts.sessionId;
    this.token = opts.token;
    // CRITICAL: Preserve port on c-*.discord.media:PORT endpoints! Stripping port hits :443 wrong worker -> 4006!
    this.endpoint = String(opts.endpoint || '')
      .trim()
      .replace(/^wss?:\/\//, '')
      .replace(/\/+$/, '')
      .replace(/:80$/, '');
    this.wsProtocol = opts.wsProtocol || 'wss';
    this.transport = opts.transport || 'webrtc'; // 'webrtc' (default DTLS-SRTP) | 'udp'
    this.iceServers = opts.iceServers || ['stun:stun.l.google.com:19302'];
    this.rtcConnectionId = opts.rtcConnectionId || crypto.randomUUID();
    this.enableVideo = Boolean(opts.enableVideo);
    this.isViewer = Boolean(opts.isViewer);
    this.knownPeerIds = new Set((opts.knownPeerIds || []).map(String));
    const vc = opts.videoConfig || {};
    this.videoConfig = {
      width: Number(vc.width) || 320,
      height: Number(vc.height) || 192,
      fps: Number(vc.fps) || 2,
      maxBitrate: Number(vc.maxBitrate) || 32000,
    };
    this.logger = opts.logger || (() => {});

    this.ws = null;
    this.udp = null;
    this.pc = null;
    this.audioTrack = null;
    this.videoTrack = null;
    this.audioPacketizer = null;
    this.videoPacketizer = null;
    this.videoPacer = null;
    this.dave = null;
    this.pendingExternalSender = null;
    this.destroyed = false;
    this.ready = false;
    this.closedIntentionally = false;
    this.disconnectGraceTimer = null;

    this.lastSeq = -1;
    this.heartbeatTimer = null;
    this.keepAliveTimer = null;
    this.keepAliveCounter = 0;
    this.missedHeartbeats = 0;
    this.lastHeartbeatSend = 0;
    this.ping = null;

    this.connectedClients = new Set();
    for (const id of this.knownPeerIds) this.connectedClients.add(id);

    this.remoteIp = null;
    this.remotePort = null;
    this.localIp = null;
    this.localPort = null;
    this.availableModes = [];
    this.encryptionMode = null;
    this.secretKey = null;
    this.daveProtocolVersion = 0;
    this.mediaSessionId = null;

    // SSRCs & RTP sequencing
    this.audioSsrc = 0;
    this.videoSsrc = 0;
    this.videoRtxSsrc = 0;
    this.serverStreams = [];
    this.remoteVideoSSRCs = [];
    this.remoteAudioSSRCs = new Set();
    this.remoteVideoStreams = new Map();
    this.lastDiscordSdp = null;

    this.audioSeq = Math.floor(Math.random() * 0xffff);
    this.audioTimestamp = Math.floor(Math.random() * 0xffffffff);
    this.videoSeq = Math.floor(Math.random() * 0xffff);
    this.videoTimestamp = Math.floor(Math.random() * 0xffffffff);
    this.nonceCounter = 0;
    this.nonceBuffer = Buffer.alloc(24);
    this.speakingFlags = 0;
    this.audioFramesSent = 0;
    this.videoFramesSent = 0;
    this.videoPacketsSent = 0;
    this.videoBytesSent = 0;
    this.audioBytesSent = 0;
    this.lastVideoSrAt = 0;
    this.lastAudioSrAt = 0;
    this.udpPacketsSent = 0;
    this.udpPacketsReceived = 0;
    this.videoPacketsReceived = 0;
    this.loggedFirstRxVideo = false;

    this.connectStartedAt = 0;
    this.stage = 'init';
    this.trace = [];
    this.daveStats = {
      keyPackagesSent: 0,
      externalSenderSet: false,
      proposalsHandled: 0,
      commitsHandled: 0,
      welcomesHandled: 0,
      transitionsExecuted: 0,
    };
  }

  addConnectedClients(userIds = []) {
    for (const id of userIds) {
      if (id) this.connectedClients.add(String(id));
    }
  }

  _getRemoteSdpOptions(setupRole = undefined) {
    return {
      setupRole,
      audioSsrcs: Array.from(this.remoteAudioSSRCs),
      videoStreams: Array.from(this.remoteVideoStreams.entries()).map(([ssrc, rtxSsrc]) => ({
        ssrc,
        rtxSsrc,
      })),
    };
  }

  _applyViewerRemoteSsrcsToWebRtc() {
    if (
      !this.isViewer ||
      this.transport !== 'webrtc' ||
      this.destroyed ||
      !this.pc ||
      !this.lastDiscordSdp
    ) {
      return false;
    }
    try {
      const reofferSdp = buildDiscordRemoteAnswerSdp(
        this.lastDiscordSdp,
        true,
        this._getRemoteSdpOptions('actpass')
      );
      this.pc.setRemoteDescription(reofferSdp, 'offer');
      this._markStage('webrtc_remote_ssrc_bound');
      return true;
    } catch (err) {
      this.logger(`[${this.label}] Lỗi cập nhật remote SSRC WebRTC: ${err.message}`);
      return false;
    }
  }

  _markStage(stage) {
    this.stage = stage;
    const elapsed = this.connectStartedAt ? Date.now() - this.connectStartedAt : 0;
    const entry = `${stage}@${elapsed}ms`;
    this.trace.push(entry);
    if (this.trace.length > 20) this.trace.shift();
  }

  getStatus() {
    return {
      kind: this.kind,
      ready: this.ready,
      endpoint: this.endpoint,
      encryptionMode: this.encryptionMode,
      daveProtocolVersion: this.daveProtocolVersion,
      daveReady: this.dave ? this.dave.ready : false,
      daveCanEncrypt: this.dave ? this.dave.canEncrypt : false,
      davePrivacyCode: this.dave ? this.dave.voicePrivacyCode : null,
      daveStats: {
        ...this.daveStats,
        sessionStatus: this.dave?.session?.status ?? null,
      },
      ping: this.ping,
      audioSsrc: this.audioSsrc,
      videoSsrc: this.videoSsrc,
      udpPacketsSent: this.udpPacketsSent,
      udpPacketsReceived: this.udpPacketsReceived,
      videoFramesSent: this.videoFramesSent,
      videoPacketsReceived: this.videoPacketsReceived,
      connectedClientsCount: this.connectedClients.size,
    };
  }

  connect(timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (this.destroyed) {
        return reject(new Error(`[${this.label}] Connection already destroyed`));
      }

      this.connectStartedAt = Date.now();
      this.trace = [];
      this._markStage('connect_start');

      let settled = false;
      const doneResolve = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      };
      const doneReject = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };

      const timer = setTimeout(() => {
        const wsReadyState = this.ws ? this.ws.readyState : 'none';
        doneReject(
          new Error(
            `[${this.label}] Timeout (${timeoutMs}ms) tại bước [${this.stage}] (ws=${wsReadyState}, trace=${this.trace.join(' -> ')})`
          )
        );
      }, timeoutMs);

      this.once('ready', () => doneResolve(this.getStatus()));
      this.once('fatal', (err) => doneReject(err));

      this._openWebSocket(false);
    });
  }

  _openWebSocket(isResume) {
    if (this.destroyed) return;
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.close(1000);
      } catch {}
    }

    const wsUrl = `${this.wsProtocol}://${this.endpoint}/?v=8`;
    this._markStage(isResume ? 'ws_resuming' : 'ws_opening');
    this.logger(`[${this.label}] Đang mở Voice Gateway v8: ${wsUrl}`);
    const ws = new WebSocket(wsUrl, {
      headers: {
        Origin: 'https://discord.com',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9168 Chrome/128.0.6613.186 Electron/32.2.2 Safari/537.36',
      },
    });
    this.ws = ws;

    ws.on('open', () => {
      if (this.destroyed) return;
      if (isResume) {
        this._markStage('ws_open_resuming');
        this._sendJson(VoiceOpcodes.Resume, {
          server_id: this.serverId,
          session_id: this.sessionId,
          token: this.token,
          seq_ack: this.lastSeq,
        });
      } else {
        this._markStage('ws_open_identifying');
        const identify = {
          server_id: this.serverId,
          user_id: this.userId,
          session_id: this.sessionId,
          token: this.token,
          video: true,
          streams: [{ type: 'screen', rid: '100', quality: 100 }],
          max_dave_protocol_version: getMaxDaveProtocolVersion(),
        };
        const sessPreview = this.sessionId ? `${String(this.sessionId).slice(0, 8)}...` : 'none';
        this.logger(
          `[${this.label}] Voice WS đã mở -> gửi Identify (srv=${this.serverId}, ep=${this.endpoint}, sess=${sessPreview}, dave_v=${identify.max_dave_protocol_version})`
        );
        this._sendJson(VoiceOpcodes.Identify, identify);
      }
    });

    ws.on('message', (data, isBinary) => {
      if (this.destroyed) return;
      // CRITICAL: In ws@8+, ALL incoming frames (text & binary) pass Buffer as `data`;
      // ONLY `isBinary` distinguishes binary DAVE opcodes (25-30) from JSON text packets!
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (buf.length < 3) return;
        const seq = buf.readUInt16BE(0);
        const op = buf.readUInt8(2);
        const payload = buf.subarray(3);
        this.lastSeq = seq;
        this._handleBinaryMessage(op, payload);
        return;
      }

      let pkt;
      try {
        const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
        pkt = JSON.parse(text);
      } catch {
        return;
      }
      if (typeof pkt.seq === 'number') {
        this.lastSeq = pkt.seq;
      }
      this._handleJsonPacket(pkt);
    });

    ws.on('error', (err) => {
      this.logger(`[${this.label}] WS Error: ${err.message}`);
      if (!this.ready) {
        this.emit('fatal', err);
      }
    });

    ws.on('close', (code, reason) => {
      this._clearHeartbeat();
      if (this.closedIntentionally || this.destroyed) return;

      const reasonStr = reason ? reason.toString('utf8') : '';
      this.logger(`[${this.label}] Voice WS đóng (code=${code}${reasonStr ? `, reason=${reasonStr}` : ''})`);

      const canResume = this.ready && (code === 4015 || (code < 4000 && code !== 1000));
      if (canResume) {
        this.logger(`[${this.label}] Đang thử Resume Voice WS (seq_ack=${this.lastSeq})...`);
        setTimeout(() => {
          if (!this.destroyed) this._openWebSocket(true);
        }, 1000);
        return;
      }

      const fatalErr = new Error(`[${this.label}] Voice WS đóng với mã ${code} ${reasonStr}`.trim());
      if (!this.ready) {
        this.emit('fatal', fatalErr);
      } else {
        this.ready = false;
        this.emit('close', { code, reason: reasonStr });
      }
    });
  }

  _sendJson(op, d) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ op, d }));
  }

  _sendBinary(op, payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const frame = Buffer.concat([Buffer.from([op]), payload]);
    this.ws.send(frame);
  }

  _clearHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  _startHeartbeat(intervalMs) {
    this._clearHeartbeat();
    this.missedHeartbeats = 0;
    const sendHb = () => {
      if (this.destroyed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      if (this.lastHeartbeatSend > 0 && this.missedHeartbeats >= 3) {
        this.logger(`[${this.label}] Mất 3 nhịp Heartbeat ACK -> đóng WS để kết nối lại`);
        try {
          this.ws.close(4000);
        } catch {}
        return;
      }
      this.lastHeartbeatSend = Date.now();
      this.missedHeartbeats++;
      this._sendJson(VoiceOpcodes.Heartbeat, {
        t: this.lastHeartbeatSend,
        seq_ack: this.lastSeq,
      });
    };
    this.heartbeatTimer = setInterval(sendHb, Math.max(1000, intervalMs));
  }

  _handleJsonPacket(pkt) {
    const { op, d } = pkt;

    switch (op) {
      case VoiceOpcodes.Hello: {
        this._markStage('ws_hello');
        this._startHeartbeat(d.heartbeat_interval);
        break;
      }
      case VoiceOpcodes.HeartbeatAck: {
        this.missedHeartbeats = 0;
        if (this.lastHeartbeatSend > 0) {
          this.ping = Date.now() - this.lastHeartbeatSend;
        }
        break;
      }
      case VoiceOpcodes.Ready: {
        this._markStage('ws_ready');
        this.audioSsrc = d.ssrc;
        this.remoteIp = d.ip;
        this.remotePort = d.port;
        this.availableModes = d.modes || [];
        this.serverStreams = d.streams || [];
        if (this.serverStreams.length > 0) {
          this.videoSsrc = this.serverStreams[0].ssrc || (this.audioSsrc + 1);
          this.videoRtxSsrc = this.serverStreams[0].rtx_ssrc || (this.videoSsrc + 1);
        } else {
          this.videoSsrc = this.audioSsrc + 1;
          this.videoRtxSsrc = this.audioSsrc + 2;
        }
        // Initialize video state off first on READY (matches discord-video-stream BaseMediaConnection)
        this._sendJson(VoiceOpcodes.Video, {
          audio_ssrc: this.audioSsrc,
          video_ssrc: 0,
          rtx_ssrc: 0,
          streams: [],
        });

        if (this.transport === 'webrtc') {
          this.logger(
            `[${this.label}] Voice READY (WebRTC): ${this.remoteIp}:${this.remotePort}, audioSSRC=${this.audioSsrc}, videoSSRC=${this.videoSsrc}`
          );
          try {
            this._performWebRtcHandshake();
          } catch (err) {
            this.logger(`[${this.label}] Lỗi khởi tạo WebRTC: ${err.message}`);
            this.emit('fatal', err);
          }
          break;
        }

        let chosenMode;
        try {
          chosenMode = chooseEncryptionMode(this.availableModes);
        } catch (err) {
          this.emit('fatal', err);
          return;
        }

        this.logger(
          `[${this.label}] Voice READY (UDP): ${this.remoteIp}:${this.remotePort}, SSRC=${this.audioSsrc}, mode=${chosenMode}`
        );

        this._performUdpHandshake(chosenMode).catch((err) => {
          this.logger(`[${this.label}] Lỗi UDP Handshake: ${err.message}`);
          this._sendJson(VoiceOpcodes.NoRoute, {});
          this.emit('fatal', err);
        });
        break;
      }
      case VoiceOpcodes.SessionDescription: {
        this._markStage('session_desc_ok');
        this.daveProtocolVersion = Number(d.dave_protocol_version || 0);
        this.mediaSessionId = d.media_session_id || null;

        if (this.transport === 'webrtc') {
          if (!d.sdp) {
            this.emit('fatal', new Error(`[${this.label}] Server không trả về WebRTC SDP trong SessionDescription`));
            return;
          }
          this.encryptionMode = 'webrtc_dtls_srtp';
          this.logger(
            `[${this.label}] SessionDescription WebRTC OK: video=${d.video_codec || 'H264'}, dave_v=${this.daveProtocolVersion}`
          );
          this._initDave(this.daveProtocolVersion);
          this.lastDiscordSdp = d.sdp;
          try {
            const answerSdp = buildDiscordRemoteAnswerSdp(
              d.sdp,
              this.isViewer,
              this.isViewer ? this._getRemoteSdpOptions() : {}
            );
            this._markStage('webrtc_answer_set');
            this.pc?.setRemoteDescription(answerSdp, 'answer');
            if (this.pc?.state() === 'connected') {
              this._completeWebRtcReady();
            }
          } catch (err) {
            this.logger(`[${this.label}] Lỗi áp dụng WebRTC Answer SDP: ${err.message}`);
            this.emit('fatal', err);
          }
          break;
        }

        this.encryptionMode = d.mode;
        this.secretKey = Uint8Array.from(d.secret_key || []);
        this.nonceBuffer = Buffer.alloc(this.encryptionMode === 'aead_aes256_gcm_rtpsize' ? 12 : 24);
        this.nonceCounter = 0;

        this.logger(
          `[${this.label}] SessionDescription OK: mode=${this.encryptionMode}, video=${d.video_codec || 'none'}, dave_v=${this.daveProtocolVersion}`
        );

        this._initDave(this.daveProtocolVersion);
        this.ready = true;
        this._markStage('ready');

        if (this.enableVideo && !this.isViewer) {
          this.setVideoState(
            true,
            this.videoConfig.width,
            this.videoConfig.height,
            this.videoConfig.fps,
            this.videoConfig.maxBitrate
          );
        }

        this.emit('ready', this.getStatus());
        break;
      }
      case VoiceOpcodes.Speaking: {
        if (d?.user_id) {
          this.connectedClients.add(String(d.user_id));
        }
        if (this.isViewer && Number(d?.ssrc) > 0) {
          const ssrcNum = Number(d.ssrc) >>> 0;
          const isNew = !this.remoteAudioSSRCs.has(ssrcNum);
          this.remoteAudioSSRCs.add(ssrcNum);
          if (isNew && this.transport === 'webrtc') {
            this._applyViewerRemoteSsrcsToWebRtc();
          }
        }
        break;
      }
      case VoiceOpcodes.Resumed: {
        this.ready = true;
        this.logger(`[${this.label}] Voice WS Resumed thành công!`);
        break;
      }
      case VoiceOpcodes.ClientsConnect: {
        if (Array.isArray(d?.user_ids)) {
          for (const id of d.user_ids) this.connectedClients.add(String(id));
        }
        break;
      }
      case VoiceOpcodes.ClientFlags: {
        if (d?.user_id) this.connectedClients.add(String(d.user_id));
        break;
      }
      case VoiceOpcodes.ClientDisconnect: {
        if (d?.user_id) this.connectedClients.delete(String(d.user_id));
        break;
      }
      case VoiceOpcodes.Video: {
        if (d?.user_id) {
          this.connectedClients.add(String(d.user_id));
        }
        if (this.isViewer) {
          let changed = false;
          const aSsrc = Number(d?.audio_ssrc) || 0;
          if (aSsrc > 0) {
            const normA = aSsrc >>> 0;
            if (!this.remoteAudioSSRCs.has(normA)) {
              this.remoteAudioSSRCs.add(normA);
              changed = true;
            }
          }

          const streamEntries = [];
          if (Number(d?.video_ssrc) > 0) {
            streamEntries.push({ ssrc: Number(d.video_ssrc), rtx_ssrc: Number(d?.rtx_ssrc) || 0 });
          }
          if (Array.isArray(d?.streams)) {
            for (const s of d.streams) {
              if (s && s.type !== 'audio' && Number(s.ssrc) > 0) {
                streamEntries.push({ ssrc: Number(s.ssrc), rtx_ssrc: Number(s.rtx_ssrc) || 0 });
              }
            }
          }

          const wants = { any: 100 };
          let primaryVideoSsrc = 0;
          for (const entry of streamEntries) {
            const vSsrc = entry.ssrc >>> 0;
            const rtxSsrc = entry.rtx_ssrc > 0 ? entry.rtx_ssrc >>> 0 : 0;
            if (!primaryVideoSsrc) primaryVideoSsrc = vSsrc;
            wants[String(vSsrc)] = 100;
            if (!this.remoteVideoSSRCs.includes(vSsrc)) {
              this.remoteVideoSSRCs.push(vSsrc);
            }
            if (!this.remoteVideoStreams.has(vSsrc) || this.remoteVideoStreams.get(vSsrc) !== rtxSsrc) {
              this.remoteVideoStreams.set(vSsrc, rtxSsrc);
              changed = true;
            }
          }

          if (primaryVideoSsrc > 0) {
            this._sendJson(VoiceOpcodes.MediaSinkWants, wants);
            this.logger(`[${this.label}] Viewer gửi MediaSinkWants cho video SSRC=${primaryVideoSsrc}`);
          }
          if (changed && this.transport === 'webrtc') {
            const bound = this._applyViewerRemoteSsrcsToWebRtc();
            if (bound && primaryVideoSsrc > 0) {
              this.logger(`[${this.label}] Đã gắn remote video SSRC=${primaryVideoSsrc} vào WebRTC Receiver`);
            }
          }
        }
        break;
      }
      case VoiceOpcodes.MediaSinkWants: {
        if (!this.isViewer) {
          this.logger(`[${this.label}] Nhận MediaSinkWants từ người xem -> phát Keyframe IDR`);
          this.emit('sinkWants', d);
        }
        break;
      }
      case VoiceOpcodes.DavePrepareTransition: {
        if (!this.dave) break;
        const sendReady = this.dave.prepareTransition(d);
        if (sendReady) {
          this._sendJson(VoiceOpcodes.DaveTransitionReady, { transition_id: d.transition_id });
        }
        break;
      }
      case VoiceOpcodes.DaveExecuteTransition: {
        if (!this.dave) break;
        this.dave.executeTransition(d.transition_id);
        break;
      }
      case VoiceOpcodes.DavePrepareEpoch: {
        if (!this.dave) break;
        this.dave.prepareEpoch(d);
        break;
      }
      default:
        break;
    }
  }

  _handleBinaryMessage(op, payload) {
    if (op === VoiceOpcodes.DaveMlsExternalSender) {
      this.pendingExternalSender = Buffer.from(payload);
      if (!this.dave) {
        this.logger(`[${this.label}][DAVE] Đã lưu đệm ExternalSender sớm (${payload.length}B)`);
        return;
      }
    }
    if (!this.dave) return;
    try {
      switch (op) {
        case VoiceOpcodes.DaveMlsExternalSender: {
          this.daveStats.externalSenderSet = true;
          this.dave.setExternalSender(payload);
          this.logger(`[${this.label}][DAVE] Đã nhận ExternalSender (${payload.length}B)`);
          break;
        }
        case VoiceOpcodes.DaveMlsProposals: {
          const optype = payload.length > 0 ? payload.readUInt8(0) : -1;
          const out = this.dave.processProposals(payload);
          this.daveStats.proposalsHandled += 1;
          if (out) {
            this._sendBinary(VoiceOpcodes.DaveMlsCommitWelcome, out);
            this.logger(`[${this.label}][DAVE] Đã xử lý Proposals (op=${optype}, ${payload.length}B) -> gửi Commit/Welcome (${out.length}B)`);
          } else {
            this.logger(`[${this.label}][DAVE] Nhận Proposals (op=${optype}, ${payload.length}B) -> chờ thêm đề xuất`);
          }
          break;
        }
        case VoiceOpcodes.DaveMlsAnnounceCommitTransition: {
          const { transitionId, success } = this.dave.processCommit(payload);
          if (success) this.daveStats.commitsHandled += 1;
          this.logger(`[${this.label}][DAVE] AnnounceCommit tid=${transitionId}, ok=${success}`);
          if (success && transitionId !== 0) {
            this._sendJson(VoiceOpcodes.DaveTransitionReady, { transition_id: transitionId });
          }
          break;
        }
        case VoiceOpcodes.DaveMlsWelcome: {
          const { transitionId, success } = this.dave.processWelcome(payload, this.connectedClients);
          if (success) this.daveStats.welcomesHandled += 1;
          this.logger(`[${this.label}][DAVE] Welcome tid=${transitionId}, ok=${success}`);
          if (success && transitionId !== 0) {
            this._sendJson(VoiceOpcodes.DaveTransitionReady, { transition_id: transitionId });
          }
          break;
        }
        default:
          break;
      }
    } catch (err) {
      this.logger(`[${this.label}][DAVE] Lỗi xử lý binary op=${op}: ${err.message}`);
    }
  }

  _initDave(protocolVersion) {
    if (this.dave) {
      this.dave.removeAllListeners();
      this.dave.destroy();
      this.dave = null;
    }

    const dave = new DaveSessionManager(protocolVersion, this.userId, this.daveGroupId, this.logger);
    dave.on('keyPackage', (kp) => {
      if (!this.destroyed) {
        this.daveStats.keyPackagesSent += 1;
        this._sendBinary(VoiceOpcodes.DaveMlsKeyPackage, kp);
        this.logger(`[${this.label}][DAVE] Đã gửi MLS KeyPackage (${kp.length}B, groupId=${this.daveGroupId})`);
      }
    });
    dave.on('invalidateTransition', (transitionId) => {
      if (!this.destroyed) {
        this._sendJson(VoiceOpcodes.DaveMlsInvalidCommitWelcome, { transition_id: transitionId });
        this.logger(`[${this.label}][DAVE] Báo InvalidCommitWelcome (tid=${transitionId}) để tái đồng bộ`);
      }
    });
    dave.on('transitioned', (info) => {
      this.daveStats.transitionsExecuted += 1;
      this.logger(
        `[${this.label}][DAVE] E2EE Transition hoàn tất! v=${info.protocolVersion}, ready=${info.ready}, canEncrypt=${info.canEncrypt}, status=${info.sessionStatus}, privacy=${info.privacyCode || 'none'}`
      );
      this.emit('daveReady', info);
    });

    this.dave = dave;
    if (this.pendingExternalSender) {
      this.daveStats.externalSenderSet = true;
      dave.externalSender = Buffer.from(this.pendingExternalSender);
    }
    dave.reinit();
  }

  _clearDisconnectTimer() {
    if (this.disconnectGraceTimer) {
      clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = null;
    }
  }

  _closeWebRtc() {
    this._clearDisconnectTimer();
    if (this.pc) {
      try {
        this.pc.close();
      } catch {}
      this.pc = null;
    }
    this.audioTrack = null;
    this.videoTrack = null;
    this.audioPacketizer = null;
    this.videoPacketizer = null;
    this.videoPacer = null;
  }

  _completeWebRtcReady() {
    if (this.destroyed || this.ready) return;
    this.ready = true;
    this._markStage('ready');
    this.logger(`[${this.label}] ✅ WebRTC DTLS-SRTP Connected! (state=${this.pc?.state()})`);
    if (this.enableVideo && !this.isViewer) {
      this.setVideoState(
        true,
        this.videoConfig.width,
        this.videoConfig.height,
        this.videoConfig.fps,
        this.videoConfig.maxBitrate
      );
    }
    this.emit('ready', this.getStatus());
  }

  _performWebRtcHandshake() {
    this._closeWebRtc();
    this._markStage('webrtc_init');

    const audioDef = new ndc.Audio('0', 'SendRecv');
    audioDef.addOpusCodec(RTP_OPUS_PAYLOAD_TYPE);
    if (this.audioSsrc) {
      audioDef.addSSRC(this.audioSsrc >>> 0, 'discord-audio', 'stream-audio', 'audio0');
    }

    const videoDef = new ndc.Video('1', 'SendRecv');
    for (const c of CODEC_PAYLOAD_TYPES.filter((el) => el.type === 'video')) {
      switch (c.name) {
        case 'H264':
          videoDef.addH264Codec(c.payload_type);
          break;
        case 'H265':
          videoDef.addH265Codec(c.payload_type);
          break;
        case 'VP8':
          videoDef.addVP8Codec(c.payload_type);
          break;
        case 'VP9':
          videoDef.addVP9Codec(c.payload_type);
          break;
        case 'AV1':
          videoDef.addAV1Codec(c.payload_type);
          break;
        default:
          break;
      }
      videoDef.addRTXCodec(c.rtx_payload_type, c.payload_type, c.clockRate);
    }
    if (this.videoSsrc) {
      videoDef.addSSRC(this.videoSsrc >>> 0, 'discord-video', 'stream-video', 'video1');
      if (this.videoRtxSsrc && this.videoRtxSsrc !== this.videoSsrc) {
        videoDef.addRtxSSRC(this.videoSsrc >>> 0, this.videoRtxSsrc >>> 0, 'discord-video');
      }
    }

    const pc = new ndc.PeerConnection('', {
      iceServers: this.iceServers,
    });
    this.pc = pc;
    this.audioTrack = pc.addTrack(audioDef);
    this.videoTrack = pc.addTrack(videoDef);

    // Attach RTP/RTCP/NACK/SR/PLI/Pacing chain matching Discord-video-stream v7
    const rtpConfigAudio = new ndc.RtpPacketizationConfig(
      this.audioSsrc >>> 0,
      '',
      RTP_OPUS_PAYLOAD_TYPE,
      48000
    );
    rtpConfigAudio.playoutDelayId = 5;
    rtpConfigAudio.playoutDelayMin = 0;
    rtpConfigAudio.playoutDelayMax = 1;
    this.audioPacketizer = new ndc.RtpPacketizer(rtpConfigAudio);
    this.audioPacketizer.addToChain(new ndc.RtcpSrReporter(rtpConfigAudio));
    this.audioPacketizer.addToChain(new ndc.RtcpNackResponder());
    this.audioTrack.setMediaHandler(this.audioPacketizer);

    if (this.isViewer) {
      this.videoTrack.setMediaHandler(new ndc.RtcpReceivingSession());
      this.videoTrack.onMessage((msg) => {
        this.udpPacketsReceived++;
        this.videoPacketsReceived++;
        if (!this.loggedFirstRxVideo) {
          this.loggedFirstRxVideo = true;
          this.logger(
            `[${this.label}] ✅ Đã nhận gói SRTP Video đầu tiên từ Discord SFU (${msg ? msg.length : 0}B)`
          );
          this.emit('firstVideoPacket', { bytes: msg ? msg.length : 0 });
        }
      });
    } else if (this.enableVideo) {
      const rtpConfigVideo = new ndc.RtpPacketizationConfig(
        this.videoSsrc >>> 0,
        '',
        RTP_H264_PAYLOAD_TYPE,
        90000
      );
      rtpConfigVideo.playoutDelayId = 5;
      rtpConfigVideo.playoutDelayMin = 0;
      rtpConfigVideo.playoutDelayMax = 10;
      this.videoPacketizer = new ndc.H264RtpPacketizer('StartSequence', rtpConfigVideo);
      this.videoPacketizer.addToChain(new ndc.RtcpSrReporter(rtpConfigVideo));
      this.videoPacketizer.addToChain(new ndc.RtcpNackResponder());
      this.videoPacketizer.addToChain(
        new ndc.PliHandler(() => {
          this.emit('rtcpFeedback', 'PLI');
        })
      );
      this.videoPacer = new ndc.PacingHandler(10 * 1000 * 1000, 2);
      this.videoPacketizer.addToChain(this.videoPacer);
      this.videoTrack.setMediaHandler(this.videoPacketizer);
    }

    pc.onStateChange((state) => {
      if (this.destroyed || this.closedIntentionally) return;
      this._markStage(`webrtc_${state}`);
      if (state === 'connected') {
        this._clearDisconnectTimer();
        this._completeWebRtcReady();
      } else if (state === 'disconnected') {
        if (!this.ready || this.disconnectGraceTimer) return;
        this.logger(`[${this.label}] WebRTC ICE tạm gián đoạn (state=disconnected), chờ phục hồi tối đa 10s...`);
        this.disconnectGraceTimer = setTimeout(() => {
          this.disconnectGraceTimer = null;
          if (this.destroyed || this.closedIntentionally || !this.ready) return;
          this.ready = false;
          this.logger(`[${this.label}] WebRTC quá thời gian gián đoạn 10s -> phát tín hiệu đóng để kết nối lại`);
          this.emit('close', { code: 4016, reason: 'webrtc_disconnected_timeout' });
        }, 10000);
      } else if (state === 'failed' || state === 'closed') {
        this._clearDisconnectTimer();
        const reasonStr = `webrtc_${state}`;
        const err = new Error(`[${this.label}] WebRTC ICE/DTLS-SRTP ngắt kết nối (${reasonStr})`);
        this.logger(err.message);
        if (!this.ready) {
          this.emit('fatal', err);
        } else {
          this.ready = false;
          this.emit('close', { code: state === 'failed' ? 4016 : 1006, reason: reasonStr });
        }
      }
    });

    let offerSent = false;
    let latestLocalSdp = null;
    let gatherTimer = null;

    const sendOffer = (sdpToUse) => {
      if (this.destroyed || offerSent || !sdpToUse) return;
      offerSent = true;
      if (gatherTimer) {
        clearTimeout(gatherTimer);
        gatherTimer = null;
      }
      this._markStage('select_protocol_sent');
      this.rtcConnectionId = crypto.randomUUID();
      this._sendJson(VoiceOpcodes.SelectProtocol, {
        protocol: 'webrtc',
        codecs: CODEC_PAYLOAD_TYPES,
        data: sdpToUse,
        sdp: sdpToUse,
        rtc_connection_id: this.rtcConnectionId,
      });
    };

    pc.onLocalDescription((sdp) => {
      latestLocalSdp = sdp;
      if (!gatherTimer) {
        gatherTimer = setTimeout(() => {
          const full = pc.localDescription()?.sdp || latestLocalSdp;
          sendOffer(full);
        }, 1200);
      }
    });

    pc.onGatheringStateChange((gState) => {
      if (gState === 'complete') {
        const full = pc.localDescription()?.sdp || latestLocalSdp;
        sendOffer(full);
      }
    });

    pc.setLocalDescription();
  }

  _closeUdp() {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.udp) {
      try {
        this.udp.removeAllListeners();
        this.udp.close();
      } catch {}
      this.udp = null;
    }
  }

  _performUdpHandshake(chosenMode) {
    return new Promise((resolve, reject) => {
      this._closeUdp();
      this._markStage('udp_creating');
      const socket = dgram.createSocket('udp4');
      this.udp = socket;

      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(err);
      };

      const timeout = setTimeout(() => {
        fail(
          new Error(
            `UDP IP Discovery timeout sau 5000ms tới ${this.remoteIp}:${this.remotePort} (bước: ${this.stage}; mạng/Render có thể đang chặn UDP outbound)`
          )
        );
      }, 5000);

      socket.on('error', (err) => fail(err));

      const onDiscovery = (msg) => {
        if (msg.length < 74 || msg.readUInt16BE(0) !== 2) return;
        const nulIdx = msg.indexOf(0, 8);
        const end = nulIdx > 8 ? nulIdx : 72;
        const ip = msg.subarray(8, end).toString('utf8').trim();
        const port = msg.readUInt16BE(msg.length - 2);
        if (!net.isIPv4(ip)) return;

        socket.off('message', onDiscovery);
        settled = true;
        clearTimeout(timeout);

        this.localIp = ip;
        this.localPort = port;
        this._markStage('udp_discovery_ok');
        this.logger(`[${this.label}] UDP IP Discovery thành công: ${ip}:${port}`);

        const selectPayload = {
          protocol: 'udp',
          codecs: [
            { name: 'opus', type: 'audio', priority: 1000, payload_type: RTP_OPUS_PAYLOAD_TYPE },
            {
              name: 'H264',
              type: 'video',
              priority: 1000,
              payload_type: RTP_H264_PAYLOAD_TYPE,
              rtx_payload_type: RTP_H264_RTX_PAYLOAD_TYPE,
              encode: true,
              decode: true,
            },
            {
              name: 'H265',
              type: 'video',
              priority: 1000,
              payload_type: RTP_H265_PAYLOAD_TYPE,
              rtx_payload_type: RTP_H265_RTX_PAYLOAD_TYPE,
              encode: true,
              decode: true,
            },
            {
              name: 'VP8',
              type: 'video',
              priority: 1000,
              payload_type: RTP_VP8_PAYLOAD_TYPE,
              rtx_payload_type: RTP_VP8_RTX_PAYLOAD_TYPE,
              encode: true,
              decode: true,
            },
            {
              name: 'VP9',
              type: 'video',
              priority: 1000,
              payload_type: RTP_VP9_PAYLOAD_TYPE,
              rtx_payload_type: RTP_VP9_RTX_PAYLOAD_TYPE,
              encode: true,
              decode: true,
            },
            {
              name: 'AV1',
              type: 'video',
              priority: 1000,
              payload_type: RTP_AV1_PAYLOAD_TYPE,
              rtx_payload_type: RTP_AV1_RTX_PAYLOAD_TYPE,
              encode: true,
              decode: true,
            },
          ],
          data: {
            address: ip,
            port,
            mode: chosenMode,
          },
        };

        this._markStage('select_protocol_sent');
        this._sendJson(VoiceOpcodes.SelectProtocol, selectPayload);

        socket.on('message', (pkt) => this._onUdpMessage(pkt));

        const kaBuf = Buffer.alloc(8);
        const sendKeepAlive = () => {
          if (this.destroyed || !this.udp) return;
          this.keepAliveCounter = (this.keepAliveCounter + 1) >>> 0;
          kaBuf.writeUInt32LE(this.keepAliveCounter, 0);
          try {
            this.udp.send(kaBuf, this.remotePort, this.remoteIp);
          } catch {}
        };
        sendKeepAlive();
        this.keepAliveTimer = setInterval(sendKeepAlive, 5000);
        resolve({ ip, port });
      };

      socket.on('message', onDiscovery);

      socket.once('listening', () => {
        if (this.destroyed || settled) return;
        const req = Buffer.alloc(74);
        req.writeUInt16BE(1, 0);
        req.writeUInt16BE(70, 2);
        req.writeUInt32BE(this.audioSsrc >>> 0, 4);
        this._markStage('udp_discovery_sent');
        this.logger(`[${this.label}] Đang gửi UDP IP Discovery tới ${this.remoteIp}:${this.remotePort}...`);
        socket.send(req, this.remotePort, this.remoteIp, (err) => {
          if (err) fail(err);
        });
      });

      socket.bind(0);
    });
  }

  setSpeaking(flags = 1) {
    if (!this.ready || this.destroyed) return;
    if (this.speakingFlags === flags) return;
    this.speakingFlags = flags;
    this._sendJson(VoiceOpcodes.Speaking, {
      speaking: flags,
      delay: 0,
      ssrc: this.audioSsrc,
    });
  }

  setVideoState(active = true, width = 1280, height = 720, framerate = 30, maxBitrate = 2500000) {
    if (!this.ready || this.destroyed) return;
    this._sendJson(VoiceOpcodes.Video, {
      audio_ssrc: this.audioSsrc,
      video_ssrc: active ? this.videoSsrc : 0,
      rtx_ssrc: active ? this.videoRtxSsrc : 0,
      streams: [
        {
          type: 'video',
          rid: '100',
          ssrc: this.videoSsrc,
          rtx_ssrc: this.videoRtxSsrc,
          active: Boolean(active),
          quality: 100,
          max_bitrate: maxBitrate,
          max_framerate: framerate,
          max_resolution: {
            type: 'fixed',
            width,
            height,
          },
        },
      ],
    });
  }

  _onUdpMessage(msg) {
    if (this.destroyed || !msg || msg.length < 12) return;
    this.udpPacketsReceived++;

    // RTCP packet range (200..206)
    if (msg[1] >= 200 && msg[1] <= 206) {
      if (!this.isViewer && (msg[1] === 205 || msg[1] === 206)) {
        this.emit('rtcpFeedback', msg[1]);
      }
      return;
    }

    const pt = msg[1] & 0x7f;
    if (pt >= RTP_H264_PAYLOAD_TYPE && pt <= RTP_AV1_RTX_PAYLOAD_TYPE) {
      this.videoPacketsReceived++;
      if (!this.loggedFirstRxVideo) {
        this.loggedFirstRxVideo = true;
        const rxSsrc = msg.readUInt32BE(8);
        this.logger(
          `[${this.label}] ✅ Đã nhận gói RTP Video thực tế từ Discord SFU (PT=${pt}, SSRC=${rxSsrc}, ${msg.length}B)`
        );
        this.emit('firstVideoPacket', { pt, ssrc: rxSsrc, bytes: msg.length });
      }
    }
  }

  sendRtcpSenderReport(ssrc, rtpTimestamp, packetCount, octetCount) {
    if (!this.ready || !this.udp || !this.secretKey || !this.encryptionMode || this.destroyed || !ssrc) {
      return false;
    }
    const rtcp = Buffer.allocUnsafe(28);
    rtcp[0] = 0x80; // v=2, p=0, rc=0
    rtcp[1] = 0xc8; // PT=200 (Sender Report)
    rtcp[2] = 0x00;
    rtcp[3] = 0x06; // 6 32-bit words following = 24 bytes
    rtcp.writeUInt32BE(ssrc >>> 0, 4);

    const ntpSec = Date.now() / 1000 + NTP_EPOCH_OFFSET_SEC;
    const ntpMsw = Math.floor(ntpSec) >>> 0;
    const ntpLsw = Math.round((ntpSec - Math.floor(ntpSec)) * 0x100000000) >>> 0;
    rtcp.writeUInt32BE(ntpMsw, 8);
    rtcp.writeUInt32BE(ntpLsw, 12);
    rtcp.writeUInt32BE(rtpTimestamp >>> 0, 16);
    rtcp.writeUInt32BE(packetCount >>> 0, 20);
    rtcp.writeUInt32BE(octetCount >>> 0, 24);

    this.nonceCounter = (this.nonceCounter + 1) >>> 0;
    if (this.nonceCounter > MAX_COUNTER_32) this.nonceCounter = 1;

    const wire = sealRtpPacketRtpSize(rtcp, this.encryptionMode, this.secretKey, this.nonceCounter, this.nonceBuffer);
    try {
      this.udp.send(wire, this.remotePort, this.remoteIp);
      this.udpPacketsSent++;
      return true;
    } catch {
      return false;
    }
  }

  sendMediaSinkWants(wantsObj) {
    if (!this.ready || this.destroyed) return;
    this._sendJson(VoiceOpcodes.MediaSinkWants, wantsObj);
  }

  sendOpusFrame(opusFrame = OPUS_SILENCE_FRAME) {
    if (!this.ready || this.destroyed) return false;

    if (this.transport === 'webrtc') {
      if (!this.audioTrack || !this.audioPacketizer || this.pc?.state() !== 'connected' || !this.audioTrack.isOpen()) {
        return false;
      }
      const e2eePayload = this.dave ? this.dave.encryptOpus(opusFrame) : opusFrame;
      if (!e2eePayload) return false;
      try {
        this.audioTrack.sendMessageBinary(e2eePayload);
        this.audioPacketizer.rtpConfig.timestamp = (this.audioPacketizer.rtpConfig.timestamp + 960) >>> 0;
        this.audioFramesSent++;
        this.udpPacketsSent++;
        return true;
      } catch {
        return false;
      }
    }

    if (!this.udp || !this.secretKey || !this.encryptionMode) {
      return false;
    }

    const e2eePayload = this.dave ? this.dave.encryptOpus(opusFrame) : opusFrame;
    if (!e2eePayload) {
      return false;
    }

    const currentTs = this.audioTimestamp >>> 0;
    const header = Buffer.alloc(12);
    header[0] = 0x80;
    header[1] = RTP_OPUS_PAYLOAD_TYPE;
    header.writeUInt16BE(this.audioSeq & 0xffff, 2);
    header.writeUInt32BE(currentTs, 4);
    header.writeUInt32BE(this.audioSsrc >>> 0, 8);

    this.audioSeq = (this.audioSeq + 1) & 0xffff;
    this.audioTimestamp = (this.audioTimestamp + 960) >>> 0;
    this.nonceCounter = (this.nonceCounter + 1) >>> 0;
    if (this.nonceCounter > MAX_COUNTER_32) this.nonceCounter = 1;

    const rtp = Buffer.concat([header, e2eePayload]);
    const wire = sealRtpPacketRtpSize(rtp, this.encryptionMode, this.secretKey, this.nonceCounter, this.nonceBuffer);

    try {
      this.udp.send(wire, this.remotePort, this.remoteIp);
      this.audioFramesSent++;
      this.audioBytesSent = (this.audioBytesSent + wire.length) >>> 0;
      this.udpPacketsSent++;
      const now = Date.now();
      if (now - this.lastAudioSrAt >= 1000) {
        this.lastAudioSrAt = now;
        this.sendRtcpSenderReport(this.audioSsrc, currentTs, this.audioFramesSent, this.audioBytesSent);
      }
      return true;
    } catch {
      return false;
    }
  }

  sendH264AccessUnit(annexBFrame, fps = 30) {
    if (!this.ready || this.destroyed) return false;

    if (this.transport === 'webrtc') {
      if (!this.videoTrack || !this.videoPacketizer || this.pc?.state() !== 'connected' || !this.videoTrack.isOpen()) {
        return false;
      }
      const e2eeFrame = this.dave ? this.dave.encryptVideoH264(annexBFrame) : annexBFrame;
      if (!e2eeFrame) return false;

      const timestampInc = Math.round(90000 / Math.max(1, fps));
      try {
        this.videoTrack.sendMessageBinary(e2eeFrame);
        this.videoPacketizer.rtpConfig.timestamp =
          (this.videoPacketizer.rtpConfig.timestamp + timestampInc) >>> 0;
        this.videoFramesSent++;
        this.udpPacketsSent += Math.max(1, Math.ceil(e2eeFrame.length / MTU_PAYLOAD_BYTES));
        return true;
      } catch {
        return false;
      }
    }

    if (!this.udp || !this.secretKey || !this.encryptionMode) {
      return false;
    }

    const e2eeFrame = this.dave ? this.dave.encryptVideoH264(annexBFrame) : annexBFrame;
    if (!e2eeFrame) {
      return false;
    }

    const nalus = splitAnnexBNalus(e2eeFrame);
    if (nalus.length === 0) return false;

    const timestampInc = Math.round(90000 / Math.max(1, fps));
    const currentTimestamp = this.videoTimestamp >>> 0;
    this.videoTimestamp = (this.videoTimestamp + timestampInc) >>> 0;

    let sentAny = false;
    for (let nIdx = 0; nIdx < nalus.length; nIdx++) {
      const isLastNalu = nIdx === nalus.length - 1;
      const frags = packetizeH264Nalu(nalus[nIdx], MTU_PAYLOAD_BYTES);

      for (let fIdx = 0; fIdx < frags.length; fIdx++) {
        const isLastPktOfFrame = isLastNalu && fIdx === frags.length - 1;

        // 12-byte RTP header + 4-byte 0xBEDE extension preamble + 4-byte playout-delay body
        const headerAndExt = Buffer.alloc(20);
        headerAndExt[0] = 0x90; // Version 2 + Extension bit X=1
        headerAndExt[1] = (isLastPktOfFrame ? 0x80 : 0x00) | RTP_H264_PAYLOAD_TYPE;
        headerAndExt.writeUInt16BE(this.videoSeq & 0xffff, 2);
        headerAndExt.writeUInt32BE(currentTimestamp, 4);
        headerAndExt.writeUInt32BE(this.videoSsrc >>> 0, 8);
        // 4-byte extension preamble (0xBEDE, len = 1 word = 4 bytes) -> UNENCRYPTED (part of AAD)
        headerAndExt[12] = 0xbe;
        headerAndExt[13] = 0xde;
        headerAndExt[14] = 0x00;
        headerAndExt[15] = 0x01;
        // 4-byte playout-delay extension element (ID=5, len-1=2 -> 0x52, min=0, max=10) -> ENCRYPTED with payload
        headerAndExt[16] = 0x52;
        headerAndExt[17] = 0x00;
        headerAndExt[18] = 0x00;
        headerAndExt[19] = 0x0a;

        this.videoSeq = (this.videoSeq + 1) & 0xffff;
        this.nonceCounter = (this.nonceCounter + 1) >>> 0;
        if (this.nonceCounter > MAX_COUNTER_32) this.nonceCounter = 1;

        const rtp = Buffer.concat([headerAndExt, frags[fIdx]]);
        const wire = sealRtpPacketRtpSize(rtp, this.encryptionMode, this.secretKey, this.nonceCounter, this.nonceBuffer);

        try {
          this.udp.send(wire, this.remotePort, this.remoteIp);
          this.udpPacketsSent++;
          this.videoPacketsSent++;
          this.videoBytesSent = (this.videoBytesSent + wire.length) >>> 0;
          sentAny = true;
        } catch {
          return sentAny;
        }
      }
    }

    if (sentAny) {
      this.videoFramesSent++;
      const now = Date.now();
      if (now - this.lastVideoSrAt >= 1000) {
        this.lastVideoSrAt = now;
        this.sendRtcpSenderReport(this.videoSsrc, currentTimestamp, this.videoPacketsSent, this.videoBytesSent);
      }
    }
    return sentAny;
  }

  destroy() {
    this.closedIntentionally = true;
    this.destroyed = true;
    this.ready = false;
    this._clearHeartbeat();
    this._closeWebRtc();
    this._closeUdp();
    if (this.dave) {
      this.dave.destroy();
      this.dave = null;
    }
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.close(1000);
      } catch {}
      this.ws = null;
    }
  }
}

module.exports = {
  VoiceOpcodes,
  SUPPORTED_ENCRYPTION_MODES,
  RTP_OPUS_PAYLOAD_TYPE,
  RTP_H264_PAYLOAD_TYPE,
  RTP_H264_RTX_PAYLOAD_TYPE,
  OPUS_SILENCE_FRAME,
  getMaxDaveProtocolVersion,
  chooseEncryptionMode,
  hChaCha20,
  sealXChaCha20Poly1305,
  openXChaCha20Poly1305,
  getUnencryptedRtpPrefixLength,
  sealRtpPacketRtpSize,
  openRtpPacketRtpSize,
  splitAnnexBNalus,
  extractAccessUnitsFromH264Stream,
  packetizeH264Nalu,
  buildDiscordRemoteAnswerSdp,
  DaveSessionManager,
  DaveVoiceConnection,
};
