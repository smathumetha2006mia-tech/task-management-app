'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('./config');
const { hashPassword } = require('./auth');

const VALID_STATUSES = ['todo', 'in_progress', 'review', 'done'];
const VALID_PRIORITIES = ['low', 'medium', 'high', 'urgent'];
const AVATAR_COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#14b8a6'];

function isoDaysFromNow(days) {
  const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

function createInitialData() {
  const now = new Date().toISOString();
  const alexId = 'usr_alex_demo';
  const adminId = 'usr_admin_demo';

  return {
    users: [
      {
        id: alexId,
        name: 'Alex Rivera',
        email: 'alex@taskflow.dev',
        passwordHash: hashPassword('DemoUser123!'),
        role: 'user',
        color: '#6366f1',
        createdAt: now,
      },
      {
        id: adminId,
        name: 'Maya Chen',
        email: 'admin@taskflow.dev',
        passwordHash: hashPassword('AdminPass123!'),
        role: 'admin',
        color: '#0ea5e9',
        createdAt: now,
      },
    ],
    tasks: [
      {
        id: 'tsk_1001',
        ownerId: alexId,
        title: 'Finalize Q1 product roadmap',
        description: 'Align engineering milestones with customer feedback and lock priority targets for the next sprint cycle.',
        status: 'in_progress',
        priority: 'high',
        category: 'Strategy',
        dueDate: isoDaysFromNow(2),
        subtasks: [
          { id: 'sub_1', text: 'Summarize top 5 customer requests', done: true },
          { id: 'sub_2', text: 'Confirm capacity with backend team', done: false },
          { id: 'sub_3', text: 'Share final slide deck for sign-off', done: false },
        ],
        createdAt: new Date(Date.now() - 86400000 * 3).toISOString(),
        updatedAt: new Date(Date.now() - 3600000 * 4).toISOString(),
        completedAt: null,
      },
      {
        id: 'tsk_1002',
        ownerId: alexId,
        title: 'Design responsive mobile navigation',
        description: 'Refine the slide-over drawer, spacing, and touch targets for screens under 768px.',
        status: 'review',
        priority: 'medium',
        category: 'Design',
        dueDate: isoDaysFromNow(1),
        subtasks: [
          { id: 'sub_4', text: 'Test drawer on 375px viewport', done: true },
          { id: 'sub_5', text: 'Check dark mode contrast ratios', done: true },
        ],
        createdAt: new Date(Date.now() - 86400000 * 4).toISOString(),
        updatedAt: new Date(Date.now() - 3600000 * 2).toISOString(),
        completedAt: null,
      },
      {
        id: 'tsk_1003',
        ownerId: alexId,
        title: 'Fix WebSocket reconnect backoff',
        description: 'Verify automatic reconnection restores live task sync cleanly after brief network interruptions.',
        status: 'todo',
        priority: 'urgent',
        category: 'Engineering',
        dueDate: isoDaysFromNow(0),
        subtasks: [
          { id: 'sub_6', text: 'Cap max retry delay at 15 seconds', done: false },
          { id: 'sub_7', text: 'Show live status badge on reconnect', done: false },
        ],
        createdAt: new Date(Date.now() - 86400000 * 1).toISOString(),
        updatedAt: new Date(Date.now() - 3600000 * 1).toISOString(),
        completedAt: null,
      },
      {
        id: 'tsk_1004',
        ownerId: alexId,
        title: 'Prepare weekly team demo notes',
        description: 'Collect screenshots and talking points covering completed features and upcoming work.',
        status: 'todo',
        priority: 'low',
        category: 'Operations',
        dueDate: isoDaysFromNow(5),
        subtasks: [],
        createdAt: new Date(Date.now() - 86400000 * 2).toISOString(),
        updatedAt: new Date(Date.now() - 86400000 * 2).toISOString(),
        completedAt: null,
      },
      {
        id: 'tsk_1005',
        ownerId: alexId,
        title: 'Set up scrypt password hashing',
        description: 'Ensure user registration stores salted scrypt hashes and compares digests with timingSafeEqual.',
        status: 'done',
        priority: 'high',
        category: 'Security',
        dueDate: isoDaysFromNow(-1),
        subtasks: [
          { id: 'sub_8', text: 'Use 16-byte random salt per user', done: true },
          { id: 'sub_9', text: 'Verify invalid logins return 401', done: true },
        ],
        createdAt: new Date(Date.now() - 86400000 * 6).toISOString(),
        updatedAt: new Date(Date.now() - 86400000 * 1).toISOString(),
        completedAt: new Date(Date.now() - 86400000 * 1).toISOString(),
      },
      {
        id: 'tsk_2001',
        ownerId: adminId,
        title: 'Audit workspace access permissions',
        description: 'Confirm standard users cannot read, update, or delete tasks owned by other accounts.',
        status: 'in_progress',
        priority: 'high',
        category: 'Security',
        dueDate: isoDaysFromNow(3),
        subtasks: [
          { id: 'sub_10', text: 'Test cross-user PATCH returns 403', done: true },
          { id: 'sub_11', text: 'Review admin team scope toggle', done: false },
        ],
        createdAt: new Date(Date.now() - 86400000 * 2).toISOString(),
        updatedAt: new Date(Date.now() - 3600000 * 5).toISOString(),
        completedAt: null,
      },
      {
        id: 'tsk_2002',
        ownerId: adminId,
        title: 'Publish release readiness checklist',
        description: 'Document environment variables, backup notes, and GitHub deployment workflow for the team.',
        status: 'done',
        priority: 'medium',
        category: 'Operations',
        dueDate: isoDaysFromNow(-2),
        subtasks: [],
        createdAt: new Date(Date.now() - 86400000 * 5).toISOString(),
        updatedAt: new Date(Date.now() - 86400000 * 2).toISOString(),
        completedAt: new Date(Date.now() - 86400000 * 2).toISOString(),
      },
    ],
  };
}

class Store {
  constructor(dbPath = config.dbPath) {
    this.dbPath = dbPath;
    this.data = { users: [], tasks: [] };
    this.load();
  }

  ensureDir() {
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  load() {
    this.ensureDir();
    if (!fs.existsSync(this.dbPath)) {
      this.data = createInitialData();
      this.save();
      return;
    }
    try {
      const raw = fs.readFileSync(this.dbPath, 'utf8');
      const parsed = JSON.parse(raw);
      this.data = {
        users: Array.isArray(parsed.users) ? parsed.users : [],
        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      };
    } catch (err) {
      console.error('Failed to read database file, starting with fresh seed:', err.message);
      this.data = createInitialData();
      this.save();
    }
  }

  save() {
    this.ensureDir();
    const tmpPath = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.dbPath);
  }

  findUserByEmail(email) {
    const normalized = String(email || '').trim().toLowerCase();
    return this.data.users.find((u) => u.email.toLowerCase() === normalized) || null;
  }

  findUserById(id) {
    return this.data.users.find((u) => u.id === id) || null;
  }

  listUsers() {
    return this.data.users.slice();
  }

  createUser({ name, email, passwordHash, role = 'user' }) {
    const id = `usr_${crypto.randomBytes(6).toString('hex')}`;
    const color = AVATAR_COLORS[this.data.users.length % AVATAR_COLORS.length];
    const user = {
      id,
      name: name.trim(),
      email: email.trim().toLowerCase(),
      passwordHash,
      role: role === 'admin' ? 'admin' : 'user',
      color,
      createdAt: new Date().toISOString(),
    };
    this.data.users.push(user);
    this.save();
    return user;
  }

  enrichTask(task) {
    const owner = this.findUserById(task.ownerId);
    return {
      ...task,
      ownerName: owner ? owner.name : 'Unknown',
      ownerEmail: owner ? owner.email : '',
      ownerColor: owner ? owner.color : '#6366f1',
    };
  }

  findTaskById(id) {
    return this.data.tasks.find((t) => t.id === id) || null;
  }

  listTasks({ ownerId, includeAll = false, status, priority, search, sort = 'updated_desc' }) {
    let items = this.data.tasks.slice();

    if (!includeAll) {
      items = items.filter((t) => t.ownerId === ownerId);
    }

    if (status && VALID_STATUSES.includes(status)) {
      items = items.filter((t) => t.status === status);
    }

    if (priority && VALID_PRIORITIES.includes(priority)) {
      items = items.filter((t) => t.priority === priority);
    }

    if (search && search.trim()) {
      const q = search.trim().toLowerCase();
      items = items.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          (t.description || '').toLowerCase().includes(q) ||
          (t.category || '').toLowerCase().includes(q)
      );
    }

    const priorityRank = { urgent: 4, high: 3, medium: 2, low: 1 };
    items.sort((a, b) => {
      switch (sort) {
        case 'due_asc': {
          const da = a.dueDate || '9999-12-31';
          const db = b.dueDate || '9999-12-31';
          return da.localeCompare(db);
        }
        case 'priority_desc':
          return (priorityRank[b.priority] || 0) - (priorityRank[a.priority] || 0);
        case 'created_desc':
          return (b.createdAt || '').localeCompare(a.createdAt || '');
        case 'updated_desc':
        default:
          return (b.updatedAt || '').localeCompare(a.updatedAt || '');
      }
    });

    return items.map((t) => this.enrichTask(t));
  }

  createTask(ownerId, input) {
    const now = new Date().toISOString();
    const status = VALID_STATUSES.includes(input.status) ? input.status : 'todo';
    const task = {
      id: `tsk_${crypto.randomBytes(6).toString('hex')}`,
      ownerId,
      title: input.title,
      description: input.description || '',
      status,
      priority: VALID_PRIORITIES.includes(input.priority) ? input.priority : 'medium',
      category: input.category || 'General',
      dueDate: input.dueDate || null,
      subtasks: Array.isArray(input.subtasks) ? input.subtasks : [],
      createdAt: now,
      updatedAt: now,
      completedAt: status === 'done' ? now : null,
    };
    this.data.tasks.unshift(task);
    this.save();
    return this.enrichTask(task);
  }

  updateTask(id, patch) {
    const idx = this.data.tasks.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    const current = this.data.tasks[idx];
    const now = new Date().toISOString();

    const nextStatus =
      patch.status !== undefined && VALID_STATUSES.includes(patch.status)
        ? patch.status
        : current.status;

    let completedAt = current.completedAt;
    if (nextStatus === 'done' && current.status !== 'done') {
      completedAt = now;
    } else if (nextStatus !== 'done' && current.status === 'done') {
      completedAt = null;
    }

    const updated = {
      ...current,
      title: patch.title !== undefined ? patch.title : current.title,
      description: patch.description !== undefined ? patch.description : current.description,
      status: nextStatus,
      priority:
        patch.priority !== undefined && VALID_PRIORITIES.includes(patch.priority)
          ? patch.priority
          : current.priority,
      category: patch.category !== undefined ? patch.category : current.category,
      dueDate: patch.dueDate !== undefined ? patch.dueDate : current.dueDate,
      subtasks: patch.subtasks !== undefined ? patch.subtasks : current.subtasks,
      updatedAt: now,
      completedAt,
    };

    this.data.tasks[idx] = updated;
    this.save();
    return this.enrichTask(updated);
  }

  deleteTask(id) {
    const idx = this.data.tasks.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    const [removed] = this.data.tasks.splice(idx, 1);
    this.save();
    return this.enrichTask(removed);
  }

  getStats({ ownerId, includeAll = false }) {
    const tasks = includeAll
      ? this.data.tasks
      : this.data.tasks.filter((t) => t.ownerId === ownerId);
    const today = new Date().toISOString().slice(0, 10);

    const stats = {
      total: tasks.length,
      todo: 0,
      in_progress: 0,
      review: 0,
      done: 0,
      overdue: 0,
      dueToday: 0,
      urgent: 0,
    };

    for (const t of tasks) {
      if (t.status in stats) stats[t.status] += 1;
      if (t.priority === 'urgent' && t.status !== 'done') stats.urgent += 1;
      if (t.dueDate && t.status !== 'done') {
        if (t.dueDate < today) stats.overdue += 1;
        else if (t.dueDate === today) stats.dueToday += 1;
      }
    }

    stats.completionRate = stats.total > 0 ? Math.round((stats.done / stats.total) * 100) : 0;
    return stats;
  }
}

module.exports = {
  Store,
  VALID_STATUSES,
  VALID_PRIORITIES,
};
