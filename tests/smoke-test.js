'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');

async function request(baseUrl, pathname, { method = 'GET', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data, headers: res.headers };
}

function waitForWsEvent(ws, predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for WebSocket event'));
    }, timeoutMs);

    function onMessage(event) {
      const payload = JSON.parse(event.data);
      if (predicate(payload)) {
        cleanup();
        resolve(payload);
      }
    }

    function onError(err) {
      cleanup();
      reject(err);
    }

    function cleanup() {
      clearTimeout(timer);
      ws.removeEventListener('message', onMessage);
      ws.removeEventListener('error', onError);
    }

    ws.addEventListener('message', onMessage);
    ws.addEventListener('error', onError);
  });
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskflow-test-'));
  const dbPath = path.join(tmpDir, 'db.json');
  const { server, wsHub } = createApp({ dbPath });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  let wsUser = null;
  let wsOther = null;

  try {
    // 1. Health check & static HTML
    const health = await request(baseUrl, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');

    const homeRes = await fetch(`${baseUrl}/`);
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.ok(homeHtml.includes('TaskFlow'));

    // 2. Unauthenticated access blocked
    const unauth = await request(baseUrl, '/api/tasks');
    assert.equal(unauth.status, 401);

    // 3. Register two users & sign in as admin
    const regA = await request(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { name: 'Alice Tester', email: 'alice@example.com', password: 'StrongPassword1!' },
    });
    assert.equal(regA.status, 201);
    const tokenA = regA.data.token;
    assert.equal(regA.data.user.role, 'user');

    // Duplicate registration rejected
    const dup = await request(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { name: 'Alice Again', email: 'alice@example.com', password: 'StrongPassword1!' },
    });
    assert.equal(dup.status, 409);

    const regB = await request(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { name: 'Bob Tester', email: 'bob@example.com', password: 'StrongPassword2!' },
    });
    assert.equal(regB.status, 201);
    const tokenB = regB.data.token;

    const adminLogin = await request(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'admin@taskflow.dev', password: 'AdminPass123!' },
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.data.user.role, 'admin');
    const adminToken = adminLogin.data.token;

    // Wrong password rejected
    const badLogin = await request(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'WrongPassword!' },
    });
    assert.equal(badLogin.status, 401);

    // 4. WebSocket live update check (with authorization isolation)
    wsUser = new WebSocket(`${wsUrl}?token=${encodeURIComponent(tokenA)}`);
    wsOther = new WebSocket(`${wsUrl}?token=${encodeURIComponent(tokenB)}`);

    await Promise.all([
      waitForWsEvent(wsUser, (m) => m.type === 'connected'),
      waitForWsEvent(wsOther, (m) => m.type === 'connected'),
    ]);

    const otherReceivedPrivateEvent = [];
    wsOther.addEventListener('message', (event) => {
      const m = JSON.parse(event.data);
      if (m.type && m.type.startsWith('task:')) otherReceivedPrivateEvent.push(m);
    });

    // 5. CRUD operations + live WebSocket event verification
    const createdPromise = waitForWsEvent(wsUser, (m) => m.type === 'task:created');
    const created = await request(baseUrl, '/api/tasks', {
      method: 'POST',
      token: tokenA,
      body: {
        title: 'Write integration tests',
        description: 'Cover auth, RBAC, CRUD, and WS push.',
        status: 'todo',
        priority: 'high',
        category: 'Engineering',
        dueDate: '2026-12-31',
        subtasks: [{ text: 'Add WS check', done: false }],
      },
    });
    assert.equal(created.status, 201);
    const taskId = created.data.task.id;
    const wsCreatedMsg = await createdPromise;
    assert.equal(wsCreatedMsg.taskId, taskId);

    // 6. Authorization checks: Bob cannot access Alice's task
    const bobRead = await request(baseUrl, `/api/tasks/${taskId}`, { token: tokenB });
    assert.equal(bobRead.status, 403);
    const bobPatch = await request(baseUrl, `/api/tasks/${taskId}`, {
      method: 'PATCH',
      token: tokenB,
      body: { status: 'done' },
    });
    assert.equal(bobPatch.status, 403);
    const bobDelete = await request(baseUrl, `/api/tasks/${taskId}`, {
      method: 'DELETE',
      token: tokenB,
    });
    assert.equal(bobDelete.status, 403);

    // Bob cannot access admin users route
    const bobUsers = await request(baseUrl, '/api/users', { token: tokenB });
    assert.equal(bobUsers.status, 403);

    // Admin can view all tasks and list users
    const adminAll = await request(baseUrl, '/api/tasks?scope=all', { token: adminToken });
    assert.equal(adminAll.status, 200);
    assert.ok(adminAll.data.tasks.some((t) => t.id === taskId));

    const adminUsers = await request(baseUrl, '/api/users', { token: adminToken });
    assert.equal(adminUsers.status, 200);
    assert.ok(adminUsers.data.users.length >= 4);

    // 7. Update task + live WS event
    const updatedPromise = waitForWsEvent(wsUser, (m) => m.type === 'task:updated');
    const updated = await request(baseUrl, `/api/tasks/${taskId}`, {
      method: 'PATCH',
      token: tokenA,
      body: {
        status: 'done',
        priority: 'urgent',
        subtasks: [{ text: 'Add WS check', done: true }],
      },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.task.status, 'done');
    assert.ok(updated.data.task.completedAt);
    await updatedPromise;

    // 8. Delete task + live WS event
    const deletedPromise = waitForWsEvent(wsUser, (m) => m.type === 'task:deleted');
    const deleted = await request(baseUrl, `/api/tasks/${taskId}`, {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(deleted.status, 200);
    await deletedPromise;

    // Confirm Bob NEVER received Alice's private WebSocket events
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(otherReceivedPrivateEvent.length, 0);

    console.log('ALL SMOKE TESTS PASSED (Auth, RBAC, CRUD, WebSocket Live Sync & Isolation)');
  } finally {
    if (wsUser) wsUser.close();
    if (wsOther) wsOther.close();
    wsHub.close();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('Smoke test failed:', err);
  process.exit(1);
});
