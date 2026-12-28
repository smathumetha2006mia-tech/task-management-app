# TaskFlow — Task Management Web Application

A responsive full-stack task management web application with **user authentication & authorization**, **full CRUD operations**, **real-time WebSocket updates**, and **Kanban / List / Analytics views**.

Built with **zero external npm dependencies** using pure Node.js (`http`, `crypto`, `fs`, RFC 6455 WebSockets) and clean vanilla HTML/CSS/JS—so it runs immediately with no package installation required.

---

## Key Features

- **User Authentication & Authorization**
  - Registration, sign-in, and sign-out with salted `scrypt` password hashing and `timingSafeEqual` verification.
  - HMAC-SHA256 signed JWT tokens delivered via `HttpOnly; SameSite=Lax` cookies (and `Authorization: Bearer` header support).
  - Role-based & ownership authorization (`user` vs `admin`): standard users can only read, update, and delete their own tasks; admins can toggle between **My Tasks** and **All Team** tasks.
- **Full CRUD Operations for Tasks**
  - Create, read, update, and delete tasks with title, description, status (`todo`, `in_progress`, `review`, `done`), priority (`low`, `medium`, `high`, `urgent`), category tag, due date, and checklist subtasks.
  - Drag-and-drop cards across Kanban columns, inline status dropdown & one-click complete in List View, live search, filters, and sorting.
  - Atomic JSON persistence stored locally at `data/db.json`.
- **Real-Time Updates (WebSockets)**
  - Authenticated RFC 6455 WebSocket server on `/ws`.
  - Live `task:created`, `task:updated`, `task:deleted`, and `presence:update` events pushed only to authorized clients (task owner and admins).
  - Automatic exponential-backoff reconnect and live connection status badge in the topbar.
- **Responsive Design (Web & Mobile)**
  - Adaptive desktop sidebar and mobile slide-over drawer.
  - Horizontally snap-scrolling Kanban board and card-style responsive List View on smaller screens.
  - Light & dark theme toggle with keyboard shortcuts (`N` for new task, `/` for search, `Esc` to close modals).

---

## Quick Start

```bash
# Requires Node.js 18+
node server.js
```

Then open **http://localhost:3000** in your browser.

> **PowerShell tip:** If `npm start` is blocked by execution policy on Windows, run `node server.js` or `npm.cmd start`.

### Demo Accounts

| Role | Email | Password |
| :--- | :--- | :--- |
| Standard User | `alex@taskflow.dev` | `DemoUser123!` |
| Administrator | `admin@taskflow.dev` | `AdminPass123!` |

You can also click **Try User Demo** or **Try Admin Demo** directly on the sign-in screen, or register a brand-new account.

---

## Run Automated Tests

```bash
node tests/smoke-test.js
```

Verifies health check, static serving, registration/login, duplicate/invalid auth checks, cross-user 403 authorization boundaries, admin team scope, full CRUD lifecycle, and real-time WebSocket event delivery & isolation.

---

## Project Structure

```text
task-management-app/
├── server.js            # HTTP server, static file serving, WebSocket upgrade wiring
├── package.json         # Project metadata & scripts
├── .env.example         # Optional environment variables
├── .gitignore           # Excludes secrets & runtime data
├── lib/
│   ├── config.js        # Env & persistent JWT secret configuration
│   ├── auth.js          # scrypt password hashing, HMAC JWT signing, cookies
│   ├── store.js         # Atomic JSON data store with initial demo seed
│   ├── router.js        # REST API routes with validation & RBAC checks
│   └── ws.js            # Pure Node RFC 6455 WebSocket hub with auth & fan-out
├── public/
│   ├── index.html       # Responsive SPA shell (Auth + Workspace + Modals)
│   ├── styles.css       # Design tokens, light/dark themes, responsive layout
│   ├── app.js           # State, API client, WebSocket live sync, drag & drop
│   └── icons.js         # Inline SVG icon helpers
└── tests/
    └── smoke-test.js    # End-to-end verification suite
```

---

## API Overview

| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Server health status |
| `POST` | `/api/auth/register` | Public | Register a new standard user |
| `POST` | `/api/auth/login` | Public | Authenticate and receive session cookie/token |
| `POST` | `/api/auth/logout` | Public | Clear authentication cookie |
| `GET` | `/api/auth/me` | Auth | Get current authenticated user |
| `GET` | `/api/tasks` | Auth | List tasks (`?scope=all` for admins, `status`, `priority`, `search`, `sort`) |
| `GET` | `/api/tasks/stats` | Auth | Get task KPI statistics |
| `POST` | `/api/tasks` | Auth | Create a new task |
| `GET` | `/api/tasks/:id` | Owner/Admin | Read single task |
| `PATCH` | `/api/tasks/:id` | Owner/Admin | Update task fields |
| `DELETE` | `/api/tasks/:id` | Owner/Admin | Delete a task |
| `GET` | `/api/users` | Admin | List workspace users |
| `WS` | `/ws` | Auth | Real-time task & presence events |
