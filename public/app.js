'use strict';

(() => {
  const Icons = window.TaskFlowIcons;
  const STATUS_META = [
    { key: 'todo', label: 'To Do', color: '#64748b' },
    { key: 'in_progress', label: 'In Progress', color: '#0284c7' },
    { key: 'review', label: 'In Review', color: '#d97706' },
    { key: 'done', label: 'Done', color: '#059669' },
  ];
  const STATUS_LABELS = Object.fromEntries(STATUS_META.map((s) => [s.key, s.label]));
  const PRIORITY_LABELS = { low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };
  const PRIORITY_COLORS = { low: '#64748b', medium: '#0284c7', high: '#d97706', urgent: '#dc2626' };

  const state = {
    user: null,
    tasks: [],
    stats: { total: 0, todo: 0, in_progress: 0, review: 0, done: 0, overdue: 0, dueToday: 0, urgent: 0, completionRate: 0 },
    view: 'board',
    scope: 'mine',
    filters: { status: '', priority: '', search: '', sort: 'updated_desc' },
    modalSubtasks: [],
    pendingDeleteId: null,
    draggingTaskId: null,
    ws: null,
    wsReconnectAttempt: 0,
    wsReconnectTimer: null,
    wsManualClose: false,
    onlineSessions: 1,
    searchTimer: null,
    recentMutationIds: new Map(),
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getInitials(name) {
    const parts = String(name || 'U').trim().split(/\s+/);
    return (parts[0]?.[0] || '') + (parts[1]?.[0] || parts[0]?.[1] || '');
  }

  function formatDueDate(dateStr, status) {
    if (!dateStr) return { text: 'No due date', cls: '' };
    const today = new Date().toISOString().slice(0, 10);
    const tomorrowDate = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    if (status === 'done') {
      return { text: dateStr, cls: '' };
    }
    if (dateStr < today) return { text: `Overdue · ${dateStr}`, cls: 'due-overdue' };
    if (dateStr === today) return { text: 'Due today', cls: 'due-today' };
    if (dateStr === tomorrowDate) return { text: 'Due tomorrow', cls: '' };
    return { text: dateStr, cls: '' };
  }

  function formatTimestamp(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return iso;
    }
  }

  function showToast(message, type = 'info') {
    const container = $('#toast-container');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 3400);
  }

  function hydrateIcons() {
    $$('[data-icon]').forEach((el) => {
      const name = el.getAttribute('data-icon');
      if (Icons[name]) el.innerHTML = Icons[name];
    });
    $('#mobile-menu-btn').innerHTML = Icons.menu;
    $('#sidebar-close-btn').innerHTML = Icons.close;
    $('#logout-btn').innerHTML = Icons.logout;
    $('#task-modal-close').innerHTML = Icons.close;
    $('#delete-modal-close').innerHTML = Icons.close;
    updateThemeButtons();
    $$('.password-toggle').forEach((btn) => {
      btn.innerHTML = Icons.eye;
    });
  }

  /* Theme */
  function initTheme() {
    const saved = localStorage.getItem('taskflow_theme');
    const preferred = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', saved || preferred);
    updateThemeButtons();
  }

  function toggleTheme() {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('taskflow_theme', next);
    updateThemeButtons();
  }

  function updateThemeButtons() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const icon = isDark ? Icons.sun : Icons.moon;
    const t1 = $('#theme-toggle');
    const t2 = $('#auth-theme-toggle');
    if (t1) t1.innerHTML = icon;
    if (t2) t2.innerHTML = icon;
  }

  /* API Helper */
  async function api(path, options = {}) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      ...options,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    const isJson = (res.headers.get('content-type') || '').includes('application/json');
    const data = isJson ? await res.json() : {};
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  /* WebSocket Live Updates */
  function setLiveStatus(status, label) {
    const pill = $('#live-status');
    const text = $('#live-label');
    pill.className = `live-pill ${status}`;
    text.textContent = label;
  }

  function disconnectWebSocket() {
    state.wsManualClose = true;
    clearTimeout(state.wsReconnectTimer);
    if (state.ws) {
      try { state.ws.close(); } catch {}
      state.ws = null;
    }
    setLiveStatus('offline', 'Offline');
  }

  function connectWebSocket() {
    if (!state.user) return;
    state.wsManualClose = false;
    clearTimeout(state.wsReconnectTimer);

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws`;
    setLiveStatus('reconnecting', 'Connecting');

    const socket = new WebSocket(wsUrl);
    state.ws = socket;

    socket.addEventListener('open', () => {
      state.wsReconnectAttempt = 0;
      setLiveStatus('online', state.onlineSessions > 1 ? `Live · ${state.onlineSessions}` : 'Live');
    });

    socket.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'presence:update') {
        state.onlineSessions = msg.onlineSessions || 1;
        setLiveStatus('online', state.onlineSessions > 1 ? `Live · ${state.onlineSessions}` : 'Live');
        return;
      }

      if (msg.type === 'task:created' || msg.type === 'task:updated' || msg.type === 'task:deleted') {
        const isLocalEcho = isRecentMutation(msg.taskId);
        loadTasks();
        if (!isLocalEcho) {
          const actionText =
            msg.type === 'task:created'
              ? `New task synced: "${msg.task?.title || ''}"`
              : msg.type === 'task:updated'
              ? `Task updated live: "${msg.task?.title || ''}"`
              : 'A task was deleted in another session';
          showToast(actionText, 'live');
        }
      }
    });

    socket.addEventListener('close', () => {
      if (state.ws === socket) state.ws = null;
      if (state.wsManualClose || !state.user) return;
      state.wsReconnectAttempt += 1;
      const delay = Math.min(15000, 1000 * Math.pow(2, state.wsReconnectAttempt - 1));
      setLiveStatus('reconnecting', 'Reconnecting');
      state.wsReconnectTimer = setTimeout(connectWebSocket, delay);
    });

    socket.addEventListener('error', () => {
      // close listener handles retry
    });
  }

  function markLocalMutation(taskId) {
    if (!taskId) return;
    state.recentMutationIds.set(taskId, Date.now());
  }

  function isRecentMutation(taskId) {
    const ts = state.recentMutationIds.get(taskId);
    if (!ts) return false;
    if (Date.now() - ts < 2500) {
      state.recentMutationIds.delete(taskId);
      return true;
    }
    state.recentMutationIds.delete(taskId);
    return false;
  }

  /* Auth UI */
  function showAuthView() {
    disconnectWebSocket();
    state.user = null;
    state.tasks = [];
    $('#app-view').classList.add('hidden');
    $('#auth-view').classList.remove('hidden');
    closeTaskModal();
    closeDeleteModal();
    closeMobileSidebar();
  }

  function showAppView(user) {
    state.user = user;
    state.scope = 'mine';
    $('#auth-view').classList.add('hidden');
    $('#app-view').classList.remove('hidden');

    $('#user-name').textContent = user.name;
    $('#user-role-label').textContent = user.role === 'admin' ? 'Administrator' : 'Standard User';
    const avatar = $('#user-avatar');
    avatar.textContent = getInitials(user.name).toUpperCase();
    avatar.style.background = user.color || '#4f46e5';

    const scopeSection = $('#scope-section');
    if (user.role === 'admin') {
      scopeSection.classList.remove('hidden');
    } else {
      scopeSection.classList.add('hidden');
    }
    updateScopeUI();
    connectWebSocket();
    loadTasks();
  }

  function switchAuthTab(mode) {
    const isLogin = mode === 'login';
    $('#tab-login').classList.toggle('active', isLogin);
    $('#tab-login').setAttribute('aria-selected', String(isLogin));
    $('#tab-register').classList.toggle('active', !isLogin);
    $('#tab-register').setAttribute('aria-selected', String(!isLogin));
    $('#login-form').classList.toggle('hidden', !isLogin);
    $('#register-form').classList.toggle('hidden', isLogin);
    setAuthError('');
  }

  function setAuthError(msg) {
    const el = $('#auth-error');
    if (!msg) {
      el.classList.add('hidden');
      el.textContent = '';
    } else {
      el.textContent = msg;
      el.classList.remove('hidden');
    }
  }

  /* Data Loading */
  async function loadTasks() {
    if (!state.user) return;
    const params = new URLSearchParams();
    if (state.scope === 'all' && state.user.role === 'admin') params.set('scope', 'all');
    if (state.filters.status) params.set('status', state.filters.status);
    if (state.filters.priority) params.set('priority', state.filters.priority);
    if (state.filters.search.trim()) params.set('search', state.filters.search.trim());
    if (state.filters.sort) params.set('sort', state.filters.sort);

    try {
      const data = await api(`/api/tasks?${params.toString()}`);
      state.tasks = data.tasks || [];
      if (data.stats) state.stats = data.stats;
      renderAll();
    } catch (err) {
      if (err.status === 401) {
        showAuthView();
        return;
      }
      showToast(err.message, 'error');
    }
  }

  /* Rendering */
  function renderAll() {
    renderStats();
    renderNavCounts();
    renderFilterState();
    renderCurrentView();
  }

  function renderStats() {
    const s = state.stats;
    $('#stat-total').textContent = s.total;
    $('#stat-active').textContent = s.in_progress;
    $('#stat-due-today').textContent = s.dueToday;
    $('#stat-rate').textContent = `${s.completionRate}%`;
    $('#stat-progress-bar').style.width = `${s.completionRate}%`;
    $('#stat-review-chip').textContent = `${s.review} in review`;
    $('#stat-done-chip').textContent = `${s.done} done`;

    const urgentChip = $('#stat-urgent-chip');
    urgentChip.textContent = `${s.urgent} urgent`;
    urgentChip.classList.toggle('hidden', s.urgent === 0);

    const overdueChip = $('#stat-overdue-chip');
    overdueChip.textContent = `${s.overdue} overdue`;
    overdueChip.classList.toggle('hidden', s.overdue === 0);
  }

  function renderNavCounts() {
    const s = state.stats;
    $('#nav-count-all').textContent = s.total;
    $('#nav-count-todo').textContent = s.todo;
    $('#nav-count-in_progress').textContent = s.in_progress;
    $('#nav-count-review').textContent = s.review;
    $('#nav-count-done').textContent = s.done;

    $$('.nav-filter-item').forEach((btn) => {
      const key = btn.getAttribute('data-quick-filter');
      const active = key === 'all' ? !state.filters.status : state.filters.status === key;
      btn.classList.toggle('active', active);
    });
  }

  function renderFilterState() {
    $('#filter-status').value = state.filters.status;
    $('#filter-priority').value = state.filters.priority;
    $('#filter-sort').value = state.filters.sort;
    const hasActive = Boolean(state.filters.status || state.filters.priority || state.filters.search.trim());
    $('#clear-filters-btn').classList.toggle('hidden', !hasActive);
  }

  function updateScopeUI() {
    const isAll = state.scope === 'all' && state.user?.role === 'admin';
    $('#scope-mine').classList.toggle('active', !isAll);
    $('#scope-all').classList.toggle('active', isAll);
    $('#scope-pill').classList.toggle('hidden', !isAll);
  }

  function setView(view) {
    state.view = view;
    $$('.nav-item').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === view));
    $$('.seg-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.viewSwitch === view));

    const meta = {
      board: { title: 'Kanban Board', subtitle: 'Drag tasks across columns or click any card to update progress.' },
      list: { title: 'List View', subtitle: 'Scan, filter, and update task status inline from a structured view.' },
      analytics: { title: 'Analytics', subtitle: 'Track distribution across statuses, priorities, and categories.' },
    }[view];
    $('#page-title').textContent = meta.title;
    $('#page-subtitle').textContent = meta.subtitle;

    $('#filter-bar').classList.toggle('hidden', view === 'analytics');
    $('#board-view').classList.toggle('hidden', view !== 'board');
    $('#list-view').classList.toggle('hidden', view !== 'list');
    $('#analytics-view').classList.toggle('hidden', view !== 'analytics');

    closeMobileSidebar();
    renderCurrentView();
  }

  function renderCurrentView() {
    if (state.view === 'board') renderBoard();
    else if (state.view === 'list') renderList();
    else renderAnalytics();
  }

  function renderBoard() {
    const container = $('#board-view');
    const grouped = { todo: [], in_progress: [], review: [], done: [] };
    for (const t of state.tasks) {
      if (grouped[t.status]) grouped[t.status].push(t);
    }

    container.innerHTML = STATUS_META.map((col) => {
      const cards = grouped[col.key];
      const cardsHtml = cards.length
        ? cards.map((task) => renderTaskCard(task)).join('')
        : `<div class="col-empty">Drop tasks here</div>`;

      return `
        <div class="kanban-col" data-status="${col.key}">
          <div class="kanban-col-header">
            <div class="col-title-wrap">
              <span class="status-dot ${col.key}"></span>
              <h3>${col.label}</h3>
              <span class="col-count">${cards.length}</span>
            </div>
            <button class="col-add-btn" data-add-status="${col.key}" type="button" title="Add task to ${col.label}">${Icons.plus}</button>
          </div>
          <div class="col-cards">${cardsHtml}</div>
        </div>
      `;
    }).join('');

    bindBoardInteractions();
  }

  function renderTaskCard(task) {
    const subtasks = Array.isArray(task.subtasks) ? task.subtasks : [];
    const doneCount = subtasks.filter((s) => s.done).length;
    const due = formatDueDate(task.dueDate, task.status);
    const showOwner = state.scope === 'all' && state.user?.role === 'admin';

    return `
      <article class="task-card ${task.status === 'done' ? 'done' : ''}" draggable="true" data-task-id="${escapeHtml(task.id)}">
        <div class="task-card-top">
          <div class="task-tags">
            <span class="priority-badge priority-${escapeHtml(task.priority)}">${escapeHtml(PRIORITY_LABELS[task.priority] || task.priority)}</span>
            <span class="category-tag">${escapeHtml(task.category || 'General')}</span>
          </div>
          <div class="task-card-actions">
            <button class="mini-btn" data-action="edit" data-id="${escapeHtml(task.id)}" type="button" title="Edit task">${Icons.edit}</button>
            <button class="mini-btn danger" data-action="delete" data-id="${escapeHtml(task.id)}" type="button" title="Delete task">${Icons.trash}</button>
          </div>
        </div>
        <h4 class="task-card-title">${escapeHtml(task.title)}</h4>
        ${task.description ? `<p class="task-card-desc">${escapeHtml(task.description)}</p>` : ''}
        ${
          subtasks.length
            ? `<div class="card-subtasks">
                <span class="meta-inline muted">${Icons.checkSquare} ${doneCount}/${subtasks.length}</span>
                <div class="card-subtask-bar"><span style="width:${Math.round((doneCount / subtasks.length) * 100)}%"></span></div>
              </div>`
            : ''
        }
        <div class="task-card-footer">
          <span class="meta-inline ${due.cls}">${Icons.calendar} ${escapeHtml(due.text)}</span>
          ${
            showOwner
              ? `<span class="owner-chip" title="${escapeHtml(task.ownerName)}"><span class="avatar avatar-xs" style="background:${escapeHtml(task.ownerColor)}">${escapeHtml(getInitials(task.ownerName).toUpperCase())}</span></span>`
              : ''
          }
        </div>
      </article>
    `;
  }

  function renderList() {
    const container = $('#list-view');
    if (state.tasks.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">${Icons.inbox}</div>
          <h3>No matching tasks</h3>
          <p>Create a new task or adjust your filters to see more items.</p>
          <button class="btn btn-primary" id="empty-new-task-btn" type="button">Create Task</button>
        </div>
      `;
      const btn = $('#empty-new-task-btn');
      if (btn) btn.addEventListener('click', () => openTaskModal(null));
      return;
    }

    const showOwner = state.scope === 'all' && state.user?.role === 'admin';
    const rowsHtml = state.tasks
      .map((task) => {
        const isDone = task.status === 'done';
        const due = formatDueDate(task.dueDate, task.status);
        const subtasks = Array.isArray(task.subtasks) ? task.subtasks : [];
        const doneCount = subtasks.filter((s) => s.done).length;

        return `
          <tr data-row-id="${escapeHtml(task.id)}">
            <td class="no-label">
              <div class="task-row-title-cell">
                <button class="check-circle ${isDone ? 'checked' : ''}" data-action="toggle-done" data-id="${escapeHtml(task.id)}" type="button" title="Toggle complete">${Icons.check}</button>
                <div>
                  <button class="row-title-btn ${isDone ? 'done' : ''}" data-action="edit" data-id="${escapeHtml(task.id)}" type="button">${escapeHtml(task.title)}</button>
                  <div class="row-sub-meta">
                    <span class="category-tag">${escapeHtml(task.category || 'General')}</span>
                    ${subtasks.length ? `<span class="meta-inline">${Icons.checkSquare} ${doneCount}/${subtasks.length}</span>` : ''}
                  </div>
                </div>
              </div>
            </td>
            ${
              showOwner
                ? `<td data-label="Owner">
                    <span class="owner-chip">
                      <span class="avatar avatar-xs" style="background:${escapeHtml(task.ownerColor)}">${escapeHtml(getInitials(task.ownerName).toUpperCase())}</span>
                      <span>${escapeHtml(task.ownerName)}</span>
                    </span>
                  </td>`
                : ''
            }
            <td data-label="Status">
              <select class="inline-status-select" data-action="inline-status" data-id="${escapeHtml(task.id)}" aria-label="Status for ${escapeHtml(task.title)}">
                ${STATUS_META.map((s) => `<option value="${s.key}" ${task.status === s.key ? 'selected' : ''}>${s.label}</option>`).join('')}
              </select>
            </td>
            <td data-label="Priority">
              <span class="priority-badge priority-${escapeHtml(task.priority)}">${escapeHtml(PRIORITY_LABELS[task.priority] || task.priority)}</span>
            </td>
            <td data-label="Due Date">
              <span class="meta-inline ${due.cls}">${Icons.calendar} ${escapeHtml(due.text)}</span>
            </td>
            <td data-label="Actions" style="text-align:right;white-space:nowrap;">
              <button class="mini-btn" data-action="edit" data-id="${escapeHtml(task.id)}" type="button" title="Edit task">${Icons.edit}</button>
              <button class="mini-btn danger" data-action="delete" data-id="${escapeHtml(task.id)}" type="button" title="Delete task">${Icons.trash}</button>
            </td>
          </tr>
        `;
      })
      .join('');

    container.innerHTML = `
      <table class="list-table">
        <thead>
          <tr>
            <th>Task</th>
            ${showOwner ? '<th>Owner</th>' : ''}
            <th>Status</th>
            <th>Priority</th>
            <th>Due Date</th>
            <th style="text-align:right;">Actions</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `;

    bindListInteractions();
  }

  function renderAnalytics() {
    const container = $('#analytics-view');
    const s = state.stats;
    const total = s.total || 1;

    const statusBars = STATUS_META.map((m) => {
      const count = s[m.key] || 0;
      const pct = s.total ? Math.round((count / total) * 100) : 0;
      return `
        <div>
          <div class="bar-row-head"><span>${m.label}</span><span>${count} (${pct}%)</span></div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${m.color}"></div></div>
        </div>
      `;
    }).join('');

    const priorityCounts = { urgent: 0, high: 0, medium: 0, low: 0 };
    const categoryCounts = new Map();
    for (const t of state.tasks) {
      if (t.priority in priorityCounts) priorityCounts[t.priority] += 1;
      const cat = t.category || 'General';
      categoryCounts.set(cat, (categoryCounts.get(cat) || 0) + 1);
    }

    const pTotal = state.tasks.length || 1;
    const priorityBars = ['urgent', 'high', 'medium', 'low']
      .map((p) => {
        const count = priorityCounts[p];
        const pct = state.tasks.length ? Math.round((count / pTotal) * 100) : 0;
        return `
          <div>
            <div class="bar-row-head"><span>${PRIORITY_LABELS[p]}</span><span>${count} (${pct}%)</span></div>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${PRIORITY_COLORS[p]}"></div></div>
          </div>
        `;
      })
      .join('');

    const categoriesHtml = categoryCounts.size
      ? Array.from(categoryCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .map(
            ([name, count]) => `
            <div class="cat-stat-pill">
              <strong>${count}</strong>
              <span>${escapeHtml(name)}</span>
            </div>`
          )
          .join('')
      : '<p class="muted" style="margin:0">No categories yet.</p>';

    container.innerHTML = `
      <div class="analytics-grid">
        <div class="panel-card">
          <h3>Status Breakdown</h3>
          <p>Distribution of tasks across your workflow stages.</p>
          <div class="bar-list">${statusBars}</div>
        </div>
        <div class="panel-card">
          <h3>Priority Breakdown</h3>
          <p>Workload distribution across filtered tasks.</p>
          <div class="bar-list">${priorityBars}</div>
        </div>
        <div class="panel-card" style="grid-column: 1 / -1;">
          <h3>Categories</h3>
          <p>Number of visible tasks grouped by category tag.</p>
          <div class="category-grid">${categoriesHtml}</div>
        </div>
      </div>
    `;
  }

  /* Interactions */
  function bindBoardInteractions() {
    $$('[data-add-status]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openTaskModal(null, btn.getAttribute('data-add-status'));
      });
    });

    $$('.task-card').forEach((card) => {
      const taskId = card.getAttribute('data-task-id');

      card.addEventListener('click', (e) => {
        if (e.target.closest('[data-action]')) return;
        const task = state.tasks.find((t) => t.id === taskId);
        if (task) openTaskModal(task);
      });

      card.addEventListener('dragstart', (e) => {
        state.draggingTaskId = taskId;
        card.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', taskId);
      });

      card.addEventListener('dragend', () => {
        card.classList.remove('dragging');
        state.draggingTaskId = null;
        $$('.kanban-col').forEach((c) => c.classList.remove('drag-over'));
      });
    });

    $$('.task-card [data-action]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-id');
        const action = btn.getAttribute('data-action');
        const task = state.tasks.find((t) => t.id === id);
        if (!task) return;
        if (action === 'edit') openTaskModal(task);
        if (action === 'delete') openDeleteModal(task);
      });
    });

    $$('.kanban-col').forEach((col) => {
      col.addEventListener('dragover', (e) => {
        e.preventDefault();
        col.classList.add('drag-over');
      });
      col.addEventListener('dragleave', (e) => {
        if (!col.contains(e.relatedTarget)) col.classList.remove('drag-over');
      });
      col.addEventListener('drop', async (e) => {
        e.preventDefault();
        col.classList.remove('drag-over');
        const taskId = e.dataTransfer.getData('text/plain') || state.draggingTaskId;
        const targetStatus = col.getAttribute('data-status');
        const task = state.tasks.find((t) => t.id === taskId);
        if (!task || task.status === targetStatus) return;
        await quickUpdateTask(taskId, { status: targetStatus }, `Moved to ${STATUS_LABELS[targetStatus]}`);
      });
    });
  }

  function bindListInteractions() {
    $$('#list-view [data-action="toggle-done"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id');
        const task = state.tasks.find((t) => t.id === id);
        if (!task) return;
        const nextStatus = task.status === 'done' ? 'todo' : 'done';
        await quickUpdateTask(id, { status: nextStatus }, nextStatus === 'done' ? 'Task completed' : 'Task reopened');
      });
    });

    $$('#list-view [data-action="inline-status"]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const id = sel.getAttribute('data-id');
        await quickUpdateTask(id, { status: sel.value }, `Status set to ${STATUS_LABELS[sel.value]}`);
      });
    });

    $$('#list-view [data-action="edit"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const task = state.tasks.find((t) => t.id === btn.getAttribute('data-id'));
        if (task) openTaskModal(task);
      });
    });

    $$('#list-view [data-action="delete"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const task = state.tasks.find((t) => t.id === btn.getAttribute('data-id'));
        if (task) openDeleteModal(task);
      });
    });
  }

  async function quickUpdateTask(id, patch, successMsg) {
    try {
      markLocalMutation(id);
      await api(`/api/tasks/${id}`, { method: 'PATCH', body: patch });
      await loadTasks();
      if (successMsg) showToast(successMsg, 'success');
    } catch (err) {
      showToast(err.message, 'error');
      await loadTasks();
    }
  }

  /* Task Modal */
  function openTaskModal(task, defaultStatus = 'todo') {
    const isEdit = Boolean(task);
    $('#task-modal-title').textContent = isEdit ? 'Edit Task' : 'Create Task';
    $('#task-save-btn').textContent = isEdit ? 'Save Changes' : 'Create Task';
    $('#task-id').value = isEdit ? task.id : '';
    $('#task-title').value = isEdit ? task.title : '';
    $('#task-description').value = isEdit ? task.description || '' : '';
    $('#task-status').value = isEdit ? task.status : defaultStatus;
    $('#task-priority').value = isEdit ? task.priority : 'medium';
    $('#task-category').value = isEdit ? task.category || '' : 'General';
    $('#task-due-date').value = isEdit && task.dueDate ? task.dueDate : '';
    $('#subtask-input').value = '';
    $('#task-form-error').classList.add('hidden');
    $('#task-delete-trigger').classList.toggle('hidden', !isEdit);

    state.modalSubtasks = isEdit && Array.isArray(task.subtasks)
      ? task.subtasks.map((s) => ({ ...s }))
      : [];
    renderModalSubtasks();

    const metaInfo = $('#task-meta-info');
    if (isEdit) {
      metaInfo.classList.remove('hidden');
      metaInfo.innerHTML = `
        <span>Created: ${escapeHtml(formatTimestamp(task.createdAt))}</span>
        <span>Updated: ${escapeHtml(formatTimestamp(task.updatedAt))}</span>
        ${task.ownerName ? `<span>Owner: ${escapeHtml(task.ownerName)}</span>` : ''}
      `;
    } else {
      metaInfo.classList.add('hidden');
    }

    $('#task-modal-overlay').classList.remove('hidden');
    setTimeout(() => $('#task-title').focus(), 20);
  }

  function closeTaskModal() {
    $('#task-modal-overlay').classList.add('hidden');
  }

  function renderModalSubtasks() {
    const list = $('#subtasks-list');
    const done = state.modalSubtasks.filter((s) => s.done).length;
    $('#subtask-summary').textContent = `${done}/${state.modalSubtasks.length}`;

    if (state.modalSubtasks.length === 0) {
      list.innerHTML = `<span class="muted">No checklist items yet.</span>`;
      return;
    }

    list.innerHTML = state.modalSubtasks
      .map(
        (sub, idx) => `
        <div class="subtask-item ${sub.done ? 'done' : ''}">
          <input type="checkbox" data-sub-idx="${idx}" ${sub.done ? 'checked' : ''} />
          <span>${escapeHtml(sub.text)}</span>
          <button class="mini-btn danger" data-sub-remove="${idx}" type="button" title="Remove item">${Icons.close}</button>
        </div>`
      )
      .join('');

    list.querySelectorAll('[data-sub-idx]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const i = Number(cb.getAttribute('data-sub-idx'));
        state.modalSubtasks[i].done = cb.checked;
        renderModalSubtasks();
      });
    });

    list.querySelectorAll('[data-sub-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.getAttribute('data-sub-remove'));
        state.modalSubtasks.splice(i, 1);
        renderModalSubtasks();
      });
    });
  }

  function addModalSubtask() {
    const input = $('#subtask-input');
    const text = input.value.trim();
    if (!text) return;
    state.modalSubtasks.push({
      id: `sub_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      text,
      done: false,
    });
    input.value = '';
    renderModalSubtasks();
    input.focus();
  }

  /* Delete Modal */
  function openDeleteModal(task) {
    state.pendingDeleteId = task.id;
    $('#delete-task-name').textContent = `"${task.title}"`;
    $('#delete-modal-overlay').classList.remove('hidden');
  }

  function closeDeleteModal() {
    state.pendingDeleteId = null;
    $('#delete-modal-overlay').classList.add('hidden');
  }

  /* Mobile Sidebar */
  function openMobileSidebar() {
    $('#sidebar').classList.add('open');
    $('#sidebar-backdrop').classList.remove('hidden');
  }

  function closeMobileSidebar() {
    $('#sidebar').classList.remove('open');
    $('#sidebar-backdrop').classList.add('hidden');
  }

  /* Bind Global Events */
  function bindEvents() {
    $('#theme-toggle').addEventListener('click', toggleTheme);
    $('#auth-theme-toggle').addEventListener('click', toggleTheme);

    $('#tab-login').addEventListener('click', () => switchAuthTab('login'));
    $('#tab-register').addEventListener('click', () => switchAuthTab('register'));

    $$('.password-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = document.getElementById(btn.getAttribute('data-target'));
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.innerHTML = show ? Icons.eyeOff : Icons.eye;
      });
    });

    $('#login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      setAuthError('');
      const submit = $('#login-submit');
      submit.disabled = true;
      try {
        const data = await api('/api/auth/login', {
          method: 'POST',
          body: {
            email: $('#login-email').value.trim(),
            password: $('#login-password').value,
          },
        });
        showToast(`Welcome back, ${data.user.name}!`, 'success');
        showAppView(data.user);
      } catch (err) {
        setAuthError(err.message);
      } finally {
        submit.disabled = false;
      }
    });

    $('#register-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      setAuthError('');
      const submit = $('#register-submit');
      submit.disabled = true;
      try {
        const data = await api('/api/auth/register', {
          method: 'POST',
          body: {
            name: $('#register-name').value.trim(),
            email: $('#register-email').value.trim(),
            password: $('#register-password').value,
          },
        });
        showToast(`Account created! Welcome, ${data.user.name}.`, 'success');
        showAppView(data.user);
      } catch (err) {
        setAuthError(err.message);
      } finally {
        submit.disabled = false;
      }
    });

    async function loginDemo(email, password) {
      setAuthError('');
      try {
        const data = await api('/api/auth/login', { method: 'POST', body: { email, password } });
        showToast(`Signed in as ${data.user.name} (${data.user.role})`, 'success');
        showAppView(data.user);
      } catch (err) {
        setAuthError(err.message);
      }
    }

    $('#demo-user-btn').addEventListener('click', () => loginDemo('alex@taskflow.dev', 'DemoUser123!'));
    $('#demo-admin-btn').addEventListener('click', () => loginDemo('admin@taskflow.dev', 'AdminPass123!'));

    $('#logout-btn').addEventListener('click', async () => {
      try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
      showAuthView();
      showToast('You have been signed out.');
    });

    /* Navigation */
    $$('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => setView(btn.dataset.view));
    });
    $$('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => setView(btn.dataset.viewSwitch));
    });

    $$('.nav-filter-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-quick-filter');
        state.filters.status = key === 'all' ? '' : key;
        if (state.view === 'analytics') setView('board');
        closeMobileSidebar();
        loadTasks();
      });
    });

    $('#scope-mine').addEventListener('click', () => {
      state.scope = 'mine';
      updateScopeUI();
      loadTasks();
    });
    $('#scope-all').addEventListener('click', () => {
      state.scope = 'all';
      updateScopeUI();
      loadTasks();
    });

    $('#mobile-menu-btn').addEventListener('click', openMobileSidebar);
    $('#sidebar-close-btn').addEventListener('click', closeMobileSidebar);
    $('#sidebar-backdrop').addEventListener('click', closeMobileSidebar);

    /* Filters & Search */
    $('#search-input').addEventListener('input', (e) => {
      clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(() => {
        state.filters.search = e.target.value;
        loadTasks();
      }, 180);
    });

    $('#filter-status').addEventListener('change', (e) => {
      state.filters.status = e.target.value;
      loadTasks();
    });
    $('#filter-priority').addEventListener('change', (e) => {
      state.filters.priority = e.target.value;
      loadTasks();
    });
    $('#filter-sort').addEventListener('change', (e) => {
      state.filters.sort = e.target.value;
      loadTasks();
    });

    $('#clear-filters-btn').addEventListener('click', () => {
      state.filters.status = '';
      state.filters.priority = '';
      state.filters.search = '';
      $('#search-input').value = '';
      loadTasks();
    });

    /* Task Modal */
    $('#new-task-btn').addEventListener('click', () => openTaskModal(null));
    $('#task-modal-close').addEventListener('click', closeTaskModal);
    $('#task-modal-cancel').addEventListener('click', closeTaskModal);
    $('#task-modal-overlay').addEventListener('click', (e) => {
      if (e.target.id === 'task-modal-overlay') closeTaskModal();
    });

    $('#subtask-add-btn').addEventListener('click', addModalSubtask);
    $('#subtask-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addModalSubtask();
      }
    });

    $('#task-delete-trigger').addEventListener('click', () => {
      const id = $('#task-id').value;
      const task = state.tasks.find((t) => t.id === id);
      closeTaskModal();
      if (task) openDeleteModal(task);
    });

    $('#task-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = $('#task-form-error');
      errBox.classList.add('hidden');

      const title = $('#task-title').value.trim();
      if (!title) {
        errBox.textContent = 'Task title is required.';
        errBox.classList.remove('hidden');
        return;
      }

      const id = $('#task-id').value;
      const payload = {
        title,
        description: $('#task-description').value.trim(),
        status: $('#task-status').value,
        priority: $('#task-priority').value,
        category: $('#task-category').value.trim() || 'General',
        dueDate: $('#task-due-date').value || null,
        subtasks: state.modalSubtasks,
      };

      const saveBtn = $('#task-save-btn');
      saveBtn.disabled = true;
      try {
        if (id) {
          markLocalMutation(id);
          await api(`/api/tasks/${id}`, { method: 'PATCH', body: payload });
          showToast('Task updated', 'success');
        } else {
          const data = await api('/api/tasks', { method: 'POST', body: payload });
          markLocalMutation(data.task?.id);
          showToast('Task created', 'success');
        }
        closeTaskModal();
        await loadTasks();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      } finally {
        saveBtn.disabled = false;
      }
    });

    /* Delete Modal */
    $('#delete-modal-close').addEventListener('click', closeDeleteModal);
    $('#delete-cancel-btn').addEventListener('click', closeDeleteModal);
    $('#delete-modal-overlay').addEventListener('click', (e) => {
      if (e.target.id === 'delete-modal-overlay') closeDeleteModal();
    });
    $('#delete-confirm-btn').addEventListener('click', async () => {
      if (!state.pendingDeleteId) return;
      const id = state.pendingDeleteId;
      const btn = $('#delete-confirm-btn');
      btn.disabled = true;
      try {
        markLocalMutation(id);
        await api(`/api/tasks/${id}`, { method: 'DELETE' });
        closeDeleteModal();
        showToast('Task deleted', 'success');
        await loadTasks();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    /* Keyboard shortcuts */
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeTaskModal();
        closeDeleteModal();
        closeMobileSidebar();
        return;
      }
      if (!state.user) return;
      const tag = (e.target.tagName || '').toLowerCase();
      const inInput = tag === 'input' || tag === 'textarea' || tag === 'select';
      if (inInput) return;

      if (e.key === '/') {
        e.preventDefault();
        $('#search-input').focus();
      } else if (e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        openTaskModal(null);
      }
    });
  }

  /* Bootstrap */
  async function init() {
    initTheme();
    hydrateIcons();
    bindEvents();

    try {
      const data = await api('/api/auth/me');
      showAppView(data.user);
    } catch {
      showAuthView();
    }
  }

  init();
})();
