const http = require('node:http');
const fs = require('node:fs');
const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 10000 });
const page = fs.readFileSync(__dirname + '/index.html', 'utf8');

async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(573829104)');
    await client.query('CREATE TABLE IF NOT EXISTS smoke_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    await client.query('INSERT INTO smoke_migrations (version) VALUES (1) ON CONFLICT DO NOTHING');
    await client.query('CREATE TABLE IF NOT EXISTS smoke_deploys (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now())');
    await client.query('INSERT INTO smoke_migrations (version) VALUES (2) ON CONFLICT DO NOTHING');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

function json(res, status, value) {
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
  res.end(JSON.stringify(value));
}

async function start() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  await migrate();
  const server = http.createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method !== 'GET') return json(res, 405, {error: 'Method not allowed'});
    if (path === '/') {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
      return res.end(page);
    }
    if (path === '/health' || path === '/api/status') {
      try {
        const { rows } = await pool.query('SELECT version, applied_at FROM smoke_migrations ORDER BY version');
        return json(res, 200, {api: 'ok', database: 'ok', migrations: rows, revision: process.env.RENDER_GIT_COMMIT?.slice(0, 7) || 'local'});
      } catch {
        return json(res, 503, {api: 'ok', database: 'unavailable'});
      }
    }
    return json(res, 404, {error: 'Not found'});
  });
  server.listen(Number(process.env.PORT || 10000), '0.0.0.0', () => console.log('Smoke test listening; migrations 1 and 2 applied'));
  process.on('SIGTERM', () => server.close(() => pool.end().then(() => process.exit(0))));
}

start().catch(() => { console.error('Startup or migration failed'); pool.end().finally(() => process.exit(1)); });
