const fs = require('node:fs');
const path = require('node:path');

const databaseDirectory = path.resolve(__dirname, '../../db');
const migrationsDirectory = path.join(databaseDirectory, 'migrations');
const seedsDirectory = path.join(databaseDirectory, 'seeds');
const migrationLockId = 823741902;
const baselineTables = [
  'users',
  'profiles',
  'categories',
  'products',
  'product_reviews',
  'carts',
  'cart_items',
  'orders',
  'order_items',
  'payments',
  'conversations',
  'messages',
  'pc_builds',
  'pc_build_items',
];
let setupQueue = Promise.resolve();

function serializeSetup(operation) {
  const result = setupQueue.then(operation);
  setupQueue = result.catch(() => {});
  return result;
}

function sqlFiles(directory) {
  const files = fs.readdirSync(directory).filter(file => file.endsWith('.sql')).sort();
  if (files.some(file => !/^\d{3}_[a-z0-9_]+\.sql$/.test(file))) {
    throw new Error(`SQL files in ${directory} must use a three-digit numeric prefix`);
  }
  const versions = files.map(file => file.slice(0, 3));
  if (new Set(versions).size !== versions.length) {
    throw new Error(`SQL files in ${directory} must have unique numeric prefixes`);
  }
  return files;
}

async function applyMigrations(pool) {
  const client = await pool.connect();
  let locked = false;
  try {
    await client.query('SELECT pg_advisory_lock($1)', [migrationLockId]);
    locked = true;
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);

    const files = sqlFiles(migrationsDirectory);
    const appliedResult = await client.query('SELECT name FROM schema_migrations');
    const applied = new Set(appliedResult.rows.map(row => row.name));
    const baseline = files[0];

    if (baseline && !applied.has(baseline)) {
      const { rows: [schemaState] } = await client.query(
        `SELECT bool_and(to_regclass('public.' || table_name) IS NOT NULL) AS complete
         FROM unnest($1::text[]) AS tables(table_name)`,
        [baselineTables],
      );
      if (schemaState.complete) {
        await client.query(
          'INSERT INTO schema_migrations(name) VALUES($1) ON CONFLICT(name) DO NOTHING',
          [baseline],
        );
        applied.add(baseline);
        console.log(`Adopted existing database schema as migration ${baseline}`);
      }
    }

    for (const file of files) {
      if (applied.has(file)) continue;
      await client.query('BEGIN');
      try {
        await client.query(fs.readFileSync(path.join(migrationsDirectory, file), 'utf8'));
        await client.query('INSERT INTO schema_migrations(name) VALUES($1)', [file]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${error.message}`, { cause: error });
      }
      console.log(`Applied migration ${file}`);
    }
  } finally {
    try {
      if (locked) await client.query('SELECT pg_advisory_unlock($1)', [migrationLockId]);
    } finally {
      client.release();
    }
  }
}

async function applySeeds(pool) {
  const client = await pool.connect();
  let locked = false;
  try {
    await client.query('SELECT pg_advisory_lock($1)', [migrationLockId]);
    locked = true;
    await client.query('BEGIN');
    for (const file of sqlFiles(seedsDirectory)) {
      await client.query(fs.readFileSync(path.join(seedsDirectory, file), 'utf8'));
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw new Error(`Database seeding failed: ${error.message}`, { cause: error });
  } finally {
    try {
      if (locked) await client.query('SELECT pg_advisory_unlock($1)', [migrationLockId]);
    } finally {
      client.release();
    }
  }
}

function runMigrations(pool) {
  return serializeSetup(() => applyMigrations(pool));
}

function runSeeds(pool) {
  return serializeSetup(() => applySeeds(pool));
}

module.exports = { runMigrations, runSeeds };
