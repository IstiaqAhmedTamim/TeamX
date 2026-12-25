const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const { PGlite } = require('@electric-sql/pglite');
const { PGLiteSocketServer } = require('@electric-sql/pglite-socket');

const root = path.resolve(__dirname, '../..');
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const dataDir = process.env.VOLTFORGE_PGLITE_DIR
  || path.join(process.env.LOCALAPPDATA || os.homedir(), 'VoltForge', 'data');
const databasePort = Number(process.env.VOLTFORGE_DB_PORT || 5432);
if (!Number.isInteger(databasePort) || databasePort < 1 || databasePort > 65535) {
  throw new Error('VOLTFORGE_DB_PORT must be an integer between 1 and 65535');
}

async function main() {
  fs.mkdirSync(dataDir, { recursive: true });
  const database = await PGlite.create({ dataDir });
  const existing = await database.query("SELECT to_regclass('public.users') AS users");

  if (!existing.rows[0].users) {
    const schemaPath = path.join(root, 'db', '01_schema.sql');
    const seedPath = path.join(root, 'db', '02_seed.sql');
    const schema = fs.readFileSync(schemaPath, 'utf8')
      .replace(/^CREATE EXTENSION IF NOT EXISTS pgcrypto;\s*/m, '');
    let seed = fs.readFileSync(seedPath, 'utf8');

    for (const password of ['12345678', 'Customer123!']) {
      const expression = `crypt('${password}',gen_salt('bf',10))`;
      if (!seed.includes(expression)) throw new Error(`Missing seed hash for ${password}`);
      seed = seed.replace(expression, `'${bcrypt.hashSync(password, 10)}'`);
    }

    await database.exec(`BEGIN;\n${schema}\n${seed}\nCOMMIT;`);
  }

  const catalogPath = path.join(root, 'db', '03_catalog.sql');
  await database.exec(fs.readFileSync(catalogPath, 'utf8'));

  const socket = new PGLiteSocketServer({
    db: database,
    port: databasePort,
    host: '127.0.0.1',
    maxConnections: 10,
  });
  await socket.start();
  console.log(`Local PostgreSQL-compatible database on 127.0.0.1:${databasePort}`);
  console.log(`Database files: ${dataDir}`);

  const api = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    cwd: path.join(root, 'api'),
    env: {
      ...process.env,
      DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${databasePort}/postgres`,
      JWT_SECRET: process.env.JWT_SECRET === 'replace_with_long_random_string'
        ? randomBytes(32).toString('hex')
        : process.env.JWT_SECRET || randomBytes(32).toString('hex'),
      CORS_ORIGIN: process.env.CORS_ORIGIN || 'http://localhost:3000',
    },
    stdio: 'inherit',
  });
  let closing;
  const shutdown = () => {
    if (closing) return closing;
    closing = (async () => {
      if (api.exitCode === null && api.signalCode === null) api.kill();
      await socket.stop();
      await database.close();
    })();
    return closing;
  };

  api.on('error', error => {
    console.error('Failed to start the API:', error);
    process.exitCode = 1;
    void shutdown();
  });
  api.on('exit', code => {
    if (code !== 0 && code !== null) process.exitCode = code;
    if (!closing) void shutdown();
  });
  process.once('SIGINT', () => { void shutdown(); });
  process.once('SIGTERM', () => { void shutdown(); });
}

main().catch(error => {
  console.error('Failed to start VoltForge locally:', error);
  process.exitCode = 1;
});
