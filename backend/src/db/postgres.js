/**
 * PostgreSQL Pool Setup & Transaction Helpers
 */
const { Pool } = require('pg');
const config = require('../config/env');

const REQUIRED_TABLES = [
  'users',
  'tickets',
  'ticket_attachments',
  'ticket_comments',
  'ticket_history',
  'notifications'
];

let pool = null;
let overrideConfig = null;

function buildPoolConfig(pgConfig = config.postgres) {
  const base = pgConfig.connectionString
    ? { connectionString: pgConfig.connectionString }
    : {
        host: pgConfig.host,
        port: pgConfig.port,
        database: pgConfig.database,
        user: pgConfig.user,
        password: pgConfig.password
      };

  if (pgConfig.connectionTimeoutMillis) {
    base.connectionTimeoutMillis = pgConfig.connectionTimeoutMillis;
  }

  return base;
}

function getPool() {
  if (!pool) {
    pool = new Pool(buildPoolConfig(overrideConfig || config.postgres));
  }
  return pool;
}

async function configurePool(pgConfig) {
  await closePool();
  overrideConfig = pgConfig || null;
}

async function testConnection() {
  const client = await getPool().connect();
  try {
    await client.query('SELECT 1');
    return true;
  } finally {
    client.release();
  }
}

async function verifyRequiredTables(requiredTables = REQUIRED_TABLES) {
  const result = await query(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_name = ANY($1::text[])`,
    [requiredTables]
  );

  const existing = new Set(result.rows.map((row) => row.table_name));
  const missing = requiredTables.filter((tableName) => !existing.has(tableName));

  if (missing.length > 0) {
    throw new Error(
      `Missing required PostgreSQL table(s): ${missing.join(', ')}. Ensure backend/db/schema.sql has been applied.`
    );
  }

  return true;
}

async function query(text, params) {
  return getPool().query(text, params);
}

async function withTransaction(callback) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_rollbackErr) {
      // Preserve original error if connection already closed
    }
    throw err;
  } finally {
    client.release();
  }
}

async function closePool() {
  if (pool) {
    const activePool = pool;
    pool = null;
    await activePool.end();
  }
}

module.exports = {
  REQUIRED_TABLES,
  getPool,
  configurePool,
  testConnection,
  verifyRequiredTables,
  query,
  withTransaction,
  closePool
};

