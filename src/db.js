const { Pool } = require('pg');
require('dotenv').config();
const { buildDbConfig } = require('./ssl');

// Connection pooling: reuses a small set of open connections instead of
// opening a new TCP/TLS handshake per request — this is the "efficient
// database connection" requirement from Task 3.
// TLS: the server certificate is verified by default. See src/ssl.js and the README for
// DATABASE_SSL_CA (recommended for OCI) and the explicit DATABASE_SSL_INSECURE opt-out.
const pool = new Pool({
  ...buildDbConfig(process.env),
  max: 10,                     // max simultaneous connections in the pool
  idleTimeoutMillis: 30000,    // close idle clients after 30s
  connectionTimeoutMillis: 5000
});

pool.on('error', (err) => {
  console.error('Unexpected error on idle database client', err);
});

module.exports = pool;
