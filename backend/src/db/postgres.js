/**
 * PostgreSQL Pool Setup (ready to connect when DB_CLIENT=postgres)
 */
const { Pool } = require('pg');
const config = require('../config/env');

let pool = null;

function getPool() {
  if (!pool) {
    const poolConfig = config.postgres.connectionString
      ? { connectionString: config.postgres.connectionString }
      : {
          host: config.postgres.host,
          port: config.postgres.port,
          database: config.postgres.database,
          user: config.postgres.user,
          password: config.postgres.password
        };

    pool = new Pool(poolConfig);
  }
  return pool;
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

async function query(text, params) {
  return getPool().query(text, params);
}

module.exports = {
  getPool,
  testConnection,
  query
};

