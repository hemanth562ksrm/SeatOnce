const express = require('express');
const { z } = require('zod');
const { requireRole, STAFF_ROLES } = require('../middleware/auth');
const { AppError } = require('../middleware/errorHandler');
const { recordAuditLog } = require('../services/auditService');
const { createNotification } = require('../services/notificationService');

const uuidSchema = z.string().uuid('Invalid ID');

const createTicketSchema = z.object({
  reservation_id: z.string().uuid().optional().nullable(),
  subject: z.string().trim().min(3, 'Subject must be at least 3 characters').max(160),
  message: z.string().trim().min(5, 'Message must be at least 5 characters').max(2000),
});

const updateTicketSchema = z
  .object({
    status: z.enum(['open', 'in_progress', 'resolved', 'closed']).optional(),
    staff_notes: z.string().trim().max(2000).optional().nullable(),
    assign_to_me: z.boolean().optional(),
  })
  .refine((d) => Object.values(d).some((v) => v !== undefined), {
    message: 'Provide at least one field to update',
  });

function createSupportRouter(pool) {
  const router = express.Router();

  // Any authenticated user can submit a support request (and link only their own reservation)
  router.post('/support/tickets', async (req, res, next) => {
    try {
      const { reservation_id, subject, message } = createTicketSchema.parse(req.body);

      if (reservation_id) {
        const resCheck = await pool.query(
          'SELECT id FROM reservations WHERE id = $1 AND user_id = $2',
          [reservation_id, req.user.id]
        );
        if (resCheck.rows.length === 0) {
          throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Referenced reservation not found');
        }
      }

      const inserted = await pool.query(
        `INSERT INTO support_tickets (user_id, reservation_id, subject, message)
         VALUES ($1, $2, $3, $4)
         RETURNING id, user_id, reservation_id, assigned_to, subject, message, status, staff_notes, resolved_at, created_at, updated_at`,
        [req.user.id, reservation_id || null, subject, message]
      );
      return res.status(201).json({ ticket: inserted.rows[0] });
    } catch (err) {
      return next(err);
    }
  });

  // Staff (SUPER_ADMIN, ADMIN, SUPPORT_STAFF) see all support tickets; USER/ORGANIZER see only their own
  router.get('/support/tickets', async (req, res, next) => {
    try {
      const isStaff = STAFF_ROLES.includes(req.user.role);
      const params = [];
      const conditions = [];
      let idx = 1;

      if (!isStaff) {
        params.push(req.user.id);
        conditions.push(`t.user_id = $${idx++}`);
      } else {
        if (
          typeof req.query.status === 'string' &&
          ['open', 'in_progress', 'resolved', 'closed'].includes(req.query.status)
        ) {
          params.push(req.query.status);
          conditions.push(`t.status = $${idx++}`);
        }
        if (typeof req.query.q === 'string' && req.query.q.trim()) {
          params.push(`%${req.query.q.trim()}%`);
          conditions.push(
            `(t.subject ILIKE $${idx} OR u.name ILIKE $${idx} OR u.email ILIKE $${idx} OR COALESCE(r.booking_code, '') ILIKE $${idx})`
          );
          idx++;
        }
      }

      const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const result = await pool.query(
        `SELECT
           t.id,
           t.user_id,
           u.name AS customer_name,
           u.email AS customer_email,
           t.reservation_id,
           r.booking_code,
           t.assigned_to,
           a.name AS assigned_name,
           t.subject,
           t.message,
           t.status,
           t.staff_notes,
           t.resolved_at,
           t.created_at,
           t.updated_at
         FROM support_tickets t
         JOIN users u ON u.id = t.user_id
         LEFT JOIN reservations r ON r.id = t.reservation_id
         LEFT JOIN users a ON a.id = t.assigned_to
         ${whereSql}
         ORDER BY t.created_at DESC`,
        params
      );

      return res.status(200).json({ tickets: result.rows });
    } catch (err) {
      return next(err);
    }
  });

  // Only SUPER_ADMIN, ADMIN, SUPPORT_STAFF can respond to / resolve customer support requests
  router.patch(
    '/support/tickets/:id',
    requireRole('SUPER_ADMIN', 'ADMIN', 'SUPPORT_STAFF'),
    async (req, res, next) => {
      try {
        const ticketId = uuidSchema.parse(req.params.id);
        const { status, staff_notes, assign_to_me } = updateTicketSchema.parse(req.body);

        const existingRes = await pool.query(
          'SELECT id, user_id, subject, status, staff_notes, assigned_to, resolved_at FROM support_tickets WHERE id = $1',
          [ticketId]
        );
        if (existingRes.rows.length === 0) {
          throw new AppError(404, 'TICKET_NOT_FOUND', 'Support ticket not found');
        }
        const current = existingRes.rows[0];
        const nextStatus = status !== undefined ? status : current.status;
        const nextNotes = staff_notes !== undefined ? staff_notes : current.staff_notes;
        const nextAssigned = assign_to_me ? req.user.id : current.assigned_to;
        const nextResolvedAt =
          nextStatus === 'resolved' || nextStatus === 'closed'
            ? current.resolved_at || new Date().toISOString()
            : null;

        const updated = await pool.query(
          `UPDATE support_tickets
           SET status = $1,
               staff_notes = $2,
               assigned_to = $3,
               resolved_at = $4,
               updated_at = clock_timestamp()
           WHERE id = $5
           RETURNING id, user_id, reservation_id, assigned_to, subject, message, status, staff_notes, resolved_at, created_at, updated_at`,
          [nextStatus, nextNotes, nextAssigned, nextResolvedAt, ticketId]
        );

        await recordAuditLog(pool, {
          actor: req.user,
          action: 'SUPPORT_TICKET_UPDATED',
          targetType: 'support_ticket',
          targetId: ticketId,
          details: { status: nextStatus },
        });

        await createNotification(pool, {
          userId: current.user_id,
          type: 'event_updated',
          title: `Support ticket ${nextStatus.replace('_', ' ')}`,
          message: `Update on "${current.subject}": ${nextNotes || `Status changed to ${nextStatus}.`}`,
        });

        return res.status(200).json({ ticket: updated.rows[0] });
      } catch (err) {
        return next(err);
      }
    }
  );

  return router;
}

module.exports = { createSupportRouter };
