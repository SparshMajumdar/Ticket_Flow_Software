const express = require('express');
const { authenticateToken } = require('../middleware/auth');

function createNotificationRouter(store) {
  const router = express.Router();

  router.use(authenticateToken);

  // GET /api/notifications
  router.get('/', async (req, res, next) => {
    try {
      const notifications = await store.listNotifications();
      return res.json(notifications);
    } catch (err) {
      return next(err);
    }
  });

  // PATCH /api/notifications/read-all
  router.patch('/read-all', async (req, res, next) => {
    try {
      const updated = await store.markAllNotificationsRead();
      return res.json(updated);
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = createNotificationRouter;

