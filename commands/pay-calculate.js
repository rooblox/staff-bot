const {
    SlashCommandBuilder, EmbedBuilder, ActionRowBuilder,
    ButtonBuilder, ButtonStyle, ModalBuilder,
    TextInputBuilder, TextInputStyle, StringSelectMenuBuilder,
    ChannelType, PermissionFlagsBits
} = require('discord.js');
const { Session, PaySession, StaffRobloxUsername, PayFollowUp, PayConfig, RobloxLink } = require('../db');

// ─────────────────────────────────────────────────────────────────────────────
// STAFF PAY — monthly pay based on hosted sessions (same flow as the Alliance Bot)
//   +5 R$ for every session the staff member HOSTED (status 'finished')
//   −10 R$ for every NO-SHOW (status 'auto_cancelled' — didn't confirm in time)
//   Cancelling ahead of time costs nothing. Pay never goes below 0.
//   Co-hosts are not paid. Only sessions from PAY_START onwards count.
// All button IDs start with "spay_" (the /payment command already uses "pay_").
// ─────────────────────────────────────────────────────────────────────────────

const STAFF_GUILD_ID     = '1434556801096876034'; // Kavià | Staff Team (sessions are claimed here)
const LEADERSHIP_ROLE_ID = '1439608585381478471'; // HR | Leadership (same role that approves sessions)
const BOT_PERMS_ROLE_ID  = '1484973859513045224'; // "bot perms" in the Staff Team server — pinged on the monthly auto-run
const AUTO_RUN_HOUR_ET   = 10;                    // auto-run on the 1st of each month at 10 AM New York time
const REVIEW_CHANNEL_NAME = 'staff-pay-review';   // created automatically the first time

const PAY_PER_SESSION   = 5;
const NO_SHOW_DEDUCTION = 10;
const PAY_START = new Date('2026-12-14T05:00:00Z'); // Mon Dec 14, 2026 — midnight New York time

const KAVIA_ROBLOX_GROUP_ID = 13827902;
const KAVIA_GROUP_LINK = 'https://www.roblox.com/communities/13827902/Kavi-Cafe';
const FOOTER = 'Kavià Café — Staff Team Pay';

const GROUP_WAIT_MS = 14 * 24 * 60 * 60 * 1000; // Roblox needs 14 days in the group before a payout
const FOLLOWUP_CHECK_MS = 15 * 60 * 1000;

// ── Pay session (in memory + saved to MongoDB so restarts never wipe it) ──
// paySession = { userId: record }  (see buildMemberRecord)
let paySession = null;
let paySessionInitiator = null;
let paySessionPeriod = null;           // { name, start, end }
const pendingRobloxRequests = new Map(); // userId → { reviewChannelId, reviewMessageId }
let sessionLoaded = false;

async function loadSession() {
    if (sessionLoaded) return;
    sessionLoaded = true;
    const doc = await PaySession.findOne({ key: 'current' }).lean().catch(() => null);
    if (!doc) return;
    paySession = doc.records && Object.keys(doc.records).length ? doc.records : null;
    paySessionInitiator = doc.initiator || null;
    paySessionPeriod = doc.period || null;
    pendingRobloxRequests.clear();
    for (const [userId, req] of Object.entries(doc.pending || {})) pendingRobloxRequests.set(userId, req);
    if (paySession) console.log(`[staffpay] Restored pay session (${Object.keys(paySession).length} members, ${pendingRobloxRequests.size} pending username request(s))`);
}

async function saveSession() {
    if (!paySession) {
        await PaySession.deleteOne({ key: 'current' }).catch(() => {});
        return;
    }
    await PaySession.findOneAndUpdate(
        { key: 'current' },
        { initiator: paySessionInitiator, period: paySessionPeriod, records: paySession, pending: Object.fromEntries(pendingRobloxRequests), updatedAt: new Date() },
        { upsert: true }
    ).catch(err => console.error('[staffpay] Failed to save pay session:', err));
}

// ── Pay periods (New York time) ──
function monthWindow(offset = -1, now = new Date()) {
    const ny = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' }));
    let y = ny.getFullYear(), m = ny.getMonth() + offset;
    while (m < 0) { m += 12; y--; }
    while (m > 11) { m -= 12; y++; }
    // ~midnight New York (5 AM UTC covers EST; DST months are within an hour)
    const start = new Date(Date.UTC(y, m, 1, 5));
    const end = new Date(Date.UTC(y, m + 1, 1, 5));
    return {
        name: new Date(Date.UTC(y, m, 15)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
        start: start < PAY_START ? PAY_START : start,
        end,
    };
}

const sessionDate = s => s.sessionFireAt ? new Date(s.sessionFireAt) : (s.createdAt ? new Date(s.createdAt) : null);
const fmtWhen = s => {
    const d = sessionDate(s);
    const date = d ? d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/New_York' }) : (s.scheduledDay || '?');
    const time = (s.time || '').split('|')[0].trim();
    return `${date}${time ? ` · ${time}` : ''}`;
};

// Sessions hosted / no-showed / cancelled in a time window, grouped by host
async function sessionsByHost(start, end) {
    if (end <= start) return {};
    const all = await Session.find({
        status: { $in: ['finished', 'auto_cancelled', 'cancelled'] },
        $or: [
            { sessionFireAt: { $gte: start, $lt: end } },
            { sessionFireAt: null, createdAt: { $gte: start, $lt: end } },
        ],
    }).lean().catch(() => []);
    const map = {};
    for (const s of all) {
        if (!s.hostId) continue;
        const h = map[s.hostId] ||= { hosted: [], noShows: [], cancelled: [] };
        if (s.status === 'finished') h.hosted.push(s);
        else if (s.status === 'auto_cancelled') h.noShows.push(s);
        else h.cancelled.push(s);
    }
    for (const h of Object.values(map)) for (const k of ['hosted', 'noShows', 'cancelled']) h[k].sort((a, b) => (sessionDate(a) || 0) - (sessionDate(b) || 0));
    return map;
}

const calcPay = (hosted, noShows) => Math.max(0, hosted * PAY_PER_SESSION - noShows * NO_SHOW_DEDUCTION);

// Used by the weekly recap: { userId: { hosted, noShows, net } } for this calendar month so far
async function monthToDate(now = new Date()) {
    const { start } = monthWindow(0, now);
    const map = await sessionsByHost(start, now);
    const out = {};
    for (const [id, h] of Object.entries(map)) out[id] = { hosted: h.hosted.length, noShows: h.noShows.length, net: calcPay(h.hosted.length, h.noShows.length) };
    return out;
}

// ── Roblox lookups (built-in fetch, no extra package) ──
async function getJson(url, options = {}) {
    const res = await fetch(url, { ...options, signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
}

async function checkKaviaGroup(robloxUserId) {
    try {
        const data = await getJson(`https://groups.roblox.com/v1/users/${robloxUserId}/groups/roles`);
        return (data?.data || []).some(g => g.group?.id === KAVIA_ROBLOX_GROUP_ID);
    } catch { return null; }
}

// { status: 'ok' | 'not_found' | 'not_in_group' | 'unverified', name, userId }
async function lookupRobloxUser(username) {
    let user;
    try {
        const data = await getJson('https://users.roblox.com/v1/usernames/users', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ usernames: [username], excludeBannedUsers: true }),
        });
        user = data?.data?.[0];
    } catch {
        return { status: 'unverified', name: username, userId: null }; // Roblox down — don't block pay
    }
    if (!user) return { status: 'not_found', name: username, userId: null };
    const inGroup = await checkKaviaGroup(user.id);
    if (inGroup === null) return { status: 'unverified', name: user.name, userId: user.id };
    return { status: inGroup ? 'ok' : 'not_in_group', name: user.name, userId: user.id };
}

const isValidRobloxUsername = name => /^[A-Za-z0-9_]{3,20}$/.test(name);

function lookupProblemMessage(result) {
    if (result.status === 'not_found') {
        return `❌ I couldn't find a Roblox account called **${result.name}**. Make sure it's your **username** (not your display name) and try again.`;
    }
    return `❌ **${result.name}** isn't in the **Kavià Café** Roblox group, so we can't pay that account.\nPlease join here: ${KAVIA_GROUP_LINK}\nThen enter your username again.`;
}

function groupStatusText(record) {
    if (!record.robloxUsername) return '';
    if (record.robloxInGroup === true) return '✅ In Kavià group';
    if (record.robloxInGroup === false) return '❌ NOT in Kavià group';
    return '⚠️ Group not checked (Roblox unavailable)';
}
const groupBadge = r => r.robloxInGroup === true ? '✅ in group' : r.robloxInGroup === false ? '❌ NOT in group' : '⚠️ group not checked';
const canBePaid = r => !!r.robloxUsername && r.robloxInGroup !== false;

// Saved username: our pay list first, then anyone who used /linkroblox (so they're never asked twice)
async function getSavedRoblox(userId) {
    const saved = await StaffRobloxUsername.findOne({ userId }).lean().catch(() => null);
    if (saved) return saved;
    const link = await RobloxLink.findOne({ discordId: userId }).lean().catch(() => null);
    if (!link) return null;
    const rec = { userId, robloxUsername: link.robloxUsername, robloxUserId: Number(link.robloxUserId) || null };
    await StaffRobloxUsername.findOneAndUpdate({ userId }, { ...rec, updatedAt: new Date() }, { upsert: true }).catch(() => {});
    return rec;
}

// ── Review channel (created automatically, private to HR | Leadership) ──
let reviewChannelPromise = null; // so two checks at the same moment can't create two channels
function getReviewChannel(client) {
    if (!reviewChannelPromise) reviewChannelPromise = findOrCreateReviewChannel(client).finally(() => { reviewChannelPromise = null; });
    return reviewChannelPromise;
}

async function findOrCreateReviewChannel(client) {
    const cfg = await PayConfig.findOne({ key: 'staffpay' }).lean().catch(() => null);
    if (cfg?.reviewChannelId) {
        const ch = await client.channels.fetch(cfg.reviewChannelId).catch(() => null);
        if (ch) {
            if (!ch.permissionOverwrites?.cache?.has(BOT_PERMS_ROLE_ID) && ch.guild?.roles?.cache?.has(BOT_PERMS_ROLE_ID)) {
                await ch.permissionOverwrites?.edit(BOT_PERMS_ROLE_ID, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true }).catch(() => {});
            }
            return ch;
        }
    }
    // Put it next to the session request channel (where HR | Leadership already works);
    // fall back to the Staff Team server if that channel can't be found
    const req = await client.channels.fetch('1568027695718080552').catch(() => null);
    const guild = req?.guild || await client.guilds.fetch(STAFF_GUILD_ID).catch(() => null);
    if (!guild) return null;
    const parent = req?.parentId || null;

    // Only add roles that exist in this server — an unknown role makes Discord reject the whole channel
    const roles = await guild.roles.fetch().catch(() => null);
    const viewers = [LEADERSHIP_ROLE_ID, BOT_PERMS_ROLE_ID].filter(id => roles?.has(id));
    const allow = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory];
    const ch = await guild.channels.create({
        name: REVIEW_CHANNEL_NAME,
        type: ChannelType.GuildText,
        parent,
        topic: 'Monthly staff pay review — runs automatically on the 1st, or use /pay-calculate. Only HR | Leadership and bot perms can see this.',
        permissionOverwrites: [
            { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
            ...viewers.map(id => ({ id, allow })),
            { id: client.user.id, allow: [...allow, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ManageMessages] },
        ],
    }).catch(err => { console.error(`[staffpay] Could not create #${REVIEW_CHANNEL_NAME} in ${guild.name}:`, err.message); return null; });
    if (ch && !viewers.length) console.warn(`[staffpay] #${REVIEW_CHANNEL_NAME} created in ${guild.name}, but neither the HR | Leadership nor bot perms role exists there — only admins can see it`);
    if (ch) await PayConfig.findOneAndUpdate({ key: 'staffpay' }, { reviewChannelId: ch.id }, { upsert: true }).catch(() => {});
    return ch;
}

async function isLeadership(client, userId) {
    const guildIds = new Set([STAFF_GUILD_ID]);
    const req = await client.channels.fetch('1568027695718080552').catch(() => null);
    if (req?.guildId) guildIds.add(req.guildId);
    for (const gid of guildIds) {
        const guild = await client.guilds.fetch(gid).catch(() => null);
        const m = guild ? await guild.members.fetch(userId).catch(() => null) : null;
        if (m && (m.roles.cache.has(LEADERSHIP_ROLE_ID) || m.roles.cache.has(BOT_PERMS_ROLE_ID) || m.permissions.has(PermissionFlagsBits.Administrator))) return true;
    }
    return false;
}

// ── Roblox username DMs ──
function buildRobloxEntryRow(userId, disabledLabel = null) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`spay_roblox_enter_${userId}`)
            .setLabel(disabledLabel || '🎮 Enter Roblox Username')
            .setStyle(disabledLabel ? ButtonStyle.Success : ButtonStyle.Primary)
            .setDisabled(!!disabledLabel)
    );
}

async function sendRobloxRequest(client, userId, reviewChannelId, reviewMessageId) {
    try {
        const user = await client.users.fetch(userId);
        await user.send({
            embeds: [new EmbedBuilder()
                .setTitle('🎮 Roblox Username Needed')
                .setDescription(
                    `Hey <@${userId}>! 👋\n\n` +
                    `HR Leadership is processing your monthly **session pay** and needs your **Roblox username** so payment can be sent to the right account.\n\n` +
                    `Press **🎮 Enter Roblox Username** below and type it in. There's no time limit.\n` +
                    `*(You can also just reply to this DM with your username.)*\n\n` +
                    `⚠️ You must be in the **Kavià Café** Roblox group to be paid — join here if you aren't: ${KAVIA_GROUP_LINK}\n\n` +
                    `You'll only need to do this once — we'll remember it for future months.\n\n*Example:* \`Connor_iRBLX\``
                )
                .setColor(0x9B59B6).setFooter({ text: FOOTER }).setTimestamp()],
            components: [buildRobloxEntryRow(userId)],
        });
        pendingRobloxRequests.set(userId, { reviewChannelId, reviewMessageId });
        return true;
    } catch { return false; }
}

async function isAwaitingUsername(userId) {
    if (pendingRobloxRequests.has(userId) && paySession?.[userId]) return true;
    return !!(await PayFollowUp.exists({ kind: 'username', memberId: userId, done: false }).catch(() => null));
}

async function acceptRobloxUsername(userId, raw, client) {
    await loadSession();
    const inSession = !!paySession?.[userId];
    const followUps = await PayFollowUp.find({ kind: 'username', memberId: userId, done: false }).catch(() => []);
    if (!inSession && !followUps.length) {
        return { ok: false, text: '❌ This request is no longer active. Please message HR Leadership with your Roblox username.' };
    }
    const name = raw.trim().replace(/^@/, '');
    if (!isValidRobloxUsername(name)) {
        return { ok: false, text: '❌ That doesn\'t look like a Roblox username. Usernames are 3–20 letters, numbers or underscores, with no spaces.' };
    }
    const result = await lookupRobloxUser(name);
    if (result.status === 'not_found' || result.status === 'not_in_group') return { ok: false, text: lookupProblemMessage(result) };
    const inGroup = result.status === 'ok' ? true : null;

    await StaffRobloxUsername.findOneAndUpdate(
        { userId }, { robloxUsername: result.name, robloxUserId: result.userId, updatedAt: new Date() }, { upsert: true }
    ).catch(err => console.error('[staffpay] Failed to remember Roblox username:', err));

    if (inSession) {
        paySession[userId].robloxUsername = result.name;
        paySession[userId].robloxUserId = result.userId;
        paySession[userId].robloxInGroup = inGroup;
        pendingRobloxRequests.delete(userId);
        await saveSession();
        await updateReviewCard(client, userId);
    }

    for (const f of followUps) {
        try {
            const requester = await client.users.fetch(f.requesterId);
            const held = f.amount !== null && f.amount !== undefined;
            await requester.send({
                embeds: [new EmbedBuilder()
                    .setTitle(held ? '💸 Ready to Pay — Username Received' : '🎮 Roblox Username Received')
                    .setDescription(
                        `<@${userId}> sent their Roblox username: \`${result.name}\`\n${groupStatusText({ robloxUsername: result.name, robloxInGroup: inGroup })}` +
                        (held ? `\n\nTheir payment of **${f.amount} R$** was on hold. Press **✅ Mark as Paid** once you've paid them — they'll get a DM.` : '')
                    )
                    .setColor(0x2ECC71).setFooter({ text: FOOTER }).setTimestamp()],
                components: held ? [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`spay_followup_paid_${f._id}`).setLabel('✅ Mark as Paid').setStyle(ButtonStyle.Success)
                )] : [],
            });
        } catch (err) { console.error('[staffpay] Could not DM requester about username:', err.message); }
        f.done = true;
        await f.save().catch(() => {});
    }
    return { ok: true, name: result.name, inGroup };
}

function usernameSavedEmbed(robloxUsername, inGroup = null) {
    const groupLine = inGroup === true
        ? '\n\n✅ Verified: you\'re in the **Kavià Café** Roblox group.'
        : '\n\n⚠️ Roblox was unavailable, so your group membership couldn\'t be checked yet — leadership will confirm it before paying.';
    return new EmbedBuilder()
        .setTitle('✅ Roblox Username Saved!')
        .setDescription(`Got it! Your Roblox username **${robloxUsername}** has been saved for your session pay. 💜${groupLine}`)
        .setColor(0x2ECC71).setFooter({ text: FOOTER }).setTimestamp();
}

// ── Pay record per host ──
async function buildMemberRecord(client, guild, userId, h) {
    const member = await guild.members.fetch(userId).catch(() => null);
    const user = member?.user || await client.users.fetch(userId).catch(() => null);
    const hosted = h.hosted.length, noShows = h.noShows.length;

    const deductions = h.noShows.map(s => ({ label: `No-show — ${fmtWhen(s)} (${s.shiftType || 'session'})`, amount: NO_SHOW_DEDUCTION }));
    const base = hosted * PAY_PER_SESSION;
    const finalPay = calcPay(hosted, noShows);

    const saved = await getSavedRoblox(userId);
    let robloxUserId = saved?.robloxUserId || null;
    let robloxInGroup = null;
    if (saved) {
        if (robloxUserId) robloxInGroup = await checkKaviaGroup(robloxUserId);
        else {
            const r = await lookupRobloxUser(saved.robloxUsername);
            robloxUserId = r.userId;
            robloxInGroup = r.status === 'ok' ? true : r.status === 'not_in_group' ? false : null;
            if (robloxUserId) await StaffRobloxUsername.updateOne({ userId }, { robloxUserId }).catch(() => {});
        }
    }

    return {
        userId,
        displayName: member?.displayName || user?.globalName || user?.username || 'Unknown',
        tag: user?.tag || userId,
        stillStaff: !!member,
        role: 'Session Host',
        base, deductions, finalPay,
        isLOA: false, overrideBy: null, overrideReason: null,
        sessions: {
            hosted, noShows, cancelled: h.cancelled.length,
            hostedList: h.hosted.map(fmtWhen),
            noShowList: h.noShows.map(s => `${fmtWhen(s)} — ${s.shiftType || 'session'}${s.coHostId ? ` (co-host <@${s.coHostId}>)` : ''}`),
            cancelledList: h.cancelled.map(fmtWhen),
        },
        robloxUsername: saved?.robloxUsername || null,
        robloxUserId, robloxInGroup,
    };
}

const clip = (s, n = 1024) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function buildReviewEmbed(record, index, total) {
    const s = record.sessions;
    const deductionLines = record.deductions.length
        ? record.deductions.map(d => `• ${d.label}: **−${d.amount} R$**`).join('\n') : '• None';
    const payDisplay = record.isLOA ? '**0 R$** *(LOA — payment withheld)*'
        : record.overrideBy ? `**${record.finalPay} R$** *(adjusted by ${record.overrideBy})*`
        : `**${record.finalPay} R$**`;

    const embed = new EmbedBuilder()
        .setTitle(`💰 Pay Review — ${record.displayName}`)
        .setColor(record.isLOA ? 0x888888 : record.overrideBy ? 0xFF9900 : s.noShows ? 0xE67E22 : 0x9B59B6)
        .addFields(
            { name: '👤 Staff Member', value: `<@${record.userId}> (${record.tag})${record.stillStaff ? '' : '\n⚠️ *No longer in the Staff Team server*'}`, inline: true },
            { name: '📊 Sessions', value: `✅ Hosted: **${s.hosted}**\n🚨 No-shows: **${s.noShows}**\n🗓️ Cancelled early: **${s.cancelled}**`, inline: true },
            { name: '💵 Session Pay', value: `${s.hosted} × ${PAY_PER_SESSION} R$ = **${record.base} R$**`, inline: true },
            { name: '✅ Hosted sessions', value: clip(s.hostedList.length ? s.hostedList.map(x => `• ${x}`).join('\n') : '*None*'), inline: false },
        );
    if (s.noShows) embed.addFields({ name: `🚨 No-shows (didn't confirm in time) — −${NO_SHOW_DEDUCTION} R$ each`, value: clip(s.noShowList.map(x => `• ${x}`).join('\n')), inline: false });
    if (s.cancelled) embed.addFields({ name: '🗓️ Cancelled early (no deduction)', value: clip(s.cancelledList.map(x => `• ${x}`).join('\n')), inline: false });
    embed.addFields(
        { name: '📉 Deductions', value: clip(deductionLines), inline: false },
        { name: '✅ Final Pay', value: payDisplay, inline: false },
    );
    if (record.overrideReason) embed.addFields({ name: '📝 Adjustment Reason', value: clip(record.overrideReason), inline: false });
    embed.addFields({ name: '🎮 Roblox Username', value: record.robloxUsername ? `${record.robloxUsername}\n${groupStatusText(record)}` : '*(not yet provided)*', inline: true });
    embed.setFooter({ text: `Staff ${index + 1} of ${total} • ${FOOTER}` }).setTimestamp();
    return embed;
}

function robloxUsernameButton(userId, robloxUsername) {
    const btn = new ButtonBuilder().setCustomId(`spay_roblox_${userId}`);
    if (robloxUsername) return btn.setLabel('🎮 Re-request Username').setStyle(ButtonStyle.Success);
    if (pendingRobloxRequests.has(userId)) return btn.setLabel('⏳ Awaiting Username (Resend DM)').setStyle(ButtonStyle.Secondary);
    return btn.setLabel('🎮 Request Roblox Username').setStyle(ButtonStyle.Primary);
}

function buildReviewButtons(userId, robloxUsername = null) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`spay_override_${userId}`).setLabel('✏️ Override Pay').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`spay_loa_${userId}`).setLabel('🏖️ Set LOA (0 Pay)').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`spay_deduction_${userId}`).setLabel('➕ Add Deduction').setStyle(ButtonStyle.Secondary),
        robloxUsernameButton(userId, robloxUsername),
    );
}

async function findReviewCard(client, userId) {
    const channel = await getReviewChannel(client);
    if (!channel) return null;
    const messages = await channel.messages.fetch({ limit: 100 }).catch(() => null);
    return messages?.find(m => m.author.id === client.user.id &&
        m.components?.[0]?.components?.some(c => c.customId === `spay_override_${userId}`)) || null;
}

async function updateReviewCard(client, userId) {
    if (!paySession?.[userId]) return;
    const card = await findReviewCard(client, userId);
    if (!card) return;
    const records = Object.values(paySession);
    const idx = records.findIndex(r => r.userId === userId);
    await card.edit({ embeds: [buildReviewEmbed(paySession[userId], idx, records.length)], components: [buildReviewButtons(userId, paySession[userId].robloxUsername)] })
        .catch(err => console.error('[staffpay] Could not update review card:', err.message));
}

// ── Summary after Finalize ──
function buildPaySummarySections(records) {
    const sections = [];
    const payable = records.filter(r => canBePaid(r) && r.finalPay > 0);
    if (payable.length) {
        const width = Math.max(...payable.map(r => r.robloxUsername.length));
        const total = payable.reduce((n, r) => n + r.finalPay, 0);
        sections.push(`**💸 Payout list** — ${payable.length} staff, **${total} R$** total\n` +
            '```\n' + payable.map(r => `${r.robloxUsername.padEnd(width)}  ${String(r.finalPay).padStart(4)} R$`).join('\n') + '\n```');
    }
    const attention = records.filter(r => !canBePaid(r) && r.finalPay > 0).map(r => !r.robloxUsername
        ? `• **${r.displayName}** — ${r.finalPay} R$ — 🎮 no Roblox username yet`
        : `• **${r.displayName}** — ${r.finalPay} R$ — \`${r.robloxUsername}\` ❌ not in the Kavià group`);
    if (attention.length) sections.push(`**⚠️ Needs attention** — not in the payout list, won't be told they're paid\n${attention.join('\n')}`);

    const noShowers = records.filter(r => r.sessions?.noShows);
    if (noShowers.length) sections.push(`**🚨 No-shows this month**\n${noShowers.map(r => `• **${r.displayName}** — ${r.sessions.noShows} no-show(s), −${r.sessions.noShows * NO_SHOW_DEDUCTION} R$`).join('\n')}`);

    sections.push('**👥 Details**');
    for (const r of records) {
        const lines = [`**${r.displayName}** — **${r.finalPay} R$** · ${r.sessions.hosted} hosted${r.sessions.noShows ? `, ${r.sessions.noShows} no-show(s)` : ''}`];
        lines.push(r.robloxUsername ? `🎮 \`${r.robloxUsername}\` · ${groupBadge(r)}` : '🎮 *no username*');
        if (r.isLOA) lines.push('🏖️ LOA — 0 pay');
        else if (r.overrideBy) lines.push(`📝 ${r.overrideReason} *(by ${r.overrideBy})*`);
        sections.push(lines.join('\n'));
    }
    return sections;
}

async function sendPaySummary(target, { title, color, sections, fields, footer, components }) {
    const chunks = [];
    let current = '';
    for (const sec of sections) {
        const next = current ? `${current}\n\n${sec}` : sec;
        if (next.length > 3800 && current) { chunks.push(current); current = sec; }
        else current = next;
    }
    if (current) chunks.push(current);
    for (let i = 0; i < chunks.length; i++) {
        const last = i === chunks.length - 1;
        const embed = new EmbedBuilder().setTitle(i === 0 ? title : `${title} (cont.)`).setDescription(chunks[i].slice(0, 4096)).setColor(color);
        if (last) {
            if (fields?.length) embed.addFields(fields);
            embed.setFooter({ text: footer }).setTimestamp();
        }
        await target.send({ embeds: [embed], components: last ? (components || []) : [] });
    }
}

function buildFollowUpRows(records) {
    const options = records.filter(r => r.finalPay > 0).slice(0, 25).map(r => ({
        label: (r.displayName || r.tag || r.userId).slice(0, 100),
        value: `${r.userId}|${r.finalPay}`,
        description: `${r.finalPay} R$ • ${r.robloxUsername || 'no username'}`.slice(0, 100),
    }));
    if (!options.length) return [];
    return [
        new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
            .setCustomId('spay_wait_select').setPlaceholder('⏳ Not in group long enough — remind me in 2 weeks')
            .setMinValues(1).setMaxValues(options.length).addOptions(options)),
        new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
            .setCustomId('spay_rerequest_select').setPlaceholder('🎮 Request Roblox username again')
            .setMinValues(1).setMaxValues(options.length).addOptions(options)),
    ];
}

async function runFollowUps(client) {
    const due = await PayFollowUp.find({ kind: 'group_wait', done: false, dueAt: { $lte: new Date() } }).catch(() => []);
    for (const f of due) {
        const saved = await StaffRobloxUsername.findOne({ userId: f.memberId }).lean().catch(() => null);
        let usernameLine = '🎮 *(no Roblox username saved)*';
        if (saved) {
            let inGroup;
            if (saved.robloxUserId) inGroup = await checkKaviaGroup(saved.robloxUserId);
            else { const r = await lookupRobloxUser(saved.robloxUsername); inGroup = r.status === 'ok' ? true : r.status === 'not_in_group' ? false : null; }
            usernameLine = `🎮 **${saved.robloxUsername}** — ${groupStatusText({ robloxUsername: saved.robloxUsername, robloxInGroup: inGroup })}`;
        }
        const payload = {
            embeds: [new EmbedBuilder()
                .setTitle('⏰ Pay Reminder — 2 Weeks Are Up')
                .setDescription(`It's been 2 weeks since you marked <@${f.memberId}> as **not in the group long enough**.\nThey should now be eligible for a group payout.\n\n💵 Amount: **${f.amount ?? '?'} R$**\n${usernameLine}\n\nPress **✅ Mark as Paid** once you've paid them — they'll get a DM.`)
                .setColor(0xF1C40F).setFooter({ text: FOOTER }).setTimestamp()],
            components: [new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`spay_followup_paid_${f._id}`).setLabel('✅ Mark as Paid').setStyle(ButtonStyle.Success))],
        };
        let delivered = false;
        try { const requester = await client.users.fetch(f.requesterId); await requester.send(payload); delivered = true; } catch {}
        if (!delivered) {
            const channel = await getReviewChannel(client);
            if (channel) await channel.send({ content: `<@${f.requesterId}>`, ...payload, allowedMentions: { users: [f.requesterId] } }).catch(() => {});
        }
        f.done = true;
        await f.save().catch(() => {});
        console.log(`[staffpay] Sent 2-week pay reminder for ${f.memberId} to ${f.requesterId}`);
    }
}

function dmPayBreakdown(record, period) {
    const s = record.sessions;
    const deductionLines = record.deductions.length ? record.deductions.map(d => `• ${d.label}: −${d.amount} R$`).join('\n') : 'None — great job! 🎉';
    const manualNote = record.overrideBy ? `\n\n⚠️ **This amount was adjusted by ${record.overrideBy}.**\n📝 Reason: ${record.overrideReason}` : '';
    return new EmbedBuilder()
        .setTitle(`💰 Your Session Pay${period?.name ? ` — ${period.name}` : ''}`)
        .setColor(record.isLOA ? 0x888888 : 0x9B59B6)
        .setDescription(`Hi <@${record.userId}>! Here is your session pay breakdown.${manualNote}\n\nOnce leadership has sent the payment, you'll get a follow-up message. 💜`)
        .addFields(
            { name: '✅ Sessions Hosted', value: `${s.hosted} × ${PAY_PER_SESSION} R$ = **${record.base} R$**`, inline: true },
            { name: '🚨 No-shows', value: `${s.noShows}${s.noShows ? ` (−${s.noShows * NO_SHOW_DEDUCTION} R$)` : ''}`, inline: true },
            { name: '📉 Deductions', value: clip(deductionLines), inline: false },
            { name: '✅ Final Pay', value: `**${record.finalPay} R$**`, inline: false },
            { name: '🎮 Roblox Username', value: !record.robloxUsername ? '*(not provided — contact HR Leadership)*'
                : record.robloxInGroup === false ? `${record.robloxUsername}\n❌ This account isn't in the Kavià Café group — join here so you can be paid: ${KAVIA_GROUP_LINK}`
                : record.robloxUsername, inline: false },
        )
        .setFooter({ text: FOOTER }).setTimestamp();
}

function deductionSelect(userId, name) {
    return {
        content: `Select a deduction for **${name}**:`,
        components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
            .setCustomId(`spay_deduction_pick_${userId}`)
            .setPlaceholder('Pick a deduction reason...')
            .addOptions(
                { label: 'No-show (missed a session)', value: 'No-show (missed a session)__10', description: '−10 R$', emoji: '🚨' },
                { label: 'Late to session',            value: 'Late to session__5',             description: '−5 R$',  emoji: '⏰' },
                { label: 'Left session early',         value: 'Left session early__5',          description: '−5 R$',  emoji: '🚪' },
                { label: 'Session not run properly',   value: 'Session not run properly__5',    description: '−5 R$',  emoji: '⚠️' },
                { label: 'Inactivity / low engagement', value: 'Inactivity / low engagement__10', description: '−10 R$', emoji: '💤' },
                { label: '✏️ Custom (enter manually)',  value: '__custom__',                     description: 'Type your own reason and amount' },
            ))],
        ephemeral: true,
    };
}

// Builds the pay review for a period and posts it in the review channel.
// Used by /pay-calculate and by the automatic run on the 1st. Returns a message for whoever started it.
async function runPayReview(client, { period, end, initiatorTag, pingRoleIds, progress }) {
    await loadSession();
    const guild = await client.guilds.fetch(STAFF_GUILD_ID).catch(() => null);
    if (!guild) return '❌ Could not reach the Staff Team server.';
    const byHost = await sessionsByHost(period.start, end);
    // Only people who hosted or no-showed get a card (cancelling early alone doesn't)
    const hostIds = Object.keys(byHost).filter(id => byHost[id].hosted.length || byHost[id].noShows.length);
    if (!hostIds.length) return (`ℹ️ Nobody hosted (or no-showed) a session in **${period.name}**, so there's no pay to review.`);

    const reviewChannel = await getReviewChannel(client);
    if (!reviewChannel) return ('❌ I couldn\'t find or create the review channel. Check I have **Manage Channels** in the Staff Team server.');

    if (progress) await progress(`⏳ Calculating session pay for **${hostIds.length}** staff member(s) for **${period.name}**...`);

    paySession = {};
    paySessionInitiator = initiatorTag;
    paySessionPeriod = { name: period.name, start: period.start, end };
    for (const id of hostIds) paySession[id] = await buildMemberRecord(client, guild, id, byHost[id]);
    // Sort: most paid first
    paySession = Object.fromEntries(Object.entries(paySession).sort((a, b) => b[1].finalPay - a[1].finalPay || a[1].displayName.localeCompare(b[1].displayName)));
    pendingRobloxRequests.clear();
    sessionLoaded = true;
    await saveSession();

    const records = Object.values(paySession);
    const totalPay = records.reduce((n, r) => n + r.finalPay, 0);
    const totalNoShows = records.reduce((n, r) => n + r.sessions.noShows, 0);
    await reviewChannel.send({
        content: pingRoleIds.map(r => `<@&${r}>`).join(' '),
        embeds: [new EmbedBuilder()
            .setTitle(`💰 Monthly Session Pay Review — ${period.name}`)
            .setDescription(
                `Pay has been calculated for **${records.length}** staff member(s) from <t:${Math.floor(new Date(period.start).getTime() / 1000)}:D> to <t:${Math.floor(end.getTime() / 1000)}:D>.\n\n` +
                `• **+${PAY_PER_SESSION} R$** for every session hosted\n• **−${NO_SHOW_DEDUCTION} R$** for every no-show (didn't confirm in time)\n• Cancelling ahead of time costs nothing · co-hosts aren't paid\n\n` +
                `Use **✏️ Override Pay**, **🏖️ Set LOA** or **➕ Add Deduction** to adjust a card, then press **✅ Finalize & Send DMs** at the bottom.`)
            .addFields(
                { name: '💵 Total (before changes)', value: `${totalPay} R$`, inline: true },
                { name: '✅ Sessions hosted', value: `${records.reduce((n, r) => n + r.sessions.hosted, 0)}`, inline: true },
                { name: '🚨 No-shows', value: `${totalNoShows}`, inline: true },
            )
            .setColor(0x9B59B6).setFooter({ text: `Started by ${initiatorTag}` }).setTimestamp()],
        allowedMentions: { roles: pingRoleIds },
    });

    let autoAsked = 0;
    const couldNotDm = [];
    for (let i = 0; i < records.length; i++) {
        const record = records[i];
        const reviewMsg = await reviewChannel.send({ embeds: [buildReviewEmbed(record, i, records.length)], components: [buildReviewButtons(record.userId, record.robloxUsername)] });
        // Ask anyone with pay owed and no username (or whose account isn't in the group)
        if (record.finalPay > 0 && (!record.robloxUsername || record.robloxInGroup === false)) {
            const sent = await sendRobloxRequest(client, record.userId, reviewChannel.id, reviewMsg.id);
            if (sent) {
                autoAsked++;
                await reviewMsg.edit({ components: [buildReviewButtons(record.userId, record.robloxInGroup === false ? null : record.robloxUsername)] }).catch(() => {});
            } else couldNotDm.push(`<@${record.userId}>`);
        }
    }
    await saveSession();

    await reviewChannel.send({
        embeds: [new EmbedBuilder().setTitle('📋 All Staff Listed Above')
            .setDescription('When every card looks right, press the button below to DM everyone their pay breakdown.').setColor(0x2ECC71)],
        components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('spay_finalize').setLabel('✅ Finalize & Send DMs').setStyle(ButtonStyle.Success))],
    });

    // Remember full months only, so a "this month so far" preview doesn't block the automatic run
    if (end >= period.end) await PayConfig.findOneAndUpdate({ key: 'staffpay' }, { lastRunMonth: period.name }, { upsert: true }).catch(() => {});
    return (
        `✅ Pay review for **${period.name}** posted in <#${reviewChannel.id}>! Review each card, then press **Finalize & Send DMs**.` +
        (autoAsked ? `\n🎮 Asked **${autoAsked}** staff member(s) for their Roblox username by DM — their cards update as they answer.` : '\n🎮 Everyone owed pay already has a saved Roblox username.') +
        (couldNotDm.length ? `\n⚠️ Couldn't DM (DMs closed): ${couldNotDm.join(', ')} — ask them directly, then use **🎮 Request Roblox Username** on their card.` : ''));
}

const expired = interaction => interaction.reply({ content: '❌ This pay review has ended or expired. Run `/pay-calculate` again.', ephemeral: true });

module.exports = {
    data: new SlashCommandBuilder()
        .setName('pay-calculate')
        .setDescription('Calculate monthly session pay for staff and post it for HR Leadership to review')
        .addStringOption(o => o.setName('month').setDescription('Which month to pay (default: last month)').setRequired(false)
            .addChoices({ name: 'Last month', value: 'last' }, { name: 'This month so far (preview)', value: 'this' })),

    monthToDate,
    PAY_PER_SESSION, NO_SHOW_DEDUCTION, PAY_START,

    async execute(interaction, client) {
        await interaction.deferReply({ ephemeral: true });
        if (!await isLeadership(client, interaction.user.id)) {
            return interaction.editReply('❌ Only **HR | Leadership** can run pay.');
        }
        const period = monthWindow(interaction.options.getString('month') === 'this' ? 0 : -1);
        const end = period.end > new Date() ? new Date() : period.end;
        if (end <= period.start) {
            return interaction.editReply(`❌ Session pay starts counting on <t:${Math.floor(PAY_START.getTime() / 1000)}:D>, so there's nothing to pay for **${period.name}** yet.`);
        }

        const result = await runPayReview(client, { period, end, initiatorTag: interaction.user.tag, pingRoleIds: [LEADERSHIP_ROLE_ID], progress: msg => interaction.editReply(msg) });
        return interaction.editReply(result);
    },

    async handleButton(interaction, client) {
        const id = interaction.customId;

        // Staff member pressed "Enter Roblox Username" in their DM → open the form right away
        if (id.startsWith('spay_roblox_enter_')) {
            const userId = id.replace('spay_roblox_enter_', '');
            if (interaction.user.id !== userId) return interaction.reply({ content: '❌ This button is for someone else.', ephemeral: true });
            return interaction.showModal(new ModalBuilder().setCustomId(`spay_roblox_modal_${userId}`).setTitle('🎮 Your Roblox Username')
                .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
                    .setCustomId('roblox_username').setLabel('Roblox username (not display name)')
                    .setStyle(TextInputStyle.Short).setPlaceholder('e.g. Connor_iRBLX').setMinLength(3).setMaxLength(20).setRequired(true))));
        }

        // Override form must also open instantly (no DB first)
        if (id.startsWith('spay_override_')) {
            const userId = id.replace('spay_override_', '');
            return interaction.showModal(new ModalBuilder().setCustomId(`spay_override_modal_${userId}`).setTitle('✏️ Override Pay Amount')
                .addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('new_amount').setLabel('New Pay Amount (R$)')
                        .setStyle(TextInputStyle.Short).setPlaceholder('e.g. 25').setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('override_reason').setLabel('Reason for override')
                        .setStyle(TextInputStyle.Paragraph).setPlaceholder('e.g. No-show was excused, hosted an extra event...').setRequired(true))));
        }

        // 2-week reminder → Mark as Paid for one member
        if (id.startsWith('spay_followup_paid_')) {
            await interaction.deferUpdate();
            const f = await PayFollowUp.findById(id.replace('spay_followup_paid_', '')).catch(() => null);
            if (!f) return interaction.followUp({ content: '❌ Couldn\'t find this reminder.', ephemeral: true });
            try {
                const user = await client.users.fetch(f.memberId);
                await user.send({ embeds: [new EmbedBuilder().setTitle('✅ You\'ve Been Paid! — Kavià Café Staff Team')
                    .setDescription(`Hi <@${f.memberId}>! Your scheduled session pay of **${f.amount ?? '?'} R$** has been sent. 💜`)
                    .setColor(0x2ECC71).setFooter({ text: FOOTER }).setTimestamp()] });
            } catch {}
            await interaction.message.edit({ components: [new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`spay_followup_done_${f._id}`).setLabel(`✅ Paid by ${interaction.user.username}`).setStyle(ButtonStyle.Success).setDisabled(true))] }).catch(() => {});
            return;
        }

        await loadSession();

        if (id.startsWith('spay_loa_')) {
            const userId = id.replace('spay_loa_', '');
            if (!paySession?.[userId]) return expired(interaction);
            await interaction.deferUpdate();
            Object.assign(paySession[userId], { isLOA: true, finalPay: 0, overrideBy: interaction.user.tag, overrideReason: 'LOA — payment withheld' });
            await saveSession();
            const records = Object.values(paySession);
            await interaction.message.edit({ embeds: [buildReviewEmbed(paySession[userId], records.findIndex(r => r.userId === userId), records.length)], components: [buildReviewButtons(userId, paySession[userId].robloxUsername)] })
                .catch(err => console.error('[staffpay] Could not update review card:', err.message));
            return;
        }

        if (id.startsWith('spay_roblox_')) {
            const userId = id.replace('spay_roblox_', '');
            if (!paySession?.[userId]) return expired(interaction);
            await interaction.deferReply({ ephemeral: true });
            const sent = await sendRobloxRequest(client, userId, interaction.channel.id, interaction.message.id);
            if (sent) {
                await saveSession();
                await interaction.message.edit({ components: [buildReviewButtons(userId, paySession[userId].robloxUsername)] }).catch(() => {});
                return interaction.editReply(`✅ DM sent to <@${userId}>! The card updates automatically once they enter their Roblox username.`);
            }
            return interaction.editReply(`❌ Couldn't DM <@${userId}> — they may have DMs disabled. You can ask them directly.`);
        }

        if (id.startsWith('spay_deduction_')) {
            const userId = id.replace('spay_deduction_', '');
            if (!paySession?.[userId]) return expired(interaction);
            return interaction.reply(deductionSelect(userId, paySession[userId].displayName));
        }

        if (id === 'spay_finalize') {
            if (!paySession) return expired(interaction);
            await interaction.deferUpdate();
            const records = Object.values(paySession);

            // Re-check group membership right now
            for (const r of records) {
                if (!r.robloxUsername) continue;
                if (r.robloxUserId) r.robloxInGroup = await checkKaviaGroup(r.robloxUserId);
                else { const res = await lookupRobloxUser(r.robloxUsername); r.robloxUserId = res.userId; r.robloxInGroup = res.status === 'ok' ? true : res.status === 'not_in_group' ? false : null; }
            }
            await saveSession();

            let dmSuccess = 0, dmFailed = 0;
            for (const r of records) {
                try { const user = await client.users.fetch(r.userId); await user.send({ embeds: [dmPayBreakdown(r, paySessionPeriod)] }); dmSuccess++; }
                catch { dmFailed++; }
            }

            const sections = buildPaySummarySections(records);
            const fields = [
                { name: '✅ DMs Sent', value: `${dmSuccess}`, inline: true },
                { name: '❌ DMs Failed', value: `${dmFailed}`, inline: true },
                { name: 'Started By', value: paySessionInitiator || 'Unknown', inline: true },
                { name: '❌ Not in Kavià Group', value: `${records.filter(r => r.robloxUsername && r.robloxInGroup === false).length}`, inline: true },
                { name: '🎮 No Username', value: `${records.filter(r => !r.robloxUsername && r.finalPay > 0).length}`, inline: true },
            ];
            const title = `📋 Session Pay Summary${paySessionPeriod?.name ? ` — ${paySessionPeriod.name}` : ''}`;

            try { await sendPaySummary(interaction.user, { title, color: 0x9B59B6, sections, fields, footer: FOOTER, components: buildFollowUpRows(records) }); }
            catch (e) { console.error('[staffpay] Could not DM summary to finalizer:', e.message); }

            const reviewChannel = await getReviewChannel(client);
            if (reviewChannel) {
                await sendPaySummary(reviewChannel, {
                    title: `${title} (Finalized)`, color: 0x2ECC71, sections, fields: fields.slice(0, 2),
                    footer: `Finalized by ${interaction.user.tag}`,
                    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('spay_mark_paid').setLabel('📨 Mark as Paid').setStyle(ButtonStyle.Success)), ...buildFollowUpRows(records)],
                });
            }
            await interaction.message.edit({ components: [] }).catch(() => {});
            return;
        }

        if (id === 'spay_mark_paid') {
            if (!paySession) return interaction.reply({ content: '❌ No active pay review — it may already be marked as paid.', ephemeral: true });
            const all = Object.values(paySession).filter(r => r.finalPay > 0);
            const onHold = all.filter(r => !canBePaid(r));
            return interaction.reply({
                content: `Are you sure you want to DM **${all.length - onHold.length}** staff member(s) that they've been paid?\n` +
                    (onHold.length ? `⚠️ **${onHold.length}** will be told their payment is **on hold** instead (no Roblox username or not in the group): ${onHold.map(r => `**${r.displayName}**`).join(', ')}\n` : '') +
                    '*(Anyone marked ⏳ not in the group long enough gets their scheduled date instead. Staff with 0 R$ aren\'t messaged.)*',
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId('spay_mark_paid_confirm').setLabel('✅ Yes, Mark All as Paid').setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId('spay_mark_paid_cancel').setLabel('❌ Cancel').setStyle(ButtonStyle.Secondary))],
                ephemeral: true,
            });
        }

        if (id === 'spay_mark_paid_cancel') return interaction.update({ content: '❌ Cancelled.', components: [] });

        if (id === 'spay_mark_paid_confirm') {
            if (!paySession) return interaction.update({ content: '❌ This pay review already ended.', components: [] });
            await interaction.deferUpdate();
            const records = Object.values(paySession).filter(r => r.finalPay > 0);
            const waiting = await PayFollowUp.find({ kind: 'group_wait', done: false, memberId: { $in: records.map(r => r.userId) } }).lean().catch(() => []);
            const waitingByMember = new Map(waiting.map(w => [w.memberId, w]));
            const heldNames = [];

            for (const r of records) {
                const user = await client.users.fetch(r.userId).catch(() => null);
                if (!canBePaid(r)) {
                    heldNames.push(`**${r.displayName}** (${r.finalPay} R$)`);
                    await PayFollowUp.findOneAndUpdate({ kind: 'username', memberId: r.userId, done: false },
                        { requesterId: interaction.user.id, amount: r.finalPay, createdAt: new Date() }, { upsert: true }).catch(() => {});
                    const reason = !r.robloxUsername ? 'we still need your **Roblox username**'
                        : `your Roblox account \`${r.robloxUsername}\` isn't in the **Kavià Café** group (join here: ${KAVIA_GROUP_LINK})`;
                    await user?.send({ embeds: [new EmbedBuilder().setTitle('⏸️ Payment On Hold — Kavià Café Staff Team')
                        .setDescription(`Hi <@${r.userId}>! Everyone else has been paid, but your **${r.finalPay} R$** session pay is on hold because ${reason}.\n\nPress **🎮 Enter Roblox Username** below (or reply with it). Once it checks out, leadership will be told to send your payment. 💜`)
                        .setColor(0xE67E22).setFooter({ text: FOOTER }).setTimestamp()], components: [buildRobloxEntryRow(r.userId)] }).catch(() => {});
                    continue;
                }
                const wait = waitingByMember.get(r.userId);
                if (wait) {
                    await user?.send({ embeds: [new EmbedBuilder().setTitle('⏳ Payment Scheduled — Kavià Café Staff Team')
                        .setDescription(`Hi <@${r.userId}>! Everyone else has been paid.\n\nRoblox only allows group payouts to members who've been in the group for **14 days**, so your **${r.finalPay} R$** is scheduled for **<t:${Math.floor(new Date(wait.dueAt).getTime() / 1000)}:D>**. 💜`)
                        .setColor(0xF1C40F).setFooter({ text: FOOTER }).setTimestamp()] }).catch(() => {});
                    continue;
                }
                const s = r.sessions;
                await user?.send({ embeds: [new EmbedBuilder().setTitle('✅ You\'ve Been Paid! — Kavià Café Staff Team').setColor(0x2ECC71)
                    .setDescription(`Hi <@${r.userId}>! Your session pay of **${r.finalPay} R$** has been sent. Thanks for hosting! 💜` +
                        (r.overrideBy ? `\n\n⚠️ *This amount was adjusted. Reason: ${r.overrideReason}*` : ''))
                    .addFields(
                        { name: '✅ Sessions Hosted', value: `${s.hosted}`, inline: true },
                        { name: '🚨 No-shows', value: `${s.noShows}`, inline: true },
                        { name: '💸 Amount Paid', value: `**${r.finalPay} R$**`, inline: true })
                    .setFooter({ text: FOOTER }).setTimestamp()] }).catch(() => {});
            }

            await interaction.editReply({ content: '✅ Done.', components: [new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('spay_mark_paid_done').setLabel(heldNames.length ? `✅ Paid — ${heldNames.length} on hold` : '✅ Paid — Everyone Notified').setStyle(ButtonStyle.Success).setDisabled(true))] }).catch(() => {});
            if (heldNames.length) {
                await interaction.followUp({ content: `⏸️ Not told they were paid (asked to fix their username instead): ${heldNames.join(', ')}\nYou'll get a DM with a **✅ Mark as Paid** button when each one sends a valid username.`, ephemeral: true }).catch(() => {});
            }
            // Disable the Mark as Paid button on the summary in the review channel
            try {
                const ch = await getReviewChannel(client);
                const msgs = await ch?.messages.fetch({ limit: 30 });
                const summary = msgs?.find(m => m.author.id === client.user.id && m.components?.[0]?.components?.some(c => c.customId === 'spay_mark_paid'));
                if (summary) await summary.edit({ components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId('spay_mark_paid_done').setLabel(`✅ Marked as paid by ${interaction.user.username}`).setStyle(ButtonStyle.Success).setDisabled(true)), ...summary.components.slice(1)] }).catch(() => {});
            } catch {}

            paySession = null; paySessionInitiator = null; paySessionPeriod = null;
            pendingRobloxRequests.clear();
            await saveSession();
            return;
        }
    },

    async handleSelectMenu(interaction, client) {
        const id = interaction.customId;

        if (id === 'spay_wait_select') {
            await interaction.deferReply({ ephemeral: true });
            const dueAt = new Date(Date.now() + GROUP_WAIT_MS);
            const dueTs = Math.floor(dueAt.getTime() / 1000);
            const lines = [];
            for (const value of interaction.values) {
                const [memberId, amountStr] = value.split('|');
                const amount = Number(amountStr);
                await PayFollowUp.findOneAndUpdate({ kind: 'group_wait', memberId, done: false },
                    { requesterId: interaction.user.id, amount, dueAt, createdAt: new Date() }, { upsert: true })
                    .catch(err => console.error('[staffpay] Failed to save 2-week reminder:', err));
                try {
                    const user = await client.users.fetch(memberId);
                    await user.send({ embeds: [new EmbedBuilder().setTitle('⏳ Payment Scheduled — Kavià Café Staff Team')
                        .setDescription(`Hi <@${memberId}>! Roblox only allows group payouts to members who've been in the group for **14 days**.\n\nYour **${amount} R$** session pay is scheduled for **<t:${dueTs}:D>**. Please stay in the Kavià Café group until then. 💜`)
                        .setColor(0xF1C40F).setFooter({ text: FOOTER }).setTimestamp()] });
                } catch {}
                lines.push(`• <@${memberId}> — ${amount} R$`);
            }
            return interaction.editReply(`⏳ Got it — I'll DM you on **<t:${dueTs}:F>** to pay:\n${lines.join('\n')}`);
        }

        if (id === 'spay_rerequest_select') {
            await interaction.deferReply({ ephemeral: true });
            await loadSession();
            const sentTo = [], failed = [];
            for (const value of interaction.values) {
                const [memberId] = value.split('|');
                let channelId = null, messageId = null;
                if (paySession?.[memberId]) {
                    const card = await findReviewCard(client, memberId);
                    if (card) { channelId = card.channel.id; messageId = card.id; }
                }
                if (!await sendRobloxRequest(client, memberId, channelId, messageId)) { failed.push(`<@${memberId}>`); continue; }
                await PayFollowUp.findOneAndUpdate({ kind: 'username', memberId, requesterId: interaction.user.id, done: false },
                    { createdAt: new Date() }, { upsert: true }).catch(() => {});
                sentTo.push(`<@${memberId}>`);
            }
            if (paySession) await saveSession();
            return interaction.editReply((sentTo.length ? `🎮 Asked for their Roblox username again: ${sentTo.join(', ')}\nI'll DM you when they answer.` : '') +
                (failed.length ? `\n⚠️ Couldn't DM (DMs closed): ${failed.join(', ')}` : '') || 'Nothing to do.');
        }

        if (id.startsWith('spay_deduction_pick_')) {
            const userId = id.replace('spay_deduction_pick_', '');
            const value = interaction.values[0];
            // "Custom" opens a form — must happen instantly, no DB first
            if (value === '__custom__') {
                return interaction.showModal(new ModalBuilder().setCustomId(`spay_deduction_modal_${userId}`).setTitle('➕ Custom Deduction')
                    .addComponents(
                        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('deduction_label').setLabel('Reason for deduction')
                            .setStyle(TextInputStyle.Short).setPlaceholder('e.g. Left session early').setRequired(true).setMaxLength(100)),
                        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('deduction_amount').setLabel('Amount to deduct (R$)')
                            .setStyle(TextInputStyle.Short).setPlaceholder('e.g. 5').setRequired(true))));
            }
            await loadSession();
            if (!paySession?.[userId]) return interaction.update({ content: '❌ This pay review has ended.', components: [] });
            const cut = value.lastIndexOf('__');
            const label = value.substring(0, cut);
            const amount = parseInt(value.substring(cut + 2), 10);
            if (!(amount > 0)) return interaction.update({ content: '❌ Invalid option.', components: [] });
            applyDeduction(paySession[userId], label, amount, interaction.user.tag);
            await saveSession();
            await interaction.update({ content: `✅ Deduction applied: **${label}** (−${amount} R$)`, components: [] });
            await updateReviewCard(client, userId);
        }
    },

    async handleModal(interaction, client) {
        const id = interaction.customId;

        if (id.startsWith('spay_roblox_modal_')) {
            const userId = id.replace('spay_roblox_modal_', '');
            await interaction.deferReply();
            const outcome = await acceptRobloxUsername(userId, interaction.fields.getTextInputValue('roblox_username'), client);
            if (!outcome.ok) return interaction.editReply(`${outcome.text}\nPress **🎮 Enter Roblox Username** again when you're ready.`);
            await interaction.editReply({ embeds: [usernameSavedEmbed(outcome.name, outcome.inGroup)] });
            await interaction.message?.edit({ components: [buildRobloxEntryRow(userId, '✅ Username Saved')] }).catch(() => {});
            return;
        }

        await loadSession();

        if (id.startsWith('spay_override_modal_')) {
            const userId = id.replace('spay_override_modal_', '');
            if (!paySession?.[userId]) return interaction.reply({ content: '❌ This pay review has ended.', ephemeral: true });
            const newAmount = parseInt(interaction.fields.getTextInputValue('new_amount'), 10);
            if (isNaN(newAmount) || newAmount < 0) return interaction.reply({ content: '❌ Please enter a whole number like 25.', ephemeral: true });
            await interaction.deferUpdate();
            Object.assign(paySession[userId], { finalPay: newAmount, overrideBy: interaction.user.tag, overrideReason: interaction.fields.getTextInputValue('override_reason'), isLOA: false });
            await saveSession();
            await updateReviewCard(client, userId); // opened from the card itself
            return;
        }

        if (id.startsWith('spay_deduction_modal_')) {
            const userId = id.replace('spay_deduction_modal_', '');
            if (!paySession?.[userId]) return interaction.reply({ content: '❌ This pay review has ended.', ephemeral: true });
            const label = interaction.fields.getTextInputValue('deduction_label');
            const amount = parseInt(interaction.fields.getTextInputValue('deduction_amount'), 10);
            if (!(amount > 0)) return interaction.reply({ content: '❌ Please enter a whole number like 5.', ephemeral: true });
            await interaction.deferUpdate();
            applyDeduction(paySession[userId], label, amount, interaction.user.tag);
            await saveSession();
            // Opened from the private dropdown: update that message through the interaction, then the real card
            await interaction.editReply({ content: `✅ Deduction applied: **${label}** (−${amount} R$)`, components: [] }).catch(() => {});
            await updateReviewCard(client, userId);
        }
    },

    // DM replies to a username request. Returns true if handled.
    async handleDM(message, client) {
        const content = message.content.trim();
        if (!/^@?[A-Za-z0-9_]{3,20}$/.test(content)) return false; // only things that look like a username
        await loadSession();
        if (!(await isAwaitingUsername(message.author.id))) return false;
        const outcome = await acceptRobloxUsername(message.author.id, content, client);
        if (!outcome.ok) {
            await message.reply(`${outcome.text}\nReply again with just your username, or press **🎮 Enter Roblox Username** on the message above.`).catch(() => {});
            return true;
        }
        await message.reply({ embeds: [usernameSavedEmbed(outcome.name, outcome.inGroup)] }).catch(() => {});
        return true;
    },

    startFollowUpLoop(client) {
        const run = () => {
            runFollowUps(client).catch(err => console.error('[staffpay] Follow-up check failed:', err));
            autoMonthlyRun(client).catch(err => console.error('[staffpay] Monthly auto-run failed:', err));
        };
        // Make sure #staff-pay-review exists right away (not only on the first pay run)
        getReviewChannel(client)
            .then(ch => console.log(ch ? `✅ Staff pay review channel ready: #${ch.name} (${ch.id})` : '⚠️ Staff pay review channel could not be created — the bot needs Manage Channels in the Staff Team server'))
            .catch(err => console.error('[staffpay] review channel check failed:', err.message));
        run();
        setInterval(run, FOLLOWUP_CHECK_MS);
        console.log('✅ Staff pay follow-up reminders running');
    },
};

// On the 1st of each month (from 10 AM New York time) post last month's pay review automatically.
// Checked every 15 minutes; if the bot was offline on the 1st it catches up as soon as it's back.
// Skipped if that month was already run (manually or automatically), or a review is still open.
async function autoMonthlyRun(client) {
    const ny = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
    if (ny.getDate() === 1 && ny.getHours() < AUTO_RUN_HOUR_ET) return;
    const period = monthWindow(-1);
    if (period.end <= period.start) return; // before pay started
    const cfg = await PayConfig.findOne({ key: 'staffpay' }).lean().catch(() => null);
    if (cfg?.lastRunMonth === period.name || cfg?.lastAutoAttempt === period.name) return;
    await PayConfig.findOneAndUpdate({ key: 'staffpay' }, { lastAutoAttempt: period.name }, { upsert: true }).catch(() => {});
    await loadSession();
    if (paySession) {
        console.log(`[staffpay] Auto-run for ${period.name} skipped — a pay review is still open`);
        const ch = await getReviewChannel(client);
        await ch?.send({ content: `<@&${BOT_PERMS_ROLE_ID}>`, allowedMentions: { roles: [BOT_PERMS_ROLE_ID] },
            embeds: [new EmbedBuilder().setTitle(`⏸️ ${period.name} pay not started`)
                .setDescription('The last pay review was never marked as paid, so I didn\'t start a new one. Finish it (**📨 Mark as Paid**), then run `/pay-calculate`.')
                .setColor(0xE67E22).setFooter({ text: FOOTER })] }).catch(() => {});
        return;
    }
    const result = await runPayReview(client, { period, end: period.end, initiatorTag: 'Automatic (1st of the month)', pingRoleIds: [BOT_PERMS_ROLE_ID] });
    console.log(`[staffpay] Auto-run for ${period.name}: ${result.split('\n')[0]}`);
    if (result.startsWith('ℹ️')) {
        const ch = await getReviewChannel(client);
        await ch?.send({ embeds: [new EmbedBuilder().setTitle(`💰 ${period.name} — no session pay`).setDescription(result).setColor(0x95A5A6).setFooter({ text: FOOTER })] }).catch(() => {});
    }
}

function applyDeduction(record, label, amount, byTag) {
    record.deductions.push({ label, amount });
    record.finalPay = Math.max(0, record.finalPay - amount);
    if (!record.overrideBy) { record.overrideBy = byTag; record.overrideReason = `Deduction added: ${label}`; }
}
