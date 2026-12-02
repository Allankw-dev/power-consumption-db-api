const express = require('express');
const cors = require('cors');
require('dotenv').config();

const pool = require('./db');
const readingsRouter = require('./routes/readings');
const zonesRouter = require('./routes/zones');
const reportsRouter = require('./routes/reports');
const { securityHeaders, requireApiKeyForWrites, createRateLimiter, SAFE_METHODS } = require('./middleware/security');

const app = express();
app.disable('x-powered-by');
app.use(securityHeaders);

// Reads are public. Set CORS_ORIGINS="https://a.example,https://b.example" to restrict browsers
// to specific sites; leave it unset to allow any origin (fine for a public read-only API).
const corsOrigins = (process.env.CORS_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean);
app.use(cors(corsOrigins.length ? { origin: corsOrigins } : undefined));
app.use(express.json({ limit: '100kb' }));

// Rate limits: every request, plus a stricter limit for anything that changes data.
const generalLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 120 });
const writeLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 30 });
app.use(generalLimiter);
app.use('/api', (req, res, next) => (SAFE_METHODS.has(req.method) ? next() : writeLimiter(req, res, next)));

// Writes (POST/PUT/DELETE) need the X-API-Key header and are refused if API_KEY is not set.
app.use('/api', requireApiKeyForWrites());

app.get('/', (req, res) => res.json({ status: 'ok', service: 'power-consumption-api' }));
app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ db: 'connected' });
  } catch (err) {
    console.error('Health check failed:', err.message);
    res.status(500).json({ db: 'error' });
  }
});

app.use('/api/readings', readingsRouter);
app.use('/api/zones', zonesRouter);
app.use('/api/reports', reportsRouter);

app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  // body-parser errors (bad JSON, body too large) carry a safe 4xx status
  if (err && err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'Bad request' });
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  app.listen(PORT, () => console.log(`power-consumption-api listening on port ${PORT}`));
}

module.exports = app;
