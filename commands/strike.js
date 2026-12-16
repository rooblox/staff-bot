const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, PermissionFlagsBits } = require('discord.js');
const { StaffRecord } = require('../db');

// ─────────────────────────────────────────────────────────────────────────────
// Shared discipline helpers — used by /strike, /warn, /terminate, /removediscipline
// and /viewdiscipline.
// ─────────────────────────────────────────────────────────────────────────────
const MAIN_GUILD_ID   = '1370892833182974035';   // Kavià Café
const STAFF_GUILD_ID  = '1372680943592280217';   // Kavià | Staff Team
const HR_GUILD_ID     = '1434556801096876034';   // Kavià | Human Resources
const HR_LEADERSHIP_ROLE_ID = '1439608585381478471';
const OWNERSHIP_ROLE_ID     = '1373883459948384359';   // Ownership (Staff Team server)
const PRESIDENTIAL_ROLE_ID  = '1417876876105486567';   // Presidential Team (Staff Team server)
const WARNINGS_BEFORE_STRIKE = 3;

async function fetchMember(client, guildId, userId) {
    const g = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
    return g ? await g.members.fetch(userId).catch(() => null) : null;
}

// Ownership: OWNERSHIP_IDS in Railway if set, else the Ownership role in the Staff Team server, or the main server's owner
async function isOwnership(client, userId) {
    if (process.env.OWNERSHIP_IDS) return process.env.OWNERSHIP_IDS.split(',').map(s => s.trim()).includes(userId);
    const staff = await fetchMember(client, STAFF_GUILD_ID, userId);
    if (staff?.roles.cache.has(OWNERSHIP_ROLE_ID)) return true;
    const main = client.guilds.cache.get(MAIN_GUILD_ID) || await client.guilds.fetch(MAIN_GUILD_ID).catch(() => null);
    return main?.ownerId === userId;
}

// Presidential member = has the Presidential Team role in the Staff Team server
async function isPresidential(client, userId) {
    const m = await fetchMember(client, STAFF_GUILD_ID, userId);
    return !!m?.roles.cache.has(PRESIDENTIAL_ROLE_ID);
}

// Their rank = highest displayed (hoisted) role in the Staff Team server, then HR server
async function getStaffRank(client, userId) {
    for (const gid of [STAFF_GUILD_ID, HR_GUILD_ID]) {
        const m = await fetchMember(client, gid, userId);
        if (!m) continue;
        const roles = [...m.roles.cache.values()].filter(r => r.id !== m.guild.id && !r.managed).sort((a, b) => b.position - a.position);
        const pick = roles.find(r => r.hoist) || roles[0];
        if (pick) return pick.name.replace(/^[\W_]+/, '').trim() || pick.name;
    }
    return 'Unknown';
}

// Highest role position — compared in the Staff Team server (or HR server) where both people are
async function compareRank(client, aId, bId) {
    for (const gid of [STAFF_GUILD_ID, HR_GUILD_ID]) {
        const [a, b] = await Promise.all([fetchMember(client, gid, aId), fetchMember(client, gid, bId)]);
        if (a && b) return a.roles.highest.position - b.roles.highest.position; // > 0 = a outranks b
    }
    return null; // can't compare
}

// Who can discipline whom.
// Ownership / Administrator: anyone.
// Everyone else must OUTRANK the person (higher top role in the Staff Team server), and:
//   • Presidential members: only other Presidential members can discipline them
//   • Staff: HR | Leadership, a bot-perms department role, or Presidential
async function canDiscipline(interaction, target) {
    const client = interaction.client;
    const me = interaction.user.id;
    if (target && target.id === me) return { ok: false, msg: '❌ You can\'t discipline yourself.' };
    if (target?.bot) return { ok: false, msg: '❌ That\'s a bot.' };
    const admin = interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
    const owner = await isOwnership(client, me);
    const targetPres = target ? await isPresidential(client, target.id) : false;
    if (admin || owner) return { ok: true, presidential: targetPres };
    if (target) {
        const diff = await compareRank(client, me, target.id);
        if (diff !== null && diff <= 0) return { ok: false, msg: '❌ You can only discipline people ranked **below** you.' };
    }
    if (targetPres) {
        return await isPresidential(client, me)
            ? { ok: true, presidential: true }
            : { ok: false, msg: '❌ Only higher-ranked Presidential members (or ownership) can discipline Presidential members.' };
    }
    const hrMember = await fetchMember(client, HR_GUILD_ID, me);
    if (hrMember?.roles.cache.has(HR_LEADERSHIP_ROLE_ID)) return { ok: true, presidential: false };
    if (await isPresidential(client, me)) return { ok: true, presidential: false };
    try {
        const { DEPARTMENTS } = require('./departments');
        for (const dept of Object.values(DEPARTMENTS || {})) {
            const m = dept.serverId ? await fetchMember(client, dept.serverId, me) : null;
            if (m?.roles.cache.has(dept.roleId)) return { ok: true, presidential: false };
        }
    } catch {}
    return { ok: false, msg: '❌ You don\'t have permission to discipline staff.' };
}

// Presidential discipline goes to #p-logs in the Staff Team server (or DMs ownership if that's missing);
// everything else to LOG_CHANNEL_ID.
async function sendDisciplineLog(client, presidential, payload) {
    if (presidential) {
        const g = client.guilds.cache.get(STAFF_GUILD_ID) || await client.guilds.fetch(STAFF_GUILD_ID).catch(() => null);
        const ch = g ? (g.channels.cache.find(c => c.name === 'p-logs') || (await g.channels.fetch().catch(() => null))?.find(c => c?.name === 'p-logs')) : null;
        if (ch?.isTextBased()) return ch.send(payload).catch(() => null);
        let owners = process.env.OWNERSHIP_IDS ? process.env.OWNERSHIP_IDS.split(',').map(s => s.trim()) : [];
        if (!owners.length && g) owners = [...((await g.members.list({ limit: 1000 }).catch(() => null)) || g.members.cache).values()].filter(m => m.roles.cache.has(OWNERSHIP_ROLE_ID)).map(m => m.id);
        if (!owners.length) owners = [(client.guilds.cache.get(MAIN_GUILD_ID) || await client.guilds.fetch(MAIN_GUILD_ID).catch(() => null))?.ownerId].filter(Boolean);
        for (const id of owners) { const u = await client.users.fetch(id).catch(() => null); await u?.send(payload).catch(() => {}); }
        return null;
    }
    const ch = process.env.LOG_CHANNEL_ID ? await client.channels.fetch(process.env.LOG_CHANNEL_ID).catch(() => null) : null;
    return ch?.isTextBased() ? ch.send(payload).catch(() => null) : null;
}

const ordinal = n => `${n}${[, 'st', 'nd', 'rd'][(n % 100 >> 3 ^ 1) && n % 10] || 'th'}`;

// ─────────────────────────────────────────────────────────────────────────────
// ✅ Acknowledge + 📝 Appeal on every warning / strike / termination / demotion DM
// The appeal is posted where the punishment was logged; staff Accept (removes it
// from their record) or Deny (stays, marked "appeal denied").
// ─────────────────────────────────────────────────────────────────────────────
const TYPE_ARR   = { warning: 'warnings', strike: 'strikes', termination: 'terminations', demotion: 'demotions' };
const TYPE_LABEL = { warning: 'Warning', strike: 'Strike', termination: 'Termination', demotion: 'Demotion' };
const STATUS_FIELD = '📬 Status';

function punishmentButtons(type, uid, eid, { appealable = true, acked = false, appealed = false } = {}) {
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`disc_ack_${type}_${uid}_${eid}`).setLabel(acked ? 'Acknowledged' : 'I acknowledge').setEmoji('✅').setStyle(ButtonStyle.Success).setDisabled(acked));
    if (appealable) row.addComponents(
        new ButtonBuilder().setCustomId(`disc_appeal_${type}_${uid}_${eid}`).setLabel(appealed ? 'Appeal sent' : 'Appeal').setEmoji('📝').setStyle(ButtonStyle.Secondary).setDisabled(appealed));
    return [row];
}

// Rewrites the "📬 Status" line on the original log message
async function setLogStatus(client, entry, text) {
    if (!entry?.logChannelId || !entry?.logMessageId) return;
    const ch = await client.channels.fetch(entry.logChannelId).catch(() => null);
    const msg = ch ? await ch.messages.fetch(entry.logMessageId).catch(() => null) : null;
    if (!msg?.embeds?.[0]) return;
    const e = EmbedBuilder.from(msg.embeds[0]);
    const fields = (e.data.fields || []).filter(f => f.name !== STATUS_FIELD);
    e.setFields(...fields, { name: STATUS_FIELD, value: text.slice(0, 1024) });
    await msg.edit({ embeds: [e], components: msg.components }).catch(() => {});
}

// Logs it, DMs them with the buttons, and remembers where both went
async function deliverPunishment(client, { type, target, record, entry, presidential = false, embed, dm, appealable = true, logChannel = null, extraComponents = [] }) {
    embed.addFields({ name: STATUS_FIELD, value: '⏳ Waiting for them to acknowledge' });
    const payload = { embeds: [embed], components: extraComponents };
    const logMsg = logChannel ? await logChannel.send(payload).catch(() => null) : await sendDisciplineLog(client, presidential, payload);
    const appealLine = appealable
        ? '\n\nPress **✅ I acknowledge** to confirm you\'ve read this. If you think it\'s unfair, press **📝 Appeal** — staff will review it.'
        : '\n\nPress **✅ I acknowledge** to confirm you\'ve read this.';
    const dmOk = await target.send({ content: (dm + appealLine).slice(0, 2000), components: punishmentButtons(type, target.id, entry._id, { appealable }) }).catch(() => null);
    entry.presidential = presidential;
    entry.appealable = appealable;
    entry.logChannelId = logMsg?.channelId || null;
    entry.logMessageId = logMsg?.id || null;
    entry.dmFailed = !dmOk;
    await record.save();
    if (!dmOk) await setLogStatus(client, entry, '📭 Couldn\'t DM them — their DMs are closed. Let them know another way.');
    return { logMsg, dmOk: !!dmOk };
}

async function findEntry(type, uid, eid) {
    const arr = TYPE_ARR[type];
    if (!arr) return {};
    const record = await StaffRecord.findById(uid);
    const entry = record?.[arr]?.id(eid);
    if (!entry) return { record };
    const idx = record[arr].filter(x => !x.removed || String(x._id) === String(eid)).findIndex(x => String(x._id) === String(eid)) + 1;
    return { record, entry, label: `${TYPE_LABEL[type]}${idx > 0 ? ` #${idx}` : ''}` };
}

// Every hour: anything not acknowledged after 48h gets flagged on its log
async function checkUnacknowledged(client) {
    const cutoff = Date.now() - 48 * 3600000;
    const records = await StaffRecord.find({}).catch(() => []);
    for (const record of records) {
        let changed = false;
        for (const arr of Object.values(TYPE_ARR)) {
            for (const entry of record[arr] || []) {
                if (!entry.logMessageId || entry.acknowledgedAt || entry.ackOverdue || entry.dmFailed || entry.removed) continue;
                if (new Date(entry.date).getTime() > cutoff) continue;
                entry.ackOverdue = true; changed = true;
                await setLogStatus(client, entry, entry.appealStatus === 'pending' ? '⚠️ Not acknowledged after 48 hours · 📝 Appeal pending' : '⚠️ Not acknowledged after 48 hours');
            }
        }
        if (changed) await record.save().catch(() => {});
    }
}

// Issues a strike (used by /strike and the "Strike them" button after 3 warnings)
async function issueStrike(client, { target, by, reason, proof = 'Not provided', presidential = false }) {
    const rank = await getStaffRank(client, target.id);
    let record = await StaffRecord.findById(target.id);
    if (!record) record = new StaffRecord({ _id: target.id, rank, strikes: [], terminations: [], blacklists: [], warnings: [] });
    record.rank = rank;
    record.strikes.push({ reason, proof, date: new Date().toISOString(), addedBy: { id: by.id, username: by.username }, removed: false });
    const entry = record.strikes[record.strikes.length - 1];
    const active = record.strikes.filter(s => !s.removed).length;

    await deliverPunishment(client, {
        type: 'strike', target, record, entry, presidential,
        dm: `# 📢 Strike notice\n\nGreetings, ${target}\n\nYou have received an official strike at **Kavià Café**. This is your **${ordinal(active)} strike**.\n\n> 🗒️ *Reason:* **${reason}**`,
        embed: new EmbedBuilder()
            .setTitle(presidential ? '🛑 Presidential Strike Issued' : '🛑 Staff Strike Issued')
            .setDescription('A strike has been issued to a staff member.')
            .setColor(0xE74C3C)
            .addFields(
                { name: '👮 Staff User', value: by.username },
                { name: '⚡ Staff Member Striked', value: `${target.username} (<@${target.id}>)` },
                { name: '🏷️ Rank', value: rank },
                { name: '📝 Reason', value: reason.slice(0, 1024) },
                { name: '📊 Current Strikes', value: String(active) },
                { name: '📎 Proof', value: proof.slice(0, 1024) })
            .setFooter({ text: 'Human Resources Department' }).setTimestamp(),
    });
    return { active, rank };
}

function appealReviewButtons(type, uid, eid) {
    return [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`disc_appok_${type}_${uid}_${eid}`).setLabel('Accept — remove it').setEmoji('✅').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`disc_appno_${type}_${uid}_${eid}`).setLabel('Deny').setEmoji('❌').setStyle(ButtonStyle.Danger))];
}

async function handleInteraction(interaction) {
    const id = interaction.customId;
    const client = interaction.client;

    // ── 🛑 "Strike them" after 3 warnings ──
    if (interaction.isButton() && id.startsWith('disc_warnstrike_')) {
        const userId = id.replace('disc_warnstrike_', '');
        const target = await client.users.fetch(userId).catch(() => null);
        if (!target) return interaction.reply({ content: '❌ User not found.', flags: 64 });
        return interaction.showModal(new ModalBuilder().setCustomId(`disc_warnstrikemodal_${userId}`).setTitle(`Strike ${target.username}`.slice(0, 45))
            .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason').setLabel('Reason')
                .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(900)
                .setValue(`Reached ${WARNINGS_BEFORE_STRIKE} active warnings`))));
    }
    if (interaction.isModalSubmit() && id.startsWith('disc_warnstrikemodal_')) {
        await interaction.deferReply({ flags: 64 });
        const target = await client.users.fetch(id.replace('disc_warnstrikemodal_', '')).catch(() => null);
        if (!target) return interaction.editReply({ content: '❌ User not found.' });
        const gate = await canDiscipline(interaction, target);
        if (!gate.ok) return interaction.editReply({ content: gate.msg });
        const { active } = await issueStrike(client, { target, by: interaction.user, reason: interaction.fields.getTextInputValue('reason'), presidential: gate.presidential });
        await interaction.message?.edit({ components: [] }).catch(() => {});
        return interaction.editReply({ content: `✅ ${target.tag} has been issued a strike (now **${active}** active).` });
    }

    const m = id.match(/^disc_(ack|appeal|appealmodal|appok|appno|appnomodal)_([a-z]+)_(\d+)_([a-f0-9]{24})$/);
    if (!m) return false;
    const [, action, type, uid, eid] = m;
    const { record, entry, label } = await findEntry(type, uid, eid);

    // ── In their DMs: ✅ I acknowledge ──
    if (action === 'ack') {
        if (interaction.user.id !== uid) return interaction.reply({ content: '❌ This isn\'t yours.', flags: 64 });
        if (!entry) return interaction.update({ components: [] });
        if (!entry.acknowledgedAt) {
            entry.acknowledgedAt = new Date();
            await record.save();
            const ts = `<t:${Math.floor(Date.now() / 1000)}:f>`;
            await setLogStatus(client, entry, `✅ Acknowledged ${ts}${entry.appealStatus === 'pending' ? ' · 📝 Appeal pending' : ''}`);
        }
        return interaction.update({ components: punishmentButtons(type, uid, eid, { appealable: entry.appealable !== false, acked: true, appealed: !!entry.appealStatus }) });
    }

    // ── In their DMs: 📝 Appeal → form ──
    if (action === 'appeal') {
        if (interaction.user.id !== uid) return interaction.reply({ content: '❌ This isn\'t yours.', flags: 64 });
        if (!entry || entry.removed) return interaction.reply({ content: '✅ This has already been removed from your record.' });
        if (entry.appealable === false) return interaction.reply({ content: '❌ This one can\'t be appealed.' });
        if (entry.appealStatus) return interaction.reply({ content: `You've already appealed this (**${entry.appealStatus}**). Each punishment can only be appealed once.` });
        return interaction.showModal(new ModalBuilder().setCustomId(`disc_appealmodal_${type}_${uid}_${eid}`).setTitle(`Appeal your ${TYPE_LABEL[type].toLowerCase()}`).addComponents(
            new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason').setLabel('Why should this be removed?')
                .setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(10).setMaxLength(1000)),
            new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('proof').setLabel('Proof (optional) — links or screenshots')
                .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(500))));
    }
    if (action === 'appealmodal') {
        await interaction.deferReply();
        if (!entry || entry.removed || entry.appealStatus) return interaction.editReply({ content: '❌ This can\'t be appealed anymore.' });
        entry.appealStatus = 'pending';
        entry.appealReason = interaction.fields.getTextInputValue('reason');
        entry.appealProof = interaction.fields.getTextInputValue('proof') || '';
        entry.appealAt = new Date();
        // Posted where the punishment was logged (as a reply to it)
        const ch = entry.logChannelId ? await client.channels.fetch(entry.logChannelId).catch(() => null) : null;
        const orig = ch && entry.logMessageId ? await ch.messages.fetch(entry.logMessageId).catch(() => null) : null;
        const payload = {
            embeds: [new EmbedBuilder().setColor(0x5865F2).setTitle(`📝 Appeal — ${label}`)
                .setDescription(`<@${uid}> is appealing their **${TYPE_LABEL[type].toLowerCase()}**. Accept removes it from their record. Deny keeps it and marks the appeal as denied.`)
                .addFields(
                    { name: '🗒️ Original reason', value: String(entry.reason || '—').slice(0, 1024) },
                    { name: '👮 Given by', value: entry.addedBy?.id ? `<@${entry.addedBy.id}>` : (entry.addedBy?.username || '—'), inline: true },
                    { name: '📅 Given', value: entry.date ? `<t:${Math.floor(new Date(entry.date).getTime() / 1000)}:d>` : '—', inline: true },
                    { name: '💬 Their appeal', value: entry.appealReason.slice(0, 1024) },
                    { name: '📎 Proof', value: (entry.appealProof || 'None').slice(0, 1024) })
                .setFooter({ text: 'The person who gave it can\'t review the appeal' }).setTimestamp()],
            components: appealReviewButtons(type, uid, eid),
        };
        const sent = orig ? await orig.reply(payload).catch(() => null) : ch ? await ch.send(payload).catch(() => null) : null;
        if (!sent) { entry.appealStatus = undefined; return interaction.editReply({ content: '❌ Your appeal couldn\'t be sent right now. Please open a ticket instead.' }); }
        entry.appealMessageId = sent.id;
        await record.save();
        await setLogStatus(client, entry, `${entry.acknowledgedAt ? `✅ Acknowledged <t:${Math.floor(new Date(entry.acknowledgedAt).getTime() / 1000)}:f> · ` : ''}📝 Appeal pending`);
        await interaction.message?.edit({ components: punishmentButtons(type, uid, eid, { appealable: true, acked: !!entry.acknowledgedAt, appealed: true }) }).catch(() => {});
        return interaction.editReply({ content: '✅ Your appeal was sent to staff. You\'ll get a DM when it\'s reviewed.' });
    }

    // ── Staff: ✅ Accept / ❌ Deny ──
    if (action === 'appok' || action === 'appno' || action === 'appnomodal') {
        if (!entry) return interaction.reply({ content: '❌ That record no longer exists.', flags: 64 });
        if (entry.appealStatus !== 'pending') return interaction.reply({ content: `This appeal was already **${entry.appealStatus || 'handled'}**.`, flags: 64 });
        if (entry.addedBy?.id === interaction.user.id) return interaction.reply({ content: '❌ You gave this one, so someone else has to review the appeal.', flags: 64 });
        const target = await client.users.fetch(uid).catch(() => null);
        const gate = await canDiscipline(interaction, target || { id: uid });
        if (!gate.ok) return interaction.reply({ content: gate.msg.replace('discipline', 'review appeals for'), flags: 64 });

        if (action === 'appno') {
            return interaction.showModal(new ModalBuilder().setCustomId(`disc_appnomodal_${type}_${uid}_${eid}`).setTitle('Deny appeal').addComponents(
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason').setLabel('Reason (sent to them — optional)')
                    .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(900))));
        }
        const accepted = action === 'appok';
        if (accepted) await interaction.deferUpdate(); else await interaction.deferUpdate().catch(() => {});
        const reviewReason = accepted ? '' : (interaction.fields.getTextInputValue('reason') || '');
        entry.appealStatus = accepted ? 'accepted' : 'denied';
        entry.appealReviewedBy = { id: interaction.user.id, username: interaction.user.username };
        entry.appealReviewReason = reviewReason;
        entry.appealReviewedAt = new Date();
        if (accepted) {
            entry.removed = true;
            entry.removedBy = interaction.user.id;
            entry.removedReason = 'Appeal accepted';
            entry.removedAt = new Date().toISOString();
        }
        await record.save();

        // The appeal message
        const msg = interaction.message;
        if (msg?.embeds?.[0]) {
            await msg.edit({ embeds: [EmbedBuilder.from(msg.embeds[0]).setColor(accepted ? 0x2ECC71 : 0xE74C3C)
                .setTitle(`${accepted ? '✅ Appeal accepted' : '❌ Appeal denied'} — ${label}`)
                .addFields({ name: accepted ? '✅ Accepted by' : '❌ Denied by', value: `${interaction.user}${reviewReason ? `\n> ${reviewReason.slice(0, 900)}` : ''}` })],
                components: [] }).catch(() => {});
        }
        // The original log
        await setLogStatus(client, entry, accepted
            ? `✅ Appeal accepted by ${interaction.user.username} — removed from their record`
            : `❌ Appealed but denied by ${interaction.user.username}${reviewReason ? ` — ${reviewReason.slice(0, 200)}` : ''}`);
        // Tell them
        await target?.send({ content: accepted
            ? `# ✅ Appeal accepted\n\nYour appeal for your **${TYPE_LABEL[type].toLowerCase()}** (*${String(entry.reason).slice(0, 200)}*) was **accepted**. It has been removed from your record.` +
              (type === 'demotion' && entry.oldRank ? `\n\nYour rank will be restored to **${entry.oldRank}**.` : '') +
              (type === 'termination' ? '\n\nPlease contact HR about rejoining the team.' : '')
            : `# ❌ Appeal denied\n\nYour appeal for your **${TYPE_LABEL[type].toLowerCase()}** (*${String(entry.reason).slice(0, 200)}*) was **denied**, so it stays on your record.` +
              (reviewReason ? `\n\n> ${reviewReason.slice(0, 900)}` : '') }).catch(() => {});
        const extra = accepted && type === 'demotion' && entry.oldRank ? `\n⚠️ Remember to give them back **${entry.oldRank}** (\`/changerank\`).`
            : accepted && type === 'termination' ? '\n⚠️ Their termination was removed — re-add their roles/rank if they\'re coming back.' : '';
        return interaction.followUp({ content: `${accepted ? '✅ Appeal accepted — removed from their record.' : '❌ Appeal denied — it stays on their record.'}${extra}`, flags: 64 });
    }
    return false;
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('strike')
        .setDescription('Issue a strike to a staff member')
        .addUserOption(option => option.setName('user').setDescription('Staff member to strike').setRequired(true))
        .addStringOption(option => option.setName('reason').setDescription('Reason for strike').setRequired(true))
        .addStringOption(option => option.setName('proof').setDescription('Proof (optional)').setRequired(false)),

    async execute(interaction) {
        await interaction.deferReply({ flags: 64 }).catch(() => {});
        try {
            const user = interaction.options.getUser('user');
            const gate = await canDiscipline(interaction, user);
            if (!gate.ok) return interaction.editReply({ content: gate.msg });
            const { active, rank } = await issueStrike(interaction.client, {
                target: user, by: interaction.user,
                reason: interaction.options.getString('reason'),
                proof: interaction.options.getString('proof') || 'Not provided',
                presidential: gate.presidential,
            });
            await interaction.editReply({ content: `✅ ${user.tag} (**${rank}**) has been issued a strike — **${active}** active.` });
        } catch (err) {
            console.error('Error in /strike command:', err);
            try { await interaction.editReply({ content: '❌ Error running command.' }); } catch {}
        }
    },

    // shared with /warn, /terminate, /removediscipline, /viewdiscipline
    canDiscipline, getStaffRank, isPresidential, isOwnership, sendDisciplineLog, issueStrike, ordinal,
    handleInteraction, WARNINGS_BEFORE_STRIKE, deliverPunishment, checkUnacknowledged, TYPE_LABEL,
};
