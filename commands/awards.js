// ─────────────────────────────────────────────────────────────────────────────
// /awards — award events with voting (Winter Awards, Summer Awards, Staff of the
// Month, …). Presidential Team runs everything from one private menu:
//   events → categories → open / close voting → live results → post winners.
// Members vote from a 🗳️ Vote button, one category at a time, privately.
// Everything is saved in MongoDB, so it all survives restarts.
// Each event keeps its own votes; copying categories into a new event starts fresh
// (no nominees or votes carried over).
// Component IDs start with awd_ and are routed here from index.js.
// ─────────────────────────────────────────────────────────────────────────────
const mongoose = require('mongoose');
const {
    SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
    StringSelectMenuBuilder, UserSelectMenuBuilder, ChannelSelectMenuBuilder, ChannelType,
    ModalBuilder, TextInputBuilder, TextInputStyle, PermissionFlagsBits,
} = require('discord.js');

// ── Database ──
const categorySchema = new mongoose.Schema({
    name:        { type: String, required: true },
    description: { type: String, default: '' },
    type:        { type: String, enum: ['options', 'member', 'nominees'], default: 'options' },
    options:     { type: [String], default: [] },   // 'options' type
    nomineeIds:  { type: [String], default: [] },   // 'nominees' type
});
const eventSchema = new mongoose.Schema({
    guildId:      { type: String, required: true, index: true },
    name:         { type: String, required: true },
    emoji:        { type: String, default: '🏆' },
    status:       { type: String, enum: ['draft', 'open', 'closed'], default: 'draft' },
    channelId:    { type: String, default: null },
    panelMessageId: { type: String, default: null },
    statsMessageId: { type: String, default: null },  // live vote stats post
    closesAt:     { type: Date, default: null },
    minDaysInServer: { type: Number, default: 0 },
    categories:   { type: [categorySchema], default: [] },
    createdBy:    { type: String, default: null },
    createdAt:    { type: Date, default: Date.now },
    openedAt:     { type: Date, default: null },
    closedAt:     { type: Date, default: null },
}, { versionKey: false });
const voteSchema = new mongoose.Schema({
    eventId:    { type: String, required: true },
    categoryId: { type: String, required: true },
    userId:     { type: String, required: true },
    choice:     { type: String, required: true },   // option text, or a member's user ID
    at:         { type: Date, default: Date.now },
}, { versionKey: false });
voteSchema.index({ eventId: 1, categoryId: 1, userId: 1 }, { unique: true });
const AwardEvent = mongoose.models.AwardEvent || mongoose.model('AwardEvent', eventSchema);
const AwardVote = mongoose.models.AwardVote || mongoose.model('AwardVote', voteSchema);

// Live vote stats are posted (and kept updated) here for the Presidential Team
const STATS_CHANNEL_ID = '1585490491536052284';

// ── Helpers ──
const TYPE_LABEL = { options: '📝 Options', member: '👥 Any member', nominees: '🎯 Nominees' };
const STATUS_LABEL = { draft: '📝 Draft (not open yet)', open: '🟢 Voting open', closed: '🔴 Voting closed' };
const ts = d => `<t:${Math.floor(new Date(d).getTime() / 1000)}:f>`;
const rel = d => `<t:${Math.floor(new Date(d).getTime() / 1000)}:R>`;

// Presidential Team (or above), Ownership, or server admins
function canManage(interaction) {
    const m = interaction.member;
    if (!m || !interaction.guild) return false;
    if (m.permissions?.has?.(PermissionFlagsBits.Administrator)) return true;
    const lead = interaction.guild.roles.cache.filter(r => /presidential|ownership/i.test(r.name));
    if (!lead.size) return false;
    if (lead.some(r => m.roles.cache.has(r.id))) return true;
    const lowest = Math.min(...lead.map(r => r.position));
    return m.roles.highest.position > lowest;
}

function choicesCount(c) {
    return c.type === 'options' ? c.options.length : c.type === 'nominees' ? c.nomineeIds.length : Infinity;
}
function categoryReady(c) { return c.type === 'member' || choicesCount(c) >= 2; }
function choiceLabel(c, choice) { return c.type === 'options' ? choice : `<@${choice}>`; }

// "3d", "12h", "90m", "2026-12-31 20:00" (Eastern), or "none"
function parseClose(text) {
    const t = String(text || '').trim().toLowerCase();
    if (!t || t === 'none' || t === 'no' || t === '-') return { value: null };
    const r = t.match(/^(\d+(?:\.\d+)?)\s*(d|h|m)\w*$/);
    if (r) {
        const ms = Number(r[1]) * ({ d: 864e5, h: 36e5, m: 6e4 })[r[2]];
        return { value: new Date(Date.now() + ms) };
    }
    const a = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ t](\d{1,2}):(\d{2}))?$/);
    if (a) {
        const [, y, mo, d, h = '20', mi = '00'] = a;
        // Treat as US Eastern: find the UTC offset for that date
        const guess = new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi));
        const et = new Date(guess.toLocaleString('en-US', { timeZone: 'America/New_York' }));
        const offset = guess.getTime() - et.getTime();
        const when = new Date(guess.getTime() + offset);
        if (when.getTime() <= Date.now()) return { error: 'That time is in the past.' };
        return { value: when };
    }
    return { error: 'Use something like `3d`, `12h`, `2026-12-31 20:00` (Eastern), or `none`.' };
}

async function tally(event) {
    const votes = await AwardVote.find({ eventId: String(event._id) }).lean();
    const byCat = new Map();
    for (const v of votes) {
        if (!byCat.has(v.categoryId)) byCat.set(v.categoryId, new Map());
        const m = byCat.get(v.categoryId);
        m.set(v.choice, (m.get(v.choice) || 0) + 1);
    }
    const voters = new Set(votes.map(v => v.userId)).size;
    return { byCat, voters, total: votes.length };
}

// ── Manager views (private) ──
async function eventListView(guildId, note) {
    const events = await AwardEvent.find({ guildId }).sort({ createdAt: -1 }).limit(25).lean();
    const embed = new EmbedBuilder().setColor(0xf1c40f).setTitle('🏆 Award Events')
        .setDescription((note ? `${note}\n\n` : '') + (events.length
            ? events.map(e => `${e.emoji} **${e.name}** — ${STATUS_LABEL[e.status]} · ${e.categories.length} categor${e.categories.length === 1 ? 'y' : 'ies'}`).join('\n')
            : '*No award events yet — press **New event** to start one.*'));
    const rows = [];
    if (events.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('awd_pick')
        .setPlaceholder('Open an event…')
        .addOptions(events.map(e => ({ label: e.name.slice(0, 100), value: String(e._id), emoji: e.emoji || '🏆',
            description: STATUS_LABEL[e.status].replace(/^\S+\s/, '') })))));
    rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('awd_new').setLabel('New event').setEmoji('➕').setStyle(ButtonStyle.Success)));
    return { content: null, embeds: [embed], components: rows };
}

async function eventView(event, note) {
    const id = String(event._id);
    const { byCat, voters } = event.status === 'draft' ? { byCat: new Map(), voters: 0 } : await tally(event);
    const lines = event.categories.map((c, i) => {
        const votes = [...(byCat.get(String(c._id))?.values() || [])].reduce((a, b) => a + b, 0);
        const ch = c.type === 'member' ? 'anyone in the server' : `${choicesCount(c)} choice${choicesCount(c) === 1 ? '' : 's'}`;
        return `**${i + 1}. ${c.name}** — ${TYPE_LABEL[c.type]} · ${ch}${categoryReady(c) ? '' : ' ⚠️ needs 2+'}${event.status !== 'draft' ? ` · ${votes} vote${votes === 1 ? '' : 's'}` : ''}`;
    });
    const embed = new EmbedBuilder().setColor(event.status === 'open' ? 0x57f287 : event.status === 'closed' ? 0xe74c3c : 0xf1c40f)
        .setTitle(`${event.emoji} ${event.name}`.slice(0, 256))
        .setDescription((note ? `${note}\n\n` : '') + (lines.length ? lines.join('\n').slice(0, 3800) : '*No categories yet — press **Add category**.*'))
        .addFields(
            { name: 'Status', value: STATUS_LABEL[event.status] + (event.status !== 'draft' ? ` · ${voters} voter${voters === 1 ? '' : 's'}` : ''), inline: true },
            { name: 'Voting channel', value: event.channelId ? `<#${event.channelId}>` : '*Not set*', inline: true },
            { name: 'Closes', value: event.closesAt ? `${ts(event.closesAt)} (${rel(event.closesAt)})` : '*Manually*', inline: true })
        .setFooter({ text: event.minDaysInServer ? `Voters must have been in the server ${event.minDaysInServer}+ days` : 'Anyone in the server can vote' });

    const rows = [];
    if (event.categories.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`awd_cat_${id}`)
        .setPlaceholder('Edit a category…')
        .addOptions(event.categories.slice(0, 25).map((c, i) => ({ label: `${i + 1}. ${c.name}`.slice(0, 100), value: String(c._id),
            description: TYPE_LABEL[c.type].replace(/^\S+\s/, '') })))));
    rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`awd_addcat_${id}`).setLabel('Add category').setEmoji('➕').setStyle(ButtonStyle.Success).setDisabled(event.categories.length >= 25),
        new ButtonBuilder().setCustomId(`awd_copy_${id}`).setLabel('Copy categories from…').setEmoji('📋').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`awd_channel_${id}`).setLabel('Voting channel').setEmoji('📢').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`awd_settings_${id}`).setLabel('Settings').setEmoji('⚙️').setStyle(ButtonStyle.Secondary)));
    rows.push(new ActionRowBuilder().addComponents(
        event.status === 'open'
            ? new ButtonBuilder().setCustomId(`awd_close_${id}`).setLabel('Close voting').setEmoji('🔴').setStyle(ButtonStyle.Danger)
            : new ButtonBuilder().setCustomId(`awd_open_${id}`).setLabel(event.status === 'closed' ? 'Reopen voting' : 'Open voting').setEmoji('🟢').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`awd_results_${id}`).setLabel('Results').setEmoji('📊').setStyle(ButtonStyle.Primary).setDisabled(event.status === 'draft'),
        new ButtonBuilder().setCustomId(`awd_winners_${id}`).setLabel('Post winners').setEmoji('🏆').setStyle(ButtonStyle.Primary).setDisabled(event.status === 'draft'),
        new ButtonBuilder().setCustomId(`awd_rename_${id}`).setLabel('Rename').setEmoji('✏️').setStyle(ButtonStyle.Secondary)));
    rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('awd_list').setLabel('All events').setEmoji('⬅️').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`awd_delete_${id}`).setLabel('Delete event').setEmoji('🗑️').setStyle(ButtonStyle.Danger)));
    return { content: null, embeds: [embed], components: rows };
}

function categoryView(event, cat, note) {
    const id = String(event._id), cid = String(cat._id);
    const choices = cat.type === 'options' ? cat.options.map((o, i) => `${i + 1}. ${o}`).join('\n')
        : cat.type === 'nominees' ? (cat.nomineeIds.length ? cat.nomineeIds.map(u => `• <@${u}>`).join('\n') : '*No nominees yet — press **Set nominees**.*')
        : 'Voters can pick **anyone in the server** (search box).';
    const embed = new EmbedBuilder().setColor(0xf1c40f).setTitle(`${event.emoji} ${event.name} · ${cat.name}`.slice(0, 256))
        .setDescription((note ? `${note}\n\n` : '') + (cat.description ? `*${cat.description}*\n\n` : '') + `**Type:** ${TYPE_LABEL[cat.type]}\n\n${choices}`.slice(0, 3900));
    const buttons = [new ButtonBuilder().setCustomId(`awd_editcat_${id}_${cid}`).setLabel(cat.type === 'options' ? 'Edit name & options' : 'Edit name').setEmoji('✏️').setStyle(ButtonStyle.Primary)];
    if (cat.type === 'nominees') buttons.push(new ButtonBuilder().setCustomId(`awd_nominees_${id}_${cid}`).setLabel('Set nominees').setEmoji('🎯').setStyle(ButtonStyle.Primary));
    buttons.push(
        new ButtonBuilder().setCustomId(`awd_delcat_${id}_${cid}`).setLabel('Remove').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`awd_back_${id}`).setLabel('Back').setEmoji('⬅️').setStyle(ButtonStyle.Secondary));
    return { content: null, embeds: [embed], components: [new ActionRowBuilder().addComponents(...buttons)] };
}

function categoryModal(customId, title, cat = {}, type) {
    const rows = [
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('Category name')
            .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(80).setValue(cat.name || '').setPlaceholder('e.g. Best Barista')),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Description (optional)')
            .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(200).setValue(cat.description || '').setPlaceholder('e.g. The barista who made every shift better')),
    ];
    if (type === 'options') rows.push(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('options')
        .setLabel('Choices — one per line (2 to 25)').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(2000)
        .setValue((cat.options || []).join('\n')).setPlaceholder('Christmas Update\nHalloween Update\nSummer Update')));
    return new ModalBuilder().setCustomId(customId).setTitle(title.slice(0, 45)).addComponents(...rows);
}

// ── Public voting panel ──
function panelPayload(event) {
    const id = String(event._id);
    const open = event.status === 'open';
    const embed = new EmbedBuilder().setColor(open ? 0x5865f2 : 0x95a5a6).setTitle(`${event.emoji} ${event.name}`.slice(0, 256))
        .setDescription(open
            ? `Voting is **open**! Press **Vote** to pick your favourites — it's private, one category at a time, and you can change your votes until voting closes.\n\n**Categories:**\n${event.categories.map(c => `• ${c.name}`).join('\n')}`.slice(0, 4000)
            : `Voting is **closed** — thanks to everyone who voted! Winners will be announced soon. 🏆`)
        .setFooter({ text: open && event.closesAt ? 'Voting closes' : `${event.categories.length} categories` });
    if (open && event.closesAt) embed.setTimestamp(new Date(event.closesAt));
    return { embeds: [embed], components: open ? [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`awd_vote_${id}`).setLabel('Vote').setEmoji('🗳️').setStyle(ButtonStyle.Success))] : [] };
}

async function updatePanel(client, event) {
    if (!event.channelId || !event.panelMessageId) return;
    const ch = await client.channels.fetch(event.channelId).catch(() => null);
    const msg = ch ? await ch.messages.fetch(event.panelMessageId).catch(() => null) : null;
    if (msg) await msg.edit(panelPayload(event)).catch(() => {});
}

// ── Voter step (private) ──
async function voteStep(event, i, userId, note) {
    const id = String(event._id);
    const cats = event.categories.filter(categoryReady);
    const cat = cats[i];
    const mine = await AwardVote.find({ eventId: id, userId }).lean();
    const myVote = cat ? mine.find(v => v.categoryId === String(cat._id)) : null;
    const done = cats.filter(c => mine.some(v => v.categoryId === String(c._id))).length;
    const embed = new EmbedBuilder().setColor(0x5865f2)
        .setTitle(`${event.emoji} ${event.name} · ${i + 1} of ${cats.length}`.slice(0, 256))
        .setDescription(`${note ? `${note}\n\n` : ''}## ${cat.name}\n${cat.description ? `*${cat.description}*\n` : ''}\n` +
            (myVote ? `✅ **Your vote:** ${choiceLabel(cat, myVote.choice)}` : '👉 *Pick your vote below.*'))
        .setFooter({ text: `${done}/${cats.length} categories voted · you can change votes until voting closes` });

    let picker;
    if (cat.type === 'member') {
        picker = new UserSelectMenuBuilder().setCustomId(`awd_v_${id}_${i}`).setPlaceholder('Search for a member…').setMinValues(1).setMaxValues(1);
        if (myVote) picker.setDefaultUsers(myVote.choice);
    } else {
        const opts = cat.type === 'options'
            ? cat.options.map((o, k) => ({ label: o.slice(0, 100), value: `o${k}`, default: myVote?.choice === o }))
            : cat.nomineeIds.map(u => ({ label: u, value: u, default: myVote?.choice === u }));
        picker = new StringSelectMenuBuilder().setCustomId(`awd_v_${id}_${i}`).setPlaceholder('Pick your vote…').addOptions(opts.slice(0, 25));
    }
    const nav = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`awd_vn_${id}_${i - 1}`).setLabel('Back').setEmoji('⬅️').setStyle(ButtonStyle.Secondary).setDisabled(i === 0),
        i < cats.length - 1
            ? new ButtonBuilder().setCustomId(`awd_vn_${id}_${i + 1}`).setLabel('Next').setEmoji('➡️').setStyle(ButtonStyle.Primary)
            : new ButtonBuilder().setCustomId(`awd_vdone_${id}`).setLabel('Done').setEmoji('✅').setStyle(ButtonStyle.Success));
    return { content: null, embeds: [embed], components: [new ActionRowBuilder().addComponents(picker), nav] };
}

// Nominee names for the dropdown (labels can't be mentions)
async function withNomineeNames(guild, payload, event, i) {
    const cat = event.categories.filter(categoryReady)[i];
    if (cat?.type !== 'nominees') return payload;
    const row = payload.components[0];
    const select = row.components[0];
    const opts = await Promise.all(cat.nomineeIds.map(async u => {
        const m = await guild.members.fetch(u).catch(() => null);
        return { id: u, name: m ? (m.displayName || m.user.username) : `Unknown (${u})` };
    }));
    select.setOptions(opts.map(o => ({ label: o.name.slice(0, 100), value: o.id,
        default: select.options.find(x => x.data.value === o.id)?.data.default || false })));
    return payload;
}

async function eligible(interaction, event) {
    if (event.minDaysInServer) {
        const joined = interaction.member?.joinedTimestamp || Date.now();
        const days = (Date.now() - joined) / 864e5;
        if (days < event.minDaysInServer) return `🕒 You need to have been in the server for **${event.minDaysInServer} days** to vote.`;
    }
    return null;
}

async function resultsEmbeds(event, live = false) {
    const { byCat, voters } = await tally(event);
    const fields = event.categories.map(c => {
        const counts = [...(byCat.get(String(c._id)) || new Map()).entries()].sort((a, b) => b[1] - a[1]);
        const total = counts.reduce((a, [, n]) => a + n, 0);
        const lines = counts.slice(0, 8).map(([choice, n], k) => `${['🥇', '🥈', '🥉'][k] || '▫️'} ${choiceLabel(c, choice)} — **${n}** (${Math.round(n / total * 100)}%)`);
        return { name: `${c.name} · ${total} vote${total === 1 ? '' : 's'}`.slice(0, 256), value: (lines.join('\n') || '*No votes yet*').slice(0, 1024) };
    });
    const embeds = [];
    for (let k = 0; k < Math.max(1, fields.length); k += 20) {
        embeds.push(new EmbedBuilder().setColor(0xf1c40f)
            .setTitle(k === 0 ? `📊 ${event.emoji} ${event.name} — ${live ? 'live votes' : 'results (private)'}`.slice(0, 256) : '📊 (continued)')
            .setDescription(k === 0 ? `**${voters}** voter${voters === 1 ? '' : 's'} · ${STATUS_LABEL[event.status]}` +
                (live && event.closesAt && event.status === 'open' ? ` · closes ${rel(event.closesAt)}` : '') : null)
            .addFields(fields.slice(k, k + 20)));
    }
    if (live) embeds[embeds.length - 1].setFooter({ text: 'Updates live as people vote · last update' }).setTimestamp(new Date());
    return embeds.slice(0, 10);
}

async function winnerEmbed(event, cat) {
    const { byCat } = await tally(event);
    const counts = [...(byCat.get(String(cat._id)) || new Map()).entries()].sort((a, b) => b[1] - a[1]);
    const embed = new EmbedBuilder().setColor(0xf1c40f).setTitle(`🏆 ${cat.name}`.slice(0, 256));
    if (!counts.length) return embed.setDescription('*No votes in this category.*');
    const top = counts[0][1];
    const winners = counts.filter(([, n]) => n === top).map(([c]) => choiceLabel(cat, c));
    return embed.setDescription(`${winners.length > 1 ? "**It's a tie!**\n" : ''}${winners.map(w => `🥇 ${w}`).join('\n')}` +
        (cat.description ? `\n\n*${cat.description}*` : ''))
        .setFooter({ text: `${event.emoji} ${event.name}` });
}

// ── Live stats post ──
// One message per event in STATS_CHANNEL_ID, edited as votes come in (batched every ~10s)
const statsTimers = new Map();
async function updateStats(client, eventId) {
    const event = await AwardEvent.findById(eventId).catch(() => null);
    const ch = await client.channels.fetch(STATS_CHANNEL_ID).catch(() => null);
    if (!ch?.isTextBased()) return;
    if (!event) return;
    const payload = { embeds: await resultsEmbeds(event, true), allowedMentions: { parse: [] } };
    const old = event.statsMessageId ? await ch.messages.fetch(event.statsMessageId).catch(() => null) : null;
    if (old) { await old.edit(payload).catch(() => {}); return; }
    const msg = await ch.send(payload).catch(err => { console.error('[awards] stats post failed:', err.message); return null; });
    if (msg) await AwardEvent.updateOne({ _id: event._id }, { $set: { statsMessageId: msg.id } }).catch(() => {});
}
function queueStats(client, eventId, now = false) {
    const key = String(eventId);
    if (statsTimers.has(key)) { if (!now) return; clearTimeout(statsTimers.get(key)); }
    statsTimers.set(key, setTimeout(() => { statsTimers.delete(key); updateStats(client, key).catch(() => {}); }, now ? 500 : 10000));
}
async function markStatsDeleted(client, event) {
    if (!event.statsMessageId) return;
    const ch = await client.channels.fetch(STATS_CHANNEL_ID).catch(() => null);
    const msg = ch ? await ch.messages.fetch(event.statsMessageId).catch(() => null) : null;
    if (msg) await msg.edit({ embeds: [new EmbedBuilder().setColor(0x95a5a6).setTitle(`🗑️ ${event.name} — deleted`)
        .setDescription('This award event and its votes were deleted.')] }).catch(() => {});
}

// ── Auto-close ──
let ticker = null;
function startAwardsTicker(client) {
    if (ticker) return;
    ticker = setInterval(async () => {
        const due = await AwardEvent.find({ status: 'open', closesAt: { $ne: null, $lte: new Date() } }).catch(() => []);
        for (const e of due) {
            e.status = 'closed'; e.closedAt = new Date();
            await e.save().catch(() => {});
            await updatePanel(client, e);
            queueStats(client, e._id, true);
            console.log(`[awards] auto-closed "${e.name}"`);
        }
    }, 60 * 1000);
}

// ── Slash command ──
module.exports = {
    data: new SlashCommandBuilder().setName('awards').setDescription('Manage award events and voting (Presidential Team)'),

    async execute(interaction) {
        if (!canManage(interaction)) return interaction.reply({ content: '🔒 Only the Presidential Team can manage awards.', flags: 64 });
        startAwardsTicker(interaction.client);
        return interaction.reply({ ...(await eventListView(interaction.guildId)), flags: 64 });
    },

    startAwardsTicker,
    AwardEvent, AwardVote,

    // Returns true when it handled the interaction
    async handleInteraction(interaction, client) {
        const id = interaction.customId || '';
        if (!id.startsWith('awd_')) return false;
        const parts = id.split('_');           // awd_<action>_<eventId>[_<x>]
        const action = parts[1];
        const voterActions = ['vote', 'v', 'vn', 'vdone'];

        // ── Voting (anyone) ──
        if (voterActions.includes(action)) {
            const event = await AwardEvent.findById(parts[2]).catch(() => null);
            const reply = p => (interaction.isButton() && action === 'vote') ? interaction.reply({ ...p, flags: 64 }) : interaction.update(p);
            if (!event || event.status !== 'open') return reply({ content: '🔴 Voting for this event is closed.', embeds: [], components: [] }), true;
            const cats = event.categories.filter(categoryReady);
            if (!cats.length) return reply({ content: 'There is nothing to vote on yet.', embeds: [], components: [] }), true;
            const notOk = await eligible(interaction, event);
            if (notOk) return reply({ content: notOk, embeds: [], components: [] }), true;

            if (action === 'vdone') {
                const mine = await AwardVote.countDocuments({ eventId: String(event._id), userId: interaction.user.id });
                return interaction.update({ content: null, components: [], embeds: [new EmbedBuilder().setColor(0x57f287)
                    .setTitle(`${event.emoji} Thanks for voting!`)
                    .setDescription(`You voted in **${mine}/${cats.length}** categories. Press **Vote** again any time before voting closes to change your picks.`)] }), true;
            }

            let i = action === 'vote' ? 0 : Math.max(0, Math.min(cats.length - 1, Number(parts[3]) || 0));
            let note = null;
            if (action === 'v') {
                const cat = cats[i];
                let choice = interaction.values[0];
                if (cat.type === 'options') choice = cat.options[Number(String(choice).slice(1))];
                if (cat.type === 'member') {
                    const u = interaction.users?.first();
                    if (u?.bot) note = "🤖 You can't vote for a bot.";
                    else if (choice === interaction.user.id) note = "🙃 You can't vote for yourself.";
                }
                if (!note && choice) {
                    await AwardVote.updateOne({ eventId: String(event._id), categoryId: String(cat._id), userId: interaction.user.id },
                        { $set: { choice, at: new Date() } }, { upsert: true });
                    queueStats(client, event._id);
                    if (i < cats.length - 1) { i += 1; note = `✅ Saved your vote for **${cat.name}**.`; }
                    else note = `✅ Saved your vote for **${cat.name}** — press **Done** to finish.`;
                }
            }
            const payload = await withNomineeNames(interaction.guild, await voteStep(event, i, interaction.user.id, note), event, i);
            await reply(payload);
            return true;
        }

        // ── Everything else is managers only ──
        if (!canManage(interaction)) {
            await interaction.reply({ content: '🔒 Only the Presidential Team can manage awards.', flags: 64 }).catch(() => {});
            return true;
        }
        startAwardsTicker(client);
        const getEvent = async () => {
            const e = await AwardEvent.findById(parts[2]).catch(() => null);
            if (!e || e.guildId !== interaction.guildId) { await interaction.update(await eventListView(interaction.guildId, '❌ That event no longer exists.')).catch(() => {}); return null; }
            return e;
        };

        // Event list / new event
        if (action === 'list') return interaction.update(await eventListView(interaction.guildId)), true;
        if (action === 'pick') {
            const e = await AwardEvent.findById(interaction.values[0]).catch(() => null);
            return interaction.update(e ? await eventView(e) : await eventListView(interaction.guildId, '❌ Not found.')), true;
        }
        if (action === 'new') {
            return interaction.showModal(new ModalBuilder().setCustomId('awd_newmodal').setTitle('New award event').addComponents(
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('Event name')
                    .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(60).setPlaceholder('e.g. Winter Awards 2026')),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('emoji').setLabel('Emoji (optional)')
                    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(10).setPlaceholder('❄️')))), true;
        }
        if (action === 'newmodal') {
            const name = interaction.fields.getTextInputValue('name').trim();
            const emoji = interaction.fields.getTextInputValue('emoji').trim() || '🏆';
            const e = await AwardEvent.create({ guildId: interaction.guildId, name, emoji, createdBy: interaction.user.id });
            return interaction.update(await eventView(e, `✅ Created **${name}**. Add categories, pick a voting channel, then press **Open voting**.`)), true;
        }

        // Event-level actions
        if (action === 'back') { const e = await getEvent(); if (e) await interaction.update(await eventView(e)); return true; }

        if (action === 'rename') {
            const e = await getEvent(); if (!e) return true;
            return interaction.showModal(new ModalBuilder().setCustomId(`awd_renamemodal_${e._id}`).setTitle('Rename event').addComponents(
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('Event name').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(60).setValue(e.name)),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('emoji').setLabel('Emoji').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(10).setValue(e.emoji || '')))), true;
        }
        if (action === 'renamemodal') {
            const e = await getEvent(); if (!e) return true;
            e.name = interaction.fields.getTextInputValue('name').trim();
            e.emoji = interaction.fields.getTextInputValue('emoji').trim() || '🏆';
            await e.save(); await updatePanel(client, e);
            return interaction.update(await eventView(e, '✅ Renamed.')), true;
        }

        if (action === 'addcat') {
            const e = await getEvent(); if (!e) return true;
            return interaction.update({ content: null, components: [new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`awd_addtype_${e._id}_options`).setLabel('Options').setEmoji('📝').setStyle(ButtonStyle.Primary),
                new ButtonBuilder().setCustomId(`awd_addtype_${e._id}_member`).setLabel('Any member').setEmoji('👥').setStyle(ButtonStyle.Primary),
                new ButtonBuilder().setCustomId(`awd_addtype_${e._id}_nominees`).setLabel('Nominees').setEmoji('🎯').setStyle(ButtonStyle.Primary),
                new ButtonBuilder().setCustomId(`awd_back_${e._id}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary))],
                embeds: [new EmbedBuilder().setColor(0xf1c40f).setTitle('➕ What kind of category?')
                    .setDescription('**📝 Options** — you type the choices (e.g. Best Update: Christmas / Halloween / Summer)\n' +
                        '**👥 Any member** — voters pick anyone in the server with a search box (e.g. Funniest Member)\n' +
                        '**🎯 Nominees** — you pick 2–25 members, voters choose between them (e.g. Best Barista)')] }), true;
        }
        if (action === 'addtype') {
            const type = parts[3];
            return interaction.showModal(categoryModal(`awd_addmodal_${parts[2]}_${type}`, 'Add category', {}, type)), true;
        }
        if (action === 'addmodal') {
            const e = await getEvent(); if (!e) return true;
            const type = parts[3];
            const cat = { name: interaction.fields.getTextInputValue('name').trim(),
                description: interaction.fields.getTextInputValue('description').trim(), type, options: [], nomineeIds: [] };
            if (type === 'options') {
                cat.options = [...new Set(interaction.fields.getTextInputValue('options').split('\n').map(s => s.trim()).filter(Boolean))].slice(0, 25);
                if (cat.options.length < 2) return interaction.update(await eventView(e, '❌ Options categories need at least **2** choices (one per line).')), true;
            }
            e.categories.push(cat);
            await e.save();
            const saved = e.categories[e.categories.length - 1];
            if (e.status === 'open') { await updatePanel(client, e); queueStats(client, e._id); }
            return interaction.update(categoryView(e, saved, `✅ Added **${cat.name}**.${type === 'nominees' ? ' Now press **Set nominees**.' : ''}`)), true;
        }

        if (action === 'cat') {
            const e = await getEvent(); if (!e) return true;
            const cat = e.categories.id(interaction.values[0]);
            return interaction.update(cat ? categoryView(e, cat) : await eventView(e, '❌ Category not found.')), true;
        }
        if (action === 'editcat') {
            const e = await getEvent(); if (!e) return true;
            const cat = e.categories.id(parts[3]); if (!cat) return interaction.update(await eventView(e, '❌ Category not found.')), true;
            return interaction.showModal(categoryModal(`awd_editmodal_${e._id}_${cat._id}`, 'Edit category', cat, cat.type)), true;
        }
        if (action === 'editmodal') {
            const e = await getEvent(); if (!e) return true;
            const cat = e.categories.id(parts[3]); if (!cat) return interaction.update(await eventView(e, '❌ Category not found.')), true;
            cat.name = interaction.fields.getTextInputValue('name').trim();
            cat.description = interaction.fields.getTextInputValue('description').trim();
            let note = '✅ Saved.';
            if (cat.type === 'options') {
                const opts = [...new Set(interaction.fields.getTextInputValue('options').split('\n').map(s => s.trim()).filter(Boolean))].slice(0, 25);
                if (opts.length < 2) return interaction.update(categoryView(e, cat, '❌ Needs at least **2** choices.')), true;
                const removed = cat.options.filter(o => !opts.includes(o));
                cat.options = opts;
                if (removed.length) {
                    const r = await AwardVote.deleteMany({ eventId: String(e._id), categoryId: String(cat._id), choice: { $in: removed } });
                    if (r.deletedCount) note += ` ${r.deletedCount} vote${r.deletedCount === 1 ? '' : 's'} for removed choices were cleared.`;
                }
            }
            await e.save(); if (e.status === 'open') { await updatePanel(client, e); queueStats(client, e._id); }
            return interaction.update(categoryView(e, cat, note)), true;
        }
        if (action === 'nominees') {
            const e = await getEvent(); if (!e) return true;
            const cat = e.categories.id(parts[3]); if (!cat) return interaction.update(await eventView(e, '❌ Category not found.')), true;
            const sel = new UserSelectMenuBuilder().setCustomId(`awd_nompick_${e._id}_${cat._id}`).setPlaceholder('Pick 2–25 nominees…').setMinValues(2).setMaxValues(25);
            if (cat.nomineeIds.length) sel.setDefaultUsers(...cat.nomineeIds.slice(0, 25));
            return interaction.update({ ...categoryView(e, cat, '🎯 Pick the nominees below (2–25). Picking again replaces the list.'),
                components: [new ActionRowBuilder().addComponents(sel), new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`awd_catback_${e._id}_${cat._id}`).setLabel('Done').setEmoji('✅').setStyle(ButtonStyle.Success))] }), true;
        }
        if (action === 'nompick') {
            const e = await getEvent(); if (!e) return true;
            const cat = e.categories.id(parts[3]); if (!cat) return interaction.update(await eventView(e, '❌ Category not found.')), true;
            const ids = interaction.values.filter(u => !interaction.users.get(u)?.bot);
            const removed = cat.nomineeIds.filter(u => !ids.includes(u));
            cat.nomineeIds = ids;
            await e.save();
            let note = `✅ ${ids.length} nominee${ids.length === 1 ? '' : 's'} saved.`;
            if (e.status !== 'draft') queueStats(client, e._id);
            if (removed.length) {
                const r = await AwardVote.deleteMany({ eventId: String(e._id), categoryId: String(cat._id), choice: { $in: removed } });
                if (r.deletedCount) note += ` ${r.deletedCount} vote${r.deletedCount === 1 ? '' : 's'} for removed nominees were cleared.`;
            }
            return interaction.update(categoryView(e, cat, note)), true;
        }
        if (action === 'catback') {
            const e = await getEvent(); if (!e) return true;
            const cat = e.categories.id(parts[3]);
            return interaction.update(cat ? categoryView(e, cat) : await eventView(e)), true;
        }
        if (action === 'delcat') {
            const e = await getEvent(); if (!e) return true;
            const cat = e.categories.id(parts[3]); if (!cat) return interaction.update(await eventView(e)), true;
            const name = cat.name;
            e.categories.pull(cat._id);
            await e.save();
            await AwardVote.deleteMany({ eventId: String(e._id), categoryId: String(parts[3]) });
            if (e.status !== 'draft') { if (e.status === 'open') await updatePanel(client, e); queueStats(client, e._id); }
            return interaction.update(await eventView(e, `🗑️ Removed **${name}** (and its votes).`)), true;
        }

        if (action === 'copy') {
            const e = await getEvent(); if (!e) return true;
            const others = await AwardEvent.find({ guildId: e.guildId, _id: { $ne: e._id }, 'categories.0': { $exists: true } }).sort({ createdAt: -1 }).limit(25).lean();
            if (!others.length) return interaction.update(await eventView(e, 'ℹ️ There are no other events with categories to copy from.')), true;
            return interaction.update({ content: null, embeds: [new EmbedBuilder().setColor(0xf1c40f).setTitle('📋 Copy categories from…')
                .setDescription(`Copies the categories (names, descriptions, option lists) into **${e.name}**.\nNominees and votes are **not** copied, so it starts fresh.`)],
                components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`awd_copypick_${e._id}`).setPlaceholder('Pick an event…')
                    .addOptions(others.map(o => ({ label: o.name.slice(0, 100), value: String(o._id), emoji: o.emoji || '🏆', description: `${o.categories.length} categories` })))),
                    new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`awd_back_${e._id}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary))] }), true;
        }
        if (action === 'copypick') {
            const e = await getEvent(); if (!e) return true;
            const src = await AwardEvent.findById(interaction.values[0]).lean().catch(() => null);
            if (!src) return interaction.update(await eventView(e, '❌ Not found.')), true;
            const have = new Set(e.categories.map(c => c.name.toLowerCase()));
            let added = 0;
            for (const c of src.categories) {
                if (have.has(c.name.toLowerCase()) || e.categories.length >= 25) continue;
                e.categories.push({ name: c.name, description: c.description, type: c.type, options: c.options || [], nomineeIds: [] });
                added++;
            }
            await e.save(); if (e.status === 'open') { await updatePanel(client, e); queueStats(client, e._id); }
            const needNominees = e.categories.filter(c => c.type === 'nominees' && c.nomineeIds.length < 2).length;
            return interaction.update(await eventView(e, `📋 Copied **${added}** categor${added === 1 ? 'y' : 'ies'} from **${src.name}**.` +
                (needNominees ? ` ${needNominees} nominee categor${needNominees === 1 ? 'y needs' : 'ies need'} nominees picked.` : ''))), true;
        }

        if (action === 'channel') {
            const e = await getEvent(); if (!e) return true;
            const sel = new ChannelSelectMenuBuilder().setCustomId(`awd_chpick_${e._id}`).setPlaceholder('Pick the voting channel…')
                .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);
            if (e.channelId) sel.setDefaultChannels(e.channelId);
            return interaction.update({ content: null, embeds: [new EmbedBuilder().setColor(0xf1c40f).setTitle('📢 Voting channel')
                .setDescription('The 🗳️ **Vote** post goes here when you open voting, and winners are posted here too.')],
                components: [new ActionRowBuilder().addComponents(sel), new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`awd_back_${e._id}`).setLabel('Back').setEmoji('⬅️').setStyle(ButtonStyle.Secondary))] }), true;
        }
        if (action === 'chpick') {
            const e = await getEvent(); if (!e) return true;
            const moved = e.channelId && e.channelId !== interaction.values[0] && e.status === 'open';
            e.channelId = interaction.values[0];
            if (moved) e.panelMessageId = null;
            await e.save();
            let note = `✅ Voting channel set to <#${e.channelId}>.`;
            if (moved) {
                const ch = await client.channels.fetch(e.channelId).catch(() => null);
                const msg = ch ? await ch.send(panelPayload(e)).catch(() => null) : null;
                if (msg) { e.panelMessageId = msg.id; await e.save(); note += ' The Vote post was re-posted there.'; }
            }
            return interaction.update(await eventView(e, note)), true;
        }

        if (action === 'settings') {
            const e = await getEvent(); if (!e) return true;
            return interaction.showModal(new ModalBuilder().setCustomId(`awd_setmodal_${e._id}`).setTitle('Event settings').addComponents(
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('closes').setLabel('Auto-close (3d, 12h, 2026-12-31 20:00, none)')
                    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(30)
                    .setValue(e.closesAt ? new Date(e.closesAt).toLocaleString('sv-SE', { timeZone: 'America/New_York' }).slice(0, 16) : '')
                    .setPlaceholder('Eastern time · leave empty to close manually')),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('mindays').setLabel('Min days in server to vote (0 = anyone)')
                    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(3).setValue(String(e.minDaysInServer || 0))))), true;
        }
        if (action === 'setmodal') {
            const e = await getEvent(); if (!e) return true;
            const c = parseClose(interaction.fields.getTextInputValue('closes'));
            if (c.error) return interaction.update(await eventView(e, `❌ ${c.error}`)), true;
            const days = Math.max(0, Math.min(365, parseInt(interaction.fields.getTextInputValue('mindays') || '0', 10) || 0));
            e.closesAt = c.value; e.minDaysInServer = days;
            await e.save(); if (e.status === 'open') { await updatePanel(client, e); queueStats(client, e._id); }
            return interaction.update(await eventView(e, '✅ Settings saved.')), true;
        }

        if (action === 'open') {
            const e = await getEvent(); if (!e) return true;
            if (!e.channelId) return interaction.update(await eventView(e, '❌ Pick a **voting channel** first.')), true;
            const ready = e.categories.filter(categoryReady);
            if (!ready.length) return interaction.update(await eventView(e, '❌ Add at least one category with 2+ choices first.')), true;
            if (e.closesAt && new Date(e.closesAt) <= new Date()) e.closesAt = null;
            e.status = 'open'; e.openedAt = e.openedAt || new Date();
            const ch = await client.channels.fetch(e.channelId).catch(() => null);
            if (!ch?.isTextBased()) return interaction.update(await eventView(e, "❌ I can't post in that channel.")), true;
            const old = e.panelMessageId ? await ch.messages.fetch(e.panelMessageId).catch(() => null) : null;
            if (old) await old.edit(panelPayload(e)).catch(() => {});
            else {
                const msg = await ch.send(panelPayload(e)).catch(() => null);
                if (!msg) return interaction.update(await eventView(e, "❌ I couldn't post in that channel — check my permissions.")), true;
                e.panelMessageId = msg.id;
            }
            await e.save();
            queueStats(client, e._id, true);
            const skipped = e.categories.length - ready.length;
            return interaction.update(await eventView(e, `🟢 Voting is open in <#${e.channelId}>!` + (skipped ? ` (${skipped} unfinished categor${skipped === 1 ? 'y is' : 'ies are'} hidden until it has 2+ choices.)` : ''))), true;
        }
        if (action === 'close') {
            const e = await getEvent(); if (!e) return true;
            e.status = 'closed'; e.closedAt = new Date();
            await e.save(); await updatePanel(client, e);
            queueStats(client, e._id, true);
            return interaction.update(await eventView(e, '🔴 Voting closed. Check **Results**, then **Post winners** when you\'re ready.')), true;
        }

        if (action === 'results') {
            const e = await getEvent(); if (!e) return true;
            await interaction.reply({ embeds: await resultsEmbeds(e), flags: 64, allowedMentions: { parse: [] } });
            return true;
        }

        if (action === 'winners') {
            const e = await getEvent(); if (!e) return true;
            if (!e.channelId) return interaction.update(await eventView(e, '❌ Set a voting channel first.')), true;
            return interaction.update({ content: null, embeds: [new EmbedBuilder().setColor(0xf1c40f).setTitle('🏆 Post winners')
                .setDescription(`Posts in <#${e.channelId}>. Post them **all at once**, or one category at a time for a reveal.` +
                    (e.status === 'open' ? '\n⚠️ Voting is still open — results could still change.' : ''))],
                components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`awd_winpick_${e._id}`).setPlaceholder('Post winners for…')
                    .addOptions([{ label: 'All categories', value: 'all', emoji: '🏆' },
                        ...e.categories.slice(0, 24).map(c => ({ label: c.name.slice(0, 100), value: String(c._id), emoji: '🥇' }))])),
                    new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`awd_back_${e._id}`).setLabel('Back').setEmoji('⬅️').setStyle(ButtonStyle.Secondary))] }), true;
        }
        if (action === 'winpick') {
            const e = await getEvent(); if (!e) return true;
            await interaction.deferUpdate();
            const ch = await client.channels.fetch(e.channelId).catch(() => null);
            if (!ch?.isTextBased()) return interaction.editReply(await eventView(e, "❌ I can't post in the voting channel.")), true;
            const cats = interaction.values[0] === 'all' ? e.categories : e.categories.filter(c => String(c._id) === interaction.values[0]);
            if (interaction.values[0] === 'all') {
                await ch.send({ embeds: [new EmbedBuilder().setColor(0xf1c40f).setTitle(`${e.emoji} ${e.name} — Winners!`.slice(0, 256))
                    .setDescription('Thank you to everyone who voted! Here are your winners… 🎉')] }).catch(() => {});
            }
            for (const c of cats) await ch.send({ embeds: [await winnerEmbed(e, c)] }).catch(() => {});
            return interaction.editReply(await eventView(e, `🏆 Posted ${cats.length === 1 ? `**${cats[0].name}**` : 'all winners'} in <#${e.channelId}>.`)), true;
        }

        if (action === 'delete') {
            const e = await getEvent(); if (!e) return true;
            return interaction.update({ content: null, embeds: [new EmbedBuilder().setColor(0xe74c3c).setTitle(`🗑️ Delete ${e.name}?`)
                .setDescription('This permanently deletes the event, its categories and **all its votes**. This can\'t be undone.')],
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`awd_delyes_${e._id}`).setLabel('Delete it').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
                    new ButtonBuilder().setCustomId(`awd_back_${e._id}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary))] }), true;
        }
        if (action === 'delyes') {
            const e = await getEvent(); if (!e) return true;
            const name = e.name;
            if (e.status === 'open') { e.status = 'closed'; await updatePanel(client, e); }
            await AwardVote.deleteMany({ eventId: String(e._id) });
            await AwardEvent.deleteOne({ _id: e._id });
            await markStatsDeleted(client, e);
            return interaction.update(await eventListView(interaction.guildId, `🗑️ Deleted **${name}**.`)), true;
        }

        return false;
    },
};
