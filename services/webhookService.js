const axios = require('axios');

const ALLOWED_DISCORD_WEBHOOK_HOSTS = new Set([
  'discord.com',
  'discordapp.com',
  'ptb.discord.com',
  'canary.discord.com',
]);

const WEBHOOK_PATH_RE = /^\/api\/(?:v\d+\/)?webhooks\/(\d{15,22})\/([A-Za-z0-9._-]{10,160})$/;

function validateDiscordWebhookUrl(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input) return null;

  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error('URL Discord Webhook không hợp lệ.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Discord Webhook bắt buộc phải dùng giao thức HTTPS.');
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_DISCORD_WEBHOOK_HOSTS.has(host)) {
    throw new Error('Chỉ chấp nhận tên miền Webhook chính thức của Discord (discord.com / discordapp.com).');
  }

  const match = WEBHOOK_PATH_RE.exec(parsed.pathname);
  if (!match) {
    throw new Error('Định dạng đường dẫn Webhook không hợp lệ (cần dạng https://discord.com/api/webhooks/ID/TOKEN).');
  }

  const [, webhookId, webhookToken] = match;
  return `https://${host}/api/webhooks/${webhookId}/${webhookToken}`;
}

function maskWebhookUrl(rawUrl) {
  try {
    const clean = validateDiscordWebhookUrl(rawUrl);
    if (!clean) return '';
    const parsed = new URL(clean);
    const match = WEBHOOK_PATH_RE.exec(parsed.pathname);
    if (!match) return '';
    const [, webhookId, webhookToken] = match;
    const tail = webhookToken.slice(-4);
    return `https://${parsed.hostname}/api/webhooks/${webhookId}/••••${tail}`;
  } catch {
    return '';
  }
}

const DEFAULT_EVENTS = {
  questCompleted: true,
  tokenExpired: true,
  questRestricted: true,
  streamAlert: true,
};

class WebhookService {
  constructor({ webUserId, storage = null, initialConfig = {}, httpClient = null, onLog = null } = {}) {
    this.webUserId = webUserId || 'default';
    this.storage = storage || null;
    this.http = httpClient || axios;
    this.onLog = onLog || null;

    this.enabled = Boolean(initialConfig?.enabled);
    this.webhookUrl = null;
    if (initialConfig?.webhookUrlEnc) {
      try {
        this.webhookUrl = validateDiscordWebhookUrl(initialConfig.webhookUrlEnc);
      } catch {
        this.webhookUrl = null;
      }
    }
    this.events = {
      ...DEFAULT_EVENTS,
      ...(initialConfig?.events && typeof initialConfig.events === 'object' ? initialConfig.events : {}),
    };

    this.lastSentByKey = new Map();
  }

  log(message, level = 'INFO') {
    if (this.onLog) this.onLog(message, level);
  }

  getSafeConfig() {
    return {
      enabled: Boolean(this.enabled && this.webhookUrl),
      hasWebhook: Boolean(this.webhookUrl),
      maskedUrl: this.webhookUrl ? maskWebhookUrl(this.webhookUrl) : '',
      events: { ...this.events },
    };
  }

  async updateConfig({ webhookUrl, clearWebhook = false, enabled, events } = {}) {
    let nextUrl = this.webhookUrl;
    if (clearWebhook) {
      nextUrl = null;
    } else if (webhookUrl !== undefined) {
      const trimmed = String(webhookUrl || '').trim();
      nextUrl = trimmed ? validateDiscordWebhookUrl(trimmed) : null;
    }

    const nextEvents = {
      ...this.events,
      ...(events && typeof events === 'object'
        ? {
            questCompleted: events.questCompleted !== undefined ? Boolean(events.questCompleted) : this.events.questCompleted,
            tokenExpired: events.tokenExpired !== undefined ? Boolean(events.tokenExpired) : this.events.tokenExpired,
            questRestricted: events.questRestricted !== undefined ? Boolean(events.questRestricted) : this.events.questRestricted,
            streamAlert: events.streamAlert !== undefined ? Boolean(events.streamAlert) : this.events.streamAlert,
          }
        : {}),
    };

    const nextEnabled = nextUrl
      ? (enabled !== undefined ? Boolean(enabled) : (webhookUrl !== undefined ? true : this.enabled))
      : false;

    this.webhookUrl = nextUrl;
    this.enabled = nextEnabled;
    this.events = nextEvents;

    if (this.storage && this.webUserId) {
      await this.storage.updateUserRuntimePrefs(this.webUserId, {
        notifications: {
          enabled: this.enabled,
          webhookUrlEnc: this.webhookUrl || null,
          events: { ...this.events },
        },
      });
    }

    return this.getSafeConfig();
  }

  async notify({
    eventType = 'questCompleted',
    dedupeKey = null,
    cooldownMs = 120000,
    title,
    description,
    color = 0xfcee0a,
    fields = [],
  }) {
    if (!this.enabled || !this.webhookUrl) return { skipped: true, reason: 'disabled' };
    if (eventType && this.events[eventType] === false) {
      return { skipped: true, reason: 'event_muted' };
    }

    const now = Date.now();
    if (dedupeKey && cooldownMs > 0) {
      const prevAt = this.lastSentByKey.get(dedupeKey) || 0;
      if (now - prevAt < cooldownMs) {
        return { skipped: true, reason: 'cooldown' };
      }
      this.lastSentByKey.set(dedupeKey, now);
    }

    const payload = {
      username: 'Night City HUD // Mission Control',
      embeds: [
        {
          title: String(title || 'Discord Mission Control Alert').slice(0, 256),
          description: String(description || '').slice(0, 2000),
          color,
          fields: (fields || []).slice(0, 10).map((f) => ({
            name: String(f.name || '').slice(0, 256),
            value: String(f.value || '--').slice(0, 1024),
            inline: Boolean(f.inline),
          })),
          footer: { text: 'SAMURAI // Discord Mission Control Suite v6.0' },
          timestamp: new Date(now).toISOString(),
        },
      ],
    };

    try {
      const res = await this.http.post(this.webhookUrl, payload, {
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'SAMURAI-MissionControl/6.0',
        },
        timeout: 6000,
      });
      this.log(`🔔 Đã gửi thông báo Discord Webhook (${eventType}) -> HTTP ${res.status}.`, 'INFO');
      return { success: true, status: res.status };
    } catch (err) {
      const status = err.response?.status;
      this.log(`⚠️ Gửi Discord Webhook thất bại (${status || err.message}).`, 'WARN');
      return { success: false, status, message: err.message };
    }
  }

  async sendTest() {
    if (!this.webhookUrl) {
      throw new Error('Chưa cấu hình URL Discord Webhook.');
    }

    const wasEnabled = this.enabled;
    const res = await this.http.post(
      this.webhookUrl,
      {
        username: 'Night City HUD // Mission Control',
        embeds: [
          {
            title: '⚡ KẾT NỐI WEBHOOK THÀNH CÔNG // v6.0 SAMURAI',
            description:
              'Hệ thống cảnh báo qua Discord Webhook đã sẵn sàng. Bạn sẽ nhận thông báo tức thì khi cày xong Quest Orbs, Token 401 hoặc Stream Nick Phụ gặp sự cố.',
            color: 0xe6192e,
            fields: [
              {
                name: 'Trạng thái kích hoạt',
                value: wasEnabled ? '🟢 Đang BẬT' : '🟡 Đã lưu URL (nhớ gạt BẬT để nhận tự động)',
                inline: true,
              },
            ],
            footer: { text: 'SAMURAI // Discord Mission Control Suite v6.0' },
            timestamp: new Date().toISOString(),
          },
        ],
      },
      {
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'SAMURAI-MissionControl/6.0',
        },
        timeout: 6000,
      }
    );
    return { success: true, status: res.status };
  }
}

module.exports = {
  WebhookService,
  validateDiscordWebhookUrl,
  maskWebhookUrl,
  DEFAULT_EVENTS,
};
