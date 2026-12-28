'use strict';

const crypto = require('node:crypto');
const {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  buildAuthCookie,
  buildClearAuthCookie,
  extractToken,
  sanitizeUser,
} = require('./auth');
const { VALID_STATUSES, VALID_PRIORITIES } = require('./store');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BODY_BYTES = 512 * 1024; // 512 KB

function sendJson(res, statusCode, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const err = new Error('Payload too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('Request body must be a JSON object');
          err.statusCode = 400;
          return reject(err);
        }
        resolve(parsed);
      } catch {
        const err = new Error('Invalid JSON payload');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', reject);
  });
}

function normalizeSubtasks(input) {
  if (!Array.isArray(input)) return [];
  const cleaned = [];
  for (const item of input.slice(0, 30)) {
    if (!item || typeof item !== 'object') continue;
    const text = String(item.text || '').trim().slice(0, 140);
    if (!text) continue;
    const id =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim().slice(0, 40)
        : `sub_${crypto.randomBytes(4).toString('hex')}`;
    cleaned.push({ id, text, done: Boolean(item.done) });
  }
  return cleaned;
}

function validateTaskInput(body, { isUpdate = false } = {}) {
  const result = {};
  const errors = [];

  if (!isUpdate || body.title !== undefined) {
    const title = String(body.title ?? '').trim();
    if (!title) errors.push('Task title is required.');
    else if (title.length > 140) errors.push('Task title must be 140 characters or fewer.');
    else result.title = title;
  }

  if (body.description !== undefined) {
    const description = String(body.description ?? '').trim();
    if (description.length > 2000) errors.push('Description must be 2,000 characters or fewer.');
    else result.description = description;
  }

  if (body.status !== undefined) {
    if (!VALID_STATUSES.includes(body.status)) {
      errors.push(`Status must be one of: ${VALID_STATUSES.join(', ')}.`);
    } else {
      result.status = body.status;
    }
  }

  if (body.priority !== undefined) {
    if (!VALID_PRIORITIES.includes(body.priority)) {
      errors.push(`Priority must be one of: ${VALID_PRIORITIES.join(', ')}.`);
    } else {
      result.priority = body.priority;
    }
  }

  if (body.category !== undefined) {
    const category = String(body.category ?? '').trim().slice(0, 32);
    result.category = category || 'General';
  }

  if (body.dueDate !== undefined) {
    if (body.dueDate === null || body.dueDate === '') {
      result.dueDate = null;
    } else {
      const due = String(body.dueDate).trim();
      if (!DATE_RE.test(due)) errors.push('Due date must use YYYY-MM-DD format.');
      else result.dueDate = due;
    }
  }

  if (body.subtasks !== undefined) {
    result.subtasks = normalizeSubtasks(body.subtasks);
  }

  return { data: result, errors };
}

function createApiRouter(store, wsHub) {
  function requireAuth(req, url, res) {
    const token = extractToken(req, url.searchParams);
    const payload = verifyToken(token);
    if (!payload) {
      sendJson(res, 401, { error: 'Authentication required. Please sign in.' });
      return null;
    }
    const user = store.findUserById(payload.sub);
    if (!user) {
      sendJson(res, 401, { error: 'Session is no longer valid. Please sign in again.' });
      return null;
    }
    return user;
  }

  function authorizeTaskAccess(user, task, res) {
    if (!task) {
      sendJson(res, 404, { error: 'Task not found.' });
      return false;
    }
    if (task.ownerId !== user.id && user.role !== 'admin') {
      sendJson(res, 403, { error: 'Forbidden: you do not have permission to access this task.' });
      return false;
    }
    return true;
  }

  return async function handleApi(req, res, url) {
    const method = req.method || 'GET';
    const pathname = url.pathname;

    try {
      // Health check
      if (pathname === '/api/health' && method === 'GET') {
        return sendJson(res, 200, {
          status: 'ok',
          timestamp: new Date().toISOString(),
        });
      }

      // Register
      if (pathname === '/api/auth/register' && method === 'POST') {
        const body = await readJsonBody(req);
        const name = String(body.name || '').trim();
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');

        if (name.length < 2 || name.length > 80) {
          return sendJson(res, 400, { error: 'Name must be between 2 and 80 characters.' });
        }
        if (!EMAIL_RE.test(email)) {
          return sendJson(res, 400, { error: 'Please provide a valid email address.' });
        }
        if (password.length < 8) {
          return sendJson(res, 400, { error: 'Password must be at least 8 characters long.' });
        }
        if (store.findUserByEmail(email)) {
          return sendJson(res, 409, { error: 'An account with this email already exists.' });
        }

        const user = store.createUser({
          name,
          email,
          passwordHash: hashPassword(password),
          role: 'user',
        });

        const token = signToken({ sub: user.id, role: user.role, email: user.email });
        return sendJson(
          res,
          201,
          { user: sanitizeUser(user), token },
          { 'Set-Cookie': buildAuthCookie(token) }
        );
      }

      // Login
      if (pathname === '/api/auth/login' && method === 'POST') {
        const body = await readJsonBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');

        if (!email || !password) {
          return sendJson(res, 400, { error: 'Email and password are required.' });
        }

        const user = store.findUserByEmail(email);
        if (!user || !verifyPassword(password, user.passwordHash)) {
          return sendJson(res, 401, { error: 'Invalid email or password.' });
        }

        const token = signToken({ sub: user.id, role: user.role, email: user.email });
        return sendJson(
          res,
          200,
          { user: sanitizeUser(user), token },
          { 'Set-Cookie': buildAuthCookie(token) }
        );
      }

      // Logout
      if (pathname === '/api/auth/logout' && method === 'POST') {
        return sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': buildClearAuthCookie() }
        );
      }

      // Current user
      if (pathname === '/api/auth/me' && method === 'GET') {
        const user = requireAuth(req, url, res);
        if (!user) return;
        return sendJson(res, 200, { user: sanitizeUser(user) });
      }

      // Admin-only team users list
      if (pathname === '/api/users' && method === 'GET') {
        const user = requireAuth(req, url, res);
        if (!user) return;
        if (user.role !== 'admin') {
          return sendJson(res, 403, { error: 'Forbidden: admin access required.' });
        }
        return sendJson(res, 200, {
          users: store.listUsers().map(sanitizeUser),
        });
      }

      // Task stats
      if (pathname === '/api/tasks/stats' && method === 'GET') {
        const user = requireAuth(req, url, res);
        if (!user) return;
        const includeAll = user.role === 'admin' && url.searchParams.get('scope') === 'all';
        const stats = store.getStats({ ownerId: user.id, includeAll });
        return sendJson(res, 200, { stats });
      }

      // List tasks
      if (pathname === '/api/tasks' && method === 'GET') {
        const user = requireAuth(req, url, res);
        if (!user) return;

        const requestedScope = url.searchParams.get('scope');
        const includeAll = user.role === 'admin' && requestedScope === 'all';
        const tasks = store.listTasks({
          ownerId: user.id,
          includeAll,
          status: url.searchParams.get('status') || '',
          priority: url.searchParams.get('priority') || '',
          search: url.searchParams.get('search') || '',
          sort: url.searchParams.get('sort') || 'updated_desc',
        });

        const stats = store.getStats({ ownerId: user.id, includeAll });
        return sendJson(res, 200, { tasks, stats, scope: includeAll ? 'all' : 'mine' });
      }

      // Create task
      if (pathname === '/api/tasks' && method === 'POST') {
        const user = requireAuth(req, url, res);
        if (!user) return;

        const body = await readJsonBody(req);
        const { data, errors } = validateTaskInput(body, { isUpdate: false });
        if (errors.length > 0) {
          return sendJson(res, 400, { error: errors[0], details: errors });
        }

        const task = store.createTask(user.id, data);
        wsHub.broadcastTaskEvent('task:created', task, user.id);
        return sendJson(res, 201, { task });
      }

      // Single task routes (/api/tasks/:id)
      const taskMatch = pathname.match(/^\/api\/tasks\/([a-zA-Z0-9_-]+)$/);
      if (taskMatch) {
        const user = requireAuth(req, url, res);
        if (!user) return;

        const taskId = taskMatch[1];
        const existing = store.findTaskById(taskId);
        if (!authorizeTaskAccess(user, existing, res)) return;

        if (method === 'GET') {
          return sendJson(res, 200, { task: store.enrichTask(existing) });
        }

        if (method === 'PATCH' || method === 'PUT') {
          const body = await readJsonBody(req);
          const { data, errors } = validateTaskInput(body, { isUpdate: method === 'PATCH' });
          if (errors.length > 0) {
            return sendJson(res, 400, { error: errors[0], details: errors });
          }

          const updated = store.updateTask(taskId, data);
          wsHub.broadcastTaskEvent('task:updated', updated, user.id);
          return sendJson(res, 200, { task: updated });
        }

        if (method === 'DELETE') {
          const removed = store.deleteTask(taskId);
          wsHub.broadcastTaskEvent('task:deleted', removed, user.id);
          return sendJson(res, 200, { ok: true, taskId: removed.id });
        }
      }

      return sendJson(res, 404, { error: `Route not found: ${method} ${pathname}` });
    } catch (err) {
      const status = err.statusCode || 500;
      if (status >= 500) {
        console.error('API Error:', err);
      }
      return sendJson(res, status, {
        error: status >= 500 ? 'Internal server error.' : err.message,
      });
    }
  };
}

module.exports = { createApiRouter };
