const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const cors = require('cors');
const config = require('./config/env');
const postgres = require('./db/postgres');
const { createMemoryStore } = require('./repositories/store');
const { createPostgresStore } = require('./repositories/postgresStore');
const createAuthRouter = require('./routes/authRoutes');
const createTicketRouter = require('./routes/ticketRoutes');
const createNotificationRouter = require('./routes/notificationRoutes');

function resolveStore(options = {}) {
  if (options.store) {
    const inferredClient = options.dbClient || options.store.dbClient || config.dbClient;
    return { store: options.store, dbClient: inferredClient };
  }

  const dbClient = String(options.dbClient || config.dbClient || 'memory').toLowerCase();

  if (dbClient === 'memory') {
    return { store: createMemoryStore(), dbClient: 'memory' };
  }

  if (dbClient === 'postgres') {
    return { store: createPostgresStore(options.postgres), dbClient: 'postgres' };
  }

  throw new Error(`Unsupported DB_CLIENT "${dbClient}". Expected "memory" or "postgres".`);
}

function createApp(options = {}) {
  const app = express();
  const { store, dbClient } = resolveStore(options);
  const frontendDir = path.resolve(__dirname, '../../frontend');

  // Core middleware
  app.use(cors({ origin: config.corsOrigin }));
  app.use(express.json({ limit: '1mb' }));

  // Healthcheck endpoints
  app.get('/healthz', (req, res) => {
    res.status(200).json({ status: 'ok', service: 'supportflow-api', dbClient });
  });

  app.get('/api/health', async (req, res) => {
    if (dbClient === 'postgres' && !options.store) {
      try {
        const dbClientRef = options.postgres || postgres;
        await dbClientRef.testConnection();
        return res.status(200).json({
          status: 'ok',
          service: 'supportflow-api',
          dbClient,
          database: 'connected',
          timestamp: new Date().toISOString()
        });
      } catch (err) {
        return res.status(503).json({
          status: 'error',
          service: 'supportflow-api',
          dbClient,
          database: 'disconnected',
          timestamp: new Date().toISOString()
        });
      }
    }

    return res.status(200).json({
      status: 'ok',
      service: 'supportflow-api',
      dbClient,
      timestamp: new Date().toISOString()
    });
  });

  // REST API Routes
  app.use('/api/auth', createAuthRouter(store));
  app.use('/api/tickets', createTicketRouter(store));
  app.use('/api/notifications', createNotificationRouter(store));

  // Unknown /api routes return structured JSON 404
  app.use('/api', (req, res) => {
    res.status(404).json({
      success: false,
      message: `API endpoint not found: ${req.method} ${req.originalUrl}`
    });
  });

  // Serve static frontend application when co-located (local npm start / dev)
  if (fs.existsSync(frontendDir)) {
    app.use(express.static(frontendDir, { index: 'index.html' }));
  }

  // Global error handler (never expose internal DB/SQL details to clients)
  app.use((err, req, res, _next) => {
    console.error('[SupportFlow API Error]', err);
    const status = err && Number.isInteger(err.status) ? err.status : 500;
    const isClientError = status >= 400 && status < 500;
    res.status(status).json({
      success: false,
      message: isClientError && err.message ? err.message : 'Internal server error'
    });
  });

  return app;
}

module.exports = { createApp, resolveStore };

