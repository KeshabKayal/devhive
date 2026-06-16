"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
// ──────────────────────────────────────────────
// App setup
// ──────────────────────────────────────────────
const app = (0, express_1.default)();
const PORT = process.env.PORT ?? 3001;
app.use((0, cors_1.default)());
app.use(express_1.default.json({ limit: '1mb' }));
// ──────────────────────────────────────────────
// Structured logger (keeps logs parseable)
// ──────────────────────────────────────────────
function log(level, msg, meta) {
    const entry = { ts: new Date().toISOString(), level, msg, ...meta };
    // eslint-disable-next-line no-console
    console[level === 'error' ? 'error' : 'log'](JSON.stringify(entry));
}
// ──────────────────────────────────────────────
// Webhook event → job type mapping
// ──────────────────────────────────────────────
function resolveJobType(payload) {
    const { action, issue, pull_request } = payload;
    // Issue assigned → Auto-PR Engineer
    if (issue && (action === 'assigned' || action === 'opened')) {
        return 'auto-pr';
    }
    // PR opened or updated → AI Code Reviewer
    if (pull_request && !pull_request.merged && (action === 'opened' || action === 'synchronize')) {
        return 'code-review';
    }
    // PR merged → Auto-Documenter
    if (pull_request && action === 'closed' && pull_request.merged) {
        return 'auto-document';
    }
    return null;
}
// ──────────────────────────────────────────────
// Routes
// ──────────────────────────────────────────────
/** Health check */
app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', uptime: process.uptime() });
});
/** GitHub webhook intake */
app.post('/api/webhooks/github', (req, res) => {
    const payload = req.body;
    // Validate minimal shape
    if (!payload?.action || !payload?.repository?.full_name) {
        log('warn', 'Malformed webhook payload received');
        res.status(400).json({ error: 'Invalid payload' });
        return;
    }
    // Instantly acknowledge — never block on agent work
    res.status(200).json({ received: true });
    // Route to job type
    const jobType = resolveJobType(payload);
    if (!jobType) {
        log('info', 'Webhook event ignored (no matching job type)', { action: payload.action });
        return;
    }
    log('info', 'Enqueueing job', { jobType, repo: payload.repository.full_name });
    // TODO: push into real task queue (BullMQ or in-memory)
});
// ──────────────────────────────────────────────
// Global error handler
// ──────────────────────────────────────────────
app.use((err, _req, res, _next) => {
    log('error', 'Unhandled server error', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Internal server error' });
});
// ──────────────────────────────────────────────
// Server start + graceful shutdown
// ──────────────────────────────────────────────
const server = app.listen(PORT, () => {
    log('info', `Backend server listening on port ${PORT}`);
});
function shutdown(signal) {
    log('info', `Received ${signal}, shutting down gracefully…`);
    server.close(() => process.exit(0));
    // Force-kill after 5 s if connections linger
    setTimeout(() => process.exit(1), 5000);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
//# sourceMappingURL=index.js.map