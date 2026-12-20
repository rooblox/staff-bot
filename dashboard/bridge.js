// ─────────────────────────────────────────────────────────────────────────────
//  Dashboard ⇄ bot bridge
//  Lets the website run a slash command, press a button, pick from a menu or fill in a form
//  EXACTLY as if the logged-in staff member did it in Discord (in the server their member object
//  belongs to). Shared as-is by the alliance bot and the staff bot. It builds a stand-in Discord
//  "interaction" and hands it to the bot's own interaction handlers, so the same permission
//  checks, logs, DMs and database changes happen — nothing is written twice.
//
//  What would normally be a private (ephemeral) reply in Discord shows up on the website instead.
//  Buttons on real channel messages (rep request cards, pay review cards) edit the real message.
// ─────────────────────────────────────────────────────────────────────────────
const crypto = require('crypto');
const { Collection, ActionRow, Embed, ComponentType, InteractionType, ApplicationCommandOptionType } = require('discord.js');

const SESSION_TTL = 30 * 60 * 1000;
const FIRST_WAIT = 8000;          // how long a request waits before answering "still running"

const sessions = new Map();       // id → session
setInterval(() => {
    for (const [id, s] of sessions) if (Date.now() - s.touched > SESSION_TTL) sessions.delete(id);
}, 5 * 60 * 1000).unref?.();

const EPHEMERAL = 64;
const isEphemeral = o => !!(o && typeof o === 'object' && (o.ephemeral || (Number(o.flags) & EPHEMERAL) ||
    (Array.isArray(o.flags) && o.flags.some(f => f === EPHEMERAL || f === 'Ephemeral'))));
const toJSON = x => (x && typeof x.toJSON === 'function') ? x.toJSON() : x;
const newId = () => crypto.randomBytes(9).toString('base64url');

// Turn whatever a handler passed to reply/edit into plain data
function normalize(payload) {
    if (payload == null) return {};
    if (typeof payload === 'string') return { content: payload };
    const out = {};
    if ('content' in payload) out.content = payload.content ?? '';
    if ('embeds' in payload) out.embeds = (payload.embeds || []).map(toJSON);
    if ('components' in payload) out.components = (payload.components || []).map(toJSON);
    if (payload.files?.length) out.note = '(this message had a file attached — open Discord to see it)';
    return out;
}

// A message that only exists on the website (what Discord would show privately)
function makeWebMessage(session, data) {
    const view = { key: newId(), content: '', embeds: [], components: [], ...data, at: Date.now() };
    session.messages.push(view);
    return wrapWebMessage(session, view);
}
function wrapWebMessage(session, view) {
    return {
        id: view.key,
        get content() { return view.content; },
        get embeds() { return (view.embeds || []).map(e => new Embed(e)); },
        get components() { return (view.components || []).map(r => new ActionRow(r)); },
        author: session.client.user,
        channel: session.channel,
        channelId: session.channel?.id,
        guild: session.guild,
        guildId: session.guild?.id || null,
        createdTimestamp: view.at,
        flags: { has: () => true },
        __web: view,
        edit: async payload => { Object.assign(view, normalize(payload), { at: Date.now() }); session.touched = Date.now(); return wrapWebMessage(session, view); },
        delete: async () => { session.messages = session.messages.filter(m => m !== view); },
        fetch: async () => wrapWebMessage(session, view),
        createMessageComponentCollector: (opts = {}) => makeCollector(session, view, opts),
        awaitMessageComponent: (opts = {}) => new Promise((resolve, reject) => {
            const c = makeCollector(session, view, { ...opts, max: 1 });
            c.on('collect', i => resolve(i));
            c.on('end', (col, reason) => { if (reason !== 'limit') reject(new Error('time')); });
        })
    };
}

// Commands that listen for clicks on their own reply (page buttons in /help, /alliance-list)
function makeCollector(session, view, opts) {
    const handlers = { collect: [], end: [], ignore: [] };
    const collected = new Collection();
    let timer = null, idleTimer = null, ended = false;
    const c = {
        collected, ended: false,
        on(ev, fn) { (handlers[ev] ||= []).push(fn); return c; },
        once(ev, fn) { const w = (...a) => { handlers[ev] = handlers[ev].filter(h => h !== w); return fn(...a); }; return c.on(ev, w); },
        off(ev, fn) { handlers[ev] = (handlers[ev] || []).filter(h => h !== fn); return c; },
        removeAllListeners() { for (const k in handlers) handlers[k] = []; return c; },
        stop(reason = 'user') {
            if (ended) return; ended = true; c.ended = true;
            clearTimeout(timer); clearTimeout(idleTimer);
            view.collectors = (view.collectors || []).filter(x => x !== c);
            for (const h of handlers.end) Promise.resolve().then(() => h(collected, reason)).catch(() => {});
        },
        resetTimer({ time, idle } = {}) {
            if (time ?? opts.time) { clearTimeout(timer); timer = setTimeout(() => c.stop('time'), time ?? opts.time); }
            if (idle ?? opts.idle) { clearTimeout(idleTimer); idleTimer = setTimeout(() => c.stop('idle'), idle ?? opts.idle); }
        },
        // called by the bridge when someone clicks this message
        async __handle(interaction) {
            if (ended) return false;
            if (opts.componentType && opts.componentType !== interaction.componentType) return false;
            if (opts.filter && !(await opts.filter(interaction))) { await Promise.allSettled(handlers.ignore.map(h => h(interaction))); return false; }
            collected.set(interaction.id, interaction);
            if (opts.idle) c.resetTimer({ idle: opts.idle });
            await Promise.allSettled(handlers.collect.map(h => Promise.resolve().then(() => h(interaction))));
            if (opts.max && collected.size >= opts.max) c.stop('limit');
            return true;
        }
    };
    c.resetTimer();
    (view.collectors ||= []).push(c);
    return c;
}

// Stand-in for "the channel the command was run in" when nobody picked a real one:
// anything the command posts there shows on the website instead.
function makeWebChannel(session) {
    return {
        id: '0', name: 'dashboard', type: 0, guild: session.guild, guildId: session.guild?.id || null,
        isTextBased: () => true, isThread: () => false, isDMBased: () => false, isSendable: () => true,
        toString: () => '#dashboard',
        send: async payload => makeWebMessage(session, normalize(payload)),
        sendTyping: async () => {},
        messages: { fetch: async () => new Collection(), cache: new Collection() },
        permissionsFor: () => ({ has: () => true })
    };
}

// Command options in the shape slash commands read them
function makeOptions(guild, client, data, values) {
    const sub = values.__sub ? (data.options || []).find(o => o.type === ApplicationCommandOptionType.Subcommand && o.name === values.__sub) : null;
    if (sub) data = sub;
    const resolved = {};
    const opt = name => resolved[name];
    const api = {
        data: sub ? [{ name: sub.name, type: sub.type, options: (sub.options || []).filter(o => values[o.name] !== undefined && values[o.name] !== '').map(o => ({ name: o.name, type: o.type, value: values[o.name] })) }]
            : (data.options || []).filter(o => values[o.name] !== undefined && values[o.name] !== '').map(o => ({ name: o.name, type: o.type, value: values[o.name] })),
        getString: n => opt(n)?.value ?? null,
        getInteger: n => opt(n)?.value ?? null,
        getNumber: n => opt(n)?.value ?? null,
        getBoolean: n => opt(n)?.value ?? null,
        getUser: n => opt(n)?.user ?? null,
        getMember: n => opt(n)?.member ?? null,
        getRole: n => opt(n)?.role ?? null,
        getChannel: n => opt(n)?.channel ?? null,
        getMentionable: n => opt(n)?.member || opt(n)?.user || opt(n)?.role || null,
        getAttachment: () => null,
        getSubcommand: (req = true) => { if (sub) return sub.name; if (req) throw new Error('No subcommand'); return null; },
        getSubcommandGroup: () => null,
        getFocused: () => null,
        get: n => opt(n) || null
    };
    async function resolve() {
        for (const o of data.options || []) {
            let v = values[o.name];
            if (v === undefined || v === null || v === '') continue;
            const T = ApplicationCommandOptionType;
            if (o.type === T.Integer) v = parseInt(v, 10);
            else if (o.type === T.Number) v = Number(v);
            else if (o.type === T.Boolean) v = v === true || v === 'true';
            else v = String(v);
            if ((o.type === T.Integer || o.type === T.Number) && isNaN(v)) continue;
            const r = { name: o.name, type: o.type, value: v };
            if (o.type === T.User || o.type === T.Mentionable) {
                r.user = await client.users.fetch(v).catch(() => null);
                r.member = await guild.members.fetch(v).catch(() => null);
            }
            if (o.type === T.Role || o.type === T.Mentionable) r.role = guild.roles.cache.get(v) || null;
            if (o.type === T.Channel) r.channel = guild.channels.cache.get(v) || await client.channels.fetch(v).catch(() => null);
            resolved[o.name] = r;
        }
    }
    return { api, resolve };
}

// The stand-in interaction
function makeInteraction(session, kind, extra) {
    const { client, guild, member } = session;
    const source = extra.message || null;               // message the button/menu/form came from
    const sourceIsWeb = !!source?.__web;
    const state = { reply: null };

    const it = {
        id: String(BigInt(Date.now() - 1420070400000) << 22n),
        applicationId: client.application?.id || client.user.id,
        token: 'dashboard',
        version: 1,
        client, guild, guildId: guild?.id || null,
        member, user: member.user,
        memberPermissions: member.permissions,
        channel: extra.channel || session.channel,
        get channelId() { return this.channel?.id || null; },
        message: source,
        locale: 'en-US', guildLocale: 'en-US',
        createdTimestamp: Date.now(),
        get createdAt() { return new Date(this.createdTimestamp); },
        deferred: false, replied: false, ephemeral: null,
        __dashboard: true,
        inGuild: () => true, inCachedGuild: () => true, inRawGuild: () => false,
        isRepliable: () => true,
        ...extra.fields
    };
    // Every isXxx() check answers false unless set below
    const kinds = {
        command: ['isChatInputCommand', 'isCommand'],
        button: ['isButton', 'isMessageComponent'],
        select: ['isAnySelectMenu', 'isSelectMenu', 'isMessageComponent'],
        modal: ['isModalSubmit'],
    }[kind];
    for (const k of kinds) it[k] = () => true;
    if (kind === 'select') {
        const t = extra.componentType;
        if (t === ComponentType.StringSelect) it.isStringSelectMenu = () => true;
        if (t === ComponentType.UserSelect) it.isUserSelectMenu = () => true;
        if (t === ComponentType.RoleSelect) it.isRoleSelectMenu = () => true;
        if (t === ComponentType.ChannelSelect) it.isChannelSelectMenu = () => true;
        if (t === ComponentType.MentionableSelect) it.isMentionableSelectMenu = () => true;
    }
    if (kind === 'modal') it.isFromMessage = () => !!source;
    it.type = kind === 'command' ? InteractionType.ApplicationCommand : kind === 'modal' ? InteractionType.ModalSubmit : InteractionType.MessageComponent;

    const touch = () => { session.touched = Date.now(); };
    const channelSend = async data => {
        const ch = it.channel;
        if (!ch?.send) return null;
        return ch.send(data);
    };

    // Where a reply goes: private → website; public → the real channel (only when the click came from a real message)
    async function sendNew(payload) {
        const eph = isEphemeral(payload) || kind === 'command' || sourceIsWeb;
        if (eph) return makeWebMessage(session, normalize(payload));
        const sent = await channelSend(typeof payload === 'string' ? { content: payload } : payload);
        makeWebMessage(session, { content: `✅ Posted in <#${it.channelId}>`, posted: true });
        return sent;
    }
    async function editSource(payload) {
        if (!source) return null;
        if (sourceIsWeb) return source.edit(payload);
        return source.edit(typeof payload === 'string' ? { content: payload } : payload);
    }

    Object.assign(it, {
        deferReply: async (o) => {
            touch(); it.deferred = true; it.ephemeral = isEphemeral(o) || true; state.mode = 'reply';
            state.reply = makeWebMessage(session, { content: '', thinking: true });
            if (o && o.withResponse) return { interaction: it, resource: { message: state.reply } };
            return state.reply;
        },
        reply: async (o) => {
            touch(); it.replied = true; state.mode = 'reply';
            state.reply = await sendNew(o);
            if (o && o.withResponse) return { interaction: it, resource: { message: state.reply } };
            return state.reply;
        },
        editReply: async (o) => {
            touch();
            if (state.mode === 'update') return editSource(o);
            if (!state.reply) { state.reply = makeWebMessage(session, normalize(o)); return state.reply; }
            if (state.reply.__web) { state.reply.__web.thinking = false; return state.reply.edit(o); }
            return state.reply.edit?.(o);
        },
        fetchReply: async () => state.mode === 'update' ? source : state.reply,
        deleteReply: async () => { if (state.reply?.__web) await state.reply.delete(); },
        followUp: async (o) => { touch(); return sendNew(o); },
        update: async (o) => { touch(); it.replied = true; state.mode = 'update'; const m = await editSource(o); return o && o.withResponse ? { interaction: it, resource: { message: m } } : m; },
        deferUpdate: async () => { touch(); it.deferred = true; state.mode = 'update'; return source; },
        showModal: async (modal) => { touch(); it.replied = true; session.modal = { json: toJSON(modal), message: source, channel: it.channel }; },
        awaitModalSubmit: () => Promise.reject(new Error('Not supported from the dashboard')),
        sendPremiumRequired: async () => {},
        launchActivity: async () => {}
    });

    // Anything else a handler asks for: isXxx() → false, other unknown properties → undefined
    return new Proxy(it, {
        get(t, p) {
            if (p in t) return t[p];
            if (typeof p === 'string' && /^is[A-Z]/.test(p)) return () => false;
            return undefined;
        }
    });
}

// Hand the interaction to every interactionCreate listener the bot has, and wait for them
async function dispatch(session, interaction) {
    const listeners = session.client.listeners('interactionCreate');
    session.running = true;
    session.error = null;
    session.touched = Date.now();
    const all = Promise.allSettled(listeners.map(fn => {
        try { return Promise.resolve(fn(interaction)); } catch (err) { return Promise.reject(err); }
    })).then(results => {
        for (const r of results) if (r.status === 'rejected') { console.error('[dashboard bridge]', r.reason); session.error = 'Something went wrong — check the bot log.'; }
    }).finally(() => { session.running = false; session.touched = Date.now(); });
    await Promise.race([all, new Promise(r => setTimeout(r, FIRST_WAIT))]);
}

// ── Public API ──
function createSession(client, member, channel) {
    const guild = member.guild;            // the server the person is acting in
    const s = { id: newId(), client, guild, member, ownerId: member.id, channel, messages: [], modal: null, running: false, error: null, touched: Date.now() };
    sessions.set(s.id, s);
    return s;
}
function getSession(id, userId) {
    const s = sessions.get(id);
    return s && s.ownerId === userId ? s : null;
}
function viewOf(s) {
    return {
        id: s.id,
        running: s.running,
        error: s.error,
        messages: s.messages.map(m => ({ key: m.key, content: m.content, embeds: m.embeds, components: m.components, thinking: !!m.thinking, posted: !!m.posted, note: m.note || null })),
        modal: s.modal ? s.modal.json : null
    };
}

async function runCommand(client, member, commandName, values, channelId) {
    const command = client.commands.get(commandName);
    if (!command) throw new Error('Unknown command');
    const guild = member.guild;
    const s = createSession(client, member, null);
    const realCh = channelId ? (guild.channels.cache.get(channelId) || await client.channels.fetch(channelId).catch(() => null)) : null;
    s.channel = realCh || makeWebChannel(s);
    const data = toJSON(command.data);
    const { api, resolve } = makeOptions(guild, client, data, values || {});
    await resolve();
    const it = makeInteraction(s, 'command', {
        fields: {
            commandName, commandId: data.id || commandName, commandType: 1, commandGuildId: guild.id, channel: s.channel,
            command: null, options: api
        }
    });
    await dispatch(s, it);
    return s;
}

// A click on a component of a message the website is showing (web-only message or a real Discord message)
async function pressComponent(s, message, comp, values) {
    const type = comp.type;
    const fields = { customId: comp.custom_id, componentType: type, component: comp };
    let kind = 'button';
    if (type !== ComponentType.Button) {
        kind = 'select';
        const vals = (values || []).map(String).slice(0, comp.max_values || 25);
        fields.values = vals;
        if (type === ComponentType.UserSelect || type === ComponentType.MentionableSelect) {
            const users = new Collection(), members = new Collection();
            for (const v of vals) {
                const u = await s.client.users.fetch(v).catch(() => null);
                if (u) users.set(v, u);
                const m = await s.guild.members.fetch(v).catch(() => null);
                if (m) members.set(v, m);
            }
            fields.users = users; fields.members = members;
        }
        if (type === ComponentType.RoleSelect || type === ComponentType.MentionableSelect) {
            fields.roles = new Collection(vals.map(v => [v, s.guild.roles.cache.get(v)]).filter(([, r]) => r));
        }
        if (type === ComponentType.ChannelSelect) {
            fields.channels = new Collection(vals.map(v => [v, s.guild.channels.cache.get(v)]).filter(([, c]) => c));
        }
    }
    const it = makeInteraction(s, kind, { message, channel: message.channel || s.channel, componentType: type, fields });
    const collectors = message.__web?.collectors || [];
    if (collectors.length) {
        // Like Discord: the command's own listener gets the click (and the global handlers too)
        s.running = true;
        try {
            await Promise.all([
                ...collectors.slice().map(c => c.__handle(it)),
                dispatch(s, it)
            ]);
        } finally { s.running = false; }
        return;
    }
    await dispatch(s, it);
}

function findComponent(rows, customId) {
    for (const r of rows || []) for (const c of (toJSON(r).components || [])) if (c.custom_id === customId) return c;
    return null;
}

async function clickWebMessage(s, messageKey, customId, values) {
    const view = s.messages.find(m => m.key === messageKey);
    if (!view) throw new Error('That message is gone — start again.');
    const comp = findComponent(view.components, customId);
    if (!comp || comp.disabled) throw new Error('That button is not available.');
    s.modal = null;
    await pressComponent(s, wrapWebMessage(s, view), comp, values);
}

async function clickRealMessage(client, member, message, customId, values) {
    const comp = findComponent(message.components, customId);
    if (!comp || comp.disabled) throw new Error('That button is not available.');
    const s = createSession(client, member, message.channel);
    await pressComponent(s, message, comp, values);
    return s;
}

async function submitModal(s, values) {
    if (!s.modal) throw new Error('There is no form waiting.');
    const { json, message, channel } = s.modal;
    s.modal = null;
    const inputs = [];
    for (const row of json.components || []) {
        const comps = row.type === 18 ? [row.component] : (row.components || []); // label (newer) or action row
        for (const c of comps) if (c && c.custom_id) inputs.push(c);
    }
    const fieldMap = new Collection(inputs.map(c => [c.custom_id, { customId: c.custom_id, type: c.type, value: String(values?.[c.custom_id] ?? '').slice(0, c.max_length || 4000) }]));
    const fields = {
        fields: fieldMap,
        getTextInputValue: id => { const f = fieldMap.get(id); if (!f) throw new Error(`No field ${id}`); return f.value; },
        getField: id => fieldMap.get(id) || null,
        getStringSelectValues: () => [],
        getSelectedUsers: () => null
    };
    const it = makeInteraction(s, 'modal', { message, channel: channel || s.channel, fields: { customId: json.custom_id, components: json.components, fields } });
    await dispatch(s, it);
}

// Autocomplete straight through the command's own autocomplete()
async function autocomplete(client, member, commandName, optionName, value, subName) {
    const command = client.commands.get(commandName);
    if (!command?.autocomplete) return [];
    let result = [];
    const it = {
        client, member, user: member.user, guild: member.guild, guildId: member.guild.id, commandName,
        isAutocomplete: () => true, isChatInputCommand: () => false,
        options: {
            getFocused: full => full ? { name: optionName, value: value || '', focused: true } : (value || ''),
            getString: () => null, getInteger: () => null, getSubcommand: () => subName || null, getSubcommandGroup: () => null
        },
        respond: async choices => { result = choices || []; },
        responded: false
    };
    await command.autocomplete(it, client).catch(err => console.error('[dashboard] autocomplete:', err.message));
    return result.slice(0, 25);
}

// Start a session from a message we build ourselves (e.g. the 💬 Reply button for a staff question)
function startFromMessage(client, member, payload) {
    const s = createSession(client, member, null);
    s.channel = makeWebChannel(s);
    makeWebMessage(s, normalize(payload));
    return s;
}

module.exports = { startFromMessage, runCommand, clickWebMessage, clickRealMessage, submitModal, autocomplete, getSession, viewOf, findComponent, toJSON };
