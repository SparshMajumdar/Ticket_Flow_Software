const config = require('./config/env');
const { createApp } = require('./app');
const postgres = require('./db/postgres');
const { seedPostgresDatabase } = require('./db/seedData');

async function initializeDatabase(dbClient = config.dbClient) {
  if (dbClient === 'postgres') {
    await postgres.testConnection();
    console.log('PostgreSQL connection established.');

    await postgres.verifyRequiredTables();
    console.log('PostgreSQL schema tables verified.');

    await seedPostgresDatabase(postgres);
    console.log('PostgreSQL initial seed verified (idempotent).');
    return;
  }

  if (dbClient === 'memory') {
    console.log('Database mode: in-memory store (PostgreSQL schema ready in backend/db/schema.sql)');
    return;
  }

  throw new Error(`Unsupported DB_CLIENT "${dbClient}". Expected "memory" or "postgres".`);
}

function registerShutdownHandlers(server) {
  let shuttingDown = false;

  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}. Shutting down SupportFlow server...`);

    const forceExitTimer = setTimeout(() => {
      console.error('Forced shutdown after timeout.');
      process.exit(1);
    }, 10000);
    forceExitTimer.unref();

    server.close(async (closeErr) => {
      try {
        await postgres.closePool();
        console.log('PostgreSQL connection pool closed.');
      } catch (poolErr) {
        console.error('Error closing PostgreSQL pool:', poolErr.message);
        process.exit(1);
      }
      process.exit(closeErr ? 1 : 0);
    });
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

async function startServer() {
  try {
    await initializeDatabase(config.dbClient);
  } catch (err) {
    console.error('Failed to initialize database:', err.message);
    try {
      await postgres.closePool();
    } catch (_closeErr) {
      // ignore cleanup errors on failed startup
    }
    process.exit(1);
  }

  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log(`SupportFlow API & Web Server listening on http://localhost:${config.port}`);
  });

  registerShutdownHandlers(server);
  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = {
  initializeDatabase,
  startServer
};

