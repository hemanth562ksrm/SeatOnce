const { z } = require('zod');
const { isLocalDatabaseUrl } = require('./db');

const configSchema = z.object({
  DATABASE_URL: z.string().trim().min(1, 'DATABASE_URL is required'),
  JWT_SECRET: z.string().trim().min(1, 'JWT_SECRET is required'),
  HOLD_TTL_SECONDS: z.coerce.number().positive().default(120),
  MAX_PER_HOLD: z.coerce.number().int().positive().default(10),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(10),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  SWEEPER_INTERVAL_MS: z.coerce.number().int().min(1000).default(12000),
  PG_POOL_MAX: z.coerce.number().int().min(1).default(25),
  ADMIN_INVITE_CODE: z.string().trim().optional(),
  CORS_ORIGIN: z.string().trim().optional(),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(10).default(500),
  RESET_TOKEN_TTL_MINUTES: z.coerce.number().positive().default(15),
  FRONTEND_URL: z.string().trim().optional(),
  APP_BASE_URL: z.string().trim().optional(),
  SMTP_HOST: z.string().trim().optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: z.string().trim().optional(),
  SMTP_USER: z.string().trim().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().trim().default('SeatOnce <no-reply@seatonce.local>'),
  RESEND_API_KEY: z.string().trim().optional(),
  BREVO_API_KEY: z.string().trim().optional(),
  MAIL_WEBHOOK_URL: z.string().trim().optional(),
  MAIL_WEBHOOK_SECRET: z.string().trim().optional(),
});

function loadConfig(env = process.env) {
  const parsed = configSchema.safeParse({
    DATABASE_URL: env.DATABASE_URL,
    JWT_SECRET: env.JWT_SECRET,
    HOLD_TTL_SECONDS: env.HOLD_TTL_SECONDS || undefined,
    MAX_PER_HOLD: env.MAX_PER_HOLD || undefined,
    BCRYPT_ROUNDS: env.BCRYPT_ROUNDS || undefined,
    PORT: env.PORT || undefined,
    SWEEPER_INTERVAL_MS: env.SWEEPER_INTERVAL_MS || undefined,
    PG_POOL_MAX: env.PG_POOL_MAX || undefined,
    ADMIN_INVITE_CODE: env.ADMIN_INVITE_CODE || undefined,
    CORS_ORIGIN: env.CORS_ORIGIN || undefined,
    AUTH_RATE_LIMIT_MAX: env.AUTH_RATE_LIMIT_MAX || undefined,
    RESET_TOKEN_TTL_MINUTES: env.RESET_TOKEN_TTL_MINUTES || undefined,
    FRONTEND_URL: env.FRONTEND_URL || undefined,
    APP_BASE_URL: env.APP_BASE_URL || undefined,
    SMTP_HOST: env.SMTP_HOST || undefined,
    SMTP_PORT: env.SMTP_PORT || undefined,
    SMTP_SECURE: env.SMTP_SECURE || undefined,
    SMTP_USER: env.SMTP_USER || undefined,
    SMTP_PASS: env.SMTP_PASS || undefined,
    SMTP_FROM: env.SMTP_FROM || undefined,
    RESEND_API_KEY: env.RESEND_API_KEY || undefined,
    BREVO_API_KEY: env.BREVO_API_KEY || undefined,
    MAIL_WEBHOOK_URL: env.MAIL_WEBHOOK_URL || undefined,
    MAIL_WEBHOOK_SECRET: env.MAIL_WEBHOOK_SECRET || undefined,
  });

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid configuration: ${details}`);
  }

  if (env.NODE_ENV === 'production' && isLocalDatabaseUrl(parsed.data.DATABASE_URL)) {
    throw new Error(
      'Invalid configuration: Production DATABASE_URL cannot point to localhost or 127.0.0.1'
    );
  }

  const frontendUrl = parsed.data.FRONTEND_URL || parsed.data.APP_BASE_URL || '';
  const smtpPort = parsed.data.SMTP_PORT;
  const smtpSecure =
    parsed.data.SMTP_SECURE !== undefined
      ? String(parsed.data.SMTP_SECURE).toLowerCase() === 'true'
      : smtpPort === 465;

  return {
    databaseUrl: parsed.data.DATABASE_URL,
    jwtSecret: parsed.data.JWT_SECRET,
    holdTtlSeconds: parsed.data.HOLD_TTL_SECONDS,
    maxPerHold: parsed.data.MAX_PER_HOLD,
    bcryptRounds: parsed.data.BCRYPT_ROUNDS,
    port: parsed.data.PORT,
    sweeperIntervalMs: parsed.data.SWEEPER_INTERVAL_MS,
    pgPoolMax: parsed.data.PG_POOL_MAX,
    adminInviteCode: parsed.data.ADMIN_INVITE_CODE || '',
    corsOrigin: parsed.data.CORS_ORIGIN || '',
    authRateLimitMax: parsed.data.AUTH_RATE_LIMIT_MAX,
    resetTokenTtlMinutes: parsed.data.RESET_TOKEN_TTL_MINUTES,
    frontendUrl,
    appBaseUrl: frontendUrl,
    smtp: {
      host: parsed.data.SMTP_HOST || '',
      port: smtpPort,
      secure: smtpSecure,
      user: parsed.data.SMTP_USER || '',
      pass: parsed.data.SMTP_PASS || '',
      from: parsed.data.SMTP_FROM,
    },
    resendApiKey: parsed.data.RESEND_API_KEY || '',
    brevoApiKey: parsed.data.BREVO_API_KEY || '',
    mailWebhookUrl: parsed.data.MAIL_WEBHOOK_URL || '',
    mailWebhookSecret: parsed.data.MAIL_WEBHOOK_SECRET || '',
  };
}

module.exports = { loadConfig };
