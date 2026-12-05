const express = require('express');
const { z } = require('zod');
const { AppError } = require('../middleware/errorHandler');
const {
  listUserNotifications,
  markNotificationRead,
  markAllNotificationsRead,
} = require('../services/notificationService');

const uuidSchema = z.string().uuid('Invalid notification ID');

function createNotificationsRouter(pool) {
  const router = express.Router();

  router.get('/notifications', async (req, res, next) => {
    try {
      const data = await listUserNotifications(pool, req.user.id);
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  });

  router.post('/notifications/:id/read', async (req, res, next) => {
    try {
      const notificationId = uuidSchema.parse(req.params.id);
      const updated = await markNotificationRead(pool, {
        notificationId,
        userId: req.user.id,
      });
      if (!updated) {
        throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Notification not found');
      }
      return res.status(200).json(updated);
    } catch (err) {
      return next(err);
    }
  });

  router.post('/notifications/read-all', async (req, res, next) => {
    try {
      const result = await markAllNotificationsRead(pool, req.user.id);
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createNotificationsRouter };
