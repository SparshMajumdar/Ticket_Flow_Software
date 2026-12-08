const config = require('./config/env');
const { createApp } = require('./app');
const postgres = require('./db/postgres');

async function startServer() {
  if (config.dbClient === 'postgres') {
    try {
      await postgres.testConnection();
      console.log('PostgreSQL connection established.');
    } catch (err) {
      console.error('Failed to connect to PostgreSQL:', err.message);
      process.exit(1);
    }
  } else {
    console.log('Database mode: in-memory store (PostgreSQL schema ready in backend/db/schema.sql)');
  }

  const app = createApp();
  app.listen(config.port, () => {
    console.log(`SupportFlow API & Web Server listening on http://localhost:${config.port}`);
  });
}

startServer();

