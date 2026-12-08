const path = require('node:path');
const express = require('express');
const cors = require('cors');
const config = require('./config/env');
const { createMemoryStore } = require('./repositories/store');
const createAuthRouter = require('./routes/authRoutes');
const createTicketRouter = require('./routes/ticketRoutes');
const createNotificationRouter = require('./routes/notificationRoutes');

function createApp(options = {}) {
  const app = express();
  const store = options.store || createMemoryStore();
  const frontendDir = path.resolve(__dirname, '../../frontend');

  // Core middleware
  app.use(cors({ origin: config.corsOrigin }));
  app.use(express.json({ limit: '1mb' }));

  // Healthcheck endpoints
  app.get('/healthz', (req, res) => {
    res.status(200).json({ status: 'ok', service: 'supportflow-api', dbClient: config.dbClient });
  });

  app.get('/api/health', (req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'supportflow-api',
      dbClient: config.dbClient,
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

  // Serve static frontend application
  app.use(express.static(frontendDir, { index: 'index.html' }));

  // Global error handler
  app.use((err, req, res, _next) => {
    console.error('[SupportFlow API Error]', err);
    res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Internal server error'
    });
  });

  return app;
}

module.exports = { createApp };

