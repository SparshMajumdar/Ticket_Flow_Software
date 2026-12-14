const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { PassThrough } = require("node:stream");
const { createApp, resolveStore } = require("../backend/src/app");
const { createMemoryStore } = require("../backend/src/repositories/store");
const postgres = require("../backend/src/db/postgres");
const { initializeDatabase } = require("../backend/src/server");

function createTestClient(appInstance) {
  const store = appInstance ? null : createMemoryStore();
  const app = appInstance || createApp({ store });

  return {
    async request(path, { method = "GET", token, body } = {}) {
      const socket = new PassThrough();
      socket.remoteAddress = "127.0.0.1";

      const req = new http.IncomingMessage(socket);
      req.method = method;
      req.url = path;
      req.headers = {
        host: "127.0.0.1:5000",
        "content-type": "application/json"
      };

      if (token) {
        req.headers.authorization = `Bearer ${token}`;
      }

      const payload = body !== undefined ? JSON.stringify(body) : null;
      if (payload !== null) {
        req.headers["content-length"] = Buffer.byteLength(payload).toString();
      }

      const res = new http.ServerResponse(req);
      const chunks = [];
      let finished = false;
      let resolveDone;

      const done = new Promise((resolve) => {
        resolveDone = resolve;
      });

      function finalize() {
        if (finished) return;
        finished = true;
        const raw = Buffer.concat(chunks).toString("utf8");
        let parsed = raw;
        try {
          parsed = JSON.parse(raw);
        } catch (e) {
          // Non-JSON response
        }
        resolveDone({ status: res.statusCode, data: parsed, headers: res.getHeaders() });
      }

      res.write = (chunk, encoding, cb) => {
        if (chunk) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
        }
        if (typeof encoding === "function") encoding();
        else if (typeof cb === "function") cb();
        return true;
      };
      res.end = (chunk, encoding, cb) => {
        if (chunk && typeof chunk !== "function") {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
        }
        res.writableEnded = true;
        if (typeof chunk === "function") chunk();
        else if (typeof encoding === "function") encoding();
        else if (typeof cb === "function") cb();
        finalize();
        return res;
      };

      app(req, res);

      if (payload !== null) {
        req.push(payload);
      }
      req.push(null);

      return done;
    }
  };
}

test("Backend health endpoints return 200 OK", async () => {
  const client = createTestClient();

  const healthz = await client.request("/healthz");
  assert.equal(healthz.status, 200);
  assert.equal(healthz.data.status, "ok");

  const apiHealth = await client.request("/api/health");
  assert.equal(apiHealth.status, 200);
  assert.equal(apiHealth.data.service, "supportflow-api");
  assert.equal(apiHealth.data.dbClient, "memory");
});

test("Protected ticket endpoints reject unauthenticated requests", async () => {
  const client = createTestClient();
  const res = await client.request("/api/tickets");
  assert.equal(res.status, 401);
  assert.equal(res.data.success, false);
});

test("Customer registration, login, and /api/auth/me work with JWT", async () => {
  const client = createTestClient();

  const reg = await client.request("/api/auth/register", {
    method: "POST",
    body: {
      name: "Alex Rivera",
      email: "alex@example.com",
      company: "Rivera Labs",
      password: "secret123"
    }
  });

  assert.equal(reg.status, 201);
  assert.equal(reg.data.success, true);
  assert.ok(reg.data.token);
  assert.equal(reg.data.user.email, "alex@example.com");
  assert.equal(reg.data.user.passwordHash, undefined);

  const dup = await client.request("/api/auth/register", {
    method: "POST",
    body: {
      name: "Alex Rivera",
      email: "alex@example.com",
      company: "Rivera Labs",
      password: "secret123"
    }
  });
  assert.equal(dup.status, 409);

  const badLogin = await client.request("/api/auth/login", {
    method: "POST",
    body: { email: "alex@example.com", password: "wrongpassword" }
  });
  assert.equal(badLogin.status, 401);

  const login = await client.request("/api/auth/login", {
    method: "POST",
    body: { email: "alex@example.com", password: "secret123" }
  });
  assert.equal(login.status, 200);
  assert.ok(login.data.token);

  const me = await client.request("/api/auth/me", {
    token: login.data.token
  });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.email, "alex@example.com");
  assert.equal(me.data.user.role, "customer");
});

test("Customer ticket scoping, internal note hiding, and RBAC enforcement", async () => {
  const client = createTestClient();

  const login = await client.request("/api/auth/login", {
    method: "POST",
    body: { email: "sarah@acme.com", password: "password123" }
  });
  assert.equal(login.status, 200);
  const customerToken = login.data.token;

  // Customer sees only their own tickets (Sarah has 3 seeded tickets)
  const listRes = await client.request("/api/tickets", { token: customerToken });
  assert.equal(listRes.status, 200);
  assert.ok(listRes.data.length >= 3);
  assert.ok(listRes.data.every((t) => t.customer.id === "usr_9410"));

  // Internal notes on SF-8488 must be stripped for customers
  const sf8488 = listRes.data.find((t) => t.id === "SF-8488");
  assert.ok(sf8488);
  assert.equal(sf8488.comments.some((c) => c.isInternal), false);

  // Customer creates a ticket
  const created = await client.request("/api/tickets", {
    method: "POST",
    token: customerToken,
    body: {
      subject: "API gateway timeout on POST",
      description: "Experiencing 504 timeouts on EU region.",
      category: "API & Webhooks",
      priority: "Critical"
    }
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.status, "Open");

  // Customer cannot assign or escalate tickets
  const forbidAssign = await client.request(`/api/tickets/${created.data.id}/assign`, {
    method: "PATCH",
    token: customerToken,
    body: { employeeId: "emp_0211" }
  });
  assert.equal(forbidAssign.status, 403);

  const forbidEscalate = await client.request(`/api/tickets/${created.data.id}/escalate`, {
    method: "POST",
    token: customerToken
  });
  assert.equal(forbidEscalate.status, 403);
});

test("Staff authentication, triage operations, metrics, and notifications", async () => {
  const client = createTestClient();

  const staffLogin = await client.request("/api/auth/staff/login", {
    method: "POST",
    body: { email: "marcus@supportflow.internal", password: "operator2026" }
  });
  assert.equal(staffLogin.status, 200);
  const staffToken = staffLogin.data.token;

  // Staff sees all 5 seeded tickets + internal notes
  const allTickets = await client.request("/api/tickets", { token: staffToken });
  assert.equal(allTickets.status, 200);
  assert.equal(allTickets.data.length, 5);
  const sf8488 = allTickets.data.find((t) => t.id === "SF-8488");
  assert.equal(sf8488.comments.some((c) => c.isInternal), true);

  // Assign SF-8491 to Marcus Vance
  const assigned = await client.request("/api/tickets/SF-8491/assign", {
    method: "PATCH",
    token: staffToken,
    body: { employeeId: "emp_0211" }
  });
  assert.equal(assigned.status, 200);
  assert.equal(assigned.data.assignedEmployee.id, "emp_0211");
  assert.equal(assigned.data.status, "Assigned");

  // Add internal note
  const note = await client.request("/api/tickets/SF-8491/comments", {
    method: "POST",
    token: staffToken,
    body: { text: "Checking billing VAT calculation job", isInternal: true }
  });
  assert.equal(note.status, 201);
  assert.equal(note.data.isInternal, true);

  // Escalate ticket
  const escalated = await client.request("/api/tickets/SF-8491/escalate", {
    method: "POST",
    token: staffToken
  });
  assert.equal(escalated.status, 200);
  assert.equal(escalated.data.status, "Escalated");
  assert.equal(escalated.data.priority, "Critical");

  // Metrics
  const metrics = await client.request("/api/tickets/metrics", { token: staffToken });
  assert.equal(metrics.status, 200);
  assert.equal(metrics.data.total, 5);
  assert.ok(metrics.data.escalated >= 2);

  // Notifications
  const notifs = await client.request("/api/notifications", { token: staffToken });
  assert.equal(notifs.status, 200);
  assert.ok(notifs.data.length > 0);

  const readAll = await client.request("/api/notifications/read-all", {
    method: "PATCH",
    token: staffToken
  });
  assert.equal(readAll.status, 200);
  assert.equal(readAll.data.every((n) => n.unread === false), true);
});

test("Database selection respects DB_CLIENT and fails when PostgreSQL is unavailable", async () => {
  const memResolved = resolveStore({ dbClient: "memory" });
  assert.equal(memResolved.dbClient, "memory");
  assert.equal(memResolved.store.dbClient, "memory");

  const pgResolved = resolveStore({ dbClient: "postgres" });
  assert.equal(pgResolved.dbClient, "postgres");
  assert.equal(pgResolved.store.dbClient, "postgres");

  assert.throws(
    () => resolveStore({ dbClient: "sqlite" }),
    /Unsupported DB_CLIENT/
  );

  await postgres.configurePool({
    host: "127.0.0.1",
    port: 59999,
    database: "nonexistent_test_db",
    user: "invalid_user",
    password: "invalid_password",
    connectionTimeoutMillis: 300
  });

  try {
    await assert.rejects(
      () => initializeDatabase("postgres"),
      (err) => err instanceof Error && err.message.length > 0
    );
  } finally {
    await postgres.configurePool(null);
  }
});

test("Password reset, status lifecycle, customer isolation, and DB error sanitization", async () => {
  const client = createTestClient();

  // Password reset on memory store
  const resetRes = await client.request("/api/auth/reset-password", {
    method: "POST",
    body: { email: "robert@globex.io", newPassword: "newsecret456" }
  });
  assert.equal(resetRes.status, 200);
  assert.equal(resetRes.data.success, true);

  const robertLogin = await client.request("/api/auth/login", {
    method: "POST",
    body: { email: "robert@globex.io", password: "newsecret456" }
  });
  assert.equal(robertLogin.status, 200);
  const robertToken = robertLogin.data.token;

  // Robert cannot view Sarah's ticket SF-8488
  const forbiddenTicket = await client.request("/api/tickets/SF-8488", {
    token: robertToken
  });
  assert.equal(forbiddenTicket.status, 403);

  // Staff updates status on SF-8491 and verifies history
  const staffLogin = await client.request("/api/auth/staff/login", {
    method: "POST",
    body: { email: "elena@supportflow.internal", password: "operator2026" }
  });
  assert.equal(staffLogin.status, 200);
  const staffToken = staffLogin.data.token;

  const statusUpdate = await client.request("/api/tickets/SF-8491/status", {
    method: "PATCH",
    token: staffToken,
    body: { status: "In Progress" }
  });
  assert.equal(statusUpdate.status, 200);
  assert.equal(statusUpdate.data.status, "In Progress");
  assert.ok(statusUpdate.data.history.some((h) => h.action === "STATUS_CHANGED"));

  // Database errors must not leak internal SQL/connection details
  const failingStore = {
    ...createMemoryStore(),
    dbClient: "postgres",
    async listTickets() {
      throw new Error('password authentication failed for user "supportflow_user" at pg://secret-host');
    }
  };
  const failingClient = createTestClient(createApp({ store: failingStore, dbClient: "postgres" }));
  const errRes = await failingClient.request("/api/tickets", { token: staffToken });
  assert.equal(errRes.status, 500);
  assert.equal(errRes.data.success, false);
  assert.equal(errRes.data.message, "Internal server error");
});

test("Stale JWT user validation, customer ticket closure rules, reset-password 404, and scoped customer notifications", async () => {
  const { signAuthToken } = require("../backend/src/middleware/auth");
  const client = createTestClient();

  // Stale JWT for a user not in store must be rejected on /api/auth/me and POST /api/tickets
  const staleToken = signAuthToken({
    id: "usr_missing_9999",
    email: "ghost@example.com",
    name: "Ghost User",
    role: "customer",
    company: "GhostCo",
    avatarText: "GU"
  });
  const staleMe = await client.request("/api/auth/me", { token: staleToken });
  assert.equal(staleMe.status, 401);

  const staleCreate = await client.request("/api/tickets", {
    method: "POST",
    token: staleToken,
    body: { subject: "Should fail", description: "Stale session user" }
  });
  assert.equal(staleCreate.status, 401);

  // Unknown or staff email reset-password returns 404
  const resetUnknown = await client.request("/api/auth/reset-password", {
    method: "POST",
    body: { email: "nonexistent@example.com", newPassword: "newpassword123" }
  });
  assert.equal(resetUnknown.status, 404);

  const resetStaff = await client.request("/api/auth/reset-password", {
    method: "POST",
    body: { email: "marcus@supportflow.internal", newPassword: "newpassword123" }
  });
  assert.equal(resetStaff.status, 404);

  // Customer can close their own Resolved ticket, but not an Open ticket
  const sarahLogin = await client.request("/api/auth/login", {
    method: "POST",
    body: { email: "sarah@acme.com", password: "password123" }
  });
  const sarahToken = sarahLogin.data.token;

  const closeOpen = await client.request("/api/tickets/SF-8490/status", {
    method: "PATCH",
    token: sarahToken,
    body: { status: "Closed" }
  });
  assert.equal(closeOpen.status, 403);

  const closeResolved = await client.request("/api/tickets/SF-8495/status", {
    method: "PATCH",
    token: sarahToken,
    body: { status: "Closed" }
  });
  assert.equal(closeResolved.status, 200);
  assert.equal(closeResolved.data.status, "Closed");

  // Customer notifications exclude other customers' tickets and internal mentions
  const sarahNotifs = await client.request("/api/notifications", { token: sarahToken });
  assert.equal(sarahNotifs.status, 200);
  assert.equal(sarahNotifs.data.some((n) => n.ticketId === "SF-8492"), false);
  assert.equal(sarahNotifs.data.some((n) => n.category === "mentions"), false);
  assert.ok(sarahNotifs.data.some((n) => n.ticketId === "SF-8488"));

  // Customer can create a ticket and optionally assign it to a staff member
  const assignedCreate = await client.request("/api/tickets", {
    method: "POST",
    token: sarahToken,
    body: {
      subject: "Direct staff assignment on creation",
      description: "Assigning directly to Marcus Vance from New Ticket form.",
      category: "Infrastructure",
      priority: "High",
      assignedEmployeeId: "emp_0211"
    }
  });
  assert.equal(assignedCreate.status, 201);
  assert.equal(assignedCreate.data.status, "Assigned");
  assert.equal(assignedCreate.data.assignedEmployee.id, "emp_0211");
  assert.ok(assignedCreate.data.history.some((h) => h.action === "ASSIGNED"));
});

test("/api/health verifies PostgreSQL connectivity when DB_CLIENT=postgres", async () => {
  const healthyClient = createTestClient(
    createApp({
      dbClient: "postgres",
      postgres: {
        async query() {
          return { rows: [] };
        },
        async withTransaction(fn) {
          return fn({ async query() { return { rows: [], rowCount: 0 }; } });
        },
        async testConnection() {
          return true;
        }
      }
    })
  );
  const okHealth = await healthyClient.request("/api/health");
  assert.equal(okHealth.status, 200);
  assert.equal(okHealth.data.status, "ok");
  assert.equal(okHealth.data.database, "connected");

  const failingClient = createTestClient(
    createApp({
      dbClient: "postgres",
      postgres: {
        async query() {
          return { rows: [] };
        },
        async withTransaction(fn) {
          return fn({ async query() { return { rows: [], rowCount: 0 }; } });
        },
        async testConnection() {
          throw new Error("connection refused");
        }
      }
    })
  );
  const errHealth = await failingClient.request("/api/health");
  assert.equal(errHealth.status, 503);
  assert.equal(errHealth.data.status, "error");
  assert.equal(errHealth.data.database, "disconnected");
});
