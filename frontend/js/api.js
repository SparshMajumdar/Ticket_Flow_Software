/**
 * SupportFlow Precision Enterprise - API & State Abstraction Client
 * Connects to the Node.js / Express.js REST API using JWT Bearer authentication,
 * with automatic localStorage fallback when served purely statically (e.g., GitHub Pages).
 */

const Api = (function () {
  const STORAGE_KEYS = {
    TICKETS: 'supportflow_tickets_v1',
    NOTIFICATIONS: 'supportflow_notifs_v1',
    ACTIVE_ROLE: 'supportflow_role_v1',
    SESSION: 'supportflow_session_v1',
    CUSTOMERS: 'supportflow_customers_v1',
    STAFF: 'supportflow_staff_v1'
  };

  function detectRemoteConfig() {
    if (typeof window === 'undefined' || !window.location) {
      return { useRemote: false, baseUrl: '/api' };
    }
    const { hostname, protocol } = window.location;
    const isStaticHost =
      protocol === 'file:' ||
      hostname === 'github.io' ||
      hostname.endsWith('.github.io');

    if (isStaticHost) {
      return { useRemote: false, baseUrl: '/api' };
    }

    // Same-origin /api for Express and Docker-hosted environments (e.g. :80, :5000, :8080, :8081)
    return {
      useRemote: true,
      baseUrl: '/api'
    };
  }

  const detected = detectRemoteConfig();
  const CONFIG = {
    USE_REMOTE_API: detected.useRemote,
    API_BASE_URL: detected.baseUrl
  };

  let isStorageInitialized = false;
  let cachedStaff = null;

  // Initialize local fallback storage if empty
  function initStorage() {
    if (isStorageInitialized) return;
    try {
      if (!localStorage.getItem(STORAGE_KEYS.TICKETS)) {
        localStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(INITIAL_TICKETS));
      }
      if (!localStorage.getItem(STORAGE_KEYS.NOTIFICATIONS)) {
        localStorage.setItem(STORAGE_KEYS.NOTIFICATIONS, JSON.stringify(INITIAL_NOTIFICATIONS));
      }
      if (!localStorage.getItem(STORAGE_KEYS.CUSTOMERS)) {
        localStorage.setItem(STORAGE_KEYS.CUSTOMERS, JSON.stringify([
          { ...INITIAL_USERS.customer, password: 'password123' },
          { id: 'usr_9420', name: 'Robert Hastings', email: 'robert@globex.io', company: 'Globex Corp', role: 'customer', avatarText: 'RH', password: 'password123' },
          { id: 'usr_9430', name: 'Michael Chen', email: 'mchen@infinisys.com', company: 'InfiniSys Global', role: 'customer', avatarText: 'MC', password: 'password123' }
        ]));
      }
      if (!localStorage.getItem(STORAGE_KEYS.STAFF)) {
        localStorage.setItem(STORAGE_KEYS.STAFF, JSON.stringify(INITIAL_USERS.staff));
      }
      isStorageInitialized = true;
    } catch (e) {
      console.warn('LocalStorage unavailable or restricted', e);
    }
  }

  initStorage();

  function loadTickets() {
    initStorage();
    try {
      const tickets = JSON.parse(localStorage.getItem(STORAGE_KEYS.TICKETS) || '[]');
      const now = Date.now();
      return tickets.map(t => calculateSla(t, now));
    } catch (e) {
      console.error('Error loading tickets from localStorage', e);
      return [];
    }
  }

  function saveTickets(tickets) {
    localStorage.setItem(STORAGE_KEYS.TICKETS, JSON.stringify(tickets));
  }

  function calculateSla(ticket, referenceNow) {
    if (!ticket.sla || !ticket.sla.deadline) return ticket;
    const now = typeof referenceNow === 'number' ? referenceNow : Date.now();
    const deadline = new Date(ticket.sla.deadline).getTime();
    const diffMinutes = Math.round((deadline - now) / 60000);

    let state = 'Safe';
    if (diffMinutes < 0) {
      state = 'Overdue';
    } else if (diffMinutes <= 120) {
      state = 'At Risk';
    }

    return {
      ...ticket,
      sla: {
        ...ticket.sla,
        minutesRemaining: diffMinutes,
        state: state
      }
    };
  }

  function computeMetricsFromList(tickets) {
    let open = 0;
    let assigned = 0;
    let inProgress = 0;
    let pending = 0;
    let resolved = 0;
    let closed = 0;
    let escalated = 0;
    let atRiskOrOverdue = 0;

    for (let i = 0; i < tickets.length; i++) {
      const t = tickets[i];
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
      total: tickets.length,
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
  }

  async function apiRequest(endpoint, options = {}) {
    const session = getSession();
    const { skipAuth, skipAuthRedirect, ...fetchOptions } = options;
    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    };

    if (session && session.token && !skipAuth) {
      headers.Authorization = `Bearer ${session.token}`;
    }

    const response = await fetch(`${CONFIG.API_BASE_URL}${endpoint}`, {
      ...fetchOptions,
      headers
    });

    let data = null;
    try {
      data = await response.json();
    } catch (e) {
      data = null;
    }

    if (response.status === 401 && !skipAuthRedirect) {
      clearSession();
      if (typeof window !== 'undefined' && !window.location.pathname.endsWith('login.html') && !window.location.pathname.endsWith('staff-login.html')) {
        window.location.replace('login.html');
      }
    }

    if (!response.ok) {
      const err = new Error((data && data.message) || `Request failed (${response.status})`);
      err.status = response.status;
      err.data = data;
      throw err;
    }

    return data;
  }

  function getSession() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.SESSION);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function setSession(user, role, token) {
    const session = {
      user,
      role: role || user.role || 'customer',
      token: token || ('jwt_' + Math.random().toString(36).substring(2, 15)),
      loggedInAt: new Date().toISOString()
    };
    localStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(session));
    localStorage.setItem(STORAGE_KEYS.ACTIVE_ROLE, session.role);
    return session;
  }

  function clearSession() {
    localStorage.removeItem(STORAGE_KEYS.SESSION);
  }

  return {
    config: CONFIG,
    getSession,
    setSession,
    clearSession,

    getActiveUser(role) {
      const session = getSession();
      if (session && session.user) {
        if (!role || session.role === role || CONFIG.USE_REMOTE_API) {
          return session.user;
        }
      }
      if (role === 'customer') {
        return INITIAL_USERS.customer;
      }
      return INITIAL_USERS.staff[0];
    },

    async fetchCurrentUser() {
      if (!CONFIG.USE_REMOTE_API) {
        const session = getSession();
        return session ? session.user : null;
      }
      const data = await apiRequest('/auth/me');
      return data.user;
    },

    getRegisteredCustomers() {
      initStorage();
      try {
        return JSON.parse(localStorage.getItem(STORAGE_KEYS.CUSTOMERS) || '[]');
      } catch (e) {
        return [INITIAL_USERS.customer];
      }
    },

    async registerCustomer({ name, email, company, password }) {
      if (CONFIG.USE_REMOTE_API) {
        try {
          const data = await apiRequest('/auth/register', {
            method: 'POST',
            skipAuth: true,
            skipAuthRedirect: true,
            body: JSON.stringify({ name, email, company, password })
          });
          setSession(data.user, 'customer', data.token);
          return { success: true, user: data.user, token: data.token };
        } catch (err) {
          return { success: false, message: err.message };
        }
      }

      initStorage();
      const customers = this.getRegisteredCustomers();
      const normalizedEmail = email.trim().toLowerCase();

      const existing = customers.find(c => c.email.toLowerCase() === normalizedEmail);
      if (existing) {
        return { success: false, message: 'An account with this corporate email already exists.' };
      }

      const initials = name.trim().split(/\s+/).map(n => n[0]).join('').substring(0, 2).toUpperCase() || 'CU';
      const newCustomer = {
        id: 'usr_' + Math.floor(1000 + Math.random() * 9000),
        name: name.trim(),
        email: normalizedEmail,
        company: company ? company.trim() : 'Enterprise Partner',
        role: 'customer',
        avatarText: initials,
        password: password || 'password123',
        createdAt: new Date().toISOString()
      };

      customers.push(newCustomer);
      localStorage.setItem(STORAGE_KEYS.CUSTOMERS, JSON.stringify(customers));

      try {
        const notifs = JSON.parse(localStorage.getItem(STORAGE_KEYS.NOTIFICATIONS) || '[]');
        notifs.unshift({
          id: 'notif_' + Date.now(),
          title: 'Welcome to SupportFlow',
          message: `Hello ${newCustomer.name}! Your customer account for ${newCustomer.company} is active.`,
          category: 'status',
          timeAgo: 'Just now',
          unread: true
        });
        localStorage.setItem(STORAGE_KEYS.NOTIFICATIONS, JSON.stringify(notifs));
      } catch (e) { }

      setSession(newCustomer, 'customer');
      return { success: true, user: newCustomer };
    },

    async loginCustomer(email, password) {
      if (CONFIG.USE_REMOTE_API) {
        try {
          const data = await apiRequest('/auth/login', {
            method: 'POST',
            skipAuth: true,
            skipAuthRedirect: true,
            body: JSON.stringify({ email, password })
          });
          setSession(data.user, 'customer', data.token);
          return { success: true, user: data.user, token: data.token };
        } catch (err) {
          return { success: false, message: err.message };
        }
      }

      initStorage();
      const customers = this.getRegisteredCustomers();
      const normalizedEmail = email.trim().toLowerCase();

      let user = customers.find(c => c.email.toLowerCase() === normalizedEmail);
      if (!user && (normalizedEmail === 'sarah@acme.com' || normalizedEmail === 'customer@supportflow.internal')) {
        user = INITIAL_USERS.customer;
      }

      if (!user) {
        return { success: false, message: 'Account not found. Please verify your email or sign up.' };
      }

      if (user.password && password && user.password !== password) {
        return { success: false, message: 'Invalid password. Please check your credentials.' };
      }

      setSession(user, 'customer');
      return { success: true, user };
    },

    async loginCustomerMagicLink(email) {
      if (CONFIG.USE_REMOTE_API) {
        try {
          const data = await apiRequest('/auth/magic-link', {
            method: 'POST',
            skipAuth: true,
            skipAuthRedirect: true,
            body: JSON.stringify({ email })
          });
          setSession(data.user, 'customer', data.token);
          return { success: true, user: data.user, token: data.token };
        } catch (err) {
          return { success: false, message: err.message };
        }
      }

      initStorage();
      const customers = this.getRegisteredCustomers();
      const normalizedEmail = email.trim().toLowerCase();

      let user = customers.find(c => c.email.toLowerCase() === normalizedEmail);
      if (!user && (normalizedEmail === 'sarah@acme.com' || normalizedEmail === 'customer@supportflow.internal')) {
        user = INITIAL_USERS.customer;
      }

      if (!user) {
        const domain = normalizedEmail.split('@')[1] || 'company.com';
        const companyName = domain.split('.')[0].toUpperCase();
        user = {
          id: 'usr_' + Math.floor(1000 + Math.random() * 9000),
          name: normalizedEmail.split('@')[0].replace('.', ' ').toUpperCase(),
          email: normalizedEmail,
          company: companyName,
          role: 'customer',
          avatarText: normalizedEmail.substring(0, 2).toUpperCase()
        };
      }

      setSession(user, 'customer');
      return { success: true, user };
    },

    async resetCustomerPassword(email, newPassword) {
      if (CONFIG.USE_REMOTE_API) {
        try {
          return await apiRequest('/auth/reset-password', {
            method: 'POST',
            skipAuth: true,
            skipAuthRedirect: true,
            body: JSON.stringify({ email, newPassword })
          });
        } catch (err) {
          return { success: false, message: err.message };
        }
      }

      initStorage();
      const customers = this.getRegisteredCustomers();
      const normalizedEmail = email.trim().toLowerCase();

      const index = customers.findIndex(c => c.email.toLowerCase() === normalizedEmail);
      if (index !== -1) {
        customers[index].password = newPassword;
        localStorage.setItem(STORAGE_KEYS.CUSTOMERS, JSON.stringify(customers));
      }
      return { success: true, message: 'Password reset successful! You can now log in with your new credentials.' };
    },

    async loginStaff(email, password, isSso = false) {
      if (CONFIG.USE_REMOTE_API) {
        try {
          const data = await apiRequest('/auth/staff/login', {
            method: 'POST',
            skipAuth: true,
            skipAuthRedirect: true,
            body: JSON.stringify({ email, password, sso: isSso })
          });
          setSession(data.user, 'staff', data.token);
          return { success: true, user: data.user, token: data.token };
        } catch (err) {
          return { success: false, message: err.message };
        }
      }

      initStorage();
      const staffList = INITIAL_USERS.staff;
      const normalizedEmail = email.trim().toLowerCase();

      let staffMember = staffList.find(s => s.email.toLowerCase() === normalizedEmail);
      if (!staffMember) {
        staffMember = staffList.find(s => s.email.toLowerCase().includes(normalizedEmail.replace('@supportflow.internal', '')));
      }

      if (!staffMember) {
        return { success: false, message: 'Internal staff record not found for this email address.' };
      }

      setSession(staffMember, 'staff');
      return { success: true, user: staffMember };
    },

    async getStaffMembers() {
      if (CONFIG.USE_REMOTE_API) {
        if (cachedStaff) return cachedStaff;
        try {
          const data = await apiRequest('/auth/staff');
          cachedStaff = data.staff || INITIAL_USERS.staff;
          return cachedStaff;
        } catch (err) {
          return INITIAL_USERS.staff;
        }
      }

      initStorage();
      try {
        const stored = localStorage.getItem(STORAGE_KEYS.STAFF);
        return stored ? JSON.parse(stored) : INITIAL_USERS.staff;
      } catch (e) {
        return INITIAL_USERS.staff;
      }
    },

    async getTickets() {
      if (CONFIG.USE_REMOTE_API) {
        return await apiRequest('/tickets');
      }
      return loadTickets();
    },

    async getTicketById(id) {
      if (CONFIG.USE_REMOTE_API) {
        return await apiRequest(`/tickets/${encodeURIComponent(id)}`);
      }
      const tickets = loadTickets();
      return tickets.find(t => t.id === id) || null;
    },

    async createTicket(payload) {
      if (CONFIG.USE_REMOTE_API) {
        return await apiRequest('/tickets', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
      }

      const tickets = loadTickets();
      const newIdNumber = 8488 + tickets.length + Math.floor(Math.random() * 10) + 1;
      const newId = `SF-${newIdNumber}`;

      const slaMinutes = payload.priority === 'Critical' ? 60 : 240;
      const deadlineDate = new Date(Date.now() + slaMinutes * 60 * 1000);
      const assignedStaff = payload.assignedEmployeeId
        ? INITIAL_USERS.staff.find(e => e.id === payload.assignedEmployeeId) || null
        : null;

      const history = [
        {
          id: `h_${Date.now()}`,
          action: 'CREATED',
          user: payload.customer?.name || 'Customer',
          details: `Ticket submitted with priority ${payload.priority}`,
          timestamp: new Date().toISOString()
        }
      ];

      if (assignedStaff) {
        history.push({
          id: `h_${Date.now()}_assign`,
          action: 'ASSIGNED',
          user: payload.customer?.name || 'Customer',
          details: `Assigned to ${assignedStaff.name}`,
          timestamp: new Date().toISOString()
        });
      }

      const newTicket = {
        id: newId,
        subject: payload.subject,
        description: payload.description,
        category: payload.category,
        priority: payload.priority,
        status: assignedStaff ? 'Assigned' : 'Open',
        customer: payload.customer || INITIAL_USERS.customer,
        assignedEmployee: assignedStaff
          ? { id: assignedStaff.id, name: assignedStaff.name, role: assignedStaff.role }
          : null,
        sla: {
          deadline: deadlineDate.toISOString(),
          minutesRemaining: slaMinutes,
          state: 'Safe'
        },
        attachments: payload.attachments || [],
        comments: [],
        history,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      tickets.unshift(newTicket);
      saveTickets(tickets);
      return newTicket;
    },

    async updateStatus(id, newStatus, user) {
      if (CONFIG.USE_REMOTE_API) {
        return await apiRequest(`/tickets/${encodeURIComponent(id)}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status: newStatus })
        });
      }

      const tickets = loadTickets();
      const index = tickets.findIndex(t => t.id === id);
      if (index === -1) throw new Error('Ticket not found');

      const oldStatus = tickets[index].status;
      tickets[index].status = newStatus;
      tickets[index].updatedAt = new Date().toISOString();

      tickets[index].history.push({
        id: `h_${Date.now()}`,
        action: 'STATUS_CHANGED',
        user: user.name,
        details: `Status updated from ${oldStatus} to ${newStatus}`,
        timestamp: new Date().toISOString()
      });

      saveTickets(tickets);
      return tickets[index];
    },

    async assignTicket(id, employeeId, user) {
      if (CONFIG.USE_REMOTE_API) {
        return await apiRequest(`/tickets/${encodeURIComponent(id)}/assign`, {
          method: 'PATCH',
          body: JSON.stringify({ employeeId: employeeId || null })
        });
      }

      const tickets = loadTickets();
      const index = tickets.findIndex(t => t.id === id);
      if (index === -1) throw new Error('Ticket not found');

      const employee = INITIAL_USERS.staff.find(e => e.id === employeeId) || null;
      tickets[index].assignedEmployee = employee ? { id: employee.id, name: employee.name, role: employee.role } : null;
      if (tickets[index].status === 'Open' && employee) {
        tickets[index].status = 'Assigned';
      }
      tickets[index].updatedAt = new Date().toISOString();

      tickets[index].history.push({
        id: `h_${Date.now()}`,
        action: 'ASSIGNED',
        user: user.name,
        details: employee ? `Assigned to ${employee.name}` : 'Unassigned from current agent',
        timestamp: new Date().toISOString()
      });

      saveTickets(tickets);
      return tickets[index];
    },

    async escalateTicket(id, user) {
      if (CONFIG.USE_REMOTE_API) {
        return await apiRequest(`/tickets/${encodeURIComponent(id)}/escalate`, {
          method: 'POST'
        });
      }

      const tickets = loadTickets();
      const index = tickets.findIndex(t => t.id === id);
      if (index === -1) throw new Error('Ticket not found');

      tickets[index].status = 'Escalated';
      tickets[index].priority = 'Critical';
      tickets[index].updatedAt = new Date().toISOString();

      tickets[index].history.push({
        id: `h_${Date.now()}`,
        action: 'ESCALATED',
        user: user.name,
        details: 'Ticket escalated: priority elevated to Critical and flagged for supervisor triage.',
        timestamp: new Date().toISOString()
      });

      saveTickets(tickets);
      return tickets[index];
    },

    async addComment(id, comment) {
      if (CONFIG.USE_REMOTE_API) {
        return await apiRequest(`/tickets/${encodeURIComponent(id)}/comments`, {
          method: 'POST',
          body: JSON.stringify({
            text: comment.text,
            isInternal: Boolean(comment.isInternal)
          })
        });
      }

      const tickets = loadTickets();
      const index = tickets.findIndex(t => t.id === id);
      if (index === -1) throw new Error('Ticket not found');

      const newComment = {
        id: `c_${Date.now()}`,
        author: comment.author,
        authorRole: comment.authorRole,
        isInternal: Boolean(comment.isInternal),
        text: comment.text,
        timestamp: new Date().toISOString()
      };

      tickets[index].comments.push(newComment);
      tickets[index].updatedAt = new Date().toISOString();

      tickets[index].history.push({
        id: `h_${Date.now()}`,
        action: comment.isInternal ? 'INTERNAL_NOTE' : 'COMMENT_ADDED',
        user: comment.author,
        details: comment.isInternal ? 'Added private internal note' : 'Added public customer reply',
        timestamp: new Date().toISOString()
      });

      saveTickets(tickets);
      return newComment;
    },

    async getNotifications() {
      if (CONFIG.USE_REMOTE_API) {
        try {
          return await apiRequest('/notifications');
        } catch (err) {
          return [];
        }
      }

      try {
        return JSON.parse(localStorage.getItem(STORAGE_KEYS.NOTIFICATIONS) || '[]');
      } catch (e) {
        return [];
      }
    },

    async markAllNotificationsRead() {
      if (CONFIG.USE_REMOTE_API) {
        return await apiRequest('/notifications/read-all', { method: 'PATCH' });
      }

      const notifs = await this.getNotifications();
      const updated = notifs.map(n => ({ ...n, unread: false }));
      localStorage.setItem(STORAGE_KEYS.NOTIFICATIONS, JSON.stringify(updated));
      return updated;
    },

    async getMetrics(preloadedTickets) {
      if (preloadedTickets) {
        return computeMetricsFromList(preloadedTickets);
      }
      if (CONFIG.USE_REMOTE_API) {
        return await apiRequest('/tickets/metrics');
      }
      return computeMetricsFromList(loadTickets());
    }
  };
})();
