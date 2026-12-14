
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const projectRoot = path.resolve(__dirname, "..");

test("customer and staff portal pages exist", () => {
    const pages = [
        "frontend/index.html",
        "frontend/login.html",
        "frontend/signup.html",
        "frontend/staff-login.html"
    ];

    for (const page of pages) {
        assert.equal(
            fs.existsSync(path.join(projectRoot, page)),
            true,
            `Expected page to exist: ${page}`
        );
    }
});

test("frontend JavaScript and CSS files exist", () => {
    const assets = [
        "frontend/css/style.css",
        "frontend/js/app.js",
        "frontend/js/api.js",
        "frontend/js/customer.js",
        "frontend/js/admin.js",
        "frontend/js/notifications.js",
        "frontend/js/state.js",
        "frontend/js/main.js"
    ];

    for (const asset of assets) {
        assert.equal(
            fs.existsSync(path.join(projectRoot, asset)),
            true,
            `Expected asset to exist: ${asset}`
        );
    }
});

test("HTML pages contain a document declaration", () => {
    const pages = [
        "frontend/index.html",
        "frontend/login.html",
        "frontend/signup.html",
        "frontend/staff-login.html"
    ];

    for (const page of pages) {
        const content = fs.readFileSync(
            path.join(projectRoot, page),
            "utf8"
        );

        assert.match(
            content,
            /<!doctype html>/i,
            `${page} should declare an HTML document`
        );
    }
});

test("JavaScript files contain valid syntax", () => {
    const scripts = [
        "frontend/js/state.js",
        "frontend/js/api.js",
        "frontend/js/customer.js",
        "frontend/js/admin.js",
        "frontend/js/notifications.js",
        "frontend/js/app.js",
        "frontend/js/main.js",
        "scripts/build-check.js"
    ];

    for (const script of scripts) {
        const fullPath = path.join(projectRoot, script);
        assert.equal(fs.existsSync(fullPath), true, `File missing: ${script}`);
        const code = fs.readFileSync(fullPath, "utf8");
        assert.doesNotThrow(() => {
            new vm.Script(code, { filename: script });
        }, `Syntax error in ${script}`);
    }
});

test("HTML pages reference valid local assets", () => {
    const pages = [
        "frontend/index.html",
        "frontend/login.html",
        "frontend/signup.html",
        "frontend/staff-login.html"
    ];

    for (const page of pages) {
        const html = fs.readFileSync(path.join(projectRoot, page), "utf8");
        const scriptMatches = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)];
        for (const match of scriptMatches) {
            const src = match[1];
            if (!src.startsWith("http://") && !src.startsWith("https://") && !src.startsWith("//")) {
                const resolved = path.join(projectRoot, "frontend", src);
                assert.equal(
                    fs.existsSync(resolved),
                    true,
                    `${page} references missing script: ${src}`
                );
            }
        }

        const linkMatches = [...html.matchAll(/<link[^>]+href=["']([^"']+)["']/gi)];
        for (const match of linkMatches) {
            const href = match[1];
            if (
                !href.startsWith("http://") &&
                !href.startsWith("https://") &&
                !href.startsWith("//") &&
                !href.startsWith("data:")
            ) {
                const resolved = path.join(projectRoot, "frontend", href);
                assert.equal(
                    fs.existsSync(resolved),
                    true,
                    `${page} references missing stylesheet/icon: ${href}`
                );
            }
        }
    }
});

test("seed state data contains valid initial tickets and users", () => {
    const stateCode = fs.readFileSync(path.join(projectRoot, "frontend/js/state.js"), "utf8");
    const sandbox = {};
    vm.createContext(sandbox);
    vm.runInContext(stateCode + "\nthis.INITIAL_USERS = INITIAL_USERS;\nthis.INITIAL_TICKETS = INITIAL_TICKETS;", sandbox);

    assert.ok(sandbox.INITIAL_USERS, "INITIAL_USERS should be defined");
    assert.ok(sandbox.INITIAL_USERS.customer, "INITIAL_USERS.customer should exist");
    assert.ok(Array.isArray(sandbox.INITIAL_USERS.staff), "INITIAL_USERS.staff should be an array");
    assert.ok(Array.isArray(sandbox.INITIAL_TICKETS), "INITIAL_TICKETS should be an array");
    assert.ok(sandbox.INITIAL_TICKETS.length > 0, "INITIAL_TICKETS should not be empty");

    for (const ticket of sandbox.INITIAL_TICKETS) {
        assert.ok(ticket.id, "Ticket must have an id");
        assert.ok(ticket.subject, `Ticket ${ticket.id} must have a subject`);
        assert.ok(ticket.priority, `Ticket ${ticket.id} must have a priority`);
        assert.ok(ticket.status, `Ticket ${ticket.id} must have a status`);
        assert.ok(ticket.sla, `Ticket ${ticket.id} must have an SLA configuration`);
    }
});

test("Docker configuration files exist and contain valid directives", () => {
    const frontendDockerfilePath = path.join(projectRoot, "frontend/Dockerfile");
    const backendDockerfilePath = path.join(projectRoot, "backend/Dockerfile");
    const composePath = path.join(projectRoot, "docker-compose.yml");
    const devComposePath = path.join(projectRoot, "docker-compose.dev.yml");
    const rollbackPath = path.join(projectRoot, "scripts/rollback.sh");

    assert.equal(fs.existsSync(frontendDockerfilePath), true, "frontend/Dockerfile should exist");
    assert.equal(fs.existsSync(backendDockerfilePath), true, "backend/Dockerfile should exist");
    assert.equal(fs.existsSync(composePath), true, "docker-compose.yml should exist");
    assert.equal(fs.existsSync(devComposePath), true, "docker-compose.dev.yml should exist");
    assert.equal(fs.existsSync(rollbackPath), true, "scripts/rollback.sh should exist");

    const frontendDockerfile = fs.readFileSync(frontendDockerfilePath, "utf8");
    assert.match(frontendDockerfile, /^FROM nginx:/m, "frontend/Dockerfile must use Nginx base image");
    assert.match(frontendDockerfile, /^EXPOSE 80/m, "frontend/Dockerfile must expose port 80");
    assert.match(frontendDockerfile, /^HEALTHCHECK /m, "frontend/Dockerfile must include a healthcheck");

    const backendDockerfile = fs.readFileSync(backendDockerfilePath, "utf8");
    assert.match(backendDockerfile, /^FROM node:/m, "backend/Dockerfile must use Node.js base image");
    assert.match(backendDockerfile, /^USER node/m, "backend/Dockerfile must run as non-root node user");
    assert.match(backendDockerfile, /^EXPOSE 5000/m, "backend/Dockerfile must expose port 5000");
    assert.match(backendDockerfile, /^HEALTHCHECK /m, "backend/Dockerfile must include a healthcheck");

    const composeContent = fs.readFileSync(composePath, "utf8");
    assert.match(composeContent, /services:/, "docker-compose.yml must define services");
    assert.match(composeContent, /^\s{2}frontend:/m, "docker-compose.yml must define frontend service");
    assert.match(composeContent, /^\s{2}backend:/m, "docker-compose.yml must define backend service");
    assert.match(composeContent, /^\s{2}postgres:/m, "docker-compose.yml must define postgres service");
    assert.match(composeContent, /supportflow_postgres_data/, "docker-compose.yml must preserve supportflow_postgres_data volume");
});

test("CI/CD GitHub Actions workflow exists and contains required stages", () => {
    const workflowPath = path.join(projectRoot, ".github/workflows/ci-cd.yml");
    assert.equal(fs.existsSync(workflowPath), true, "ci-cd.yml should exist");

    const workflowContent = fs.readFileSync(workflowPath, "utf8");
    assert.match(workflowContent, /name:\s*SupportFlow CI\/CD Pipeline/, "Workflow must be named");
    assert.match(workflowContent, /feature\/\*\*/, "Must trigger on feature branches");
    assert.match(workflowContent, /pull_request:/, "Must trigger on pull requests");
    assert.match(workflowContent, /code-quality:/, "Must have Stage 1 code-quality job");
    assert.match(workflowContent, /frontend-testing:/, "Must have Stage 2 frontend-testing job");
    assert.match(workflowContent, /backend-testing:/, "Must have Stage 3 backend-testing job");
    assert.match(workflowContent, /postgres-testing:/, "Must have Stage 4 postgres-testing job");
    assert.match(workflowContent, /docker-validation:/, "Must have Stage 5 docker-validation job");
    assert.match(workflowContent, /publish-images:/, "Must have Stage 6 publish-images job");
    assert.match(workflowContent, /deploy-pages:/, "Must have GitHub Pages deployment stage");
    assert.match(workflowContent, /deploy-oracle-linux:/, "Must have Stage 7 Oracle Linux deployment job");
});

test("index.html and app.js enforce authentication redirect to login.html", () => {
    const indexHtml = fs.readFileSync(path.join(projectRoot, "frontend/index.html"), "utf8");
    assert.match(indexHtml, /localStorage\.getItem\(['"]supportflow_session_v1['"]\)/, "index.html must check session");
    assert.match(indexHtml, /window\.location\.replace\(['"]login\.html['"]\)/, "index.html must redirect to login.html when no session");

    const appJs = fs.readFileSync(path.join(projectRoot, "frontend/js/app.js"), "utf8");
    assert.match(appJs, /Api\.getSession\(\)/, "app.js must verify active session");
    assert.match(appJs, /window\.location\.replace\(['"]login\.html['"]\)/, "app.js must redirect to login.html if unauthenticated");
});

test("Nginx production configuration exists and contains gzip, reverse proxy, and security headers", () => {
    for (const relPath of ["frontend/nginx.conf", "nginx.conf"]) {
        const nginxPath = path.join(projectRoot, relPath);
        assert.equal(fs.existsSync(nginxPath), true, `${relPath} should exist`);

        const nginxContent = fs.readFileSync(nginxPath, "utf8");
        assert.match(nginxContent, /gzip on;/, `${relPath} must enable gzip compression`);
        assert.match(nginxContent, /X-Content-Type-Options/, `${relPath} must set security headers`);
        assert.match(nginxContent, /location = \/healthz/, `${relPath} must define /healthz endpoint`);
        assert.match(nginxContent, /location \/api\//, `${relPath} must proxy /api/ to backend`);
        assert.match(nginxContent, /http:\/\/backend:5000/, `${relPath} must target backend:5000`);
        assert.match(nginxContent, /no-store/, `${relPath} must disable caching for API/HTML responses`);
    }
});

test("SupportFlow utilities provide security escaping and debounce", () => {
    const mainJsPath = path.join(projectRoot, "frontend/js/main.js");
    const code = fs.readFileSync(mainJsPath, "utf8");
    const sandbox = { module: { exports: {} } };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);

    const sf = sandbox.module.exports;
    assert.ok(sf, "SupportFlow module must be exported");
    assert.equal(typeof sf.escapeHtml, "function", "escapeHtml must be a function");
    assert.equal(sf.escapeHtml("<script>'test'&\""), "&lt;script&gt;&#39;test&#39;&amp;&quot;");
    assert.equal(typeof sf.debounce, "function", "debounce must be a function");
});

test("Api configures same-origin /api for Docker ports (8080/8081) and preserves GitHub Pages fallback", async () => {
    const stateCode = fs.readFileSync(path.join(projectRoot, "frontend/js/state.js"), "utf8");
    const apiCode = fs.readFileSync(path.join(projectRoot, "frontend/js/api.js"), "utf8");

    function loadApiForLocation(locationObj) {
        const storage = new Map();
        const fetchCalls = [];
        const sandbox = {
            console,
            Date,
            Math,
            JSON,
            encodeURIComponent,
            window: {
                location: {
                    pathname: "/signup.html",
                    replace: () => {},
                    ...locationObj
                }
            },
            localStorage: {
                getItem: (k) => (storage.has(k) ? storage.get(k) : null),
                setItem: (k, v) => storage.set(k, String(v)),
                removeItem: (k) => storage.delete(k)
            },
            fetch: async (url, init) => {
                fetchCalls.push({ url, init });
                return {
                    ok: true,
                    status: 201,
                    json: async () => ({
                        success: true,
                        user: { id: "usr_1", name: "Test User", email: "test@example.com", role: "customer" },
                        token: "jwt-test-token"
                    })
                };
            }
        };
        vm.createContext(sandbox);
        vm.runInContext(`${stateCode}\n${apiCode}\nthis.Api = Api;`, sandbox);
        return { Api: sandbox.Api, fetchCalls, storage };
    }

    // 1. Windows Docker port 8080 -> same-origin /api
    const dockerWin = loadApiForLocation({ protocol: "http:", hostname: "localhost", port: "8080" });
    assert.equal(dockerWin.Api.config.USE_REMOTE_API, true);
    assert.equal(dockerWin.Api.config.API_BASE_URL, "/api");
    const reg8080 = await dockerWin.Api.registerCustomer({
        name: "Win User",
        email: "win@example.com",
        company: "WinCo",
        password: "password123"
    });
    assert.equal(reg8080.success, true);
    assert.equal(dockerWin.fetchCalls.length, 1);
    assert.equal(dockerWin.fetchCalls[0].url, "/api/auth/register");

    // 2. Oracle Linux Docker port 8081 -> same-origin /api
    const dockerLinux = loadApiForLocation({ protocol: "http:", hostname: "localhost", port: "8081" });
    assert.equal(dockerLinux.Api.config.USE_REMOTE_API, true);
    assert.equal(dockerLinux.Api.config.API_BASE_URL, "/api");
    const reg8081 = await dockerLinux.Api.registerCustomer({
        name: "Linux User",
        email: "linux@example.com",
        company: "LinuxCo",
        password: "password123"
    });
    assert.equal(reg8081.success, true);
    assert.equal(dockerLinux.fetchCalls.length, 1);
    assert.equal(dockerLinux.fetchCalls[0].url, "/api/auth/register");

    // 3. GitHub Pages -> localStorage fallback (no remote fetch)
    const ghPages = loadApiForLocation({ protocol: "https:", hostname: "sparshmajumdar.github.io", port: "" });
    assert.equal(ghPages.Api.config.USE_REMOTE_API, false);
    const regGh = await ghPages.Api.registerCustomer({
        name: "Pages User",
        email: "pages@example.com",
        company: "PagesCo",
        password: "password123"
    });
    assert.equal(regGh.success, true);
    assert.equal(ghPages.fetchCalls.length, 0);
    const savedCustomers = JSON.parse(ghPages.storage.get("supportflow_customers_v1"));
    assert.ok(savedCustomers.some((c) => c.email === "pages@example.com"));
});

test("Modal CSS makes .modal-backdrop.open visible and index.html includes ticketAssignee field", () => {
    const css = fs.readFileSync(path.join(projectRoot, "frontend/css/style.css"), "utf8");
    assert.match(css, /\.modal-backdrop\.open[\s\S]*?visibility:\s*visible;/, ".modal-backdrop.open must set visibility: visible");

    const indexHtml = fs.readFileSync(path.join(projectRoot, "frontend/index.html"), "utf8");
    assert.match(indexHtml, /id="newTicketModal"/, "newTicketModal must exist");
    assert.match(indexHtml, /id="ticketAssignee"/, "ticketAssignee select must exist in newTicketForm");
});
