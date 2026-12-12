/**
 * PostgreSQL Repository Layer
 * Implements all SupportFlow store operations using parameterized SQL queries
 * and transactions against PostgreSQL 16.
 */
const crypto = require('node:crypto');
const postgres = require('../db/postgres');
const { sanitizeUser } = require('./store');
const { calculateSla, getSlaMinutesForPriority } = require('../utils/sla');

const ALLOWED_PRIORITIES = ['Low', 'Medium', 'High', 'Critical'];

function toIsoString(value) {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function formatTimeAgo(createdAt) {
  if (!createdAt) return 'Just now';
  const diffMs = Math.max(0, Date.now() - new Date(createdAt).getTime());
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function createHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function generateId(prefix) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function mapUserRow(row) {
  if (!row) return null;
  const user = {
    id: row.id,
    name: row.name,
    email: row.email,
    company: row.company || 'Enterprise Partner',
    role: row.role,
    avatarText: row.avatar_text,
    passwordHash: row.password_hash,
    createdAt: toIsoString(row.created_at)
  };
  if (row.job_title) {
    user.jobTitle = row.job_title;
  }
  return user;
}

function mapNotificationRow(row) {
  return {
    id: row.id,
    category: row.category,
    urgent: Boolean(row.urgent),
    unread: Boolean(row.unread),
    title: row.title,
    message: row.message,
    timeAgo: formatTimeAgo(row.created_at),
    ticketId: row.ticket_id || null
  };
}

function createPostgresStore(db = postgres) {
  async function hydrateTickets(ticketRows) {
    if (!ticketRows || ticketRows.length === 0) {
      return [];
    }

    const ticketIds = ticketRows.map((row) => row.id);

    const [attachmentsRes, commentsRes, historyRes] = await Promise.all([
      db.query(
        `SELECT ticket_id, name, size, mime_type, url
         FROM ticket_attachments
         WHERE ticket_id = ANY($1::varchar[])
         ORDER BY id ASC`,
        [ticketIds]
      ),
      db.query(
        `SELECT id, ticket_id, author_name, author_role, is_internal, body, created_at
         FROM ticket_comments
         WHERE ticket_id = ANY($1::varchar[])
         ORDER BY created_at ASC, id ASC`,
        [ticketIds]
      ),
      db.query(
        `SELECT id, ticket_id, action, actor_name, details, created_at
         FROM ticket_history
         WHERE ticket_id = ANY($1::varchar[])
         ORDER BY created_at ASC, id ASC`,
        [ticketIds]
      )
    ]);

    const attachmentsByTicket = new Map();
    for (const row of attachmentsRes.rows) {
      if (!attachmentsByTicket.has(row.ticket_id)) {
        attachmentsByTicket.set(row.ticket_id, []);
      }
      const att = {
        name: row.name,
        size: row.size,
        type: row.mime_type
      };
      if (row.url) {
        att.url = row.url;
      }
      attachmentsByTicket.get(row.ticket_id).push(att);
    }

    const commentsByTicket = new Map();
    for (const row of commentsRes.rows) {
      if (!commentsByTicket.has(row.ticket_id)) {
        commentsByTicket.set(row.ticket_id, []);
      }
      commentsByTicket.get(row.ticket_id).push({
        id: row.id,
        author: row.author_name,
        authorRole: row.author_role,
        isInternal: Boolean(row.is_internal),
        text: row.body,
        timestamp: toIsoString(row.created_at)
      });
    }

    const historyByTicket = new Map();
    for (const row of historyRes.rows) {
      if (!historyByTicket.has(row.ticket_id)) {
        historyByTicket.set(row.ticket_id, []);
      }
      historyByTicket.get(row.ticket_id).push({
        id: row.id,
        action: row.action,
        user: row.actor_name,
        details: row.details,
        timestamp: toIsoString(row.created_at)
      });
    }

    const now = Date.now();
    return ticketRows.map((row) => {
      const ticket = {
        id: row.id,
        subject: row.subject,
        description: row.description,
        category: row.category,
        priority: row.priority,
        status: row.status,
        customer: {
          id: row.customer_id,
          name: row.customer_name,
          email: row.customer_email,
          company: row.customer_company || 'Enterprise Partner'
        },
        assignedEmployee: row.assigned_id
          ? {
              id: row.assigned_id,
              name: row.assigned_name,
              role: row.assigned_job_title || 'Support Staff'
            }
          : null,
        sla: {
          deadline: toIsoString(row.sla_deadline),
          minutesRemaining: 0,
          state: 'Safe'
        },
        attachments: attachmentsByTicket.get(row.id) || [],
        comments: commentsByTicket.get(row.id) || [],
        history: historyByTicket.get(row.id) || [],
        createdAt: toIsoString(row.created_at),
        updatedAt: toIsoString(row.updated_at)
      };
      return calculateSla(ticket, now);
    });
  }

  return {
    dbClient: 'postgres',

    // --- Users ---
    async findUserByEmail(email) {
      const normalized = String(email || '').trim().toLowerCase();
      if (!normalized) return null;
      const result = await db.query(
        `SELECT id, name, email, company, role, job_title, avatar_text, password_hash, created_at
         FROM users
         WHERE LOWER(email) = $1
         LIMIT 1`,
        [normalized]
      );
      return mapUserRow(result.rows[0]);
    },

    async findUserById(id) {
      if (!id) return null;
      const result = await db.query(
        `SELECT id, name, email, company, role, job_title, avatar_text, password_hash, created_at
         FROM users
         WHERE id = $1
         LIMIT 1`,
        [id]
      );
      return mapUserRow(result.rows[0]);
    },

    async listStaff() {
      const result = await db.query(
        `SELECT id, name, email, job_title, avatar_text
         FROM users
         WHERE role = 'staff'
         ORDER BY id ASC`
      );
      return result.rows.map((row) => ({
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.job_title || 'Support Staff',
        avatarText: row.avatar_text
      }));
    },

    async createCustomer({ name, email, company, passwordHash }) {
      const normalizedEmail = String(email).trim().toLowerCase();
      const trimmedName = String(name).trim();
      const companyName = company ? String(company).trim() : 'Enterprise Partner';
      const initials = trimmedName
        .split(/\s+/)
        .map((part) => part[0])
        .join('')
        .substring(0, 2)
        .toUpperCase() || 'CU';

      const id = `usr_${crypto.randomBytes(6).toString('hex')}`;
      const nowIso = new Date().toISOString();

      try {
        const createdUser = await db.withTransaction(async (client) => {
          const userRes = await client.query(
            `INSERT INTO users (
               id, name, email, company, role, avatar_text, password_hash, created_at, updated_at
             )
             VALUES ($1, $2, $3, $4, 'customer', $5, $6, $7, $7)
             RETURNING id, name, email, company, role, job_title, avatar_text, password_hash, created_at`,
            [id, trimmedName, normalizedEmail, companyName, initials, passwordHash, nowIso]
          );

          await client.query(
            `INSERT INTO notifications (
               id, user_id, category, urgent, unread, title, message, ticket_id, created_at
             )
             VALUES ($1, $2, 'status', FALSE, TRUE, $3, $4, NULL, $5)`,
            [
              generateId('notif'),
              id,
              'Welcome to SupportFlow',
              `Hello ${trimmedName}! Your customer account for ${companyName} is active.`,
              nowIso
            ]
          );

          return mapUserRow(userRes.rows[0]);
        });

        return sanitizeUser(createdUser);
      } catch (err) {
        if (err && err.code === '23505') {
          throw createHttpError(409, 'An account with this corporate email already exists.');
        }
        throw err;
      }
    },

    async updateUserPassword(email, passwordHash) {
      const normalizedEmail = String(email || '').trim().toLowerCase();
      if (!normalizedEmail) return false;
      const result = await db.query(
        `UPDATE users
         SET password_hash = $1, updated_at = NOW()
         WHERE LOWER(email) = $2 AND role = 'customer'`,
        [passwordHash, normalizedEmail]
      );
      return result.rowCount > 0;
    },

    // --- Tickets ---
    async listTickets({ customerId } = {}) {
      const params = [];
      let whereClause = '';
      if (customerId) {
        params.push(customerId);
        whereClause = 'WHERE t.customer_id = $1';
      }

      const result = await db.query(
        `SELECT
           t.id,
           t.subject,
           t.description,
           t.category,
           t.priority,
           t.status,
           t.sla_deadline,
           t.created_at,
           t.updated_at,
           c.id AS customer_id,
           c.name AS customer_name,
           c.email AS customer_email,
           c.company AS customer_company,
           e.id AS assigned_id,
           e.name AS assigned_name,
           e.job_title AS assigned_job_title
         FROM tickets t
         JOIN users c ON c.id = t.customer_id
         LEFT JOIN users e ON e.id = t.assigned_employee_id
         ${whereClause}
         ORDER BY t.created_at DESC, t.id DESC`,
        params
      );

      return hydrateTickets(result.rows);
    },

    async getTicketById(id) {
      if (!id) return null;
      const result = await db.query(
        `SELECT
           t.id,
           t.subject,
           t.description,
           t.category,
           t.priority,
           t.status,
           t.sla_deadline,
           t.created_at,
           t.updated_at,
           c.id AS customer_id,
           c.name AS customer_name,
           c.email AS customer_email,
           c.company AS customer_company,
           e.id AS assigned_id,
           e.name AS assigned_name,
           e.job_title AS assigned_job_title
         FROM tickets t
         JOIN users c ON c.id = t.customer_id
         LEFT JOIN users e ON e.id = t.assigned_employee_id
         WHERE t.id = $1
         LIMIT 1`,
        [id]
      );

      const hydrated = await hydrateTickets(result.rows);
      return hydrated[0] || null;
    },

    async createTicket({ subject, description, category, priority, customer, attachments, assignedEmployeeId }) {
      const finalPriority = priority || 'Medium';
      if (!ALLOWED_PRIORITIES.includes(finalPriority)) {
        throw createHttpError(400, `Invalid priority. Allowed values: ${ALLOWED_PRIORITIES.join(', ')}`);
      }
      if (!customer || !customer.id) {
        throw createHttpError(400, 'Valid customer record is required to create a ticket.');
      }

      const finalCategory = category || 'General';
      const slaMinutes = getSlaMinutesForPriority(finalPriority);
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const deadlineIso = new Date(nowMs + slaMinutes * 60 * 1000).toISOString();

      try {
        const ticketId = await db.withTransaction(async (client) => {
          let staffUser = null;
          if (assignedEmployeeId) {
            const staffRes = await client.query(
              `SELECT id, name
               FROM users
               WHERE id = $1 AND role = 'staff'
               LIMIT 1`,
              [assignedEmployeeId]
            );
            staffUser = staffRes.rows[0] || null;
          }

          const seqRes = await client.query("SELECT nextval('ticket_number_seq') AS seq");
          const nextTicketId = `SF-${seqRes.rows[0].seq}`;
          const initialStatus = staffUser ? 'Assigned' : 'Open';

          await client.query(
            `INSERT INTO tickets (
               id, subject, description, category, priority, status,
               customer_id, assigned_employee_id, sla_deadline, created_at, updated_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
            [
              nextTicketId,
              String(subject).trim(),
              String(description).trim(),
              finalCategory,
              finalPriority,
              initialStatus,
              customer.id,
              staffUser ? staffUser.id : null,
              deadlineIso,
              nowIso
            ]
          );

          if (Array.isArray(attachments)) {
            for (const att of attachments) {
              if (!att || !att.name) continue;
              await client.query(
                `INSERT INTO ticket_attachments (ticket_id, name, size, mime_type, url, created_at)
                 VALUES ($1, $2, $3, $4, $5, $6)`,
                [
                  nextTicketId,
                  String(att.name),
                  String(att.size || '0 KB'),
                  String(att.type || att.mimeType || 'application/octet-stream'),
                  att.url || null,
                  nowIso
                ]
              );
            }
          }

          await client.query(
            `INSERT INTO ticket_history (id, ticket_id, action, actor_name, details, created_at)
             VALUES ($1, $2, 'CREATED', $3, $4, $5)`,
            [
              generateId('h'),
              nextTicketId,
              customer.name,
              `Ticket submitted with priority ${finalPriority}`,
              nowIso
            ]
          );

          if (staffUser) {
            await client.query(
              `INSERT INTO ticket_history (id, ticket_id, action, actor_name, details, created_at)
               VALUES ($1, $2, 'ASSIGNED', $3, $4, $5)`,
              [
                generateId('h'),
                nextTicketId,
                customer.name,
                `Assigned to ${staffUser.name}`,
                nowIso
              ]
            );
          }

          await client.query(
            `INSERT INTO notifications (
               id, user_id, category, urgent, unread, title, message, ticket_id, created_at
             )
             VALUES ($1, $2, 'status', $3, TRUE, $4, $5, $6, $7)`,
            [
              generateId('notif'),
              customer.id,
              finalPriority === 'Critical',
              `Ticket #${nextTicketId} Submitted`,
              `${String(subject).trim()} (${finalPriority} priority)`,
              nextTicketId,
              nowIso
            ]
          );

          return nextTicketId;
        });

        return this.getTicketById(ticketId);
      } catch (err) {
        if (err && (err.code === '23503' || err.code === '23514')) {
          throw createHttpError(400, 'Invalid ticket data or customer reference.');
        }
        throw err;
      }
    },

    async updateTicketStatus(id, newStatus, actor) {
      const updated = await db.withTransaction(async (client) => {
        const existingRes = await client.query(
          'SELECT id, status, customer_id FROM tickets WHERE id = $1 FOR UPDATE',
          [id]
        );
        if (existingRes.rowCount === 0) {
          return false;
        }

        const oldStatus = existingRes.rows[0].status;
        const customerId = existingRes.rows[0].customer_id;
        const nowIso = new Date().toISOString();

        await client.query(
          'UPDATE tickets SET status = $1, updated_at = $2 WHERE id = $3',
          [newStatus, nowIso, id]
        );

        await client.query(
          `INSERT INTO ticket_history (id, ticket_id, action, actor_name, details, created_at)
           VALUES ($1, $2, 'STATUS_CHANGED', $3, $4, $5)`,
          [
            generateId('h'),
            id,
            actor.name,
            `Status updated from ${oldStatus} to ${newStatus}`,
            nowIso
          ]
        );

        await client.query(
          `INSERT INTO notifications (
             id, user_id, category, urgent, unread, title, message, ticket_id, created_at
           )
           VALUES ($1, $2, 'status', FALSE, TRUE, $3, $4, $5, $6)`,
          [
            generateId('notif'),
            customerId,
            `Ticket #${id} marked as ${newStatus}`,
            `${actor.name} updated status from ${oldStatus} to ${newStatus}.`,
            id,
            nowIso
          ]
        );

        return true;
      });

      if (!updated) return null;
      return this.getTicketById(id);
    },

    async assignTicket(id, employeeId, actor) {
      const updated = await db.withTransaction(async (client) => {
        const existingRes = await client.query(
          'SELECT id, status FROM tickets WHERE id = $1 FOR UPDATE',
          [id]
        );
        if (existingRes.rowCount === 0) {
          return false;
        }

        const currentStatus = existingRes.rows[0].status;
        let staffUser = null;

        if (employeeId) {
          const staffRes = await client.query(
            `SELECT id, name, job_title
             FROM users
             WHERE id = $1 AND role = 'staff'
             LIMIT 1`,
            [employeeId]
          );
          staffUser = staffRes.rows[0] || null;
        }

        const nextStatus = currentStatus === 'Open' && staffUser ? 'Assigned' : currentStatus;
        const nowIso = new Date().toISOString();

        await client.query(
          `UPDATE tickets
           SET assigned_employee_id = $1, status = $2, updated_at = $3
           WHERE id = $4`,
          [staffUser ? staffUser.id : null, nextStatus, nowIso, id]
        );

        await client.query(
          `INSERT INTO ticket_history (id, ticket_id, action, actor_name, details, created_at)
           VALUES ($1, $2, 'ASSIGNED', $3, $4, $5)`,
          [
            generateId('h'),
            id,
            actor.name,
            staffUser ? `Assigned to ${staffUser.name}` : 'Unassigned from current agent',
            nowIso
          ]
        );

        return true;
      });

      if (!updated) return null;
      return this.getTicketById(id);
    },

    async escalateTicket(id, actor) {
      const updated = await db.withTransaction(async (client) => {
        const existingRes = await client.query(
          'SELECT id, customer_id FROM tickets WHERE id = $1 FOR UPDATE',
          [id]
        );
        if (existingRes.rowCount === 0) {
          return false;
        }

        const customerId = existingRes.rows[0].customer_id;
        const nowIso = new Date().toISOString();

        await client.query(
          `UPDATE tickets
           SET status = 'Escalated', priority = 'Critical', updated_at = $1
           WHERE id = $2`,
          [nowIso, id]
        );

        await client.query(
          `INSERT INTO ticket_history (id, ticket_id, action, actor_name, details, created_at)
           VALUES ($1, $2, 'ESCALATED', $3, $4, $5)`,
          [
            generateId('h'),
            id,
            actor.name,
            'Ticket escalated: priority elevated to Critical and flagged for supervisor triage.',
            nowIso
          ]
        );

        await client.query(
          `INSERT INTO notifications (
             id, user_id, category, urgent, unread, title, message, ticket_id, created_at
           )
           VALUES ($1, $2, 'sla', TRUE, TRUE, $3, $4, $5, $6)`,
          [
            generateId('notif'),
            customerId,
            `SLA Escalation: Ticket #${id}`,
            `Priority elevated to Critical by ${actor.name} for immediate triage.`,
            id,
            nowIso
          ]
        );

        return true;
      });

      if (!updated) return null;
      return this.getTicketById(id);
    },

    async addTicketComment(id, { author, authorId, authorRole, isInternal, text }) {
      const commentId = generateId('c');
      const nowIso = new Date().toISOString();
      const internalFlag = Boolean(isInternal);
      const trimmedText = String(text).trim();

      const inserted = await db.withTransaction(async (client) => {
        const existingRes = await client.query(
          'SELECT id FROM tickets WHERE id = $1 FOR UPDATE',
          [id]
        );
        if (existingRes.rowCount === 0) {
          return null;
        }

        await client.query(
          `INSERT INTO ticket_comments (
             id, ticket_id, author_id, author_name, author_role, is_internal, body, created_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            commentId,
            id,
            authorId || null,
            author,
            authorRole,
            internalFlag,
            trimmedText,
            nowIso
          ]
        );

        await client.query(
          'UPDATE tickets SET updated_at = $1 WHERE id = $2',
          [nowIso, id]
        );

        await client.query(
          `INSERT INTO ticket_history (id, ticket_id, action, actor_name, details, created_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            generateId('h'),
            id,
            internalFlag ? 'INTERNAL_NOTE' : 'COMMENT_ADDED',
            author,
            internalFlag ? 'Added private internal note' : 'Added public customer reply',
            nowIso
          ]
        );

        return {
          id: commentId,
          author,
          authorRole,
          isInternal: internalFlag,
          text: trimmedText,
          timestamp: nowIso
        };
      });

      return inserted;
    },

    async getMetrics({ customerId } = {}) {
      const params = [];
      let whereClause = '';
      if (customerId) {
        params.push(customerId);
        whereClause = 'WHERE customer_id = $1';
      }

      const result = await db.query(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE status = 'Open')::int AS open,
           COUNT(*) FILTER (WHERE status = 'Assigned')::int AS assigned,
           COUNT(*) FILTER (WHERE status = 'In Progress')::int AS in_progress,
           COUNT(*) FILTER (WHERE status = 'Pending Customer')::int AS pending,
           COUNT(*) FILTER (WHERE status = 'Resolved')::int AS resolved,
           COUNT(*) FILTER (WHERE status = 'Closed')::int AS closed,
           COUNT(*) FILTER (WHERE status = 'Escalated')::int AS escalated,
           COUNT(*) FILTER (
             WHERE ROUND(EXTRACT(EPOCH FROM (sla_deadline - NOW())) / 60.0) <= 120
           )::int AS at_risk_or_overdue
         FROM tickets
         ${whereClause}`,
        params
      );

      const row = result.rows[0] || {
        total: 0,
        open: 0,
        assigned: 0,
        in_progress: 0,
        pending: 0,
        resolved: 0,
        closed: 0,
        escalated: 0,
        at_risk_or_overdue: 0
      };

      return {
        total: row.total,
        open: row.open,
        assigned: row.assigned,
        inProgress: row.in_progress,
        pending: row.pending,
        resolved: row.resolved,
        closed: row.closed,
        escalated: row.escalated,
        atRiskOrOverdue: row.at_risk_or_overdue,
        active: row.open + row.assigned + row.in_progress + row.pending + row.escalated
      };
    },

    // --- Notifications ---
    async listNotifications({ userId, role } = {}) {
      if (role === 'customer' && userId) {
        const result = await db.query(
          `SELECT n.id, n.category, n.urgent, n.unread, n.title, n.message, n.ticket_id, n.created_at
           FROM notifications n
           LEFT JOIN tickets t ON t.id = n.ticket_id
           WHERE n.user_id = $1
              OR (t.customer_id = $1 AND n.category <> 'mentions')
           ORDER BY n.created_at DESC, n.id ASC`,
          [userId]
        );
        return result.rows.map(mapNotificationRow);
      }

      const result = await db.query(
        `SELECT id, category, urgent, unread, title, message, ticket_id, created_at
         FROM notifications
         ORDER BY created_at DESC, id ASC`
      );
      return result.rows.map(mapNotificationRow);
    },

    async markAllNotificationsRead({ userId, role } = {}) {
      if (role === 'customer' && userId) {
        await db.query(
          `UPDATE notifications n
           SET unread = FALSE
           WHERE n.unread = TRUE
             AND (
               n.user_id = $1
               OR EXISTS (
                 SELECT 1 FROM tickets t
                 WHERE t.id = n.ticket_id AND t.customer_id = $1
               )
             )
             AND n.category <> 'mentions'`,
          [userId]
        );
        return this.listNotifications({ userId, role });
      }

      await db.query(
        `UPDATE notifications
         SET unread = FALSE
         WHERE unread = TRUE`
      );
      return this.listNotifications({ userId, role });
    }
  };
}

module.exports = {
  createPostgresStore
};

