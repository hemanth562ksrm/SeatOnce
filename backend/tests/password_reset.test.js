const net = require('net');
const request = require('supertest');
const {
  createTestPool,
  resetDb,
  buildTestApp,
  signupUser,
  signupAdmin,
} = require('./helpers/dbHelper');
const { hashResetToken } = require('../src/routes/auth');
const { createEmailService } = require('../src/services/emailService');

describe('Forgot Password and Reset Password Flow', () => {
  let pool;

  beforeAll(() => {
    pool = createTestPool(10);
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await resetDb(pool);
  });

  async function loginUser(app, email, password) {
    const res = await request(app).post('/api/auth/login').send({ email, password });
    if (res.status !== 200) {
      throw new Error(`Login failed: ${res.status} ${JSON.stringify(res.body)}`);
    }
    return res.body;
  }

  function makeSpyEmailService() {
    const sent = [];
    return {
      sent,
      isConfigured() {
        return true;
      },
      async sendPasswordResetEmail(payload) {
        sent.push(payload);
        return { sent: true, configured: true };
      },
    };
  }

  function extractTokenFromResetUrl(resetUrl) {
    const parsed = new URL(resetUrl);
    return parsed.searchParams.get('token');
  }

  test('valid USER reset stores hashed token only, sends email link, resets password, invalidates old JWT, preserves USER role', async () => {
    const emailSpy = makeSpyEmailService();
    const { app } = buildTestApp(pool, {}, emailSpy);

    const signup = await signupUser(app, 1, 'resetuser');
    const oldToken = signup.token;
    const email = signup.user.email;

    // Confirm old session works before reset
    const beforeMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${oldToken}`);
    expect(beforeMe.status).toBe(200);
    expect(beforeMe.body.user.role).toBe('USER');

    // Request password reset
    const forgotRes = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email });
    expect(forgotRes.status).toBe(200);
    expect(forgotRes.body.message).toMatch(/If an account matches/i);

    expect(emailSpy.sent).toHaveLength(1);
    expect(emailSpy.sent[0].to).toBe(email);
    const rawToken = extractTokenFromResetUrl(emailSpy.sent[0].resetUrl);
    expect(rawToken).toBeTruthy();
    expect(rawToken.length).toBeGreaterThanOrEqual(64);

    // PostgreSQL stores ONLY hash, never raw token
    const dbRowRes = await pool.query(
      'SELECT password_reset_token_hash, password_reset_expires_at, token_version FROM users WHERE id = $1',
      [signup.user.id]
    );
    expect(dbRowRes.rows[0].password_reset_token_hash).toBe(hashResetToken(rawToken));
    expect(dbRowRes.rows[0].password_reset_token_hash).not.toBe(rawToken);
    expect(new Date(dbRowRes.rows[0].password_reset_expires_at).getTime()).toBeGreaterThan(Date.now());
    expect(dbRowRes.rows[0].token_version).toBe(1);

    // Validate endpoint confirms token is valid
    const validateRes = await request(app)
      .get('/api/auth/reset-password/validate')
      .query({ token: rawToken });
    expect(validateRes.status).toBe(200);
    expect(validateRes.body.valid).toBe(true);

    // Mismatched confirmPassword is rejected
    const mismatchRes = await request(app)
      .post('/api/auth/reset-password')
      .send({
        token: rawToken,
        password: 'NewStrongPassword123',
        confirmPassword: 'DifferentPassword123',
      });
    expect(mismatchRes.status).toBe(400);

    // Perform reset
    const resetRes = await request(app)
      .post('/api/auth/reset-password')
      .send({
        token: rawToken,
        password: 'NewStrongPassword123',
        confirmPassword: 'NewStrongPassword123',
      });
    expect(resetRes.status).toBe(200);

    // Token cleared & token_version incremented
    const afterDbRes = await pool.query(
      'SELECT password_reset_token_hash, password_reset_expires_at, password_changed_at, token_version, role FROM users WHERE id = $1',
      [signup.user.id]
    );
    expect(afterDbRes.rows[0].password_reset_token_hash).toBeNull();
    expect(afterDbRes.rows[0].password_reset_expires_at).toBeNull();
    expect(afterDbRes.rows[0].password_changed_at).not.toBeNull();
    expect(afterDbRes.rows[0].token_version).toBe(2);
    expect(afterDbRes.rows[0].role).toBe('USER');

    // Old JWT is immediately invalidated
    const afterMeOldToken = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${oldToken}`);
    expect(afterMeOldToken.status).toBe(401);
    expect(afterMeOldToken.body.code).toBe('SESSION_INVALIDATED');

    // Old password no longer works
    const oldLogin = await request(app)
      .post('/api/auth/login')
      .send({ email, password: 'Password123' });
    expect(oldLogin.status).toBe(401);

    // New password works and issues a fresh valid session
    const newLogin = await loginUser(app, email, 'NewStrongPassword123');
    expect(newLogin.user.role).toBe('USER');
    const newMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${newLogin.token}`);
    expect(newMe.status).toBe(200);
  });

  test('valid ADMIN password reset preserves ADMIN role and invalidates prior admin session', async () => {
    const emailSpy = makeSpyEmailService();
    const { app } = buildTestApp(pool, {}, emailSpy);

    const admin = await signupAdmin(app, pool, 1);

    const forgotRes = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: admin.user.email });
    expect(forgotRes.status).toBe(200);
    expect(emailSpy.sent).toHaveLength(1);

    const rawToken = extractTokenFromResetUrl(emailSpy.sent[0].resetUrl);
    const resetRes = await request(app)
      .post('/api/auth/reset-password')
      .send({
        token: rawToken,
        password: 'AdminNewPassword123',
        confirmPassword: 'AdminNewPassword123',
      });
    expect(resetRes.status).toBe(200);

    // Pre-reset admin JWT rejected
    const oldAdminMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(oldAdminMe.status).toBe(401);

    // New password logs in as ADMIN
    const newAdminLogin = await loginUser(app, admin.user.email, 'AdminNewPassword123');
    expect(newAdminLogin.user.role).toBe('ADMIN');
  });

  test('reused token is rejected after successful reset', async () => {
    const emailSpy = makeSpyEmailService();
    const { app } = buildTestApp(pool, {}, emailSpy);
    const signup = await signupUser(app, 2, 'reusetest');

    await request(app).post('/api/auth/forgot-password').send({ email: signup.user.email });
    const rawToken = extractTokenFromResetUrl(emailSpy.sent[0].resetUrl);

    const firstReset = await request(app)
      .post('/api/auth/reset-password')
      .send({ token: rawToken, password: 'FirstNewPassword1', confirmPassword: 'FirstNewPassword1' });
    expect(firstReset.status).toBe(200);

    // Validate with reused token -> 400
    const reuseValidate = await request(app)
      .get('/api/auth/reset-password/validate')
      .query({ token: rawToken });
    expect(reuseValidate.status).toBe(400);

    // Reset again with reused token -> 400
    const reuseReset = await request(app)
      .post('/api/auth/reset-password')
      .send({ token: rawToken, password: 'SecondPassword12', confirmPassword: 'SecondPassword12' });
    expect(reuseReset.status).toBe(400);
    expect(reuseReset.body.code).toBe('INVALID_OR_EXPIRED_RESET_TOKEN');
  });

  test('invalid token returns 400 on validation and reset', async () => {
    const { app } = buildTestApp(pool);
    const bogusToken = 'a'.repeat(64);

    const validateRes = await request(app)
      .get('/api/auth/reset-password/validate')
      .query({ token: bogusToken });
    expect(validateRes.status).toBe(400);

    const resetRes = await request(app)
      .post('/api/auth/reset-password')
      .send({
        token: bogusToken,
        password: 'AnotherPassword123',
        confirmPassword: 'AnotherPassword123',
      });
    expect(resetRes.status).toBe(400);
  });

  test('expired token is rejected and leaves password unchanged', async () => {
    const emailSpy = makeSpyEmailService();
    const { app } = buildTestApp(pool, {}, emailSpy);
    const signup = await signupUser(app, 3, 'expired');

    await request(app).post('/api/auth/forgot-password').send({ email: signup.user.email });
    const rawToken = extractTokenFromResetUrl(emailSpy.sent[0].resetUrl);

    // Backdate token expiry in PostgreSQL
    await pool.query(
      "UPDATE users SET password_reset_expires_at = NOW() - INTERVAL '2 minutes' WHERE id = $1",
      [signup.user.id]
    );

    const validateRes = await request(app)
      .get('/api/auth/reset-password/validate')
      .query({ token: rawToken });
    expect(validateRes.status).toBe(400);

    const resetRes = await request(app)
      .post('/api/auth/reset-password')
      .send({
        token: rawToken,
        password: 'ExpiredAttempt123',
        confirmPassword: 'ExpiredAttempt123',
      });
    expect(resetRes.status).toBe(400);

    // Original password still works
    const loginRes = await loginUser(app, signup.user.email, 'Password123');
    expect(loginRes.user.id).toBe(signup.user.id);
  });

  test('unknown email returns identical generic 200 response and sends no email', async () => {
    const emailSpy = makeSpyEmailService();
    const { app } = buildTestApp(pool, {}, emailSpy);
    const signup = await signupUser(app, 4, 'known');

    const knownRes = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: signup.user.email });
    const unknownRes = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'does-not-exist@example.com' });

    expect(knownRes.status).toBe(200);
    expect(unknownRes.status).toBe(200);
    expect(unknownRes.body.message).toBe(knownRes.body.message);
    expect(emailSpy.sent).toHaveLength(1);
    expect(emailSpy.sent[0].to).toBe(signup.user.email);
  });

  test('password reset requests are rate limited', async () => {
    const emailSpy = makeSpyEmailService();
    const { app } = buildTestApp(pool, {}, emailSpy);

    const responses = [];
    for (let i = 0; i < 6; i++) {
      // eslint-disable-next-line no-await-in-loop
      const res = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: 'ratelimit-target@example.com' });
      responses.push(res.status);
    }

    expect(responses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(responses[5]).toBe(429);
  });

  test('emailService sends reset link cleanly without any password in content', async () => {
    const captured = [];
    const customTransport = {
      async sendMail(mailOptions) {
        captured.push(mailOptions);
        return { messageId: 'mock-msg-1' };
      },
    };
    const svc = createEmailService(
      { smtpFrom: 'SeatOnce <no-reply@seatonce.test>' },
      customTransport
    );

    const result = await svc.sendPasswordResetEmail({
      to: 'alice@example.com',
      name: 'Alice <Test>',
      resetUrl: 'http://localhost:3000/reset-password.html?token=abc123',
      ttlMinutes: 15,
    });

    expect(result.sent).toBe(true);
    expect(result.configured).toBe(true);
    expect(captured).toHaveLength(1);
    expect(captured[0].to).toBe('alice@example.com');
    expect(captured[0].html).toContain('Alice &lt;Test&gt;');
    expect(captured[0].html).toContain('http://localhost:3000/reset-password.html?token=abc123');
    expect(captured[0].text).toContain('15 minutes');
  });

  test('unconfigured SMTP fails loudly with 503 SMTP_NOT_CONFIGURED for known and unknown emails without false success', async () => {
    const { app } = buildTestApp(pool);
    const signup = await signupUser(app, 9, 'nosmtp');

    const knownRes = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: signup.user.email });
    const unknownRes = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'nobody-here@example.com' });

    expect(knownRes.status).toBe(503);
    expect(unknownRes.status).toBe(503);
    expect(knownRes.body.code).toBe('SMTP_NOT_CONFIGURED');
    expect(unknownRes.body.code).toBe('SMTP_NOT_CONFIGURED');
  });

  test('remote SMTP_HOST without SMTP_USER/SMTP_PASS safely reports 503 SMTP_NOT_CONFIGURED instead of attempting unauthenticated send', async () => {
    const { app } = buildTestApp(pool, {
      SMTP_HOST: 'smtp.gmail.com',
      SMTP_PORT: '587',
      SMTP_USER: '',
      SMTP_PASS: '',
    });
    const signup = await signupUser(app, 11, 'halfsmtp');

    const res = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: signup.user.email });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('SMTP_NOT_CONFIGURED');
  });

  test('real TCP SMTP transport sends FRONTEND_URL reset link and completes full reset flow', async () => {
    const receivedMessages = [];
    const smtpServer = net.createServer((socket) => {
      let dataMode = false;
      let buffer = '';
      socket.write('220 localhost ESMTP SeatOnceTest\r\n');
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        if (!dataMode) {
          while (buffer.includes('\r\n')) {
            const idx = buffer.indexOf('\r\n');
            const line = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const upper = line.toUpperCase();
            if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
              socket.write('250-localhost\r\n250 OK\r\n');
            } else if (upper.startsWith('MAIL FROM') || upper.startsWith('RCPT TO') || upper.startsWith('NOOP') || upper.startsWith('RSET')) {
              socket.write('250 OK\r\n');
            } else if (upper === 'DATA') {
              dataMode = true;
              socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
              break;
            } else if (upper === 'QUIT') {
              socket.end('221 Bye\r\n');
              return;
            } else {
              socket.write('250 OK\r\n');
            }
          }
        }
        if (dataMode && buffer.includes('\r\n.\r\n')) {
          const endIdx = buffer.indexOf('\r\n.\r\n');
          const rawMail = buffer.slice(0, endIdx);
          buffer = buffer.slice(endIdx + 5);
          receivedMessages.push(rawMail);
          dataMode = false;
          socket.write('250 2.0.0 Ok\r\n');
        }
      });
    });

    await new Promise((resolve) => smtpServer.listen(0, '127.0.0.1', resolve));
    const { port } = smtpServer.address();

    try {
      const { app } = buildTestApp(pool, {
        FRONTEND_URL: 'https://bookings.seatonce.example',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: String(port),
        SMTP_SECURE: 'false',
        SMTP_FROM: 'SeatOnce <reset@seatonce.example>',
      });

      const signup = await signupUser(app, 10, 'tcpsmtp');
      const forgotRes = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: signup.user.email });
      expect(forgotRes.status).toBe(200);
      expect(receivedMessages).toHaveLength(1);

      const normalized = receivedMessages[0].replace(/=\r\n/g, '').replace(/=3D/g, '=');
      const match = normalized.match(/https:\/\/bookings\.seatonce\.example\/reset-password\.html\?token=([a-f0-9]+)/i);
      expect(match).toBeTruthy();
      const rawToken = match[1];

      const resetRes = await request(app)
        .post('/api/auth/reset-password')
        .send({
          token: rawToken,
          password: 'SmtpVerifiedPassword123',
          confirmPassword: 'SmtpVerifiedPassword123',
        });
      expect(resetRes.status).toBe(200);

      const loginRes = await loginUser(app, signup.user.email, 'SmtpVerifiedPassword123');
      expect(loginRes.user.id).toBe(signup.user.id);
    } finally {
      await new Promise((resolve) => smtpServer.close(resolve));
    }
  });

  test('emailService supports HTTPS delivery via Resend and Brevo when configured', async () => {
    const requests = [];
    const mockFetch = async (url, init) => {
      requests.push({ url, init, body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        async json() {
          return { id: 'email-123', messageId: 'brevo-123' };
        },
        async text() {
          return JSON.stringify({ ok: true, id: 'hook-123' });
        },
      };
    };

    const resendSvc = createEmailService(
      { resendApiKey: 're_test_123', smtp: { from: 'SeatOnce <reset@seatonce.example>' } },
      null,
      mockFetch
    );
    expect(resendSvc.isConfigured()).toBe(true);
    const rRes = await resendSvc.sendPasswordResetEmail({
      to: 'alice@example.com',
      name: 'Alice',
      resetUrl: 'https://seatonce.onrender.com/reset-password.html?token=tok123',
      ttlMinutes: 15,
    });
    expect(rRes.sent).toBe(true);
    expect(rRes.provider).toBe('resend');
    expect(requests[0].url).toBe('https://api.resend.com/emails');
    expect(requests[0].init.headers.Authorization).toBe('Bearer re_test_123');
    expect(requests[0].body.html).toContain('https://seatonce.onrender.com/reset-password.html?token=tok123');

    const brevoSvc = createEmailService(
      { brevoApiKey: 'xkeysib-test-456', smtp: { from: 'SeatOnce <reset@seatonce.example>' } },
      null,
      mockFetch
    );
    expect(brevoSvc.isConfigured()).toBe(true);
    const bRes = await brevoSvc.sendPasswordResetEmail({
      to: 'bob@example.com',
      name: 'Bob',
      resetUrl: 'https://seatonce.onrender.com/reset-password.html?token=tok456',
      ttlMinutes: 15,
    });
    expect(bRes.sent).toBe(true);
    expect(bRes.provider).toBe('brevo');
    expect(requests[1].url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(requests[1].init.headers['api-key']).toBe('xkeysib-test-456');
    expect(requests[1].body.sender.email).toBe('reset@seatonce.example');

    const webhookSvc = createEmailService(
      {
        mailWebhookUrl: 'https://script.google.com/macros/s/test/exec',
        mailWebhookSecret: 'hook-secret',
        smtp: { from: 'SeatOnce <hemanthgolla44@gmail.com>' },
      },
      null,
      mockFetch
    );
    expect(webhookSvc.isConfigured()).toBe(true);
    const wRes = await webhookSvc.sendPasswordResetEmail({
      to: 'carol@example.com',
      name: 'Carol',
      resetUrl: 'https://seatonce.onrender.com/reset-password.html?token=tok789',
      ttlMinutes: 15,
    });
    expect(wRes.sent).toBe(true);
    expect(wRes.provider).toBe('webhook');
    expect(requests[2].url).toBe('https://script.google.com/macros/s/test/exec');
    expect(requests[2].init.headers['X-Mail-Secret']).toBe('hook-secret');
    expect(requests[2].body.resetUrl).toBe('https://seatonce.onrender.com/reset-password.html?token=tok789');
  });

  test('emailService fails cleanly with 502 EMAIL_DELIVERY_FAILED when SMTP times out or refuses connection', async () => {
    const failingTransport = {
      async sendMail() {
        throw new Error('Connection timeout ETIMEDOUT');
      },
    };
    const { app } = buildTestApp(pool, {}, createEmailService({}, failingTransport));
    const signup = await signupUser(app, 12, 'timeoutsmtp');

    const res = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: signup.user.email });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('EMAIL_DELIVERY_FAILED');
    expect(res.body.error).toMatch(/RESEND_API_KEY|BREVO_API_KEY/i);
  });
});
