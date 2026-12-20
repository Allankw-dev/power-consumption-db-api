const fs = require('fs');

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function hostnameOf(connectionString) {
  try {
    return new URL(connectionString).hostname.toLowerCase();
  } catch (err) {
    return ''; // unparsable: treat as remote so TLS stays on
  }
}

// Remove sslmode/ssl from the URL so the explicit ssl setting below is the single source of truth
// (otherwise pg lets values in the URL override the options object).
function stripSslParams(connectionString) {
  const [base, query] = connectionString.split('?');
  if (!query) return connectionString;
  const kept = query.split('&').filter((p) => !/^(sslmode|ssl)=/i.test(p));
  return kept.length ? `${base}?${kept.join('&')}` : base;
}

// Decide how to connect to PostgreSQL.
//   * localhost            -> no TLS (local development)
//   * DATABASE_SSL_CA      -> verify the server against that CA (PEM text or a file path)
//   * DATABASE_SSL_INSECURE=true -> TLS but without certificate checks (explicit opt-out, warns)
//   * otherwise            -> TLS with full certificate verification
function buildDbConfig(env = process.env, warn = console.warn) {
  const url = env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');

  const connectionString = stripSslParams(url);
  if (LOCAL_HOSTS.has(hostnameOf(url))) return { connectionString, ssl: false };

  if (env.DATABASE_SSL_CA) {
    const value = env.DATABASE_SSL_CA;
    const ca = value.includes('-----BEGIN') ? value : fs.readFileSync(value, 'utf8');
    return { connectionString, ssl: { ca, rejectUnauthorized: true } };
  }

  if (String(env.DATABASE_SSL_INSECURE).toLowerCase() === 'true') {
    warn('WARNING: DATABASE_SSL_INSECURE=true. The database certificate is NOT being verified.');
    return { connectionString, ssl: { rejectUnauthorized: false } };
  }

  return { connectionString, ssl: { rejectUnauthorized: true } };
}

module.exports = { buildDbConfig, stripSslParams, hostnameOf };
