// webhookRelay.js
// Passes Discord webhook messages from the Kavià Café Roblox game on to Discord.
//
// Why: Roblox's live servers share internet addresses with thousands of other games,
// and Discord rate-limits those addresses (HTTP 429), so logs sent straight from the
// game get dropped. Sent through this bot, which has its own address, they arrive.
//
// Game side: in a webhook URL, replace "https://discord.com" with
//   https://staff-bot-production-3993.up.railway.app/relay/<RELAY_SECRET>
// so  https://discord.com/api/webhooks/123/abc
// becomes https://staff-bot-production-3993.up.railway.app/relay/<RELAY_SECRET>/api/webhooks/123/abc
//
// Supports:
//   POST  /relay/<secret>/api/webhooks/<id>/<token>                     send a message
//   PATCH /relay/<secret>/api/webhooks/<id>/<token>/messages/<msgId>    edit a message
//   GET   /relay/<secret>/stats                                         how the relay is doing
//
// Needs the RELAY_SECRET environment variable on Railway. Without it the relay stays off.

const RELAY_SECRET = process.env.RELAY_SECRET || '';

const MAX_QUEUE = 300;      // per webhook; past this, new messages get 503 so the game retries later
const MAX_ATTEMPTS = 5;     // per message, for network errors / 429 / Discord 5xx
const REQUEST_TIMEOUT_MS = 15000;

const ID_RE = /^\d{15,25}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{30,100}$/;

const queues = new Map(); // webhook id -> { items: [], running: false }
const stats = { startedAt: new Date().toISOString(), received: 0, forwarded: 0, retried: 0, failed: 0 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Sends one request to Discord, waiting out rate limits. Returns { status, text } or null.
async function sendToDiscord(job) {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        let res;
        try {
            res = await fetch(job.url, {
                method: job.method,
                headers: { 'Content-Type': 'application/json' },
                body: job.body,
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            });
        } catch {
            stats.retried++;
            await sleep(2000 * attempt);
            continue;
        }

        if (res.status === 429) {
            let waitSec = Number(res.headers.get('retry-after')) || 2;
            try {
                const data = await res.json();
                if (data && Number(data.retry_after)) waitSec = Number(data.retry_after);
            } catch { /* not JSON */ }
            stats.retried++;
            await sleep(Math.min(waitSec, 60) * 1000 + 250);
            continue;
        }

        if (res.status >= 500) {
            await res.arrayBuffer().catch(() => {});
            stats.retried++;
            await sleep(2000 * attempt);
            continue;
        }

        const text = await res.text().catch(() => '');
        // Respect the webhook's bucket so the next message doesn't hit a 429
        const remaining = Number(res.headers.get('x-ratelimit-remaining'));
        const resetAfter = Number(res.headers.get('x-ratelimit-reset-after'));
        return { status: res.status, text, pause: remaining === 0 && resetAfter ? resetAfter * 1000 + 100 : 0 };
    }
    return null;
}

async function runQueue(id, q) {
    q.running = true;
    try {
        while (q.items.length) {
            const job = q.items.shift();
            const result = await sendToDiscord(job);
            if (!result) {
                stats.failed++;
                console.warn(`[relay] webhook ${id}: gave up after ${MAX_ATTEMPTS} attempts`);
            } else if (result.status >= 200 && result.status < 300) {
                stats.forwarded++;
            } else {
                stats.failed++;
                // 400 = bad message, 401/404 = webhook deleted or wrong. Never logs the token.
                console.warn(`[relay] webhook ${id}: Discord said HTTP ${result.status} ${result.text.slice(0, 200)}`);
            }
            if (job.reply) job.reply(result);
            if (result && result.pause) await sleep(result.pause);
        }
    } finally {
        q.running = false;
    }
}

function enqueue(id, job) {
    let q = queues.get(id);
    if (!q) {
        q = { items: [], running: false };
        queues.set(id, q);
    }
    // Only the newest edit of a message matters, so drop older queued edits of the same one
    if (job.editKey) {
        q.items = q.items.filter((j) => j.editKey !== job.editKey || j.reply);
    }
    if (q.items.length >= MAX_QUEUE) return false;
    q.items.push(job);
    if (!q.running) runQueue(id, q).catch((err) => console.error('[relay] queue error:', err));
    return true;
}

function handle(req, res, method) {
    if (!RELAY_SECRET) return res.status(503).json({ error: 'relay is off (RELAY_SECRET not set)' });
    if (req.params.secret !== RELAY_SECRET) return res.status(401).json({ error: 'Unauthorized' });

    const { id, token, messageId } = req.params;
    if (!ID_RE.test(id) || !TOKEN_RE.test(token) || (messageId !== undefined && !ID_RE.test(messageId))) {
        return res.status(400).json({ error: 'bad webhook address' });
    }
    if (!req.body || typeof req.body !== 'object') {
        return res.status(400).json({ error: 'expected a JSON body' });
    }

    stats.received++;

    let url = `https://discord.com/api/webhooks/${id}/${token}`;
    if (messageId) url += `/messages/${messageId}`;
    const params = new URLSearchParams();
    if (req.query.thread_id && ID_RE.test(String(req.query.thread_id))) params.set('thread_id', String(req.query.thread_id));
    const wantsReply = String(req.query.wait) === 'true';
    if (wantsReply) params.set('wait', 'true');
    if ([...params].length) url += `?${params}`;

    const job = {
        url,
        method,
        body: JSON.stringify(req.body),
        editKey: method === 'PATCH' ? `${id}/${messageId}` : null,
    };

    if (wantsReply) {
        // Caller asked for Discord's reply (e.g. the new message's id), so hold the request open
        job.reply = (result) => {
            if (!result) return res.status(502).json({ error: 'Discord could not be reached' });
            res.status(result.status).type('application/json').send(result.text);
        };
        if (!enqueue(id, job)) return res.status(503).json({ error: 'relay queue full, try again shortly' });
        return;
    }

    if (!enqueue(id, job)) return res.status(503).json({ error: 'relay queue full, try again shortly' });
    return res.status(204).end();
}

module.exports = function attachWebhookRelay(app) {
    app.post('/relay/:secret/api/webhooks/:id/:token', (req, res) => handle(req, res, 'POST'));
    app.patch('/relay/:secret/api/webhooks/:id/:token/messages/:messageId', (req, res) => handle(req, res, 'PATCH'));

    app.get('/relay/:secret/stats', (req, res) => {
        if (!RELAY_SECRET || req.params.secret !== RELAY_SECRET) return res.status(401).json({ error: 'Unauthorized' });
        let queued = 0;
        for (const q of queues.values()) queued += q.items.length;
        res.json({ ...stats, queued, webhooks: queues.size });
    });

    console.log(RELAY_SECRET
        ? '✅ Webhook relay ready at /relay'
        : '⚠️ Webhook relay is off: set RELAY_SECRET to turn it on');
};
