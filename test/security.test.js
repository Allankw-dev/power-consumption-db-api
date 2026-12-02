const test = require('node:test');
const assert = require('node:assert/strict');

const { requireApiKeyForWrites, createRateLimiter, securityHeaders } = require('../src/middleware/security');
const { sendDbError, validateIdParam } = require('../src/errors');
const { buildDbConfig, stripSslParams } = require('../src/ssl');

// ---- minimal fake req/res --------------------------------------------------------------
function fakeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
  };
}
function fakeReq(method, headers = {}, ip = '1.2.3.4') {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { method, ip, get: (name) => lower[name.toLowerCase()] };
}
function run(middleware, req) {
  const res = fakeRes();
  let called = false;
  middleware(req, res, () => { called = true; });
  return { res, called };
}

// ---- API key gate ----------------------------------------------------------------------
test('reads are public even when no API key is configured', () => {
  const gate = requireApiKeyForWrites(() => undefined);
  for (const method of ['GET', 'HEAD', 'OPTIONS']) {
    assert.equal(run(gate, fakeReq(method)).called, true, method);
  }
});

test('writes are refused (fail closed) when no API key is configured', () => {
  const gate = requireApiKeyForWrites(() => undefined);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const { res, called } = run(gate, fakeReq(method, { 'X-API-Key': 'anything' }));
    assert.equal(called, false, method);
    assert.equal(res.statusCode, 503, method);
  }
});

test('writes without or with a wrong key get 401, with the right key they pass', () => {
  const gate = requireApiKeyForWrites(() => 'correct-horse-battery');
  const missing = run(gate, fakeReq('DELETE'));
  assert.equal(missing.called, false);
  assert.equal(missing.res.statusCode, 401);

  const wrong = run(gate, fakeReq('POST', { 'X-API-Key': 'nope' }));
  assert.equal(wrong.called, false);
  assert.equal(wrong.res.statusCode, 401);

  const prefix = run(gate, fakeReq('PUT', { 'X-API-Key': 'correct-horse' }));
  assert.equal(prefix.res.statusCode, 401);

  const ok = run(gate, fakeReq('POST', { 'X-API-Key': 'correct-horse-battery' }));
  assert.equal(ok.called, true);
});

test('the error response never echoes the expected key', () => {
  const gate = requireApiKeyForWrites(() => 'super-secret-key-123');
  const { res } = run(gate, fakeReq('POST', { 'X-API-Key': 'guess' }));
  assert.ok(!JSON.stringify(res.body).includes('super-secret-key-123'));
});

// ---- rate limiter ----------------------------------------------------------------------
test('rate limiter blocks after max requests per window and recovers after it', () => {
  let t = 1_000;
  const limiter = createRateLimiter({ windowMs: 1000, max: 3, now: () => t });
  try {
    for (let i = 0; i < 3; i++) assert.equal(run(limiter, fakeReq('GET')).called, true);
    const blocked = run(limiter, fakeReq('GET'));
    assert.equal(blocked.called, false);
    assert.equal(blocked.res.statusCode, 429);
    assert.ok(Number(blocked.res.headers['retry-after']) >= 1);

    // a different client is unaffected
    assert.equal(run(limiter, fakeReq('GET', {}, '9.9.9.9')).called, true);

    t += 1001; // next window
    assert.equal(run(limiter, fakeReq('GET')).called, true);
  } finally {
    limiter.stop();
  }
});

// ---- headers ---------------------------------------------------------------------------
test('security headers are set', () => {
  const { res, called } = run(securityHeaders, fakeReq('GET'));
  assert.equal(called, true);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-frame-options'], 'DENY');
});

// ---- database error handling -----------------------------------------------------------
test('unknown database errors are hidden from the client', () => {
  const original = console.error;
  console.error = () => {};
  try {
    const res = fakeRes();
    sendDbError(res, Object.assign(new Error('relation "readings" does not exist at character 15'), { code: '42P01' }));
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, { error: 'Internal server error' });
  } finally {
    console.error = original;
  }
});

test('known database errors map to safe client messages', () => {
  const cases = [
    ['22P02', 400, 'Invalid input'],
    ['22007', 400, 'Invalid input'],
    ['23502', 400, 'Invalid input'],
    ['23505', 409, 'That record already exists'],
    ['23503', 409, 'The request conflicts with related data'],
  ];
  for (const [code, status, message] of cases) {
    const res = fakeRes();
    sendDbError(res, Object.assign(new Error('invalid input syntax for type integer: "abc"'), { code }));
    assert.equal(res.statusCode, status, code);
    assert.equal(res.body.error, message, code);
  }
});

test('trigger validation messages (P0001) are passed through as 400', () => {
  const res = fakeRes();
  sendDbError(res, Object.assign(new Error('readings.global_active_power cannot be negative (reading_ts 2007-01-01)'), { code: 'P0001' }));
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /cannot be negative/);
});

test('id parameter must be a positive integer', () => {
  for (const bad of ['abc', '1; DROP TABLE readings', '-1', '1.5', '', '1'.repeat(30)]) {
    const res = fakeRes();
    let called = false;
    validateIdParam({}, res, () => { called = true; }, bad);
    assert.equal(called, false, bad);
    assert.equal(res.statusCode, 400, bad);
  }
  let called = false;
  validateIdParam({}, fakeRes(), () => { called = true; }, '42');
  assert.equal(called, true);
});

// ---- TLS configuration -----------------------------------------------------------------
const REMOTE = 'postgresql://user:pw@db.example.internal:5432/power?sslmode=require';

test('remote databases verify the TLS certificate by default', () => {
  const cfg = buildDbConfig({ DATABASE_URL: REMOTE });
  assert.deepEqual(cfg.ssl, { rejectUnauthorized: true });
});

test('sslmode in the URL is removed so it cannot override the explicit setting', () => {
  assert.equal(stripSslParams(REMOTE), 'postgresql://user:pw@db.example.internal:5432/power');
  assert.equal(stripSslParams('postgresql://u:p@h/db?application_name=x&sslmode=require&ssl=true'), 'postgresql://u:p@h/db?application_name=x');
  assert.equal(stripSslParams('postgresql://u:p@h/db'), 'postgresql://u:p@h/db');
});

test('localhost databases use no TLS, but "localhost" inside a password does not disable it', () => {
  assert.equal(buildDbConfig({ DATABASE_URL: 'postgresql://u:p@localhost:5432/db' }).ssl, false);
  assert.equal(buildDbConfig({ DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db' }).ssl, false);
  const tricky = buildDbConfig({ DATABASE_URL: 'postgresql://u:localhost@db.example.internal:5432/db' });
  assert.deepEqual(tricky.ssl, { rejectUnauthorized: true });
});

test('a CA certificate can be supplied inline and is used for verification', () => {
  const pem = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----';
  const cfg = buildDbConfig({ DATABASE_URL: REMOTE, DATABASE_SSL_CA: pem });
  assert.equal(cfg.ssl.rejectUnauthorized, true);
  assert.equal(cfg.ssl.ca, pem);
});

test('turning verification off must be explicit and warns loudly', () => {
  const warnings = [];
  const cfg = buildDbConfig({ DATABASE_URL: REMOTE, DATABASE_SSL_INSECURE: 'true' }, (m) => warnings.push(m));
  assert.deepEqual(cfg.ssl, { rejectUnauthorized: false });
  assert.equal(warnings.length, 1);
});

test('a missing DATABASE_URL gives a clear error', () => {
  assert.throws(() => buildDbConfig({}), /DATABASE_URL is not set/);
});
