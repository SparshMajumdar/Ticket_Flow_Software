const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { PassThrough } = require("node:stream");
const { execFileSync } = require("node:child_process");

const postgres = require("../backend/src/db/postgres");
const { seedPostgresDatabase } = require("../backend/src/db/seedData");
const { createApp } = require("../backend/src/app");
const { initializeDatabase } = require("../backend/src/server");

const hasTestPostgres = Boolean(process.env.TEST_DATABASE_URL || process.env.TEST_PGHOST);

function getTestPoolConfig() {
  if (process.env.TEST_DATABASE_URL) {
    return { connectionString: process.env.TEST_DATABASE_URL };
  }
  return {
    host: process.env.TEST_PGHOST || "127.0.0.1",
    port: Number(process.env.TEST_PGPORT) || 5432,
    database: process.env.TEST_PGDATABASE || "supportflow_test",
    user: process.env.TEST_PGUSER || "supportflow_user",
    password: process.env.TEST_PGPASSWORD || "DevOps1!"
  };
}

function createApiClient(app) {
  return {
    async request(urlPath, { method = "GET", token, body } = {}) {
      const socket = new PassThrough();
      socket.remoteAddress = "127.0.0.1";

      const req = new http.IncomingMessage(socket);
      req.method = method;
      req.url = urlPath;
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
        } catch (_err) {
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

async function applySchemaAndResetTestDb() {
  const schemaPath = path.resolve(__dirname, "../backend/db/schema.sql");
  const schemaSql = fs.readFileSync(schemaPath, "utf8");

  await postgres.query(`
    DROP TABLE IF EXISTS
      notifications,
      ticket_history,
      ticket_comments,
      ticket_attachments,
      tickets,
      users
    CASCADE;
    DROP SEQUENCE IF EXISTS ticket_number_seq;
  `);

  await postgres.query(schemaSql);
}

async function waitForPostgresReady(attempts = 30, delayMs = 500) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      await postgres.testConnection();
      return;
    } catch (err) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

test(
  "PostgreSQL full integration suite (CRUD, RBAC, transactions, SQL verification, and restart persistence)",
  { skip: !hasTestPostgres ? "Set TEST_PGHOST or TEST_DATABASE_URL to run PostgreSQL integration tests" : false },
  async () => {
    await postgres.configurePool(getTestPoolConfig());

    try {
      // 1. Connectivity, schema verification, and idempotent seeding
      await postgres.testConnection();
      await applySchemaAndResetTestDb();
      await initializeDatabase("postgres");

      const firstUserCount = (await postgres.query("SELECT COUNT(*)::int AS count FROM users")).rows[0].count;
      const firstTicketCount = (await postgres.query("SELECT COUNT(*)::int AS count FROM tickets")).rows[0].count;
      const firstAttachCount = (await postgres.query("SELECT COUNT(*)::int AS count FROM ticket_attachments")).rows[0].count;

      assert.equal(firstUserCount, 7);
      assert.equal(firstTicketCount, 5);
      assert.equal(firstAttachCount, 4);

      // Re-running seed must be idempotent (zero duplicates)
      await seedPostgresDatabase(postgres);
      assert.equal((await postgres.query("SELECT COUNT(*)::int AS count FROM users")).rows[0].count, 7);
      assert.equal((await postgres.query("SELECT COUNT(*)::int AS count FROM tickets")).rows[0].count, 5);
      assert.equal((await postgres.query("SELECT COUNT(*)::int AS count FROM ticket_attachments")).rows[0].count, 4);

      let app = createApp({ dbClient: "postgres" });
      let client = createApiClient(app);

      const healthRes = await client.request("/api/health");
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.data.dbClient, "postgres");

      // 2. Customer registration + SQL verification
      const regRes = await client.request("/api/auth/register", {
        method: "POST",
        body: {
          name: "Priya Nair",
          email: "priya@northstar.io",
          company: "NorthStar Tech",
          password: "pgPassword123"
        }
      });
      assert.equal(regRes.status, 201);
      assert.equal(regRes.data.success, true);
      assert.ok(regRes.data.token);
      assert.equal(regRes.data.user.passwordHash, undefined);
      const priyaId = regRes.data.user.id;

      const dbUserRes = await postgres.query(
        "SELECT id, name, email, company, role, password_hash FROM users WHERE email = $1",
        ["priya@northstar.io"]
      );
      assert.equal(dbUserRes.rowCount, 1);
      assert.equal(dbUserRes.rows[0].id, priyaId);
      assert.equal(dbUserRes.rows[0].role, "customer");
      assert.notEqual(dbUserRes.rows[0].password_hash, "pgPassword123");
      assert.ok(dbUserRes.rows[0].password_hash.startsWith("$2"));

      // 4. Duplicate customer registration
      const dupRes = await client.request("/api/auth/register", {
        method: "POST",
        body: {
          name: "Priya Nair",
          email: "PRIYA@northstar.io",
          company: "NorthStar Tech",
          password: "pgPassword123"
        }
      });
      assert.equal(dupRes.status, 409);

      // 3. Customer login & password reset
      const loginRes = await client.request("/api/auth/login", {
        method: "POST",
        body: { email: "priya@northstar.io", password: "pgPassword123" }
      });
      assert.equal(loginRes.status, 200);
      const priyaToken = loginRes.data.token;

      const resetRes = await client.request("/api/auth/reset-password", {
        method: "POST",
        body: { email: "priya@northstar.io", newPassword: "pgUpdatedPass456" }
      });
      assert.equal(resetRes.status, 200);

      const newLoginRes = await client.request("/api/auth/login", {
        method: "POST",
        body: { email: "priya@northstar.io", password: "pgUpdatedPass456" }
      });
      assert.equal(newLoginRes.status, 200);

      // 5. Staff login
      const staffLogin = await client.request("/api/auth/staff/login", {
        method: "POST",
        body: { email: "marcus@supportflow.internal", password: "operator2026" }
      });
      assert.equal(staffLogin.status, 200);
      const staffToken = staffLogin.data.token;

      const staffList = await client.request("/api/auth/staff", { token: staffToken });
      assert.equal(staffList.status, 200);
      assert.equal(staffList.data.staff.length, 4);

      // 6. Ticket creation + SQL verification
      const createTicketRes = await client.request("/api/tickets", {
        method: "POST",
        token: priyaToken,
        body: {
          subject: "PostgreSQL integration test ticket",
          description: "Verifying multi-table persistence in PostgreSQL 16.",
          category: "Infrastructure",
          priority: "High",
          attachments: [
            { name: "diagnostic.log", size: "15 KB", type: "text/plain" }
          ]
        }
      });
      assert.equal(createTicketRes.status, 201);
      const createdTicketId = createTicketRes.data.id;
      assert.match(createdTicketId, /^SF-\d+$/);
      assert.equal(createTicketRes.data.attachments.length, 1);

      const dbTicketRes = await postgres.query(
        "SELECT id, subject, status, priority, customer_id FROM tickets WHERE id = $1",
        [createdTicketId]
      );
      assert.equal(dbTicketRes.rowCount, 1);
      assert.equal(dbTicketRes.rows[0].customer_id, priyaId);
      assert.equal(dbTicketRes.rows[0].status, "Open");

      // 6b. Ticket creation with optional direct staff assignment
      const directAssignTicket = await client.request("/api/tickets", {
        method: "POST",
        token: priyaToken,
        body: {
          subject: "Direct staff assignment PG ticket",
          description: "Created with assignedEmployeeId",
          category: "API & Webhooks",
          priority: "Medium",
          assignedEmployeeId: "emp_0214"
        }
      });
      assert.equal(directAssignTicket.status, 201);
      assert.equal(directAssignTicket.data.status, "Assigned");
      assert.equal(directAssignTicket.data.assignedEmployee.id, "emp_0214");
      assert.ok(directAssignTicket.data.history.some((h) => h.action === "ASSIGNED"));

      // 7. Ticket retrieval & customer isolation
      const priyaTickets = await client.request("/api/tickets", { token: priyaToken });
      assert.equal(priyaTickets.status, 200);
      assert.equal(priyaTickets.data.length, 2);
      assert.ok(priyaTickets.data.some((t) => t.id === createdTicketId));

      const forbiddenRes = await client.request("/api/tickets/SF-8488", { token: priyaToken });
      assert.equal(forbiddenRes.status, 403);

      // 8. Ticket assignment & status update
      const assignRes = await client.request(`/api/tickets/${createdTicketId}/assign`, {
        method: "PATCH",
        token: staffToken,
        body: { employeeId: "emp_0211" }
      });
      assert.equal(assignRes.status, 200);
      assert.equal(assignRes.data.assignedEmployee.id, "emp_0211");
      assert.equal(assignRes.data.status, "Assigned");

      const statusRes = await client.request(`/api/tickets/${createdTicketId}/status`, {
        method: "PATCH",
        token: staffToken,
        body: { status: "In Progress" }
      });
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.data.status, "In Progress");

      // 10 & 11. Public and internal comments + visibility enforcement
      const publicComment = await client.request(`/api/tickets/${createdTicketId}/comments`, {
        method: "POST",
        token: priyaToken,
        body: { text: "Public customer follow-up", isInternal: true }
      });
      assert.equal(publicComment.status, 201);
      assert.equal(publicComment.data.isInternal, false);

      const internalNote = await client.request(`/api/tickets/${createdTicketId}/comments`, {
        method: "POST",
        token: staffToken,
        body: { text: "Staff-only internal diagnostic note", isInternal: true }
      });
      assert.equal(internalNote.status, 201);
      assert.equal(internalNote.data.isInternal, true);

      const customerView = await client.request(`/api/tickets/${createdTicketId}`, { token: priyaToken });
      assert.equal(customerView.status, 200);
      assert.equal(customerView.data.comments.length, 1);
      assert.equal(customerView.data.comments.some((c) => c.isInternal), false);

      const staffView = await client.request(`/api/tickets/${createdTicketId}`, { token: staffToken });
      assert.equal(staffView.status, 200);
      assert.equal(staffView.data.comments.length, 2);
      assert.equal(staffView.data.comments.some((c) => c.isInternal), true);

      // 9. Ticket escalation + 12. Ticket history
      const escalateRes = await client.request(`/api/tickets/${createdTicketId}/escalate`, {
        method: "POST",
        token: staffToken
      });
      assert.equal(escalateRes.status, 200);
      assert.equal(escalateRes.data.status, "Escalated");
      assert.equal(escalateRes.data.priority, "Critical");

      const historyActions = escalateRes.data.history.map((h) => h.action);
      assert.ok(historyActions.includes("CREATED"));
      assert.ok(historyActions.includes("ASSIGNED"));
      assert.ok(historyActions.includes("STATUS_CHANGED"));
      assert.ok(historyActions.includes("COMMENT_ADDED"));
      assert.ok(historyActions.includes("INTERNAL_NOTE"));
      assert.ok(historyActions.includes("ESCALATED"));

      // 13. Notifications
      const notifRes = await client.request("/api/notifications", { token: staffToken });
      assert.equal(notifRes.status, 200);
      assert.ok(notifRes.data.some((n) => n.title === "Welcome to SupportFlow"));

      const readAllRes = await client.request("/api/notifications/read-all", {
        method: "PATCH",
        token: staffToken
      });
      assert.equal(readAllRes.status, 200);
      assert.equal(readAllRes.data.every((n) => n.unread === false), true);

      // 14. Dashboard metrics
      const staffMetrics = await client.request("/api/tickets/metrics", { token: staffToken });
      assert.equal(staffMetrics.status, 200);
      assert.equal(staffMetrics.data.total, 7);
      assert.ok(staffMetrics.data.escalated >= 2);

      const priyaMetrics = await client.request("/api/tickets/metrics", { token: priyaToken });
      assert.equal(priyaMetrics.status, 200);
      assert.equal(priyaMetrics.data.total, 2);

      // 15. Persistence after backend restart (pool + app + idempotent seed re-run)
      await postgres.closePool();
      await initializeDatabase("postgres");

      app = createApp({ dbClient: "postgres" });
      client = createApiClient(app);

      const postRestartLogin = await client.request("/api/auth/login", {
        method: "POST",
        body: { email: "priya@northstar.io", password: "pgUpdatedPass456" }
      });
      assert.equal(postRestartLogin.status, 200);

      const postRestartTicket = await client.request(`/api/tickets/${createdTicketId}`, {
        token: postRestartLogin.data.token
      });
      assert.equal(postRestartTicket.status, 200);
      assert.equal(postRestartTicket.data.status, "Escalated");
      assert.equal(postRestartTicket.data.comments.length, 1);

      const postRestartNotifs = await client.request("/api/notifications", { token: staffToken });
      assert.equal(postRestartNotifs.data.every((n) => n.unread === false), true);

      // 16. Persistence after PostgreSQL container restart (when TEST_PG_CONTAINER is provided)
      if (process.env.TEST_PG_CONTAINER) {
        await postgres.closePool();
        execFileSync("docker", ["restart", process.env.TEST_PG_CONTAINER], { stdio: "inherit" });
        await waitForPostgresReady();
        await initializeDatabase("postgres");

        app = createApp({ dbClient: "postgres" });
        client = createApiClient(app);

        const afterPgRestartLogin = await client.request("/api/auth/login", {
          method: "POST",
          body: { email: "priya@northstar.io", password: "pgUpdatedPass456" }
        });
        assert.equal(afterPgRestartLogin.status, 200);

        const afterPgRestartTicket = await client.request(`/api/tickets/${createdTicketId}`, {
          token: afterPgRestartLogin.data.token
        });
        assert.equal(afterPgRestartTicket.status, 200);
        assert.equal(afterPgRestartTicket.data.status, "Escalated");
        assert.equal(afterPgRestartTicket.data.subject, "PostgreSQL integration test ticket");
      }
    } finally {
      await postgres.configurePool(null);
    }
  }
);

