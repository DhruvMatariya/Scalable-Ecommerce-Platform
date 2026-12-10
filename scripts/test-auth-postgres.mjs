import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { Pool } from 'pg';

const markerTable = 'CommerceScaleAuthConcurrencyTest';
const markerValue = 'commercescale-auth-concurrency-test-20261210';
const databaseUrl = process.env.AUTH_CONCURRENCY_TEST_DATABASE_URL;

if (!databaseUrl) {
  console.error('Set AUTH_CONCURRENCY_TEST_DATABASE_URL to the disposable PostgreSQL test database.');
  process.exit(1);
}

const pool = new Pool({ connectionString: databaseUrl, max: 2 });

try {
  const { rows: databaseRows } = await pool.query('SELECT current_database() AS name');
  const { rows: tableRows } = await pool.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
  );
  const tableNames = new Set(tableRows.map(({ tablename }) => tablename));

  if (!tableNames.has(markerTable)) {
    if (tableNames.size > 0) throw new Error('Refusing to initialize a non-empty PostgreSQL database.');
    await pool.query(`CREATE TABLE "${markerTable}" ("marker" text PRIMARY KEY)`);
    await pool.query(`INSERT INTO "${markerTable}" ("marker") VALUES ($1)`, [markerValue]);
    for (const migration of [
      '../prisma/migrations/20261210053834_init_user_auth/migration.sql',
      '../prisma/migrations/20261210120000_add_email_verification_tokens/migration.sql',
    ]) {
      await pool.query(await readFile(resolve(import.meta.dirname, migration), 'utf8'));
    }
  } else {
    const { rows: markerRows } = await pool.query(
      `SELECT "marker" FROM "${markerTable}"`,
    );
    if (markerRows.length !== 1 || markerRows[0]?.marker !== markerValue) {
      throw new Error('The database test marker does not match this integration suite.');
    }
    if (!tableNames.has('User') || !tableNames.has('EmailVerificationToken')) {
      throw new Error('The marked test database has an incomplete CommerceScale schema.');
    }
  }

  await pool.query('SELECT 1 FROM "User" LIMIT 0');
  await pool.query('SELECT 1 FROM "RefreshToken" LIMIT 0');
  console.log(`Verified disposable PostgreSQL database: ${databaseRows[0].name}`);

  const vitest = resolve(import.meta.dirname, '../node_modules/.bin/vitest');
  const result = spawnSync(
    vitest,
    ['run', '--config', 'vitest.config.auth-postgres.ts'],
    {
      cwd: resolve(import.meta.dirname, '..'),
      env: {
        ...process.env,
        AUTH_CONCURRENCY_TEST_DATABASE_URL: databaseUrl,
      },
      stdio: 'inherit',
    },
  );

  process.exitCode = result.status ?? 1;
} catch {
  console.error('Auth PostgreSQL test setup failed; database credentials and connection details were suppressed.');
  process.exitCode = 1;
} finally {
  await pool.end();
}
