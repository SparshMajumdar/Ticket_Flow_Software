/**
 * Data Access Repository Layer
 * Uses an in-memory seeded store by default and exposes async methods matching
 * future PostgreSQL queries so the DB layer can be swapped without changing routes.
 */
const { createSeedUsers, createSeedTickets, createSeedNotifications } = require('../db/seedData');
const { calculateSla, getSlaMinutesForPriority } = require('../utils/sla');

function sanitizeUser(user) {
  if (!user) return null;
  const { passwordHash, ...safeUser } = user;
  if (safeUser.role === 'staff' && safeUser.jobTitle) {
    return {
      ...safeUser,
      jobTitle: safeUser.jobTitle,
      displayRole: safeUser.jobTitle
    };
  }
  return safeUser;
}

function createMemoryStore() {
  const users = createSeedUsers();
  const tickets = createSeedTickets();
  const notifications = createSeedNotifications();
  let ticketSequence = 8496;

  return {
    dbClient: 'memory',

    // --- Users ---
    async findUserByEmail(email) {
      const normalized = String(email || '').trim().toLowerCase();
      return users.find(u => u.email.toLowerCase() === normalized) || null;
    },

    async findUserById(id) {
      return users.find(u => u.id === id) || null;
    },

    async listStaff() {
      return users
        .filter(u => u.role === 'staff')
        .map(u => ({
          id: u.id,
          name: u.name,
          email: u.email,
          role: u.jobTitle || 'Support Staff',
          avatarText: u.avatarText
        }));
    },

    async createCustomer({ name, email, company, passwordHash }) {
      const normalizedEmail = String(email).trim().toLowerCase();
      const trimmedName = String(name).trim();
      const initials = trimmedName
        .split(/\s+/)
        .map(n => n[0])
        .join('')
        .substring(0, 2)
        .toUpperCase() || 'CU';

      const newCustomer = {
        id: `usr_${Math.floor(1000 + Math.random() * 9000)}`,
        name: trimmedName,
        email: normalizedEmail,
        company: company ? String(company).trim() : 'Enterprise Partner',
        role: 'customer',
        avatarText: initials,
        passwordHash,
        createdAt: new Date().toISOString()
      };

      users.push(newCustomer);

      notifications.unshift({
        id: `notif_${Date.now()}`,
        userId: newCustomer.id,
        category: 'status',
        urgent: false,
        unread: true,
        title: 'Welcome to SupportFlow',
        message: `Hello ${newCustomer.name}! Your customer account for ${newCustomer.company} is active.`,
        timeAgo: 'Just now',
        ticketId: null
      });

      return sanitizeUser(newCustomer);
    },

    async updateUserPassword(email, passwordHash) {
      const normalizedEmail = String(email).trim().toLowerCase();
      const user = users.find(u => u.email.toLowerCase() === normalizedEmail && u.role === 'customer');
      if (!user) return false;
      user.passwordHash = passwordHash;
      return true;
    },

    // --- Tickets ---
    async listTickets({ customerId } = {}) {
      const now = Date.now();
      const filtered = customerId
        ? tickets.filter(t => t.customer && t.customer.id === customerId)
        : tickets;
      return filtered.map(t => calculateSla(t, now));
    },

    async getTicketById(id) {
      const ticket = tickets.find(t => t.id === id);
      return ticket ? calculateSla(ticket) : null;
    },

    async createTicket({ subject, description, category, priority, customer, attachments, assignedEmployeeId }) {
      const id = `SF-${ticketSequence++}`;
      const slaMinutes = getSlaMinutesForPriority(priority);
      const nowIso = new Date().toISOString();
      const deadlineIso = new Date(Date.now() + slaMinutes * 60 * 1000).toISOString();
      const staffUser = assignedEmployeeId
        ? users.find(u => u.id === assignedEmployeeId && u.role === 'staff')
        : null;

      const history = [
        {
          id: `h_${Date.now()}`,
          action: 'CREATED',
          user: customer.name,
          details: `Ticket submitted with priority ${priority || 'Medium'}`,
          timestamp: nowIso
        }
      ];

      if (staffUser) {
        history.push({
          id: `h_${Date.now()}_assign`,
          action: 'ASSIGNED',
          user: customer.name,
          details: `Assigned to ${staffUser.name}`,
          timestamp: nowIso
        });
      }

      const newTicket = {
        id,
        subject: String(subject).trim(),
        description: String(description).trim(),
        category: category || 'General',
        priority: priority || 'Medium',
        status: staffUser ? 'Assigned' : 'Open',
        customer: {
          id: customer.id,
          name: customer.name,
          email: customer.email,
          company: customer.company || 'Enterprise Partner'
        },
        assignedEmployee: staffUser
          ? { id: staffUser.id, name: staffUser.name, role: staffUser.jobTitle || 'Support Staff' }
          : null,
        sla: {
          deadline: deadlineIso,
          minutesRemaining: slaMinutes,
          state: slaMinutes <= 120 ? 'At Risk' : 'Safe'
        },
        attachments: Array.isArray(attachments) ? attachments : [],
        comments: [],
        history,
        createdAt: nowIso,
        updatedAt: nowIso
      };

      tickets.unshift(newTicket);
      return calculateSla(newTicket);
    },

    async updateTicketStatus(id, newStatus, actor) {
      const ticket = tickets.find(t => t.id === id);
      if (!ticket) return null;

      const oldStatus = ticket.status;
      const nowIso = new Date().toISOString();
      ticket.status = newStatus;
      ticket.updatedAt = nowIso;
      ticket.history.push({
        id: `h_${Date.now()}`,
        action: 'STATUS_CHANGED',
        user: actor.name,
        details: `Status updated from ${oldStatus} to ${newStatus}`,
        timestamp: nowIso
      });

      return calculateSla(ticket);
    },

    async assignTicket(id, employeeId, actor) {
      const ticket = tickets.find(t => t.id === id);
      if (!ticket) return null;

      const staffUser = employeeId
        ? users.find(u => u.id === employeeId && u.role === 'staff')
        : null;

      const nowIso = new Date().toISOString();
      ticket.assignedEmployee = staffUser
        ? { id: staffUser.id, name: staffUser.name, role: staffUser.jobTitle || 'Support Staff' }
        : null;

      if (ticket.status === 'Open' && staffUser) {
        ticket.status = 'Assigned';
      }

      ticket.updatedAt = nowIso;
      ticket.history.push({
        id: `h_${Date.now()}`,
        action: 'ASSIGNED',
        user: actor.name,
        details: staffUser ? `Assigned to ${staffUser.name}` : 'Unassigned from current agent',
        timestamp: nowIso
      });

      return calculateSla(ticket);
    },

    async escalateTicket(id, actor) {
      const ticket = tickets.find(t => t.id === id);
      if (!ticket) return null;

      const nowIso = new Date().toISOString();
      ticket.status = 'Escalated';
      ticket.priority = 'Critical';
      ticket.updatedAt = nowIso;
      ticket.history.push({
        id: `h_${Date.now()}`,
        action: 'ESCALATED',
        user: actor.name,
        details: 'Ticket escalated: priority elevated to Critical and flagged for supervisor triage.',
        timestamp: nowIso
      });

      return calculateSla(ticket);
    },

    async addTicketComment(id, { author, authorRole, isInternal, text }) {
      const ticket = tickets.find(t => t.id === id);
      if (!ticket) return null;

      const nowIso = new Date().toISOString();
      const newComment = {
        id: `c_${Date.now()}`,
        author,
        authorRole,
        isInternal: Boolean(isInternal),
        text: String(text).trim(),
        timestamp: nowIso
      };

      ticket.comments.push(newComment);
      ticket.updatedAt = nowIso;
      ticket.history.push({
        id: `h_${Date.now()}`,
        action: newComment.isInternal ? 'INTERNAL_NOTE' : 'COMMENT_ADDED',
        user: author,
        details: newComment.isInternal ? 'Added private internal note' : 'Added public customer reply',
        timestamp: nowIso
      });

      return newComment;
    },

    async getMetrics({ customerId } = {}) {
      const list = await this.listTickets({ customerId });
      let open = 0;
      let assigned = 0;
      let inProgress = 0;
      let pending = 0;
      let resolved = 0;
      let closed = 0;
      let escalated = 0;
      let atRiskOrOverdue = 0;

      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        switch (t.status) {
          case 'Open': open++; break;
          case 'Assigned': assigned++; break;
          case 'In Progress': inProgress++; break;
          case 'Pending Customer': pending++; break;
          case 'Resolved': resolved++; break;
          case 'Closed': closed++; break;
          case 'Escalated': escalated++; break;
        }
        if (t.sla && (t.sla.state === 'At Risk' || t.sla.state === 'Overdue')) {
          atRiskOrOverdue++;
        }
      }

      return {
        total: list.length,
        open,
        assigned,
        inProgress,
        pending,
        resolved,
        closed,
        escalated,
        atRiskOrOverdue,
        active: open + assigned + inProgress + pending + escalated
      };
    },

    // --- Notifications ---
    async listNotifications({ userId, role } = {}) {
      if (role === 'customer' && userId) {
        const customerTicketIds = new Set(
          tickets.filter(t => t.customer && t.customer.id === userId).map(t => t.id)
        );
        return notifications
          .filter(n =>
            (n.userId === userId) ||
            (n.ticketId && customerTicketIds.has(n.ticketId) && n.category !== 'mentions')
          )
          .map(({ userId: _uid, ...rest }) => ({ ...rest }));
      }
      return notifications.map(({ userId: _uid, ...rest }) => ({ ...rest }));
    },

    async markAllNotificationsRead({ userId, role } = {}) {
      if (role === 'customer' && userId) {
        const customerTicketIds = new Set(
          tickets.filter(t => t.customer && t.customer.id === userId).map(t => t.id)
        );
        for (let i = 0; i < notifications.length; i++) {
          const n = notifications[i];
          if (
            (n.userId === userId) ||
            (n.ticketId && customerTicketIds.has(n.ticketId) && n.category !== 'mentions')
          ) {
            n.unread = false;
          }
        }
        return this.listNotifications({ userId, role });
      }

      for (let i = 0; i < notifications.length; i++) {
        notifications[i].unread = false;
      }
      return this.listNotifications({ userId, role });
    }
  };
}

module.exports = {
  createMemoryStore,
  sanitizeUser
};
