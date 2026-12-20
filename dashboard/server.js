// ─────────────────────────────────────────────────────────────────────────────
//  Kavià Staff Dashboard — the website for the staff bot.
//  Same look and engine as the alliance bot's dashboard. It is mounted on the staff bot's
//  existing Express server (server.js) and never touches the game routes (/interview,
//  /training, /api/sessions, /relay, …): its own data lives under /dapi/.
//
//  Railway variables (staff bot service):
//    DISCORD_CLIENT_SECRET  (required) — Developer Portal → the staff bot → OAuth2 → Client Secret
//    DASHBOARD_URL          (optional) — defaults to Railway's public domain
//    SESSION_SECRET         (optional) — keeps logins valid across restarts
//
//  Who gets in:
//    • Leadership: main-server bot perms role, or the Ownership / Presidential Team / SHR department
//      → everything (all applications, staff records, every command)
//    • Department members (PR, MR, HR, Media, Development, Human Resources)
//      → Overview, their own department's applications, and commands
//  Every action (review buttons, commands) runs through the staff bot's own handlers via bridge.js,
//  so it does exactly what the Discord buttons and commands do, as the logged-in person.
// ─────────────────────────────────────────────────────────────────────────────
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PermissionsBitField, EmbedBuilder } = require('discord.js');
const mongoose = require('mongoose');
const bridge = require('./bridge');
const db = require('../db');
const { DEPARTMENTS, MAIN_GUILD_ID, MAIN_REQUIRED_ROLE_ID } = require('../commands/departments');

const API = '/dapi/';
const USAGE_CHANNEL_ID = '1584323450825343066';    // website viewing log: ONE message, edited (no pings)
const VISIT_GAP_MS = 30 * 60 * 1000;               // a new visit counts after 30 minutes away

// Website visits (own collection, survives restarts)
const StaffDashUser = mongoose.models.StaffDashUser || mongoose.model('StaffDashUser', new mongoose.Schema({
    userId:     { type: String, required: true, unique: true },
    leadership: { type: Boolean, default: false },
    depts:      { type: [String], default: [] },
    visits:     { type: Number, default: 0 },
    firstAt:    { type: Date, default: Date.now },
    lastAt:     { type: Date, default: Date.now }
}));
const StaffDashConfig = mongoose.models.StaffDashConfig || mongoose.model('StaffDashConfig', new mongoose.Schema({
    key:   { type: String, required: true, unique: true },
    value: { type: String, default: null }
}));
const SESSION_DAYS = 7;
const LEAD_DEPTS = ['Ownership', 'Presidential Team', 'SHR'];
const WAITING = ['pending', 'ticket_sent', 'ticket_opened'];

// Which departments review a form — from its department and name (first match wins for the category)
const DEPT_RULES = [
    [/vice\s*presiden|presiden|\bvp\b/, ['Presidential Team']],
    [/owner/, ['Ownership']],
    [/\bshr\b|senior high/, ['SHR']],
    [/\bpr\b|public relations|alliance/, ['PR Member']],
    [/\bmr\b|middle rank/, ['MR Member']],
    [/\bhr\b|high rank|human resources/, ['HR Member', 'Human Resources']],
    [/media|design|graphic/, ['Media Team']],
    [/\bdev|develop|tester|builder|scripter/, ['Development Member', 'Development Tester']],
];

// Application categories shown on the Applications screen
const CATEGORIES = [
    { key: 'presidential', label: 'Presidential & VP', icon: '👑', depts: ['Presidential Team', 'Ownership'] },
    { key: 'shr', label: 'SHR', icon: '🎖️', depts: ['SHR'] },
    { key: 'hr', label: 'HR', icon: '🧑‍💼', depts: ['HR Member', 'Human Resources'] },
    { key: 'mr', label: 'MR', icon: '🛡️', depts: ['MR Member'] },
    { key: 'pr', label: 'PR', icon: '🤝', depts: ['PR Member'] },
    { key: 'media', label: 'Media', icon: '🎨', depts: ['Media Team'] },
    { key: 'dev', label: 'Development', icon: '💻', depts: ['Development Member', 'Development Tester'] },
    { key: 'other', label: 'Other', icon: '📋', depts: [] }
];
function formCategory(form) {
    const d = formDepts(form)[0];
    return (d && CATEGORIES.find(c => c.depts.includes(d))) || CATEGORIES[CATEGORIES.length - 1];
}
function formDepts(form) {
    const text = `${form?.department || ''} ${form?.name || form?.formName || ''}`.toLowerCase();
    const exact = Object.keys(DEPARTMENTS).filter(k => k.toLowerCase() === String(form?.department || '').toLowerCase());
    if (exact.length) return exact;
    const out = new Set();
    for (const [re, depts] of DEPT_RULES) if (re.test(text)) depts.forEach(d => out.add(d));
    return [...out];
}

module.exports = function mountDashboard(app, client) {
    const port = Number(process.env.PORT) || 3000;
    const BASE_URL = (process.env.DASHBOARD_URL ||
        (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${port}`)).replace(/\/+$/, '');
    const SECURE = BASE_URL.startsWith('https://');
    const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET || '';
    const SECRET = process.env.SESSION_SECRET ||
        crypto.createHash('sha256').update(`kavia-staff-dashboard:${process.env.TOKEN || crypto.randomBytes(32).toString('hex')}`).digest('hex');
    const REDIRECT_URI = `${BASE_URL}/callback`;
    const clientId = () => process.env.DISCORD_CLIENT_ID || client.application?.id || client.user?.id;
    const PAGE = fs.readFileSync(path.join(__dirname, 'index.html'));
    // Logo: dashboard/logo.png (keeps transparency) or logo.jpg — falls back to the main server's icon
    const LOGO_FILE = ['logo.png', 'logo.jpg'].map(f => path.join(__dirname, f)).find(f => fs.existsSync(f));
    const LOGO = LOGO_FILE ? fs.readFileSync(LOGO_FILE) : null;
    const LOGO_PATH = LOGO_FILE ? '/' + path.basename(LOGO_FILE) : null;
    const LOGO_TYPE = LOGO_FILE?.endsWith('.png') ? 'image/png' : 'image/jpeg';

    // ── Sessions: signed cookie { uid, exp } ──
    const sign = data => crypto.createHmac('sha256', SECRET).update(data).digest('base64url');
    const makeSession = uid => { const d = Buffer.from(JSON.stringify({ uid, exp: Date.now() + SESSION_DAYS * 86400000 })).toString('base64url'); return `${d}.${sign(d)}`; };
    function readSession(value) {
        if (!value || !value.includes('.')) return null;
        const [d, sig] = value.split('.');
        const good = sign(d);
        if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
        try { const s = JSON.parse(Buffer.from(d, 'base64url').toString()); return s.exp > Date.now() ? s : null; } catch { return null; }
    }
    const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
    const cookie = (name, value, maxAge) => `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${SECURE ? '; Secure' : ''}`;

    // ── Who is this? Departments + leadership, re-checked every minute ──
    const accessCache = new Map();
    async function getAccess(uid) {
        const hit = accessCache.get(uid);
        if (hit && hit.at > Date.now() - 60000) return hit.access;
        const members = new Map();   // guildId → member (each server fetched once)
        const memberIn = async gid => {
            if (!members.has(gid)) members.set(gid, await client.guilds.cache.get(gid)?.members.fetch(uid).catch(() => null) || null);
            return members.get(gid);
        };
        const main = await memberIn(MAIN_GUILD_ID);
        const depts = [];
        for (const [name, d] of Object.entries(DEPARTMENTS)) {
            const m = await memberIn(d.serverId);
            if (m?.roles.cache.has(d.roleId)) depts.push(name);
        }
        const leadership = !!main?.roles.cache.has(MAIN_REQUIRED_ROLE_ID) || depts.some(d => LEAD_DEPTS.includes(d));
        let access = null;
        if (leadership || depts.length) {
            const who = main || [...members.values()].find(Boolean);
            access = {
                id: uid, name: who.displayName, tag: who.user.tag, avatar: who.displayAvatarURL({ size: 64 }),
                staff: true, rep: false, leadership, depts
            };
        }
        accessCache.set(uid, { at: Date.now(), access });
        return access;
    }
    const canReview = (me, form) => me.leadership || formDepts(form).some(d => me.depts.includes(d));

    // ── Names / avatars (cached 10 min) ──
    const userCache = new Map();
    async function resolveUsers(ids) {
        const out = {};
        const main = client.guilds.cache.get(MAIN_GUILD_ID);
        await Promise.all([...new Set(ids.filter(id => /^\d{15,22}$/.test(String(id))))].map(async id => {
            const hit = userCache.get(id);
            if (hit && hit.at > Date.now() - 600000) return (out[id] = hit.u);
            const m = main?.members.cache.get(id);
            const user = m?.user || client.users.cache.get(id) || await client.users.fetch(id).catch(() => null);
            const u = user ? { name: m?.displayName || user.globalName || user.username, tag: user.tag, avatar: user.displayAvatarURL({ size: 64 }), inHub: !!m }
                           : { name: `Unknown (${id})`, tag: null, avatar: null, inHub: false };
            userCache.set(id, { at: Date.now(), u });
            out[id] = u;
        }));
        return out;
    }
    const mentionIds = str => [...String(str || '').matchAll(/<@!?(\d+)>/g)].map(m => m[1]);
    async function decorate(view) {
        const text = JSON.stringify(view);
        const roles = {}, channels = {};
        for (const [, id] of text.matchAll(/<@&(\d+)>/g)) {
            const r = client.guilds.cache.map(g => g.roles.cache.get(id)).find(Boolean);
            roles[id] = r ? { name: r.name, color: r.hexColor } : { name: 'role' };
        }
        for (const [, id] of text.matchAll(/<#(\d+)>/g)) channels[id] = client.channels.cache.get(id)?.name || 'channel';
        return { ...view, users: await resolveUsers(mentionIds(text)), roles, channels };
    }
    const messageView = m => ({ channelId: m.channelId, messageId: m.id, content: m.content, embeds: m.embeds.map(e => e.toJSON()), components: m.components.map(r => r.toJSON()), at: m.createdTimestamp });

    // ── HTTP helpers (work with Express's req/res) ──
    function send(res, status, body, headers = {}) {
        const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
        res.writeHead(status, {
            'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8',
            'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
            'Content-Security-Policy': "default-src 'self'; img-src 'self' https://cdn.discordapp.com https://media.discordapp.net https://tr.rbxcdn.com data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
            ...headers
        });
        res.end(isJson ? JSON.stringify(body) : body);
    }
    const fail = (res, status, error) => send(res, status, { error });
    const redirect = (res, to, headers = {}) => { res.writeHead(302, { Location: to, ...headers }); res.end(); };
    function readBody(req, limit = 20000) {
        if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);   // already read by express.json()
        return new Promise(resolve => {
            let data = '';
            req.on('data', c => { data += c; if (data.length > limit) req.destroy(); });
            req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
        });
    }

    // ─────────────────────────── Data ───────────────────────────
    const { AppForm, AppSubmission, StaffRecord, LOA, Session, Payment, Resignation, Ticket } = db;

    async function reviewableForms(me) {
        const forms = await AppForm.find({}).lean();
        return forms.filter(f => canReview(me, f));
    }
    function slimSub(s) {
        return {
            id: String(s._id), number: s.number || null, formId: s.formId, formName: s.formName, userId: s.userId, userTag: s.userTag,
            status: s.status, isResubmit: !!s.isResubmit, submittedAt: s.submittedAt,
            roblox: s.roblox ? { id: s.roblox.id, username: s.roblox.username, inGroup: s.roblox.inGroup, rank: s.roblox.rank } : null,
            claimedBy: s.claimedBy || null, aiLevel: s.aiCheck?.level || null, likelyBy: s.likelyBy || null, likelyAt: s.likelyAt || null, likelyReason: s.likelyReason || null,
            denyBy: s.denyBy || null, denyAt: s.denyAt || null, denyReason: s.denyReason || null, votesUp: (s.votesUp || []).length, votesDown: (s.votesDown || []).length,
            passedBy: s.passedBy || null, passedAt: s.passedAt || null, declinedBy: s.declinedBy || null, declinedAt: s.declinedAt || null,
            declineReason: s.declineReason || null, waitingGroupJoin: !!s.waitingGroupJoin, offer: s.offer ? { formName: s.offer.formName, status: s.offer.status } : null,
            ticketChannelId: s.ticketChannelId || null
        };
    }

    async function apiOverview(me) {
        const forms = await reviewableForms(me);
        const formIds = forms.map(f => String(f._id));
        const week = new Date(Date.now() + 7 * 86400000);
        const [waiting, recent, loas, sessions, tickets] = await Promise.all([
            AppSubmission.countDocuments({ formId: { $in: formIds }, status: { $in: WAITING } }),
            AppSubmission.find({ formId: { $in: formIds } }).sort({ submittedAt: -1 }).limit(6).lean(),
            me.leadership ? LOA.countDocuments({ status: { $in: ['approved', 'extended'] } })
                          : LOA.countDocuments({ status: { $in: ['approved', 'extended'] }, department: { $in: me.depts } }),
            Session.countDocuments({ sessionFireAt: { $gte: new Date(), $lte: week } }),
            me.leadership ? Ticket.countDocuments({ status: { $in: ['open', 'claimed'] } }) : Promise.resolve(null)
        ]);
        const openForms = forms.filter(f => f.open).length;
        return {
            counts: { waiting, openForms, loas, sessions, tickets },
            recent: recent.map(slimSub),
            users: await resolveUsers(recent.flatMap(s => [s.userId, s.claimedBy, s.likelyBy, s.denyBy, s.passedBy, s.declinedBy]).filter(Boolean))
        };
    }

    async function apiApplications(me) {
        const forms = await reviewableForms(me);
        const formIds = forms.map(f => String(f._id));
        const subs = await AppSubmission.find({ formId: { $in: formIds } }).sort({ submittedAt: -1 }).limit(400).lean();
        return {
            forms: forms.map(f => ({ id: String(f._id), name: f.name, department: f.department, open: !!f.open, depts: formDepts(f), category: formCategory(f).key, hiringGoal: f.hiringGoal || null })),
            categories: CATEGORIES.map(({ key, label, icon }) => ({ key, label, icon })),
            submissions: subs.map(slimSub),
            users: await resolveUsers(subs.flatMap(s => [s.userId, s.claimedBy, s.likelyBy, s.denyBy, s.passedBy, s.declinedBy]).filter(Boolean))
        };
    }

    // The log post message that carries the review buttons (long applications span several messages)
    async function logPostOf(sub) {
        if (!sub.logChannelId) return null;
        const ch = await client.channels.fetch(sub.logChannelId).catch(() => null);
        if (!ch) return null;
        const ids = [...new Set([...(sub.logMessageIds || []), sub.logMessageId].filter(Boolean))];
        let withButtons = null;
        for (const id of ids.reverse()) {
            const m = await ch.messages.fetch(id).catch(() => null);
            if (m?.components?.length) { withButtons = m; break; }
        }
        return withButtons;
    }

    async function apiApplication(me, id) {
        const sub = await AppSubmission.findById(id).lean().catch(() => null);
        if (!sub) return { status: 404, error: 'Application not found.' };
        const form = await AppForm.findById(sub.formId).lean().catch(() => null);
        if (!canReview(me, form || { name: sub.formName })) return { status: 403, error: 'This application is for another department.' };
        const qs = (form?.questions || []).map(q => (typeof q === 'string' ? q : (q?.text || '')).replace(/^\[[^\]]*\]\s*/, ''));
        const post = await logPostOf(sub);
        // 🤖 AI check — saved at submit; older apps get checked now (no typing-speed data for those)
        let ai = sub.aiCheck || null;
        if (!ai && client.aiCheckApp) {
            ai = await client.aiCheckApp(sub).catch(() => null);
            if (ai) AppSubmission.updateOne({ _id: sub._id }, { aiCheck: ai }).catch(() => {});
        }
        const ids = [...mentionIds(JSON.stringify(ai?.perQ || [])), sub.userId, sub.claimedBy, sub.likelyBy, sub.denyBy, sub.passedBy, sub.declinedBy, ...(sub.votesUp || []), ...(sub.votesDown || [])].filter(Boolean);
        return {
            sub: { ...slimSub(sub), votersUp: sub.votesUp || [], votersDown: sub.votesDown || [] },
            form: form ? { id: String(form._id), name: form.name, department: form.department } : null,
            answers: (sub.answers || []).map((a, i) => ({ q: qs[i] || `Question ${i + 1}`, a, ai: ai?.perQ?.[i] || null })),
            ai: ai ? { level: ai.level, score: ai.score, timed: !!ai.timed, flagged: (ai.perQ || []).filter(p => p.flags?.length).length } : null,
            post: post ? await decorate(messageView(post)) : null,
            users: await resolveUsers(ids)
        };
    }

    // Only the log post of an application this person may review can be opened / pressed
    async function reviewMessage(me, channelId, messageId) {
        if (!/^\d+$/.test(String(channelId)) || !/^\d+$/.test(String(messageId))) return { status: 400, error: 'Bad message' };
        const sub = await AppSubmission.findOne({ logChannelId: channelId, $or: [{ logMessageIds: messageId }, { logMessageId: messageId }] }).lean();
        if (!sub) return { status: 403, error: 'That message can\'t be opened here.' };
        const form = await AppForm.findById(sub.formId).lean().catch(() => null);
        if (!canReview(me, form || { name: sub.formName })) return { status: 403, error: 'This application is for another department.' };
        const ch = await client.channels.fetch(channelId).catch(() => null);
        const message = ch ? await ch.messages.fetch(messageId).catch(() => null) : null;
        if (!message || message.author.id !== client.user.id) return { status: 404, error: 'The log post was deleted.' };
        return { message };
    }

    async function apiStaffBot() {
        const [staff, loas, sessions, payments, resignations] = await Promise.all([
            StaffRecord.find({}).lean(),
            LOA.find({}).sort({ createdAt: -1 }).limit(150).lean(),
            Session.find({}).sort({ createdAt: -1 }).limit(200).lean(),
            Payment.find({}).sort({ createdAt: -1 }).limit(150).lean(),
            Resignation.find({}).sort({ createdAt: -1 }).limit(150).lean()
        ]);
        const strip = a => (a || []).map(p => ({ reason: p.reason, date: p.date, department: p.department, oldRank: p.oldRank, newRank: p.newRank, addedBy: p.addedBy?.username || p.addedBy?.id || null, removed: p.removed || false, removedReason: p.removedReason || null }));
        const staffOut = staff.map(s => ({
            id: String(s._id), rank: s.rank,
            warnings: strip(s.warnings), strikes: strip(s.strikes), terminations: strip(s.terminations), demotions: strip(s.demotions), blacklists: strip(s.blacklists),
            notes: (s.notes || []).map(n => ({ note: n.note, date: n.date, department: n.department, addedBy: n.addedBy?.username || null }))
        })).filter(s => s.warnings.length + s.strikes.length + s.terminations.length + s.demotions.length + s.blacklists.length + s.notes.length > 0 || s.rank);
        const ids = [...staffOut.map(s => s.id), ...loas.map(l => l.userId), ...sessions.flatMap(s => [s.hostId, s.coHostId]), ...payments.flatMap(p => [p.targetId, p.offeredBy, p.paidBy]), ...resignations.map(r => r.userId)].filter(Boolean);
        return {
            staff: staffOut,
            loas: loas.map(l => ({ userId: l.userId, username: l.username, department: l.department, reason: l.reason, timeGone: l.timeGone, returnDate: l.returnDate, status: l.status, createdAt: l.createdAt, returnedAt: l.returnedAt })),
            sessions: sessions.map(s => ({ hostId: s.hostId, coHostId: s.coHostId, shiftType: s.shiftType, time: s.time, scheduledDay: s.scheduledDay, weekStart: s.weekStart, status: s.status, sessionFireAt: s.sessionFireAt, createdAt: s.createdAt })),
            payments: payments.map(p => ({ targetId: p.targetId, targetTag: p.targetTag, offeredBy: p.offeredBy, offeredByTag: p.offeredByTag, amount: p.amount, currency: p.currency, description: p.description, department: p.department, status: p.status, paid: p.paid, paidAt: p.paidAt, robloxUsername: p.robloxUsername, createdAt: p.createdAt })),
            resignations: resignations.map(r => ({ userId: r.userId, userTag: r.userTag, department: r.department, reason: r.reason, lastDay: r.lastDay, resignedByTag: r.resignedByTag, createdAt: r.createdAt })),
            users: await resolveUsers(ids)
        };
    }

    // ── Commands: servers this person can act in, and Discord's own command restrictions ──
    async function myGuilds(me) {
        const out = [];
        for (const g of client.guilds.cache.values()) {
            const m = await g.members.fetch(me.id).catch(() => null);
            if (m) out.push({ id: g.id, name: g.name, main: g.id === MAIN_GUILD_ID });
        }
        return out.sort((a, b) => (b.main - a.main) || a.name.localeCompare(b.name));
    }
    async function memberIn(me, guildId) {
        const g = client.guilds.cache.get(guildId || MAIN_GUILD_ID);
        return g ? g.members.fetch(me.id).catch(() => null) : null;
    }
    function allowedByDiscord(member, data) {
        const bits = data.default_member_permissions;
        if (bits == null) return true;
        return member.permissions.has(PermissionsBitField.Flags.Administrator) || (BigInt(bits) !== 0n && member.permissions.has(BigInt(bits)));
    }
    const chatCommands = () => [...client.commands.values()].filter(c => c.data).map(c => ({ c, d: bridge.toJSON(c.data) })).filter(x => (x.d.type ?? 1) === 1);

    // ─────────────────────────── Viewing log ───────────────────────────
    // ONE message in the log channel, edited as people use the site (edits don't notify anyone).
    const visitLocks = new Set();
    async function recordVisit(me) {
        if (visitLocks.has(me.id)) return;
        visitLocks.add(me.id);
        try {
            const now = new Date();
            let doc = await StaffDashUser.findOne({ userId: me.id });
            const isNewVisit = !doc || now - doc.lastAt >= VISIT_GAP_MS;
            if (!doc) doc = new StaffDashUser({ userId: me.id, firstAt: now });
            doc.lastAt = now;
            doc.leadership = !!me.leadership;
            doc.depts = me.depts || [];
            if (isNewVisit) doc.visits += 1;
            await doc.save();
            if (isNewVisit) scheduleUsage(15000);
        } finally { visitLocks.delete(me.id); }
    }
    let usageTimer = null;
    function scheduleUsage(delay = 15000) {
        if (usageTimer) return;
        usageTimer = setTimeout(() => { usageTimer = null; updateUsage().catch(err => console.error('[staff dashboard usage] Update failed:', err.message)); }, delay);
    }
    // Everyone who can use the site: department role holders + main-server leadership role
    let membersLoadedAt = 0;
    async function loadMembers() {           // fill the member cache (at most every 30 min) so role lists are complete
        if (Date.now() - membersLoadedAt < 30 * 60 * 1000) return;
        membersLoadedAt = Date.now();
        const ids = new Set([MAIN_GUILD_ID, ...Object.values(DEPARTMENTS).map(d => d.serverId)]);
        for (const id of ids) await client.guilds.cache.get(id)?.members.fetch().catch(() => {});
    }
    function eligibleStaff() {
        const people = new Map();   // id → { lead }
        const add = (m, lead) => { if (m.user.bot) return; const cur = people.get(m.id); people.set(m.id, { lead: !!(cur?.lead || lead) }); };
        for (const [name, d] of Object.entries(DEPARTMENTS)) {
            const role = client.guilds.cache.get(d.serverId)?.roles.cache.get(d.roleId);
            role?.members.forEach(m => add(m, LEAD_DEPTS.includes(name)));
        }
        client.guilds.cache.get(MAIN_GUILD_ID)?.roles.cache.get(MAIN_REQUIRED_ROLE_ID)?.members.forEach(m => add(m, true));
        return people;
    }
    async function updateUsage() {
        const ch = await client.channels.fetch(USAGE_CHANNEL_ID).catch(() => null);
        if (!ch) return console.error('[staff dashboard usage] Log channel not found:', USAGE_CHANNEL_ID);
        await loadMembers();
        const docs = await StaffDashUser.find({}).lean();
        const used = new Set(docs.map(d => d.userId));
        const people = eligibleStaff();
        const all = [...people.keys()], leaders = all.filter(id => people.get(id).lead);
        const count = ids => ids.filter(id => used.has(id)).length;
        const notYet = all.filter(id => !used.has(id));
        const week = Date.now() - 7 * 86400000;
        const fit = (items, max) => {
            const out = [];
            for (const it of items) { if ((out.join(' ') + ' ' + it).length > max) break; out.push(it); }
            return out.length < items.length ? `${out.join(' ')} …and ${items.length - out.length} more` : out.join(' ');
        };
        const summary = new EmbedBuilder()
            .setTitle('📊 Staff Website Usage')
            .setDescription(`Who's using the staff website — this message updates by itself.\n🔗 ${BASE_URL}`)
            .addFields(
                { name: '👑 Leadership', value: `**${count(leaders)}** / ${leaders.length} have used it`, inline: true },
                { name: '🛠️ All staff', value: `**${count(all)}** / ${all.length} have used it`, inline: true },
                { name: '📅 Active this week', value: `**${docs.filter(d => new Date(d.lastAt) >= week).length}** people`, inline: true },
                { name: '🔁 Total visits', value: `**${docs.reduce((n, d) => n + (d.visits || 0), 0)}**`, inline: true },
                { name: `⏳ Haven't logged in yet (${notYet.length})`, value: fit(notYet.map(id => `<@${id}>`), 1000) || 'Everyone has logged in 🎉', inline: false }
            )
            .setColor(0xD16BE0);
        const lines = docs.sort((x, y) => new Date(y.lastAt) - new Date(x.lastAt)).map(d =>
            `${d.leadership ? '👑' : '🛠️'} <@${d.userId}> · **${d.visits}** visit${d.visits === 1 ? '' : 's'}${d.leadership || !d.depts?.length ? '' : ` · ${d.depts.join(', ')}`} · <t:${Math.floor(new Date(d.lastAt).getTime() / 1000)}:R>`);
        const embeds = [summary];
        let budget = 6000 - 900, chunk = [], shown = 0;
        const flush = () => {
            if (!chunk.length) return;
            embeds.push(new EmbedBuilder().setTitle(embeds.length === 1 ? `🧑‍💻 Who's used it (${lines.length})` : '\u200b').setDescription(chunk.join('\n')).setColor(0x9B59B6));
            chunk = [];
        };
        for (const line of lines) {
            if (budget - line.length < 120 || embeds.length >= 9) break;
            if ((chunk.join('\n') + '\n' + line).length > 3900) flush();
            chunk.push(line); shown++; budget -= line.length + 1;
        }
        if (shown < lines.length) chunk.push(`…and ${lines.length - shown} more`);
        flush();
        if (!lines.length) embeds.push(new EmbedBuilder().setTitle("🧑‍💻 Who's used it").setDescription('Nobody yet').setColor(0x9B59B6));
        embeds[embeds.length - 1].setFooter({ text: 'Kavià Staff Website • 👑 Leadership · 🛠️ Staff' }).setTimestamp();

        const saved = await StaffDashConfig.findOne({ key: 'usage_message' }).lean().catch(() => null);
        const msg = saved?.value ? await ch.messages.fetch(saved.value).catch(() => null) : null;
        if (msg) await msg.edit({ embeds }).catch(err => console.error('[staff dashboard usage] Edit failed:', err.message));
        else {
            const sent = await ch.send({ embeds, allowedMentions: { parse: [] } }).catch(err => console.error('[staff dashboard usage] Post failed:', err.message));
            if (sent) await StaffDashConfig.updateOne({ key: 'usage_message' }, { value: sent.id }, { upsert: true }).catch(() => {});
        }
    }
    setTimeout(() => scheduleUsage(0), 2 * 60 * 1000).unref?.();
    setInterval(() => scheduleUsage(0), 6 * 60 * 60 * 1000).unref?.();

    // ─────────────────────────── Router ───────────────────────────
    const isDashPath = p => p === '/' || p === '/login' || p === '/callback' || p === '/logout' || p === '/brand' || p === '/logo.png' || p === '/logo.jpg' || p.startsWith(API);

    async function handle(req, res) {
        const url = new URL(req.url, BASE_URL);
        const p = url.pathname;

        if (LOGO && p === LOGO_PATH) { res.writeHead(200, { 'Content-Type': LOGO_TYPE, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' }); return res.end(LOGO); }
        if (p === '/brand') {
            const g = client.guilds.cache.get(MAIN_GUILD_ID);
            return send(res, 200, { name: g?.name || 'Kavià Café', icon: LOGO_PATH || g?.iconURL({ size: 256 }) || null, banner: g?.bannerURL({ size: 1024 }) || null, site: 'staff' }, { 'Cache-Control': 'public, max-age=300' });
        }
        if (p === '/login') {
            if (!CLIENT_SECRET) return send(res, 500, `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;background:#16131c;color:#eee;padding:24px;max-width:640px;margin:auto;line-height:1.5"><h2>☕ Staff dashboard isn't set up yet</h2><p>Add <b>DISCORD_CLIENT_SECRET</b> to the staff bot's Railway variables, and add this redirect in the Discord Developer Portal → OAuth2 → Redirects:</p><pre style="background:#000;padding:12px;border-radius:8px;white-space:pre-wrap">${REDIRECT_URI}</pre></body>`);
            const state = crypto.randomBytes(16).toString('hex');
            const q = new URLSearchParams({ client_id: clientId(), redirect_uri: REDIRECT_URI, response_type: 'code', scope: 'identify', state, prompt: 'none' });
            return redirect(res, `https://discord.com/oauth2/authorize?${q}`, { 'Set-Cookie': cookie('kd_state', state, 600) });
        }
        if (p === '/callback') {
            const code = url.searchParams.get('code'), state = url.searchParams.get('state');
            if (!code || !state || state !== cookies(req).kd_state) return redirect(res, '/?error=login');
            try {
                const tok = await fetch('https://discord.com/api/oauth2/token', {
                    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: new URLSearchParams({ client_id: clientId(), client_secret: CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI })
                }).then(r => r.json());
                if (!tok.access_token) throw new Error(tok.error_description || tok.error || 'no token');
                const u = await fetch('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${tok.access_token}` } }).then(r => r.json());
                if (!u.id) throw new Error('no user');
                accessCache.delete(u.id);
                const access = await getAccess(u.id);
                if (!access) { console.log(`[staff dashboard] Login refused for ${u.username} (${u.id})`); return redirect(res, '/?error=denied', { 'Set-Cookie': cookie('kd_state', '', 0) }); }
                console.log(`[staff dashboard] ${access.tag} logged in${access.leadership ? ' (leadership)' : ` (${access.depts.join(', ')})`}`);
                return redirect(res, '/', { 'Set-Cookie': [cookie('kd_session', makeSession(u.id), SESSION_DAYS * 86400), cookie('kd_state', '', 0)] });
            } catch (err) { console.error('[staff dashboard] Login failed:', err.message); return redirect(res, '/?error=login'); }
        }
        if (p === '/logout') return redirect(res, '/', { 'Set-Cookie': cookie('kd_session', '', 0) });
        if (!p.startsWith(API)) return send(res, 200, PAGE);

        // ── /dapi/* needs a login ──
        const session = readSession(cookies(req).kd_session);
        const me = session ? await getAccess(session.uid) : null;
        if (!me) return fail(res, 401, 'Not logged in');
        const parts = p.slice(API.length).split('/').filter(Boolean).map(decodeURIComponent);
        const lead = me.leadership;

        if (req.method === 'GET') {
            if (parts[0] === 'me') {
                recordVisit(me).catch(err => console.error('[staff dashboard usage]', err.message));
                return send(res, 200, me);
            }
            if (parts[0] === 'overview') return send(res, 200, await apiOverview(me));
            if (parts[0] === 'applications' && !parts[1]) return send(res, 200, await apiApplications(me));
            if (parts[0] === 'applications' && parts[1]) { const r = await apiApplication(me, parts[1]); return r.error ? fail(res, r.status, r.error) : send(res, 200, r); }
            if (parts[0] === 'staff-bot') return lead ? send(res, 200, await apiStaffBot()) : fail(res, 403, 'Leadership only');
            if (parts[0] === 'mirror') {
                const m = await reviewMessage(me, url.searchParams.get('channel'), url.searchParams.get('message'));
                return m.error ? fail(res, m.status, m.error) : send(res, 200, await decorate(messageView(m.message)));
            }
            if (parts[0] === 'guilds') return send(res, 200, await myGuilds(me));
            if (parts[0] === 'commands' && !parts[1]) {
                const member = await memberIn(me, MAIN_GUILD_ID);
                return send(res, 200, chatCommands().map(({ d }) => ({
                    name: d.name, description: d.description, leadOnly: d.default_member_permissions != null,
                    canUse: !!member && allowedByDiscord(member, d), allianceOpt: null
                })).sort((a, b) => a.name.localeCompare(b.name)));
            }
            if (parts[0] === 'commands' && parts[1]) {
                const x = chatCommands().find(c => c.d.name === parts[1]);
                if (!x) return fail(res, 404, 'Unknown command');
                const d = x.d;
                const opt = o => ({ name: o.name, type: o.type, description: o.description, required: !!o.required, choices: o.choices || null, autocomplete: !!o.autocomplete, max_length: o.max_length || null, min_value: o.min_value ?? null, max_value: o.max_value ?? null, channel_types: o.channel_types || null });
                return send(res, 200, { name: d.name, description: d.description, needsChannel: false, pickServer: true,
                    options: (d.options || []).filter(o => o.type !== 2).map(o => o.type === 1 ? { ...opt(o), options: (o.options || []).map(opt) } : opt(o)) });
            }
            if (parts[0] === 'autocomplete') {
                const member = await memberIn(me, url.searchParams.get('guild'));
                if (!member) return send(res, 200, []);
                return send(res, 200, await bridge.autocomplete(client, member, url.searchParams.get('command'), url.searchParams.get('option'), url.searchParams.get('q') || '', url.searchParams.get('sub') || null));
            }
            if (parts[0] === 'members') {
                const q = (url.searchParams.get('q') || '').toLowerCase().trim();
                const g = client.guilds.cache.get(url.searchParams.get('guild') || MAIN_GUILD_ID);
                if (!g || !q) return send(res, 200, []);
                let hits = g.members.cache.filter(m => !m.user.bot && (m.displayName.toLowerCase().includes(q) || m.user.username.toLowerCase().includes(q) || m.id === q));
                if (hits.size < 5) hits = await g.members.fetch({ query: q, limit: 20 }).catch(() => hits);
                return send(res, 200, [...hits.values()].slice(0, 20).map(m => ({ id: m.id, name: m.displayName, tag: m.user.tag, avatar: m.displayAvatarURL({ size: 64 }) })));
            }
            if (parts[0] === 'guild-meta') {
                const g = client.guilds.cache.get(url.searchParams.get('guild') || MAIN_GUILD_ID);
                return send(res, 200, {
                    roles: g ? g.roles.cache.filter(r => !r.managed && r.id !== g.id).sort((a, b) => b.position - a.position).map(r => ({ id: r.id, name: r.name })) : [],
                    channels: g ? g.channels.cache.filter(c => c.isTextBased?.() && !c.isThread?.()).sort((a, b) => a.rawPosition - b.rawPosition).map(c => ({ id: c.id, name: c.name })) : []
                });
            }
            if (parts[0] === 'session' && parts[1]) {
                const s = bridge.getSession(parts[1], me.id);
                return s ? send(res, 200, await decorate(bridge.viewOf(s))) : fail(res, 404, 'This expired — start again.');
            }
            return fail(res, 404, 'Not found');
        }

        if (req.method === 'POST') {
            const origin = req.headers.origin;
            if ((origin && origin !== new URL(BASE_URL).origin) || req.headers['x-kavia'] !== '1') return fail(res, 403, 'Blocked');
            const body = await readBody(req);

            // Press a button on an application's real log post
            if (parts[0] === 'mirror' && parts[1] === 'click') {
                const m = await reviewMessage(me, body.channelId, body.messageId);
                if (m.error) return fail(res, m.status, m.error);
                const member = await memberIn(me, m.message.guildId);
                if (!member) return fail(res, 403, 'You need to be in that server to review this.');
                try {
                    console.log(`[staff dashboard] ${me.tag} pressed ${body.customId}`);
                    const s = await bridge.clickRealMessage(client, member, m.message, body.customId, body.values);
                    return send(res, 200, await decorate(bridge.viewOf(s)));
                } catch (err) { return fail(res, 400, err.message); }
            }
            // 🎯 Set how many people we're hiring from a form (anyone who reviews that form)
            if (parts[0] === 'forms' && parts[1] && parts[2] === 'goal') {
                const form = await AppForm.findById(parts[1]).catch(() => null);   // a bad id just isn't found
                if (!form) return fail(res, 404, 'Form not found');
                if (!canReview(me, form)) return fail(res, 403, 'You don\'t review this form.');
                const n = body.goal === null || body.goal === '' || Number(body.goal) === 0 ? null : Math.floor(Number(body.goal));
                if (n !== null && !(n >= 1 && n <= 100)) return fail(res, 400, 'Pick a number from 1 to 100.');
                form.hiringGoal = n;
                await form.save();
                console.log(`[staff dashboard] ${me.tag} set the hiring goal for "${form.name}" to ${n ?? 'none'}`);
                if (form.logChannelId) client.refreshAppQueue?.(form.logChannelId);
                return send(res, 200, { ok: true, hiringGoal: n });
            }
            // Run a slash command
            if (parts[0] === 'run') {
                const x = chatCommands().find(c => c.d.name === String(body.command || ''));
                if (!x) return fail(res, 404, 'Unknown command');
                const guildId = /^\d+$/.test(String(body.guildId || '')) ? String(body.guildId) : MAIN_GUILD_ID;
                const member = await memberIn(me, guildId);
                if (!member) return fail(res, 403, 'You\'re not in that server.');
                if (!allowedByDiscord(member, x.d)) return fail(res, 403, 'You don\'t have permission to use this command in that server.');
                const channelId = /^\d+$/.test(String(body.channelId || '')) ? String(body.channelId) : null;
                if (channelId && client.channels.cache.get(channelId)?.guildId !== guildId) return fail(res, 400, 'That channel isn\'t in the server you picked.');
                console.log(`[staff dashboard] ${me.tag} ran /${x.d.name}${body.values?.__sub ? ' ' + body.values.__sub : ''} in ${member.guild.name}`);
                const s = await bridge.runCommand(client, member, x.d.name, body.values || {}, channelId);
                return send(res, 200, await decorate(bridge.viewOf(s)));
            }
            // Next steps inside a running command / button flow
            if (parts[0] === 'session' && parts[1] && (parts[2] === 'click' || parts[2] === 'modal')) {
                const s = bridge.getSession(parts[1], me.id);
                if (!s) return fail(res, 404, 'This expired — start again.');
                if (s.running) return fail(res, 409, 'Still working on the last step — give it a second.');
                s.member = await memberIn(me, s.guild?.id) || s.member;
                try {
                    if (parts[2] === 'click') await bridge.clickWebMessage(s, body.messageKey, body.customId, body.values);
                    else await bridge.submitModal(s, body.values || {});
                } catch (err) { return fail(res, 400, err.message); }
                return send(res, 200, await decorate(bridge.viewOf(s)));
            }
            return fail(res, 404, 'Not found');
        }
        return fail(res, 405, 'Method not allowed');
    }

    app.use((req, res, next) => {
        if (!isDashPath(req.path)) return next();
        handle(req, res).catch(err => {
            console.error('[staff dashboard] Error:', err);
            if (!res.headersSent) fail(res, 500, 'Something went wrong');
        });
    });
    console.log(`🖥️ Staff dashboard ready — ${BASE_URL}${CLIENT_SECRET ? '' : ' (needs DISCORD_CLIENT_SECRET)'}`);
};

module.exports.formDepts = formDepts;
module.exports.formCategory = formCategory;
