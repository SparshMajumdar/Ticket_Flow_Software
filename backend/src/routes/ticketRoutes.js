const express = require('express');
const { authenticateToken, requireRole } = require('../middleware/auth');

const ALLOWED_STATUSES = [
  'Open',
  'Assigned',
  'In Progress',
  'Pending Customer',
  'Resolved',
  'Closed',
  'Escalated'
];

function formatTicketForUser(ticket, user) {
  if (!ticket) return null;
  if (user.role === 'staff') {
    return ticket;
  }
  return {
    ...ticket,
    comments: (ticket.comments || []).filter(c => !c.isInternal),
    history: (ticket.history || []).filter(h => h.action !== 'INTERNAL_NOTE')
  };
}

function createTicketRouter(store) {
  const router = express.Router();

  // All ticket routes require valid JWT authentication
  router.use(authenticateToken);

  // GET /api/tickets/metrics
  router.get('/metrics', async (req, res, next) => {
    try {
      const scope = req.user.role === 'staff' ? {} : { customerId: req.user.id };
      const metrics = await store.getMetrics(scope);
      return res.json(metrics);
    } catch (err) {
      return next(err);
    }
  });

  // GET /api/tickets
  router.get('/', async (req, res, next) => {
    try {
      const scope = req.user.role === 'staff' ? {} : { customerId: req.user.id };
      const tickets = await store.listTickets(scope);
      return res.json(tickets.map(t => formatTicketForUser(t, req.user)));
    } catch (err) {
      return next(err);
    }
  });

  // GET /api/tickets/:id
  router.get('/:id', async (req, res, next) => {
    try {
      const ticket = await store.getTicketById(req.params.id);
      if (!ticket) {
        return res.status(404).json({ success: false, message: 'Ticket not found.' });
      }

      if (req.user.role !== 'staff' && ticket.customer?.id !== req.user.id) {
        return res.status(403).json({ success: false, message: 'Forbidden. Access denied.' });
      }

      return res.json(formatTicketForUser(ticket, req.user));
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/tickets
  router.post('/', async (req, res, next) => {
    try {
      const { subject, description, category, priority, attachments, assignedEmployeeId } = req.body || {};
      if (!subject || !description) {
        return res.status(400).json({
          success: false,
          message: 'Ticket subject and description are required.'
        });
      }

      if (typeof store.findUserById === 'function') {
        const customerRecord = await store.findUserById(req.user.id);
        if (!customerRecord) {
          return res.status(401).json({
            success: false,
            message: 'Session user no longer exists. Please sign in again.'
          });
        }
      }

      const created = await store.createTicket({
        subject,
        description,
        category,
        priority,
        customer: req.user,
        attachments,
        assignedEmployeeId: assignedEmployeeId || null
      });

      return res.status(201).json(formatTicketForUser(created, req.user));
    } catch (err) {
      return next(err);
    }
  });

  // PATCH /api/tickets/:id/status
  router.patch('/:id/status', async (req, res, next) => {
    try {
      const { status } = req.body || {};
      if (!status || !ALLOWED_STATUSES.includes(status)) {
        return res.status(400).json({
          success: false,
          message: `Invalid status. Allowed values: ${ALLOWED_STATUSES.join(', ')}`
        });
      }

      const existing = await store.getTicketById(req.params.id);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Ticket not found.' });
      }

      if (req.user.role !== 'staff') {
        if (existing.customer?.id !== req.user.id) {
          return res.status(403).json({ success: false, message: 'Forbidden.' });
        }
        if (status !== 'Closed' || existing.status !== 'Resolved') {
          return res.status(403).json({
            success: false,
            message: 'Customers can only close resolved tickets.'
          });
        }
      }

      const updated = await store.updateTicketStatus(req.params.id, status, req.user);
      return res.json(formatTicketForUser(updated, req.user));
    } catch (err) {
      return next(err);
    }
  });

  // PATCH /api/tickets/:id/assign (Staff only)
  router.patch('/:id/assign', requireRole('staff'), async (req, res, next) => {
    try {
      const { employeeId } = req.body || {};
      const updated = await store.assignTicket(req.params.id, employeeId || null, req.user);
      if (!updated) {
        return res.status(404).json({ success: false, message: 'Ticket not found.' });
      }
      return res.json(updated);
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/tickets/:id/escalate (Staff only)
  router.post('/:id/escalate', requireRole('staff'), async (req, res, next) => {
    try {
      const updated = await store.escalateTicket(req.params.id, req.user);
      if (!updated) {
        return res.status(404).json({ success: false, message: 'Ticket not found.' });
      }
      return res.json(updated);
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/tickets/:id/comments
  router.post('/:id/comments', async (req, res, next) => {
    try {
      const { text, isInternal } = req.body || {};
      if (!text || !String(text).trim()) {
        return res.status(400).json({ success: false, message: 'Comment text is required.' });
      }

      const existing = await store.getTicketById(req.params.id);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Ticket not found.' });
      }

      if (req.user.role !== 'staff' && existing.customer?.id !== req.user.id) {
        return res.status(403).json({ success: false, message: 'Forbidden.' });
      }

      const internalFlag = req.user.role === 'staff' ? Boolean(isInternal) : false;
      const authorRole = req.user.role === 'staff' ? 'agent' : 'customer';

      const comment = await store.addTicketComment(req.params.id, {
        author: req.user.name,
        authorId: req.user.id,
        authorRole,
        isInternal: internalFlag,
        text
      });

      return res.status(201).json(comment);
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = createTicketRouter;

