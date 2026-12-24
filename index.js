require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client, Collection, GatewayIntentBits, EmbedBuilder, REST, Routes, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, UserSelectMenuBuilder, ChannelType, PermissionFlagsBits, Partials } = require('discord.js');
const { connectDB, Reminder, Session, LOA, CompletedTrainings, Ticket, Review, TicketPanel, Birthday, Checklist, Payment, MessageLog, WeeklyStats, DeptConfigCache, Resignation, RobloxLink, SessionReminder, AppDMSession } = require('./db');
const { createServer, handleRankButton } = require('./server');
const { initScheduleSystem, handleScheduleInteraction, handleSessionRecap, sessionRecapCommand, checkAndSendReminders, getCurrentWeekStart } = require('./commands/sesschedule');
const { handleOnboardingInteraction, checkOnboardingCleanup, restoreOnboardingSessions } = require('./commands/botonboarding');
const { handleBuilderInteraction, handleBuilderMessage } = require('./commands/appbuilder');
const { handleLinkRoblox, linkRobloxCommand } = require('./commands/linkroblox');
const { handleVerificationInteraction, handleVerificationMessage, sendOneTimePings, commands: verifyCmds } = require('./commands/verification');

const REQUEST_CHANNEL_ID = '1493737208597971045';
const SESSION_LOG_CHANNEL_ID = '1568027695718080552'; // attendance, confirmations, status posts
const SESSION_REMINDER_CHANNEL_ID = '1543622130816655422'; // channel pings for Remind Me
const SESSION_INFO_MESSAGE_KEY = 'session_info_panel'; // key stored in SchedulePost singleton
const ANNOUNCEMENT_CHANNEL_ID = '1385105286926172160';
const ANNOUNCEMENT_GUILD_ID = '1370892833182974035';
const MAIN_GUILD_ID = '1370892833182974035';
const REQUIRED_BUTTON_ROLE_ID = '1493354187109433434';
const TRAINING_BUTTON_ROLE_ID = '1495951292605009930';
const TRAINING_BUTTON_GUILD_ID = '1301333604315561994';
const SHIFT_PING_ROLE_ID = '1371568661592019044';
const TRAINING_PING_ROLE_ID = '1371568736569659462';
const TRAINING_LINK = 'https://docs.google.com/document/d/1BW5Nmy14butcEscy9PMOTeAbfsfAwj9pJF2uXNkQu6A/edit?usp=drivesdk';
const SHIFT_LINK = 'https://docs.google.com/document/d/12MhP5KnwSqvpiP7w6l7iqgFuJwWkoMNpKYQCdtp3vfA/edit?usp=drivesdk';
const LOA_STAFF_ROLE_ID = '1434623628078743584';
const TICKET_IMAGE = 'https://media.galaxybot.app/server/1370892833182974035/001854df-a22e-4f51-aa3a-784de10a309f.png';
const PANEL_IMAGE = 'https://i.imgur.com/kcXvLI0.png';

const ALLOWED_GUILD_IDS = new Set([
    '1370892833182974035', // Kavià Cafe (main)
    '1434556801096876034', // Human Resources
    '1229426371592327250', // SHR
    '1385081586285940796', // PR
    '1372680943592280217', // MR
    '1313780438061420584', // Media Team
    '1462152073478017243', // Development
    '1301333604315561994', // Training Center
    '1417973638346309653', // Kavia Cafe Development
]);

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers
    ],
    // Real Partials values (the old 'CHANNEL' string is ignored by discord.js v14),
    // so DMs — like Roblox username replies for pay — still arrive after a restart
    partials: [Partials.Channel, Partials.Message]
});

// One failed Discord call should never take the whole bot down
client.on('error', err => console.error('❌ Discord client error:', err));
process.on('unhandledRejection', err => console.error('❌ Unhandled promise rejection:', err));

client.dmLogChannels = new Map();
client.commands = new Collection();
client.ticketRepingTimeouts = new Map();
client.ticketInactivityTimeouts = new Map();
client.trollReviews = new Map();
client.ticketInactivityTimeouts = new Map();

const commandFiles = fs.readdirSync('./commands').filter(f => f.endsWith('.js'));
const cmds = [];
for (const file of commandFiles) {
    const command = require(`./commands/${file}`);
    if (!command.data || !command.execute) continue;
    client.commands.set(command.data.name, command);
    cmds.push(command.data.toJSON());
    console.log(`Loaded command: ${command.data.name}`);
}

// Register /linkroblox manually (handled inline, not via commands collection)
cmds.push(linkRobloxCommand.toJSON());

// Register verification commands (/setup verification, /verify)
for (const vc of verifyCmds) cmds.push(vc.toJSON());

// Register /sessionrecap
cmds.push(sessionRecapCommand.toJSON());

// Register right-click → Apps → "Use as App Message"
cmds.push(require('./commands/appbuilder').appMessageContextCommand.toJSON());

const trainingModule = require('./commands/starttraining');
const { activeSessions, getSectionEmbed, getSectionButtons, getQuizEmbed, getQuizButtons, getTrainingConfig, TRAINING_DEPTS, saveTrainingProgress, clearTrainingProgress, restoreTrainingSessions } = trainingModule;

const loaModule = require('./commands/loa');
const { scheduleLOAReturnReminder, DEPARTMENTS } = loaModule;


// ========== WELCOME SYSTEM ==========
const WELCOME_GUILD_ID = '1370892833182974035';
const WELCOME_CHANNEL_ID = '1370974444721410129';
const WELCOME_THUMBNAIL = 'https://media.discordapp.net/attachments/1370974444721410129/1540552765623902228/kaviacafesingle.png?ex=6a8c5951&is=6a8b07d1&hm=5184709fe82614cd0199b24611ecdfacc47748356218f1cc790276c3172ee5d7&=&format=webp&quality=lossless';
const WELCOME_BANNER = 'https://media.discordapp.net/attachments/1370974444721410129/1540552766236401664/kaviacafewelcome.jpg?ex=6a8c5951&is=6a8b07d1&hm=6e9b2f151d06a789161d011c4be7e166dc948ddc1288f20b6d55b6cc77359871&=&format=webp';

// ========== ROBLOX GROUP TRACKER ==========
const ROBLOX_GROUP_ID = '13827902';
const ROBLOX_COUNT_CHANNEL_ID = '1371143149812187177';
let lastRobloxMemberCount = 4002;
let robloxMemberGoal = 5000;

// Weekly Discord stats tracking
let weeklyDiscordJoins = 0;
let weeklyDiscordLeaves = 0;
let lastWeekDiscordJoins = 0;
let lastWeekDiscordLeaves = 0;
let weeklyTotalMessages = 0;
let lastWeekTotalMessages = 0;
let lastWeekRobloxCount = 4002;
let weekStartRobloxCount = 4002;

// ========== MOD REPORT / ALLIANCE ==========
const STAFF_ROLE_ID = '1372833756489973823';
const MOD_REPORT_GUILD_ID = '1370892833182974035';
const WEEKLY_STATS_CHANNEL_ID = '1551043091174002708';
const MOD_REPORT_CHANNEL_ID = '1551043091174002708';
const ALLIANCE_SERVER_ID = process.env.ALLIANCE_SERVER_ID || '1385081586285940796';
const ALLIANCE_ROLE_ID = process.env.ALLIANCE_ROLE_ID || '1371492999854293024';

// ========== HELPERS ==========
async function hasRequiredRole(userId) {
    try {
        const hrGuild = await client.guilds.fetch('1434556801096876034');
        const hrMember = await hrGuild.members.fetch(userId).catch(() => null);
        return hrMember && hrMember.roles.cache.has('1434563855354167358');
    } catch { return false; }
}

async function hasTrainingRole(userId) {
    try {
        const trainingGuild = await client.guilds.fetch(TRAINING_BUTTON_GUILD_ID);
        const member = await trainingGuild.members.fetch(userId).catch(() => null);
        if (member && member.roles.cache.has(TRAINING_BUTTON_ROLE_ID)) return true;
        const hrGuild = await client.guilds.fetch('1434556801096876034');
        const hrMember = await hrGuild.members.fetch(userId).catch(() => null);
        if (hrMember && hrMember.roles.cache.has('1484973859513045224')) return true;
        return false;
    } catch { return false; }
}

async function hasStaffRole(userId, department) {
    try {
        const deptConfig = department ? DEPARTMENTS[department] : null;
        if (deptConfig) {
            const guild = await client.guilds.fetch(deptConfig.serverId);
            const member = await guild.members.fetch(userId).catch(() => null);
            if (member && member.roles.cache.has(deptConfig.roleId)) return true;
        }
        // HR server senior role can accept LOAs from any department
        const hrGuild = await client.guilds.fetch('1434556801096876034').catch(() => null);
        if (hrGuild) {
            const hrMember = await hrGuild.members.fetch(userId).catch(() => null);
            if (hrMember && hrMember.roles.cache.has('1484973859513045224')) return true;
        }
        for (const guild of client.guilds.cache.values()) {
            const m = await guild.members.fetch(userId).catch(() => null);
            if (m && m.roles.cache.has(LOA_STAFF_ROLE_ID)) return true;
        }
        return false;
    } catch { return false; }
}

async function hasTicketStaffRole(userId, guildId, pingRoleId, pingRoleIds) {
    try {
        const guild = await client.guilds.fetch(guildId);
        const member = await guild.members.fetch(userId).catch(() => null);
        if (!member) return false;
        const allRoleIds = pingRoleIds?.length > 0 ? pingRoleIds : (pingRoleId ? [pingRoleId] : []);
        for (const roleId of allRoleIds) {
            if (member.roles.cache.has(roleId)) return true;
        }
        for (const dept of Object.values(DEPARTMENTS)) {
            if (dept.serverId === guildId && member.roles.cache.has(dept.roleId)) return true;
        }
        const { hasMainRole } = require('./commands/departments');
        return await hasMainRole(client, userId);
    } catch { return false; }
}

async function hasBotPermsRole(guildId, userId) {
    try {
        const guild = await client.guilds.fetch(guildId);
        const member = await guild.members.fetch(userId).catch(() => null);
        if (!member) return false;
        for (const dept of Object.values(DEPARTMENTS)) {
            if (dept.serverId === guildId && member.roles.cache.has(dept.roleId)) return true;
        }
        if (guildId === MAIN_GUILD_ID && member.roles.cache.has(REQUIRED_BUTTON_ROLE_ID)) return true;
        return false;
    } catch { return false; }
}

async function sendLOALog(user, title, color, loaId, extraFields = []) {
    try {
        const loa = await LOA.findById(loaId);
        const deptConfig = loa?.department ? DEPARTMENTS[loa.department] : null;
        if (!deptConfig) return;
        const logGuild = await client.guilds.fetch(deptConfig.serverId);
        const logChannel = await logGuild.channels.fetch(deptConfig.loaLogChannelId);
        const embed = new EmbedBuilder()
            .setTitle(title).setColor(color)
            .addFields(
                { name: '👤 User', value: `${user.tag} (${user.id})` },
                { name: '🏢 Department', value: loa.department || 'Unknown' },
                ...extraFields
            )
            .setTimestamp().setFooter({ text: `LOA ID: ${loaId}` });
        await logChannel.send({ embeds: [embed] });
    } catch (err) { console.error('Error sending LOA log:', err); }
}

// ========== TICKET HELPERS ==========
function generateCaseId() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let result = '';
    for (let i = 0; i < 8; i++) result += chars.charAt(Math.floor(Math.random() * chars.length));
    return `KC-${result}`;
}

// Tickets whose channel was deleted by hand (not closed with the bot) stay "open" in the database
// and inflate the panel's counts. Close those records. Only a real "Unknown Channel" error counts —
// a Discord hiccup never closes anything.
async function closeOrphanTickets(serverId = null) {
    const q = { status: { $in: ['open', 'claimed'] } };
    if (serverId) q.serverId = serverId;
    const open = await Ticket.find(q).catch(() => []);
    let closed = 0;
    for (const t of open) {
        if (!t.channelId) continue;
        const gone = await client.channels.fetch(t.channelId).then(() => false).catch(err => err?.code === 10003);
        if (gone) { await Ticket.updateOne({ _id: t._id }, { status: 'closed', closedAt: new Date() }); closed++; }
    }
    if (closed) console.log(`[tickets] Closed ${closed} ticket record(s) whose channel was deleted`);
    return closed;
}

async function updatePanelWorkload(panel, guild) {
    try {
        await closeOrphanTickets(guild.id).catch(() => {});
        const channel = await guild.channels.fetch(panel.channelId).catch(() => null);
        if (!channel) return;
        const msg = await channel.messages.fetch(panel.messageId).catch(() => null);
        if (!msg) return;
        const workloadData = await Promise.all(panel.categories.map(async (c) => {
            const count = await Ticket.countDocuments({ serverId: guild.id, category: c.name, status: { $in: ['open', 'claimed'] } });
            const load = count === 0 ? '🟢 Free' : count <= 2 ? '🟢 Quiet' : count <= 4 ? '🟡 Busy' : '🔴 Very busy';
            return `• **${c.emoji ? c.emoji + ' ' : ''}${c.name}:** \`${count} open\` · ${load}`;
        }));
        const oldEmbed = msg.embeds[0];
        const newEmbed = EmbedBuilder.from(oldEmbed).spliceFields(0, 1, {
            name: '📊 Ticket Utilization',
            value: `Here you can see the current workload of our tickets.\n\n${workloadData.join('\n')}`
        }).setTimestamp();

        const components = [];
        if (panel.categories.length > 0) {
            const selectMenu = new StringSelectMenuBuilder()
                .setCustomId(`ticket_open_${guild.id}`)
                .setPlaceholder('Choose a category...')
                .addOptions(panel.categories.map(c => {
                    const option = { label: c.name, value: c.name };
                    if (c.emoji) {
                        const customMatch = c.emoji.match(/^<a?:(\w+):(\d+)>$/);
                        if (customMatch) { option.emoji = { name: customMatch[1], id: customMatch[2] }; }
                        else { option.emoji = c.emoji; }
                    }
                    if (c.description) option.description = c.description.substring(0, 100);
                    return option;
                }));
            components.push(new ActionRowBuilder().addComponents(selectMenu));
        }

        await msg.edit({ embeds: [newEmbed], components });
    } catch (err) { console.error('Error updating panel workload:', err); }
}

async function saveTranscript(ticket, channel, logChannelId, closedBy) {
    try {
        const { AttachmentBuilder } = require('discord.js');
        const messages = await channel.messages.fetch({ limit: 100 });
        const sorted = [...messages.values()].reverse();
        const lines = sorted.map(m => `[${new Date(m.createdTimestamp).toISOString()}] ${m.author.tag}: ${m.content || '[embed/attachment]'}`);
        const transcript = lines.join('\n');
        const buffer = Buffer.from(transcript, 'utf-8');
        const attachment = new AttachmentBuilder(buffer, { name: `transcript-${ticket.caseId}.txt` });
        const logChannel = await client.channels.fetch(logChannelId).catch(() => null);

        const claimTimeText = ticket.claimedAt && ticket.createdAt
            ? `${Math.round((new Date(ticket.claimedAt).getTime() - new Date(ticket.createdAt).getTime()) / 1000 / 60)}m`
            : 'N/A';
        const durationText = ticket.createdAt
            ? `${Math.round((Date.now() - new Date(ticket.createdAt).getTime()) / 1000 / 60)}m`
            : 'Unknown';

        let ratingText = 'N/A';
        if (ticket.claimedBy) {
            try {
                const review = await Review.findOne({ ticketCaseId: ticket.caseId }).sort({ createdAt: -1 });
                if (review) ratingText = `${review.rating}/5`;
            } catch {}
        }

        if (logChannel?.isTextBased()) {
            await logChannel.send({
                embeds: [new EmbedBuilder()
                    .setTitle('🎫 Ticket Closed')
                    .setColor(0xE74C3C)
                    .setDescription(`**Case #${ticket.caseId}** has been closed.`)
                    .addFields(
                        { name: '👤 Opened By', value: `<@${ticket.userId}>`, inline: true },
                        { name: '📂 Category', value: ticket.category, inline: true },
                        { name: '👮 Claimed By', value: ticket.claimedBy ? `<@${ticket.claimedBy}>` : 'Unclaimed', inline: true },
                        { name: '⏱️ Claim Time', value: claimTimeText, inline: true },
                        { name: '⏳ Duration', value: durationText, inline: true },
                        { name: '⭐ Rating', value: ratingText, inline: true },
                        { name: '🔒 Closed By', value: closedBy ? `${closedBy.tag}` : 'System', inline: true },
                        { name: '📅 Closed At', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true }
                    )
                    .setFooter({ text: `Kavià Café • Ticket System • Case #${ticket.caseId}` })
                    .setTimestamp()
                ],
                files: [attachment]
            });
        }
    } catch (err) { console.error('Error saving transcript:', err); }
}

async function closeTicket(ticket, channel, closedBy, reason) {
    try {
        if (client.ticketRepingTimeouts.has(ticket.caseId)) {
            clearTimeout(client.ticketRepingTimeouts.get(ticket.caseId));
            client.ticketRepingTimeouts.delete(ticket.caseId);
        }
        if (client.ticketInactivityTimeouts.has(ticket.caseId)) {
            clearTimeout(client.ticketInactivityTimeouts.get(ticket.caseId));
            client.ticketInactivityTimeouts.delete(ticket.caseId);
        }
       await Ticket.findByIdAndUpdate(ticket._id, { status: 'closed', closedAt: new Date() });
        await saveTranscript(ticket, channel, ticket.logChannelId, closedBy);

        if (ticket.claimedBy) {
            try {
                const opener = await client.users.fetch(ticket.userId);
                const ratingRow = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`ticket_rate_1_${ticket.caseId}_${ticket.claimedBy}`).setLabel('⭐ 1').setStyle(ButtonStyle.Secondary),
                    new ButtonBuilder().setCustomId(`ticket_rate_2_${ticket.caseId}_${ticket.claimedBy}`).setLabel('⭐ 2').setStyle(ButtonStyle.Secondary),
                    new ButtonBuilder().setCustomId(`ticket_rate_3_${ticket.caseId}_${ticket.claimedBy}`).setLabel('⭐ 3').setStyle(ButtonStyle.Secondary),
                    new ButtonBuilder().setCustomId(`ticket_rate_4_${ticket.caseId}_${ticket.claimedBy}`).setLabel('⭐ 4').setStyle(ButtonStyle.Secondary),
                    new ButtonBuilder().setCustomId(`ticket_rate_5_${ticket.caseId}_${ticket.claimedBy}`).setLabel('⭐ 5').setStyle(ButtonStyle.Success)
                );
                await opener.send({
                    embeds: [new EmbedBuilder()
                        .setTitle('⭐ Rate Your Experience')
                        .setDescription(`Your ticket **#${ticket.caseId}** has been closed.\n\nHow was your experience with <@${ticket.claimedBy}>? Please rate them below!`)
                        .setColor(0xF39C12)
                        .setFooter({ text: 'Kavià Café • Ticket System' })
                        .setTimestamp()
                    ],
                    components: [ratingRow]
                });
            } catch {}
        }

       await channel.send({
            embeds: [new EmbedBuilder()
                .setTitle('🔒 Ticket Closing')
                .setDescription(`This ticket has been closed${reason ? ` — **${reason}**` : ''}.\n\nThis channel will be deleted in **10 seconds**.`)
                .setColor(0xE74C3C)
.setImage('https://cdn.discordapp.com/attachments/620024668673409069/1521630733469225000/9KmYliAAAABklEQVQDABtrtrOVD3Q5AAAAAElFTkSuQmCC.png?ex=6a45888d&is=6a44370d&hm=ca06f3c0597f4b01940fa6fb337d37cc7a4fad61f96fe217ab700f1dde2563ff&')
                .setFooter({ text: `Closed by ${closedBy?.tag || 'System'}` })
                .setTimestamp()
            ]
        });

        try {
            const panel = await TicketPanel.findOne({ serverId: ticket.serverId });
            if (panel) {
                const guild = await client.guilds.fetch(ticket.serverId);
                await updatePanelWorkload(panel, guild);
            }
        } catch {}

        setTimeout(async () => { await channel.delete().catch(() => {}); }, 10000);

    } catch (err) { console.error('Error closing ticket:', err); }
}

function scheduleTicketReping(ticket, panel, guild) {
    if (client.ticketRepingTimeouts.has(ticket.caseId)) clearTimeout(client.ticketRepingTimeouts.get(ticket.caseId));
    const timeout = setTimeout(async () => {
        try {
            const latestTicket = await Ticket.findById(ticket._id);
            if (!latestTicket || latestTicket.status !== 'open' || latestTicket.claimedBy) return;
            const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);
            if (channel) {
                const allRoleIds = ticket.pingRoleIds?.length > 0 ? ticket.pingRoleIds : (ticket.pingRoleId ? [ticket.pingRoleId] : []);
                const pingContent = allRoleIds.map(id => `<@&${id}>`).join(' ');
                await channel.send({
                    content: `${pingContent} ⚠️ This ticket has been open for 12 hours and has not been claimed!`,
                    embeds: [new EmbedBuilder()
                        .setTitle('⏰ Unclaimed Ticket Reminder')
                        .setColor(0xF39C12)
                        .addFields(
                            { name: '🔖 Case ID', value: `#${ticket.caseId}`, inline: true },
                            { name: '📂 Category', value: ticket.category, inline: true },
                            { name: '👤 Opened By', value: `<@${ticket.userId}>`, inline: true }
                        )
                        .setTimestamp()
                    ]
                });
            }
        } catch (err) { console.error('Error sending ticket reping:', err); }
    }, 12 * 60 * 60 * 1000);
    client.ticketRepingTimeouts.set(ticket.caseId, timeout);
}

// "HR | Leadership, @Support, 123456789" → role IDs in this server (names, @mentions or IDs all work)
async function resolveRoleList(guild, raw) {
    const roles = guild ? await guild.roles.fetch().catch(() => guild.roles.cache) : new Map();
    const ids = [], missing = [];
    for (const part of String(raw || '').split(',').map(s => s.trim()).filter(Boolean)) {
        const id = part.match(/(\d{17,20})/)?.[1];
        if (id && (!guild || roles.get(id))) { ids.push(id); continue; }
        const name = part.replace(/^@/, '').toLowerCase();
        const hit = [...roles.values()].find(r => r.name.toLowerCase() === name) || [...roles.values()].find(r => r.name.toLowerCase().includes(name));
        if (hit) ids.push(hit.id); else missing.push(part);
    }
    return { ids: [...new Set(ids)], missing };
}

// Inactivity is now handled by checkTicketInactivity() every hour (restart-safe).
// Kept so existing callers don't break.
function scheduleTicketInactivity() {}

// Last message from a person (not a bot) in a ticket — bot warnings don't count as activity
async function lastHumanActivity(channel) {
    const msgs = await channel.messages.fetch({ limit: 25 }).catch(() => null);
    const human = msgs ? [...msgs.values()].find(m => !m.author.bot) : null;
    return human ? human.createdTimestamp : (msgs?.last()?.createdTimestamp || channel.createdTimestamp);
}

// 24h idle → ping whoever claimed it (or the ticket roles if nobody has)
// 48h idle → ping the ticket roles ONCE, naming who claimed it. After that: only the board.
async function checkTicketInactivity() {
    const open = await Ticket.find({ status: { $in: ['open', 'claimed'] } }).catch(() => []);
    for (const t of open) {
        try {
            const channel = await client.channels.fetch(t.channelId).catch(() => null);
            if (!channel?.isTextBased()) continue;
            const idleH = (Date.now() - await lastHumanActivity(channel)) / 3600000;
            const warned = t.inactivityWarnings || 0;
            if (idleH < 24) { if (warned || t.ownershipAlertedAt) await Ticket.updateOne({ _id: t._id }, { inactivityWarnings: 0, ownershipAlertedAt: null }); continue; }
            const roles = (t.pingRoleIds?.length ? t.pingRoleIds : (t.pingRoleId ? [t.pingRoleId] : [])).map(id => `<@&${id}>`).join(' ');
            const wr = t.waitingRank;
            const fields = [
                { name: '🔖 Case ID', value: `#${t.caseId}`, inline: true },
                { name: '📂 Category', value: t.category || '—', inline: true },
                { name: '👤 Opened By', value: `<@${t.userId}>`, inline: true },
            ];
            if (warned === 0) {
                await channel.send({
                    content: t.claimedBy ? `<@${t.claimedBy}>` : roles,
                    embeds: [new EmbedBuilder().setColor(0xF39C12)
                        .setTitle(wr ? '⏳ Still waiting to be ranked' : '⏰ No activity for 24 hours')
                        .setDescription(wr
                            ? `This ticket is waiting for **${wr.robloxUsername}** to be ranked to **${wr.rankName}**. Someone with ranking permission, press **🎮 Rank now** on the waiting message.`
                            : `${t.claimedBy ? 'You claimed this ticket and it' : 'This ticket'} hasn't had a reply in **24 hours**. Please follow up, or close it if it's done.`)
                        .addFields(fields).setFooter({ text: 'Kavià Café • Ticket System' }).setTimestamp()],
                }).catch(() => {});
                await Ticket.updateOne({ _id: t._id }, { inactivityWarnings: 1, inactivityWarnedAt: new Date() });
            } else if (warned === 1 && idleH >= 48 && Date.now() - new Date(t.inactivityWarnedAt || 0).getTime() >= 24 * 3600000) {
                await channel.send({
                    content: roles || (t.claimedBy ? `<@${t.claimedBy}>` : ''),
                    embeds: [new EmbedBuilder().setColor(0xE74C3C)
                        .setTitle('⚠️ Ticket stuck for 48 hours')
                        .setDescription((t.claimedBy ? `Claimed by <@${t.claimedBy}>, but there` : 'Nobody has claimed this and there') +
                            ` hasn't been a reply in **${Math.floor(idleH)} hours**.${wr ? `\nIt's waiting for a rank: **${wr.rankName}**.` : ''}\nThis is the last ping — it'll stay on the **Tickets needing attention** board until it's handled.`)
                        .addFields(fields).setFooter({ text: 'Kavià Café • Ticket System' }).setTimestamp()],
                }).catch(() => {});
                await Ticket.updateOne({ _id: t._id }, { inactivityWarnings: 2, inactivityWarnedAt: new Date() });
            } else if (warned === 2 && idleH >= 72 && !t.ownershipAlertedAt && Date.now() - new Date(t.inactivityWarnedAt || 0).getTime() >= 24 * 3600000) {
                // Nobody answered after the 24h and 48h pings → tell ownership (once)
                const guild = client.guilds.cache.get(t.serverId);
                await dmOwnership({
                    embeds: [new EmbedBuilder().setColor(0xE74C3C).setTitle('🚨 Ticket ignored for 3 days')
                        .setDescription(`A ticket in **${guild?.name || 'a Kavià server'}** hasn't had a reply in **${Math.floor(idleH / 24)} days**, even after the 24h and 48h pings.` +
                            (wr ? `\nIt's waiting for **${wr.robloxUsername}** to be ranked to **${wr.rankName}**.` : ''))
                        .addFields(
                            { name: '🔖 Case', value: `#${t.caseId}`, inline: true },
                            { name: '📂 Category', value: t.category || '—', inline: true },
                            { name: '👤 Opened By', value: `<@${t.userId}>`, inline: true },
                            { name: '👮 Claimed By', value: t.claimedBy ? `<@${t.claimedBy}>` : 'Nobody', inline: true },
                            { name: '📅 Opened', value: `<t:${Math.floor(new Date(t.createdAt).getTime() / 1000)}:R>`, inline: true })
                        .setFooter({ text: 'Kavià Café • Ticket System' }).setTimestamp()],
                    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link)
                        .setURL(`https://discord.com/channels/${t.serverId}/${t.channelId}`).setLabel('Go to the ticket').setEmoji('🎫'))],
                });
                await Ticket.updateOne({ _id: t._id }, { ownershipAlertedAt: new Date() });
            }
        } catch (err) { console.error('[ticket inactivity]', t.caseId, err.message); }
    }
}

// ── DM ownership ──
// Who counts as ownership: OWNERSHIP_IDS in Railway (comma-separated user IDs) if set,
// otherwise everyone with the Ownership role (Staff Team server) or a role called "Ownership"/"Owner",
// otherwise the main server's owner.
async function getOwnershipIds() {
    if (process.env.OWNERSHIP_IDS) return process.env.OWNERSHIP_IDS.split(',').map(s => s.trim()).filter(Boolean);
    const ids = new Set();
    for (const gid of [MAIN_GUILD_ID, STAFF_SERVER_ID]) {
        const g = client.guilds.cache.get(gid) || await client.guilds.fetch(gid).catch(() => null);
        if (!g) continue;
        const role = g.roles.cache.get('1373883459948384359') || g.roles.cache.find(r => /^(\W*\s*)?(ownership|owners?)(\s*\W*)?$/i.test(r.name.trim()));
        if (role) {
            const members = await g.members.list({ limit: 1000 }).catch(() => null);
            (members ? [...members.values()] : [...g.members.cache.values()]).filter(m => !m.user.bot && m.roles.cache.has(role.id)).forEach(m => ids.add(m.id));
        }
        if (!ids.size && gid === MAIN_GUILD_ID && g.ownerId) ids.add(g.ownerId);
    }
    return [...ids];
}
async function dmOwnership(payload) {
    let sent = 0;
    for (const id of await getOwnershipIds()) {
        const u = await client.users.fetch(id).catch(() => null);
        if (u && await u.send(payload).catch(() => null)) sent++;
    }
    return sent;
}

// Session requests nobody accepted: DM ownership 24h after the request,
// or 1h before the session if it was requested with less notice than that.
async function checkUnacceptedSessions() {
    const now = Date.now();
    const pending = await Session.find({ status: 'pending', ownershipAlertedAt: null, sessionFireAt: { $gt: new Date(now - 2 * 3600000) } }).catch(() => []);
    for (const s of pending) {
        try {
            const created = new Date(s.createdAt || s._id.getTimestamp()).getTime();
            const fire = new Date(s.sessionFireAt).getTime();
            const due = Math.min(created + 24 * 3600000, fire - 3600000);
            if (now < due) continue;
            const noticeH = Math.max(0, (fire - created) / 3600000);
            const short = noticeH < 12;
            const waitedH = (now - created) / 3600000;
            const link = s.requestMessageId ? `https://discord.com/channels/1434556801096876034/${s.requestChannelId || REQUEST_CHANNEL_ID}/${s.requestMessageId}` : null;
            const ts = d => `<t:${Math.floor(new Date(d).getTime() / 1000)}:f>`;
            await dmOwnership({
                embeds: [new EmbedBuilder().setColor(short ? 0xF39C12 : 0xE74C3C)
                    .setTitle(fire < now ? '⚠️ Session request expired — nobody accepted it' : '⚠️ Session request not accepted yet')
                    .setDescription(`Nobody from leadership has accepted <@${s.hostId}>'s session request.` +
                        (short ? `\n\n🕒 **Short notice:** they only requested it **${noticeH < 1 ? 'under an hour' : `${Math.floor(noticeH)}h`}** before the session (less than 12 hours), so this one's not on leadership — just letting you know.` : ''))
                    .addFields(
                        { name: '💼 Host', value: `<@${s.hostId}>`, inline: true },
                        { name: '🎭 Type', value: s.shiftType || 'Regular Shift', inline: true },
                        { name: '📅 Session', value: `${ts(s.sessionFireAt)} (<t:${Math.floor(fire / 1000)}:R>)`, inline: false },
                        { name: '📝 Requested', value: `${ts(created)} · **${Math.floor(noticeH)}h** notice`, inline: true },
                        { name: '⏳ Waiting', value: `${Math.floor(waitedH)}h with no answer`, inline: true })
                    .setFooter({ text: 'Kavià Café • Session requests' }).setTimestamp()],
                components: link ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(link).setLabel('Go to the request').setEmoji('📋'))] : [],
            });
            await Session.updateOne({ _id: s._id }, { ownershipAlertedAt: new Date() });
        } catch (err) { console.error('[session alert]', err.message); }
    }
}

// One message per server in its ticket log channel, edited every hour
async function refreshTicketBoards() {
    const { TicketBoard } = require('./db');
    const open = await Ticket.find({ status: { $in: ['open', 'claimed'] } }).catch(() => []);
    const servers = new Set([...open.map(t => t.serverId), ...(await TicketBoard.find({}).catch(() => [])).map(b => b.serverId)]);
    for (const serverId of servers) {
        try {
            const mine = open.filter(t => t.serverId === serverId);
            const waiting = [], unclaimed = [], quiet = [];
            const pingRoles = new Set(), pingUsers = new Set();
            for (const t of mine) {
                const ch = await client.channels.fetch(t.channelId).catch(() => null);
                if (!ch) continue;
                const idleH = (Date.now() - await lastHumanActivity(ch)) / 3600000;
                const age = h => h >= 48 ? `${Math.floor(h / 24)}d` : `${Math.floor(h)}h`;
                const line = `<#${t.channelId}> · <@${t.userId}> · quiet ${age(idleH)}`;
                const roles = t.pingRoleIds?.length ? t.pingRoleIds : (t.pingRoleId ? [t.pingRoleId] : []);
                if (t.waitingRank) { waiting.push(`${line} · → **${t.waitingRank.rankName}**`); if (t.claimedBy) pingUsers.add(t.claimedBy); else if (t.waitingRank.byId) pingUsers.add(t.waitingRank.byId); }
                else if (!t.claimedBy && (Date.now() - new Date(t.createdAt).getTime()) > 12 * 3600000) { unclaimed.push(`${line} · open ${age((Date.now() - new Date(t.createdAt).getTime()) / 3600000)}`); roles.forEach(r => pingRoles.add(r)); }
                else if (t.claimedBy && idleH >= 24) { quiet.push(`${line} · claimed by <@${t.claimedBy}>`); pingUsers.add(t.claimedBy); }
            }
            const total = waiting.length + unclaimed.length + quiet.length;
            const field = (name, arr) => ({ name: `${name} — ${arr.length}`, value: (arr.join('\n') || '—').slice(0, 1024) });
            const embed = new EmbedBuilder().setTitle('🎫 Tickets needing attention')
                .setColor(total ? 0xE67E22 : 0x2ECC71)
                .setDescription(total ? `**${total}** ticket${total === 1 ? '' : 's'} need someone. Click a ticket to jump to it.` : '✅ **All caught up!** No stuck tickets.')
                .setFooter({ text: 'Updates every hour · pings once a day at 12 PM' }).setTimestamp();
            if (waiting.length)   embed.addFields(field('⏳ Waiting on rank', waiting));
            if (unclaimed.length) embed.addFields(field('🙋 Unclaimed over 12h', unclaimed));
            if (quiet.length)     embed.addFields(field('💤 Claimed but no reply in 24h+', quiet));

            let board = await TicketBoard.findOne({ serverId });
            const logChannelId = board?.channelId || mine.find(t => t.logChannelId)?.logChannelId || (await TicketPanel.findOne({ serverId }).catch(() => null))?.logChannelId;
            if (!logChannelId) continue;
            const ch = await client.channels.fetch(logChannelId).catch(() => null);
            if (!ch?.isTextBased()) continue;
            let msg = board?.messageId ? await ch.messages.fetch(board.messageId).catch(() => null) : null;
            // Once a day (from 12 PM New York): re-post at the bottom and ping the ticket roles for unclaimed
            // tickets + whoever claimed the quiet ones. The hourly updates in between are silent edits.
            const nyNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
            const today = nyNow.toDateString();
            const lastPing = board?.lastPingAt ? new Date(new Date(board.lastPingAt).toLocaleString('en-US', { timeZone: 'America/New_York' })).toDateString() : null;
            const pingNow = total > 0 && nyNow.getHours() >= 12 && lastPing !== today && (pingRoles.size || pingUsers.size);
            if (pingNow) {
                if (msg) await msg.delete().catch(() => {});
                const content = [...[...pingRoles].map(r => `<@&${r}>`), ...[...pingUsers].map(u => `<@${u}>`)].join(' ') + ' — these tickets need someone 👇';
                const sent = await ch.send({ content, embeds: [embed], allowedMentions: { roles: [...pingRoles], users: [...pingUsers] } }).catch(() => null);
                if (sent) await TicketBoard.findOneAndUpdate({ serverId }, { serverId, channelId: ch.id, messageId: sent.id, lastPingAt: new Date() }, { upsert: true });
            } else if (msg) {
                await msg.edit({ embeds: [embed] }).catch(() => {});
            } else {
                const sent = await ch.send({ embeds: [embed] }).catch(() => null);
                if (sent) await TicketBoard.findOneAndUpdate({ serverId }, { serverId, channelId: ch.id, messageId: sent.id }, { upsert: true });
            }
        } catch (err) { console.error('[ticket board]', serverId, err.message); }
    }
}

// ⏳ Waiting on Rank — the message posted in the ticket
function waitingRankMessage(caseId, wr) {
    return {
        embeds: [new EmbedBuilder().setColor(0xF1C40F).setTitle('⏳ Waiting to be ranked')
            .setDescription(`**${wr.robloxUsername}** needs to be ranked to **${wr.rankName}** in the Roblox group.\n\nSomeone with ranking permission: press **🎮 Rank now** and the bot will do it.`)
            .setFooter({ text: `Marked by ${wr.byTag}` }).setTimestamp()],
        components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`ticket_wrrank_${caseId}`).setLabel(`Rank now → ${wr.rankName}`.slice(0, 80)).setEmoji('🎮').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`ticket_wrcancel_${caseId}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary))],
    };
}
const _waitRankPending = new Map(); // `${caseId}:${staffId}` → { robloxId, robloxUsername }
async function waitRankPicker(caseId, staffId, rbx) {
    const { getGroupRanks } = require('./commands/roblox');
    const ranks = (await getGroupRanks(process.env.ROBLOX_MAIN_GROUP || ROBLOX_GROUP_ID)).sort((a, b) => a.rank - b.rank).slice(0, 25);
    _waitRankPending.set(`${caseId}:${staffId}`, rbx);
    return {
        content: `⏳ What rank should **${rbx.username}** get?`,
        components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`ticket_wrpick_${caseId}`)
            .setPlaceholder('Pick the rank they should be given…').addOptions(ranks.map(r => ({ label: r.name.slice(0, 100), value: String(r.id) }))))],
        flags: 64,
    };
}

function _oldScheduleTicketInactivity(ticket, guild) {
    const timeout = setTimeout(async () => {
        try {
            const latestTicket = await Ticket.findById(ticket._id);
            if (!latestTicket || latestTicket.status === 'closed') return;
            const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);
            if (!channel) return;
            const messages = await channel.messages.fetch({ limit: 1 });
            const lastMsg = messages.first();
            if (lastMsg && Date.now() - lastMsg.createdTimestamp < 23 * 60 * 60 * 1000) {
                scheduleTicketInactivity(latestTicket, guild);
                return;
            }
            const allRoleIds = ticket.pingRoleIds?.length > 0 ? ticket.pingRoleIds : (ticket.pingRoleId ? [ticket.pingRoleId] : []);
            const pingContent = allRoleIds.map(id => `<@&${id}>`).join(' ');
            await channel.send({
                content: `${pingContent}`,
                embeds: [new EmbedBuilder()
                    .setTitle('⏰ Ticket Inactivity Warning')
                    .setDescription(`This ticket has had no activity for **24 hours**.\n\nPlease respond or close the ticket if the issue has been resolved.`)
                    .setColor(0xF39C12)
                    .addFields(
                        { name: '🔖 Case ID', value: `#${ticket.caseId}`, inline: true },
                        { name: '📂 Category', value: ticket.category, inline: true },
                        { name: '👤 Opened By', value: `<@${ticket.userId}>`, inline: true }
                    )
                    .setFooter({ text: 'Kavià Café • Ticket System' })
                    .setTimestamp()
                ]
            });
            scheduleTicketInactivity(latestTicket, guild);
        } catch (err) { console.error('Error sending ticket inactivity warning:', err); }
    }, 24 * 60 * 60 * 1000);
    client.ticketInactivityTimeouts.set(ticket.caseId, timeout);
}

// ========== SESSION INFO PANEL ==========
// Builds the embed that sits pinned in the sessions channel.
// Shows next scheduled session (or "None scheduled") + ping role buttons.
async function buildSessionInfoEmbed() {
    const now = new Date();
    // Find the next 3 future approved/pending sessions
    const upcoming = await Session.find({ status: 'approved', sessionFireAt: { $gt: now } })
        .sort({ sessionFireAt: 1 }).limit(3);

    let sessionsValue;
    if (upcoming.length === 0) {
        sessionsValue = '> No sessions are currently scheduled.\n​';
    } else {
        const NUMS = ['1️⃣', '2️⃣', '3️⃣'];
        sessionsValue = upcoming.map((s, i) => {
            const ts = Math.floor(new Date(s.sessionFireAt).getTime() / 1000);
            return `${NUMS[i]} **${s.shiftType || 'Regular Shift'}**\n<t:${ts}:F> · <t:${ts}:R>\nHosted by <@${s.hostId}>`;
        }).join('\n\n') + '\n​';
    }

    return new EmbedBuilder()
        .setColor(0x2b2d31)
        .setImage(PANEL_IMAGE)
        .addFields(
            {
                name: '☕  Session Information',
                value:
                    'Here you will find sessions hosted by our High Rank team. Sessions are scheduled solely based on staff availability — please do not request or pressure staff to host.\n​',
                inline: false
            },
            {
                name: '🕐  Available Session Times',
                value:
                    '`12:00 AM` · `2:00 AM` · `4:00 AM` · `6:00 AM` · `8:00 AM` · `10:00 AM`\n' +
                    '`12:00 PM` · `2:00 PM` · `4:00 PM` · `6:00 PM` · `8:00 PM` · `10:00 PM`\n' +
                    '-# All times in EST · CET is +6 hrs · PT is −3 hrs\n​',
                inline: false
            },
            {
                name: '📅  Upcoming Sessions',
                value: sessionsValue,
                inline: false
            }
        )
        .setFooter({ text: 'Kavià Café • Use the buttons below to manage your session pings' });
}

const SESSION_INFO_CHANNEL_ID = '1385105286926172160'; // the channel the panel lives in

async function postOrUpdateSessionInfoPanel() {
    try {
        const { SchedulePost } = require('./db');
        let guild = await client.guilds.fetch(ANNOUNCEMENT_GUILD_ID).catch(() => null);
        if (!guild) { console.warn('[sessionInfoPanel] Could not fetch guild', ANNOUNCEMENT_GUILD_ID); return; }
        const channel = await guild.channels.fetch(SESSION_INFO_CHANNEL_ID).catch(() => null);
        if (!channel?.isTextBased()) { console.warn('[sessionInfoPanel] Could not fetch channel', SESSION_INFO_CHANNEL_ID); return; }

        const embed = await buildSessionInfoEmbed();
        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId('ses_addping')
                .setLabel('🔔  Get Session Pings')
                .setStyle(ButtonStyle.Success),
            new ButtonBuilder()
                .setCustomId('ses_removeping')
                .setLabel('🔕  Remove Session Pings')
                .setStyle(ButtonStyle.Secondary),
            new ButtonBuilder()
                .setCustomId('ses_remindme')
                .setLabel('⏰  Remind Me')
                .setStyle(ButtonStyle.Primary)
        );

        // Try to edit existing panel message stored in DB
        const record = await SchedulePost.findOne({ _id: SESSION_INFO_MESSAGE_KEY }).catch(() => null);
        if (record?.messageId) {
            const existing = await channel.messages.fetch(record.messageId).catch(() => null);
            if (existing) {
                await existing.edit({ embeds: [embed], components: [row] });
                return;
            }
        }

        // Post fresh and pin it
        const msg = await channel.send({ embeds: [embed], components: [row] });
        await msg.pin().catch(() => {});
        await SchedulePost.findOneAndUpdate(
            { _id: SESSION_INFO_MESSAGE_KEY },
            { messageId: msg.id, channelId: channel.id, updatedAt: new Date() },
            { upsert: true }
        );
    } catch (err) { console.error('[sessionInfoPanel] Error:', err); }
}

// ========== SESSION EMBED HELPERS ==========
// Builds a visual quota progress bar like ██████░░░░ 2/2
async function getHostQuotaBar(hostId, weekStart) {
    const MIN = 2;
    const BAR_LEN = 10;
    const finished = await Session.countDocuments({ hostId, weekStart, status: 'finished' });
    const filled = Math.min(finished, BAR_LEN);
    const bar = '█'.repeat(filled) + '░'.repeat(BAR_LEN - filled);
    const met = finished >= MIN;
    return { bar, finished, min: MIN, met };
}

// ========== SESSION SCHEDULING ==========
async function scheduleSession(session) {
    const fireAt = new Date(session.sessionFireAt).getTime();
    const now = Date.now();
    const reminderDelay = fireAt - 10 * 60 * 1000 - now;
    const announcementDelay = fireAt - now;
    const finishCheckDelay = fireAt + 25 * 60 * 1000 - now;

    if (!session.preSessionReminderSent && reminderDelay > 0) {
        setTimeout(async () => {
            try {
                const latestSession = await Session.findById(session._id);
                if (!latestSession || latestSession.status !== 'approved') return;
                // Double-fire guard: if already sent (e.g. another instance beat us) skip
                if (latestSession.preSessionReminderSent) return;
                await Session.findByIdAndUpdate(session._id, { preSessionReminderSent: true });
                const row = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`ses_stillhosting_${session._id}`).setLabel('✅ Yes, I am still hosting').setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId(`ses_canthost_${session._id}`).setLabel('❌ No, I cannot make it').setStyle(ButtonStyle.Danger)
                );
                try {
                    const hostUser = await client.users.fetch(latestSession.hostId);
                    await hostUser.send({
                        embeds: [new EmbedBuilder().setTitle('⏰ Session Starting Soon!').setDescription(`Your **${latestSession.shiftType}** is starting in **10 minutes** at ${latestSession.time}!\n\nAre you still able to host? You have **8 minutes** to respond or your session will be automatically cancelled.\n\n*Only you can click these buttons.*`).setColor(0xF39C12).setTimestamp()],
                        components: [row]
                    });
                } catch { console.warn('[scheduleSession] Could not DM host for pre-session reminder:', latestSession.hostId); }
                setTimeout(async () => {
                    try {
                        const checkSession = await Session.findById(session._id);
                        if (!checkSession || checkSession.status !== 'approved' || checkSession.hostConfirmed) return;
                        await Session.findByIdAndUpdate(session._id, { status: 'auto_cancelled' });
                        try {
                            const host = await client.users.fetch(latestSession.hostId);
                            await host.send({ embeds: [new EmbedBuilder().setTitle('❌ Session Auto Cancelled').setDescription(`Your **${latestSession.shiftType}** session at **${latestSession.time}** has been automatically cancelled as we did not receive a response.\n\n***Sincerely,***\n**Kavià Café Staff Team**`).setColor(0xE74C3C).setTimestamp()] });
                        } catch {}
                        try { const logCh = await client.channels.fetch(SESSION_LOG_CHANNEL_ID); if (logCh?.isTextBased()) await logCh.send({ embeds: [new EmbedBuilder()
                            .setTitle('❌ Session Auto-Cancelled — No-Show')
                            .setColor(0xE74C3C)
                            .addFields(
                                { name: '💼 Host',      value: `<@${latestSession.hostId}>`, inline: true },
                                { name: '🎯 Type',      value: latestSession.shiftType,       inline: true },
                                { name: '🕒 Time',      value: latestSession.time.split('|')[0].trim(), inline: true },
                                { name: '📋 Reason',    value: 'No confirmation within 8 minutes', inline: false }
                            )
                            .setFooter({ text: 'Kavià Café • Session Log' })
                            .setTimestamp()] }); } catch {}
                        // Post no-show alert to host recap channel immediately
                        try {
                            const recapCh = await client.channels.fetch('1493737413296525383');
                            if (recapCh?.isTextBased()) await recapCh.send({ embeds: [new EmbedBuilder()
                                .setTitle('⚠️ Session No-Show')
                                .setColor(0xFF6B35)
                                .setDescription(`<@${latestSession.hostId}> did not confirm their **${latestSession.shiftType}** session at **${latestSession.time}** on **${latestSession.scheduledDay}** and it has been auto-cancelled.`)
                                .setTimestamp()
                                .setFooter({ text: 'Kavià Café • Session No-Show Log' })
                            ] });
                        } catch {}
                    } catch (err) { console.error('Error auto cancelling session:', err); }
                }, 8 * 60 * 1000);
            } catch (err) { console.error('Error sending pre-session reminder:', err); }
        }, reminderDelay);
    }

    if (announcementDelay > 0) {
        setTimeout(async () => {
            try {
                const latestSession = await Session.findById(session._id);
                // Post as long as the session is still approved and not already announced.
                // We do NOT require hostConfirmed — the auto-cancel at the 8-min mark
                // handles no-shows; if it's still approved here it should be announced.
                if (!latestSession || latestSession.status !== 'approved') return;
                if (latestSession.announcementMessageId) return; // already announced
                await postAnnouncement(latestSession);
            } catch (err) { console.error('Error posting on-time announcement:', err); }
        }, announcementDelay);
    }

    if (finishCheckDelay > 0) {
        setTimeout(async () => {
            try {
                const latestSession = await Session.findById(session._id);
                if (!latestSession || latestSession.status === 'finished' || latestSession.status === 'cancelled') return;
                if (!latestSession.announcementMessageId) return;
                await sendFinishCheck(session._id);
            } catch (err) { console.error('Error scheduling finish check:', err); }
        }, finishCheckDelay);
    }
}

async function postAnnouncement(session) {
    try {
        const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');
        // Use the bundled fonts (same as the weekly schedule banner) so text renders on Railway
        try { GlobalFonts.registerFromPath(path.join(__dirname, 'commands', 'banner-font-bold.ttf'), 'KaviaFont'); } catch {}
        try { GlobalFonts.registerFromPath(path.join(__dirname, 'commands', 'banner-font-regular.ttf'), 'KaviaFontReg'); } catch {}
        const announcementGuild = await client.guilds.fetch(ANNOUNCEMENT_GUILD_ID);
        const announcementChannel = await announcementGuild.channels.fetch(ANNOUNCEMENT_CHANNEL_ID);
        const cohost = session.coHostId ? await client.users.fetch(session.coHostId).catch(() => null) : null;
        const cohostText = cohost ? `<@${cohost.id}>` : 'None';
        const pingRole = `<@&${SHIFT_PING_ROLE_ID}>`;
        const timeShortAnn = session.time.split('|')[0].trim();
        const hostUser = await client.users.fetch(session.hostId).catch(() => null);
        // Banner font only covers normal letters - fancy Unicode names render as boxes,
        // so use the display name only if it's plain text, otherwise the username.
        const plainText = s => typeof s === 'string' && /^[\x20-\x7E\u00C0-\u017F]+$/.test(s.trim());
        const hostName = !hostUser ? 'Host'
            : plainText(hostUser.globalName) ? hostUser.globalName.trim()
            : hostUser.username;

        // ── Generate banner image ──────────────────────────────────────────────
        let bannerAttachment = null;
        try {
            const bgIndex = Math.floor(Math.random() * 3) + 1;
            const bgPath = path.join(__dirname, 'commands', `banner-bg${bgIndex}.png`);
            const BW = 1200, BH = 300;
            const canvas = createCanvas(BW, BH);
            const ctx = canvas.getContext('2d');

            // Draw background
            const bg = await loadImage(bgPath);
            ctx.drawImage(bg, 0, 0, BW, BH);

            // Dark overlay
            ctx.fillStyle = 'rgba(10,0,25,0.32)';
            ctx.fillRect(0, 0, BW, BH);

            // ── KAVIA CAFÉ title ──
            ctx.save();
            ctx.font = 'bold 100px KaviaFont, sans-serif';
            ctx.textAlign = 'center';
            // glow
            ctx.shadowColor = 'rgba(200,80,255,0.9)';
            ctx.shadowBlur = 32;
            ctx.fillStyle = 'rgba(200,80,255,0.4)';
            ctx.fillText('KAVIA CAFÉ', BW / 2, 108);
            ctx.shadowBlur = 14;
            ctx.fillStyle = 'rgba(200,80,255,0.3)';
            ctx.fillText('KAVIA CAFÉ', BW / 2, 108);
            // solid white
            ctx.shadowBlur = 0;
            ctx.fillStyle = '#ffffff';
            ctx.fillText('KAVIA CAFÉ', BW / 2, 108);
            ctx.restore();

            // ── Slogan ──
            ctx.save();
            ctx.font = '26px KaviaFontReg, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillStyle = 'rgba(220,185,255,0.95)';
            ctx.fillText('Serve. Sip. Smile.', BW / 2, 142);
            ctx.restore();

            // ── Pill row: Shift | Host | HAPPENING NOW ──
            const pills = [
                { label: `Shift: ${session.shiftType || 'Regular Shift'}`, bg: 'rgba(70,30,110,0.82)',  fg: 'rgba(230,200,255,1)', glow: false },
                { label: `Host: ${hostName}`, bg: 'rgba(25,50,110,0.82)', fg: 'rgba(180,215,255,1)', glow: false },
                { label: 'HAPPENING NOW',                                       bg: 'rgba(110,20,70,0.82)', fg: 'rgba(255,175,230,1)', glow: true  },
            ];

            ctx.save();
            ctx.font = 'bold 22px KaviaFont, sans-serif';
            const PAD_X = 18, PAD_Y = 9, GAP = 16, RADIUS = 20;
            const pillWidths = pills.map(p => ctx.measureText(p.label).width + PAD_X * 2);
            const totalW = pillWidths.reduce((a, b) => a + b, 0) + GAP * (pills.length - 1);
            let px = (BW - totalW) / 2;
            const py = 200, ph = 44;

            for (let i = 0; i < pills.length; i++) {
                const { label, bg, fg, glow } = pills[i];
                const pw = pillWidths[i];

                // pill background
                ctx.beginPath();
                ctx.roundRect(px, py, pw, ph, RADIUS);
                ctx.fillStyle = bg;
                ctx.fill();

                // glow for HAPPENING NOW
                if (glow) {
                    ctx.shadowColor = 'rgba(220,60,180,0.8)';
                    ctx.shadowBlur = 14;
                }

                ctx.fillStyle = fg;
                ctx.textAlign = 'left';
                ctx.textBaseline = 'middle';
                ctx.fillText(label, px + PAD_X, py + ph / 2);
                ctx.shadowBlur = 0;
                px += pw + GAP;
            }
            ctx.restore();

            const bannerBuffer = canvas.toBuffer('image/png');
            bannerAttachment = { attachment: bannerBuffer, name: 'banner.png' };
        } catch (bannerErr) {
            console.error('[postAnnouncement] Banner generation failed:', bannerErr);
        }

        // ── Build embed ────────────────────────────────────────────────────────
        const announcementEmbed = new EmbedBuilder()
            .setTitle('☕ Shift Starting Now!')
            .setColor(0x9B59B6)
            .setDescription(`A shift is now being hosted at **Kavià Café**! Head in-game and join the fun.`)
            .setThumbnail(hostUser?.displayAvatarURL() ?? null)
            .addFields(
                { name: '💼 Host',    value: `<@${session.hostId}>`,        inline: true },
                { name: '🤝 Co-Host', value: cohostText,                     inline: true },
                { name: '🕒 Time',    value: timeShortAnn,                   inline: true },
                { name: '🎯 Type',    value: session.shiftType || 'Regular Shift', inline: true }
            )
            .setFooter({ text: 'Kavià Café • Session System' })
            .setTimestamp();

        if (bannerAttachment) announcementEmbed.setImage('attachment://banner.png');

        const sessionButtons = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setLabel('🎮 Join Game')
                .setStyle(ButtonStyle.Link)
                .setURL('https://www.roblox.com/games/109860649571330/Kavi-Cafe'),
            new ButtonBuilder()
                .setLabel('👥 Group')
                .setStyle(ButtonStyle.Link)
                .setURL('https://www.roblox.com/communities/13827902/Kavi-Cafe#!/about'),
            new ButtonBuilder()
                .setLabel('📋 Apply')
                .setStyle(ButtonStyle.Link)
                .setURL('https://www.roblox.com/games/109860649571330/Kavi-Cafe')
        );

        const msgPayload = {
            content: pingRole,
            embeds: [announcementEmbed],
            components: [sessionButtons],
        };
        if (bannerAttachment) msgPayload.files = [bannerAttachment];

        const msg = await announcementChannel.send(msgPayload);
        const autoDeleteAt = new Date(Date.now() + SESSION_POST_LIFETIME_MS);
        await Session.findByIdAndUpdate(session._id, { announcementMessageId: msg.id, announcementChannelId: ANNOUNCEMENT_CHANNEL_ID, sessionStarted: true, status: 'active', autoDeleteAt });
        scheduleAutoDelete(session._id, msg.id, SESSION_POST_LIFETIME_MS);
        postOrUpdateSessionInfoPanel().catch(() => {}); // refresh panel — session is now active
    } catch (err) { console.error('Error posting announcement:', err); }
}

async function sendFinishCheck(sessionId) {
    try {
        const latestSession = await Session.findById(sessionId);
        if (!latestSession || latestSession.status === 'finished' || latestSession.status === 'cancelled') return;
        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`ses_finished_${sessionId}`).setLabel('✅ Yes, session is finished').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`ses_notfinished_${sessionId}`).setLabel('❌ No, still going').setStyle(ButtonStyle.Danger)
        );
        try {
            const hostUser = await client.users.fetch(latestSession.hostId);
            await hostUser.send({
                embeds: [new EmbedBuilder().setTitle('🏁 Is your session finished?').setDescription(`It's been 25 minutes since your **${latestSession.shiftType}** started. Is it finished?\n\n*Only you can click these buttons.*`).setColor(0x3498DB).setTimestamp()],
                components: [row]
            });
        } catch { console.warn('[sendFinishCheck] Could not DM host:', latestSession.hostId); }
    } catch (err) { console.error('Error sending finish check:', err); }
}

// Session posts come down 2.5 hours after they go up, even if the host never answers the
// "Is your session finished?" DM. Pressing "No, still going" pushes this back (see ses_notfinished_).
const SESSION_POST_LIFETIME_MS = 2.5 * 60 * 60 * 1000;

function scheduleAutoDelete(sessionId, messageId, delay) {
    const MAX_TIMEOUT = 2147483647;
    if (delay > MAX_TIMEOUT) { setTimeout(() => scheduleAutoDelete(sessionId, messageId, delay - MAX_TIMEOUT), MAX_TIMEOUT); return; }
    setTimeout(async () => {
        try {
            const latestSession = await Session.findById(sessionId);
            if (!latestSession || latestSession.status === 'finished' || latestSession.status === 'cancelled') return;
            // The host said "still going", which moved the removal time later — wait until then
            const remaining = latestSession.autoDeleteAt ? new Date(latestSession.autoDeleteAt).getTime() - Date.now() : 0;
            if (remaining > 60 * 1000) return scheduleAutoDelete(sessionId, messageId, remaining);
            const announcementGuild = await client.guilds.fetch(ANNOUNCEMENT_GUILD_ID);
            const announcementChannel = await announcementGuild.channels.fetch(ANNOUNCEMENT_CHANNEL_ID);
            const msg = await announcementChannel.messages.fetch(messageId).catch(() => null);
            if (msg) await msg.delete().catch(err => console.error('[session] Could not delete session post:', err.message));
            await Session.findByIdAndUpdate(sessionId, { status: 'finished' });
            console.log(`[session] Auto-removed session post for ${latestSession.hostId} (host didn't press "finished")`);
        } catch (err) { console.error('Error auto deleting announcement:', err); }
    }, delay);
}

// ── Application DM session persistence ───────────────────────────────────────
async function saveAppDMSession(userId, appSession) {
    try {
        await AppDMSession.findByIdAndUpdate(userId, {
            _id:           userId,
            formId:        appSession.formId,
            formName:      appSession.formName,
            answers:       appSession.answers,
            questionIndex: appSession.questionIndex,
            isResubmit:    appSession.isResubmit || false,
            questions:     appSession.questions,
            state:         appSession.state,
            roblox:        appSession.roblox || null,
            timings:       appSession.timings || [],
            updatedAt:     new Date()
        }, { upsert: true, returnDocument: 'after' });
    } catch (err) {
        console.error('[appDM] Failed to save session for', userId, err.message);
    }
}

async function clearAppDMSession(userId) {
    try { await AppDMSession.findByIdAndDelete(userId); } catch {}
}

// ── Roblox group check for applications ──────────────────────────────────────
// At the end of an application the bot confirms the applicant's Roblox account
// (from a question that already asks for it, or by asking), checks whether they're
// in the Kavià Café group, shows it to staff, and gives a Join Group button if not.
const KAVIA_GROUP_URL = 'https://www.roblox.com/communities/13827902/Kavi-Cafe#!/about';

// Alliance / partnership applicants represent other groups — no Kavià group check
function appSkipsRobloxCheck(formName) { return /alliance|partner/i.test(formName || ''); }

// Index of a text question that already asks for their Roblox username (-1 if none)
function findRobloxQuestionIndex(questions) {
    return (questions || []).findIndex(q => {
        const t = typeof q === 'string' ? q : (q?.text || '');
        if (/^\s*\[(SCALE|CHOICE)/i.test(t)) return false;
        return /roblox|rblx/i.test(t) && /user\s*name|\bname\b|\buser\b|account|profile|\buser\s*id\b|\bid\b/i.test(t);
    });
}

// Finds a Roblox account from a username, "@username", a sentence containing it, or a profile link.
// Returns { id, username, displayName }, null if no such account, or { error: true } if Roblox didn't answer.
async function lookupRobloxUser(input) {
    const s = String(input || '').trim();
    if (!s) return null;
    try {
        const byId = s.match(/roblox\.com\/users\/(\d+)/i);
        if (byId) {
            const r = await fetch(`https://users.roblox.com/v1/users/${byId[1]}`);
            if (r.status === 404 || r.status === 400) return null;
            if (!r.ok) return { error: true, username: s };
            const u = await r.json();
            return { id: String(u.id), username: u.name, displayName: u.displayName };
        }
        // Whole answer first, then each word that could be a username
        const words = s.replace(/[@,.!?:;"'()]/g, ' ').split(/\s+/);
        const COMMON = new Set(['my','user','username','usernames','name','roblox','rblx','is','its','the','account','profile','and','called','display','displayname','not','but','also','here','this','that','you','your']);
        const whole = s.replace(/^@/, '');
        const candidates = /^[A-Za-z0-9_]{3,20}$/.test(whole)
            ? [whole]   // they just typed the username
            : [...new Set(words.reverse())].filter(w => /^[A-Za-z0-9_]{3,20}$/.test(w) && !COMMON.has(w.toLowerCase())).slice(0, 10);
        if (!candidates.length) return null;
        const r = await fetch('https://users.roblox.com/v1/usernames/users', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ usernames: candidates, excludeBannedUsers: false })
        });
        if (!r.ok) return { error: true, username: candidates[0] };
        const found = (await r.json())?.data || [];
        for (const c of candidates) {
            const u = found.find(x => String(x.requestedUsername).toLowerCase() === c.toLowerCase());
            if (u) return { id: String(u.id), username: u.name, displayName: u.displayName };
        }
        return null;
    } catch { return { error: true, username: s.slice(0, 20) }; }
}

// { inGroup: true, rank } / { inGroup: false } / null if Roblox didn't answer
async function checkKaviaGroup(robloxId) {
    try {
        const r = await fetch(`https://groups.roblox.com/v1/users/${robloxId}/groups/roles`);
        if (!r.ok) return null;
        const g = ((await r.json())?.data || []).find(x => String(x.group?.id) === String(ROBLOX_GROUP_ID));
        return g ? { inGroup: true, rank: g.role?.name || 'Member' } : { inGroup: false };
    } catch { return null; }
}

// Lookup + group check. null = no such account.
async function robloxCheck(input) {
    const u = await lookupRobloxUser(input);
    if (!u) return null;
    if (u.error) return { username: u.username, inGroup: null, checkFailed: true };
    const g = await checkKaviaGroup(u.id);
    return { id: u.id, username: u.username, displayName: u.displayName, inGroup: g ? g.inGroup : null, rank: g?.rank || null, checkFailed: !g };
}

// What staff see on the application
function robloxStaffLine(rbx) {
    const who = rbx.id ? `[${rbx.username}](https://www.roblox.com/users/${rbx.id}/profile)` : `**${rbx.username}**`;
    if (rbx.inGroup === true)  return `${who}\n✅ In the group — **${rbx.rank}**`;
    if (rbx.inGroup === false) return `${who}\n❌ Not in the Kavià Café group`;
    return `${who}\n⚠️ Couldn't check the group (Roblox didn't respond)`;
}

// What the applicant sees on their review
function robloxApplicantLine(rbx) {
    if (rbx.inGroup === true)  return `**${rbx.username}** — ✅ you're in the Kavià Café group (${rbx.rank})`;
    if (rbx.inGroup === false) return `**${rbx.username}** — ⚠️ you're **not in the Kavià Café group** yet. Please join with the button below before submitting.`;
    return `**${rbx.username}**`;
}

function joinGroupButton() {
    return new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Join Kavià Café Group').setEmoji('👥').setURL(KAVIA_GROUP_URL);
}

async function askAppRoblox(userId, appSession, send, notFoundName = null) {
    const link = await RobloxLink.findOne({ discordId: userId }).catch(() => null);
    const embed = new EmbedBuilder()
        .setTitle(`🎮 Last step — ${appSession.formName}`)
        .setColor(appSession.isResubmit ? 0xe67e22 : 0x5865f2)
        .setDescription(
            (notFoundName ? `⚠️ I couldn't find a Roblox account called **${String(notFoundName).slice(0, 40)}**.\n\n` : '') +
            'What is your **Roblox username**? *(your username, not your display name)*\n\nWe use it to check you\'re in the **Kavià Café** Roblox group.' +
            (link ? `\n\nIf it's **${link.robloxUsername}**, just press the button.` : ''))
        .setFooter({ text: 'Type your Roblox username below. Type "cancel" to cancel.' });
    const components = link ? [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`app_dmrbxuse_${userId}`).setLabel(`That's me: ${link.robloxUsername}`.slice(0, 80)).setEmoji('✅').setStyle(ButtonStyle.Success)
    )] : [];
    await send({ embeds: [embed], components });
}

// Called once every question is answered. Returns true if we asked for their Roblox
// username (the review is shown after they answer), false to go straight to review.
async function appRobloxStep(userId, appSession, send) {
    if (appSession.roblox || appSkipsRobloxCheck(appSession.formName)) return false;
    const qi = findRobloxQuestionIndex(appSession.questions);
    if (qi !== -1 && appSession.answers[qi]) {
        const r = await robloxCheck(appSession.answers[qi]);
        if (r) { appSession.roblox = { ...r, source: 'question' }; return false; }
    }
    const { pendingDMs } = require('./commands/application');
    appSession.state = 'roblox';
    pendingDMs.set(userId, appSession);
    await saveAppDMSession(userId, appSession);
    await askAppRoblox(userId, appSession, send, qi !== -1 ? appSession.answers[qi] : null);
    return true;
}

// The "Review Your Answers" message (fields, split across embeds if long)
async function sendAppReview(userId, appSession, send) {
    const { parseQuestion } = require('./commands/application');
    const rbx = appSession.roblox;
    const buttons = [
        new ButtonBuilder().setCustomId(`app_dmsubmit_${userId}`).setLabel('✅ Submit Application').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`app_dmrestart_${userId}`).setLabel('🔄 Start Over').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`app_dmnvm_${userId}`).setLabel('✖️ Never Mind').setStyle(ButtonStyle.Danger)
    ];
    if (rbx && rbx.inGroup === false) buttons.push(joinGroupButton());
    const reviewRow = new ActionRowBuilder().addComponents(...buttons);

    const truncA = (v, max = 1024) => v && v.length > max ? v.slice(0, max - 3) + '...' : (v || '*(no answer)*');
    const reviewFields = appSession.questions.map((q, i) => {
        const { display } = parseQuestion(q);
        return { name: `Q${i + 1}: ${display.length > 80 ? display.slice(0, 77) + '...' : display}`, value: truncA(appSession.answers[i]) };
    });
    if (rbx) reviewFields.unshift({ name: '🎮 Roblox Account', value: robloxApplicantLine(rbx).slice(0, 1024) });

    const reviewEmbeds = [];
    const REVIEW_LIMIT = 5500;
    let rFields = [], rSize = 0;
    for (const f of reviewFields) {
        const fs = f.name.length + f.value.length;
        if (rSize + fs > REVIEW_LIMIT || rFields.length >= 25) {
            reviewEmbeds.push(new EmbedBuilder()
                .setTitle(reviewEmbeds.length === 0 ? `📋 Review Your Answers — ${appSession.formName}` : `📋 ...continued`)
                .setColor(0xf1c40f).addFields(...rFields));
            rFields = [f]; rSize = fs;
        } else { rFields.push(f); rSize += fs; }
    }
    if (rFields.length > 0) {
        reviewEmbeds.push(new EmbedBuilder()
            .setTitle(reviewEmbeds.length === 0 ? `📋 Review Your Answers — ${appSession.formName}` : `📋 ...continued`)
            .setColor(0xf1c40f).addFields(...rFields)
            .setFooter({ text: 'Submit when you\'re happy, Start Over to redo, or Never Mind to cancel.' }));
    }
    for (let ri = 0; ri < reviewEmbeds.length; ri++) {
        await send({ embeds: [reviewEmbeds[ri]], components: ri === reviewEmbeds.length - 1 ? [reviewRow] : [] });
    }
}

// ── Application queue — one live "who's still waiting" list per log channel ──────
// Sits at the bottom of the log channel (re-posted when a new app arrives, edited when
// one is passed/declined), oldest first, so nobody gets skipped when 15+ apps come in.
const _appQueueLocks = new Map();
function fmtWaiting(ms) {
    const h = Math.floor(ms / 3600000);
    if (h < 1) return `${Math.max(1, Math.floor(ms / 60000))}m`;
    if (h < 48) return `${h}h`;
    return `${Math.floor(h / 24)}d`;
}
async function refreshAppQueue(client, channelId, { moveToBottom = false } = {}) {
    if (!channelId) return;
    const prev = _appQueueLocks.get(channelId) || Promise.resolve();
    const run = prev.catch(() => {}).then(() => _refreshAppQueue(client, channelId, moveToBottom));
    _appQueueLocks.set(channelId, run);
    return run.catch(err => console.error('[app queue] refresh failed:', err.message));
}
async function _refreshAppQueue(client, channelId, moveToBottom) {
    const { AppSubmission, AppQueueBoard, AppForm } = require('./db');
    const ch = await client.channels.fetch(channelId).catch(() => null);
    if (!ch?.isTextBased()) return;
    const pending = await AppSubmission.find({ logChannelId: channelId, status: { $in: ['pending', 'ticket_sent', 'ticket_opened'] } }).sort({ submittedAt: 1 });
    const board = await AppQueueBoard.findOne({ channelId });

    const now = Date.now();
    const byForm = new Map();
    for (const s of pending) {
        const key = s.status === 'pending' ? s.formName : '🎫 In a ticket — still needs Pass or Decline';
        if (!byForm.has(key)) byForm.set(key, []);
        byForm.get(key).push(s);
    }
    const embed = new EmbedBuilder()
        .setTitle('📋 Application Queue')
        .setColor(pending.length ? 0xf1c40f : 0x57f287)
        .setFooter({ text: 'Oldest first · updates by itself when apps are passed or declined' })
        .setTimestamp();
    if (!pending.length) {
        embed.setDescription('🎉 **All caught up!** No applications are waiting for a decision.');
    } else {
        const old = pending.filter(s => now - new Date(s.submittedAt).getTime() > 24 * 3600000).length;
        embed.setDescription(`**${pending.length}** application${pending.length === 1 ? '' : 's'} waiting for a decision` +
            (old ? ` · ⚠️ **${old}** waiting over a day` : '') +
            '\nPick one in the **dropdown** to Pass or Decline it right here, or click a button to read it first.');
        let embedChars = 400; // title + description + footer, roughly — Discord's cap is 6000 for the whole embed
        const goals = new Map((await AppForm.find({ _id: { $in: [...new Set(pending.map(s => s.formId).filter(Boolean))] } }, { name: 1, hiringGoal: 1 }).lean().catch(() => []))
            .filter(f => f.hiringGoal).map(f => [f.name, f.hiringGoal]));
        for (const [formName, subs] of [...byForm.entries()].slice(0, 25)) {
            const budget = Math.min(1024, 5600 - embedChars - 300);
            if (budget < 120) break;
            const lines = [];
            let used = 0, shown = 0;
            for (const s of subs) {
                const waited = now - new Date(s.submittedAt).getTime();
                const mid = s.logMessageIds?.[s.logMessageIds.length - 1] || s.logMessageId;
                const link = mid ? ` · [Open](https://discord.com/channels/${ch.guildId}/${channelId}/${mid})` : '';
                const extra = [s.likelyBy ? '⭐ Likely hire' : s.denyBy ? '🚫 Likely deny' : '', s.claimedByTag ? `👀 ${String(s.claimedByTag).replace(/#0$/, '')}` : '', appVotesText(s)].filter(Boolean).join(' · ');
                const line = `${waited > 24 * 3600000 ? '⚠️' : '🟡'} ${s.number ? `\`#${s.number}\` ` : ''}<@${s.userId}> · ${fmtWaiting(waited)}${extra ? ` · ${extra}` : ''}${link}`;
                if (used + line.length + 60 > budget) break;
                lines.push(line); used += line.length + 1; shown++;
            }
            if (shown < subs.length) lines.push(`…and **${subs.length - shown}** more — all in the dropdowns below`);
            const value = lines.join('\n');
            const goal = goals.get(formName), picked = subs.filter(s => s.likelyBy).length;
            const goalText = goal ? ` · 🎯 Hiring ${goal} · ⭐ ${picked}/${goal} picked${picked >= goal ? ' ✅' : ''}` : '';
            embed.addFields({ name: `${formName} — ${subs.length} waiting${goalText}`.slice(0, 256),
                value: (goal && picked >= goal && subs.length > picked ? `✅ **Spots filled** — the other **${subs.length - picked}** can be declined or offered another position.
` : '') + value });
            embedChars += value.length + formName.length + 30;
        }
    }

    // Every waiting app is always in a dropdown: 25 per dropdown, up to 5 dropdowns (125 apps).
    // Rows left over hold "open it" buttons for the oldest ones.
    const components = [];
    const groups = [];
    for (let i = 0; i < Math.min(pending.length, 125); i += 25) groups.push(pending.slice(i, i + 25));
    groups.forEach((group, k) => {
        const first = group[0], last = group[group.length - 1];
        const range = groups.length > 1 ? ` (${first.number ? `#${first.number}` : k * 25 + 1}–${last.number ? `#${last.number}` : k * 25 + group.length})` : '';
        components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
            .setCustomId(`appq_pick_${channelId}${k ? `_${k}` : ''}`)
            .setPlaceholder(`✍️ Pass or Decline an application${range}…`.slice(0, 150))
            .addOptions(group.map(s => ({
                label: `${s.number ? `#${s.number} ` : ''}${s.formName} · ${String(s.userTag || 'applicant').replace(/#0$/, '')}`.slice(0, 100),
                description: `${s.status === 'pending' ? 'Waiting' : 'In a ticket'} · ${fmtWaiting(now - new Date(s.submittedAt).getTime())}`,
                value: String(s._id),
                emoji: now - new Date(s.submittedAt).getTime() > 24 * 3600000 ? '⚠️' : '🟡',
            })))));
    });
    const btnSlots = (5 - components.length) * 5;
    const btns = pending.slice(0, btnSlots).map(s => {
        const mid = s.logMessageIds?.[s.logMessageIds.length - 1] || s.logMessageId;
        if (!mid) return null;
        const waited = now - new Date(s.submittedAt).getTime();
        const who = String(s.userTag || 'applicant').replace(/#0$/, '');
        const label = `${s.number ? `#${s.number} ` : ''}${s.formName} · ${who}`;
        return new ButtonBuilder().setStyle(ButtonStyle.Link)
            .setURL(`https://discord.com/channels/${ch.guildId}/${channelId}/${mid}`)
            .setLabel(label.length > 80 ? label.slice(0, 77) + '...' : label)
            .setEmoji(waited > 24 * 3600000 ? '⚠️' : '🟡');
    }).filter(Boolean);
    for (let i = 0; i < btns.length; i += 5) components.push(new ActionRowBuilder().addComponents(...btns.slice(i, i + 5)));
    if (pending.length > btns.length) embed.setFooter({ text: `Oldest first · every app is in the dropdown${groups.length > 1 ? 's' : ''} — picking one also gives you a 📋 Read it link` });
    if (pending.length > 125) embed.addFields({ name: '⚠️ Over 125 waiting', value: `Only the oldest 125 fit in the dropdowns — clear some and the rest show up.` });

    let msg = board?.messageId ? await ch.messages.fetch(board.messageId).catch(() => null) : null;
    if (msg && moveToBottom) {
        const last = (await ch.messages.fetch({ limit: 1 }).catch(() => null))?.first();
        if (last?.id !== msg.id) { await msg.delete().catch(() => {}); msg = null; }
    }
    if (msg) {
        await msg.edit({ embeds: [embed], components }).catch(() => {});
    } else {
        msg = await ch.send({ embeds: [embed], components });
        await AppQueueBoard.findOneAndUpdate({ channelId }, { channelId, messageId: msg.id }, { upsert: true });
    }
}

// Second button row on an application: 👀 claim · 👍/👎 votes · 🔔 remind
function appReviewRow(sub) {
    const id = String(sub._id);
    const up = sub.votesUp?.length || 0, down = sub.votesDown?.length || 0;
    const claimed = sub.claimedByTag ? String(sub.claimedByTag).replace(/#0$/, '') : null;
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`app_claim_${id}`)
            .setLabel(claimed ? `Reviewing: ${claimed}`.slice(0, 80) : "I'm reviewing")
            .setEmoji('👀').setStyle(claimed ? ButtonStyle.Primary : ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`app_voteup_${id}`).setLabel(String(up)).setEmoji('👍').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`app_votedown_${id}`).setLabel(String(down)).setEmoji('👎').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`app_remind_${id}`).setLabel('🔔 Remind Me').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`app_offer_${id}`).setEmoji('🔁')
            .setLabel(sub.offer?.status === 'pending' ? `Offered: ${sub.offer.formName}`.slice(0, 80) : 'Offer another position')
            .setStyle(sub.offer?.status === 'pending' ? ButtonStyle.Primary : ButtonStyle.Secondary)
    );
}

// ─────────────────────────── 🤖 AI check ───────────────────────────
// Free, no API: looks at how fast each typed answer came in, AI-style writing, and answers copied
// from other applicants. It's a HINT for reviewers — never proof, never an automatic decline.
const AI_PHRASES_STRONG = ['as an ai', 'delve', 'tapestry', 'a testament to', 'multifaceted', 'i hope this helps', 'certainly!', 'embark on', 'in today\'s fast-paced', 'it is important to note', 'it\'s important to note', 'plays a crucial role', 'navigate the complexities', 'rest assured', 'i am confident that my', 'unwavering', 'meticulous'];
const AI_PHRASES = ['i am passionate about', 'i\'m passionate about', 'furthermore', 'moreover', 'in conclusion', 'additionally,', 'foster', 'positive environment', 'welcoming environment', 'thrive', 'leverage', 'align with', 'valuable asset', 'contribute positively', 'strong communication skills', 'i believe i would be a great fit', 'i would be honored', 'seamless', 'invaluable', 'elevate', 'commitment to', 'dedication to', 'eager to contribute', 'enhance the', 'ensure that', 'in summary', 'overall,', 'firstly,', 'lastly,', 'a great asset'];
const aiWords = t => String(t || '').toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);
function aiShingles(t) { const w = aiWords(t), out = new Set(); for (let i = 0; i + 2 < w.length; i++) out.add(w.slice(i, i + 3).join(' ')); return out; }
function aiSimilar(a, b) { if (!a.size || !b.size) return 0; let n = 0; for (const x of a) if (b.has(x)) n++; return n / (a.size + b.size - n); }

// questions: form questions · answers: strings · timings: ms per answer (or empty) · others: [{ id, number, userId, answers }]
function analyzeAppAnswers({ questions = [], answers = [], timings = [], others = [] }) {
    const { parseQuestion } = require('./commands/application');
    let score = 0;
    const reasons = [], perQ = [];
    const otherSh = others.map(o => ({ o, sh: (o.answers || []).map(aiShingles) }));
    answers.forEach((ans, i) => {
        const q = questions[i] ? parseQuestion(questions[i]) : { type: 'text' };
        const text = String(ans || ''), lower = text.toLowerCase();
        const words = aiWords(text).length, flags = [];
        const ms = timings?.[i] ?? null;
        const entry = { i, words, ms: ms ?? null, flags };
        perQ.push(entry);
        if (q.type && q.type !== 'text') return;           // button answers can't be pasted
        // ⏱️ Speed: characters per second from the question being sent to the answer arriving
        if (ms && ms > 0 && text.length >= 80) {
            const cps = text.length / (ms / 1000);
            const secs = Math.max(1, Math.round(ms / 1000));
            if (cps >= 10) { score += 3; flags.push(`⚡ ${words} words in ${secs}s — likely pasted`); }
            else if (text.length >= 150 && cps >= 6) { score += 1.5; flags.push(`⏱️ ${words} words in ${secs}s — very fast`); }
        }
        // ✍️ AI-style phrases and formatting
        const strong = AI_PHRASES_STRONG.filter(p => lower.includes(p)), soft = AI_PHRASES.filter(p => lower.includes(p));
        const phraseScore = strong.length * 1.5 + soft.length * 0.5;
        if (phraseScore >= 1) { score += Math.min(3, phraseScore); flags.push(`✍️ AI-style wording: "${[...strong, ...soft].slice(0, 3).join('", "')}"`); }
        const dashes = (text.match(/—/g) || []).length;
        if (dashes >= 2) { score += 1; flags.push(`— ${dashes} long dashes (common in AI text)`); }
        if (/^\s*(\d+\.|[-•*])\s+\S/m.test(text) && /\n\s*(\d+\.|[-•*])\s+\S/.test(text) || /\*\*[^*]+\*\*/.test(text)) { score += 1; flags.push('📑 Essay-style formatting (lists / bold)'); }
        // 📋 Copied from another applicant
        if (words >= 12) {
            const sh = aiShingles(text);
            for (const { o, sh: osh } of otherSh) {
                const sim = Math.max(0, ...osh.map(x => aiSimilar(sh, x)));
                if (sim >= 0.6) { score += 3; flags.push(`📋 ${Math.round(sim * 100)}% the same as ${o.number ? `#${o.number}` : 'another app'} (<@${o.userId}>)`); break; }
            }
        }
    });
    perQ.forEach(p => { if (p.flags.length) reasons.push(`Q${p.i + 1}: ${p.flags[0]}`); });
    const pasted = perQ.some(p => p.flags.some(f => f.startsWith('⚡') || f.startsWith('📋')));
    const level = score >= 4 || (pasted && score >= 3) ? 'high' : score >= 2 || pasted ? 'medium' : 'low';
    return { level, score: Math.round(score * 10) / 10, reasons, perQ, timed: (timings || []).some(t => t > 0), at: new Date() };
}
// Runs the check for a saved submission (compares with other people's apps for the same form)
async function aiCheckSubmission(sub) {
    const { AppForm, AppSubmission } = require('./db');
    const form = await AppForm.findById(sub.formId).lean().catch(() => null);
    const others = await AppSubmission.find({ formId: String(sub.formId), userId: { $ne: sub.userId } }, { number: 1, userId: 1, answers: 1 })
        .sort({ submittedAt: -1 }).limit(300).lean().catch(() => []);
    return analyzeAppAnswers({ questions: form?.questions || [], answers: sub.answers || [], timings: sub.answerTimes || [], others });
}
const AI_LEVEL = { low: '🟢 Low', medium: '🟡 Medium', high: '🔴 High' };
function aiCheckLine(ai) {
    if (!ai) return null;
    const why = ai.reasons.length ? ai.reasons.slice(0, 4).join('\n') : 'No signs found';
    return `**${AI_LEVEL[ai.level]} chance of AI**\n${why}${ai.reasons.length > 4 ? `\n…and ${ai.reasons.length - 4} more` : ''}${ai.timed ? '' : '\n*(no typing-speed data)*'}\n*A hint, not proof — read the answers yourself.*`.slice(0, 1024);
}
client.aiCheckApp = aiCheckSubmission;

// The staff website calls this after changing a hiring goal
client.refreshAppQueue = channelId => refreshAppQueue(client, channelId);

// 🎯 Hiring goal progress for a form: ⭐ picks among apps still waiting vs. the goal
async function hiringProgress(formId) {
    const { AppForm, AppSubmission } = require('./db');
    const form = await AppForm.findById(formId).lean().catch(() => null);
    if (!form?.hiringGoal) return null;
    const waiting = await AppSubmission.find({ formId: String(formId), status: { $in: ['pending', 'ticket_sent', 'ticket_opened'] } }, { likelyBy: 1 }).lean();
    const picked = waiting.filter(s => s.likelyBy).length;
    return { goal: form.hiringGoal, picked, others: waiting.length - picked, formName: form.name };
}

// Third button row: ⭐ Likely hire / 🚫 Likely deny (with a reason) — narrows the waiting list down
const tagName = t => (t ? String(t).replace(/#0$/, '') : null);
function appLikelyRow(sub) {
    const hire = tagName(sub.likelyByTag), deny = tagName(sub.denyByTag);
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`app_likely_${String(sub._id)}`).setEmoji('⭐')
            .setLabel(hire ? `Likely hire · ${hire}`.slice(0, 80) : 'Likely hire')
            .setStyle(hire ? ButtonStyle.Success : ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`app_likelydeny_${String(sub._id)}`).setEmoji('🚫')
            .setLabel(deny ? `Likely deny · ${deny}`.slice(0, 80) : 'Likely deny')
            .setStyle(deny ? ButtonStyle.Danger : ButtonStyle.Secondary)
    );
}
// The "🧭 Leaning" field on the log post, so every reviewer sees the reason
const LEAN_FIELD = '🧭 Leaning';
function leanText(sub) {
    if (sub.likelyBy) return `⭐ **Likely hire** — ${tagName(sub.likelyByTag)}${sub.likelyReason ? `\n> ${sub.likelyReason.slice(0, 400)}` : ''}`;
    if (sub.denyBy) return `🚫 **Likely deny** — ${tagName(sub.denyByTag)}${sub.denyReason ? `\n> ${sub.denyReason.slice(0, 400)}` : ''}`;
    return null;
}
// New embeds + buttons for the log post message that holds the review buttons
function leanPayload(msg, sub) {
    const rows = msg.components.map(r => ActionRowBuilder.from(r));
    const i = rows.findIndex(r => r.components.some(c => String(c.data?.custom_id || '').startsWith('app_likely')));
    if (i >= 0) rows[i] = appLikelyRow(sub); else if (rows.length < 5) rows.push(appLikelyRow(sub));
    const embeds = msg.embeds.map(e => EmbedBuilder.from(e));
    const last = embeds[embeds.length - 1];
    if (last) {
        const fields = (last.data.fields || []).filter(f => f.name !== LEAN_FIELD);
        const text = leanText(sub);
        const size = JSON.stringify(last.data).length;
        if (text && fields.length < 25 && size + text.length < 5800) fields.push({ name: LEAN_FIELD, value: text, inline: false });
        last.setFields(fields);
    }
    return { embeds, components: rows };
}

// ── 🔁 Offer another position ──
const OPEN_APP_STATUSES = ['pending', 'ticket_sent', 'ticket_opened'];
// What each tier is, explained to the applicant in the offer (edit these to match your structure)
const OFFER_TIERS = {
    MR:    { name: 'MR (Middle Rank)', emoji: '🟢', short: 'Runs the café day to day',
             about: 'Middle Ranks run the café day to day: supervising shifts, helping newer staff, keeping orders and customers on track, and hosting sessions.' },
    HRPR:  { name: 'HR (Public Relations)', emoji: '🤝', short: 'Partners and alliances',
             about: 'Public Relations High Ranks look after our partners and alliances: handling alliance requests, representing Kavià Café in other communities, and keeping those relationships healthy.' },
    HRHR:  { name: 'HR (Human Resources)', emoji: '📋', short: 'Staff team, apps and trainings',
             about: 'Human Resources High Ranks look after the staff team: reviewing applications, handling tickets and staff concerns, running trainings, and keeping staff on track.' },
    SHRPR: { name: 'SHR (Public Relations)', emoji: '🌐', short: 'Leads the PR team',
             about: 'Public Relations Super High Ranks lead the PR team: overseeing alliances and partnerships, guiding PR staff, and making the bigger decisions about how we work with other groups.' },
    SHRHR: { name: 'SHR (Human Resources)', emoji: '🗂️', short: 'Leads the HR team',
             about: 'Human Resources Super High Ranks lead the HR team: overseeing staffing, applications and discipline, guiding HR staff, and making the bigger staff decisions.' },
    VP:    { name: 'Vice President (Presidential)', emoji: '🎖️', short: 'Presidential Team, leads the whole café',
             about: 'The Vice President is part of the Presidential Team: helping lead Kavià Café as a whole, overseeing every department, and working directly with the President on major decisions.' },
};

// Adds the 🔁 button to applications that were posted before it existed (runs on startup)
async function addOfferButtonToOpenApps(client) {
    const { AppSubmission } = require('./db');
    const subs = await AppSubmission.find({ status: { $in: OPEN_APP_STATUSES } }).catch(() => []);
    let updated = 0;
    for (const sub of subs) {
        const mid = sub.logMessageIds?.[sub.logMessageIds.length - 1] || sub.logMessageId;
        if (!mid || !sub.logChannelId) continue;
        const ch = await client.channels.fetch(sub.logChannelId).catch(() => null);
        const msg = ch ? await ch.messages.fetch(mid).catch(() => null) : null;
        if (!msg || msg.author.id !== client.user.id) continue;
        const ids = msg.components.flatMap(r => r.components.map(c => c.customId || ''));
        const hasOffer = ids.some(id => id.startsWith('app_offer_')), hasLikely = ids.some(id => id.startsWith('app_likelydeny_'));
        if (hasOffer && hasLikely) continue;
        const rows = msg.components.map(r => ActionRowBuilder.from(r));
        if (!hasOffer) {
            const i = rows.findIndex(r => r.components.some(c => String(c.data?.custom_id || '').startsWith('app_claim_')));
            if (i >= 0) rows[i] = appReviewRow(sub);
            else if (rows.length < 5) rows.push(appReviewRow(sub));
        }
        if (!hasLikely) {
            const li = rows.findIndex(r => r.components.some(c => String(c.data?.custom_id || '').startsWith('app_likely_')));
            if (li >= 0) rows[li] = appLikelyRow(sub); else if (rows.length < 5) rows.push(appLikelyRow(sub));
        }
        if (await msg.edit({ components: rows }).catch(() => null)) updated++;
        await new Promise(r => setTimeout(r, 400));
    }
    if (updated) console.log(`[apps] Added the newer review buttons (🔁 offer / ⭐ likely hire / 🚫 likely deny) to ${updated} open application(s)`);
}

// Re-draws the review row on the application's log post (after offering / an answer)
async function refreshAppReviewRow(client, sub) {
    const mid = sub.logMessageIds?.[sub.logMessageIds.length - 1] || sub.logMessageId;
    const ch = mid && sub.logChannelId ? await client.channels.fetch(sub.logChannelId).catch(() => null) : null;
    const msg = ch ? await ch.messages.fetch(mid).catch(() => null) : null;
    if (!msg) return;
    const rows = msg.components.map(r => ActionRowBuilder.from(r));
    const i = rows.findIndex(r => r.components.some(c => String(c.data?.custom_id || '').startsWith('app_claim_') || String(c.data?.custom_id || '').startsWith('app_offer_')));
    if (i < 0) return;
    rows[i] = appReviewRow(sub);
    await msg.edit({ components: rows }).catch(() => {});
}

// A short note under the application's log post
async function noteOnAppLog(client, sub, payload) {
    const mid = sub.logMessageIds?.[sub.logMessageIds.length - 1] || sub.logMessageId;
    const ch = sub.logChannelId ? await client.channels.fetch(sub.logChannelId).catch(() => null) : null;
    if (!ch?.isTextBased()) return;
    const msg = mid ? await ch.messages.fetch(mid).catch(() => null) : null;
    if (msg) await msg.reply({ ...payload, allowedMentions: { parse: [] } }).catch(() => ch.send({ ...payload, allowedMentions: { parse: [] } }).catch(() => {}));
    else await ch.send({ ...payload, allowedMentions: { parse: [] } }).catch(() => {});
}
function appVotesText(sub) {
    const up = sub.votesUp?.length || 0, down = sub.votesDown?.length || 0;
    return up || down ? `👍${up} 👎${down}` : '';
}

// ── Linking applications ↔ tickets ──
// Asked in DMs right after submitting, when they already have a ticket open
function appLinkQuestion(sub, ticketChannels) {
    const label = `**${sub.formName}**${sub.number ? ` (#${sub.number})` : ''}`;
    const row = new ActionRowBuilder().addComponents(
        ...ticketChannels.slice(0, 3).map(c => new ButtonBuilder().setCustomId(`applink_${sub._id}_${c.id}`)
            .setLabel(`Yes — #${c.name}`.slice(0, 80)).setStyle(ButtonStyle.Success)),
        new ButtonBuilder().setCustomId(`applink_${sub._id}_none`).setLabel("No, it's about something else").setStyle(ButtonStyle.Secondary));
    return { embeds: [new EmbedBuilder().setColor(0xf1c40f).setTitle('🎫 You already have a ticket open')
        .setDescription(`Is ${ticketChannels.length === 1 ? `your ticket <#${ticketChannels[0].id}>` : 'one of your open tickets'} about your ${label} application?\n\nIf you say yes, updates about this application will be posted there. Otherwise they'll come to your DMs.`)],
        components: [row] };
}
// Asked inside a brand-new ticket when they have applications without a ticket
function appLinkTicketQuestion(userId, subs, ticketChannelId) {
    const row = new ActionRowBuilder().addComponents(
        ...subs.slice(0, 4).map(s => new ButtonBuilder().setCustomId(`applink_${s._id}_${ticketChannelId}`)
            .setLabel(`${s.formName}${s.number ? ` #${s.number}` : ''}`.slice(0, 80)).setEmoji('📋').setStyle(ButtonStyle.Primary)),
        new ButtonBuilder().setCustomId(`applink_none_${ticketChannelId}`).setLabel('Something else').setStyle(ButtonStyle.Secondary));
    return { content: `<@${userId}>`, allowedMentions: { users: [userId] },
        embeds: [new EmbedBuilder().setColor(0xf1c40f).setTitle('📋 Is this ticket about an application?')
            .setDescription(subs.length === 1 ? 'You have an application waiting. Is this ticket about it?' : 'You have applications waiting. Which one is this ticket about? (Pick one — each application gets its own ticket.)')],
        components: [row] };
}

// "📋 My Applications" — what the applicant sees
async function buildMyApplications(userId) {
    const { AppSubmission } = require('./db');
    const subs = await AppSubmission.find({ userId }).sort({ submittedAt: -1 }).limit(10);
    const embed = new EmbedBuilder().setTitle('📋 Your Applications').setColor(0x5865f2);
    if (!subs.length) return embed.setDescription("You haven't sent any applications yet. Pick one on the applications board to apply!");
    const lines = subs.map(s => {
        const when = s.submittedAt ? ` · sent <t:${Math.floor(new Date(s.submittedAt).getTime() / 1000)}:R>` : '';
        const name = `**${s.formName}**${s.number ? ` (#${s.number})` : ''}`;
        if (s.status === 'passed')      return `✅ ${name} — **Accepted!**${when}`;
        if (s.status === 'declined')    return `❌ ${name} — Declined${when}${s.declineReason ? `\n> ${String(s.declineReason).slice(0, 150)}` : ''}`;
        if (s.status === 'ticket_sent') return `🎫 ${name} — Staff want to talk to you, please open a ticket${when}`;
        return `🟡 ${name} — Waiting for review${s.claimedBy ? ' · 👀 a staff member is looking at it' : ''}${when}`;
    });
    return embed.setDescription(lines.join('\n\n').slice(0, 4000))
        .setFooter({ text: 'Results are also posted in your ticket (or your DMs).' });
}

// ── Rank on accept (asks the staff member first) ──
const RANK_PERM_ROLE_ID = '1493354187109433434';       // same as /changerank (main server)
const RANK_PERM_ROLE_ID_2 = '1417859320321802362';     // same as /grouppromote (second server)
async function canRankInGroup(client, userId) {
    for (const [gid, rid] of [['1370892833182974035', RANK_PERM_ROLE_ID], ['1372680943592280217', RANK_PERM_ROLE_ID_2]]) {
        const g = client.guilds.cache.get(gid) || await client.guilds.fetch(gid).catch(() => null);
        const m = g ? await g.members.fetch(userId).catch(() => null) : null;
        if (m?.roles.cache.has(rid)) return true;
    }
    return false;
}
// Passed but not in the Roblox group → tell the applicant (their ticket, else DMs) with a Join button
async function sendJoinGroupNudge(client, sub) {
    const payload = {
        content: `<@${sub.userId}>`, allowedMentions: { users: [sub.userId] },
        embeds: [new EmbedBuilder().setColor(0xf1c40f).setTitle('👥 One more step: join the Roblox group')
            .setDescription(`Congrats on passing **${sub.formName}**! 🎉\n\nTo get your rank, **${sub.roblox.username}** needs to join the **Kavià Café** Roblox group. Press the button below and join. Staff are told automatically as soon as you're in.`)],
        components: [new ActionRowBuilder().addComponents(joinGroupButton())],
    };
    const ticketCh = sub.ticketChannelId ? await client.channels.fetch(sub.ticketChannelId).catch(() => null) : null;
    if (ticketCh?.isTextBased()) { if (await ticketCh.send(payload).catch(() => null)) return true; }
    const user = await client.users.fetch(sub.userId).catch(() => null);
    return !!(user && await user.send({ ...payload, content: null }).catch(() => null));
}

// Every 15 min: did any accepted applicant join the group? → post in the app channel with a Rank button
async function checkAcceptedGroupJoins(client) {
    const { AppSubmission } = require('./db');
    const waiting = await AppSubmission.find({ waitingGroupJoin: true, status: 'passed' }).catch(() => []);
    for (const sub of waiting) {
        if (Date.now() - new Date(sub.waitingGroupSince || 0).getTime() > 14 * 86400000) {
            await AppSubmission.updateOne({ _id: sub._id }, { waitingGroupJoin: false }); continue; // gave up after 2 weeks
        }
        const g = await checkKaviaGroup(sub.roblox?.id);
        if (!g?.inGroup) continue;
        await AppSubmission.updateOne({ _id: sub._id }, { waitingGroupJoin: false });
        const ch = await client.channels.fetch(sub.logChannelId).catch(() => null);
        if (!ch?.isTextBased()) continue;
        const mid = sub.logMessageIds?.[sub.logMessageIds.length - 1] || sub.logMessageId;
        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`app_rankoffer_${sub._id}`).setLabel('Rank them').setEmoji('🎮').setStyle(ButtonStyle.Success));
        if (mid) row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Their application').setEmoji('📋')
            .setURL(`https://discord.com/channels/${ch.guildId}/${sub.logChannelId}/${mid}`));
        await ch.send({ embeds: [new EmbedBuilder().setColor(0x57f287).setTitle('👥 Joined the Roblox group')
            .setDescription(`<@${sub.userId}> (**${sub.roblox.username}**) was accepted for **${sub.formName}**${sub.number ? ` (#${sub.number})` : ''} and has now joined the group (**${g.rank}**). Ready to be ranked.`)],
            components: [row] }).catch(() => {});
    }
}

async function buildRankOffer(client, sub, staffId) {
    if (!sub.roblox?.id) return null;
    const { getGroupRanks, getUserRankInGroup } = require('./commands/roblox');
    const groupId = process.env.ROBLOX_MAIN_GROUP || ROBLOX_GROUP_ID;
    const [current, ranks] = await Promise.all([getUserRankInGroup(groupId, sub.roblox.id), getGroupRanks(groupId)]);
    const who = `**${sub.roblox.username}**`;
    if (!current) return { content: `🎮 ${who} isn't in the Roblox group yet, so they can't be ranked yet. When they join, I'll post in the application channel with a **🎮 Rank them** button.` };
    if (!(await canRankInGroup(client, staffId))) return { content: `🎮 ${who} is **${current.name}** in the Roblox group. You don't have ranking permission — ask someone who does to rank them.` };
    const options = ranks.sort((a, b) => a.rank - b.rank).slice(0, 25).map(r => ({
        label: r.name.slice(0, 100), value: String(r.id), description: r.id === current.id ? 'Their current rank' : undefined,
    }));
    if (!options.length) return null;
    return {
        content: `🎮 Do you want to rank ${who} in the Roblox group? They're currently **${current.name}**.\nPick a rank, or press **Don't rank**.`,
        components: [
            new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`app_rankpick_${sub._id}`).setPlaceholder('Pick their new rank…').addOptions(options)),
            new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`app_rankskip_${sub._id}`).setLabel("Don't rank").setStyle(ButtonStyle.Secondary)),
        ],
    };
}

// Every 72 hours: if anything in this channel has waited over a day, ping the review role(s)
const APP_REMINDER_EVERY_MS = 72 * 3600000;
async function remindStaleApps(client, board) {
    const { AppSubmission, AppForm, AppQueueBoard } = require('./db');
    if (board.lastReminderAt && Date.now() - new Date(board.lastReminderAt).getTime() < APP_REMINDER_EVERY_MS) return false;
    const stale = await AppSubmission.find({ logChannelId: board.channelId, status: { $in: ['pending', 'ticket_sent', 'ticket_opened'] }, submittedAt: { $lt: new Date(Date.now() - 24 * 3600000) } });
    if (!stale.length) return false;
    const ch = await client.channels.fetch(board.channelId).catch(() => null);
    if (!ch?.isTextBased()) return false;
    const forms = await AppForm.find({ _id: { $in: [...new Set(stale.map(s => s.formId))] } }).catch(() => []);
    const roles = [...new Set(forms.map(f => f.notifyRoleId || '1480839573390233702'))];
    if (!roles.length) roles.push('1480839573390233702');
    if (board.reminderMessageId) await ch.messages.fetch(board.reminderMessageId).then(m => m.delete()).catch(() => {});
    const msg = await ch.send({ content: `${roles.map(r => `<@&${r}>`).join(' ')} ⚠️ **${stale.length}** application${stale.length === 1 ? ' has' : 's have'} been waiting over a day. Check the queue below 👇` }).catch(() => null);
    await AppQueueBoard.updateOne({ _id: board._id }, { lastReminderAt: new Date(), reminderMessageId: msg?.id || null });
    return true;
}

// Re-colour every part of an application's log post and show who handled it
async function markAppDecided(client, sub, { status, byTag, reason = null }) {
    const look = {
        passed:      { color: 0x57f287, tag: '✅ PASSED',          footer: `✅ Passed by ${byTag}` },
        declined:    { color: 0xe74c3c, tag: '❌ DECLINED',        footer: `❌ Declined by ${byTag}${reason ? ` · Reason: ${reason.slice(0, 80)}${reason.length > 80 ? '...' : ''}` : ''}` },
        ticket_sent: { color: 0x3498db, tag: '🎫 SENT TO TICKET',  footer: `🎫 Sent to ticket by ${byTag}` },
    }[status];
    if (!look || !sub.logChannelId) return;
    const ch = await client.channels.fetch(sub.logChannelId).catch(() => null);
    if (!ch) return;
    const ids = sub.logMessageIds?.length ? sub.logMessageIds : [sub.logMessageId].filter(Boolean);
    for (let i = 0; i < ids.length; i++) {
        const m = await ch.messages.fetch(ids[i]).catch(() => null);
        if (!m?.embeds?.[0]) continue;
        const e = EmbedBuilder.from(m.embeds[0]).setColor(look.color);
        const title = m.embeds[0].title || '';
        if (i === 0) e.setTitle(`${look.tag} · ${title.replace(/^📋\s*/, '')}`.slice(0, 256));
        if (i === ids.length - 1) e.setFooter({ text: look.footer + (appVotesText(sub) ? ` · ${appVotesText(sub)}` : '') });
        // Sent to a ticket isn't final — keep Pass / Decline (drop the ticket button)
        const keep = status === 'ticket_sent'
            ? m.components.map(r => ActionRowBuilder.from(r)).map(r => r.setComponents(r.components.filter(c => !String(c.data?.custom_id || '').startsWith('app_ticket_')))).filter(r => r.components.length)
            : [];
        await m.edit({ content: m.content || null, embeds: [e], components: i === ids.length - 1 ? keep : m.components }).catch(() => {});
    }
    refreshAppQueue(client, sub.logChannelId);
}

// They gave a valid Roblox account — move on to the review
async function finishAppRobloxStep(userId, appSession, rbx, send) {
    const { pendingDMs } = require('./commands/application');
    appSession.roblox = rbx;
    appSession.state = 'review';
    pendingDMs.set(userId, appSession);
    await saveAppDMSession(userId, appSession);
    await sendAppReview(userId, appSession, send);
}

async function restoreAppDMSessions() {
    try {
        const { pendingDMs } = require('./commands/application');
        const records = await AppDMSession.find({});
        for (const rec of records) {
            if (pendingDMs.has(rec._id)) continue;
            pendingDMs.set(rec._id, {
                formId:        rec.formId,
                formName:      rec.formName,
                answers:       rec.answers || [],
                questionIndex: rec.questionIndex || 0,
                isResubmit:    rec.isResubmit || false,
                questions:     rec.questions || [],
                state:         rec.state || 'intro',
                roblox:        rec.roblox || null,
                timings:       rec.timings || [],
                askedAt:       Date.now()          // the question gets re-sent below
            });
            // Notify the applicant the bot restarted
            try {
                const user = await client.users.fetch(rec._id).catch(() => null);
                if (user && rec.state === 'active') {
                    const { parseQuestion } = require('./commands/application');
                    const q = parseQuestion(rec.questions[rec.questionIndex]);
                    let content = `🔄 **The bot restarted mid-application — picking up where you left off!**\n\n**Question ${rec.questionIndex + 1} of ${rec.questions.length}:**\n${q.display}`;
                    let components = [];
                    if (q.type === 'scale') {
                        const { StringSelectMenuBuilder, ActionRowBuilder } = require('discord.js');
                        components = [new ActionRowBuilder().addComponents(
                            new StringSelectMenuBuilder()
                                .setCustomId(`app_dmscale_${rec.formId}`)
                                .setPlaceholder('Select a rating...')
                                .addOptions([1,2,3,4,5,6,7,8,9,10].map(n => ({ label: `${n}`, value: `${n}` })))
                        )];
                    } else if (q.type === 'choice') {
                        const { StringSelectMenuBuilder, ActionRowBuilder } = require('discord.js');
                        components = [new ActionRowBuilder().addComponents(
                            new StringSelectMenuBuilder()
                                .setCustomId(`app_dmchoice_${rec.formId}`)
                                .setPlaceholder('Select an option...')
                                .addOptions(q.choices.map(c => ({ label: c, value: c })))
                        )];
                    } else {
                        content += '\n\n*Reply to this message with your answer.*';
                    }
                    await user.send({ content, components }).catch(() => {});
                } else if (user && rec.state === 'intro') {
                    await user.send({ content: `🔄 **The bot restarted.** Your application for **${rec.formName}** was reset — please click the Apply button in the channel to start again. Sorry for the inconvenience!` }).catch(() => {});
                    pendingDMs.delete(rec._id);
                    await clearAppDMSession(rec._id);
                } else if (user && rec.state === 'roblox') {
                    await askAppRoblox(rec._id, pendingDMs.get(rec._id), p => user.send({ content: '🔄 **The bot restarted — picking up where you left off!**', ...p })).catch(() => {});
                } else if (user && rec.state === 'review') {
                    await user.send({ content: `🔄 **The bot restarted mid-review.** Please re-answer the last question — your previous answers were saved up to that point.` }).catch(() => {});
                }
            } catch {}
        }
        if (records.length) console.log(`[appDM] Restored ${records.length} in-progress application session(s)`);
    } catch (err) {
        console.error('[appDM] Failed to restore sessions:', err.message);
    }
}

async function restoreSessions() {
    try {
        const sessions = await Session.find({ status: { $in: ['approved', 'active'] } });
        for (const session of sessions) {
            if (session.status === 'approved') {
                const fireAt = new Date(session.sessionFireAt).getTime();
                if (fireAt > Date.now()) {
                    // Session hasn't fired yet — schedule normally
                    await scheduleSession(session);
                } else {
                    // Bot was offline when session was supposed to fire — announce it now
                    const missedBy = Date.now() - fireAt;
                    if (missedBy < 2 * 60 * 60 * 1000) {
                        // Missed by less than 2 hours — fire it immediately (better late than never)
                        console.log(`[restoreSessions] Session ${session._id} missed by ${Math.round(missedBy / 60000)}min — announcing now`);
                        await scheduleSession(session); // negative delays fire immediately in Node.js
                    } else {
                        // Missed by more than 2 hours — cancel it gracefully
                        console.log(`[restoreSessions] Session ${session._id} missed by ${Math.round(missedBy / 60000)}min — marking cancelled`);
                        await Session.findByIdAndUpdate(session._id, { status: 'auto_cancelled' });
                        // Notify host
                        try {
                            const host = await client.users.fetch(session.hostId).catch(() => null);
                            if (host) await host.send({
                                embeds: [new EmbedBuilder()
                                    .setColor(0xff4444)
                                    .setTitle('⚠️ Session Missed — Bot Was Offline')
                                    .setDescription(`Your session was scheduled but the bot was offline when it was supposed to fire. It has been automatically cancelled.\n\nUse </session schedule:0> to reschedule.`)
                                    .setFooter({ text: 'Kavià Café Bot' })
                                ]
                            }).catch(() => {});
                        } catch {}
                    }
                }
            }
            if (session.status === 'active' && session.announcementMessageId) {
                // On restart, remove it at its saved time (2.5h after start, later if the host said "still going").
                // Posts from before this change were saved with a 24h time — cap those at 2.5h after start.
                const fireAt = new Date(session.sessionFireAt).getTime();
                const savedDeleteAt = session.autoDeleteAt ? new Date(session.autoDeleteAt).getTime() : fireAt + SESSION_POST_LIFETIME_MS;
                const deleteAt = savedDeleteAt - fireAt > 23 * 60 * 60 * 1000 ? fireAt + SESSION_POST_LIFETIME_MS : savedDeleteAt;
                const timeLeft = deleteAt - Date.now();
                if (timeLeft > 0) scheduleAutoDelete(session._id, session.announcementMessageId, timeLeft);
                else scheduleAutoDelete(session._id, session.announcementMessageId, 0);
                const finishCheckDelay = new Date(session.sessionFireAt).getTime() + 25 * 60 * 1000 - Date.now();
                if (finishCheckDelay > 0) {
                    setTimeout(async () => { await sendFinishCheck(session._id); }, finishCheckDelay);
                } else {
                    // Finish check was missed — send it now
                    await sendFinishCheck(session._id);
                }
            }
        }
        console.log(`✅ Restored ${sessions.length} active sessions`);
    } catch (err) { console.error('Error restoring sessions:', err); }
}

async function cleanupStaleSessions() {
    try {
        const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
        // Use sessionFireAt (not createdAt) so we don't wipe sessions scheduled far in advance
        const staleSessions = await Session.find({
            status: { $in: ['pending', 'approved', 'active'] },
            sessionFireAt: { $lt: cutoff }
        });
        for (const session of staleSessions) {
            if (session.announcementMessageId) {
                try {
                    const announcementGuild = await client.guilds.fetch(ANNOUNCEMENT_GUILD_ID);
                    const announcementChannel = await announcementGuild.channels.fetch(ANNOUNCEMENT_CHANNEL_ID);
                    const msg = await announcementChannel.messages.fetch(session.announcementMessageId).catch(() => null);
                    if (msg) await msg.delete().catch(() => {});
                } catch {}
            }
            await Session.findByIdAndUpdate(session._id, { status: 'finished' });
        }
        if (staleSessions.length > 0) console.log(`✅ Cleaned up ${staleSessions.length} stale sessions`);
    } catch (err) { console.error('Error cleaning up stale sessions:', err); }
}

async function restoreLOAs() {
    try {
        const now = new Date();

        // Auto-expire LOAs whose return date has already passed and were never closed
        const expired = await LOA.updateMany(
            { status: { $in: ['approved', 'extended'] }, returnDateParsed: { $lt: now } },
            { $set: { status: 'expired' } }
        );
        if (expired.modifiedCount > 0) {
            console.log(`[restoreLOAs] Auto-expired ${expired.modifiedCount} overdue LOAs`);
        }

        // Only restore reminders for LOAs still within their active period
        const activeLOAs = await LOA.find({
            status: 'approved',
            returnReminderSent: false,
            returnDateParsed: { $gt: now }
        });
        for (const loa of activeLOAs) scheduleLOAReturnReminder(loa, client);
        console.log(`✅ Restored ${activeLOAs.length} active LOAs`);
    } catch (err) { console.error('Error restoring LOAs:', err); }
}

async function restoreTicketInactivity() {
    try {
        const activeTickets = await Ticket.find({ status: { $in: ['open', 'claimed'] } });
        for (const ticket of activeTickets) {
            try {
                const guild = await client.guilds.fetch(ticket.serverId).catch(() => null);
                if (!guild) continue;
                scheduleTicketInactivity(ticket, guild);
            } catch {}
        }
        console.log(`✅ Restored inactivity timers for ${activeTickets.length} tickets`);
    } catch (err) { console.error('Error restoring ticket inactivity timers:', err); }
}
async function checkBirthdays() {
    try {
        const { BIRTHDAY_CHANNEL_ID, BIRTHDAY_GUILD_ID } = require('./commands/birthday');
        const now = new Date();
        const currentMonth = now.getMonth() + 1;
        const currentDay = now.getDate();
        const currentYear = now.getFullYear();

        const matches = await Birthday.find({ month: currentMonth, day: currentDay });
        if (matches.length === 0) return;

        const guild = await client.guilds.fetch(BIRTHDAY_GUILD_ID).catch(() => null);
        if (!guild) return;
        const channel = await guild.channels.fetch(BIRTHDAY_CHANNEL_ID).catch(() => null);
        if (!channel?.isTextBased()) return;

        for (const record of matches) {
            if (record.lastAnnouncedYear === currentYear) continue;
            try {
                await channel.send({
                    content: `🎉 <@${record._id}>`,
                    embeds: [new EmbedBuilder()
                        .setTitle('🎂 Happy Birthday!')
                        .setDescription(`Everyone wish <@${record._id}> a very **Happy Birthday**! 🎉🎈\n\nWe hope you have an amazing day!`)
                        .setColor(0xF39C12)
                        .setTimestamp()
                    ]
                });
                await Birthday.findByIdAndUpdate(record._id, { lastAnnouncedYear: currentYear });
            } catch (err) { console.error(`Error announcing birthday for ${record._id}:`, err); }
        }
    } catch (err) { console.error('Error checking birthdays:', err); }
}


// ========== ROBLOX GROUP TRACKER ==========
async function getRobloxGroupCount() {
    try {
        const res = await fetch(`https://groups.roblox.com/v1/groups/${ROBLOX_GROUP_ID}`);
        const data = await res.json();
        return data.memberCount || null;
    } catch (err) { console.warn(`[roblox] Couldn't reach Roblox for the group count (${err.cause?.code || err.message}) — will try again next check`); return null; }
}

async function checkRobloxGroupCount(client) {
    try {
        const currentCount = await getRobloxGroupCount();
        if (!currentCount || currentCount === lastRobloxMemberCount) return;
        const gained = currentCount > lastRobloxMemberCount;
        const diff = Math.abs(currentCount - lastRobloxMemberCount);
        const awayFromGoal = Math.abs(robloxMemberGoal - currentCount);
        const channel = await client.channels.fetch(ROBLOX_COUNT_CHANNEL_ID).catch(() => null);
        if (!channel?.isTextBased()) return;
        if (currentCount >= robloxMemberGoal) {
            await channel.send({ content: `🎉 **We hit ${robloxMemberGoal.toLocaleString()} members in the Roblox group!** Thank you all so much — the new goal is **${(robloxMemberGoal + 1000).toLocaleString()}**! 🎊` });
            robloxMemberGoal += 1000;
        } else {
            const emoji = gained ? '🌟' : '😢';
            const action = gained ? `Kavià Cafe has gained **${diff} new member${diff !== 1 ? 's' : ''}**!` : `Kavià Cafe has lost **${diff} member${diff !== 1 ? 's' : ''}**!`;
            const goalText = `We are now at **${currentCount.toLocaleString()} members**, only **${awayFromGoal.toLocaleString()}** away from our goal of **${robloxMemberGoal.toLocaleString()} members**.`;
            await channel.send({ content: `${emoji} ${action} ${goalText}` });
        }
        lastRobloxMemberCount = currentCount;
    } catch (err) { console.error('Error checking Roblox group count:', err); }
}

// ========== MOD REPORT ==========
function getWeekStart() {
    const now = new Date();
    const day = now.getUTCDay();
    const diff = now.getUTCDate() - day;
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), diff, 0, 0, 0, 0));
}

// Staff message counts are stored per week (weekStartDate = the week weeklyCount belongs to) and roll
// over by themselves on the person's next message, so they're right even if a weekly reset never ran.
// For the report that runs at the start of a new week, this returns the week that just ENDED and the one before it.
function staffWeekCounts(log, weekStart = getWeekStart()) {
    if (!log?.weekStartDate) return { reported: 0, before: 0 };
    const wsd = new Date(log.weekStartDate).getTime();
    const W = 7 * 24 * 60 * 60 * 1000, now = weekStart.getTime();
    if (wsd >= now)         return { reported: log.lastWeekCount || 0, before: log.prevWeekCount || 0 }; // already talked in the new week
    if (wsd === now - W)    return { reported: log.weeklyCount || 0,   before: log.lastWeekCount || 0 };
    if (wsd === now - 2 * W) return { reported: 0,                     before: log.weeklyCount || 0 };
    return { reported: 0, before: 0 }; // quiet for 2+ weeks
}

async function postWeeklyStats(client) {
    try {
        const channel = await client.channels.fetch(WEEKLY_STATS_CHANNEL_ID).catch(() => null);
        if (!channel?.isTextBased()) return;

        const guild = await client.guilds.fetch(MOD_REPORT_GUILD_ID).catch(() => null);
        if (!guild) return;
        await guild.members.fetch();

        const weekStart = getWeekStart();
        const lastWeekStart = new Date(weekStart.getTime() - 7 * 24 * 60 * 60 * 1000);

        // Get current Roblox group count
        const currentRobloxCount = await getRobloxGroupCount() || lastRobloxMemberCount;
        const robloxGainedThisWeek = currentRobloxCount - weekStartRobloxCount;
        const robloxGainedLastWeek = weekStartRobloxCount - lastWeekRobloxCount;
        const robloxDiff = robloxGainedThisWeek - robloxGainedLastWeek;

        // Discord stats
        const discordNetThisWeek = weeklyDiscordJoins - weeklyDiscordLeaves;
        const discordNetLastWeek = lastWeekDiscordJoins - lastWeekDiscordLeaves;
        const discordNetDiff = discordNetThisWeek - discordNetLastWeek;
        const msgDiff = weeklyTotalMessages - lastWeekTotalMessages;

        // Ticket stats
        const { Ticket, Session } = require('./db');
        const ticketsOpened = await Ticket.countDocuments({ serverId: MOD_REPORT_GUILD_ID, createdAt: { $gte: lastWeekStart, $lt: weekStart } });
        const ticketsClosed = await Ticket.countDocuments({ serverId: MOD_REPORT_GUILD_ID, closedAt: { $gte: lastWeekStart, $lt: weekStart } });
        const sessionsHosted = await Session.countDocuments({ status: { $in: ['finished', 'active'] }, createdAt: { $gte: lastWeekStart, $lt: weekStart } });

        // Active LOAs
        const { LOA } = require('./db');
        const activeLOAs = await LOA.countDocuments({ status: 'approved' });

        // Most active staff member
        const { MessageLog } = require('./db');
        const allLogs = await MessageLog.find({ guildId: MOD_REPORT_GUILD_ID });
        const counted = allLogs.map(l => ({ log: l, ...staffWeekCounts(l, weekStart) }));
        const top = counted.sort((a, b) => b.reported - a.reported)[0];
        const topStaff = top && top.reported > 0 ? `<@${top.log.userId}> (${top.reported} messages)` : 'No activity recorded';

        // Staff message total
        const totalStaffMessages = counted.reduce((sum, c) => sum + c.reported, 0);
        const totalStaffLastWeek = counted.reduce((sum, c) => sum + c.before, 0);
        const staffMsgDiff = totalStaffMessages - totalStaffLastWeek;

        // Applications reviewed this week (who passed / declined how many)
        let appsField = null;
        try {
            const { AppSubmission } = require('./db');
            const since = lastWeekStart, until = weekStart;
            const [received, passed, declined, waiting] = await Promise.all([
                AppSubmission.countDocuments({ submittedAt: { $gte: since, $lt: until } }),
                AppSubmission.find({ status: 'passed', passedAt: { $gte: since, $lt: until } }, { passedBy: 1 }),
                AppSubmission.find({ status: 'declined', declinedAt: { $gte: since, $lt: until } }, { declinedBy: 1 }),
                AppSubmission.countDocuments({ status: 'pending' }),
            ]);
            const per = new Map();
            for (const s of passed)   if (s.passedBy)   { const r = per.get(s.passedBy)   || { p: 0, d: 0 }; r.p++; per.set(s.passedBy, r); }
            for (const s of declined) if (s.declinedBy) { const r = per.get(s.declinedBy) || { p: 0, d: 0 }; r.d++; per.set(s.declinedBy, r); }
            const top = [...per.entries()].sort((a, b) => (b[1].p + b[1].d) - (a[1].p + a[1].d)).slice(0, 10)
                .map(([uid, r], i) => `${['🥇', '🥈', '🥉'][i] || '•'} <@${uid}> — **${r.p + r.d}** reviewed (✅ ${r.p} · ❌ ${r.d})`);
            appsField = { name: '📋 Applications', inline: false, value: (
                `Received: **${received}** | Passed: **${passed.length}** | Declined: **${declined.length}** | Still waiting: **${waiting}**\n` +
                (top.length ? `**Reviewers this week:**\n${top.join('\n')}` : 'No applications reviewed this week.')).slice(0, 1024) };
        } catch (err) { console.error('[weekly stats] applications section failed:', err.message); }

        function arrow(val) { return val > 0 ? '📈' : val < 0 ? '📉' : '➡️'; }
        function sign(val) { return val > 0 ? `+${val}` : `${val}`; }

        const statsEmbed = new EmbedBuilder()
            .setTitle('📊 Weekly Stats Report')
            .setDescription(`Week of **<t:${Math.floor(lastWeekStart.getTime() / 1000)}:D>** — **<t:${Math.floor(weekStart.getTime() / 1000)}:D>**`)
            .setColor(0x5865F2)
            .addFields(
                { name: '🎮 Roblox Group', value:
                    `Members This Week: **${robloxGainedThisWeek >= 0 ? '+' : ''}${robloxGainedThisWeek}** ${arrow(robloxGainedThisWeek)}
` +
                    `Last Week: **${robloxGainedLastWeek >= 0 ? '+' : ''}${robloxGainedLastWeek}**
` +
                    `Change vs Last Week: **${sign(robloxDiff)}** ${arrow(robloxDiff)}
` +
                    `Total Members: **${currentRobloxCount.toLocaleString()}** / Goal: **${robloxMemberGoal.toLocaleString()}**`,
                    inline: false },
                { name: '💬 Discord Server', value:
                    `Joins This Week: **${weeklyDiscordJoins}** | Leaves: **${weeklyDiscordLeaves}** | Net: **${sign(discordNetThisWeek)}** ${arrow(discordNetThisWeek)}
` +
                    `Last Week Net: **${sign(discordNetLastWeek)}**
` +
                    `Change vs Last Week: **${sign(discordNetDiff)}** ${arrow(discordNetDiff)}
` +
                    `Total Server Messages: **${weeklyTotalMessages.toLocaleString()}** (Last week: **${lastWeekTotalMessages.toLocaleString()}**, **${sign(msgDiff)}** ${arrow(msgDiff)})`,
                    inline: false },
                { name: '👮 Staff Activity', value:
                    `Total Staff Messages: **${totalStaffMessages}** (Last week: **${totalStaffLastWeek}**, **${sign(staffMsgDiff)}** ${arrow(staffMsgDiff)})
` +
                    `🏆 Most Active: ${topStaff}
` +
                    `Sessions Hosted: **${sessionsHosted}**
` +
                    `Active LOAs: **${activeLOAs}**`,
                    inline: false },
                { name: '🎫 Tickets', value:
                    `Opened This Week: **${ticketsOpened}**
` +
                    `Closed This Week: **${ticketsClosed}**`,
                    inline: false }
            )
            .setFooter({ text: 'Kavià Café • Weekly Stats Report' })
            .setTimestamp();
        if (appsField) statsEmbed.addFields(appsField);

        await channel.send({ embeds: [statsEmbed] });

        // Reset weekly counters
        lastWeekDiscordJoins = weeklyDiscordJoins;
        lastWeekDiscordLeaves = weeklyDiscordLeaves;
        lastWeekTotalMessages = weeklyTotalMessages;
        lastWeekRobloxCount = weekStartRobloxCount;
        weekStartRobloxCount = currentRobloxCount;
        weeklyDiscordJoins = 0;
        weeklyDiscordLeaves = 0;
        weeklyTotalMessages = 0;
        await saveWeeklyStats();

        console.log('✅ Weekly stats posted');
    } catch (err) { console.error('Error posting weekly stats:', err); }
}

async function postModReport(client) {
    try {
        const guild = await client.guilds.fetch(MOD_REPORT_GUILD_ID).catch(() => null);
        if (!guild) return;
        // Use REST to list members then filter by role — avoids opcode 8 rate limits
        // that happen when fetching all guild members via the gateway
        let staffMembers;
        try {
            const allMembers = await guild.members.list({ limit: 1000 });
            staffMembers = allMembers.filter(m => m.roles.cache.has(STAFF_ROLE_ID));
        } catch {
            // If list() also fails, fall back to cache (may be incomplete but won't rate limit)
            staffMembers = guild.members.cache.filter(m => m.roles.cache.has(STAFF_ROLE_ID));
        }
        const channel = await client.channels.fetch(MOD_REPORT_CHANNEL_ID).catch(() => null);
        if (!channel?.isTextBased()) return;
        const weekStart = getWeekStart();
        const lastWeekStart = new Date(weekStart.getTime() - 7 * 24 * 60 * 60 * 1000);

        await channel.send({ embeds: [new EmbedBuilder()
            .setTitle('📋 SHR Weekly Report')
            .setDescription(`Week of **<t:${Math.floor(lastWeekStart.getTime() / 1000)}:D>** — **<t:${Math.floor(weekStart.getTime() / 1000)}:D>**`)
            .setColor(0x9B59B6)
            .setTimestamp()
            .setFooter({ text: 'Kavià Café • SHR Weekly Report' })
        ]});

        const { MessageLog } = require('./db');
        const sorted = [...staffMembers.values()].sort((a, b) => a.user.username.localeCompare(b.user.username));
        for (const member of sorted) {
            const log = await MessageLog.findOne({ userId: member.id, guildId: MOD_REPORT_GUILD_ID });
            const { reported: weekly, before: lastWeek } = staffWeekCounts(log, weekStart);
            const allTime = log?.allTimeCount || 0;
            const lastActive = log?.lastActiveAt;
            const isActive = weekly > 0;
            const embed = new EmbedBuilder()
                .setAuthor({ name: member.user.tag, iconURL: member.user.displayAvatarURL({ dynamic: true }) })
                .setColor(isActive ? 0x2ECC71 : 0xE74C3C)
                .setThumbnail(member.user.displayAvatarURL({ dynamic: true }))
                .addFields(
                    { name: isActive ? '✅ Active this week' : '❌ Inactive this week', value: '\u200B', inline: false },
                    { name: '💬 Messages', value: `This Week: **${weekly}**\nLast Week: **${lastWeek}**\nAll Time: **${allTime}**`, inline: true },
                    { name: '🕐 Activity', value: lastActive ? `Last Active: <t:${Math.floor(new Date(lastActive).getTime() / 1000)}:R>` : 'No activity recorded', inline: true }
                ).setTimestamp();
            await channel.send({ embeds: [embed] });
            await new Promise(r => setTimeout(r, 500));
        }

        // (no reset needed — counts roll over by themselves on each person's next message)
        console.log('✅ SHR report posted');
    } catch (err) { console.error('Error posting SHR report:', err); }
}

function scheduleWeeklyReport(client) {
    const now = new Date();
    const nextSunday = new Date();
    nextSunday.setUTCDate(now.getUTCDate() + ((7 - now.getUTCDay()) % 7 || 7));
    nextSunday.setUTCHours(14, 0, 0, 0); // 9AM EST = 2PM UTC
    const delay = nextSunday.getTime() - now.getTime();
    setTimeout(async () => {
        await postWeeklyStats(client);
        await postModReport(client);
        setInterval(async () => {
            await postWeeklyStats(client);
            await postModReport(client);
        }, 7 * 24 * 60 * 60 * 1000);
    }, delay);
    console.log(`✅ Weekly reports scheduled for ${nextSunday.toISOString()}`);
}

// ========== ALLIANCE SYNC ==========
async function syncAllianceRole(client) {
    try {
        const mainGuild = await client.guilds.fetch(MOD_REPORT_GUILD_ID).catch(() => null);
        const allianceGuild = await client.guilds.fetch(ALLIANCE_SERVER_ID).catch(() => null);
        if (!mainGuild || !allianceGuild) return;
        await mainGuild.members.fetch();
        await allianceGuild.members.fetch();
        const allianceMembers = new Set(allianceGuild.members.cache.keys());
        for (const member of mainGuild.members.cache.values()) {
            if (member.user.bot) continue;
            const hasRole = member.roles.cache.has(ALLIANCE_ROLE_ID);
            const inAlliance = allianceMembers.has(member.id);
            if (inAlliance && !hasRole) await member.roles.add(ALLIANCE_ROLE_ID).catch(() => {});
            else if (!inAlliance && hasRole) await member.roles.remove(ALLIANCE_ROLE_ID).catch(() => {});
        }
        console.log('✅ Alliance role sync complete');
    } catch (err) { console.error('Error syncing alliance roles:', err); }
}


// ========== STAFF SERVER LOA LOG CHANNEL MAP ==========
const STAFF_SERVER_ID = '1372680943592280217';
const STAFF_SERVER_LOA_LOG_MAP = {
    'SHR': '1547717995282038784',
    'MR Member': '1547718152035631164',
    'HR Member': '1547718152035631164',
    'Human Resources': '1547718174777024524',
    'Ownership': '1547394717116010566',
    'Presidential Team': '1547394717116010566',
};

function getLoaLogChannelId(department, deptConfig, guildId) {
    // For the staff server, use the specific per-dept log channels
    if (guildId === STAFF_SERVER_ID && STAFF_SERVER_LOA_LOG_MAP[department]) {
        return STAFF_SERVER_LOA_LOG_MAP[department];
    }
    // For all other servers, use the dept config loaLogChannelId
    return deptConfig?.loaLogChannelId || null;
}


// ========== WEEKLY STATS PERSISTENCE ==========
async function restoreWeeklyStats() {
    try {
        const saved = await WeeklyStats.findById('singleton');
        if (saved) {
            weeklyDiscordJoins = saved.weeklyDiscordJoins || 0;
            weeklyDiscordLeaves = saved.weeklyDiscordLeaves || 0;
            lastWeekDiscordJoins = saved.lastWeekDiscordJoins || 0;
            lastWeekDiscordLeaves = saved.lastWeekDiscordLeaves || 0;
            weeklyTotalMessages = saved.weeklyTotalMessages || 0;
            lastWeekTotalMessages = saved.lastWeekTotalMessages || 0;
            lastWeekRobloxCount = saved.lastWeekRobloxCount || 3947;
            weekStartRobloxCount = saved.weekStartRobloxCount || 3947;
            console.log(`✅ Restored weekly stats from DB (${weeklyTotalMessages} messages, ${weeklyDiscordJoins} joins so far this week)`);
            return true;
        }
        console.log('✅ No saved weekly stats, starting fresh');
        return false;
    } catch (err) { console.error('Error restoring weekly stats:', err); return false; }
}

async function saveWeeklyStats() {
    try {
        await WeeklyStats.findByIdAndUpdate('singleton', {
            weeklyDiscordJoins, weeklyDiscordLeaves,
            lastWeekDiscordJoins, lastWeekDiscordLeaves,
            weeklyTotalMessages, lastWeekTotalMessages,
            lastWeekRobloxCount, weekStartRobloxCount,
            updatedAt: new Date()
        }, { upsert: true });
    } catch (err) { console.error('Error saving weekly stats:', err); }
}

// ========== TRAINING HELPERS ==========
async function sendNextSection(userId, session) {
    const { trainingConfig, section, department, training } = session;
    const sections = trainingConfig.sections;
    const isAgeVerif = section === 1; // section 1 is always age verif across all trainings
    const embed = getSectionEmbed(sections[section], section, sections.length, department, training);
    const user = await client.users.fetch(userId);
    if (isAgeVerif) {
        // Age verif: show Help button only — no Done button (trainee must send screenshot and wait for staff approval)
        const ageVerifRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`st_help_${userId}_${section}`)
                .setLabel('🆘 I Need Help')
                .setStyle(ButtonStyle.Danger)
        );
        await user.send({ embeds: [embed], components: [ageVerifRow] });
        session.awaitingAgeVerif = true;
        console.log(`[ageVerif] Waiting for age verif DM from ${userId}, logChannel: ${session.deptConfig?.logChannelId}`);
        scheduleAgeVerifReping(userId, session);
    } else {
        const buttons = getSectionButtons(userId, section);
        await user.send({ embeds: [embed], components: [buttons] });
    }
}

function scheduleAgeVerifReping(userId, session) {
    if (session.ageVerifRepingTimeout) clearTimeout(session.ageVerifRepingTimeout);
    session.ageVerifRepingTimeout = setTimeout(async () => {
        try {
            const currentSession = activeSessions.get(userId);
            // Stop if this timer belongs to an old/replaced session or the check is no longer pending
            if (!currentSession || currentSession !== session || !currentSession.awaitingAgeVerif) return;
            // Double-check the database: if staff already accepted it (possibly handled by another
            // bot instance during a deploy), don't send a false "not reviewed" reminder.
            const { TrainingProgress } = require('./db');
            const saved = await TrainingProgress.findById(userId).lean().catch(() => null);
            if (!saved || !saved.awaitingAgeVerif || saved.section !== currentSession.section) {
                currentSession.awaitingAgeVerif = !!saved?.awaitingAgeVerif;
                return;
            }
            // And if the log message was already marked Accepted, stop too
            if (session.ageVerifLogChannelId && session.ageVerifLogMessageId) {
                const ch = await client.channels.fetch(session.ageVerifLogChannelId).catch(() => null);
                const m = ch ? await ch.messages.fetch(session.ageVerifLogMessageId).catch(() => null) : null;
                if (m?.embeds?.[0]?.title?.includes('Accepted')) { currentSession.awaitingAgeVerif = false; return; }
            }
            const logChannel = await client.channels.fetch(session.deptConfig.logChannelId);
            if (logChannel?.isTextBased()) {
                await logChannel.send({
                    content: `<@&${session.deptConfig.pingRoleId}> ⚠️ Reminder: Age verification for **${userId}** has not been reviewed in 12 hours!`,
                    embeds: [new EmbedBuilder().setTitle('⏰ Age Verification Reminder').setColor(0xF39C12).addFields(
                        { name: '👤 Trainee', value: `<@${userId}> (${userId})` },
                        { name: '🏢 Department', value: session.department },
                        { name: '📖 Training', value: session.training },
                        { name: '📝 Last Submission', value: session.lastAgeVerifContent || 'No submission yet' }
                    ).setTimestamp()]
                });
            }
            scheduleAgeVerifReping(userId, session);
        } catch (err) { console.error('Error sending age verif reping:', err); }
    }, 12 * 60 * 60 * 1000);
}

async function startQuiz(userId, session) {
    const user = await client.users.fetch(userId);
    session.phase = 'quiz';
    session.quizIndex = 0;
    session.score = 0;
    await saveTrainingProgress(userId, session);
    await user.send({ embeds: [new EmbedBuilder().setTitle('📝 Quiz Time!').setDescription(`You've completed all sections! Now it's time for your quiz.\n\nYou need **${session.trainingConfig.passScore}/${session.trainingConfig.quiz.length}** to pass.\n\n**Good luck!**`).setColor(0x9B59B6).setTimestamp()] });
    setTimeout(async () => {
        const q = session.trainingConfig.quiz[0];
        const embed = getQuizEmbed(q, 0, 0, session.trainingConfig.quiz.length, session.department, session.training);
        const buttons = getQuizButtons(userId, 0, q);
        await user.send({ embeds: [embed], components: [buttons] });
    }, 2000);
}

async function sendQuizResults(userId, session) {
    const passed = session.score >= session.trainingConfig.passScore;
    const logChannel = await client.channels.fetch(session.deptConfig.logChannelId);
    if (logChannel?.isTextBased()) {
        const resultRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`st_pass_${userId}`).setLabel('✅ Pass').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`st_fail_${userId}`).setLabel('❌ Fail').setStyle(ButtonStyle.Danger)
        );
        await logChannel.send({
            content: `<@&${session.deptConfig.pingRoleId}>`,
            embeds: [new EmbedBuilder().setTitle('📝 Training Quiz Results').setColor(passed ? 0x2ECC71 : 0xE74C3C).addFields(
                { name: '👤 Trainee', value: `<@${userId}> (${userId})` },
                { name: '🏢 Department', value: session.department },
                { name: '📖 Training', value: session.training },
                { name: '👮 Trained By', value: `<@${session.staffId}> (${session.staffTag})` },
                { name: '📊 Score', value: `${session.score}/${session.trainingConfig.quiz.length}` },
                { name: '🎯 Pass Requirement', value: `${session.trainingConfig.passScore}/${session.trainingConfig.quiz.length}` },
                { name: '🏆 Suggested Result', value: passed ? '✅ Pass' : '❌ Fail' }
            ).setTimestamp()],
            components: [resultRow]
        });
    }
}

// ========== INTERACTION HANDLER ==========
client.on('interactionCreate', async interaction => {
    try {

    // Weekly session schedule interactions (buttons, selects, modals prefixed with sched_)
    if (await handleScheduleInteraction(interaction, client)) return;

    // Award events + voting (/awards — awd_ buttons, dropdowns and forms)
    if (interaction.customId?.startsWith('awd_') && await client.commands.get('awards')?.handleInteraction(interaction, client)) return;

    // MR promotion requests (promo_ buttons, dropdowns and forms)
    if (interaction.customId?.startsWith('promo_') && await require('./utils/promotionRequests').handlePromotionInteraction(interaction, client)) return;

    // Right-click a message → Apps → "Use as App Message" (+ its menus/buttons)
    if (interaction.isMessageContextMenuCommand() && interaction.commandName === 'Use as App Message') {
        try { await require('./commands/appbuilder').appResult.handleUseAsAppMessage(interaction); }
        catch (err) { console.error('[Use as App Message]', err); const m = { content: '❌ Something went wrong.', flags: 64 }; (interaction.deferred || interaction.replied ? interaction.editReply(m) : interaction.reply(m)).catch(() => {}); }
        return;
    }
    // Monthly staff session pay (/pay-calculate) — buttons, dropdowns and forms
    if (interaction.customId?.startsWith('spay_')) {
        const pay = client.commands.get('pay-calculate');
        try {
            if (interaction.isButton()) await pay.handleButton(interaction, client);
            else if (interaction.isStringSelectMenu()) await pay.handleSelectMenu(interaction, client);
            else if (interaction.isModalSubmit()) await pay.handleModal(interaction, client);
        } catch (err) {
            if (err.code !== 10062 && err.code !== 40060) console.error('[staffpay]', err);
            if (!interaction.replied && !interaction.deferred) await interaction.reply({ content: '❌ Something went wrong with pay — try again.', flags: 64 }).catch(() => {});
        }
        return;
    }

    // /appbuilder messages panel (buttons, dropdowns and pop-ups)
    if (interaction.customId?.startsWith('abmp_')) {
        try { await require('./commands/appbuilder').appResult.handleMessagesPanel(interaction); }
        catch (err) {
            if (err.code !== 10062 && err.code !== 40060) console.error('[abmp]', err);
            if (!interaction.replied && !interaction.deferred) await interaction.reply({ content: '❌ Something went wrong — run `/appbuilder messages` again.', flags: 64 }).catch(() => {});
        }
        return;
    }
    if (interaction.customId?.startsWith('abctx_')) {
        try { await require('./commands/appbuilder').appResult.handleCtxComponent(interaction); }
        catch (err) { if (err.code !== 10062 && err.code !== 40060) console.error('[abctx]', err); }
        return;
    }

    if (interaction.isChatInputCommand()) {
        // Verification slash commands (/verify, /setup verification)
        if (interaction.commandName === 'verify' || (interaction.commandName === 'setup' && interaction.options.getSubcommand(false) === 'verification')) {
            const handled = await handleVerificationInteraction(interaction, client);
            if (handled !== false) return;
        }

        // Built-in commands
        if (interaction.commandName === 'sessionrecap') {
            await handleSessionRecap(interaction, client);
            return;
        }

        if (interaction.commandName === 'weeklystats') {
            if (!await hasBotPermsRole(interaction.guildId, interaction.user.id)) {
                return interaction.reply({ content: '❌ You do not have permission.', flags: 64 });
            }
            await interaction.reply({ content: '📊 Posting weekly stats...', flags: 64 });
            await postWeeklyStats(client);
            await postModReport(client);
            return;
        }

        if (interaction.commandName === 'loalist') {
            await interaction.deferReply({ flags: 64 });
            try {
                const activeLOAs = await LOA.find({ status: { $in: ['approved', 'extended'] } }).sort({ returnDateParsed: 1 });
                if (activeLOAs.length === 0) return interaction.editReply({ content: '✅ No active LOAs right now!' });
                const lines = activeLOAs.map(l => `• <@${l.userId}> — **${l.department}** — Returns: **${l.returnDate}**`);
                const chunks = [];
                let current = '';
                for (const line of lines) {
                    if ((current + line).length > 3800) { chunks.push(current); current = ''; }
                    current += line + '\n';
                }
                if (current) chunks.push(current);
                for (let i = 0; i < chunks.length; i++) {
                    const embed = new EmbedBuilder()
                        .setTitle(i === 0 ? `📋 Active LOAs (${activeLOAs.length})` : '📋 Active LOAs (continued)')
                        .setDescription(chunks[i])
                        .setColor(0x3498DB)
                        .setFooter({ text: 'Kavià Café • LOA System' })
                        .setTimestamp();
                    if (i === 0) await interaction.editReply({ embeds: [embed] });
                    else await interaction.followUp({ embeds: [embed], flags: 64 });
                }
            } catch (err) { console.error('Error in /loalist:', err); try { await interaction.editReply({ content: '❌ Error fetching LOAs.' }); } catch {} }
            return;
        }

        // Roblox account linking
        if (interaction.commandName === 'linkroblox') {
            await handleLinkRoblox(interaction);
            return;
        }

        const command = client.commands.get(interaction.commandName);
        if (!command) return;
        try {
            // Pre-emptively defer for slash commands that do DB work,
            // so Discord's 3-second window is met before any async work starts.
            // Commands that reply/update themselves (setup, open) are excluded.
            if (interaction.isChatInputCommand()) {
                const DEFER_COMMANDS = {
                    appbuilder: ['list', 'close', 'delete', 'statusboard'],
                    giveaway: ['reroll'],
                };
                const sub = interaction.options.getSubcommand(false);
                const deferSubs = DEFER_COMMANDS[interaction.commandName];
                if (deferSubs && sub && deferSubs.includes(sub) && !interaction.deferred && !interaction.replied) {
                    await interaction.deferReply({ flags: 64 });
                }
            }
            await command.execute(interaction, client);
        } catch (error) {
            console.error(`❌ Command error [/${interaction.commandName}]`, error);
            if (!interaction.replied && !interaction.deferred) {
                try { await interaction.reply({ content: `❌ Error running command.`, flags: 64 }); } catch {}
            }
        }
        return;
    }

    if (interaction.isUserSelectMenu()) {
        if (interaction.customId.startsWith('ticket_adduser_select_')) {
            const caseId = interaction.customId.replace('ticket_adduser_select_', '');
            await interaction.deferUpdate().catch(() => {});
            try {
                const userId = interaction.values[0];
                const user = await client.users.fetch(userId).catch(() => null);
                if (!user) return interaction.editReply({ content: '❌ User not found.', components: [] });
                const ticket = await Ticket.findOne({ caseId });
                if (!ticket) return interaction.editReply({ content: '❌ Ticket not found.', components: [] });
                const guild = await client.guilds.fetch(ticket.serverId);
                const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);
                if (!channel) return interaction.editReply({ content: '❌ Ticket channel not found.', components: [] });
                await channel.permissionOverwrites.edit(userId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
await channel.send({ embeds: [new EmbedBuilder().setDescription(`➕ **${interaction.user.tag}** added **${user.tag}** to the ticket.`).setColor(0x5865F2).setImage('https://cdn.discordapp.com/attachments/620024668673409069/1521631074411741345/1l8kJYAAAAGSURBVAMAhvT074z4gtUAAAAASUVORK5CYII.png?ex=6a4588de&is=6a44375e&hm=787ab7932789b4dd0c002c6764fa5a0f5a11b9fa172472b73ffd3149ae3d5e12&').setTimestamp()] });
                await interaction.editReply({ content: `✅ **${user.tag}** has been added to the ticket!`, components: [] });
            } catch (err) {
                console.error('Error adding user to ticket:', err);
                try { await interaction.editReply({ content: '❌ Error adding user.', components: [] }); } catch {}
            }
            return;
        }
        return;
    }

    // Verification setup role / channel pickers
    if ((interaction.isRoleSelectMenu?.() || interaction.isChannelSelectMenu?.()) && interaction.customId.startsWith('vsel_')) {
        try { await handleVerificationInteraction(interaction, client); } catch (err) { console.error('[verify setup picker]', err); }
        return;
    }

    if (interaction.isStringSelectMenu()) {
        // ── Application queue: picked an application → Pass / Decline buttons ──
        if (interaction.customId.startsWith('appq_pick_')) {
            const { AppSubmission } = require('./db');
            const sub = await AppSubmission.findById(interaction.values[0]).catch(() => null);
            if (!sub || !['pending', 'ticket_sent', 'ticket_opened'].includes(sub.status)) return interaction.reply({ content: '✅ That one was already handled.', flags: 64 });
            const mid = sub.logMessageIds?.[sub.logMessageIds.length - 1] || sub.logMessageId;
            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`app_pass_${sub._id}`).setLabel('✅ Pass').setStyle(ButtonStyle.Success),
                new ButtonBuilder().setCustomId(`app_decline_${sub._id}`).setLabel('❌ Decline').setStyle(ButtonStyle.Danger),
                new ButtonBuilder().setCustomId(`app_offer_${sub._id}`).setLabel('Offer another position').setEmoji('🔁').setStyle(ButtonStyle.Secondary));
            if (mid) row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Read it').setEmoji('📋')
                .setURL(`https://discord.com/channels/${interaction.guildId}/${sub.logChannelId}/${mid}`));
            return interaction.reply({ flags: 64, components: [row], embeds: [new EmbedBuilder().setColor(0x5865f2)
                .setTitle(`${sub.number ? `#${sub.number} · ` : ''}${sub.formName}`)
                .setDescription(`From <@${sub.userId}> · sent <t:${Math.floor(new Date(sub.submittedAt).getTime() / 1000)}:R>` +
                    (sub.status !== 'pending' ? '\n🎫 Sent to a ticket — still needs a final Pass or Decline.' : '') +
                    '\n\n**Decline** sends them your Declined message (ticket or DMs).')] });
        }

        // ── 🔁 Offer another position: picked the position → details modal ──
        if (interaction.customId.startsWith('app_offerpick_')) {
            const subId = interaction.customId.replace('app_offerpick_', '');
            const key = interaction.values[0];
            const modal = new ModalBuilder().setCustomId(`app_offermodal_${subId}_${key}`)
                .setTitle(key === 'OTHER' ? 'Offer a position' : `Offer ${OFFER_TIERS[key]?.name || key}`.slice(0, 45));
            const rows = [];
            if (key === 'OTHER') {
                rows.push(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('position')
                    .setLabel('Position name').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(60)
                    .setPlaceholder('e.g. Media Team')));
                rows.push(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('about')
                    .setLabel('What the position is (shown to them)').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(600)
                    .setPlaceholder('e.g. Make thumbnails, edits and posts for our socials and events.')));
            }
            rows.push(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('note')
                .setLabel('Personal note (optional)').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(500)
                .setPlaceholder("e.g. We loved your answers and think you'd be a great fit here!")));
            return interaction.showModal(modal.addComponents(...rows));
        }

        // ── ⏳ Waiting on Rank: picked the rank ──
        if (interaction.customId.startsWith('ticket_wrpick_')) {
            const caseId = interaction.customId.replace('ticket_wrpick_', '');
            const rbx = _waitRankPending.get(`${caseId}:${interaction.user.id}`);
            if (!rbx) return interaction.update({ content: '❌ That expired — press **⏳ Waiting on Rank** again.', components: [] });
            const rankId = interaction.values[0];
            const rankName = interaction.component?.options?.find(o => o.value === rankId)?.label || 'that rank';
            const ticket = await Ticket.findOne({ caseId });
            if (!ticket) return interaction.update({ content: '❌ Ticket not found.', components: [] });
            const ch = await client.channels.fetch(ticket.channelId).catch(() => null);
            const wr = { robloxId: rbx.robloxId, robloxUsername: rbx.username, rankId, rankName, byId: interaction.user.id, byTag: interaction.user.tag, at: new Date() };
            const sent = ch ? await ch.send(waitingRankMessage(caseId, wr)).catch(() => null) : null;
            await Ticket.updateOne({ _id: ticket._id }, { waitingRank: { ...wr, messageId: sent?.id || null } });
            _waitRankPending.delete(`${caseId}:${interaction.user.id}`);
            refreshTicketBoards();
            return interaction.update({ content: `✅ Marked as **waiting on rank** (${rbx.username} → **${rankName}**). It's on the Tickets needing attention board until someone ranks them.`, components: [] });
        }

        // ── Rank on accept: picked a rank → confirm first ──
        if (interaction.customId.startsWith('app_rankpick_')) {
            const subId = interaction.customId.replace('app_rankpick_', '');
            const roleId = interaction.values[0];
            const label = interaction.component?.options?.find(o => o.value === roleId)?.label || 'that rank';
            return interaction.update({
                content: `🎮 Rank them to **${label}**? This changes their rank in the Roblox group.`,
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`app_rankyes_${subId}_${roleId}`).setLabel(`Yes, rank to ${label}`.slice(0, 80)).setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId(`app_rankskip_${subId}`).setLabel("Don't rank").setStyle(ButtonStyle.Secondary))],
            });
        }

        // ── Remind Me — session picker ────────────────────────────────────────────
        if (interaction.customId === 'ses_remindme_pick') {
            const sessionId = interaction.values?.[0];
            const session = await Session.findById(sessionId);
            if (!session) return interaction.update({ content: '❌ That session no longer exists.', components: [] });
            const ts = Math.floor(new Date(session.sessionFireAt).getTime() / 1000);
            const timeShort = session.time ? session.time.split('|')[0].trim() : 'TBA';
            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`ses_remind_when_24h_${session._id}`).setLabel('24 hours before').setStyle(ButtonStyle.Secondary),
                new ButtonBuilder().setCustomId(`ses_remind_when_12h_${session._id}`).setLabel('12 hours before').setStyle(ButtonStyle.Secondary),
                new ButtonBuilder().setCustomId(`ses_remind_when_ontime_${session._id}`).setLabel('When it starts').setStyle(ButtonStyle.Secondary)
            );
            return interaction.update({
                content: `⏰ **When would you like to be reminded?**\nSession: **${session.shiftType || 'Regular Shift'}** — <t:${ts}:F> (\`${timeShort}\`)`,
                components: [row]
            });
        }

        // ========== VERIFICATION SYSTEM ==========
        if (interaction.customId?.startsWith('vsetup_') ||
            interaction.customId?.startsWith('verify_') ||
            (interaction.isChatInputCommand?.() && (interaction.commandName === 'verify' || (interaction.commandName === 'setup' && interaction.options?.getSubcommand?.() === 'verification')))) {
            const handled = await handleVerificationInteraction(interaction, client);
            if (handled !== false) return;
        }

        // ========== APP BUILDER — setup/open/close/send/jump selects ==========
        if (interaction.customId.startsWith('absetup_') ||
            interaction.customId.startsWith('abopen_')  ||
            interaction.customId.startsWith('abclose_') ||
            interaction.customId.startsWith('absend_')  ||
            interaction.customId.startsWith('ab_jumpq_')) {
            if (await handleBuilderInteraction(interaction, client)) return;
        }

        // ========== BOT ONBOARDING — guild picker + category select ==========
        if (interaction.customId === 'ob_guild_select' || interaction.customId?.startsWith('ob_')) {
            if (await handleOnboardingInteraction(interaction, client)) return;
        }

        if (interaction.customId.startsWith('loa_selectdept_')) {
            const logChannelId = interaction.customId.replace('loa_selectdept_', '');
            const department = interaction.values[0];
            const { ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require('discord.js');
            const modal = new ModalBuilder()
                .setCustomId(`loa_formmodal_${department}_${logChannelId}`)
                .setTitle('Leave of Absence Request');
            modal.addComponents(
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('reason')
                        .setLabel('Reason for your LOA')
                        .setStyle(TextInputStyle.Paragraph)
                        .setPlaceholder('e.g. Family vacation, medical leave, school exams...')
                        .setRequired(true)
                ),
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('timegone')
                        .setLabel('How long will you be gone?')
                        .setStyle(TextInputStyle.Short)
                        .setPlaceholder('e.g. 1 week, 2 weeks, 10 days')
                        .setRequired(true)
                ),
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('startdate')
                        .setLabel('Start date (DD/MM/YY)')
                        .setStyle(TextInputStyle.Short)
                        .setPlaceholder('e.g. 20/04/26')
                        .setRequired(true)
                ),
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('returndate')
                        .setLabel('End / Return date (DD/MM/YY)')
                        .setStyle(TextInputStyle.Short)
                        .setPlaceholder('e.g. 25/04/26')
                        .setRequired(true)
                )
            );
            await interaction.showModal(modal);
            return;
        }

        if (interaction.customId.startsWith('ticket_open_')) {
            const category = interaction.values[0];
            const guildId = interaction.customId.replace('ticket_open_', '');
            const modal = new ModalBuilder()
                .setCustomId(`ticket_reason_${category}_${guildId}`)
                .setTitle('Open a Ticket');
            modal.addComponents(new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('reason')
                    .setLabel('What do you need help with?')
                    .setStyle(TextInputStyle.Paragraph)
                    .setPlaceholder('Please describe your issue as accurately as possible...')
                    .setRequired(true)
            ));
            await interaction.showModal(modal);
            return;
        }

        if (interaction.customId.startsWith('ts_selecteditcat_')) {
            const panelId = interaction.customId.replace('ts_selecteditcat_', '');
            const panel = await TicketPanel.findById(panelId);
            if (!panel) return interaction.reply({ content: '❌ Panel not found.', flags: 64 });
            const index = parseInt(interaction.values[0]);
            const cat = panel.categories[index];
            const currentRoleIds = cat.pingRoleIds?.length > 0 ? cat.pingRoleIds.join(', ') : cat.pingRoleId || '';
            const modal = new ModalBuilder().setCustomId(`ts_editcatmodal_${panelId}_${index}`).setTitle('Edit Category');
            modal.addComponents(
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('Category Name').setStyle(TextInputStyle.Short).setRequired(true).setValue(cat.name)),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('emoji').setLabel('Emoji (optional)').setStyle(TextInputStyle.Short).setRequired(false).setValue(cat.emoji || '')),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Description (optional)').setStyle(TextInputStyle.Short).setRequired(false).setValue(cat.description || '')),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('pingroles').setLabel('Roles to ping (names, commas between)').setStyle(TextInputStyle.Short).setRequired(true).setValue(currentRoleIds.split(',').map(s => s.trim()).filter(Boolean).map(id => interaction.guild.roles.cache.get(id)?.name || id).join(', ').slice(0, 4000)).setPlaceholder('e.g. HR | Leadership, Support Team'))
            );
            await interaction.showModal(modal);
            return;
        }

        if (interaction.customId.startsWith('ts_selectremovecat_')) {
            const panelId = interaction.customId.replace('ts_selectremovecat_', '');
            const panel = await TicketPanel.findById(panelId);
            if (!panel) return interaction.reply({ content: '❌ Panel not found.', flags: 64 });
            const index = parseInt(interaction.values[0]);
            const removed = panel.categories[index];
            panel.categories.splice(index, 1);
            await TicketPanel.findByIdAndUpdate(panelId, { categories: panel.categories });
            const guild = await client.guilds.fetch(panel.serverId);
            const { rebuildAndUpdatePanel } = require('./commands/ticketsetup');
            await rebuildAndUpdatePanel(panel, guild, client);
            await interaction.update({ content: `✅ Removed category **${removed.name}** and updated the panel!`, components: [], embeds: [] });
            return;
        }

        if (interaction.customId.startsWith('changerank_select_')) {
            const parts = interaction.customId.replace('changerank_select_', '').split('_');
            const robloxId = parts[0];
            const groupId = parts.slice(1).join('_');
            const context = client.rankChangeContext?.get(`${robloxId}_${groupId}`);
            if (!context) return interaction.reply({ content: '❌ This selection has expired.', flags: 64 });
            await interaction.deferUpdate().catch(() => {});
            const selectedRoleId = interaction.values[0];
            const { setRank, getGroupRanks } = require('./commands/roblox');
            const allRanks = await getGroupRanks(groupId);
            const selectedRole = allRanks.find(r => String(r.id) === selectedRoleId);
            if (!selectedRole) return interaction.editReply({ content: '❌ Could not find that rank.', components: [], embeds: [] });
            const success = await setRank(groupId, context.robloxId, selectedRoleId);
            if (!success) return interaction.editReply({ content: '❌ Failed to change rank.', components: [], embeds: [] });
            if (context.discordUser) {
                try { await context.discordUser.send({ content: `# <:kaviacafe:1387492814916685845> **Rank Change Notice**\nHello, ${context.discordUser},\nYour rank in the **Kavià Café** Roblox group has been updated.\n> <:pink_pin:1166850035611353148> **Old Rank →** *${context.currentRole?.name || 'Unknown'}*\n> <:pink_pin:1166850035611353148> **New Rank →** *${selectedRole.name}*\n> <:pink_pin:1166850035611353148> **Reason →** *${context.reason}*\n***Signed,***\n**${context.staffUser.username} || ${context.department}**` }); } catch {}
            }
            const logEmbed = new EmbedBuilder().setTitle('🔄 Rank Changed').setColor(0x3498DB).setThumbnail(context.avatarUrl).addFields(
                { name: '🎮 Roblox Username', value: context.robloxUsername, inline: true },
                { name: '👤 Discord User', value: context.discordUser ? `${context.discordUser.tag}` : 'Not provided', inline: true },
                { name: '\u200B', value: '\u200B', inline: true },
                { name: '⬅️ Old Rank', value: context.currentRole?.name || 'Unknown', inline: true },
                { name: '➡️ New Rank', value: selectedRole.name, inline: true },
                { name: '\u200B', value: '\u200B', inline: true },
                { name: '📝 Reason', value: context.reason },
                { name: '🏢 Department', value: context.department, inline: true },
                { name: '👮 Actioned By', value: context.staffUser.tag, inline: true },
                { name: '💬 DM Sent', value: context.discordUser ? 'Yes' : 'No', inline: true }
            ).setFooter({ text: 'Kavià Café • Ranking System' }).setTimestamp();
            const logChannel = await client.channels.fetch(process.env.RANKING_LOG_CHANNEL);
            if (logChannel?.isTextBased()) await logChannel.send({ embeds: [logEmbed] });
            client.rankChangeContext?.delete(`${robloxId}_${groupId}`);
            const replyEmbed = new EmbedBuilder().setTitle('✅ Rank Changed Successfully').setColor(0x3498DB).setThumbnail(context.avatarUrl).addFields(
                { name: '🎮 Roblox User', value: context.robloxUsername, inline: true },
                { name: '⬅️ Old Rank', value: context.currentRole?.name || 'Unknown', inline: true },
                { name: '➡️ New Rank', value: selectedRole.name, inline: true }
            ).setFooter({ text: 'Kavià Café • Ranking System' }).setTimestamp();
            await interaction.editReply({ embeds: [replyEmbed], components: [] });
            return;
        }
        return;
    }

    if (interaction.isButton()) { try {

        // ========== BOT ONBOARDING — all ob_ buttons ==========
        if (interaction.customId?.startsWith('ob_')) {
            if (await handleOnboardingInteraction(interaction, client)) return;
        }

        // ========== APP BUILDER — all ab_/absetup_/abopen_/abclose_/absend_ buttons ==========
        if (interaction.customId?.startsWith('ab_')      ||
            interaction.customId?.startsWith('absetup_') ||
            interaction.customId?.startsWith('abopen_')  ||
            interaction.customId?.startsWith('abclose_') ||
            interaction.customId?.startsWith('absend_')) {
            if (await handleBuilderInteraction(interaction, client)) return;
        }

        // ========== New-form final step: Accepted/Declined/Pending message buttons ==========
        if (interaction.customId.startsWith('abresmsg_')) {
            await require('./commands/appbuilder').appResult.handleResultMessagesButton(interaction);
            return;
        }

        const handled = await handleRankButton(interaction, client);
        if (handled) return;

        // ========== APPLICATION AUTO-CLOSE — extend / keep buttons (sent in DM) ==========
        if (interaction.customId.startsWith('appextend_extend_') || interaction.customId.startsWith('appextend_keep_')) {
            const { AppForm } = require('./db');
            const isExtend = interaction.customId.startsWith('appextend_extend_');
            const formId   = interaction.customId.replace(/^appextend_(extend|keep)_/, '');
            const form     = await AppForm.findById(formId).catch(() => null);
            if (!form) return interaction.update({ content: '❌ Form not found — it may have already been closed.', components: [] });
            if (!form.open) return interaction.update({ content: '⚠️ This form is already closed.', components: [] });
            if (isExtend) {
                const newClose = new Date((form.closeAt || new Date()).getTime() + 7 * 24 * 60 * 60 * 1000);
                await AppForm.findByIdAndUpdate(formId, { closeAt: newClose, closeWarningDmSent: false });
                return interaction.update({ content: `✅ Extended! **${form.name}** will now auto-close <t:${Math.floor(newClose.getTime() / 1000)}:F>.`, components: [] });
            } else {
                return interaction.update({ content: `✅ Got it — **${form.name}** will close as scheduled <t:${Math.floor(form.closeAt.getTime() / 1000)}:F>.`, components: [] });
            }
        }

        // ========== APP BUILDER — absetup_ buttons (details, role skip, etc.) ==========
        // already caught by the ab_/absetup_ block above

        // ========== PR TICKET — alliance Yes/No (initial) ==========
        if (interaction.customId.startsWith('ticket_pr_alliance_yes_')) {
            const caseId = interaction.customId.replace('ticket_pr_alliance_yes_', '');
            await interaction.update({
                embeds: [new EmbedBuilder()
                    .setColor(0x5865F2)
                    .setTitle('🤝 Alliance Requirements')
                    .setDescription(
                        `To apply for an alliance with **Kavià Café**, your group must meet the following requirements:\n\n` +
                        `> **Discord Members:** 200+ (non-botted)\n` +
                        `> **Roblox Community Members:** 150+ (non-botted)\n` +
                        `> **Announcements:** Must be able to post announcements\n\n` +
                        `*Exceptions may be made at staff discretion.*\n\n` +
                        `Do you meet these requirements?`
                    )
                ],
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId(`ticket_pr_alliance_meets_${caseId}`)
                        .setLabel('✅ I meet the requirements')
                        .setStyle(ButtonStyle.Success),
                    new ButtonBuilder()
                        .setCustomId(`ticket_pr_alliance_nomeet_${caseId}`)
                        .setLabel('❌ I don\'t meet the requirements')
                        .setStyle(ButtonStyle.Danger)
                )]
            });
            return;
        }

        if (interaction.customId.startsWith('ticket_pr_alliance_no_')) {
            await interaction.update({
                embeds: [new EmbedBuilder()
                    .setColor(0x5865F2)
                    .setTitle('📋 Public Relations Ticket')
                    .setDescription('No problem! Someone from our team will be with you shortly.')
                ],
                components: []
            });
            return;
        }

        // ── Alliance: meets requirements → post the application form directly ──
        if (interaction.customId.startsWith('ticket_pr_alliance_meets_')) {
            try {
                const { AppForm } = require('./db');
                const form = await AppForm.findOne({ name: /kavià cafe alliance requests/i }).catch(() => null);

                await interaction.update({
                    embeds: [new EmbedBuilder()
                        .setColor(0x2ECC71)
                        .setTitle('✅ Great! Here\'s the application form')
                        .setDescription('Click the button below to start your alliance application. Make sure your DMs are open!')
                    ],
                    components: form ? [new ActionRowBuilder().addComponents(
                        new ButtonBuilder()
                            .setCustomId(`app_apply_${String(form._id)}`)
                            .setLabel('Apply Now 📝')
                            .setStyle(ButtonStyle.Primary)
                    )] : []
                });

                if (!form) {
                    await interaction.channel.send({ content: '⚠️ Staff: the alliance application form hasn\'t been set up yet. Use `/appbuilder send` to drop it in manually.' });
                }
            } catch (err) {
                console.error('[alliance meets handler error]', err);
            }
            return;
        }

        // ── Alliance: doesn't meet requirements → exemption or close ──
        if (interaction.customId.startsWith('ticket_pr_alliance_nomeet_')) {
            const caseId = interaction.customId.replace('ticket_pr_alliance_nomeet_', '');
            await interaction.update({
                embeds: [new EmbedBuilder()
                    .setColor(0xE67E22)
                    .setTitle('⚠️ Requirements Not Met')
                    .setDescription(
                        `No worries! You have two options:\n\n` +
                        `**Apply for an Exemption** — Staff will review your group and may make an exception.\n\n` +
                        `**Close this ticket** — If you\'d like to come back when your group meets the requirements.`
                    )
                ],
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId(`ticket_pr_alliance_exempt_${caseId}`)
                        .setLabel('📝 Apply for Exemption')
                        .setStyle(ButtonStyle.Primary),
                    new ButtonBuilder()
                        .setCustomId(`ticket_pr_alliance_cancel_${caseId}`)
                        .setLabel('🚪 Never mind, close ticket')
                        .setStyle(ButtonStyle.Secondary)
                )]
            });
            return;
        }

        // ── Alliance: apply for exemption → open info modal flagged ──
        if (interaction.customId.startsWith('ticket_pr_alliance_exempt_')) {
            const caseId = interaction.customId.replace('ticket_pr_alliance_exempt_', '');
            const modal = new ModalBuilder()
                .setCustomId(`ticket_pr_alliance_form_${caseId}_exemption`)
                .setTitle('Alliance Exemption Request');
            modal.addComponents(
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('discord_invite')
                        .setLabel('Discord Server Invite Link')
                        .setStyle(TextInputStyle.Short)
                        .setRequired(true)
                        .setPlaceholder('https://discord.gg/...')
                ),
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('discord_members')
                        .setLabel('Discord Member Count')
                        .setStyle(TextInputStyle.Short)
                        .setRequired(true)
                        .setPlaceholder('e.g. 80')
                ),
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('roblox_members')
                        .setLabel('Roblox Community Member Count')
                        .setStyle(TextInputStyle.Short)
                        .setRequired(true)
                        .setPlaceholder('e.g. 60')
                )
            );
            await interaction.showModal(modal);
            return;
        }

        // ── Alliance: close ticket (user cancelled) ──
        if (interaction.customId.startsWith('ticket_pr_alliance_cancel_')) {
            const caseId = interaction.customId.replace('ticket_pr_alliance_cancel_', '');
            await interaction.update({ embeds: [], components: [], content: '🔒 Closing ticket…' });
            const ticket = await Ticket.findOne({ caseId }).catch(() => null);
            if (ticket) {
                await closeTicket(ticket, interaction.channel, { tag: 'System' }, 'User did not meet alliance requirements');
            }
            return;
        }

        // ── Exemption: Approve ──
        if (interaction.customId.startsWith('exempt_approve_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                // customId: exempt_approve_{userId}_{caseId}
                const rest    = interaction.customId.replace('exempt_approve_', '');
                const sepIdx  = rest.indexOf('_');
                const userId  = rest.slice(0, sepIdx);
                const caseId  = rest.slice(sepIdx + 1);

                // Look up their PR ticket
                const prTicket = await Ticket.findOne({ userId, category: 'Public Relations', status: { $in: ['open', 'claimed'] } }).catch(() => null);

                // Disable buttons on the log message
                const disabled = ActionRowBuilder.from(interaction.message.components[0]).setComponents(
                    interaction.message.components[0].components.map(c =>
                        ButtonBuilder.from(c).setDisabled(true)
                    )
                );
                await interaction.message.edit({ components: [disabled] }).catch(() => {});

                // Stamp the log embed with who approved
                const updatedEmbed = EmbedBuilder.from(interaction.message.embeds[0])
                    .setColor(0x57F287)
                    .addFields({ name: '✅ Approved By', value: `<@${interaction.user.id}>`, inline: true });
                await interaction.message.edit({ embeds: [updatedEmbed] }).catch(() => {});

                // DM the applicant
                const applicantUser = await client.users.fetch(userId).catch(() => null);
                if (applicantUser) {
                    applicantUser.send({
                        embeds: [new EmbedBuilder()
                            .setColor(0x57F287)
                            .setTitle('✅ Alliance Exemption Approved!')
                            .setDescription(`Hey ${applicantUser.username}! Great news — your exemption request has been **approved** by the Kavià Café team! 🎉\n\nPlease check your ticket for next steps.`)
                            .setFooter({ text: 'Kavià Café • Alliance System' })
                        ]
                    }).catch(() => {}); // DMs may be closed
                }

                // Post approval message in their PR ticket if we found it
                if (prTicket?.channelId) {
                    const guild   = interaction.guild ?? await client.guilds.fetch(prTicket.guildId).catch(() => null);
                    const channel = guild ? await guild.channels.fetch(prTicket.channelId).catch(() => null) : null;
                    if (channel?.isTextBased()) {
                        // Look up the alliance form to post the Apply Now button
                        const { AppForm } = require('./db');
                        const form = await AppForm.findOne({ name: /kavià cafe alliance requests/i }).catch(() => null);
                        await channel.send({
                            embeds: [new EmbedBuilder()
                                .setColor(0x57F287)
                                .setTitle('✅ Exemption Approved!')
                                .setDescription(
                                    `Hey <@${userId}>! Our team has reviewed your server and **approved your exemption**! 🎉\n\n` +
                                    `You're all cleared to fill out the full alliance application below. Let us know if you have any questions!`
                                )
                                .setFooter({ text: 'Kavià Café • Alliance System' })
                            ],
                            components: [new ActionRowBuilder().addComponents(
                                ...(form ? [new ButtonBuilder()
                                    .setCustomId(`app_apply_${String(form._id)}`)
                                    .setLabel('Apply Now 📝')
                                    .setStyle(ButtonStyle.Primary)] : []),
                                new ButtonBuilder()
                                    .setCustomId(`ticket_closerequest_${prTicket.caseId}`)
                                    .setLabel('🔒 Close Ticket')
                                    .setStyle(ButtonStyle.Secondary)
                            )]
                        });
                    }
                }

                await interaction.editReply({ content: `✅ Exemption approved. ${prTicket?.channelId ? `Posted next steps in <#${prTicket.channelId}>.` : `Couldn't find an open PR ticket to post in — notify the applicant manually.`}` });
            } catch (err) {
                console.error('[exempt_approve error]', err);
                await interaction.editReply({ content: '❌ Something went wrong processing the approval.' }).catch(() => {});
            }
            return;
        }

        // ── Exemption: Decline ──
        if (interaction.customId.startsWith('exempt_decline_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                // customId: exempt_decline_{userId}_{caseId}
                const rest   = interaction.customId.replace('exempt_decline_', '');
                const sepIdx = rest.indexOf('_');
                const userId = rest.slice(0, sepIdx);
                const caseId = rest.slice(sepIdx + 1);

                // Look up their PR ticket
                const prTicket = await Ticket.findOne({ userId, category: 'Public Relations', status: { $in: ['open', 'claimed'] } }).catch(() => null);

                // Disable buttons on the log message
                const disabled = ActionRowBuilder.from(interaction.message.components[0]).setComponents(
                    interaction.message.components[0].components.map(c =>
                        ButtonBuilder.from(c).setDisabled(true)
                    )
                );
                await interaction.message.edit({ components: [disabled] }).catch(() => {});

                // Stamp the log embed with who declined
                const updatedEmbed = EmbedBuilder.from(interaction.message.embeds[0])
                    .setColor(0xED4245)
                    .addFields({ name: '❌ Declined By', value: `<@${interaction.user.id}>`, inline: true });
                await interaction.message.edit({ embeds: [updatedEmbed] }).catch(() => {});

                // DM the applicant
                const applicantUser = await client.users.fetch(userId).catch(() => null);
                if (applicantUser) {
                    applicantUser.send({
                        embeds: [new EmbedBuilder()
                            .setColor(0xED4245)
                            .setTitle('❌ Alliance Exemption Declined')
                            .setDescription(`Hey ${applicantUser.username}, unfortunately your exemption request has been **declined** by the Kavià Café team at this time.\n\nPlease check your ticket for more details.`)
                            .setFooter({ text: 'Kavià Café • Alliance System' })
                        ]
                    }).catch(() => {}); // DMs may be closed
                }

                // Post decline message in their PR ticket if found
                if (prTicket?.channelId) {
                    const guild   = interaction.guild ?? await client.guilds.fetch(prTicket.guildId).catch(() => null);
                    const channel = guild ? await guild.channels.fetch(prTicket.channelId).catch(() => null) : null;
                    if (channel?.isTextBased()) {
                        // Check if the alliance form exists so we can offer retake
                        const { AppForm } = require('./db');
                        const form = await AppForm.findOne({ name: /kavià cafe alliance requests/i }).catch(() => null);
                        await channel.send({
                            embeds: [new EmbedBuilder()
                                .setColor(0xED4245)
                                .setTitle('❌ Exemption Declined')
                                .setDescription(
                                    `Hey <@${userId}>, unfortunately our team has **declined your exemption request** at this time.\n\n` +
                                    `If you believe your group now meets the standard requirements (**200 Discord members, 150 Roblox members, active announcements**), you're welcome to submit the full application.\n\n` +
                                    `If you have any questions, feel free to ask here before closing!`
                                )
                                .setFooter({ text: 'Kavià Café • Alliance System' })
                            ],
                            components: [new ActionRowBuilder().addComponents(
                                ...(form ? [new ButtonBuilder()
                                    .setCustomId(`app_apply_${String(form._id)}`)
                                    .setLabel('📝 Retake Application')
                                    .setStyle(ButtonStyle.Primary)] : []),
                                new ButtonBuilder()
                                    .setCustomId(`ticket_closerequest_${prTicket.caseId}`)
                                    .setLabel('✅ I Understand, Close Ticket')
                                    .setStyle(ButtonStyle.Secondary)
                            )]
                        });
                    }
                }

                await interaction.editReply({ content: `❌ Exemption declined. ${prTicket?.channelId ? `Posted the decline message in <#${prTicket.channelId}>.` : `Couldn't find an open PR ticket — notify the applicant manually.`}` });
            } catch (err) {
                console.error('[exempt_decline error]', err);
                await interaction.editReply({ content: '❌ Something went wrong processing the decline.' }).catch(() => {});
            }
            return;
        }

        // ========== TICKET SETUP BUTTONS ==========
        if (interaction.customId.startsWith('ts_editpanel_')) {
            const panelId = interaction.customId.replace('ts_editpanel_', '');
            const panel = await TicketPanel.findById(panelId);
            if (!panel) return interaction.reply({ content: '❌ Panel not found.', flags: 64 });
            const modal = new ModalBuilder().setCustomId(`ts_editpanelmodal_${panelId}`).setTitle('Edit Panel');
            modal.addComponents(
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Panel Title').setStyle(TextInputStyle.Short).setRequired(true).setValue(panel.title)),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Panel Description').setStyle(TextInputStyle.Paragraph).setRequired(true).setValue(panel.description))
            );
            await interaction.showModal(modal);
            return;
        }

        if (interaction.customId.startsWith('ts_addcat_')) {
            const panelId = interaction.customId.replace('ts_addcat_', '');
            const modal = new ModalBuilder().setCustomId(`ts_addcatmodal_${panelId}`).setTitle('Add Category');
            modal.addComponents(
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('Category Name').setStyle(TextInputStyle.Short).setRequired(true).setPlaceholder('e.g. General Support')),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('emoji').setLabel('Emoji (optional)').setStyle(TextInputStyle.Short).setRequired(false).setPlaceholder('e.g. 🎫')),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Description (optional)').setStyle(TextInputStyle.Short).setRequired(false).setPlaceholder('e.g. For general questions')),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('pingroles').setLabel('Roles to ping (names, commas between)').setStyle(TextInputStyle.Short).setRequired(true).setPlaceholder('e.g. HR | Leadership, Support Team'))
            );
            await interaction.showModal(modal);
            return;
        }

        if (interaction.customId.startsWith('ts_editcat_')) {
            const panelId = interaction.customId.replace('ts_editcat_', '');
            const panel = await TicketPanel.findById(panelId);
            if (!panel) return interaction.reply({ content: '❌ Panel not found.', flags: 64 });
            if (panel.categories.length === 0) return interaction.reply({ content: '❌ No categories to edit.', flags: 64 });
            const select = new StringSelectMenuBuilder()
                .setCustomId(`ts_selecteditcat_${panelId}`)
                .setPlaceholder('Select a category to edit...')
                .addOptions(panel.categories.map((c, i) => ({ label: `${i + 1}. ${c.name}`, value: String(i) })));
            await interaction.reply({ content: 'Select which category to edit:', components: [new ActionRowBuilder().addComponents(select)], flags: 64 });
            return;
        }

        if (interaction.customId.startsWith('ts_removecat_')) {
            const panelId = interaction.customId.replace('ts_removecat_', '');
            const panel = await TicketPanel.findById(panelId);
            if (!panel) return interaction.reply({ content: '❌ Panel not found.', flags: 64 });
            if (panel.categories.length === 0) return interaction.reply({ content: '❌ No categories to remove.', flags: 64 });
            const select = new StringSelectMenuBuilder()
                .setCustomId(`ts_selectremovecat_${panelId}`)
                .setPlaceholder('Select a category to remove...')
                .addOptions(panel.categories.map((c, i) => ({ label: `${i + 1}. ${c.name}`, value: String(i) })));
            await interaction.reply({ content: 'Select which category to remove:', components: [new ActionRowBuilder().addComponents(select)], flags: 64 });
            return;
        }

        if (interaction.customId.startsWith('ticket_rate_')) {
            const parts = interaction.customId.split('_');
            const rating = parseInt(parts[2]);
            const caseId = parts[3];
            const staffId = parts[4];
            await interaction.update({ components: [] });
            try {
                const staffUser = await client.users.fetch(staffId);
                const ticket = await Ticket.findOne({ caseId });
                await Review.create({
                    staffId, staffTag: staffUser.tag, reviewerId: interaction.user.id,
                    reviewerTag: interaction.user.tag, rating, ticketCaseId: caseId,
                    serverId: ticket?.serverId || 'dm', createdAt: new Date()
                });
                await interaction.user.send({
                    embeds: [new EmbedBuilder().setTitle('✅ Review Submitted').setDescription(`Thank you for your feedback!\n\nYou rated **${staffUser.tag}** ${'⭐'.repeat(rating)}\n\nYour review has been recorded.`).setColor(0x2ECC71).setFooter({ text: 'Kavià Café • Ticket System' }).setTimestamp()]
                }).catch(() => {});
                if (ticket?.logChannelId) {
                    const logChannel = await client.channels.fetch(ticket.logChannelId).catch(() => null);
                    if (logChannel?.isTextBased()) {
                        await logChannel.send({ embeds: [new EmbedBuilder().setTitle('⭐ Ticket Review Received').setColor(rating >= 4 ? 0x2ECC71 : rating >= 3 ? 0xF39C12 : 0xE74C3C).addFields(
                            { name: '🔖 Case ID', value: `#${caseId}`, inline: true },
                            { name: '⭐ Rating', value: `${'⭐'.repeat(rating)} (${rating}/5)`, inline: true },
                            { name: '👤 Reviewer', value: interaction.user.tag, inline: true },
                            { name: '👮 Staff Rated', value: staffUser.tag, inline: true }
                        ).setFooter({ text: 'Kavià Café • Ticket System' }).setTimestamp()] });
                    }
                }
            } catch (err) { console.error('Error saving review:', err); }
            return;
        }

        // ── ⏳ Waiting on Rank ──
        if (interaction.customId.startsWith('ticket_waitrank_')) {
            const caseId = interaction.customId.replace('ticket_waitrank_', '');
            const ticket = await Ticket.findOne({ caseId });
            if (!ticket) return interaction.reply({ content: '❌ Ticket not found.', flags: 64 });
            if (!await hasTicketStaffRole(interaction.user.id, ticket.serverId, ticket.pingRoleId, ticket.pingRoleIds)) return interaction.reply({ content: '❌ Only ticket staff can do this.', flags: 64 });
            if (ticket.waitingRank) return interaction.reply({ content: `⏳ Already waiting for **${ticket.waitingRank.robloxUsername}** → **${ticket.waitingRank.rankName}**. Use **Cancel** on that message to change it.`, flags: 64 });
            // Their Roblox account: from the application linked to this ticket, or /linkroblox
            const { AppSubmission } = require('./db');
            const sub = await AppSubmission.findOne({ ticketChannelId: ticket.channelId, 'roblox.id': { $exists: true } }).sort({ submittedAt: -1 }).catch(() => null);
            const link = sub ? null : await RobloxLink.findOne({ discordId: ticket.userId }).catch(() => null);
            const rbx = sub ? { robloxId: String(sub.roblox.id), username: sub.roblox.username } : link ? { robloxId: String(link.robloxUserId), username: link.robloxUsername } : null;
            if (!rbx) {
                return interaction.showModal(new ModalBuilder().setCustomId(`ticket_wrmodal_${caseId}`).setTitle('Who needs ranking?').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('roblox_username').setLabel('Their Roblox username').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(60))));
            }
            await interaction.deferReply({ flags: 64 });
            return interaction.editReply(await waitRankPicker(caseId, interaction.user.id, rbx));
        }
        if (interaction.customId.startsWith('ticket_wrrank_')) {
            const caseId = interaction.customId.replace('ticket_wrrank_', '');
            await interaction.deferReply({ flags: 64 });
            const ticket = await Ticket.findOne({ caseId });
            const wr = ticket?.waitingRank;
            if (!wr) return interaction.editReply({ content: '❌ This ticket isn\'t waiting on a rank anymore.' });
            if (!(await canRankInGroup(client, interaction.user.id))) return interaction.editReply({ content: '❌ You don\'t have ranking permission. Someone who does needs to press this.' });
            const { getUserRankInGroup, setRank } = require('./commands/roblox');
            const groupId = process.env.ROBLOX_MAIN_GROUP || ROBLOX_GROUP_ID;
            const current = await getUserRankInGroup(groupId, wr.robloxId);
            if (!current) return interaction.editReply({ content: `❌ **${wr.robloxUsername}** isn't in the Roblox group. They need to join first.` });
            const ok = await setRank(groupId, wr.robloxId, wr.rankId);
            if (!ok) return interaction.editReply({ content: '❌ Ranking failed. Make sure the bot account can rank to that role, or use `/changerank`.' });
            await Ticket.updateOne({ _id: ticket._id }, { waitingRank: null, inactivityWarnings: 0 });
            await interaction.message.edit({
                embeds: [new EmbedBuilder().setColor(0x2ECC71).setTitle('✅ Ranked')
                    .setDescription(`**${wr.robloxUsername}**: ${current.name} → **${wr.rankName}**\nRanked by ${interaction.user}.\n\nAll done? Close the ticket below.`).setTimestamp()],
                components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`ticket_close_${caseId}`).setLabel('🔒 Close ticket').setStyle(ButtonStyle.Danger))],
            }).catch(() => {});
            try {
                const logCh = process.env.RANKING_LOG_CHANNEL ? await client.channels.fetch(process.env.RANKING_LOG_CHANNEL).catch(() => null) : null;
                if (logCh?.isTextBased()) await logCh.send({ embeds: [new EmbedBuilder().setTitle('🎉 Ranked From Ticket').setColor(0x2ECC71)
                    .addFields(
                        { name: '🎮 Roblox Username', value: wr.robloxUsername, inline: true },
                        { name: '👤 Discord User', value: `<@${ticket.userId}>`, inline: true },
                        { name: '🔖 Ticket', value: `#${caseId}`, inline: true },
                        { name: '⬅️ Old Rank', value: current.name, inline: true },
                        { name: '➡️ New Rank', value: wr.rankName, inline: true },
                        { name: '👮 Actioned By', value: interaction.user.tag, inline: true })
                    .setFooter({ text: 'Kavià Café • Ranking System' }).setTimestamp()] });
            } catch {}
            refreshTicketBoards();
            return interaction.editReply({ content: `✅ Ranked **${wr.robloxUsername}** to **${wr.rankName}**.` });
        }
        if (interaction.customId.startsWith('ticket_wrcancel_')) {
            const caseId = interaction.customId.replace('ticket_wrcancel_', '');
            const ticket = await Ticket.findOne({ caseId });
            if (!ticket) return interaction.reply({ content: '❌ Ticket not found.', flags: 64 });
            if (!await hasTicketStaffRole(interaction.user.id, ticket.serverId, ticket.pingRoleId, ticket.pingRoleIds)) return interaction.reply({ content: '❌ Only ticket staff can do this.', flags: 64 });
            await Ticket.updateOne({ _id: ticket._id }, { waitingRank: null });
            await interaction.update({ embeds: [new EmbedBuilder().setColor(0x95a5a6).setDescription(`⏳ Waiting on rank was cancelled by ${interaction.user}.`)], components: [] });
            refreshTicketBoards();
            return;
        }

        if (interaction.customId.startsWith('ticket_claim_')) {
            const caseId = interaction.customId.replace('ticket_claim_', '');
            await interaction.deferUpdate().catch(() => {});
            const ticket = await Ticket.findOne({ caseId });
            if (!ticket) return interaction.editReply({ content: '❌ Ticket not found.', embeds: [], components: [] });
            if (ticket.claimedBy) return interaction.editReply({ content: '❌ This ticket has already been claimed.', embeds: [], components: [] });
            if (!await hasTicketStaffRole(interaction.user.id, ticket.serverId, ticket.pingRoleId, ticket.pingRoleIds)) return interaction.editReply({ content: '❌ You do not have permission to claim tickets.', embeds: [], components: [] });
           await Ticket.findByIdAndUpdate(ticket._id, { claimedBy: interaction.user.id, claimedByTag: interaction.user.tag, status: 'claimed', claimedAt: new Date() });
            if (client.ticketRepingTimeouts.has(caseId)) { clearTimeout(client.ticketRepingTimeouts.get(caseId)); client.ticketRepingTimeouts.delete(caseId); }
            try { await interaction.channel.permissionOverwrites.edit(interaction.user.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true }); } catch {}
            try { await interaction.channel.setName(`claimed-${interaction.channel.name.replace(/^(claimed-|unclaimed-)/, '')}`); } catch {}
          await interaction.editReply({
                embeds: [EmbedBuilder.from(interaction.message.embeds[0]).setColor(0xF39C12).spliceFields(2, 1, { name: '👮 Status', value: `✋ Claimed by ${interaction.user.tag}`, inline: true })],
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`ticket_close_${caseId}`).setLabel('🔒 Close').setStyle(ButtonStyle.Danger),
                    new ButtonBuilder().setCustomId(`ticket_unclaim_${caseId}`).setLabel('↩️ Unclaim').setStyle(ButtonStyle.Secondary),
                    new ButtonBuilder().setCustomId(`ticket_adduser_${caseId}`).setLabel('➕ Add User').setStyle(ButtonStyle.Primary),
                    new ButtonBuilder().setCustomId(`ticket_closerequest_${caseId}`).setLabel('❓ Closure Request').setStyle(ButtonStyle.Secondary),
                    new ButtonBuilder().setCustomId(`ticket_waitrank_${caseId}`).setLabel('⏳ Waiting on Rank').setStyle(ButtonStyle.Secondary)
                )]
            });
await interaction.channel.send({ embeds: [new EmbedBuilder().setDescription(`**${interaction.user.tag}** has claimed this ticket.\n\nYour matters will now be taken care of. However, be patient if you do not always receive an answer immediately.`).setColor(0xF39C12).setImage('https://cdn.discordapp.com/attachments/620024668673409069/1521630860535660637/HUFV2gAAAAZJREFUAwCEeRnGZn7XQAAAAABJRU5ErkJggg.png?ex=6a4588ab&is=6a44372b&hm=0579e25fa42b0aea856d6f235fed5c322a8960c3583cf5bf48e307ce86196b6b&').setTimestamp()] });
            const logChannel = await client.channels.fetch(ticket.logChannelId).catch(() => null);
            if (logChannel?.isTextBased()) await logChannel.send({ embeds: [new EmbedBuilder().setTitle('✅ Ticket Claimed').setColor(0x2ECC71).setDescription(`**Case #${caseId}** has been claimed.`).addFields({ name: '👮 Claimed By', value: interaction.user.tag, inline: true }, { name: '📂 Category', value: ticket.category, inline: true }, { name: '👤 Opened By', value: `<@${ticket.userId}>`, inline: true }, { name: '📅 When', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true }).setFooter({ text: `Kavià Café • Ticket System • Case #${caseId}` }).setTimestamp()] });
            return;
        }

        if (interaction.customId.startsWith('ticket_unclaim_')) {
            const caseId = interaction.customId.replace('ticket_unclaim_', '');
            const ticket = await Ticket.findOne({ caseId });
            if (!ticket) return interaction.reply({ content: '❌ Ticket not found.', flags: 64 });
            if (ticket.claimedBy !== interaction.user.id && !await hasTicketStaffRole(interaction.user.id, ticket.serverId, ticket.pingRoleId, ticket.pingRoleIds)) return interaction.reply({ content: '❌ You do not have permission to unclaim this ticket.', flags: 64 });
            await Ticket.findByIdAndUpdate(ticket._id, { claimedBy: null, claimedByTag: null, status: 'open' });
            try { await interaction.channel.permissionOverwrites.delete(interaction.user.id); } catch {}
            try { await interaction.channel.setName(`unclaimed-${interaction.channel.name.replace(/^(claimed-|unclaimed-)/, '')}`); } catch {}
            await interaction.update({
                embeds: [EmbedBuilder.from(interaction.message.embeds[0]).setColor(0x378ADD).spliceFields(2, 1, { name: '👮 Status', value: '⏳ Unclaimed', inline: true })],
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`ticket_claim_${caseId}`).setLabel('✋ Claim').setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId(`ticket_close_${caseId}`).setLabel('🔒 Close').setStyle(ButtonStyle.Danger),
                    new ButtonBuilder().setCustomId(`ticket_adduser_${caseId}`).setLabel('➕ Add User').setStyle(ButtonStyle.Primary),
                    new ButtonBuilder().setCustomId(`ticket_closerequest_${caseId}`).setLabel('❓ Closure Request').setStyle(ButtonStyle.Secondary),
                    new ButtonBuilder().setCustomId(`ticket_waitrank_${caseId}`).setLabel('⏳ Waiting on Rank').setStyle(ButtonStyle.Secondary)
                )]
            });
await interaction.channel.send({ embeds: [new EmbedBuilder().setDescription(`↩️ **${interaction.user.tag}** has unclaimed this ticket.`).setColor(0x378ADD).setImage('https://cdn.discordapp.com/attachments/620024668673409069/1521630968291790949/tdHrBAAAABklEQVQDAFXb9U9ExQfWAAAAAElFTkSuQmCC.png?ex=6a4588c5&is=6a443745&hm=3ca9f06818ecaa7f948a7cd5fa77e33698a41733ac69785fc5dd0818fb6df659&').setTimestamp()] });
            const panel = await TicketPanel.findOne({ serverId: ticket.serverId });
            if (panel) scheduleTicketReping(ticket, panel, interaction.guild);
            return;
        }

        if (interaction.customId.startsWith('ticket_close_') && !interaction.customId.startsWith('ticket_closerequest_') && !interaction.customId.startsWith('ticket_closeconfirm_') && !interaction.customId.startsWith('ticket_closecancel_') && !interaction.customId.startsWith('ticket_closeleft_')) {
            const caseId = interaction.customId.replace('ticket_close_', '');
            const ticket = await Ticket.findOne({ caseId });
            if (!ticket) return interaction.reply({ content: '❌ Ticket not found.', flags: 64 });
            if (!await hasTicketStaffRole(interaction.user.id, ticket.serverId, ticket.pingRoleId, ticket.pingRoleIds) && interaction.user.id !== ticket.userId) return interaction.reply({ content: '❌ You do not have permission to close this ticket.', flags: 64 });
            const modal = new ModalBuilder().setCustomId(`ticket_closemodal_${caseId}`).setTitle('Close Ticket');
            modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('closereason').setLabel('Reason for closing').setStyle(TextInputStyle.Paragraph).setPlaceholder('Enter the reason for closing this ticket...').setRequired(true)));
            await interaction.showModal(modal);
            return;
        }

        if (interaction.customId.startsWith('ticket_closeconfirm_')) {
            const caseId = interaction.customId.replace('ticket_closeconfirm_', '');
            const ticket = await Ticket.findOne({ caseId });
            if (!ticket) return interaction.reply({ content: '❌ Ticket not found.', flags: 64 });
            await interaction.update({ components: [] });
            await closeTicket(ticket, interaction.channel, interaction.user, 'Resolved');
            return;
        }

        if (interaction.customId.startsWith('ticket_closecancel_')) {
            await interaction.update({ content: '✅ Close cancelled.', components: [], embeds: [] });
            return;
        }

        // ========== TICKET CREATOR LEFT - CLOSE BUTTON ==========
        if (interaction.customId.startsWith('ticket_closeleft_')) {
            const caseId = interaction.customId.replace('ticket_closeleft_', '');
            const ticket = await Ticket.findOne({ caseId });
            if (!ticket) return interaction.reply({ content: '❌ Ticket not found.', flags: 64 });
            if (!await hasTicketStaffRole(interaction.user.id, ticket.serverId, ticket.pingRoleId, ticket.pingRoleIds)) return interaction.reply({ content: '❌ You do not have permission to close this ticket.', flags: 64 });
            await interaction.update({ components: [] });
            await closeTicket(ticket, interaction.channel, interaction.user, 'Ticket creator left the server');
            return;
        }

        if (interaction.customId.startsWith('ticket_closerequest_')) {
            const caseId = interaction.customId.replace('ticket_closerequest_', '');
            const ticket = await Ticket.findOne({ caseId });
            if (!ticket) return interaction.reply({ content: '❌ Ticket not found.', flags: 64 });
            if (!await hasTicketStaffRole(interaction.user.id, ticket.serverId, ticket.pingRoleId, ticket.pingRoleIds)) return interaction.reply({ content: '❌ You do not have permission to do this.', flags: 64 });
            await interaction.reply({ content: '✅ Closure request sent to the ticket opener.', flags: 64 });
            await interaction.channel.send({
                content: `<@${ticket.userId}>`,
embeds: [new EmbedBuilder().setTitle('❓ Closure Request').setDescription(`**${interaction.user.tag}** has requested to close your ticket.\n\nHas your issue been resolved? If so, click **Yes** below to close the ticket.`).setColor(0xF39C12).setImage('https://cdn.discordapp.com/attachments/620024668673409069/1521630625990312058/avatar-removebg-preview__7_-removebg-preview.png?ex=6a458873&is=6a4436f3&hm=13097ba5884157460dad416471432ea6e311d8b943e0c7bda7b1dac51b517454&').setFooter({ text: 'Kavià Café • Ticket System' }).setTimestamp()],
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`ticket_closeconfirm_${caseId}`).setLabel('✅ Yes, close my ticket').setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId(`ticket_closecancel_${caseId}`).setLabel('❌ No, keep it open').setStyle(ButtonStyle.Danger)
                )]
            });
            return;
        }
if (interaction.customId.startsWith('dmreply_')) {
            const targetUserId = interaction.customId.replace('dmreply_', '');
            const modal = new ModalBuilder().setCustomId(`dmreplymodal_${targetUserId}`).setTitle('Reply to User');
            modal.addComponents(new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('replymessage')
                    .setLabel('Your reply')
                    .setStyle(TextInputStyle.Paragraph)
                    .setPlaceholder('Type your reply here...')
                    .setRequired(true)
            ));
            await interaction.showModal(modal);
            return;
        }

       if (interaction.customId.startsWith('ticket_adduser_')) {
            const caseId = interaction.customId.replace('ticket_adduser_', '');
            const ticket = await Ticket.findOne({ caseId });
            if (!ticket) return interaction.reply({ content: '❌ Ticket not found.', flags: 64 });
            if (!await hasTicketStaffRole(interaction.user.id, ticket.serverId, ticket.pingRoleId, ticket.pingRoleIds)) return interaction.reply({ content: '❌ You do not have permission to add users.', flags: 64 });
            const userSelect = new UserSelectMenuBuilder()
                .setCustomId(`ticket_adduser_select_${caseId}`)
                .setPlaceholder('Select user to add...')
                .setMinValues(1)
                .setMaxValues(1);
            await interaction.reply({
                content: '👤 Select a user to add to this ticket:',
                components: [new ActionRowBuilder().addComponents(userSelect)],
                flags: 64
            });
            return;
        }

        if (interaction.customId.startsWith('st_done_')) {
            const parts = interaction.customId.split('_');
            const userId = parts[2];
            const sectionIndex = parseInt(parts[3]);
            if (interaction.user.id !== userId) return interaction.reply({ content: '❌ This is not your training session.', flags: 64 });
            const session = activeSessions.get(userId);
            if (!session) return interaction.reply({ content: '❌ No active training session found.', flags: 64 });
            if (session.locked) return interaction.reply({ content: '🔒 Your session is locked. Please wait for a staff member to resolve your help request.', flags: 64 });
            await interaction.update({ components: [] });
            const nextSection = sectionIndex + 1;
            if (nextSection < session.trainingConfig.sections.length) { session.section = nextSection; await saveTrainingProgress(userId, session); await sendNextSection(userId, session); }
            else { await startQuiz(userId, session); }
            return;
        }

        if (interaction.customId.startsWith('st_help_')) {
            const parts = interaction.customId.split('_');
            const userId = parts[2];
            const sectionIndex = parseInt(parts[3]);
            if (interaction.user.id !== userId) return interaction.reply({ content: '❌ This is not your training session.', flags: 64 });
            const session = activeSessions.get(userId);
            if (!session) return interaction.reply({ content: '❌ No active training session found.', flags: 64 });
            session.locked = true;
            await interaction.update({ components: [] });
            await interaction.user.send({ embeds: [new EmbedBuilder().setTitle('🆘 Help Request Sent').setDescription('Your help request has been sent to a staff member. Your session has been paused until the issue is resolved.').setColor(0xE74C3C).setTimestamp()] });
            const logChannel = await client.channels.fetch(session.deptConfig.logChannelId);
            if (logChannel?.isTextBased()) {
                const resolveRow = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`st_resolve_${userId}_${sectionIndex}`).setLabel('✅ Mark as Resolved').setStyle(ButtonStyle.Success));
                await logChannel.send({
                    content: `<@&${session.deptConfig.pingRoleId}>`,
                    embeds: [new EmbedBuilder().setTitle('🆘 Training Help Request').setColor(0xE74C3C).addFields(
                        { name: '👤 Trainee', value: `<@${userId}> (${userId})` },
                        { name: '🏢 Department', value: session.department },
                        { name: '📖 Training', value: session.training },
                        { name: '📖 Section', value: `Section ${sectionIndex + 1} — ${session.trainingConfig.sections[sectionIndex].title}` }
                    ).setTimestamp()],
                    components: [resolveRow]
                });
            }
            return;
        }

        if (interaction.customId.startsWith('st_resolve_')) {
            const parts = interaction.customId.split('_');
            const userId = parts[2];
            if (!await hasTrainingRole(interaction.user.id)) return interaction.reply({ content: '❌ You do not have permission to resolve training sessions.', flags: 64 });
            const session = activeSessions.get(userId);
            if (!session) return interaction.reply({ content: '❌ No active session found for this user.', flags: 64 });
            session.locked = false;
            await interaction.update({ components: [] });
            const user = await client.users.fetch(userId);
            await user.send({ embeds: [new EmbedBuilder().setTitle('✅ Help Request Resolved').setDescription('A staff member has resolved your help request. You may now continue your training by clicking **Done** below.').setColor(0x2ECC71).setTimestamp()] });
            await sendNextSection(userId, session);
            return;
        }

        if (interaction.customId.startsWith('st_ageverif_accept_')) {
            const userId = interaction.customId.replace('st_ageverif_accept_', '');
            if (!await hasTrainingRole(interaction.user.id)) return interaction.reply({ content: '❌ You do not have permission to do this.', flags: 64 });
            const session = activeSessions.get(userId);
            if (!session) return interaction.reply({ content: '❌ No active session found for this user.', flags: 64 });
            if (session.ageVerifRepingTimeout) clearTimeout(session.ageVerifRepingTimeout);
            session.awaitingAgeVerif = false;
            await interaction.update({ components: [] });
            await saveTrainingProgress(userId, session);
            try {
                const logChannel = await client.channels.fetch(session.ageVerifLogChannelId);
                const logMsg = await logChannel.messages.fetch(session.ageVerifLogMessageId).catch(() => null);
                if (logMsg) {
                    const acceptedEmbed = EmbedBuilder.from(logMsg.embeds[0]).setTitle('✅ Age Verification Accepted').setColor(0x2ECC71).addFields({ name: '👮 Accepted By', value: interaction.user.tag });
                    await logMsg.edit({ embeds: [acceptedEmbed], components: [] });
                }
            } catch {}
            session.ageVerifLogMessageId = null;
            session.ageVerifLogChannelId = null;
            const user = await client.users.fetch(userId);
            await user.send({ embeds: [new EmbedBuilder().setTitle('✅ Age Verification Approved').setDescription('Your age has been successfully verified! You may now continue with your training.').setColor(0x2ECC71).setTimestamp()] });
            session.section += 1;
            await saveTrainingProgress(userId, session);
            await sendNextSection(userId, session);
            return;
        }

        if (interaction.customId.startsWith('st_ageverif_deny_')) {
            const userId = interaction.customId.replace('st_ageverif_deny_', '');
            if (!await hasTrainingRole(interaction.user.id)) return interaction.reply({ content: '❌ You do not have permission to do this.', flags: 64 });
            const session = activeSessions.get(userId);
            if (!session) return interaction.reply({ content: '❌ No active session found for this user.', flags: 64 });
            const modal = new ModalBuilder().setCustomId(`st_ageverif_denymodal_${userId}`).setTitle('Deny Age Verification');
            modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('denyreason').setLabel('Reason for denial').setStyle(TextInputStyle.Paragraph).setPlaceholder('Enter the reason for denying age verification...').setRequired(true)));
            await interaction.showModal(modal);
            return;
        }

        if (interaction.customId.startsWith('st_quiz_')) {
            const parts = interaction.customId.split('_');
            const answer = parts[2];
            const userId = parts[3];
            const questionIndex = parseInt(parts[4]);
            if (interaction.user.id !== userId) return interaction.reply({ content: '❌ This is not your training session.', flags: 64 });
            const session = activeSessions.get(userId);
            if (!session) return interaction.reply({ content: '❌ No active training session found.', flags: 64 });
            const q = session.trainingConfig.quiz[questionIndex];
            const correct = answer === q.answer;
            if (correct) session.score++;
            await interaction.update({ components: [] });
            await interaction.user.send({ embeds: [new EmbedBuilder().setDescription(correct ? '✅ Correct!' : `❌ Incorrect. The correct answer was **${q.answer}) ${q.options[q.answer]}**`).setColor(correct ? 0x2ECC71 : 0xE74C3C)] });
            const nextQuestion = questionIndex + 1;
            if (nextQuestion < session.trainingConfig.quiz.length) {
                session.quizIndex = nextQuestion;
                await saveTrainingProgress(userId, session);
                setTimeout(async () => {
                    const nextQ = session.trainingConfig.quiz[nextQuestion];
                    const embed = getQuizEmbed(nextQ, nextQuestion, session.score, session.trainingConfig.quiz.length, session.department, session.training);
                    const buttons = getQuizButtons(userId, nextQuestion, nextQ);
                    await interaction.user.send({ embeds: [embed], components: [buttons] });
                }, 1500);
            } else {
                await sendQuizResults(userId, session);
            }
            return;
        }

        if (interaction.customId.startsWith('st_pass_')) {
            const userId = interaction.customId.replace('st_pass_', '');
            if (!await hasTrainingRole(interaction.user.id)) return interaction.reply({ content: '❌ You do not have permission to do this.', flags: 64 });
            const session = activeSessions.get(userId);
            if (!session) return interaction.reply({ content: '❌ No active session found for this user.', flags: 64 });
            await interaction.update({ components: [] });
            try {
                const trainingKey = `${session.training} — ${session.department}`;
                await CompletedTrainings.findByIdAndUpdate(userId, { $addToSet: { completedTrainings: trainingKey } }, { upsert: true });
            } catch (err) { console.error('Error saving completed training:', err); }
            const user = await client.users.fetch(userId);
            activeSessions.delete(userId);
            await clearTrainingProgress(userId);
            await user.send({ embeds: [new EmbedBuilder().setTitle('🎉 Congratulations!').setDescription(`Congratulations, ${user}! 🎉\n\nYou have successfully **passed** your **${session.training}** for the **${session.department}** department at **Kavià Café**!\n\nYour hard work and dedication have not gone unnoticed. Your permissions will be updated shortly.\n\n***Sincerely,***\n**Kavià Café Staff Team**`).setColor(0x2ECC71).setTimestamp()] });
            const logChannel = await client.channels.fetch(session.deptConfig.logChannelId);
            if (logChannel?.isTextBased()) {
                await logChannel.send({ embeds: [new EmbedBuilder().setTitle('✅ Training Passed').setColor(0x2ECC71).addFields(
                    { name: '👤 Trainee', value: `${user.tag} (${user.id})` },
                    { name: '🏢 Department', value: session.department },
                    { name: '📖 Training', value: session.training },
                    { name: '📊 Final Score', value: `${session.score}/${session.trainingConfig.quiz.length}` },
                    { name: '👮 Trained By', value: `<@${session.staffId}> (${session.staffTag})` },
                    { name: '👮 Passed By', value: interaction.user.tag },
                    { name: '💬 DM Sent', value: '✅ Yes' }
                ).setTimestamp()] });
            }
            return;
        }

        if (interaction.customId.startsWith('st_fail_')) {
            const userId = interaction.customId.replace('st_fail_', '');
            if (!await hasTrainingRole(interaction.user.id)) return interaction.reply({ content: '❌ You do not have permission to do this.', flags: 64 });
            const session = activeSessions.get(userId);
            if (!session) return interaction.reply({ content: '❌ No active session found for this user.', flags: 64 });
            await interaction.update({ components: [] });
            const user = await client.users.fetch(userId);
            await user.send({ embeds: [new EmbedBuilder().setTitle('❌ Training Result').setDescription(`Hello, ${user}.\n\nUnfortunately, you have **not passed** your **${session.training}** for the **${session.department}** department at this time.\n\nPlease don't be discouraged — this is a learning experience. Your training will now restart from the beginning.\n\n***Sincerely,***\n**Kavià Café Staff Team**`).setColor(0xE74C3C).setTimestamp()] });
            const logChannel = await client.channels.fetch(session.deptConfig.logChannelId);
            if (logChannel?.isTextBased()) {
                await logChannel.send({ embeds: [new EmbedBuilder().setTitle('❌ Training Failed — Restarting').setColor(0xE74C3C).addFields(
                    { name: '👤 Trainee', value: `${user.tag} (${user.id})` },
                    { name: '🏢 Department', value: session.department },
                    { name: '📖 Training', value: session.training },
                    { name: '📊 Final Score', value: `${session.score}/${session.trainingConfig.quiz.length}` },
                    { name: '👮 Trained By', value: `<@${session.staffId}> (${session.staffTag})` },
                    { name: '👮 Failed By', value: interaction.user.tag },
                    { name: '💬 DM Sent', value: '✅ Yes' },
                    { name: '🔄 Status', value: 'Training restarted from section 1' }
                ).setTimestamp()] });
            }
            if (session.ageVerifRepingTimeout) clearTimeout(session.ageVerifRepingTimeout);
            session.section = 0; session.phase = 'sections'; session.score = 0; session.quizIndex = 0; session.locked = false; session.awaitingAgeVerif = false; session.lastAgeVerifContent = null;
            await saveTrainingProgress(userId, session);
            setTimeout(async () => { await sendNextSection(userId, session); }, 2000);
            return;
        }

        if (interaction.customId.startsWith('sesaccept_')) {
            if (!await hasRequiredRole(interaction.user.id)) return interaction.reply({ content: '❌ You do not have permission to use this button.', flags: 64 });
            const sessionId = interaction.customId.replace('sesaccept_', '');
            try {
                const session = await Session.findById(sessionId);
                if (!session) return interaction.reply({ content: '❌ Session not found.', flags: 64 });
                // Defer immediately to avoid 3-second timeout
                await interaction.deferUpdate();
                await Session.findByIdAndUpdate(sessionId, { status: 'approved', approvedAt: new Date() });
                const user = await client.users.fetch(session.hostId);
                let linkText = '';
                if (session.shiftType === 'Training') linkText = `\n\nPlease review the training guide before your session:\n${TRAINING_LINK}`;
                else if (session.shiftType === 'Regular Shift') linkText = `\n\nPlease review the shift guide before your session:\n${SHIFT_LINK}`;
                const weekStart = getCurrentWeekStart(0);
                const quota = await getHostQuotaBar(session.hostId, weekStart);
                const quotaStatus = quota.met ? '✅ Quota met this week!' : `${quota.finished}/${quota.min} sessions — keep it up!`;
                const timeShortApproved = session.time.split('|')[0].trim();
                const approvedDMEmbed = new EmbedBuilder()
                    .setTitle('<:kaviacafe:1387492814916685845> Session Request Accepted!')
                    .setColor(0x2ECC71)
                    .setThumbnail(user.displayAvatarURL())
                    .setDescription(`Hello, ${user}! 🎉\nYour session request has been **accepted** at **Kavià Café**. We look forward to seeing you in action!`)
                    .addFields(
                        { name: '🎯 Shift Type', value: session.shiftType,      inline: true },
                        { name: '🕒 Time',        value: timeShortApproved,     inline: true },
                        { name: '📅 Status',      value: 'Accepted ✅',          inline: true },
                        { name: '📊 Weekly Quota', value: `\`${quota.bar}\` ${quota.finished}/${quota.min} · ${quotaStatus}`, inline: false }
                    )
                    .setFooter({ text: `Approved by ${interaction.user.username} • Kavià Café` })
                    .setTimestamp();
                if (linkText) approvedDMEmbed.addFields({ name: '🔗 Useful Link', value: linkText.trim(), inline: false });
                await user.send({ embeds: [approvedDMEmbed] });
                await interaction.editReply({ embeds: [EmbedBuilder.from(interaction.message.embeds[0]).setColor(0x2ECC71).setTitle('📋 Session Request — ✅ Accepted').setFooter({ text: `Accepted by ${interaction.user.username} • Session ID: ${sessionId}` })], components: [] });
                session.status = 'approved';
                await scheduleSession(session);
                postOrUpdateSessionInfoPanel().catch(() => {}); // refresh panel — new session approved
            } catch (err) {
                if (err.code === 40060) return; // already acknowledged — harmless double-fire, ignore silently
                console.error('Error accepting session:', err);
                await interaction.followUp({ content: '❌ Error accepting request.', flags: 64 }).catch(() => {});
            }
            return;
        }

        if (interaction.customId.startsWith('sesdecline_') && !interaction.customId.startsWith('sesdeclinemodal_')) {
            if (!await hasRequiredRole(interaction.user.id)) return interaction.reply({ content: '❌ You do not have permission to use this button.', flags: 64 });
            const sessionId = interaction.customId.replace('sesdecline_', '');
            const session = await Session.findById(sessionId);
            if (!session) return interaction.reply({ content: '❌ Session not found.', flags: 64 });
            const modal = new ModalBuilder().setCustomId(`sesdeclinemodal_${sessionId}`).setTitle('Decline Session Request');
            modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('declinereason').setLabel('Reason for declining').setStyle(TextInputStyle.Paragraph).setPlaceholder('Enter the reason for declining this request...').setRequired(true)));
            await interaction.showModal(modal);
            return;
        }

        // ── Session ping role self-service ────────────────────────────────────────
        if (interaction.customId === 'ses_addping') {
            try {
                const member = await interaction.guild.members.fetch(interaction.user.id);
                if (member.roles.cache.has(SHIFT_PING_ROLE_ID)) {
                    return interaction.reply({ content: '✅ You already have session pings!', flags: 64 });
                }
                await member.roles.add(SHIFT_PING_ROLE_ID);
                return interaction.reply({ content: '🔔 Done! You\'ll now be pinged when sessions start.', flags: 64 });
            } catch (err) {
                console.error('[ses_addping]', err);
                return interaction.reply({ content: '❌ Could not add the role. Make sure the bot has permission.', flags: 64 });
            }
        }

        if (interaction.customId === 'ses_removeping') {
            try {
                const member = await interaction.guild.members.fetch(interaction.user.id);
                if (!member.roles.cache.has(SHIFT_PING_ROLE_ID)) {
                    return interaction.reply({ content: '✅ You don\'t have session pings — nothing to remove.', flags: 64 });
                }
                await member.roles.remove(SHIFT_PING_ROLE_ID);
                return interaction.reply({ content: '🔕 Removed. You won\'t be pinged for sessions anymore.', flags: 64 });
            } catch (err) {
                console.error('[ses_removeping]', err);
                return interaction.reply({ content: '❌ Could not remove the role. Make sure the bot has permission.', flags: 64 });
            }
        }

        // ── Remind Me — step 1: pick WHICH session (if multiple upcoming) ────────
        if (interaction.customId === 'ses_remindme') {
            const now = new Date();
            const upcoming = await Session.find({ status: 'approved', sessionFireAt: { $gt: now } })
                .sort({ sessionFireAt: 1 }).limit(3);
            if (upcoming.length === 0) return interaction.reply({ content: '📅 There are no upcoming sessions to set a reminder for right now.', flags: 64 });

            // If only one session, skip straight to the when-picker
            if (upcoming.length === 1) {
                const next = upcoming[0];
                const ts = Math.floor(new Date(next.sessionFireAt).getTime() / 1000);
                const row = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`ses_remind_when_24h_${next._id}`).setLabel('24 hours before').setStyle(ButtonStyle.Secondary),
                    new ButtonBuilder().setCustomId(`ses_remind_when_12h_${next._id}`).setLabel('12 hours before').setStyle(ButtonStyle.Secondary),
                    new ButtonBuilder().setCustomId(`ses_remind_when_ontime_${next._id}`).setLabel('When it starts').setStyle(ButtonStyle.Secondary)
                );
                return interaction.reply({
                    content: `⏰ **When would you like to be reminded?**\nSession: **${next.shiftType || 'Regular Shift'}** — <t:${ts}:F>`,
                    components: [row],
                    flags: 64
                });
            }

            // Multiple sessions — show a select menu so they pick which one
            const ORDINALS = ['1st', '2nd', '3rd'];
            const selectMenu = new StringSelectMenuBuilder()
                .setCustomId('ses_remindme_pick')
                .setPlaceholder('Select a session...')
                .addOptions(upcoming.map((s, i) => {
                    const ts = Math.floor(new Date(s.sessionFireAt).getTime() / 1000);
                    const dateObj = new Date(s.sessionFireAt);
                    const days = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
                    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
                    const dayName = days[dateObj.getUTCDay()];
                    const monthName = months[dateObj.getUTCMonth()];
                    const dateNum = dateObj.getUTCDate();
                    // Build EST time string from the session's stored time field
                    const timeShort = s.time ? s.time.split('|')[0].trim() : 'TBA';
                    return {
                        label: `${ORDINALS[i]} — ${s.shiftType || 'Regular Shift'}`,
                        description: `${dayName}, ${monthName} ${dateNum} • ${timeShort}`,
                        value: String(s._id)
                    };
                }));

            return interaction.reply({
                content: `⏰ **Which session would you like a reminder for?**`,
                components: [new ActionRowBuilder().addComponents(selectMenu)],
                flags: 64
            });
        }

        // ── Remind Me — step 2: pick HOW ─────────────────────────────────────────
        if (interaction.customId.startsWith('ses_remind_when_')) {
            const parts = interaction.customId.replace('ses_remind_when_', '').split('_');
            // format: <when>_<sessionId>  — but sessionId may contain underscores so rejoin
            const when = parts[0]; // '24h', '12h', 'ontime'
            const sessionId = parts.slice(1).join('_');
            const session = await Session.findById(sessionId);
            if (!session) return interaction.reply({ content: '❌ That session no longer exists.', flags: 64 });
            const ts = Math.floor(new Date(session.sessionFireAt).getTime() / 1000);
            const whenLabel = when === '24h' ? '24 hours before' : when === '12h' ? '12 hours before' : 'when it starts';
            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`ses_remind_how_dm_${when}_${sessionId}`).setLabel('📩 DM me').setStyle(ButtonStyle.Primary),
                new ButtonBuilder().setCustomId(`ses_remind_how_channel_${when}_${sessionId}`).setLabel('📣 Ping me in the sessions channel').setStyle(ButtonStyle.Secondary)
            );
            return interaction.reply({
                content: `✅ Got it — reminding you **${whenLabel}**.\n\nHow would you like to be notified?`,
                components: [row],
                flags: 64
            });
        }

        // ── Remind Me — step 3: save & confirm ───────────────────────────────────
        if (interaction.customId.startsWith('ses_remind_how_')) {
            const inner = interaction.customId.replace('ses_remind_how_', ''); // dm_24h_<id> or channel_12h_<id>
            const [how, when, ...idParts] = inner.split('_');
            const sessionId = idParts.join('_');
            const session = await Session.findById(sessionId);
            if (!session) return interaction.reply({ content: '❌ That session no longer exists.', flags: 64 });

            const fireAt = new Date(session.sessionFireAt);
            if (when === '24h') fireAt.setHours(fireAt.getHours() - 24);
            else if (when === '12h') fireAt.setHours(fireAt.getHours() - 12);
            // 'ontime' fires exactly at session start

            if (fireAt <= new Date()) {
                return interaction.reply({ content: '⚠️ That reminder time has already passed for this session!', flags: 64 });
            }

            // Upsert: one reminder per user per session (overwrite if they click again)
            await SessionReminder.findOneAndUpdate(
                { userId: interaction.user.id, sessionId },
                { userId: interaction.user.id, sessionId, when, how, fireAt, fired: false, createdAt: new Date() },
                { upsert: true }
            );

            const ts = Math.floor(new Date(session.sessionFireAt).getTime() / 1000);
            const whenLabel = when === '24h' ? '24 hours before' : when === '12h' ? '12 hours before' : 'when it starts';
            const howLabel = how === 'dm' ? 'DM' : 'a ping in the sessions channel';
            return interaction.reply({
                content: `🔔 Done! I'll send you ${howLabel} **${whenLabel}** the next session (<t:${ts}:F>).`,
                flags: 64
            });
        }

        if (interaction.customId.startsWith('ses_stillhosting_')) {
            const sessionId = interaction.customId.replace('ses_stillhosting_', '');
            const session = await Session.findById(sessionId);
            if (!session || interaction.user.id !== session.hostId) return interaction.reply({ content: '❌ Only the host can click this button.', flags: 64 });
            if (['auto_cancelled', 'cancelled'].includes(session.status)) {
                return interaction.update({ components: [], content: '❌ Too late — this session was already auto-cancelled because it wasn\'t confirmed in time (it counts as a no-show). If you still want to host, request a new session.' }).catch(() => {});
            }
            await interaction.update({ components: [] });
            await Session.findByIdAndUpdate(sessionId, { hostConfirmed: true });
            try { const logCh = await client.channels.fetch(SESSION_LOG_CHANNEL_ID); if (logCh?.isTextBased()) await logCh.send({ embeds: [new EmbedBuilder()
                .setTitle('✅ Host Confirmed')
                .setColor(0x2ECC71)
                .addFields(
                    { name: '💼 Host',   value: `<@${session.hostId}>`,                    inline: true },
                    { name: '🎯 Type',   value: session.shiftType,                          inline: true },
                    { name: '🕒 Time',   value: session.time.split('|')[0].trim(),          inline: true },
                    { name: '📅 Day',    value: session.scheduledDay || 'TBD',                       inline: true },
                    { name: '📋 Status', value: 'Confirmed ✅ — announcement will post on time', inline: false }
                )
                .setFooter({ text: 'Kavià Café • Session Log' })
                .setTimestamp()] }); } catch {}
            return;
        }

        if (interaction.customId.startsWith('ses_canthost_')) {
            const sessionId = interaction.customId.replace('ses_canthost_', '');
            const session = await Session.findById(sessionId);
            if (!session || interaction.user.id !== session.hostId) return interaction.reply({ content: '❌ Only the host can click this button.', flags: 64 });
            await interaction.update({ components: [] });
            await Session.findByIdAndUpdate(sessionId, { status: 'cancelled' });
            try { const host = await client.users.fetch(session.hostId); await host.send({ embeds: [new EmbedBuilder().setTitle('❌ Session Cancelled').setDescription('Your session has been cancelled. Please let a staff member know if you need to reschedule.').setColor(0xE74C3C).setTimestamp()] }); } catch {}
            try { const logCh = await client.channels.fetch(SESSION_LOG_CHANNEL_ID); if (logCh?.isTextBased()) await logCh.send({ embeds: [new EmbedBuilder().setTitle('❌ Session Cancelled').setColor(0xE74C3C).setDescription(`<@${session.hostId}> is no longer able to host their **${session.shiftType}** at ${session.time}.`).setTimestamp()] }); } catch {}
            return;
        }

        if (interaction.customId.startsWith('ses_checkin_')) {
            const sessionId = interaction.customId.replace('ses_checkin_', '');
            const session = await Session.findById(sessionId);
            if (!session || session.status !== 'active') return interaction.reply({ content: '❌ This session is no longer active.', flags: 64 });
            if (session.attendees && session.attendees.includes(interaction.user.id)) return interaction.reply({ content: '✅ You are already checked in!', flags: 64 });
            await Session.findByIdAndUpdate(sessionId, { $addToSet: { attendees: interaction.user.id } });
            return interaction.reply({ content: `✅ You've been checked in to **${session.shiftType}**!`, flags: 64 });
        }

        if (interaction.customId.startsWith('ses_requestcohost_')) {
            const sessionId = interaction.customId.replace('ses_requestcohost_', '');
            const session = await Session.findById(sessionId);
            if (!session || session.status !== 'active') return interaction.reply({ content: '❌ This session is no longer active.', flags: 64 });
            if (interaction.user.id === session.hostId) return interaction.reply({ content: '❌ You are the host — you cannot request to co-host your own session.', flags: 64 });
            if (session.coHostId) return interaction.reply({ content: '❌ This session already has a co-host.', flags: 64 });
            if (session.coHostRequesterId) return interaction.reply({ content: '❌ A co-host request is already pending for this session.', flags: 64 });
            await Session.findByIdAndUpdate(sessionId, { coHostRequesterId: interaction.user.id });
            // DM the host with accept/decline buttons
            try {
                const host = await client.users.fetch(session.hostId);
                const coHostRow = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`ses_cohostaccept_${sessionId}`).setLabel('✅ Accept').setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId(`ses_cohostdecline_${sessionId}`).setLabel('❌ Decline').setStyle(ButtonStyle.Danger)
                );
                await host.send({
                    embeds: [new EmbedBuilder()
                        .setTitle('🤝 Co-Host Request')
                        .setDescription(`**${interaction.user.tag}** (<@${interaction.user.id}>) wants to co-host your **${session.shiftType}** session!\n\nDo you accept?`)
                        .setColor(0x3498DB)
                        .setThumbnail(interaction.user.displayAvatarURL({ dynamic: true }))
                        .setTimestamp()
                    ],
                    components: [coHostRow]
                });
                return interaction.reply({ content: `✅ Co-host request sent to the host! You'll receive a DM with the result.`, flags: 64 });
            } catch {
                // Host DMs closed — post in session log channel instead
                try {
                    const logCh = await client.channels.fetch(SESSION_LOG_CHANNEL_ID);
                    if (logCh?.isTextBased()) {
                        const coHostRow = new ActionRowBuilder().addComponents(
                            new ButtonBuilder().setCustomId(`ses_cohostaccept_${sessionId}`).setLabel('✅ Accept').setStyle(ButtonStyle.Success),
                            new ButtonBuilder().setCustomId(`ses_cohostdecline_${sessionId}`).setLabel('❌ Decline').setStyle(ButtonStyle.Danger)
                        );
                        await logCh.send({
                            content: `<@${session.hostId}>`,
                            embeds: [new EmbedBuilder()
                                .setTitle('🤝 Co-Host Request')
                                .setDescription(`**${interaction.user.tag}** (<@${interaction.user.id}>) wants to co-host your **${session.shiftType}**. Accept or decline?`)
                                .setColor(0x3498DB)
                                .setTimestamp()
                            ],
                            components: [coHostRow]
                        });
                    }
                } catch {}
                return interaction.reply({ content: `✅ Co-host request sent!`, flags: 64 });
            }
        }

        if (interaction.customId.startsWith('ses_cohostaccept_')) {
            const sessionId = interaction.customId.replace('ses_cohostaccept_', '');
            const session = await Session.findById(sessionId);
            if (!session || interaction.user.id !== session.hostId) return interaction.reply({ content: '❌ Only the host can accept co-host requests.', flags: 64 });
            if (!session.coHostRequesterId) return interaction.reply({ content: '❌ No pending co-host request.', flags: 64 });
            await interaction.update({ components: [] });
            const requesterId = session.coHostRequesterId;
            await Session.findByIdAndUpdate(sessionId, { coHostId: requesterId, coHostRequesterId: null });
            // Notify the requester
            try {
                const requester = await client.users.fetch(requesterId);
                await requester.send({ embeds: [new EmbedBuilder().setTitle('✅ Co-Host Request Accepted').setDescription(`Your request to co-host **${session.shiftType}** has been **accepted** by the host! Welcome aboard.`).setColor(0x2ECC71).setTimestamp()] });
            } catch {}
            try { const logCh = await client.channels.fetch(SESSION_LOG_CHANNEL_ID); if (logCh?.isTextBased()) await logCh.send({ embeds: [new EmbedBuilder()
                .setTitle('🤝 Co-Host Added')
                .setColor(0x2ECC71)
                .addFields(
                    { name: '💼 Host',      value: `<@${session.hostId}>`, inline: true },
                    { name: '🤝 Co-Host',   value: `<@${requesterId}>`,    inline: true },
                    { name: '🎯 Type',      value: session.shiftType,       inline: true }
                )
                .setFooter({ text: 'Kavià Café • Session Log' })
                .setTimestamp()] }); } catch {}
            return;
        }

        if (interaction.customId.startsWith('ses_cohostdecline_')) {
            const sessionId = interaction.customId.replace('ses_cohostdecline_', '');
            const session = await Session.findById(sessionId);
            if (!session || interaction.user.id !== session.hostId) return interaction.reply({ content: '❌ Only the host can decline co-host requests.', flags: 64 });
            if (!session.coHostRequesterId) return interaction.reply({ content: '❌ No pending co-host request.', flags: 64 });
            await interaction.update({ components: [] });
            const requesterId = session.coHostRequesterId;
            await Session.findByIdAndUpdate(sessionId, { coHostRequesterId: null });
            try {
                const requester = await client.users.fetch(requesterId);
                await requester.send({ embeds: [new EmbedBuilder().setTitle('❌ Co-Host Request Declined').setDescription(`Your request to co-host **${session.shiftType}** has been **declined** by the host.`).setColor(0xE74C3C).setTimestamp()] });
            } catch {}
            return;
        }

        if (interaction.customId.startsWith('ses_finished_')) {
            const sessionId = interaction.customId.replace('ses_finished_', '');
            const session = await Session.findById(sessionId);
            if (!session || interaction.user.id !== session.hostId) return interaction.reply({ content: '❌ Only the host can click this button.', flags: 64 });
            await interaction.update({ components: [] });
            await Session.findByIdAndUpdate(sessionId, { status: 'finished' });
            try { const announcementGuild = await client.guilds.fetch(ANNOUNCEMENT_GUILD_ID); const announcementChannel = await announcementGuild.channels.fetch(ANNOUNCEMENT_CHANNEL_ID); const msg = await announcementChannel.messages.fetch(session.announcementMessageId).catch(() => null); if (msg) await msg.delete().catch(() => {}); } catch (err) { console.error('Error deleting announcement:', err); }
            // Build attendance summary and post to session log channel
            const attendees = session.attendees || [];
            let attendanceLine = 'No check-ins recorded.';
            if (attendees.length > 0) {
                attendanceLine = attendees.map(id => `<@${id}>`).join(', ') + ` (${attendees.length} total)`;
            }
            const coHostLine = session.coHostId ? `<@${session.coHostId}>` : 'None';
            const finishedHost = await client.users.fetch(session.hostId).catch(() => null);
            const weekStartFinished = getCurrentWeekStart(0);
            const finishedQuota = await getHostQuotaBar(session.hostId, weekStartFinished);
            const finishedQuotaStatus = finishedQuota.met ? '✅ Quota met!' : `${finishedQuota.finished}/${finishedQuota.min} · not yet met`;
            const finishedTimeShort = session.time ? session.time.split('|')[0].trim() : 'Unknown';
            try { const logCh = await client.channels.fetch(SESSION_LOG_CHANNEL_ID); if (logCh?.isTextBased()) await logCh.send({ embeds: [new EmbedBuilder()
                .setTitle('✅ Session Finished')
                .setColor(0x2ECC71)
                .setThumbnail(finishedHost?.displayAvatarURL() ?? null)
                .setDescription(`Great work! **${finishedHost?.username ?? `<@${session.hostId}>`}**'s **${session.shiftType}** session has concluded.`)
                .addFields(
                    { name: '💼 Host',          value: `<@${session.hostId}>`, inline: true },
                    { name: '🤝 Co-Host',       value: coHostLine,             inline: true },
                    { name: '🕒 Time',          value: finishedTimeShort,      inline: true },
                    { name: `👥 Attendees (${attendees.length})`, value: attendanceLine, inline: false },
                    { name: '📊 Weekly Quota',  value: `\`${finishedQuota.bar}\` ${finishedQuota.finished}/${finishedQuota.min} · ${finishedQuotaStatus}`, inline: false }
                )
                .setFooter({ text: 'Kavià Café • Session Log' })
                .setTimestamp()] }); } catch {}
            postOrUpdateSessionInfoPanel().catch(() => {}); // refresh panel — session ended
            return;
        }

        if (interaction.customId.startsWith('ses_notfinished_')) {
            const sessionId = interaction.customId.replace('ses_notfinished_', '');
            const session = await Session.findById(sessionId);
            if (!session || interaction.user.id !== session.hostId) return interaction.reply({ content: '❌ Only the host can click this button.', flags: 64 });
            await interaction.update({ components: [] });
            try { const logCh = await client.channels.fetch(SESSION_LOG_CHANNEL_ID); if (logCh?.isTextBased()) await logCh.send({ embeds: [new EmbedBuilder()
                .setTitle('⏳ Session Still Going')
                .setColor(0xF39C12)
                .addFields(
                    { name: '💼 Host',   value: `<@${session.hostId}>`,           inline: true },
                    { name: '🎯 Type',   value: session.shiftType,                 inline: true },
                    { name: '📋 Status', value: 'Still in progress — checking again in 25 min', inline: false }
                )
                .setFooter({ text: 'Kavià Café • Session Log' })
                .setTimestamp()] }); } catch {}
            // Keep the post up at least 35 more minutes (until after the next check)
            const extendTo = Math.max(session.autoDeleteAt ? new Date(session.autoDeleteAt).getTime() : 0, Date.now() + 35 * 60 * 1000);
            await Session.findByIdAndUpdate(sessionId, { autoDeleteAt: new Date(extendTo) }).catch(() => {});
            if (session.announcementMessageId) scheduleAutoDelete(sessionId, session.announcementMessageId, extendTo - Date.now());
            setTimeout(async () => { await sendFinishCheck(sessionId); }, 25 * 60 * 1000);
            return;
        }

        // ========== LOA PANEL BUTTON ==========
        if (interaction.customId.startsWith('loa_request_')) {
            const logChannelId = interaction.customId.replace('loa_request_', '');
            const { DEPT_CHOICES } = require('./commands/departments');
            const select = new StringSelectMenuBuilder()
                .setCustomId(`loa_selectdept_${logChannelId}`)
                .setPlaceholder('Select your department...')
                .addOptions(DEPT_CHOICES.map(d => ({ label: d.name, value: d.value })));
            await interaction.reply({
                content: '**Step 1:** Select your department below.',
                components: [new ActionRowBuilder().addComponents(select)],
                flags: 64
            });
            return;
        }

        if (interaction.customId.startsWith('loa_accept_')) {
            const loaId = interaction.customId.replace('loa_accept_', '');
            try {
                const loa = await LOA.findById(loaId);
                if (!loa) return interaction.reply({ content: '❌ LOA not found.', flags: 64 });
                if (!await hasStaffRole(interaction.user.id, loa.department)) return interaction.reply({ content: '❌ You do not have permission to do this.', flags: 64 });
                await LOA.findByIdAndUpdate(loaId, { status: 'approved', approvedAt: new Date() });
                const user = await client.users.fetch(loa.userId);
                await user.send({ embeds: [new EmbedBuilder().setTitle('✅ Leave of Absence Approved').setDescription(`Hello, <@${loa.userId}>!\n\nWe are pleased to inform you that your **Leave of Absence** request has been **approved** at **Kavià Café**.\n\n> <:pink_pin:1166850035611353148> **Department →** *${loa.department || 'Unknown'}*\n> <:pink_pin:1166850035611353148> **Time Gone →** *${loa.timeGone}*\n> <:pink_pin:1166850035611353148> **Return Date →** *${loa.returnDate}*\n> <:pink_pin:1166850035611353148> **Status →** *Approved ✅*\n\n***Sincerely,***\n**${interaction.user.username}**\n**Kavià Café Staff Team**`).setColor(0x2ECC71).setTimestamp()] });
                // Create LOA roles in dept server and main server
                try {
                    const { DEPARTMENTS } = require('./commands/departments');
                    const deptCfg = DEPARTMENTS[loa.department];
                    const roleName = `LOA - ${loa.startDate || loa.timeGone} → ${loa.returnDate}`;
                    const roleColor = 0xF39C12;

                    let loaRoleIdDept = null;
                    let loaRoleIdMain = null;

                    // Create role in dept server and assign to user
                    if (deptCfg) {
                        const deptGuild = await client.guilds.fetch(deptCfg.serverId).catch(() => null);
                        if (deptGuild) {
                            const deptRole = await deptGuild.roles.create({ name: roleName, color: roleColor, reason: 'LOA approved' }).catch(() => null);
                            if (deptRole) {
                                loaRoleIdDept = deptRole.id;
                                const deptMember = await deptGuild.members.fetch(loa.userId).catch(() => null);
                                if (deptMember) await deptMember.roles.add(deptRole).catch(() => {});
                            }
                        }
                    }

                    // Create role in main server and assign to user
                    const mainGuild = await client.guilds.fetch('1370892833182974035').catch(() => null);
                    if (mainGuild) {
                        const mainRole = await mainGuild.roles.create({ name: roleName, color: roleColor, reason: 'LOA approved' }).catch(() => null);
                        if (mainRole) {
                            loaRoleIdMain = mainRole.id;
                            const mainMember = await mainGuild.members.fetch(loa.userId).catch(() => null);
                            if (mainMember) await mainMember.roles.add(mainRole).catch(() => {});
                        }
                    }

                    if (loaRoleIdDept || loaRoleIdMain) {
                        await LOA.findByIdAndUpdate(loaId, { loaRoleIdDept, loaRoleIdMain });
                    }
                } catch (err) { console.error('Error creating LOA roles:', err); }

                // Delete the request message and post clean approval log
                try { await interaction.message.delete(); } catch {}
                try {
                    const logChannel = await client.channels.fetch(loa.logChannelId || interaction.channel.id).catch(() => null);
                    if (logChannel?.isTextBased()) {
                        await logChannel.send({ embeds: [new EmbedBuilder()
                            .setTitle('✅ LOA Approved')
                            .setColor(0x2ECC71)
                            .addFields(
                                { name: '👤 User', value: `${user.tag} (${user.id})`, inline: true },
                                { name: '🏢 Department', value: loa.department || 'Unknown', inline: true },
                                { name: '👮 Approved By', value: interaction.user.tag, inline: true },
                                { name: '⏳ Time Gone', value: loa.timeGone, inline: true },
                                { name: '📅 Return Date', value: loa.returnDate, inline: true }
                            )
                            .setFooter({ text: `LOA ID: ${loaId}` })
                            .setTimestamp()
                        ]});
                    }
                } catch (err) { console.error('Error posting LOA approval log:', err); }
                scheduleLOAReturnReminder(loa, client);
            } catch (err) { console.error('Error approving LOA:', err); await interaction.reply({ content: '❌ Error approving LOA.', flags: 64 }); }
            return;
        }

        if (interaction.customId.startsWith('loa_deny_')) {
            const loaId = interaction.customId.replace('loa_deny_', '');
            try {
                const loa = await LOA.findById(loaId);
                if (!loa) return interaction.reply({ content: '❌ LOA not found.', flags: 64 });
                if (!await hasStaffRole(interaction.user.id, loa.department)) return interaction.reply({ content: '❌ You do not have permission to do this.', flags: 64 });
                const modal = new ModalBuilder().setCustomId(`loa_denymodal_${loaId}`).setTitle('Deny LOA Request');
                modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('denyreason').setLabel('Reason for denial').setStyle(TextInputStyle.Paragraph).setPlaceholder('Enter the reason for denying this LOA...').setRequired(true)));
                await interaction.showModal(modal);
            } catch (err) { console.error('Error denying LOA:', err); }
            return;
        }

        if (interaction.customId.startsWith('loa_moreinfo_')) {
            const loaId = interaction.customId.replace('loa_moreinfo_', '');
            try {
                const loa = await LOA.findById(loaId);
                if (!loa) return interaction.reply({ content: '❌ LOA not found.', flags: 64 });
                if (!await hasStaffRole(interaction.user.id, loa.department)) return interaction.reply({ content: '❌ You do not have permission to do this.', flags: 64 });
                const modal = new ModalBuilder().setCustomId(`loa_moreinfomodal_${loaId}`).setTitle('Request More Info');
                modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('moreinfo').setLabel('What info is needed?').setStyle(TextInputStyle.Paragraph).setPlaceholder('Enter what additional information is needed...').setRequired(true)));
                await interaction.showModal(modal);
            } catch (err) { console.error('Error requesting more info:', err); }
            return;
        }

        if (interaction.customId.startsWith('loa_returned_')) {
            const loaId = interaction.customId.replace('loa_returned_', '');
            const loa = await LOA.findById(loaId);
            if (!loa || interaction.user.id !== loa.userId) return interaction.reply({ content: '❌ This is not your LOA.', flags: 64 });
            await interaction.update({ components: [] });
            await LOA.findByIdAndUpdate(loaId, { status: 'returned', returnedAt: new Date() });
            try { const deptConfig = DEPARTMENTS[loa.department]; if (deptConfig) { const loaGuild = await client.guilds.fetch(deptConfig.serverId); const loaChannel = await loaGuild.channels.fetch(deptConfig.loaChannelId); const msg = await loaChannel.messages.fetch(loa.messageId).catch(() => null); if (msg) await msg.delete().catch(() => {}); } } catch {}
            await interaction.user.send({ embeds: [new EmbedBuilder().setTitle('👋 Welcome Back!').setDescription(`Welcome back, <@${loa.userId}>! 🎉\n\nWe're thrilled to have you back at **Kavià Café**. Your LOA has been officially closed.\n\n***Sincerely,***\n**Kavià Café Staff Team**`).setColor(0x2ECC71).setTimestamp()] });
            await sendLOALog(await client.users.fetch(loa.userId), '👋 LOA Returned', 0x2ECC71, loaId, [{ name: '📅 Return Date', value: loa.returnDate }]);

            // Delete LOA roles from both servers
            try {
                const { DEPARTMENTS } = require('./commands/departments');
                const deptCfg = DEPARTMENTS[loa.department];
                if (loa.loaRoleIdDept && deptCfg) {
                    const deptGuild = await client.guilds.fetch(deptCfg.serverId).catch(() => null);
                    if (deptGuild) await deptGuild.roles.delete(loa.loaRoleIdDept, 'LOA ended').catch(() => {});
                }
                if (loa.loaRoleIdMain) {
                    const mainGuild = await client.guilds.fetch('1370892833182974035').catch(() => null);
                    if (mainGuild) await mainGuild.roles.delete(loa.loaRoleIdMain, 'LOA ended').catch(() => {});
                }
            } catch (err) { console.error('Error deleting LOA roles on return:', err); }
            return;
        }

        // ========== PAYMENT SYSTEM ==========
        if (interaction.customId.startsWith('pay_accept_')) {
            const paymentId = interaction.customId.replace('pay_accept_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            if (payment.targetId !== interaction.user.id) return interaction.reply({ content: '❌ This offer is not for you.', flags: 64 });
            if (payment.status !== 'pending' && payment.status !== 'countered') return interaction.reply({ content: '❌ This offer has already been responded to.', flags: 64 });

            await Payment.findByIdAndUpdate(paymentId, {
                status: 'accepted',
                $push: { history: { action: 'Accepted', by: interaction.user.id, byTag: interaction.user.tag, at: new Date() } }
            });
            const updated = await Payment.findById(paymentId);

            await interaction.update({ components: [] });
            await interaction.user.send({
                embeds: [new EmbedBuilder()
                    .setTitle('✅ Offer Accepted!')
                    .setDescription(`You have accepted the payment offer.\n\nBefore payment is sent, you will need to sign a brief usage agreement. Please wait for the agreement to be sent.`)
                    .setColor(0x2ECC71)
                    .setTimestamp()
                ]
            }).catch(() => {});

            // Post updated receipt to log with agreement button
            try {
                const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null);
                if (logChannel?.isTextBased()) {
                    const { buildReceiptEmbed } = require('./commands/payment');
                    const row = new ActionRowBuilder().addComponents(
                        new ButtonBuilder()
                            .setCustomId(`pay_sendagreement_${paymentId}`)
                            .setLabel('📝 Send Agreement')
                            .setStyle(ButtonStyle.Primary),
                        new ButtonBuilder()
                            .setCustomId(`pay_staffdecline_${paymentId}`)
                            .setLabel('❌ Cancel Payment')
                            .setStyle(ButtonStyle.Danger)
                    );
                    await logChannel.send({
                        embeds: [buildReceiptEmbed(updated, 'accepted')],
                        components: [row]
                    });
                }
            } catch (err) { console.error('Error posting payment accept log:', err); }
            return;
        }

        if (interaction.customId.startsWith('pay_decline_')) {
            const paymentId = interaction.customId.replace('pay_decline_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            if (payment.targetId !== interaction.user.id) return interaction.reply({ content: '❌ This offer is not for you.', flags: 64 });
            if (payment.status !== 'pending' && payment.status !== 'countered') return interaction.reply({ content: '❌ This offer has already been responded to.', flags: 64 });

            await Payment.findByIdAndUpdate(paymentId, {
                status: 'declined',
                $push: { history: { action: 'Declined', by: interaction.user.id, byTag: interaction.user.tag, at: new Date() } }
            });
            const updated = await Payment.findById(paymentId);

            await interaction.update({ components: [] });
            await interaction.user.send({
                embeds: [new EmbedBuilder()
                    .setTitle('❌ Offer Declined')
                    .setDescription('You have declined this payment offer. If this was a mistake, please contact the team directly.')
                    .setColor(0xE74C3C)
                    .setTimestamp()
                ]
            }).catch(() => {});

            try {
                const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null);
                if (logChannel?.isTextBased()) {
                    const { buildReceiptEmbed } = require('./commands/payment');
                    await logChannel.send({ embeds: [buildReceiptEmbed(updated, 'declined')] });
                }
            } catch (err) { console.error('Error posting payment decline log:', err); }
            return;
        }

        if (interaction.customId.startsWith('pay_counter_')) {
            const paymentId = interaction.customId.replace('pay_counter_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            if (payment.targetId !== interaction.user.id) return interaction.reply({ content: '❌ This offer is not for you.', flags: 64 });
            if (payment.status !== 'pending' && payment.status !== 'countered') return interaction.reply({ content: '❌ This offer has already been responded to.', flags: 64 });

            const modal = new ModalBuilder()
                .setCustomId(`pay_countermodal_${paymentId}`)
                .setTitle('Request Different Amount');
            modal.addComponents(
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('counteramount')
                        .setLabel('Your requested amount')
                        .setStyle(TextInputStyle.Short)
                        .setPlaceholder('e.g. 500')
                        .setRequired(true)
                ),
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('counternote')
                        .setLabel('Reason (optional)')
                        .setStyle(TextInputStyle.Paragraph)
                        .setPlaceholder('Why are you requesting a different amount?')
                        .setRequired(false)
                )
            );
            await interaction.showModal(modal);
            return;
        }

        if (interaction.customId.startsWith('pay_staffaccept_')) {
            const paymentId = interaction.customId.replace('pay_staffaccept_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            const hasPerms = await hasBotPermsRole(interaction.guildId || payment.serverId, interaction.user.id);
            if (!hasPerms) return interaction.reply({ content: '❌ You do not have permission.', flags: 64 });
            if (payment.status !== 'counter_pending') return interaction.reply({ content: '❌ No counter offer to accept.', flags: 64 });

            const newAmount = payment.counterAmount;
            await Payment.findByIdAndUpdate(paymentId, {
                amount: newAmount,
                counterAmount: null,
                status: 'countered',
                $push: { history: { action: 'Counter Accepted by Staff', by: interaction.user.id, byTag: interaction.user.tag, amount: newAmount, at: new Date() } }
            });
            const updated = await Payment.findById(paymentId);

            await interaction.update({ components: [] });

            // DM the freelancer the updated offer
            try {
                const target = await client.users.fetch(payment.targetId);
                const currencySymbol = payment.currency === 'robux' ? 'R$' : '$';
                const row = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`pay_accept_${paymentId}`).setLabel('✅ Yes, I accept').setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId(`pay_decline_${paymentId}`).setLabel('❌ No, decline').setStyle(ButtonStyle.Danger),
                    new ButtonBuilder().setCustomId(`pay_counter_${paymentId}`).setLabel('🔄 Request Different Amount').setStyle(ButtonStyle.Secondary)
                );
                await target.send({
                    embeds: [new EmbedBuilder()
                        .setTitle('✅ Counter Offer Accepted!')
                        .setDescription(`Your counter offer has been accepted!\n\nThe new payment amount is **${currencySymbol}${newAmount} ${payment.currency === 'robux' ? 'Robux' : 'USD'}**.\n\nPlease confirm you accept this updated amount.`)
                        .setColor(0x2ECC71)
                        .addFields({ name: '📝 Description', value: payment.description })
                        .setTimestamp()
                    ],
                    components: [row]
                });
            } catch {}

            try {
                const { buildReceiptEmbed } = require('./commands/payment');
                const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null);
                if (logChannel?.isTextBased()) await logChannel.send({ embeds: [buildReceiptEmbed(updated, 'countered')] });
            } catch {}
            return;
        }

        if (interaction.customId.startsWith('pay_staffdeclinecounter_')) {
            const paymentId = interaction.customId.replace('pay_staffdeclinecounter_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });

            await Payment.findByIdAndUpdate(paymentId, {
                status: 'declined',
                $push: { history: { action: 'Counter Declined by Staff', by: interaction.user.id, byTag: interaction.user.tag, at: new Date() } }
            });
            const updated = await Payment.findById(paymentId);
            await interaction.update({ components: [] });

            try {
                const target = await client.users.fetch(payment.targetId);
                await target.send({
                    embeds: [new EmbedBuilder()
                        .setTitle('❌ Counter Offer Declined')
                       .setDescription('Unfortunately your counter offer was not accepted. The payment offer has been cancelled. Please reach out to the team if you have questions.')
.setColor(0xE74C3C)
.setTimestamp()
                    ]
                });
            } catch {}

            try {
                const { buildReceiptEmbed } = require('./commands/payment');
                const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null);
                if (logChannel?.isTextBased()) await logChannel.send({ embeds: [buildReceiptEmbed(updated, 'declined')] });
            } catch {}
            return;
        }

        if (interaction.customId.startsWith('pay_staffdecline_')) {
            const paymentId = interaction.customId.replace('pay_staffdecline_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });

            await Payment.findByIdAndUpdate(paymentId, {
                status: 'declined',
                $push: { history: { action: 'Cancelled by Staff', by: interaction.user.id, byTag: interaction.user.tag, at: new Date() } }
            });
            const updated = await Payment.findById(paymentId);
            await interaction.update({ components: [] });

            try {
                const target = await client.users.fetch(payment.targetId);
                await target.send({
                    embeds: [new EmbedBuilder()
                        .setTitle('❌ Payment Cancelled')
                        .setDescription('This payment offer has been cancelled by the team. Please reach out if you have questions.')
                        .setColor(0xE74C3C)
                        .setTimestamp()
                    ]
                });
            } catch {}

            try {
                const { buildReceiptEmbed } = require('./commands/payment');
                const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null);
                if (logChannel?.isTextBased()) await logChannel.send({ embeds: [buildReceiptEmbed(updated, 'declined')] });
            } catch {}
            return;
        }

        if (interaction.customId.startsWith('pay_sendagreement_')) {
            const paymentId = interaction.customId.replace('pay_sendagreement_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            if (payment.status !== 'accepted') return interaction.reply({ content: '❌ Payment must be accepted before sending agreement.', flags: 64 });

            await interaction.update({ components: [] });

            const currencySymbol = payment.currency === 'robux' ? 'R$' : '$';
            const currentAmount = payment.counterAmount || payment.amount;

            try {
                const target = await client.users.fetch(payment.targetId);
                const row = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`pay_agree_${paymentId}`).setLabel('✅ I Agree').setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId(`pay_disagree_${paymentId}`).setLabel('❌ I Disagree').setStyle(ButtonStyle.Danger)
                );
                await target.send({
                    embeds: [new EmbedBuilder()
                        .setTitle('📝 Payment Agreement — Kavià Café')
                        .setColor(0x9B59B6)
                        .setDescription(`Please read and agree to the following terms before your payment of **${currencySymbol}${currentAmount} ${payment.currency === 'robux' ? 'Robux' : 'USD'}** is sent.`)
                        .addFields(
                            { name: '📋 Agreement Terms', value: require('./commands/payment').AGREEMENT_TEXT },
                            { name: '💰 Payment Amount', value: `${currencySymbol}${currentAmount} ${payment.currency === 'robux' ? 'Robux' : 'USD'}`, inline: true },
                            { name: '📝 For', value: payment.description, inline: true },
                            { name: '🆔 Your Discord ID', value: `\`${payment.targetId}\``, inline: true },
                            { name: '📛 Your Username', value: `${payment.targetTag}`, inline: true }
                        )
                        .setFooter({ text: `Ref: ${payment._id} • Your Discord account serves as your digital signature` })
                        .setTimestamp()
                    ],
                    components: [row]
                });
                await interaction.followUp({ content: `✅ Agreement sent to **${target.tag}**.`, flags: 64 });
            } catch {
                await interaction.followUp({ content: '❌ Could not send agreement — user may have DMs closed.', flags: 64 });
            }
            return;
        }

        if (interaction.customId.startsWith('pay_agree_')) {
            const paymentId = interaction.customId.replace('pay_agree_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            if (payment.targetId !== interaction.user.id) return interaction.reply({ content: '❌ This agreement is not for you.', flags: 64 });

            await Payment.findByIdAndUpdate(paymentId, {
                status: 'agreed',
                agreementSigned: true,
                agreementSignedAt: new Date(),
                $push: { history: { action: 'Agreement Signed', by: interaction.user.id, byTag: interaction.user.tag, at: new Date() } }
            });
            const updated = await Payment.findById(paymentId);

            await interaction.update({ components: [] });
            const robloxRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`pay_robloxmodal_${paymentId}`).setLabel('🎮 Enter Roblox Username').setStyle(ButtonStyle.Primary)
            );
            await interaction.user.send({
                embeds: [new EmbedBuilder()
                    .setTitle('✅ Agreement Signed!')
                    .setDescription('Thank you for signing the agreement! Your payment will be sent shortly.\n\nPlease also provide your **exact Roblox username** so we can send the payment to the correct account.')
                    .setColor(0x2ECC71)
                    .addFields({ name: '🆔 Reference', value: `\`${paymentId}\`` })
                    .setTimestamp()
                ],
                components: [robloxRow]
            }).catch(() => {});

            try {
                const { buildReceiptEmbed } = require('./commands/payment');
                const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null);
                if (logChannel?.isTextBased()) {
                    const row = new ActionRowBuilder().addComponents(
                        new ButtonBuilder().setCustomId(`pay_paid_${paymentId}`).setLabel('💸 Mark as Paid').setStyle(ButtonStyle.Success),
                        new ButtonBuilder().setCustomId(`pay_groupwait_${paymentId}`).setLabel('⏳ Not in Group Long Enough').setStyle(ButtonStyle.Secondary)
                    );
                    await logChannel.send({
                        embeds: [buildReceiptEmbed(updated, 'agreed')],
                        components: [row]
                    });
                }
            } catch (err) { console.error('Error posting agreement log:', err); }
            return;
        }

        if (interaction.customId.startsWith('pay_disagree_')) {
            const paymentId = interaction.customId.replace('pay_disagree_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            if (payment.targetId !== interaction.user.id) return interaction.reply({ content: '❌ This agreement is not for you.', flags: 64 });

            await Payment.findByIdAndUpdate(paymentId, {
                status: 'declined',
                $push: { history: { action: 'Agreement Refused', by: interaction.user.id, byTag: interaction.user.tag, at: new Date() } }
            });
            const updated = await Payment.findById(paymentId);
            await interaction.update({ components: [] });
            await interaction.user.send({
                embeds: [new EmbedBuilder()
                    .setTitle('❌ Agreement Declined')
                    .setDescription('You have declined the agreement. The payment has been cancelled. Please contact the team if you have questions.')
                    .setColor(0xE74C3C)
                    .setTimestamp()
                ]
            }).catch(() => {});

            try {
                const { buildReceiptEmbed } = require('./commands/payment');
                const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null);
                if (logChannel?.isTextBased()) await logChannel.send({ embeds: [buildReceiptEmbed(updated, 'declined')] });
            } catch {}
            return;
        }

        if (interaction.customId.startsWith('pay_paid_')) {
            const paymentId = interaction.customId.replace('pay_paid_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            if (payment.status !== 'agreed') return interaction.reply({ content: '❌ Agreement must be signed before marking as paid.', flags: 64 });

            await Payment.findByIdAndUpdate(paymentId, {
                status: 'paid',
                paid: true,
                paidAt: new Date(),
                paidBy: interaction.user.id,
                paidByTag: interaction.user.tag,
                $push: { history: { action: 'Marked as Paid', by: interaction.user.id, byTag: interaction.user.tag, at: new Date() } }
            });
            const updated = await Payment.findById(paymentId);
            await interaction.update({ components: [] });

            const currencySymbol = payment.currency === 'robux' ? 'R$' : '$';
            const finalAmount = payment.counterAmount || payment.amount;

            try {
                const target = await client.users.fetch(payment.targetId);
                await target.send({
                    embeds: [new EmbedBuilder()
                        .setTitle('💸 Payment Sent!')
                        .setDescription(`Your payment of **${currencySymbol}${finalAmount} ${payment.currency === 'robux' ? 'Robux' : 'USD'}** has been marked as sent by **${interaction.user.tag}**!\n\nThank you for your work with Kavià Café. We appreciate you! 🎉`)
                        .setColor(0x2ECC71)
                        .addFields(
                            { name: '💰 Amount', value: `${currencySymbol}${finalAmount}`, inline: true },
                            { name: '📝 For', value: payment.description, inline: true },
                            { name: '🆔 Reference', value: `\`${paymentId}\``, inline: false }
                        )
                        .setTimestamp()
                    ]
                });
            } catch {}

            try {
                const { buildReceiptEmbed } = require('./commands/payment');
                const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null);
                if (logChannel?.isTextBased()) await logChannel.send({ embeds: [buildReceiptEmbed(updated, 'paid')] });
            } catch {}
            return;
        }

     // ========== PAYMENT SYSTEM ==========
        if (interaction.customId.startsWith('pay_accept_')) {
            const paymentId = interaction.customId.replace('pay_accept_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            if (payment.targetId !== interaction.user.id) return interaction.reply({ content: '❌ This offer is not for you.', flags: 64 });
            if (payment.status !== 'pending' && payment.status !== 'countered') return interaction.reply({ content: '❌ This offer has already been responded to.', flags: 64 });
            await Payment.findByIdAndUpdate(paymentId, { status: 'accepted', $push: { history: { action: 'Accepted', by: interaction.user.id, byTag: interaction.user.tag, at: new Date() } } });
            const updated = await Payment.findById(paymentId);
            await interaction.update({ components: [] });
            await interaction.user.send({ embeds: [new EmbedBuilder().setTitle('✅ Offer Accepted!').setDescription('You have accepted the payment offer.\n\nBefore payment is sent, you will need to sign a brief usage agreement. Please wait for the agreement to be sent.').setColor(0x2ECC71).setTimestamp()] }).catch(() => {});
            try {
                const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null);
                if (logChannel?.isTextBased()) {
                    const { buildReceiptEmbed } = require('./commands/payment');
                    const row = new ActionRowBuilder().addComponents(
                        new ButtonBuilder().setCustomId('pay_sendagreement_' + paymentId).setLabel('📝 Send Agreement').setStyle(ButtonStyle.Primary),
                        new ButtonBuilder().setCustomId('pay_staffdecline_' + paymentId).setLabel('❌ Cancel Payment').setStyle(ButtonStyle.Danger)
                    );
                    await logChannel.send({ embeds: [buildReceiptEmbed(updated, 'accepted')], components: [row] });
                }
            } catch (err) { console.error('Error posting payment accept log:', err); }
            return;
        }

        if (interaction.customId.startsWith('pay_decline_')) {
            const paymentId = interaction.customId.replace('pay_decline_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            if (payment.targetId !== interaction.user.id) return interaction.reply({ content: '❌ This offer is not for you.', flags: 64 });
            if (payment.status !== 'pending' && payment.status !== 'countered') return interaction.reply({ content: '❌ This offer has already been responded to.', flags: 64 });
            await Payment.findByIdAndUpdate(paymentId, { status: 'declined', $push: { history: { action: 'Declined', by: interaction.user.id, byTag: interaction.user.tag, at: new Date() } } });
            const updated = await Payment.findById(paymentId);
            await interaction.update({ components: [] });
            await interaction.user.send({ embeds: [new EmbedBuilder().setTitle('❌ Offer Declined').setDescription('You have declined this payment offer. If this was a mistake, please contact the team directly.').setColor(0xE74C3C).setTimestamp()] }).catch(() => {});
            try { const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null); if (logChannel?.isTextBased()) { const { buildReceiptEmbed } = require('./commands/payment'); await logChannel.send({ embeds: [buildReceiptEmbed(updated, 'declined')] }); } } catch {}
            return;
        }

        if (interaction.customId.startsWith('pay_counter_')) {
            const paymentId = interaction.customId.replace('pay_counter_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            if (payment.targetId !== interaction.user.id) return interaction.reply({ content: '❌ This offer is not for you.', flags: 64 });
            if (payment.status !== 'pending' && payment.status !== 'countered') return interaction.reply({ content: '❌ This offer has already been responded to.', flags: 64 });
            const modal = new ModalBuilder().setCustomId('pay_countermodal_' + paymentId).setTitle('Request Different Amount');
            modal.addComponents(
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('counteramount').setLabel('Your requested amount').setStyle(TextInputStyle.Short).setPlaceholder('e.g. 500').setRequired(true)),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('counternote').setLabel('Reason (optional)').setStyle(TextInputStyle.Paragraph).setPlaceholder('Why are you requesting a different amount?').setRequired(false))
            );
            await interaction.showModal(modal);
            return;
        }

        if (interaction.customId.startsWith('pay_staffaccept_')) {
            const paymentId = interaction.customId.replace('pay_staffaccept_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            const hasPerms = await hasBotPermsRole(interaction.guildId || payment.serverId, interaction.user.id);
            if (!hasPerms) return interaction.reply({ content: '❌ You do not have permission.', flags: 64 });
            const newAmount = payment.counterAmount;
            await Payment.findByIdAndUpdate(paymentId, { amount: newAmount, counterAmount: null, status: 'countered', $push: { history: { action: 'Counter Accepted by Staff', by: interaction.user.id, byTag: interaction.user.tag, amount: newAmount, at: new Date() } } });
            const updated = await Payment.findById(paymentId);
            await interaction.update({ components: [] });
            try {
                const target = await client.users.fetch(payment.targetId);
                const cs = payment.currency === 'robux' ? 'R$' : '$';
                const row = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId('pay_accept_' + paymentId).setLabel('✅ Yes, I accept').setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId('pay_decline_' + paymentId).setLabel('❌ No, decline').setStyle(ButtonStyle.Danger),
                    new ButtonBuilder().setCustomId('pay_counter_' + paymentId).setLabel('🔄 Request Different Amount').setStyle(ButtonStyle.Secondary)
                );
                await target.send({ embeds: [new EmbedBuilder().setTitle('✅ Counter Offer Accepted!').setDescription('Your counter offer has been accepted!\n\nThe new payment amount is **' + cs + newAmount + ' ' + (payment.currency === 'robux' ? 'Robux' : 'USD') + '**.\n\nPlease confirm you accept this updated amount.').setColor(0x2ECC71).addFields({ name: '📝 Description', value: payment.description }).setTimestamp()], components: [row] });
            } catch {}
            try { const { buildReceiptEmbed } = require('./commands/payment'); const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null); if (logChannel?.isTextBased()) await logChannel.send({ embeds: [buildReceiptEmbed(updated, 'countered')] }); } catch {}
            return;
        }

        if (interaction.customId.startsWith('pay_staffdeclinecounter_')) {
            const paymentId = interaction.customId.replace('pay_staffdeclinecounter_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            await Payment.findByIdAndUpdate(paymentId, { status: 'declined', $push: { history: { action: 'Counter Declined by Staff', by: interaction.user.id, byTag: interaction.user.tag, at: new Date() } } });
            const updated = await Payment.findById(paymentId);
            await interaction.update({ components: [] });
            try { const target = await client.users.fetch(payment.targetId); await target.send({ embeds: [new EmbedBuilder().setTitle('❌ Counter Offer Declined').setDescription('Unfortunately your counter offer was not accepted. The payment offer has been cancelled.').setColor(0xE74C3C).setTimestamp()] }); } catch {}
            try { const { buildReceiptEmbed } = require('./commands/payment'); const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null); if (logChannel?.isTextBased()) await logChannel.send({ embeds: [buildReceiptEmbed(updated, 'declined')] }); } catch {}
            return;
        }

        if (interaction.customId.startsWith('pay_staffdecline_')) {
            const paymentId = interaction.customId.replace('pay_staffdecline_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            await Payment.findByIdAndUpdate(paymentId, { status: 'declined', $push: { history: { action: 'Cancelled by Staff', by: interaction.user.id, byTag: interaction.user.tag, at: new Date() } } });
            const updated = await Payment.findById(paymentId);
            await interaction.update({ components: [] });
            try { const target = await client.users.fetch(payment.targetId); await target.send({ embeds: [new EmbedBuilder().setTitle('❌ Payment Cancelled').setDescription('This payment offer has been cancelled by the team.').setColor(0xE74C3C).setTimestamp()] }); } catch {}
            try { const { buildReceiptEmbed } = require('./commands/payment'); const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null); if (logChannel?.isTextBased()) await logChannel.send({ embeds: [buildReceiptEmbed(updated, 'declined')] }); } catch {}
            return;
        }

        if (interaction.customId.startsWith('pay_sendagreement_')) {
            const paymentId = interaction.customId.replace('pay_sendagreement_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            await interaction.update({ components: [] });
            const cs = payment.currency === 'robux' ? 'R$' : '$';
            const currentAmount = payment.counterAmount || payment.amount;
            try {
                const target = await client.users.fetch(payment.targetId);
                const { AGREEMENT_TEXT } = require('./commands/payment');
                const row = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId('pay_agree_' + paymentId).setLabel('✅ I Agree').setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId('pay_disagree_' + paymentId).setLabel('❌ I Disagree').setStyle(ButtonStyle.Danger)
                );
                await target.send({ embeds: [new EmbedBuilder().setTitle('📝 Payment Agreement — Kavià Café').setColor(0x9B59B6).setDescription('Please read and agree to the following terms before your payment of **' + cs + currentAmount + ' ' + (payment.currency === 'robux' ? 'Robux' : 'USD') + '** is sent.').addFields({ name: '📋 Agreement Terms', value: AGREEMENT_TEXT }, { name: '💰 Payment Amount', value: cs + currentAmount + ' ' + (payment.currency === 'robux' ? 'Robux' : 'USD'), inline: true }, { name: '📝 For', value: payment.description, inline: true }, { name: '🆔 Your Discord ID', value: '`' + payment.targetId + '`', inline: true }, { name: '📛 Your Username', value: payment.targetTag, inline: true }).setFooter({ text: 'Ref: ' + payment._id + ' • Your Discord account serves as your digital signature' }).setTimestamp()], components: [row] });
                await interaction.followUp({ content: '✅ Agreement sent to **' + target.tag + '**.', flags: 64 });
            } catch { await interaction.followUp({ content: '❌ Could not send agreement — user may have DMs closed.', flags: 64 }); }
            return;
        }

        if (interaction.customId.startsWith('pay_agree_')) {
            const paymentId = interaction.customId.replace('pay_agree_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            if (payment.targetId !== interaction.user.id) return interaction.reply({ content: '❌ This agreement is not for you.', flags: 64 });
            await Payment.findByIdAndUpdate(paymentId, { status: 'agreed', agreementSigned: true, agreementSignedAt: new Date(), $push: { history: { action: 'Agreement Signed', by: interaction.user.id, byTag: interaction.user.tag, at: new Date() } } });
            const updated = await Payment.findById(paymentId);
            await interaction.update({ components: [] });
            await interaction.user.send({ embeds: [new EmbedBuilder().setTitle('✅ Agreement Signed!').setDescription('Thank you for signing the agreement! Your payment will be sent shortly.').setColor(0x2ECC71).addFields({ name: '🆔 Reference', value: '`' + paymentId + '`' }).setTimestamp()] }).catch(() => {});
            try {
                const { buildReceiptEmbed } = require('./commands/payment');
                const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null);
                if (logChannel?.isTextBased()) {
                    const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('pay_paid_' + paymentId).setLabel('💸 Mark as Paid').setStyle(ButtonStyle.Success));
                    await logChannel.send({ embeds: [buildReceiptEmbed(updated, 'agreed')], components: [row] });
                }
            } catch (err) { console.error('Error posting agreement log:', err); }
            return;
        }

        if (interaction.customId.startsWith('pay_disagree_')) {
            const paymentId = interaction.customId.replace('pay_disagree_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            if (payment.targetId !== interaction.user.id) return interaction.reply({ content: '❌ This agreement is not for you.', flags: 64 });
            await Payment.findByIdAndUpdate(paymentId, { status: 'declined', $push: { history: { action: 'Agreement Refused', by: interaction.user.id, byTag: interaction.user.tag, at: new Date() } } });
            const updated = await Payment.findById(paymentId);
            await interaction.update({ components: [] });
            await interaction.user.send({ embeds: [new EmbedBuilder().setTitle('❌ Agreement Declined').setDescription('You have declined the agreement. The payment has been cancelled.').setColor(0xE74C3C).setTimestamp()] }).catch(() => {});
            try { const { buildReceiptEmbed } = require('./commands/payment'); const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null); if (logChannel?.isTextBased()) await logChannel.send({ embeds: [buildReceiptEmbed(updated, 'declined')] }); } catch {}
            return;
        }

        if (interaction.customId.startsWith('pay_groupwait_')) {
            const paymentId = interaction.customId.replace('pay_groupwait_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            await Payment.findByIdAndUpdate(paymentId, {
                status: 'group_wait',
                $push: { history: { action: 'Group Wait Applied', by: interaction.user.id, byTag: interaction.user.tag, at: new Date() } }
            });
            await interaction.update({ components: [] });
            const cs = payment.currency === 'robux' ? 'R$' : '$';
            const finalAmount = payment.counterAmount || payment.amount;
            try {
                const target = await client.users.fetch(payment.targetId);
                await target.send({
                    embeds: [new EmbedBuilder()
                        .setTitle('⏳ Payment On Hold — Group Membership')
                        .setDescription(`Hello!\n\nThank you for your work with **Kavià Café**! Unfortunately, due to Roblox's rules, you must be a member of the Kavià Café Roblox group for at least **14 days** before we are able to send your payment.\n\nYour payment of **${cs}${finalAmount} ${payment.currency === 'robux' ? 'Robux' : 'USD'}** is confirmed and will be sent automatically once the 14-day period has passed.\n\nWe appreciate your patience! 🎉`)
                        .setColor(0xF39C12)
                        .addFields(
                            { name: '💰 Amount', value: `${cs}${finalAmount}`, inline: true },
                            { name: '📝 For', value: payment.description, inline: true },
                            { name: '⏳ Wait Period', value: '14 days from today', inline: true }
                        )
                        .setTimestamp()
                    ]
                });
            } catch {}
            // Schedule reminder in log channel in 15 days
            const fireAt = Date.now() + 15 * 24 * 60 * 60 * 1000;
            setTimeout(async () => {
                try {
                    const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null);
                    if (logChannel?.isTextBased()) {
                        const updated = await Payment.findById(paymentId);
                        const row = new ActionRowBuilder().addComponents(
                            new ButtonBuilder().setCustomId(`pay_paid_${paymentId}`).setLabel('💸 Mark as Paid').setStyle(ButtonStyle.Success)
                        );
                        await logChannel.send({
                            content: `⏰ **14-day group wait is up!** Time to pay <@${payment.targetId}> their **${cs}${finalAmount}** for *${payment.description}*.`,
                            embeds: [buildReceiptEmbed(updated, 'group_wait')],
                            components: [row]
                        });
                    }
                } catch (err) { console.error('Error sending group wait reminder:', err); }
            }, fireAt - Date.now());
            try {
                const { buildReceiptEmbed } = require('./commands/payment');
                const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null);
                if (logChannel?.isTextBased()) {
                    await logChannel.send({ embeds: [buildReceiptEmbed(await Payment.findById(paymentId), 'group_wait')] });
                }
            } catch {}
            return;
        }

        if (interaction.customId.startsWith('pay_robloxmodal_')) {
            const paymentId = interaction.customId.replace('pay_robloxmodal_', '');
            const modal = new ModalBuilder().setCustomId(`pay_robloxusername_${paymentId}`).setTitle('Your Roblox Username');
            modal.addComponents(new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('robloxusername')
                    .setLabel('Enter your exact Roblox username')
                    .setStyle(TextInputStyle.Short)
                    .setPlaceholder('e.g. Kaviacafe123')
                    .setRequired(true)
            ));
            await interaction.showModal(modal);
            return;
        }

       
        
     
        
        if (interaction.customId.startsWith('pay_paid_')) {
            const paymentId = interaction.customId.replace('pay_paid_', '');
            const payment = await Payment.findById(paymentId).catch(() => null);
            if (!payment) return interaction.reply({ content: '❌ Payment not found.', flags: 64 });
            if (payment.status !== 'agreed') return interaction.reply({ content: '❌ Agreement must be signed before marking as paid.', flags: 64 });
            await Payment.findByIdAndUpdate(paymentId, { status: 'paid', paid: true, paidAt: new Date(), paidBy: interaction.user.id, paidByTag: interaction.user.tag, $push: { history: { action: 'Marked as Paid', by: interaction.user.id, byTag: interaction.user.tag, at: new Date() } } });
            const updated = await Payment.findById(paymentId);
            await interaction.update({ components: [] });
            const cs = payment.currency === 'robux' ? 'R$' : '$';
            const finalAmount = payment.counterAmount || payment.amount;
            try { const target = await client.users.fetch(payment.targetId); await target.send({ embeds: [new EmbedBuilder().setTitle('💸 Payment Sent!').setDescription('Your payment of **' + cs + finalAmount + ' ' + (payment.currency === 'robux' ? 'Robux' : 'USD') + '** has been marked as sent by **' + interaction.user.tag + '**!\n\nThank you for your work with Kavià Café. We appreciate you! 🎉').setColor(0x2ECC71).addFields({ name: '💰 Amount', value: cs + finalAmount, inline: true }, { name: '📝 For', value: payment.description, inline: true }, { name: '🆔 Reference', value: '`' + paymentId + '`' }).setTimestamp()] }); } catch {}
            try { const { buildReceiptEmbed } = require('./commands/payment'); const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null); if (logChannel?.isTextBased()) await logChannel.send({ embeds: [buildReceiptEmbed(updated, 'paid')] }); } catch {}
            return;
        }

        if (interaction.customId.startsWith('loa_extend_')) {
            const loaId = interaction.customId.replace('loa_extend_', '');
            const loa = await LOA.findById(loaId);
            if (!loa || interaction.user.id !== loa.userId) return interaction.reply({ content: '❌ This is not your LOA.', flags: 64 });
            const modal = new ModalBuilder().setCustomId(`loa_extendmodal_${loaId}`).setTitle('Request LOA Extension');
            modal.addComponents(
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('extendtime').setLabel('How much more time do you need?').setStyle(TextInputStyle.Short).setPlaceholder('e.g. 1 week, 2 weeks, 1 month').setRequired(true)),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('newreturndate').setLabel('New return date (DD/MM/YY)').setStyle(TextInputStyle.Short).setPlaceholder('e.g. 25/04/26').setRequired(true))
            );
            await interaction.showModal(modal);
            return;
        }

        // ========== APPLICATION DM — scale / choice button answers ==========
        if (interaction.customId.startsWith('app_dmscale_') || interaction.customId.startsWith('app_dmchoice_')) {
            const { pendingDMs, parseQuestion } = require('./commands/application');
            const appSession = pendingDMs.get(interaction.user.id);
            if (!appSession) return interaction.reply({ content: '❌ No active application session.', flags: 64 });

            // Derive the answer label
            let answerLabel;
            if (interaction.customId.startsWith('app_dmscale_')) {
                answerLabel = interaction.customId.split('_').pop(); // the number
            } else {
                // app_dmchoice_<userId>_<index>
                const idx = parseInt(interaction.customId.split('_').pop());
                const currentQ = parseQuestion(appSession.questions[appSession.questionIndex]);
                answerLabel = currentQ.choices[idx] ?? `Option ${idx + 1}`;
            }

            // Disable the buttons on the answered message
            await interaction.update({ components: [] });

            appSession.answers.push(answerLabel);
            const nextIndex = appSession.questionIndex + 1;

            if (nextIndex < appSession.questions.length) {
                appSession.questionIndex = nextIndex;
                appSession.askedAt = Date.now();
                pendingDMs.set(interaction.user.id, appSession);
                await saveAppDMSession(interaction.user.id, appSession);
                const nextQ = parseQuestion(appSession.questions[nextIndex]);
                let components = [];
                if (nextQ.type === 'scale') {
                    components = [
                        new ActionRowBuilder().addComponents(...[1,2,3,4,5].map(n => new ButtonBuilder().setCustomId(`app_dmscale_${interaction.user.id}_${n}`).setLabel(`${n}`).setStyle(ButtonStyle.Secondary))),
                        new ActionRowBuilder().addComponents(...[6,7,8,9,10].map(n => new ButtonBuilder().setCustomId(`app_dmscale_${interaction.user.id}_${n}`).setLabel(`${n}`).setStyle(ButtonStyle.Secondary)))
                    ];
                } else if (nextQ.type === 'choice') {
                    components = [new ActionRowBuilder().addComponents(
                        ...nextQ.choices.map((c, i) => new ButtonBuilder().setCustomId(`app_dmchoice_${interaction.user.id}_${i}`).setLabel(c).setStyle(ButtonStyle.Primary))
                    )];
                }
                const nextMinW2 = (appSession.minWords || [])[nextIndex] || 0;
                const nextHint2 = (appSession.hints   || [])[nextIndex] || null;
                let nextDesc2 = `**Question ${nextIndex + 1} of ${appSession.questions.length}:**\n${nextQ.display}`;
                if (nextHint2) nextDesc2 += `\n\n💡 *${nextHint2}*`;
                if (nextMinW2) nextDesc2 += `\n\n📏 *Minimum ${nextMinW2} word${nextMinW2 !== 1 ? 's' : ''} required.*`;
                const embed = new EmbedBuilder()
                    .setTitle(`📝 ${appSession.formName}${appSession.isResubmit ? ' (Resubmission)' : ''}`)
                    .setColor(appSession.isResubmit ? 0xe67e22 : 0x5865f2)
                    .setDescription(nextDesc2)
                    .setFooter({ text: nextQ.type === 'text' ? 'Type your answer below. Type "cancel" to cancel.' : 'Click a button to answer. Type "cancel" to cancel.' });
                await interaction.followUp({ embeds: [embed], components });
            } else {
                // All questions answered — confirm their Roblox account (if needed), then show review
                if (await appRobloxStep(interaction.user.id, appSession, p => interaction.followUp(p))) return;
                appSession.state = 'review';
                pendingDMs.set(interaction.user.id, appSession);
                await saveAppDMSession(interaction.user.id, appSession);
                await sendAppReview(interaction.user.id, appSession, p => interaction.followUp(p));
            }
            return;
        }

        // ========== APPLICATION BUTTONS ==========
        if (interaction.customId.startsWith('app_apply_')) {
            // Defer immediately — DB queries below would exceed the 3-second window
            await interaction.deferReply({ flags: 64 });

            const formId = interaction.customId.replace('app_apply_', '');
            const { AppForm, AppSubmission } = require('./db');
            const form = await AppForm.findById(formId).catch(() => null);
            if (!form) return interaction.editReply({ content: '❌ This application form no longer exists.' });
            if (!form.open) return interaction.editReply({ content: '❌ Applications are currently closed.' });

            const existing = await AppSubmission.findOne({ formId, userId: interaction.user.id, status: 'pending' });
            if (existing) return interaction.editReply({ content: '⏳ You already have a pending application for this form.' });

            const { pendingDMs } = require('./commands/application');
            const isResubmit = !!(await AppSubmission.findOne({ formId, userId: interaction.user.id, status: 'declined' }));

            try {
                const dm = await interaction.user.createDM();

                // Show intro/description first — let them decide to start or back out
                const introEmbed = new EmbedBuilder()
                    .setTitle(`📝 ${form.name}${isResubmit ? ' (Resubmission)' : ''}`)
                    .setColor(isResubmit ? 0xe67e22 : 0x5865f2)
                    .setDescription(
                        (isResubmit ? '> ⚠️ **This is a resubmission.** Please ensure your answers address any previous feedback.\n\n' : '') +
                        (form.description ? form.description + '\n\n' : '') +
                        `This application has **${form.questions.length} question${form.questions.length !== 1 ? 's' : ''}**.\n\nWhen you're ready, click **Start Application** below.`
                    )
                    .setFooter({ text: 'You can cancel at any time by clicking Never Mind.' });

                const introRow = new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId(`app_dmstart_${interaction.user.id}_${formId}`)
                        .setLabel('▶️ Start Application')
                        .setStyle(ButtonStyle.Success),
                    new ButtonBuilder()
                        .setCustomId(`app_dmnvm_${interaction.user.id}`)
                        .setLabel('✖️ Never Mind')
                        .setStyle(ButtonStyle.Secondary)
                );

                await dm.send({ embeds: [introEmbed], components: [introRow] });

                // Store session in "intro" state — no questions started yet
                // Normalize questions to strings for parseQuestion compatibility
                const normalizeToString = (q) => {
                    if (typeof q === 'string') return q;
                    if (q.type === 'scale')  return `[SCALE] ${q.text}`;
                    if (q.type === 'choice') return `[CHOICE: ${(q.choices || []).join('|')}] ${q.text}`;
                    return q.text || String(q);
                };
                const newAppSession = {
                    formId,
                    formName: form.name,
                    answers: [],
                    questionIndex: 0,
                    isResubmit,
                    questions: (form.questions || []).map(normalizeToString),
                    minWords: (form.questions || []).map(q => (typeof q === 'object' && q.minWords) ? q.minWords : 0),
                    hints:    (form.questions || []).map(q => (typeof q === 'object' && q.hint)     ? q.hint     : null),
                    state: 'intro'   // 'intro' | 'active' | 'review'
                };
                pendingDMs.set(interaction.user.id, newAppSession);
                await saveAppDMSession(interaction.user.id, newAppSession);

                return interaction.editReply({ content: '📬 Check your DMs! I\'ve sent you the application details.' });
            } catch (err) {
                if (err.code === 40060) return;
                console.error('[app_apply DM error]', err);
                return interaction.editReply({ content: '❌ I couldn\'t DM you. Please enable DMs from server members and try again.' }).catch(() => {});
            }
        }

        // ===== APPLICATION DM — Start button =====
        if (interaction.customId.startsWith('app_dmstart_')) {
            const { pendingDMs, parseQuestion } = require('./commands/application');
            const appSession = pendingDMs.get(interaction.user.id);
            if (!appSession) return interaction.update({ content: '❌ Session expired. Please click Apply Now again.', components: [], embeds: [] });

            appSession.state = 'active';
            appSession.answers = [];
            appSession.questionIndex = 0;
            appSession.timings = [];
            appSession.askedAt = Date.now();
            pendingDMs.set(interaction.user.id, appSession);
            await saveAppDMSession(interaction.user.id, appSession);

            const q0 = parseQuestion(appSession.questions[0]);
            let components = [];
            if (q0.type === 'scale') {
                components = [
                    new ActionRowBuilder().addComponents(...[1,2,3,4,5].map(n => new ButtonBuilder().setCustomId(`app_dmscale_${interaction.user.id}_${n}`).setLabel(`${n}`).setStyle(ButtonStyle.Secondary))),
                    new ActionRowBuilder().addComponents(...[6,7,8,9,10].map(n => new ButtonBuilder().setCustomId(`app_dmscale_${interaction.user.id}_${n}`).setLabel(`${n}`).setStyle(ButtonStyle.Secondary)))
                ];
            } else if (q0.type === 'choice') {
                components = [new ActionRowBuilder().addComponents(
                    ...q0.choices.map((c, i) => new ButtonBuilder().setCustomId(`app_dmchoice_${interaction.user.id}_${i}`).setLabel(c).setStyle(ButtonStyle.Primary))
                )];
            }
            const minW0  = (appSession.minWords || [])[0] || 0;
            const hint0  = (appSession.hints   || [])[0] || null;
            let desc0 = `**Question 1 of ${appSession.questions.length}:**\n${q0.display}`;
            if (hint0)  desc0 += `\n\n💡 *${hint0}*`;
            if (minW0)  desc0 += `\n\n📏 *Minimum ${minW0} word${minW0 !== 1 ? 's' : ''} required.*`;
            const qEmbed = new EmbedBuilder()
                .setTitle(`📝 ${appSession.formName}${appSession.isResubmit ? ' (Resubmission)' : ''}`)
                .setColor(appSession.isResubmit ? 0xe67e22 : 0x5865f2)
                .setDescription(desc0)
                .setFooter({ text: q0.type === 'text' ? 'Type your answer below. Type "cancel" to cancel.' : 'Click a button to answer. Type "cancel" to cancel.' });

            await interaction.update({ components: [] }); // disable Start/Never Mind buttons
            await interaction.followUp({ embeds: [qEmbed], components });
            return;
        }

        // ===== APPLICATION DM — "That's me" (use their /linkroblox account) =====
        if (interaction.customId.startsWith('app_dmrbxuse_')) {
            const { pendingDMs } = require('./commands/application');
            const appSession = pendingDMs.get(interaction.user.id);
            if (!appSession || appSession.state !== 'roblox') return interaction.reply({ content: '❌ This button has expired.', flags: 64 });
            await interaction.update({ components: [] });
            const link = await RobloxLink.findOne({ discordId: interaction.user.id }).catch(() => null);
            const rbx = link ? await robloxCheck(`roblox.com/users/${link.robloxUserId}`) : null;
            if (!rbx) { await interaction.followUp({ content: '❌ I couldn\'t load that account. Please type your Roblox username instead.' }); return; }
            await finishAppRobloxStep(interaction.user.id, appSession, { ...rbx, source: 'linked' }, p => interaction.followUp(p));
            return;
        }

        // ===== APPLICATION DM — Never Mind (intro stage or review stage) =====
        if (interaction.customId.startsWith('app_dmnvm_')) {
            const { pendingDMs } = require('./commands/application');
            pendingDMs.delete(interaction.user.id);
            await clearAppDMSession(interaction.user.id);
            return interaction.update({ content: '❌ Application cancelled. You can always apply again later!', components: [], embeds: [] });
        }

        // ===== APPLICATION DM — Submit (review stage) =====
        if (interaction.customId.startsWith('app_dmsubmit_')) {
            const { pendingDMs, parseQuestion } = require('./commands/application');
            const appSession = pendingDMs.get(interaction.user.id);
            if (!appSession) return interaction.update({ content: '❌ Session expired.', components: [], embeds: [] });

            pendingDMs.delete(interaction.user.id);
            await clearAppDMSession(interaction.user.id);
            await interaction.update({ components: [] }); // disable the review buttons

            // ── Helper: truncate a value to Discord's 1024-char field limit ──
            const truncField = (v, max = 1024) => v && v.length > max ? v.slice(0, max - 3) + '...' : (v || '*No answer*');

            let submission = null;
            try {
                const { AppForm, AppSubmission } = require('./db');
                const form = await AppForm.findById(appSession.formId);
                if (!form) { await interaction.followUp('❌ The application form no longer exists.'); return; }

                // Re-check the group in case they joined after the review
                let rbx = appSession.roblox || null;
                if (rbx?.id && rbx.inGroup !== true) {
                    const g = await checkKaviaGroup(rbx.id);
                    if (g) rbx = { ...rbx, inGroup: g.inGroup, rank: g.rank || null, checkFailed: false };
                }

                // ── STEP 1: Save to DB immediately ──────────────────────────────
                const appNumber = (await AppSubmission.countDocuments({ formId: appSession.formId }).catch(() => 0)) + 1;
                submission = await AppSubmission.create({
                    number: appNumber,
                    roblox: rbx,
                    formId: appSession.formId,
                    formName: appSession.formName,
                    userId: interaction.user.id,
                    userTag: interaction.user.tag,
                    answers: appSession.answers,
                    answerTimes: (appSession.timings || []).map(t => t || 0),
                    status: 'pending',
                    isResubmit: appSession.isResubmit,
                    submittedAt: new Date()
                });
                // 🤖 AI check (free, runs here) — saved so the log post and the website can show it
                try {
                    submission.aiCheck = await aiCheckSubmission(submission);
                    await AppSubmission.updateOne({ _id: submission._id }, { aiCheck: submission.aiCheck });
                } catch (err) { console.error('[app submit] AI check failed:', err.message); }

                // ── STEP 2: Confirm to the applicant right away ──────────────────
                const notInGroup = rbx && rbx.inGroup === false;
                await interaction.followUp({ embeds: [new EmbedBuilder()
                    .setTitle('✅ Application Submitted!')
                    .setDescription(`Your application for **${form.name}** has been submitted. You'll be notified when it's been reviewed.` +
                        (notInGroup ? `\n\n⚠️ **You're not in the Kavià Café Roblox group yet.** Please join it with the button below — you need to be in the group to be accepted.` : ''))
                    .setColor(0x57f287).setTimestamp()],
                    components: [new ActionRowBuilder().addComponents(
                        require('./commands/appbuilder').myApplicationsButton(),
                        ...(notInGroup ? [joinGroupButton()] : []))] });

                // ── STEP 2b: Post the Pending message in their ticket (if they have one) ──
                try {
                    const { appResult } = require('./commands/appbuilder');
                    const tpl = appResult.getResultTemplate(form, 'pending');
                    await appResult.deliverAppResult(client, {
                        type: 'pending', form, userId: interaction.user.id, text: tpl.text, links: tpl.links, sub: submission,
                        vars: { userId: interaction.user.id, username: interaction.user.username, form: form.name, groupName: appResult.getGroupName(form, appSession.answers) },
                        dmFallback: false, // they already got the DM confirmation above
                    });
                } catch (err) { console.error('[app submit] pending message failed:', err.message); }

                // ── STEP 2c: Already have a ticket open? Ask if it's about THIS application ──
                try {
                    const open = await Ticket.find({ userId: interaction.user.id, status: { $in: ['open', 'claimed'] } }).sort({ createdAt: -1 }).limit(3);
                    const chans = [];
                    for (const t of open) { const c = await client.channels.fetch(t.channelId).catch(() => null); if (c) chans.push(c); }
                    if (chans.length) await interaction.followUp(appLinkQuestion(submission, chans, { fromDM: true }));
                } catch (err) { console.error('[app submit] ticket link question failed:', err.message); }

                // ── STEP 3: Post to log channel (in its own try so it never kills the submission) ──
                try {
                    const logChannel = await client.channels.fetch(form.logChannelId).catch(() => null);
                    if (logChannel) {
                        // For alliance forms: check if they already have an open PR ticket
                        const isAllianceForm = /alliance/i.test(form.name);
                        const existingPRTicket = isAllianceForm
                            ? await Ticket.findOne({ userId: interaction.user.id, category: 'Public Relations', status: { $in: ['open', 'claimed'] } }).catch(() => null)
                            : null;

                        // Build answer fields — truncate each to 1024 chars (Discord field limit)
                        const answerFields = form.questions.map((q, i) => {
                            const qText    = typeof q === 'string' ? q : (q.text || String(q));
                            const minW     = typeof q === 'object' && q.minWords ? q.minWords : 0;
                            const hint     = typeof q === 'object' && q.hint     ? q.hint     : null;
                            const tags     = [];
                            if (minW) tags.push(`📏 min ${minW}w`);
                            if (hint) tags.push(`💡 ${hint}`);
                            const tagStr   = tags.length ? ` *(${tags.join(' · ')})*` : '';
                            const label    = `Q${i + 1}: ${qText.length > 60 ? qText.slice(0, 57) + '...' : qText}`;
                            return {
                                name:  (label + tagStr).slice(0, 256),
                                value: truncField(appSession.answers[i])
                            };
                        });

                        // Split into multiple embeds if needed (Discord embed total limit = 6000 chars)
                        // First embed: header info + as many answer fields as fit
                        const headerFields = [
                            { name: '👤 Applicant', value: `<@${interaction.user.id}> (${interaction.user.tag})`, inline: true },
                            { name: '🆔 User ID', value: interaction.user.id, inline: true },
                            { name: '📅 Submitted', value: `<t:${Math.floor(Date.now() / 1000)}:f>`, inline: true },
                            ...(rbx ? [{ name: '🎮 Roblox', value: robloxStaffLine(rbx), inline: false }] : []),
                            ...(submission.aiCheck ? [{ name: '🤖 AI check', value: aiCheckLine(submission.aiCheck), inline: false }] : []),
                            ...(existingPRTicket ? [{ name: '📂 Open PR Ticket', value: `<#${existingPRTicket.channelId}> (Case #${existingPRTicket.caseId})`, inline: false }] : [])
                        ];

                        // Chunk answer fields into embeds (~5000 char budget per embed after header)
                        const embeds = [];
                        let currentFields = [...headerFields];
                        let currentCharCount = headerFields.reduce((a, f) => a + f.name.length + f.value.length, 0);
                        const EMBED_LIMIT = 5800;

                        for (const field of answerFields) {
                            const fieldSize = field.name.length + field.value.length;
                            if (currentCharCount + fieldSize > EMBED_LIMIT || currentFields.length >= 25) {
                                // Push current embed, start a new one
                                embeds.push(new EmbedBuilder()
                                    .setTitle(embeds.length === 0 ? `📋 #${appNumber} · ${form.name}${appSession.isResubmit ? ' (Resubmission ⚠️)' : ''}` : `📋 #${appNumber} · continued`)
                                    .setColor(appSession.isResubmit ? 0xe67e22 : 0x5865f2)
                                    .setThumbnail(embeds.length === 0 ? interaction.user.displayAvatarURL({ dynamic: true }) : null)
                                    .addFields(...currentFields)
                                    .setTimestamp()
                                );
                                currentFields = [field];
                                currentCharCount = fieldSize;
                            } else {
                                currentFields.push(field);
                                currentCharCount += fieldSize;
                            }
                        }
                        // Push remaining fields
                        if (currentFields.length > 0) {
                            embeds.push(new EmbedBuilder()
                                .setTitle(embeds.length === 0 ? `📋 #${appNumber} · ${form.name}${appSession.isResubmit ? ' (Resubmission ⚠️)' : ''}` : `📋 #${appNumber} · continued`)
                                .setColor(appSession.isResubmit ? 0xe67e22 : 0x5865f2)
                                .setThumbnail(embeds.length === 0 ? interaction.user.displayAvatarURL({ dynamic: true }) : null)
                                .addFields(...currentFields)
                                .setFooter({ text: `Submission ID: ${submission._id}` })
                                .setTimestamp()
                            );
                        }

                        // Buttons only on the last embed
                        const logButtons = [
                            new ButtonBuilder().setCustomId(`app_pass_${submission._id}`).setLabel('✅ Pass').setStyle(ButtonStyle.Success),
                            ...(!existingPRTicket ? [new ButtonBuilder().setCustomId(`app_ticket_${submission._id}`).setLabel('🎫 Send to Ticket').setStyle(ButtonStyle.Primary)] : []),
                            new ButtonBuilder().setCustomId(`app_decline_${submission._id}`).setLabel('❌ Decline').setStyle(ButtonStyle.Danger)
                        ];
                        const logRow = new ActionRowBuilder().addComponents(logButtons);
                        const reviewRow = appReviewRow(submission);
                        const likelyRow = appLikelyRow(submission);

                        // Send all embeds; ping on the first, buttons on the last
                        const notifyRoleId = form.notifyRoleId || '1480839573390233702';
                        let logMsg;
                        const logMessageIds = [];
                        for (let ei = 0; ei < embeds.length; ei++) {
                            const isLast = ei === embeds.length - 1;
                            logMsg = await logChannel.send({
                                content: ei === 0 ? `<@&${notifyRoleId}> — new application from <@${interaction.user.id}>` : undefined,
                                embeds: [embeds[ei]], components: isLast ? [logRow, reviewRow, likelyRow] : []
                            });
                            logMessageIds.push(logMsg.id);
                        }
                        await AppSubmission.findByIdAndUpdate(submission._id, { logMessageId: logMsg.id, logMessageIds, logChannelId: form.logChannelId });

                        // Keep the "still waiting" list at the bottom of the channel
                        await refreshAppQueue(client, form.logChannelId, { moveToBottom: true });

                    }
                } catch (logErr) {
                    // Log channel post failed — submission is already saved, so the applicant is fine.
                    // Alert in console so the issue can be investigated without losing the submission.
                    console.error('[app_dmsubmit] ⚠️ Submission saved but failed to post log embed. Submission ID:', submission?._id, logErr);
                }
            } catch (err) {
                console.error('[app_dmsubmit error]', err);
                // Only show failure to applicant if the DB save itself failed
                if (!submission) {
                    await interaction.followUp('❌ Failed to submit your application. Please try again.').catch(() => {});
                }
            }
            return;
        }

        // ===== APPLICATION DM — Restart (review stage → back to Q1) =====
        if (interaction.customId.startsWith('app_dmrestart_')) {
            const { pendingDMs, parseQuestion } = require('./commands/application');
            const appSession = pendingDMs.get(interaction.user.id);
            if (!appSession) return interaction.update({ content: '❌ Session expired. Please click Apply Now again.', components: [], embeds: [] });

            appSession.answers = [];
            appSession.questionIndex = 0;
            appSession.state = 'active';
            appSession.roblox = null;
            appSession.timings = [];
            appSession.askedAt = Date.now();
            pendingDMs.set(interaction.user.id, appSession);
            await saveAppDMSession(interaction.user.id, appSession);

            const q0 = parseQuestion(appSession.questions[0]);
            let components = [];
            if (q0.type === 'scale') {
                components = [
                    new ActionRowBuilder().addComponents(...[1,2,3,4,5].map(n => new ButtonBuilder().setCustomId(`app_dmscale_${interaction.user.id}_${n}`).setLabel(`${n}`).setStyle(ButtonStyle.Secondary))),
                    new ActionRowBuilder().addComponents(...[6,7,8,9,10].map(n => new ButtonBuilder().setCustomId(`app_dmscale_${interaction.user.id}_${n}`).setLabel(`${n}`).setStyle(ButtonStyle.Secondary)))
                ];
            } else if (q0.type === 'choice') {
                components = [new ActionRowBuilder().addComponents(
                    ...q0.choices.map((c, i) => new ButtonBuilder().setCustomId(`app_dmchoice_${interaction.user.id}_${i}`).setLabel(c).setStyle(ButtonStyle.Primary))
                )];
            }
            const qEmbed = new EmbedBuilder()
                .setTitle(`📝 ${appSession.formName}${appSession.isResubmit ? ' (Resubmission)' : ''}`)
                .setColor(appSession.isResubmit ? 0xe67e22 : 0x5865f2)
                .setDescription(`🔄 Restarted!\n\n**Question 1 of ${appSession.questions.length}:**\n${q0.display}`)
                .setFooter({ text: q0.type === 'text' ? 'Type your answer below. Type "cancel" to cancel.' : 'Click a button to answer. Type "cancel" to cancel.' });

            await interaction.update({ components: [] });
            await interaction.followUp({ embeds: [qEmbed], components });
            return;
        }

        // ── Discipline: 🛑 Strike them · ✅ I acknowledge · 📝 Appeal · appeal Accept/Deny ──
        if (interaction.customId.startsWith('disc_')) { await require('./commands/strike').handleInteraction(interaction); return; }

        // ── Link an application to a ticket (asked in DMs at submit, or in a new ticket) ──
        if (interaction.customId.startsWith('applink_')) {
            const [, subId, chId] = interaction.customId.split('_');
            const { AppSubmission, AppForm } = require('./db');
            if (subId === 'none') {
                if (interaction.guild && interaction.message.mentions?.users?.size && !interaction.message.mentions.users.has(interaction.user.id) && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages))
                    return interaction.reply({ content: '❌ Only the applicant (or staff) can answer this.', flags: 64 });
                return interaction.update({ content: null, embeds: [new EmbedBuilder().setColor(0x95a5a6).setDescription('👍 Got it — this ticket isn\'t about an application.')], components: [] });
            }
            const sub = await AppSubmission.findById(subId);
            if (!sub) return interaction.reply({ content: '❌ Application not found.', flags: 64 });
            if (interaction.user.id !== sub.userId && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages))
                return interaction.reply({ content: '❌ Only the applicant (or staff) can answer this.', flags: 64 });
            const label = `**${sub.formName}**${sub.number ? ` (#${sub.number})` : ''}`;
            if (chId === 'none') {
                return interaction.update({ embeds: [new EmbedBuilder().setColor(0x95a5a6).setDescription(`👍 Got it — your ticket isn't about ${label}. Updates for it will come to your DMs.`)], components: [] });
            }
            await AppSubmission.findByIdAndUpdate(subId, { ticketChannelId: chId });
            await interaction.update({ embeds: [new EmbedBuilder().setColor(0x57f287).setDescription(`✅ Linked! Updates about your ${label} application will be posted in <#${chId}>.`)], components: [] });
            // Post the form's Pending message in the ticket so staff can see what it's about
            try {
                const ticketCh = await client.channels.fetch(chId).catch(() => null);
                const form = await AppForm.findById(sub.formId).catch(() => null);
                if (ticketCh?.isTextBased()) {
                    const mid = sub.logMessageIds?.[sub.logMessageIds.length - 1] || sub.logMessageId;
                    const logCh = mid && sub.logChannelId ? await client.channels.fetch(sub.logChannelId).catch(() => null) : null;
                    await ticketCh.send({ embeds: [new EmbedBuilder().setColor(0x5865f2)
                        .setDescription(`📋 This ticket is linked to <@${sub.userId}>'s ${label} application.` +
                            (logCh ? `\nStaff: [view the application](https://discord.com/channels/${logCh.guildId}/${sub.logChannelId}/${mid})` : ''))] }).catch(() => {});
                    if (form && sub.status === 'pending') {
                        const { appResult } = require('./commands/appbuilder');
                        const tpl = appResult.getResultTemplate(form, 'pending');
                        await appResult.deliverAppResult(client, { type: 'pending', form, userId: sub.userId, text: tpl.text, links: tpl.links, sub: { ...sub.toObject(), ticketChannelId: chId }, dmFallback: false,
                            vars: { userId: sub.userId, username: sub.userTag, form: sub.formName, groupName: appResult.getGroupName(form, sub.answers) } });
                    }
                }
            } catch (err) { console.error('[applink] ticket note failed:', err.message); }
            return;
        }

        // ── 📋 My Applications (board + submitted DM) ──
        if (interaction.customId === 'app_mystatus') {
            await interaction.deferReply({ flags: 64 });
            await interaction.editReply({ embeds: [await buildMyApplications(interaction.user.id)] });
            return;
        }

        // ── ⭐ Likely hire / 🚫 Likely deny — set (asks for a reason) or press again to clear ──
        if (interaction.customId.startsWith('app_likely_') || interaction.customId.startsWith('app_likelydeny_')) {
            const deny = interaction.customId.startsWith('app_likelydeny_');
            const subId = interaction.customId.replace(deny ? 'app_likelydeny_' : 'app_likely_', '');
            const { AppSubmission } = require('./db');
            const sub = await AppSubmission.findById(subId).catch(() => null);
            if (!sub) return interaction.reply({ content: '❌ Submission not found.', flags: 64 });
            if (!['pending', 'ticket_sent', 'ticket_opened'].includes(sub.status)) return interaction.reply({ content: `❌ This application was already **${sub.status}**.`, flags: 64 });
            if (deny ? sub.denyBy : sub.likelyBy) {           // already marked → clear it
                if (deny) { sub.denyBy = sub.denyByTag = sub.denyAt = sub.denyReason = null; }
                else { sub.likelyBy = sub.likelyByTag = sub.likelyAt = sub.likelyReason = null; }
                await sub.save();
                await interaction.update(leanPayload(interaction.message, sub));
                refreshAppQueue(client, sub.logChannelId);
                return;
            }
            const modal = new ModalBuilder().setCustomId(`app_leanmodal_${deny ? 'deny' : 'hire'}_${subId}`)
                .setTitle(deny ? '🚫 Likely deny' : '⭐ Likely hire')
                .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason')
                    .setLabel(deny ? 'Why are they a likely deny?' : 'Why are they a likely hire? (optional)')
                    .setPlaceholder(deny ? 'e.g. Answers too short, used AI, not active enough' : 'e.g. Great answers, very active, good experience')
                    .setStyle(TextInputStyle.Paragraph).setMaxLength(400).setMinLength(deny ? 3 : 0).setRequired(deny)));
            return interaction.showModal(modal);
        }

        // ── 👀 I'm reviewing / 👍 / 👎 on an application ──
        if (interaction.customId.startsWith('app_claim_') || interaction.customId.startsWith('app_voteup_') || interaction.customId.startsWith('app_votedown_')) {
            const kind = interaction.customId.startsWith('app_claim_') ? 'claim' : interaction.customId.startsWith('app_voteup_') ? 'up' : 'down';
            const subId = interaction.customId.replace(/^app_(claim|voteup|votedown)_/, '');
            const { AppSubmission } = require('./db');
            const sub = await AppSubmission.findById(subId);
            if (!sub) return interaction.reply({ content: '❌ Submission not found.', flags: 64 });
            if (!['pending', 'ticket_sent', 'ticket_opened'].includes(sub.status)) return interaction.reply({ content: `❌ This application was already **${sub.status}**.`, flags: 64 });
            const me = interaction.user;
            let note = null;
            if (kind === 'claim') {
                if (!sub.claimedBy) { sub.claimedBy = me.id; sub.claimedByTag = me.username; }
                else if (sub.claimedBy === me.id) { sub.claimedBy = null; sub.claimedByTag = null; }
                else note = `👀 **${sub.claimedByTag}** is already reviewing this one. You can still Pass or Decline it if you need to.`;
            } else {
                const mine = kind === 'up' ? 'votesUp' : 'votesDown', other = kind === 'up' ? 'votesDown' : 'votesUp';
                sub[other] = (sub[other] || []).filter(x => x !== me.id);
                sub[mine] = (sub[mine] || []).includes(me.id) ? sub[mine].filter(x => x !== me.id) : [...(sub[mine] || []), me.id];
            }
            if (note) return interaction.reply({ content: note, flags: 64 });
            await sub.save();
            const rows = interaction.message.components.map(r => ActionRowBuilder.from(r));
            const idx = rows.findIndex(r => r.components.some(c => c.data?.custom_id?.startsWith('app_claim_') || c.data?.custom_id?.startsWith('app_remind_')));
            rows[idx === -1 ? rows.length : idx] = appReviewRow(sub);
            await interaction.update({ components: rows.slice(0, 5) });
            refreshAppQueue(client, sub.logChannelId);
            return;
        }

        // ── Accepted applicant joined the group → open the rank picker ──
        if (interaction.customId.startsWith('app_rankoffer_')) {
            const { AppSubmission } = require('./db');
            const sub = await AppSubmission.findById(interaction.customId.replace('app_rankoffer_', '')).catch(() => null);
            if (!sub) return interaction.reply({ content: '❌ Application not found.', flags: 64 });
            await interaction.deferReply({ flags: 64 });
            const offer = await buildRankOffer(client, sub, interaction.user.id).catch(() => null);
            return interaction.editReply(offer || { content: '❌ Couldn\'t load the group ranks — try again, or use `/changerank`.' });
        }
        // ── Rank on accept: skip ──
        if (interaction.customId.startsWith('app_rankskip_')) {
            return interaction.update({ content: "👍 Okay, they weren't ranked. You can always use `/changerank` later.", components: [] });
        }
        // ── Rank on accept: confirmed ──
        if (interaction.customId.startsWith('app_rankyes_')) {
            const [subId, roleId] = interaction.customId.replace('app_rankyes_', '').split('_');
            await interaction.update({ content: '⏳ Ranking them…', components: [] });
            const { AppSubmission } = require('./db');
            const sub = await AppSubmission.findById(subId);
            if (!sub?.roblox?.id) return interaction.editReply({ content: '❌ No Roblox account saved for this application.' });
            if (!(await canRankInGroup(client, interaction.user.id))) return interaction.editReply({ content: "❌ You don't have ranking permission." });
            const { getGroupRanks, getUserRankInGroup, setRank } = require('./commands/roblox');
            const groupId = process.env.ROBLOX_MAIN_GROUP || ROBLOX_GROUP_ID;
            const [current, ranks] = await Promise.all([getUserRankInGroup(groupId, sub.roblox.id), getGroupRanks(groupId)]);
            const newRole = ranks.find(r => String(r.id) === roleId);
            if (!current || !newRole) return interaction.editReply({ content: "❌ Couldn't find their current rank or that rank. Try `/changerank` instead." });
            const ok = await setRank(groupId, sub.roblox.id, newRole.id);
            if (!ok) return interaction.editReply({ content: '❌ Ranking failed. Make sure the bot account has ranking permissions, or use `/changerank`.' });
            try {
                const logCh = process.env.RANKING_LOG_CHANNEL ? await client.channels.fetch(process.env.RANKING_LOG_CHANNEL).catch(() => null) : null;
                if (logCh?.isTextBased()) await logCh.send({ embeds: [new EmbedBuilder()
                    .setTitle('🎉 Ranked After Application').setColor(0x2ECC71)
                    .addFields(
                        { name: '🎮 Roblox Username', value: sub.roblox.username, inline: true },
                        { name: '👤 Discord User', value: `<@${sub.userId}>`, inline: true },
                        { name: '📋 Application', value: `${sub.formName}${sub.number ? ` #${sub.number}` : ''}`, inline: true },
                        { name: '⬅️ Old Rank', value: current.name, inline: true },
                        { name: '➡️ New Rank', value: newRole.name, inline: true },
                        { name: '👮 Actioned By', value: interaction.user.tag, inline: true })
                    .setFooter({ text: 'Kavià Café • Ranking System' }).setTimestamp()] });
            } catch {}
            return interaction.editReply({ content: `✅ Ranked **${sub.roblox.username}**: ${current.name} → **${newRole.name}**.` });
        }

        // ── 🔁 Offer another position (staff) ──
        if (interaction.customId.startsWith('app_offer_')) {
            const subId = interaction.customId.replace('app_offer_', '');
            const { AppSubmission } = require('./db');
            const sub = await AppSubmission.findById(subId).catch(() => null);
            if (!sub) return interaction.reply({ content: '❌ Application not found.', flags: 64 });
            if (!OPEN_APP_STATUSES.includes(sub.status)) return interaction.reply({ content: `❌ This application was already **${sub.status}**.`, flags: 64 });
            return interaction.reply({ flags: 64,
                content: `🔁 Which position do you want to offer <@${sub.userId}> instead of **${sub.formName}**?` +
                    (sub.offer?.status === 'pending' ? `\n⚠️ They already have a pending offer for **${sub.offer.formName}** — a new one replaces it.` : '') +
                    '\nIf they accept, they count as **passed** and you get a **🎮 Rank them** button.',
                components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`app_offerpick_${subId}`)
                    .setPlaceholder('Pick the position to offer…')
                    .addOptions(
                        ...Object.entries(OFFER_TIERS).map(([k, t]) => ({ label: t.name, value: k, emoji: t.emoji, description: t.short })),
                        { label: 'Other — type it in', value: 'OTHER', emoji: '✏️', description: 'Any other position (e.g. Media Team, Moderator)' }))] });
        }

        // ── 🔁 Applicant answers the offer ──
        if (interaction.customId.startsWith('app_offeryes_') || interaction.customId.startsWith('app_offerno_')) {
            const yes = interaction.customId.startsWith('app_offeryes_');
            const subId = interaction.customId.replace(yes ? 'app_offeryes_' : 'app_offerno_', '');
            const { AppSubmission, AppForm } = require('./db');
            const sub = await AppSubmission.findById(subId).catch(() => null);
            if (!sub?.offer) return interaction.reply({ content: '❌ This offer no longer exists.', flags: 64 });
            if (interaction.user.id !== sub.userId) return interaction.reply({ content: '❌ Only the applicant can answer this offer.', flags: 64 });
            if (sub.offer.status !== 'pending' || !OPEN_APP_STATUSES.includes(sub.status)) {
                return interaction.update({ components: [] }).catch(() => interaction.reply({ content: '✅ This offer was already answered.', flags: 64 }));
            }
            const offerEmbed = (color, line) => EmbedBuilder.from(interaction.message.embeds[0] || new EmbedBuilder().setTitle('Position offer'))
                .setColor(color).addFields({ name: 'Your answer', value: line });

            if (!yes) {
                await AppSubmission.updateOne({ _id: sub._id }, { 'offer.status': 'declined', 'offer.answeredAt': new Date() });
                sub.offer.status = 'declined';
                await interaction.update({ embeds: [offerEmbed(0x95a5a6, "❌ No thanks — your original application is still being reviewed.")], components: [] });
                await refreshAppReviewRow(client, sub);
                await noteOnAppLog(client, sub, { content: `❌ <@${sub.userId}> said **no thanks** to the **${sub.offer.formName}** offer. Their **${sub.formName}** application is still open.` });
                return;
            }

            await interaction.deferUpdate();
            const positionName = sub.offer.formName;
            await AppSubmission.updateOne({ _id: sub._id }, {
                status: 'passed', passedBy: sub.offer.byId, passedAt: new Date(),
                'offer.status': 'accepted', 'offer.answeredAt': new Date(),
            });
            sub.offer.status = 'accepted';
            await interaction.editReply({ embeds: [offerEmbed(0x57f287, `✅ Accepted — welcome to **${positionName}**! 🎉 A staff member will get you set up shortly.`)], components: [] }).catch(() => {});
            await markAppDecided(client, sub, { status: 'passed', byTag: `${sub.offer.byTag} · offered ${positionName}, accepted by applicant` });

            let extra = '';
            if (sub.roblox?.id) {
                const g = await checkKaviaGroup(sub.roblox.id);
                if (g && !g.inGroup) {
                    await sendJoinGroupNudge(client, sub);
                    await AppSubmission.updateOne({ _id: sub._id }, { waitingGroupJoin: true, waitingGroupSince: new Date() });
                    extra = `\n👥 They aren't in the Roblox group yet — I sent them a Join button and will post here when they join.`;
                }
            }
            await noteOnAppLog(client, sub, {
                content: `✅ <@${sub.userId}> **accepted** the offer for **${positionName}** (offered by ${sub.offer.byTag}) — counted as passed. Rank them and get them set up.${extra}`,
                components: sub.roblox?.id && !extra ? [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`app_rankoffer_${sub._id}`).setLabel('Rank them').setEmoji('🎮').setStyle(ButtonStyle.Success))] : [],
            });
            return;
        }

        if (interaction.customId.startsWith('app_pass_')) {
            const subId = interaction.customId.replace('app_pass_', '');
            const { AppSubmission, AppForm } = require('./db');
            const sub = await AppSubmission.findById(subId);
            if (!sub) return interaction.reply({ content: '❌ Submission not found.', flags: 64 });
            if (!['pending', 'ticket_sent', 'ticket_opened'].includes(sub.status)) return interaction.reply({ content: `❌ This application was already **${sub.status}**.`, flags: 64 });
            const form = await AppForm.findById(sub.formId).catch(() => null);
            const { appResult } = require('./commands/appbuilder');
            // Pre-filled with the form's Accepted message + links; staff can edit before sending
            await interaction.showModal(appResult.buildReviewModal(`app_passmodal_${subId}`, 'Accept Application', form, 'accepted'));
            return;
        }

        if (interaction.customId.startsWith('app_ticket_')) {
            const subId = interaction.customId.replace('app_ticket_', '');
            const { AppSubmission, AppForm, AppTicketWatch } = require('./db');
            const sub = await AppSubmission.findById(subId);
            if (!sub) return interaction.reply({ content: '❌ Submission not found.', flags: 64 });

            const form = await AppForm.findById(sub.formId);
            if (!form) return interaction.reply({ content: '❌ Form not found.', flags: 64 });

            const isAllianceForm = /alliance/i.test(sub.formName);

            // ── For alliance forms: check if applicant already has an open PR ticket ──
            if (isAllianceForm) {
                const existingTicket = await Ticket.findOne({ userId: sub.userId, category: 'Public Relations', status: { $in: ['open', 'claimed'] } }).catch(() => null);
                if (existingTicket) {
                    const ticketChannel = await client.channels.fetch(existingTicket.channelId).catch(() => null);
                    if (ticketChannel) {
                        await ticketChannel.send({
                            embeds: [new EmbedBuilder()
                                .setColor(0x2ECC71)
                                .setTitle('✅ Alliance Application Approved to Proceed')
                                .setDescription(
                                    `<@${sub.userId}> — a staff member has reviewed your application and would like to move forward!\n\n` +
                                    `A member of the alliance team will be with you shortly.`
                                )
                                .setFooter({ text: `Reviewed by ${interaction.user.tag}` })
                                .setTimestamp()
                            ]
                        }).catch(() => {});
                        await AppSubmission.findByIdAndUpdate(subId, { status: 'ticket_sent', ticketChannelId: existingTicket.channelId }).catch(() => {});
                        await markAppDecided(client, sub, { status: 'ticket_sent', byTag: interaction.user.tag });
                        return interaction.reply({ content: `✅ Posted directly in their existing PR ticket <#${existingTicket.channelId}>.`, flags: 64 });
                    }
                }
            }

            // ── Default: DM applicant to open a ticket ──
            const user = await interaction.client.users.fetch(sub.userId).catch(() => null);
            if (user) {
                await user.send({
                    embeds: [new EmbedBuilder()
                        .setTitle(`📋 Application Update — ${sub.formName}`)
                        .setDescription(
                            `A staff member has reviewed your application and would like you to **open a support ticket**.\n\n` +
                            `Please open a ticket in: <#${form.ticketChannelId}>\n` +
                            `Server: **${form.ticketServerName}**`
                        )
                        .setColor(0xf1c40f)
                        .setTimestamp()]
                }).catch(() => {});
            }

            // Update submission status to reflect ticket was requested
            await AppSubmission.findByIdAndUpdate(subId, { status: 'ticket_sent' }).catch(() => {});
            await markAppDecided(client, sub, { status: 'ticket_sent', byTag: interaction.user.tag });

            // Save a 48-hour watch so we can detect if they open a ticket
            await AppTicketWatch.create({
                userId:       sub.userId,
                submissionId: String(sub._id),
                formId:       sub.formId,
                formName:     sub.formName,
                logChannelId: sub.logChannelId || form.logChannelId,
                logMessageId: sub.logMessageId || null,
                staffId:      interaction.user.id,
                expiresAt:    new Date(Date.now() + 48 * 60 * 60 * 1000),
                triggered:    false
            }).catch(() => {});

            await interaction.reply({ content: `✅ Applicant has been directed to open a ticket in **${form.ticketServerName}** → #${form.ticketChannelName}.\n📋 I'll watch for their ticket over the next **48 hours** and let you know when they open one.`, flags: 64 });
        }

        if (interaction.customId.startsWith('app_remind_')) {
            const subId = interaction.customId.replace('app_remind_', '');
            const { AppSubmission } = require('./db');
            const sub = await AppSubmission.findById(subId);
            if (!sub) return interaction.reply({ content: '❌ Submission not found.', flags: 64 });

            // DM the reviewer a reminder after 1 hour
            const reviewer = interaction.user;
            setTimeout(async () => {
                try {
                    const { AppSubmission: S2 } = require('./db');
                    const fresh = await S2.findById(subId).catch(() => null) || sub;
                    const mid = fresh.logMessageIds?.[fresh.logMessageIds.length - 1] || fresh.logMessageId;
                    const url = mid && fresh.logChannelId ? `https://discord.com/channels/${interaction.guildId}/${fresh.logChannelId}/${mid}` : null;
                    const done = fresh.status !== 'pending';
                    await reviewer.send({
                        embeds: [new EmbedBuilder()
                            .setTitle('🔔 Application Reminder')
                            .setDescription(`You asked to be reminded about ${fresh.number ? `**#${fresh.number}** ` : 'an application '}from **${fresh.userTag}** for **${fresh.formName}**.` +
                                (done ? `\n\n✅ It's already been handled (**${fresh.status.replace('_', ' ')}**), so nothing to do!` : ''))
                            .setColor(done ? 0x57f287 : 0x3498db)
                            .setTimestamp()],
                        components: url ? [new ActionRowBuilder().addComponents(
                            new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel('Go to application').setEmoji('📋'))] : []
                    });
                } catch {}
            }, 60 * 60 * 1000); // 1 hour

            return interaction.reply({ content: '🔔 I\'ll remind you about this application in **1 hour**.', flags: 64 });
        }

        // ========== APPLICATION WATCH — ticket link confirm ==========
        if (interaction.customId.startsWith('appwatch_yes_') || interaction.customId.startsWith('appwatch_no_')) {
            await interaction.deferUpdate().catch(() => {});
            const isYes   = interaction.customId.startsWith('appwatch_yes_');
            const watchId = interaction.customId.replace(isYes ? 'appwatch_yes_' : 'appwatch_no_', '');
            const { AppTicketWatch, AppSubmission } = require('./db');
            const watch = await AppTicketWatch.findById(watchId).catch(() => null);

            if (!watch) return interaction.editReply({ content: '❌ Watch record not found or already handled.', components: [], embeds: [] });

            if (isYes) {
                // Post in the submission log channel that the ticket was opened
                try {
                    const logCh = await client.channels.fetch(watch.logChannelId).catch(() => null);
                    if (logCh) {
                        // Build jump link to this ticket channel
                        const ticketJumpUrl = `https://discord.com/channels/${interaction.guildId}/${interaction.channelId}`;
                        const updateEmbed = new EmbedBuilder()
                            .setTitle('🎫 Ticket Opened')
                            .setDescription(`<@${watch.userId}> has opened a ticket for their **${watch.formName}** application.\n\n[**Click to go to their ticket**](${ticketJumpUrl})`)
                            .setColor(0x57f287)
                            .setTimestamp();

                        if (watch.logMessageId) {
                            // Reply to the original submission log message
                            const logMsg = await logCh.messages.fetch(watch.logMessageId).catch(() => null);
                            if (logMsg) await logMsg.reply({ embeds: [updateEmbed] }).catch(() => logCh.send({ embeds: [updateEmbed] }));
                            else await logCh.send({ embeds: [updateEmbed] });
                        } else {
                            await logCh.send({ embeds: [updateEmbed] });
                        }
                    }
                    await AppSubmission.findByIdAndUpdate(watch.submissionId, { status: 'ticket_opened', ticketChannelId: interaction.channelId }).catch(() => {});
                } catch (err) { console.error('[appwatch yes]', err); }

                await interaction.editReply({ content: `✅ Noted — the submission log has been updated with a link to this ticket.`, components: [], embeds: [] });
            } else {
                // No — unrelated ticket, untrigger so it can still match a future ticket
                await AppTicketWatch.findByIdAndUpdate(watchId, { triggered: false }).catch(() => {});
                return interaction.editReply({ content: `Got it — marked as unrelated. Still watching for their application ticket.`, components: [], embeds: [] });
            }

            // Only reached on Yes — clean up the watch
            await AppTicketWatch.findByIdAndDelete(watchId).catch(() => {});
            return;
        }

        if (interaction.customId.startsWith('app_decline_')) {
            const subId = interaction.customId.replace('app_decline_', '');
            const { AppSubmission, AppForm } = require('./db');
            const sub = await AppSubmission.findById(subId);
            if (!sub) return interaction.reply({ content: '❌ Submission not found.', flags: 64 });
            if (!['pending', 'ticket_sent', 'ticket_opened'].includes(sub.status)) return interaction.reply({ content: `❌ This application was already **${sub.status}**.`, flags: 64 });
            const form = await AppForm.findById(sub.formId).catch(() => null);
            const { appResult } = require('./commands/appbuilder');
            await interaction.showModal(appResult.buildReviewModal(`app_declinemodal_${subId}`, 'Decline Application', form, 'declined', { withReason: true }));
            return;
        }

        // ========== GIVEAWAY BUTTONS ==========
        if (interaction.customId.startsWith('giveaway_enter_')) {
            const gwId = interaction.customId.replace('giveaway_enter_', '');
            const { activeGiveaways } = require('./commands/giveaway');
            const gw = activeGiveaways.get(gwId);
            if (!gw || gw.ended) return interaction.reply({ content: '❌ This giveaway has ended.', flags: 64 });
            if (gw.participants.has(interaction.user.id)) return interaction.reply({ content: '✅ You\'re already entered! Good luck!', flags: 64 });
            gw.participants.set(interaction.user.id, 0);
            // Persist new participant to DB
            try {
                const { Giveaway } = require('./db');
                await Giveaway.findOneAndUpdate(
                    { giveawayId: gwId },
                    { $push: { participants: { userId: interaction.user.id, msgCount: 0 } } }
                );
            } catch (err) { console.error('[giveaway] DB enter error:', err); }
            const msgReq = gw.config.requiredMessages > 0
                ? ` Send **${gw.config.requiredMessages} message${gw.config.requiredMessages !== 1 ? 's' : ''}** in <#${gw.config.channelId}> to qualify for the draw.`
                : ' Good luck!';
            return interaction.reply({ content: `🎉 You've entered the giveaway!${msgReq}`, flags: 64 });
        }

        if (interaction.customId.startsWith('giveaway_leave_')) {
            const gwId = interaction.customId.replace('giveaway_leave_', '');
            const { activeGiveaways } = require('./commands/giveaway');
            const gw = activeGiveaways.get(gwId);
            if (!gw || gw.ended) return interaction.reply({ content: '❌ This giveaway has ended.', flags: 64 });
            if (!gw.participants.has(interaction.user.id)) return interaction.reply({ content: "❌ You're not entered in this giveaway.", flags: 64 });
            gw.participants.delete(interaction.user.id);
            try {
                const { Giveaway } = require('./db');
                await Giveaway.findOneAndUpdate(
                    { giveawayId: gwId },
                    { $pull: { participants: { userId: interaction.user.id } } }
                );
            } catch (err) { console.error('[giveaway] DB leave error:', err); }
            return interaction.reply({ content: '👋 You\'ve left the giveaway.', flags: 64 });
        }

        if (interaction.customId.startsWith('giveaway_end_')) {
            const gwId = interaction.customId.replace('giveaway_end_', '');
            const { activeGiveaways, endGiveaway } = require('./commands/giveaway');
            const gw = activeGiveaways.get(gwId);
            if (!gw || gw.ended) return interaction.reply({ content: '❌ Giveaway not found or already ended.', flags: 64 });
            if (interaction.user.id !== gw.config.hostId && !interaction.member.permissions.has(PermissionFlagsBits.ManageGuild)) {
                return interaction.reply({ content: '❌ Only the host or staff can end this early.', flags: 64 });
            }
            await interaction.reply({ content: '⏹️ Ending giveaway...', flags: 64 });
            await endGiveaway(interaction.client, gwId);
            return;
        }

        // ========== VERIFICATION SYSTEM — buttons ==========
        if (interaction.customId?.startsWith('vsetup_') || interaction.customId?.startsWith('verify_')) {
            const handled = await handleVerificationInteraction(interaction, client);
            if (handled !== false) return;
        }

        return;
    } catch (err) {
        // Silently ignore double-ack (40060) — usually a double-click; all other errors are logged
        if (err.code !== 40060) console.error('[button handler error]', err);
    } }

    if (interaction.isModalSubmit()) {
        // ========== /appbuilder messages — save Accepted/Declined/Pending format ==========
        if (interaction.customId.startsWith('abmsg_')) {
            try { await require('./commands/appbuilder').appResult.handleResultTemplateModal(interaction); }
            catch (err) { console.error('[abmsg] save failed:', err); await interaction.reply({ content: '❌ Could not save that message.', flags: 64 }).catch(() => {}); }
            return;
        }


        // ========== VERIFICATION SYSTEM — modals ==========
        if (interaction.customId?.startsWith('vsetup_modal_') || interaction.customId?.startsWith('verify_rbxmodal_') || interaction.customId?.startsWith('verify_denymodal_')) {
            const handled = await handleVerificationInteraction(interaction, client);
            if (handled !== false) return;
        }

        // ========== PR TICKET — alliance application form modal ==========
        if (interaction.customId.startsWith('ticket_pr_alliance_form_')) {
            await interaction.deferUpdate().catch(() => {});
            try {
                // customId format: ticket_pr_alliance_form_{caseId}_{type}
                const parts    = interaction.customId.replace('ticket_pr_alliance_form_', '').split('_');
                // customId format: ticket_pr_alliance_form_{caseId}_exemption
                parts.pop(); // remove 'exemption'
                const caseId = parts.join('_');

                const discordInvite  = interaction.fields.getTextInputValue('discord_invite').trim();
                const discordMembers = interaction.fields.getTextInputValue('discord_members').trim();
                const robloxMembers  = interaction.fields.getTextInputValue('roblox_members').trim();

                const ALLIANCE_LOG_CHANNEL_ID = '1485715416490836089';
                const ALLIANCE_PING_ROLE_ID   = '1449021407282593937';
                const ALLIANCE_GUILD_ID       = '1385081586285940796';

                // ── Log to alliance channel ──
                try {
                    const allianceGuild = await client.guilds.fetch(ALLIANCE_GUILD_ID);
                    const logChannel    = await allianceGuild.channels.fetch(ALLIANCE_LOG_CHANNEL_ID);
                    if (logChannel?.isTextBased()) {
                        // Look up applicant's open PR ticket for the channel link
                        const { Ticket } = require('./db');
                        const prTicket = await Ticket.findOne({
                            userId: interaction.user.id,
                            category: 'Public Relations',
                            status: { $in: ['open', 'claimed'] }
                        }).catch(() => null);

                        const ticketField = prTicket?.channelId
                            ? { name: '📂 PR Ticket', value: `<#${prTicket.channelId}>`, inline: true }
                            : { name: 'Ticket', value: `#${caseId}`, inline: true };

                        const logEmbed = new EmbedBuilder()
                            .setColor(0xE67E22)
                            .setTitle('⚠️ Alliance Exemption Request')
                            .addFields(
                                { name: 'Applicant', value: `<@${interaction.user.id}> (${interaction.user.tag})`, inline: true },
                                ticketField,
                                { name: 'Discord Invite', value: discordInvite },
                                { name: 'Discord Members', value: discordMembers, inline: true },
                                { name: 'Roblox Members', value: robloxMembers, inline: true },
                                { name: 'Note', value: '⚠️ Does not meet standard requirements — requesting exemption', inline: false }
                            )
                            .setFooter({ text: 'Kavià Café • Alliance System' })
                            .setTimestamp();

                        // Action buttons for staff — encode userId so handlers can DM/act
                        const exemptButtonList = [
                            new ButtonBuilder()
                                .setCustomId(`exempt_approve_${interaction.user.id}_${caseId}`)
                                .setLabel('✅ Approve Exemption')
                                .setStyle(ButtonStyle.Success),
                            new ButtonBuilder()
                                .setCustomId(`exempt_decline_${interaction.user.id}_${caseId}`)
                                .setLabel('❌ Decline')
                                .setStyle(ButtonStyle.Danger)
                        ];
                        // If there's an open PR ticket, add a link button to jump to it
                        if (prTicket?.channelId) {
                            const ticketUrl = `https://discord.com/channels/${ALLIANCE_GUILD_ID}/${prTicket.channelId}`;
                            exemptButtonList.push(
                                new ButtonBuilder()
                                    .setLabel('📂 Go to Ticket')
                                    .setStyle(ButtonStyle.Link)
                                    .setURL(ticketUrl)
                            );
                        }
                        const exemptButtons = new ActionRowBuilder().addComponents(...exemptButtonList);

                        await logChannel.send({
                            content: `<@&${ALLIANCE_PING_ROLE_ID}>`,
                            embeds: [logEmbed],
                            components: [exemptButtons]
                        });
                    }
                } catch (logErr) {
                    console.error('[alliance log error]', logErr);
                }

                // ── Confirm in the ticket channel ──
                await interaction.channel.send({
                    embeds: [new EmbedBuilder()
                        .setColor(0xE67E22)
                        .setTitle('📝 Exemption Request Submitted')
                        .setDescription(
                            `Your exemption request has been submitted to our staff team! They will review your group and get back to you shortly.\n\n**Please be patient** — we'll update you right here in this ticket.`
                        )
                    ]
                });

            } catch (err) {
                console.error('[alliance form modal error]', err);
                await interaction.channel.send({ content: '❌ Something went wrong processing your application. Please let staff know.' }).catch(() => {});
            }
            return;
        }

if (interaction.customId.startsWith('dmreplymodal_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                const targetUserId = interaction.customId.replace('dmreplymodal_', '');
                const replyMessage = interaction.fields.getTextInputValue('replymessage');
                const targetUser = await client.users.fetch(targetUserId).catch(() => null);
                if (!targetUser) return interaction.editReply({ content: '❌ Could not find that user.' });

                const logChannelId = client.dmLogChannels?.get(targetUserId) || '1462580398935642144';
                const timestamp = `<t:${Math.floor(Date.now() / 1000)}:F>`;

                const userEmbed = new EmbedBuilder()
                    .setColor(0x3498DB)
                    .setTitle('📩 **Staff Direct Message**')
                    .setDescription(`**${replyMessage}**`)
                    .addFields({ name: '🕒 Time & Date', value: timestamp })
                    .setFooter({ text: 'Kavià Café Staff Team' });

                await targetUser.send({ embeds: [userEmbed] });
                await interaction.editReply({ content: `✅ Reply sent to **${targetUser.tag}**` });

                const logEmbed = new EmbedBuilder()
                    .setColor(0x3498DB)
                    .setTitle('💬 **DM Sent (Reply)**')
                    .addFields(
                        { name: '📤 From (Staff)', value: `${interaction.user.tag} (${interaction.user.id})` },
                        { name: '📥 To (User)', value: `${targetUser.tag} (${targetUser.id})` },
                        { name: '📝 Message', value: replyMessage },
                        { name: '🕒 Date & Time', value: timestamp }
                    )
                    .setFooter({ text: 'Kavià Café • DM Logs' });

                const logChannel = await client.channels.fetch(logChannelId).catch(() => null);
                if (logChannel) await logChannel.send({ embeds: [logEmbed] });

            } catch (err) {
                console.error('Error sending DM reply:', err);
                try { await interaction.editReply({ content: '❌ Could not send reply. They may have DMs closed.' }); } catch {}
            }
            return;
        }

        if (interaction.customId.startsWith('pay_robloxusername_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                const paymentId = interaction.customId.replace('pay_robloxusername_', '');
                const robloxUsername = interaction.fields.getTextInputValue('robloxusername').trim();
                await Payment.findByIdAndUpdate(paymentId, { robloxUsername });
                await interaction.editReply({ content: `✅ Roblox username **${robloxUsername}** saved! Thank you.` });
                const payment = await Payment.findById(paymentId);
                try {
                    const { buildReceiptEmbed } = require('./commands/payment');
                    const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null);
                    if (logChannel?.isTextBased()) await logChannel.send({ embeds: [buildReceiptEmbed(payment, payment.status)] });
                } catch {}
            } catch (err) {
                console.error('Error saving roblox username:', err);
                try { await interaction.editReply({ content: '❌ Error saving username.' }); } catch {}
            }
            return;
        }

        if (interaction.customId.startsWith('pay_countermodal_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                const paymentId = interaction.customId.replace('pay_countermodal_', '');
                const payment = await Payment.findById(paymentId).catch(() => null);
                if (!payment) return interaction.editReply({ content: '❌ Payment not found.' });
                if (payment.targetId !== interaction.user.id) return interaction.editReply({ content: '❌ This offer is not for you.' });

                const counterAmountRaw = interaction.fields.getTextInputValue('counteramount');
                const counterNote = interaction.fields.getTextInputValue('counternote') || 'No reason provided';
                const counterAmount = parseFloat(counterAmountRaw.replace(/[^0-9.]/g, ''));

                if (isNaN(counterAmount) || counterAmount <= 0) {
                    return interaction.editReply({ content: '❌ Please enter a valid amount.' });
                }

                await Payment.findByIdAndUpdate(paymentId, {
                    counterAmount,
                    status: 'counter_pending',
                    $push: { history: { action: 'Counter Offer Submitted', by: interaction.user.id, byTag: interaction.user.tag, amount: counterAmount, at: new Date(), note: counterNote } }
                });
                const updated = await Payment.findById(paymentId);

                await interaction.editReply({ content: `✅ Counter offer of **${payment.currency === 'robux' ? 'R$' : '$'}${counterAmount}** submitted! Please wait for the team to review.` });

                // Notify in log channel
                try {
                    const { buildReceiptEmbed } = require('./commands/payment');
                    const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null);
                    if (logChannel?.isTextBased()) {
                        const currencySymbol = payment.currency === 'robux' ? 'R$' : '$';
                        const row = new ActionRowBuilder().addComponents(
                            new ButtonBuilder()
                                .setCustomId(`pay_staffaccept_${paymentId}`)
                                .setLabel(`✅ Accept ${currencySymbol}${counterAmount}`)
                                .setStyle(ButtonStyle.Success),
                            new ButtonBuilder()
                                .setCustomId(`pay_staffdeclinecounter_${paymentId}`)
                                .setLabel('❌ Decline Counter')
                                .setStyle(ButtonStyle.Danger)
                        );
                        await logChannel.send({
                            content: `⚠️ **${interaction.user.tag}** has submitted a counter offer of **${currencySymbol}${counterAmount}**${counterNote !== 'No reason provided' ? ` — *"${counterNote}"*` : ''}`,
                            embeds: [buildReceiptEmbed(updated, 'counter_pending')],
                            components: [row]
                        });
                    }
                } catch (err) { console.error('Error posting counter offer log:', err); }
            } catch (err) {
                console.error('Error handling counter offer:', err);
                try { await interaction.editReply({ content: '❌ Error submitting counter offer.' }); } catch {}
            }
            return;
        }

       if (interaction.customId.startsWith('pay_countermodal_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                const paymentId = interaction.customId.replace('pay_countermodal_', '');
                const payment = await Payment.findById(paymentId).catch(() => null);
                if (!payment) return interaction.editReply({ content: '❌ Payment not found.' });
                if (payment.targetId !== interaction.user.id) return interaction.editReply({ content: '❌ This offer is not for you.' });
                const counterAmountRaw = interaction.fields.getTextInputValue('counteramount');
                const counterNote = interaction.fields.getTextInputValue('counternote') || 'No reason provided';
                const counterAmount = parseFloat(counterAmountRaw.replace(/[^0-9.]/g, ''));
                if (isNaN(counterAmount) || counterAmount <= 0) return interaction.editReply({ content: '❌ Please enter a valid amount.' });
                await Payment.findByIdAndUpdate(paymentId, { counterAmount, status: 'counter_pending', $push: { history: { action: 'Counter Offer Submitted', by: interaction.user.id, byTag: interaction.user.tag, amount: counterAmount, at: new Date(), note: counterNote } } });
                const updated = await Payment.findById(paymentId);
                await interaction.editReply({ content: '✅ Counter offer of **' + (payment.currency === 'robux' ? 'R$' : '$') + counterAmount + '** submitted! Please wait for the team to review.' });
                try {
                    const { buildReceiptEmbed } = require('./commands/payment');
                    const logChannel = await client.channels.fetch(payment.logChannelId).catch(() => null);
                    if (logChannel?.isTextBased()) {
                        const cs = payment.currency === 'robux' ? 'R$' : '$';
                        const row = new ActionRowBuilder().addComponents(
                            new ButtonBuilder().setCustomId('pay_staffaccept_' + paymentId).setLabel('✅ Accept ' + cs + counterAmount).setStyle(ButtonStyle.Success),
                            new ButtonBuilder().setCustomId('pay_staffdeclinecounter_' + paymentId).setLabel('❌ Decline Counter').setStyle(ButtonStyle.Danger)
                        );
                        await logChannel.send({ content: '⚠️ **' + interaction.user.tag + '** submitted a counter offer of **' + cs + counterAmount + '**' + (counterNote !== 'No reason provided' ? ' — *"' + counterNote + '"*' : ''), embeds: [buildReceiptEmbed(updated, 'counter_pending')], components: [row] });
                    }
                } catch (err) { console.error('Error posting counter offer log:', err); }
            } catch (err) { console.error('Error handling counter offer:', err); try { await interaction.editReply({ content: '❌ Error submitting counter offer.' }); } catch {} }
            return;
        }

        if (interaction.customId.startsWith('ts_newpanel_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                const channelId = interaction.customId.replace('ts_newpanel_', '');
                const title = interaction.fields.getTextInputValue('title');
                const description = interaction.fields.getTextInputValue('description');
                const guild = interaction.guild;
                await guild.channels.fetch();
                const textChannel = await guild.channels.fetch(channelId);

                let ticketCategory = guild.channels.cache.find(c => c.name === '🎫 Tickets' && c.type === ChannelType.GuildCategory);
                if (!ticketCategory) ticketCategory = await guild.channels.create({ name: '🎫 Tickets', type: ChannelType.GuildCategory, position: 0 });

                const logChannel = await guild.channels.create({
                    name: 'ticket-logs', type: ChannelType.GuildText, parent: ticketCategory.id,
                    permissionOverwrites: [
                        { id: guild.roles.everyone, deny: [PermissionFlagsBits.ViewChannel] },
                        { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] }
                    ]
                });

                const embed = new EmbedBuilder()
                    .setTitle(title).setDescription(description).setColor(0x5865F2)
                    .addFields({ name: '📊 Ticket Utilization', value: 'No categories yet. Use `/ticketsetup` to add categories!' })
                    .setImage(PANEL_IMAGE)
                    .setTimestamp();

                const msg = await textChannel.send({ embeds: [embed] });

                await TicketPanel.create({
                    serverId: guild.id, channelId: textChannel.id, logChannelId: logChannel.id,
                    messageId: msg.id, title, description, categories: [], ticketCategoryId: ticketCategory.id, createdAt: new Date()
                });

                await interaction.editReply({ content: `✅ Panel created in <#${textChannel.id}>! Now run \`/ticketsetup\` again in that channel to add categories.` });
            } catch (err) { console.error('Error creating new panel:', err); try { await interaction.editReply({ content: '❌ Error creating panel.' }); } catch {} }
            return;
        }

        if (interaction.customId.startsWith('ts_editpanelmodal_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                const panelId = interaction.customId.replace('ts_editpanelmodal_', '');
                const title = interaction.fields.getTextInputValue('title');
                const description = interaction.fields.getTextInputValue('description');
                const panel = await TicketPanel.findByIdAndUpdate(panelId, { title, description }, { returnDocument: 'after' });
                const guild = await client.guilds.fetch(panel.serverId);
                const { rebuildAndUpdatePanel } = require('./commands/ticketsetup');
                await rebuildAndUpdatePanel(panel, guild, client);
                await interaction.editReply({ content: '✅ Panel title and description updated!' });
            } catch (err) { console.error('Error editing panel:', err); try { await interaction.editReply({ content: '❌ Error updating panel.' }); } catch {} }
            return;
        }

        if (interaction.customId.startsWith('ts_addcatmodal_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                const panelId = interaction.customId.replace('ts_addcatmodal_', '');
                const name = interaction.fields.getTextInputValue('name');
                const emoji = interaction.fields.getTextInputValue('emoji') || null;
                const description = interaction.fields.getTextInputValue('description') || null;
                const pingRolesRaw = interaction.fields.getTextInputValue('pingroles');
                const { ids: pingRoleIds, missing: missingRoles } = await resolveRoleList(interaction.guild, pingRolesRaw);
                if (!pingRoleIds.length) return interaction.editReply({ content: `❌ Couldn't find ${missingRoles.length ? `**${missingRoles.join('**, **')}**` : 'those roles'} in this server. Type the role names exactly as they show (commas between them).` });
                const pingRoleId = pingRoleIds[0] || null;

                const panel = await TicketPanel.findById(panelId);
                if (!panel) return interaction.editReply({ content: '❌ Panel not found.' });
                if (panel.categories.find(c => c.name === name)) return interaction.editReply({ content: '❌ A category with that name already exists.' });

                panel.categories.push({ name, pingRoleId, pingRoleIds, emoji, description });
                await TicketPanel.findByIdAndUpdate(panelId, { categories: panel.categories });
                const guild = await client.guilds.fetch(panel.serverId);
                const { rebuildAndUpdatePanel } = require('./commands/ticketsetup');
                await rebuildAndUpdatePanel(panel, guild, client);
                await interaction.editReply({ content: `✅ Added category **${name}** and updated the panel!` });
            } catch (err) {
                console.error('Error adding category:', err);
                try { await interaction.editReply({ content: `❌ Error adding category: ${err.message}` }); } catch {}
            }
            return;
        }

        if (interaction.customId.startsWith('ts_editcatmodal_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                const parts = interaction.customId.replace('ts_editcatmodal_', '').split('_');
                const index = parseInt(parts[parts.length - 1]);
                const panelId = parts.slice(0, -1).join('_');
                const name = interaction.fields.getTextInputValue('name');
                const emoji = interaction.fields.getTextInputValue('emoji') || null;
                const description = interaction.fields.getTextInputValue('description') || null;
                const pingRolesRaw = interaction.fields.getTextInputValue('pingroles');
                const { ids: pingRoleIds, missing: missingRoles } = await resolveRoleList(interaction.guild, pingRolesRaw);
                if (!pingRoleIds.length) return interaction.editReply({ content: `❌ Couldn't find ${missingRoles.length ? `**${missingRoles.join('**, **')}**` : 'those roles'} in this server. Type the role names exactly as they show (commas between them).` });
                const pingRoleId = pingRoleIds[0] || null;

                const panel = await TicketPanel.findById(panelId);
                if (!panel) return interaction.editReply({ content: '❌ Panel not found.' });
                panel.categories[index] = { name, pingRoleId, pingRoleIds, emoji, description };
                await TicketPanel.findByIdAndUpdate(panelId, { categories: panel.categories });
                const guild = await client.guilds.fetch(panel.serverId);
                const { rebuildAndUpdatePanel } = require('./commands/ticketsetup');
                await rebuildAndUpdatePanel(panel, guild, client);
                await interaction.editReply({ content: `✅ Updated category **${name}** and rebuilt the panel!` });
            } catch (err) {
                console.error('Error editing category:', err);
                try { await interaction.editReply({ content: `❌ Error editing category: ${err.message}` }); } catch {}
            }
            return;
        }

        if (interaction.customId.startsWith('ticket_reason_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                const withoutPrefix = interaction.customId.replace('ticket_reason_', '');
                const lastUnderscoreIndex = withoutPrefix.lastIndexOf('_');
                const category = withoutPrefix.substring(0, lastUnderscoreIndex);
                const guildId = withoutPrefix.substring(lastUnderscoreIndex + 1);
                const reason = interaction.fields.getTextInputValue('reason');

                const openCount = await Ticket.countDocuments({ userId: interaction.user.id, serverId: guildId, status: { $in: ['open', 'claimed'] } });
                if (openCount >= 2) return interaction.editReply({ content: '❌ You already have 2 open tickets. Please wait for them to be resolved before opening another.' });

                const panel = await TicketPanel.findOne({ serverId: guildId });
                if (!panel) return interaction.editReply({ content: '❌ Ticket panel not found.' });

                const categoryConfig = panel.categories.find(c => c.name === category);
                if (!categoryConfig) return interaction.editReply({ content: '❌ Category not found.' });

                const guild = await client.guilds.fetch(guildId);
                const caseId = generateCaseId();
                const channelName = `${category.toLowerCase().replace(/\s+/g, '-').substring(0, 15)}-${interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '').substring(0, 15)}`;

                await guild.channels.fetch();
                let ticketCategory = guild.channels.cache.find(c => c.name === '🎫 Tickets' && c.type === ChannelType.GuildCategory);
                if (!ticketCategory) ticketCategory = await guild.channels.create({ name: '🎫 Tickets', type: ChannelType.GuildCategory, position: 0 });

                const allRoleIds = categoryConfig.pingRoleIds?.length > 0 ? categoryConfig.pingRoleIds : (categoryConfig.pingRoleId ? [categoryConfig.pingRoleId] : []);
                const primaryPingRoleId = allRoleIds[0] || null;

                await guild.roles.fetch();
                const validRoleIds = allRoleIds.filter(id => guild.roles.cache.has(id));

                const permissionOverwrites = [
                    { id: guild.roles.everyone, deny: [PermissionFlagsBits.ViewChannel] },
                    { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] },
                    { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels] }
                ];
                for (const roleId of validRoleIds) {
                    permissionOverwrites.push({ id: roleId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] });
                }

                const ticketChannel = await guild.channels.create({
                    name: channelName, type: ChannelType.GuildText, parent: ticketCategory.id,
                    permissionOverwrites
                });

                const ticket = await Ticket.create({
                    caseId, userId: interaction.user.id, category, serverId: guildId,
                    channelId: ticketChannel.id, ticketCategoryId: ticketCategory.id,
                    claimedBy: null, status: 'open', openReason: reason,
                    pingRoleId: primaryPingRoleId, pingRoleIds: allRoleIds,
                    logChannelId: panel.logChannelId, createdAt: new Date()
                });

                const pingMentions = validRoleIds.map(id => `<@&${id}>`).join(' ');

                const welcomeEmbed = new EmbedBuilder()
                    .setTitle('🎫 Welcome to your ticket')
                    .setDescription('A team member will soon be taking care of you. Make sure that you describe your problems as accurately as possible so that you can be helped as best as possible.')
                    .setColor(0x378ADD)
                    .addFields(
                        { name: '🔖 Case', value: `\`#${caseId}\``, inline: true },
                        { name: '📂 Category', value: category, inline: true },
                        { name: '👮 Status', value: '⏳ Unclaimed', inline: true },
                        { name: '👤 Creator', value: `${interaction.user.tag}`, inline: false }
                    )
                    .setImage(TICKET_IMAGE)
                    .setTimestamp();

                const ticketButtons = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`ticket_claim_${caseId}`).setLabel('✋ Claim').setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId(`ticket_close_${caseId}`).setLabel('🔒 Close').setStyle(ButtonStyle.Danger),
                    new ButtonBuilder().setCustomId(`ticket_adduser_${caseId}`).setLabel('➕ Add User').setStyle(ButtonStyle.Primary),
                    new ButtonBuilder().setCustomId(`ticket_closerequest_${caseId}`).setLabel('❓ Closure Request').setStyle(ButtonStyle.Secondary),
                    new ButtonBuilder().setCustomId(`ticket_waitrank_${caseId}`).setLabel('⏳ Waiting on Rank').setStyle(ButtonStyle.Secondary)
                );

                const welcomeMsg = await ticketChannel.send({ content: `${pingMentions} <@${interaction.user.id}>`, embeds: [welcomeEmbed], components: [ticketButtons] });
                await welcomeMsg.pin().catch(() => {});

                await ticketChannel.send({ embeds: [new EmbedBuilder().setTitle('📋 Creation Form').addFields({ name: 'Open reason', value: reason }).setColor(0x5865F2).setTimestamp()] });

                const logChannel = await client.channels.fetch(panel.logChannelId).catch(() => null);
                if (logChannel?.isTextBased()) {
                    await logChannel.send({ embeds: [new EmbedBuilder().setTitle('🎫 New Ticket Created').setColor(0x2ECC71).setDescription(`**Case #${caseId}** has been opened.`).addFields(
                        { name: '👤 Created By', value: `${interaction.user.tag}`, inline: true },
                        { name: '📂 Category', value: category, inline: true },
                        { name: '💬 Channel', value: `<#${ticketChannel.id}>`, inline: true },
                        { name: '📅 When', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true }
                    ).setFooter({ text: `Kavià Café • Ticket System • Case #${caseId}` }).setTimestamp()] });
                }

                await updatePanelWorkload(panel, guild);
                scheduleTicketReping(ticket, panel, guild);
                scheduleTicketInactivity(ticket, guild);
                await interaction.editReply({ content: `✅ Your ticket has been created! <#${ticketChannel.id}>` });

                // ── Public Relations: ask if this is an alliance application ──
                if (category === 'Public Relations') {
                    await ticketChannel.send({
                        embeds: [new EmbedBuilder()
                            .setColor(0x5865F2)
                            .setTitle('🤝 Alliance Application?')
                            .setDescription(
                                `Hey <@${interaction.user.id}>! Are you opening this ticket to **apply for an alliance** with Kavià Café?\n\n` +
                                `Please let us know below so we can get you to the right place.`
                            )
                        ],
                        components: [new ActionRowBuilder().addComponents(
                            new ButtonBuilder()
                                .setCustomId(`ticket_pr_alliance_yes_${caseId}`)
                                .setLabel('✅ Yes — Alliance Application')
                                .setStyle(ButtonStyle.Success),
                            new ButtonBuilder()
                                .setCustomId(`ticket_pr_alliance_no_${caseId}`)
                                .setLabel('❌ No — Other Reason')
                                .setStyle(ButtonStyle.Secondary)
                        )]
                    });
                }

                // ── Application ticket watch: if this user was sent to ticket, alert staff ──
                try {
                    const { AppTicketWatch, AppSubmission } = require('./db');
                    const watch = await AppTicketWatch.findOne({ userId: interaction.user.id, triggered: false, expiresAt: { $gt: new Date() } });
                    // No staff watch → if they have recent applications without a ticket, ask which one this is for
                    if (!watch) {
                        const unlinked = await AppSubmission.find({
                            userId: interaction.user.id, ticketChannelId: { $in: [null, ''] },
                            status: { $in: ['pending', 'ticket_sent', 'ticket_opened'] },
                            submittedAt: { $gt: new Date(Date.now() - 30 * 24 * 3600000) },
                        }).sort({ submittedAt: -1 }).limit(4);
                        if (unlinked.length) await ticketChannel.send(appLinkTicketQuestion(interaction.user.id, unlinked, ticketChannel.id)).catch(() => {});
                    }
                    if (watch) {
                        await AppTicketWatch.findByIdAndUpdate(watch._id, { triggered: true });
                        // Post in the ticket channel asking staff to confirm
                        const confirmRow = new ActionRowBuilder().addComponents(
                            new ButtonBuilder()
                                .setCustomId(`appwatch_yes_${watch._id}`)
                                .setLabel('✅ Yes — this ticket is about their application')
                                .setStyle(ButtonStyle.Success),
                            new ButtonBuilder()
                                .setCustomId(`appwatch_no_${watch._id}`)
                                .setLabel('❌ No — unrelated ticket')
                                .setStyle(ButtonStyle.Danger)
                        );
                        await ticketChannel.send({
                            content: `<@${watch.staffId}>`,
                            embeds: [new EmbedBuilder()
                                .setTitle('📋 Application Ticket?')
                                .setDescription(`<@${interaction.user.id}> applied for **${watch.formName}** and was sent to open a ticket.\n\nIs this ticket about that application?`)
                                .setColor(0xf1c40f)
                                .setTimestamp()],
                            components: [confirmRow]
                        });
                    }
                } catch (watchErr) { console.error('[appwatch] Error checking ticket watch:', watchErr); }

            } catch (err) { console.error('Error creating ticket:', err); try { await interaction.editReply({ content: '❌ Error creating ticket.' }); } catch {} }
            return;
        }

        if (interaction.customId.startsWith('disc_')) { await require('./commands/strike').handleInteraction(interaction); return; }

        if (interaction.customId.startsWith('ticket_wrmodal_')) {
            const caseId = interaction.customId.replace('ticket_wrmodal_', '');
            await interaction.deferReply({ flags: 64 });
            const u = await lookupRobloxUser(interaction.fields.getTextInputValue('roblox_username'));
            if (!u || u.error) return interaction.editReply({ content: u?.error ? '❌ Roblox didn\'t respond — try again in a minute.' : '❌ No Roblox account with that username. Check the spelling and press **⏳ Waiting on Rank** again.' });
            return interaction.editReply(await waitRankPicker(caseId, interaction.user.id, { robloxId: String(u.id), username: u.username }));
        }

        if (interaction.customId.startsWith('ticket_closemodal_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                const caseId = interaction.customId.replace('ticket_closemodal_', '');
                const reason = interaction.fields.getTextInputValue('closereason');
                const ticket = await Ticket.findOne({ caseId });
                if (!ticket) return interaction.editReply({ content: '❌ Ticket not found.' });
                await interaction.editReply({ content: '✅ Closing ticket...' });
                await closeTicket(ticket, interaction.channel, interaction.user, reason);
            } catch (err) { console.error('Error closing ticket:', err); try { await interaction.editReply({ content: '❌ Error closing ticket.' }); } catch {} }
            return;
        }

        if (interaction.customId.startsWith('st_ageverif_denymodal_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                const userId = interaction.customId.replace('st_ageverif_denymodal_', '');
                const reason = interaction.fields.getTextInputValue('denyreason');
                const session = activeSessions.get(userId);
                if (!session) return interaction.editReply({ content: '❌ No active session found.' });
                const user = await client.users.fetch(userId);
                await user.send({ embeds: [new EmbedBuilder().setTitle('❌ Age Verification Denied').setDescription(`Hello, <@${userId}>,\n\nUnfortunately your age verification submission has been **denied**.\n\n> **Reason →** *${reason}*\n\nPlease send a new screenshot or image link as a DM reply and a staff member will review it.\n\n***Sincerely,***\n**Kavià Café Staff Team**`).setColor(0xE74C3C).setTimestamp()] });
                try {
                    if (session.ageVerifLogChannelId && session.ageVerifLogMessageId) {
                        const logChannel = await client.channels.fetch(session.ageVerifLogChannelId);
                        const logMsg = await logChannel.messages.fetch(session.ageVerifLogMessageId).catch(() => null);
                        if (logMsg) {
                            const deniedEmbed = EmbedBuilder.from(logMsg.embeds[0]).setTitle('❌ Age Verification Denied').setColor(0xE74C3C).addFields({ name: '👮 Denied By', value: interaction.user.tag }, { name: '📝 Reason', value: reason });
                            await logMsg.edit({ embeds: [deniedEmbed], components: [] });
                        }
                    }
                } catch {}
                session.ageVerifLogMessageId = null;
                session.ageVerifLogChannelId = null;
                await interaction.editReply({ content: '✅ Age verification denied and user notified.' });
            } catch (err) { console.error('Error denying age verif:', err); try { await interaction.editReply({ content: '❌ Error denying age verification.' }); } catch {} }
            return;
        }

        if (interaction.customId.startsWith('sesdeclinemodal_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                const sessionId = interaction.customId.replace('sesdeclinemodal_', '');
                const reason = interaction.fields.getTextInputValue('declinereason');
                const session = await Session.findById(sessionId);
                if (!session) return interaction.editReply({ content: '❌ Session not found.' });
                await Session.findByIdAndUpdate(sessionId, { status: 'cancelled' });
                const user = await client.users.fetch(session.hostId);
                await user.send({ embeds: [new EmbedBuilder()
                    .setTitle('❌ Session Request Declined')
                    .setColor(0xE74C3C)
                    .setDescription(`Your **${session.shiftType}** session request at **Kavià Café** has been declined.`)
                    .addFields(
                        { name: '🎭 Shift Type', value: session.shiftType, inline: true },
                        { name: '📅 Day',        value: session.scheduledDay || 'N/A', inline: true },
                        { name: '🕒 Time',       value: session.time?.split('|')[0].trim() || 'N/A', inline: true },
                        { name: '📝 Reason',     value: reason, inline: false }
                    )
                    .setFooter({ text: `Declined by ${interaction.user.username} • Kavià Café` })
                    .setTimestamp()] });
                await interaction.message.edit({ embeds: [EmbedBuilder.from(interaction.message.embeds[0]).setColor(0xE74C3C).setTitle('📋 Session Request — ❌ Declined').setFooter({ text: `Declined by ${interaction.user.username} — Reason: ${reason}` })], components: [] });
                await interaction.editReply({ content: '✅ Request declined and user notified.' });
            } catch (err) { console.error('Error declining session:', err); try { await interaction.editReply({ content: '❌ Error declining request.' }); } catch {} }
            return;
        }

        if (interaction.customId.startsWith('loa_formmodal_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                const parts = interaction.customId.replace('loa_formmodal_', '').split('_');
                const logChannelId = parts[parts.length - 1];
                const department = parts.slice(0, -1).join('_');

                const reason = interaction.fields.getTextInputValue('reason');
                const timeGone = interaction.fields.getTextInputValue('timegone');
                const startDateStr = interaction.fields.getTextInputValue('startdate');
                const returnDateStr = interaction.fields.getTextInputValue('returndate');

                function parseReturnDate(dateStr) {
                    const p = dateStr.split('/');
                    if (p.length !== 3) return null;
                    const [day, month, year] = p.map(Number);
                    const fullYear = year < 100 ? 2000 + year : year;
                    const date = new Date(Date.UTC(fullYear, month - 1, day));
                    return isNaN(date.getTime()) ? null : date;
                }

                const returnDateParsed = parseReturnDate(returnDateStr);
                if (!returnDateParsed) return interaction.editReply({ content: '❌ Invalid return date format. Please use DD/MM/YY (e.g. 25/04/26).' });
                if (returnDateParsed < new Date()) return interaction.editReply({ content: '❌ Return date must be in the future.' });

                const { DEPARTMENTS } = require('./commands/departments');
                const { LOA } = require('./db');
                const { scheduleLOAReturnReminder } = require('./commands/loa');

                const deptConfig = DEPARTMENTS[department];
                if (!deptConfig) return interaction.editReply({ content: '❌ Invalid department.' });

                const existingLOA = await LOA.findOne({ userId: interaction.user.id, department, status: { $in: ['pending', 'approved', 'more_info'] } });
                if (existingLOA) return interaction.editReply({ content: `❌ You already have an active LOA request for **${department}**.` });

                const loa = new LOA({
                    userId: interaction.user.id,
                    username: interaction.user.username,
                    department,
                    reason,
                    timeGone,
                    startDate: startDateStr,
                    returnDate: returnDateStr,
                    returnDateParsed,
                    status: 'pending',
                    channelId: deptConfig.loaChannelId,
                    logChannelId,
                    createdAt: new Date(),
                    returnReminderSent: false,
                    autoDeleteAt: new Date(returnDateParsed.getTime() + 24 * 60 * 60 * 1000)
                });

                await loa.save();

                const embed = new EmbedBuilder()
                    .setTitle('📋 Leave of Absence Request')
                    .setColor(0x3498DB)
                    .setThumbnail(interaction.user.displayAvatarURL({ dynamic: true }))
                    .addFields(
                        { name: '👤 Discord Username', value: interaction.user.tag },
                        { name: '🏢 Department', value: department },
                        { name: '📝 Reason', value: reason },
                        { name: '⏳ Time Gone', value: timeGone },
                        { name: '📅 Start Date', value: startDateStr, inline: true },
                        { name: '📅 End / Return Date', value: returnDateStr, inline: true }
                    )
                    .setFooter({ text: `LOA ID: ${loa._id} • Kavià Café` })
                    .setTimestamp();

                const row = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`loa_accept_${loa._id}`).setLabel('✅ Accept').setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId(`loa_deny_${loa._id}`).setLabel('❌ Deny').setStyle(ButtonStyle.Danger),
                    new ButtonBuilder().setCustomId(`loa_moreinfo_${loa._id}`).setLabel('❓ Request More Info').setStyle(ButtonStyle.Secondary)
                );

                // Post request to shared LOA channel AND log to dept log channel
                try {
                    // Post to the shared panel channel (logChannelId from button)
                    const requestChannel = await client.channels.fetch(logChannelId).catch(() => null);
                    if (requestChannel?.isTextBased()) {
                        const msg = await requestChannel.send({
                            content: `<@&${deptConfig.roleId}>`,
                            embeds: [embed],
                            components: [row]
                        });
                        const resolvedLogChannelId = getLoaLogChannelId(department, deptConfig, interaction.guildId);
                        await LOA.findByIdAndUpdate(loa._id, { messageId: msg.id, channelId: logChannelId, logChannelId: resolvedLogChannelId || logChannelId });
                    }
                } catch (err) {
                    if (err.code === 50001) {
                        // Bot doesn't have access to that channel — DM the user instead
                        try {
                            await interaction.user.send({
                                embeds: [new EmbedBuilder()
                                    .setTitle('⚠️ LOA Request Received — Posting Issue')
                                    .setColor(0xF39C12)
                                    .setDescription(
                                        `Your LOA request was saved, but the bot couldn't post it to the staff channel ` +
                                        `due to a permissions issue.\n\n` +
                                        `Please contact a manager to let them know. Your request ID is: \`${loa._id}\``
                                    )
                                    .setTimestamp()
                                ]
                            });
                        } catch {}
                        console.error('[LOA] Missing Access on channel send — user notified via DM:', err.message);
                    } else {
                        console.error('Error posting LOA request:', err);
                    }
                }

                scheduleLOAReturnReminder(loa, client);
                await interaction.editReply({ content: "✅ Your LOA request has been submitted! You will be DM'd when it has been reviewed." });

            } catch (err) {
                console.error('Error in LOA form modal:', err);
                try { await interaction.editReply({ content: '❌ Error submitting LOA.' }); } catch {}
            }
            return;
        }

        if (interaction.customId.startsWith('loa_denymodal_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                const loaId = interaction.customId.replace('loa_denymodal_', '');
                const reason = interaction.fields.getTextInputValue('denyreason');
                const loa = await LOA.findById(loaId);
                if (!loa) return interaction.editReply({ content: '❌ LOA not found.' });
                await LOA.findByIdAndUpdate(loaId, { status: 'denied' });
                const user = await client.users.fetch(loa.userId);
                await user.send({ embeds: [new EmbedBuilder().setTitle('❌ Leave of Absence Denied').setDescription(`Hello, <@${loa.userId}>,\n\nWe regret to inform you that your **Leave of Absence** request has been **denied** at **Kavià Café**.\n\n> <:pink_pin:1166850035611353148> **Department →** *${loa.department || 'Unknown'}*\n> <:pink_pin:1166850035611353148> **Status →** *Denied ❌*\n> <:pink_pin:1166850035611353148> **Reason →** *${reason}*\n\n***Sincerely,***\n**${interaction.user.username}**\n**Kavià Café Staff Team**`).setColor(0xE74C3C).setTimestamp()] });
                try { await interaction.message.delete(); } catch {}
                try {
                    const loa2 = await LOA.findById(loaId);
                    const logChannel = await client.channels.fetch(loa2?.logChannelId || interaction.channel.id).catch(() => null);
                    if (logChannel?.isTextBased()) {
                        await logChannel.send({ embeds: [new EmbedBuilder()
                            .setTitle('❌ LOA Denied')
                            .setColor(0xE74C3C)
                            .addFields(
                                { name: '👤 User', value: `${user.tag} (${user.id})`, inline: true },
                                { name: '🏢 Department', value: loa.department || 'Unknown', inline: true },
                                { name: '👮 Denied By', value: interaction.user.tag, inline: true },
                                { name: '📝 Reason', value: reason }
                            )
                            .setFooter({ text: `LOA ID: ${loaId}` })
                            .setTimestamp()
                        ]});
                    }
                } catch (err) { console.error('Error posting LOA denial log:', err); }
                await interaction.editReply({ content: '✅ LOA denied and user notified.' });
            } catch (err) { console.error('Error denying LOA:', err); try { await interaction.editReply({ content: '❌ Error denying LOA.' }); } catch {} }
            return;
        }

        if (interaction.customId.startsWith('loa_moreinfomodal_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                const loaId = interaction.customId.replace('loa_moreinfomodal_', '');
                const moreInfo = interaction.fields.getTextInputValue('moreinfo');
                const loa = await LOA.findById(loaId);
                if (!loa) return interaction.editReply({ content: '❌ LOA not found.' });
                await LOA.findByIdAndUpdate(loaId, { status: 'denied' });
                const user = await client.users.fetch(loa.userId);
                await user.send({ embeds: [new EmbedBuilder().setTitle('❓ More Information Required').setDescription(`Hello, <@${loa.userId}>,\n\nThank you for submitting your **Leave of Absence** request. Before we can process it, we require some additional information.\n\n> <:pink_pin:1166850035611353148> **Department →** *${loa.department || 'Unknown'}*\n> <:pink_pin:1166850035611353148> **Information Needed →** *${moreInfo}*\n\nPlease resubmit your LOA using \`/loa\` with the additional information.\n\n***Sincerely,***\n**${interaction.user.username}**\n**Kavià Café Staff Team**`).setColor(0xF39C12).setTimestamp()] });
                try { await interaction.message.delete(); } catch {}
                try {
                    const loa3 = await LOA.findById(loaId);
                    const logChannel = await client.channels.fetch(loa3?.logChannelId || interaction.channel.id).catch(() => null);
                    if (logChannel?.isTextBased()) {
                        await logChannel.send({ embeds: [new EmbedBuilder()
                            .setTitle('❓ LOA More Info Requested')
                            .setColor(0xF39C12)
                            .addFields(
                                { name: '👤 User', value: `${user.tag} (${user.id})`, inline: true },
                                { name: '🏢 Department', value: loa.department || 'Unknown', inline: true },
                                { name: '👮 Requested By', value: interaction.user.tag, inline: true },
                                { name: '📝 Info Needed', value: moreInfo }
                            )
                            .setFooter({ text: `LOA ID: ${loaId}` })
                            .setTimestamp()
                        ]});
                    }
                } catch (err) { console.error('Error posting LOA more info log:', err); }
                await interaction.editReply({ content: '✅ More info requested and user notified.' });
            } catch (err) { console.error('Error requesting more info:', err); try { await interaction.editReply({ content: '❌ Error requesting more info.' }); } catch {} }
            return;
        }

        if (interaction.customId.startsWith('loa_extendmodal_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            try {
                const loaId = interaction.customId.replace('loa_extendmodal_', '');
                const extendTime = interaction.fields.getTextInputValue('extendtime');
                const newReturnDate = interaction.fields.getTextInputValue('newreturndate');
                const loa = await LOA.findById(loaId);
                if (!loa) return interaction.editReply({ content: '❌ LOA not found.' });
                const newDateParsed = new Date(newReturnDate.split('/').reverse().join('-'));
                if (isNaN(newDateParsed.getTime())) return interaction.editReply({ content: '❌ Invalid date format. Please use DD/MM/YY.' });

                // DM user that extension is pending review
                const user = await client.users.fetch(loa.userId);
                await user.send({ embeds: [new EmbedBuilder()
                    .setTitle('⏳ LOA Extension Requested')
                    .setDescription(`Hello, <@${loa.userId}>,\n\nYour **LOA Extension** request has been submitted and is pending approval from leadership.\n\n> <:pink_pin:1166850035611353148> **Extra Time Requested →** *${extendTime}*\n> <:pink_pin:1166850035611353148> **New Return Date →** *${newReturnDate}*\n\nYou will receive a DM once it has been reviewed.\n\n***Sincerely,***\n**Kavià Café Staff Team**`)
                    .setColor(0xF39C12).setTimestamp()
                ] });

                // Post to log channel for approval
                const { DEPARTMENTS } = require('./commands/departments');
                const deptConfig = loa.department ? DEPARTMENTS[loa.department] : null;
                const logChannelId = loa.logChannelId || deptConfig?.loaLogChannelId;
                if (logChannelId) {
                    const logChannel = await client.channels.fetch(logChannelId).catch(() => null);
                    if (logChannel?.isTextBased()) {
                        const row = new ActionRowBuilder().addComponents(
                            new ButtonBuilder().setCustomId(`loa_extaccept_${loaId}_${newReturnDate.replace(/\//g, '-')}`).setLabel('✅ Approve Extension').setStyle(ButtonStyle.Success),
                            new ButtonBuilder().setCustomId(`loa_extdeny_${loaId}`).setLabel('❌ Deny Extension').setStyle(ButtonStyle.Danger)
                        );
                        await logChannel.send({
                            embeds: [new EmbedBuilder()
                                .setTitle('⏳ LOA Extension Request')
                                .setColor(0xF39C12)
                                .addFields(
                                    { name: '👤 User', value: `${user.tag} (${user.id})`, inline: true },
                                    { name: '🏢 Department', value: loa.department || 'Unknown', inline: true },
                                    { name: '📅 Current Return Date', value: loa.returnDate || 'Unknown', inline: true },
                                    { name: '⏳ Extra Time Requested', value: extendTime, inline: true },
                                    { name: '📅 New Return Date', value: newReturnDate, inline: true }
                                )
                                .setFooter({ text: `LOA ID: ${loaId}` })
                                .setTimestamp()
                            ],
                            components: [row]
                        });
                    }
                }

                await interaction.editReply({ content: '✅ Extension request submitted! Leadership will review it shortly.' });
            } catch (err) { console.error('Error extending LOA:', err); try { await interaction.editReply({ content: '❌ Error submitting extension.' }); } catch {} }
            return;
        }

        if (interaction.customId.startsWith('loa_extaccept_')) {
            const parts = interaction.customId.replace('loa_extaccept_', '').split('_');
            const newReturnDate = parts[parts.length - 1].replace(/-/g, '/');
            const loaId = parts.slice(0, -1).join('_');
            try {
                const loa = await LOA.findById(loaId);
                if (!loa) return interaction.reply({ content: '❌ LOA not found.', flags: 64 });
                if (!await hasStaffRole(interaction.user.id, loa.department)) return interaction.reply({ content: '❌ You do not have permission.', flags: 64 });
                const newDateParsed = new Date(newReturnDate.split('/').reverse().join('-'));
                await LOA.findByIdAndUpdate(loaId, { status: 'approved', returnDate: newReturnDate, returnDateParsed: newDateParsed, returnReminderSent: false });
                const updatedLoa = await LOA.findById(loaId);
                scheduleLOAReturnReminder(updatedLoa, client);
                const user = await client.users.fetch(loa.userId);
                await user.send({ embeds: [new EmbedBuilder()
                    .setTitle('✅ LOA Extension Approved')
                    .setDescription(`Hello, <@${loa.userId}>,\n\nYour **LOA Extension** has been **approved**!\n\n> <:pink_pin:1166850035611353148> **New Return Date →** *${newReturnDate}*\n\n***Sincerely,***\n**${interaction.user.username}**\n**Kavià Café Staff Team**`)
                    .setColor(0x2ECC71).setTimestamp()
                ] });
                try { await interaction.message.delete(); } catch {}
                const logChannel = await client.channels.fetch(loa.logChannelId || interaction.channel.id).catch(() => null);
                if (logChannel?.isTextBased()) {
                    await logChannel.send({ embeds: [new EmbedBuilder()
                        .setTitle('✅ LOA Extension Approved')
                        .setColor(0x2ECC71)
                        .addFields(
                            { name: '👤 User', value: `${user.tag} (${user.id})`, inline: true },
                            { name: '🏢 Department', value: loa.department || 'Unknown', inline: true },
                            { name: '👮 Approved By', value: interaction.user.tag, inline: true },
                            { name: '📅 New Return Date', value: newReturnDate, inline: true }
                        )
                        .setFooter({ text: `LOA ID: ${loaId}` })
                        .setTimestamp()
                    ]});
                }
            } catch (err) { console.error('Error approving LOA extension:', err); try { await interaction.reply({ content: '❌ Error approving extension.', flags: 64 }); } catch {} }
            return;
        }

        if (interaction.customId.startsWith('loa_extdeny_')) {
            const loaId = interaction.customId.replace('loa_extdeny_', '');
            try {
                const loa = await LOA.findById(loaId);
                if (!loa) return interaction.reply({ content: '❌ LOA not found.', flags: 64 });
                if (!await hasStaffRole(interaction.user.id, loa.department)) return interaction.reply({ content: '❌ You do not have permission.', flags: 64 });
                try { await interaction.message.delete(); } catch {}
                const user = await client.users.fetch(loa.userId);
                await user.send({ embeds: [new EmbedBuilder()
                    .setTitle('❌ LOA Extension Denied')
                    .setDescription(`Hello, <@${loa.userId}>,\n\nUnfortunately your **LOA Extension** request has been **denied**.\n\nYour original return date of **${loa.returnDate}** remains unchanged.\n\n***Sincerely,***\n**${interaction.user.username}**\n**Kavià Café Staff Team**`)
                    .setColor(0xE74C3C).setTimestamp()
                ] });
                const logChannel = await client.channels.fetch(loa.logChannelId || interaction.channel.id).catch(() => null);
                if (logChannel?.isTextBased()) {
                    await logChannel.send({ embeds: [new EmbedBuilder()
                        .setTitle('❌ LOA Extension Denied')
                        .setColor(0xE74C3C)
                        .addFields(
                            { name: '👤 User', value: `${user.tag} (${user.id})`, inline: true },
                            { name: '🏢 Department', value: loa.department || 'Unknown', inline: true },
                            { name: '👮 Denied By', value: interaction.user.tag, inline: true },
                            { name: '📅 Original Return Date', value: loa.returnDate || 'Unknown', inline: true }
                        )
                        .setFooter({ text: `LOA ID: ${loaId}` })
                        .setTimestamp()
                    ]});
                }
                await interaction.reply({ content: '✅ Extension denied and user notified.', flags: 64 });
            } catch (err) { console.error('Error denying LOA extension:', err); try { await interaction.reply({ content: '❌ Error denying extension.', flags: 64 }); } catch {} }
            return;
        }

        // ========== APP BUILDER — setup/open modals ==========
        if (interaction.customId.startsWith('absetup_modal_') ||
            interaction.customId.startsWith('abopen_modal_')) {
            if (await handleBuilderInteraction(interaction, client)) return;
        }

        // ========== APPLICATION OPEN — manual channel ID modal ==========
        if (interaction.customId.startsWith('appopen_manualch_')) {
            await require('./commands/application').handleOpenManualChannel(interaction);
            return;
        }

        // ========== APPLICATION OPEN — redirect channel manual modal ==========
        if (interaction.customId.startsWith('appopen_manualredirectch_')) {
            await require('./commands/application').handleOpenManualRedirectChannel(interaction);
            return;

        // ========== APPLICATION OPEN — close date modal ==========
        } if (interaction.customId.startsWith('appopen_closedatemodal_')) {
            await require('./commands/application').handleOpenCloseDateModal(interaction);
            return;
        }

        // ========== APPLICATION OPEN — attach to existing message modal ==========
        if (interaction.customId.startsWith('appopen_attachmsg_')) {
            await require('./commands/application').handleOpenAttachMessage(interaction);
            return;
        }

        // ========== APPLICATION DECLINE MODAL ==========
        // ── 🔁 Offer another position: send it ──
        if (interaction.customId.startsWith('app_offermodal_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            const [subId, key] = interaction.customId.replace('app_offermodal_', '').split('_');
            const { AppSubmission } = require('./db');
            const sub = await AppSubmission.findById(subId).catch(() => null);
            if (!sub) return interaction.editReply({ content: '❌ Application not found.' });
            if (!OPEN_APP_STATUSES.includes(sub.status)) return interaction.editReply({ content: `❌ This application was already **${sub.status}**.` });
            const { appResult } = require('./commands/appbuilder');
            const get = id => { try { return (interaction.fields.getTextInputValue(id) || '').trim(); } catch { return ''; } };
            const tier = OFFER_TIERS[key];
            const positionName = tier ? tier.name : get('position');
            if (!positionName) return interaction.editReply({ content: '❌ Type the position name.' });
            const about = tier ? tier.about : get('about');
            const note = get('note');
            const staff = appResult.staffVars(interaction);
            sub.offer = { tier: key, formName: positionName, about: about || null, byId: interaction.user.id, byTag: interaction.user.tag,
                note: note || null, at: new Date(), status: 'pending', staff };
            await AppSubmission.updateOne({ _id: sub._id }, { offer: sub.offer });

            const embed = new EmbedBuilder().setColor(0x9b59b6).setTitle(`🔁 We'd like to offer you a different position`)
                .setDescription(`Thanks for applying for **${sub.formName}**! After reviewing your application, we'd like to offer you **${positionName}** instead.`)
                .setTimestamp();
            if (about) embed.addFields({ name: `📋 About ${positionName}`.slice(0, 256), value: about.slice(0, 1024) });
            if (note) embed.addFields({ name: `💬 From ${staff.staffName || interaction.user.username}`.slice(0, 256), value: note.slice(0, 1024) });
            embed.addFields({ name: 'What now?', value: `Press **Accept** to take the **${positionName}** position, or **No thanks** to keep your **${sub.formName}** application in review.` });
            const payload = { embeds: [embed], components: [new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`app_offeryes_${sub._id}`).setLabel(`Accept ${positionName}`.slice(0, 80)).setEmoji('✅').setStyle(ButtonStyle.Success),
                new ButtonBuilder().setCustomId(`app_offerno_${sub._id}`).setLabel('No thanks').setEmoji('❌').setStyle(ButtonStyle.Secondary))] };

            let where = 'none', channelId = null;
            const ticket = await appResult.findApplicantTicketChannel(client, sub.userId, null, sub);
            if (ticket && await ticket.send({ content: `<@${sub.userId}>`, allowedMentions: { users: [sub.userId] }, ...payload }).catch(() => null)) { where = 'ticket'; channelId = ticket.id; }
            else {
                const user = await client.users.fetch(sub.userId).catch(() => null);
                if (user && await user.send(payload).catch(() => null)) where = 'dm';
            }
            await refreshAppReviewRow(client, sub);
            await noteOnAppLog(client, sub, { content: `🔁 **${interaction.user.tag}** offered <@${sub.userId}> **${positionName}** instead — waiting on their answer.` });
            return interaction.editReply({ content: where === 'none'
                ? `⚠️ Offer saved, but I couldn't reach <@${sub.userId}> — no linked ticket and their DMs are closed. Let them know another way.`
                : `✅ Offered **${positionName}** to <@${sub.userId}> — ${where === 'ticket' ? `posted in their ticket <#${channelId}>` : 'sent to their DMs'}.` });
        }

        // ── ⭐ Likely hire / 🚫 Likely deny — reason submitted ──
        if (interaction.customId.startsWith('app_leanmodal_')) {
            const [, , kind, subId] = interaction.customId.split('_');
            const deny = kind === 'deny';
            const { AppSubmission } = require('./db');
            const sub = await AppSubmission.findById(subId).catch(() => null);
            if (!sub) return interaction.reply({ content: '❌ Submission not found.', flags: 64 });
            if (!['pending', 'ticket_sent', 'ticket_opened'].includes(sub.status)) return interaction.reply({ content: `❌ This application was already **${sub.status}**.`, flags: 64 });
            const reason = (interaction.fields.getTextInputValue('reason') || '').trim().slice(0, 400) || null;
            const me = interaction.user, now = new Date();
            // Marking one clears the other
            if (deny) { Object.assign(sub, { denyBy: me.id, denyByTag: me.username, denyAt: now, denyReason: reason, likelyBy: null, likelyByTag: null, likelyAt: null, likelyReason: null }); }
            else { Object.assign(sub, { likelyBy: me.id, likelyByTag: me.username, likelyAt: now, likelyReason: reason, denyBy: null, denyByTag: null, denyAt: null, denyReason: null }); }
            await sub.save();
            const mid = sub.logMessageIds?.[sub.logMessageIds.length - 1] || sub.logMessageId;
            const ch = sub.logChannelId ? await client.channels.fetch(sub.logChannelId).catch(() => null) : null;
            const msg = ch && mid ? await ch.messages.fetch(mid).catch(() => null) : null;
            if (msg) await msg.edit(leanPayload(msg, sub)).catch(err => console.error('[apps] lean update failed:', err.message));
            refreshAppQueue(client, sub.logChannelId);
            let text = deny ? `🚫 Marked <@${sub.userId}> as a **likely deny**.` : `⭐ Marked <@${sub.userId}> as a **likely hire**.`;
            const prog = await hiringProgress(sub.formId).catch(() => null);
            if (prog) text += '\n' + (prog.picked > prog.goal ? `⚠️ That's **${prog.picked}** likely hires for **${prog.goal}** spot${prog.goal === 1 ? '' : 's'} on **${prog.formName}** — you may want to narrow it down.`
                : prog.picked === prog.goal ? `🎯 All **${prog.goal}** spot${prog.goal === 1 ? '' : 's'} on **${prog.formName}** are picked!${prog.others ? ` The other **${prog.others}** waiting can be declined or offered another position.` : ''}`
                : `⭐ **${prog.picked}/${prog.goal}** picked for **${prog.formName}**.`);
            return interaction.reply({ content: text, flags: 64, allowedMentions: { parse: [] } });
        }

        if (interaction.customId.startsWith('app_passmodal_') || interaction.customId.startsWith('app_declinemodal_')) {
            await interaction.deferReply({ flags: 64 }).catch(() => {});
            const accepting = interaction.customId.startsWith('app_passmodal_');
            try {
                const subId = interaction.customId.replace(accepting ? 'app_passmodal_' : 'app_declinemodal_', '');
                const { AppSubmission, AppForm } = require('./db');
                const { appResult } = require('./commands/appbuilder');

                const sub = await AppSubmission.findById(subId);
                if (!sub) return interaction.editReply({ content: '❌ Submission not found.' });
                if (!['pending', 'ticket_sent', 'ticket_opened'].includes(sub.status)) return interaction.editReply({ content: `❌ This application was already **${sub.status}**.` });
                const form = await AppForm.findById(sub.formId).catch(() => null);

                const reason = accepting ? null : interaction.fields.getTextInputValue('reason');
                const { text } = appResult.smartFixTemplate(interaction.fields.getTextInputValue('text'), accepting ? 'accepted' : 'declined');
                const { links, errors } = appResult.parseResultLinks(interaction.fields.getTextInputValue('links'));
                await appResult.improveLinkLabels(client, links);

                await AppSubmission.findByIdAndUpdate(subId, accepting
                    ? { status: 'passed', passedBy: interaction.user.id, passedAt: new Date() }
                    : { status: 'declined', declineReason: reason, declinedBy: interaction.user.id, declinedAt: new Date() });

                // Update the log post (every part of it) + the queue
                if (!sub.logMessageIds?.length && !sub.logMessageId && interaction.message?.id) sub.logMessageId = interaction.message.id;
                await markAppDecided(client, sub, { status: accepting ? 'passed' : 'declined', byTag: interaction.user.tag, reason });

                // Post in their ticket (or DM if they don't have one)
                const result = await appResult.deliverAppResult(client, {
                    type: accepting ? 'accepted' : 'declined',
                    form, userId: sub.userId, text, links, sub,
                    vars: { userId: sub.userId, username: sub.userTag, form: sub.formName, reason, groupName: appResult.getGroupName(form, sub.answers), ...appResult.staffVars(interaction) },
                });

                // Accepted but not in the Roblox group yet → send them a Join button, and watch for them joining
                let groupWarn = '';
                if (accepting && sub.roblox?.id) {
                    const g = await checkKaviaGroup(sub.roblox.id);
                    if (g && !g.inGroup) {
                        const sent = await sendJoinGroupNudge(client, sub);
                        await AppSubmission.updateOne({ _id: sub._id }, { waitingGroupJoin: true, waitingGroupSince: new Date() });
                        groupWarn = `\n👥 **${sub.roblox.username}** isn't in the Kavià Café Roblox group yet. ${sent ? 'They were sent a **Join the group** button' : 'I couldn\'t message them a Join button (DMs closed), so remind them'} — I'll post in this channel when they join so they can be ranked.`;
                    }
                }

                await interaction.editReply({ content:
                    `${accepting ? '✅ Application passed.' : '✅ Application declined (they can resubmit once).'} ${appResult.describeDelivery(result)}` + groupWarn +
                    (errors.length ? `\n⚠️ Some links were skipped:\n${errors.join('\n')}` : '') });

                // Passed → ask if they want to rank them in the Roblox group too
                if (accepting) {
                    const offer = await buildRankOffer(client, sub, interaction.user.id).catch(err => { console.error('[rank offer]', err.message); return null; });
                    if (offer) await interaction.followUp({ ...offer, flags: 64 }).catch(() => {});
                }
            } catch (err) {
                console.error('Error reviewing application:', err);
                try { await interaction.editReply({ content: `❌ Error ${accepting ? 'passing' : 'declining'} application.` }); } catch {}
            }
            return;
        }

        return;
    }

    } catch (err) {
        if (err.code === 10062) {
            // Interaction expired — Discord's 3-second window passed, nothing we can do
            console.warn('[interaction] Expired interaction (10062), ignoring.');
            return;
        }
        console.error('❌ Uncaught error in interactionCreate:', err);
    }
});

client.on('guildMemberRemove', async member => {
    try {
        const openTickets = await Ticket.find({
            userId: member.id,
            serverId: member.guild.id,
            status: { $in: ['open', 'claimed'] }
        });

        for (const ticket of openTickets) {
            try {
                const channel = await member.guild.channels.fetch(ticket.channelId).catch(() => null);
                if (!channel) continue;

               await channel.send({
                    embeds: [new EmbedBuilder()
                        .setTitle('🚪 Ticket Creator Left the Server')
                        .setDescription(`**${member.user.tag}** has left the server.\n\nThis ticket was opened by them. A staff member can close it below if it is no longer needed.`)
                        .setColor(0xE74C3C)
.setImage('https://cdn.discordapp.com/attachments/620024668673409069/1521631185749676152/w2jpc0AAAAGSURBVAMAewXVEO1vryYAAAAASUVORK5CYII.png?ex=6a4588f9&is=6a443779&hm=bfb9a11c7f931f578c72ebf81c51e1729549c85803af6ff9e384ea18fc909295&')
                        .addFields(
                            { name: '🔖 Case ID', value: `#${ticket.caseId}`, inline: true },
                            { name: '📂 Category', value: ticket.category, inline: true },
                            { name: '👤 Creator', value: `${member.user.tag} (${member.id})`, inline: true }
                        )
                        .setFooter({ text: 'Kavià Café • Ticket System' })
                        .setTimestamp()
                    ],
                    components: [new ActionRowBuilder().addComponents(
                        new ButtonBuilder()
                            .setCustomId(`ticket_closeleft_${ticket.caseId}`)
                            .setLabel('🔒 Close Ticket — Creator Left')
                            .setStyle(ButtonStyle.Danger)
                    )]
                });
            } catch (err) { console.error(`Error notifying ticket ${ticket.caseId} of member leave:`, err); }
        }
    } catch (err) { console.error('Error handling guildMemberRemove for tickets:', err); }

    // Track Discord leaves for weekly stats
    if (member.guild.id === MOD_REPORT_GUILD_ID) {
        weeklyDiscordLeaves++;
    }

    // Alliance role - if they left alliance server remove role in main
    try {
        if (member.guild.id === ALLIANCE_SERVER_ID) {
            const mainGuild = await client.guilds.fetch(MOD_REPORT_GUILD_ID).catch(() => null);
            if (mainGuild) {
                const mainMember = await mainGuild.members.fetch(member.id).catch(() => null);
                if (mainMember && mainMember.roles.cache.has(ALLIANCE_ROLE_ID)) {
                    await mainMember.roles.remove(ALLIANCE_ROLE_ID).catch(() => {});
                }
            }
        }
    } catch (err) { console.error('Error handling alliance role on member leave:', err); }
});

client.on('messageCreate', async message => {
    if (message.author.bot) return;

    // Roblox username replies for staff pay (only DMs that look like a username, from someone we asked)
    if (!message.guild) {
        try { if (await client.commands.get('pay-calculate')?.handleDM(message, client)) return; }
        catch (err) { console.error('[staffpay] DM handling failed:', err); }
    }

    // Verification — DM question answers and channel-format submissions
    if (await handleVerificationMessage(message, client).catch(() => false)) return;

    // Giveaway message tracking
    try {
        const { activeGiveaways } = require('./commands/giveaway');
        for (const [gwId, gw] of activeGiveaways.entries()) {
            // Counts messages in ANY channel of the giveaway's server (not just the giveaway channel)
            if (!gw.ended && gw.participants.has(message.author.id) &&
                message.guildId === gw.config.guildId) {
                const newCount = (gw.participants.get(message.author.id) || 0) + 1;
                gw.participants.set(message.author.id, newCount);
                // Throttle DB writes: only persist every 5 messages to reduce load
                if (newCount % 5 === 0 || newCount === gw.config.requiredMessages) {
                    try {
                        const { Giveaway } = require('./db');
                        await Giveaway.findOneAndUpdate(
                            { giveawayId: gwId, 'participants.userId': message.author.id },
                            { $set: { 'participants.$.msgCount': newCount } }
                        );
                    } catch (dbErr) { console.error('[giveaway] DB msgCount update error:', dbErr); }
                }
            }
        }
    } catch (err) { /* giveaway command not loaded yet */ }

    // Track total messages in main server for weekly stats
    if (message.guild && message.guild.id === MOD_REPORT_GUILD_ID) {
        weeklyTotalMessages++;
    }

    // Staff message tracking for mod report
    if (message.guild && message.guild.id === MOD_REPORT_GUILD_ID) {
        try {
            const member = message.guild.members.cache.get(message.author.id) ||
                           await message.guild.members.fetch(message.author.id).catch(() => null);
            if (member && member.roles.cache.has(STAFF_ROLE_ID)) {
                const { MessageLog } = require('./db');
                const weekStart = getWeekStart();
                const W = 7 * 24 * 60 * 60 * 1000;
                const oneAgo = new Date(weekStart.getTime() - W), twoAgo = new Date(weekStart.getTime() - 2 * W);
                const wsd = { $ifNull: ['$weekStartDate', new Date(0)] };
                const newWeek = { $lt: [wsd, weekStart] };
                // First message of a new week → shift this week into "last week" (and last into "the week before")
                await MessageLog.findOneAndUpdate(
                    { userId: message.author.id, guildId: MOD_REPORT_GUILD_ID },
                    [{ $set: {
                        prevWeekCount: { $cond: [newWeek,
                            { $switch: { branches: [
                                { case: { $eq: [wsd, oneAgo] }, then: { $ifNull: ['$lastWeekCount', 0] } },
                                { case: { $eq: [wsd, twoAgo] }, then: { $ifNull: ['$weeklyCount', 0] } },
                            ], default: 0 } },
                            { $ifNull: ['$prevWeekCount', 0] }] },
                        lastWeekCount: { $cond: [newWeek,
                            { $cond: [{ $eq: [wsd, oneAgo] }, { $ifNull: ['$weeklyCount', 0] }, 0] },
                            { $ifNull: ['$lastWeekCount', 0] }] },
                        weeklyCount: { $cond: [newWeek, 1, { $add: [{ $ifNull: ['$weeklyCount', 0] }, 1] }] },
                        allTimeCount: { $add: [{ $ifNull: ['$allTimeCount', 0] }, 1] },
                        userTag: message.author.tag,
                        lastActiveAt: '$$NOW',
                        weekStartDate: weekStart,
                    } }],
                    { upsert: true, updatePipeline: true }   // Mongoose 9 needs this for [ ... ] updates
                ).catch(async err => {
                    // Older MongoDB without pipeline updates → plain count so tracking never stops
                    console.error('[staff msg tracking] rollover update failed, using simple count:', err.message);
                    await MessageLog.findOneAndUpdate(
                        { userId: message.author.id, guildId: MOD_REPORT_GUILD_ID },
                        { $inc: { weeklyCount: 1, allTimeCount: 1 }, $set: { userTag: message.author.tag, lastActiveAt: new Date(), weekStartDate: weekStart } },
                        { upsert: true }
                    );
                });
            }
        } catch (err) { console.error('Error tracking message:', err); }
    }

    if (message.channel.type === 1) {
        // ── App Builder DM flow ──
        if (await handleBuilderMessage(message, client)) return;

        // ── Application DM flow ──
        const { pendingDMs, parseQuestion } = require('./commands/application');
        const appSession = pendingDMs.get(message.author.id);
        if (appSession) {
            if (message.content.toLowerCase() === 'cancel') {
                pendingDMs.delete(message.author.id);
                await clearAppDMSession(message.author.id);
                await message.reply('❌ Application cancelled.');
                return;
            }

            // Last step: their Roblox username
            if (appSession.state === 'roblox') {
                const rbx = await robloxCheck(message.content);
                if (!rbx) {
                    await message.reply({ content: `❌ I couldn't find a Roblox account called **${message.content.slice(0, 40)}**. Check the spelling and type your exact Roblox **username** (not your display name).`, allowedMentions: { repliedUser: false } });
                    return;
                }
                await finishAppRobloxStep(message.author.id, appSession, { ...rbx, source: 'asked' }, p => message.reply(p));
                return;
            }

            // Ignore typed messages when the session is waiting for a button click
            if (appSession.state === 'intro' || appSession.state === 'review') {
                await message.reply({ content: '👆 Please use the buttons above to continue.', allowedMentions: { repliedUser: false } });
                return;
            }

            // If current question is a button type, ignore typed messages
            const currentQ = parseQuestion(appSession.questions[appSession.questionIndex]);
            if (currentQ.type !== 'text') {
                await message.reply({ content: '👆 Please use the buttons above to answer this question.', allowedMentions: { repliedUser: false } });
                return;
            }

            // Enforce minimum word count for text questions
            const minWordsRequired = (appSession.minWords || [])[appSession.questionIndex] || 0;
            if (minWordsRequired > 0) {
                const wordCount = message.content.trim().split(/\s+/).filter(Boolean).length;
                if (wordCount < minWordsRequired) {
                    await message.reply({ content: `⚠️ Your answer is too short! This question requires at least **${minWordsRequired} word${minWordsRequired !== 1 ? 's' : ''}**. You wrote ${wordCount}. Please try again.`, allowedMentions: { repliedUser: false } });
                    return;
                }
            }

            // ⏱️ How long this answer took (for the 🤖 AI check)
            if (!appSession.timings) appSession.timings = [];
            appSession.timings[appSession.questionIndex] = appSession.askedAt ? Math.max(0, message.createdTimestamp - appSession.askedAt) : 0;
            appSession.answers.push(message.content);
            const nextIndex = appSession.questionIndex + 1;

            if (nextIndex < appSession.questions.length) {
                // More questions
                appSession.questionIndex = nextIndex;
                appSession.askedAt = Date.now();
                pendingDMs.set(message.author.id, appSession);
                await saveAppDMSession(message.author.id, appSession);
                const nextQ = parseQuestion(appSession.questions[nextIndex]);
                const nextMinW = (appSession.minWords || [])[nextIndex] || 0;
                const nextHint = (appSession.hints   || [])[nextIndex] || null;
                let components = [];
                if (nextQ.type === 'scale') {
                    components = [
                        new ActionRowBuilder().addComponents(...[1,2,3,4,5].map(n => new ButtonBuilder().setCustomId(`app_dmscale_${message.author.id}_${n}`).setLabel(`${n}`).setStyle(ButtonStyle.Secondary))),
                        new ActionRowBuilder().addComponents(...[6,7,8,9,10].map(n => new ButtonBuilder().setCustomId(`app_dmscale_${message.author.id}_${n}`).setLabel(`${n}`).setStyle(ButtonStyle.Secondary)))
                    ];
                } else if (nextQ.type === 'choice') {
                    components = [new ActionRowBuilder().addComponents(
                        ...nextQ.choices.map((c, i) => new ButtonBuilder().setCustomId(`app_dmchoice_${message.author.id}_${i}`).setLabel(c).setStyle(ButtonStyle.Primary))
                    )];
                }
                let nextDesc = `**Question ${nextIndex + 1} of ${appSession.questions.length}:**\n${nextQ.display}`;
                if (nextHint) nextDesc += `\n\n💡 *${nextHint}*`;
                if (nextMinW) nextDesc += `\n\n📏 *Minimum ${nextMinW} word${nextMinW !== 1 ? 's' : ''} required.*`;
                const embed = new EmbedBuilder()
                    .setTitle(`📝 ${appSession.formName}${appSession.isResubmit ? ' (Resubmission)' : ''}`)
                    .setColor(appSession.isResubmit ? 0xe67e22 : 0x5865f2)
                    .setDescription(nextDesc)
                    .setFooter({ text: nextQ.type === 'text' ? 'Type your answer below. Type "cancel" to cancel.' : 'Click a button to answer. Type "cancel" to cancel.' });
                await message.reply({ embeds: [embed], components });
            } else {
                // All answered — confirm their Roblox account (if needed), then show review
                if (await appRobloxStep(message.author.id, appSession, p => message.reply(p))) return;
                appSession.state = 'review';
                pendingDMs.set(message.author.id, appSession);
                await saveAppDMSession(message.author.id, appSession);
                await sendAppReview(message.author.id, appSession, p => message.reply(p));
            }
            return;
        }

        const trainingSession = activeSessions.get(message.author.id);
        if (trainingSession && trainingSession.awaitingAgeVerif) {
            trainingSession.lastAgeVerifContent = message.content || '[Attachment]';
            if (trainingSession.ageVerifLogMessageId) {
                try { await message.react('⏳'); } catch {}
                return;
            }
            try {
                // Age verif channel per department — explicit map so the right
                // channel is used regardless of which deptConfig is on the session.
                const AGE_VERIF_CHANNELS = {
                    'Human Resources': '1496259091935399956',
                    'Mod':             '1485349514486480947',
                    'SHR':             '1493725407332139179'
                };
                const ageVerifChannelId = AGE_VERIF_CHANNELS[trainingSession.department]
                    || trainingSession.deptConfig?.logChannelId;
                if (!ageVerifChannelId) {
                    console.error('[ageVerif] No log channel for dept:', trainingSession.department, JSON.stringify(trainingSession.deptConfig));
                    try { await message.react('❌'); } catch {}
                    try { await message.reply({ content: '⚠️ Could not forward your verification — please contact a staff member directly.', allowedMentions: { repliedUser: false } }); } catch {}
                    return;
                }
                console.log(`[ageVerif] Posting to channel ${ageVerifChannelId} for dept ${trainingSession.department}`);
                const logChannel = await client.channels.fetch(ageVerifChannelId);
                if (logChannel?.isTextBased()) {
                    const verifyRow = new ActionRowBuilder().addComponents(
                        new ButtonBuilder().setCustomId(`st_ageverif_accept_${message.author.id}`).setLabel('✅ Accept').setStyle(ButtonStyle.Success),
                        new ButtonBuilder().setCustomId(`st_ageverif_deny_${message.author.id}`).setLabel('❌ Deny').setStyle(ButtonStyle.Danger)
                    );
                    const logEmbed = new EmbedBuilder()
                        .setTitle('🪪 Age Verification Submission')
                        .setColor(0x3498DB)
                        .addFields(
                            { name: '👤 Trainee', value: `<@${message.author.id}> (${message.author.id})` },
                            { name: '🏢 Department', value: trainingSession.department },
                            { name: '📖 Training', value: trainingSession.training || 'Unknown' },
                            { name: '📝 Message', value: message.content || '*No text*' }
                        )
                        .setTimestamp();
                    if (message.attachments.size > 0) {
                        const attachment = message.attachments.first();
                        logEmbed.setImage(attachment.url);
                        logEmbed.addFields({ name: '🖼️ Attachment', value: attachment.url });
                        trainingSession.lastAgeVerifContent = attachment.url;
                    }
                    const logMsg = await logChannel.send({ content: `<@&${trainingSession.deptConfig.pingRoleId}>`, embeds: [logEmbed], components: [verifyRow] });
                    trainingSession.ageVerifLogMessageId = logMsg.id;
                    trainingSession.ageVerifLogChannelId = logChannel.id;
                    try {
                        await message.reply({ content: '✅ Your age verification has been submitted! Please wait for a staff member to review it. This can take up to **24–48 hours**.', allowedMentions: { repliedUser: false } });
                    } catch {}
                }
            } catch (err) {
                console.error('[ageVerif] Error logging age verif submission:', err);
                console.error('[ageVerif] deptConfig:', JSON.stringify(trainingSession.deptConfig));
                // Notify the trainee something went wrong rather than silently failing
                try { await message.react('❌'); } catch {}
                try { await message.reply({ content: '⚠️ There was an issue forwarding your verification. Please contact a staff member directly.', allowedMentions: { repliedUser: false } }); } catch {}
            }
            return;
        }
     const logChannelId = client.dmLogChannels?.get(message.author.id) || '1462580398935642144';
        const timestamp = `<t:${Math.floor(Date.now() / 1000)}:F>`;
        try { await message.react('✅'); } catch (err) { console.error('Failed to react to user DM:', err); }
        const userReplyEmbed = new EmbedBuilder()
            .setColor(0x3498DB).setTitle('💬 **DM Received**')
            .addFields(
                { name: '📤 From (User)', value: `${message.author.tag} (${message.author.id})` },
                { name: '📥 To (Bot)', value: `${client.user.tag}` },
                { name: '📝 Message', value: message.content || '*No text content*' },
                { name: '🕒 Date & Time', value: timestamp }
            )
            .setFooter({ text: 'Kavia Cafe • DM Logs' });
        const replyRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`dmreply_${message.author.id}`)
                .setLabel('💬 Reply')
                .setStyle(ButtonStyle.Primary)
        );
        try {
            const logChannel = await client.channels.fetch(logChannelId);
            if (logChannel) await logChannel.send({ embeds: [userReplyEmbed], components: [replyRow] });
        } catch (err) { console.error('Error logging user DM:', err); }
    }
});

client.once('clientReady', async () => {
    console.log(`✅ Ready event fired!`);

    client.user.setPresence({
        activities: [{ name: 'Watching over the Kavià Café Staff Team', type: 3 }],
        status: 'online'
    });
    console.log('✅ Default status set');

    // Staff pay: 2-week Roblox group payout reminders
    try { client.commands.get('pay-calculate')?.startFollowUpLoop(client); } catch (err) { console.error('[staffpay] follow-up loop failed to start:', err); }

    const rest = new REST({ version: '10' }).setToken(process.env.TOKEN);

    try {
        await rest.put(Routes.applicationCommands(client.user.id), { body: [] });
        console.log('✅ Cleared global commands');
    } catch (err) {
        console.error('❌ Failed to clear global commands:', err.message);
    }

    console.log(`✅ Guild cache size: ${client.guilds.cache.size}`);
    console.log(`✅ Starting guild registration loop...`);

    for (const guild of client.guilds.cache.values()) {
        try {
            await rest.put(Routes.applicationGuildCommands(client.user.id, guild.id), { body: cmds });
            console.log(`✅ Commands registered in guild: ${guild.name}`);
        } catch (err) {
            console.error(`❌ Failed in guild ${guild.name}:`, err.message);
        }
    }

  console.log(`✅ Guild registration complete`);

    // Leave any unauthorized guilds
    for (const guild of client.guilds.cache.values()) {
        if (!ALLOWED_GUILD_IDS.has(guild.id)) {
            console.log(`⚠️ Leaving unauthorized guild: ${guild.name} (${guild.id})`);
            await guild.leave().catch(() => {});
        }
    }

   client.user.setPresence({
        activities: [{ name: 'Watching over the Kavià Café Staff Team', type: 3 }],
        status: 'online'
    });

    const { scheduleReminder } = require('./commands/remind');
    const pendingReminders = await Reminder.find({ fireAt: { $gt: new Date() } });
    for (const reminder of pendingReminders) scheduleReminder(reminder, client);
    console.log(`✅ Reloaded ${pendingReminders.length} pending reminders`);
    await restoreSessions();
    await restoreTrainingSessions(client);
    await restoreAppDMSessions();
    await cleanupStaleSessions();
    setInterval(cleanupStaleSessions, 60 * 60 * 1000);
    // Small delay so all guilds are cached before we try to post the panel
    await new Promise(r => setTimeout(r, 3000));
    await postOrUpdateSessionInfoPanel().then(() => console.log('✅ Session info panel posted/updated')).catch(err => console.error('[sessionInfoPanel] startup error:', err));

    // ── Verification one-time setup pings (once per server, never repeats) ───
    // Maps guildId → bot perms role ID for each server
    const BOT_PERMS_ROLE_MAP = {
        '1370892833182974035': '1493354187109433434', // Kavià Cafe (main)
        '1434556801096876034': process.env.BOT_PERMS_ROLE_ID || '1493354187109433434',
        '1229426371592327250': process.env.BOT_PERMS_ROLE_ID || '1493354187109433434',
        '1385081586285940796': process.env.BOT_PERMS_ROLE_ID || '1493354187109433434',
        '1372680943592280217': process.env.BOT_PERMS_ROLE_ID || '1493354187109433434',
        '1313780438061420584': process.env.BOT_PERMS_ROLE_ID || '1493354187109433434',
        '1462152073478017243': process.env.BOT_PERMS_ROLE_ID || '1493354187109433434',
        '1301333604315561994': process.env.BOT_PERMS_ROLE_ID || '1493354187109433434',
        '1417973638346309653': process.env.BOT_PERMS_ROLE_ID || '1493354187109433434',
    };
    sendOneTimePings(client, BOT_PERMS_ROLE_MAP).catch(err => console.error('[verify] one-time ping error:', err));

    // ── Fire pending session Remind Me reminders every minute ────────────────
    async function fireSessionReminders() {
        try {
            const due = await SessionReminder.find({ fired: false, fireAt: { $lte: new Date() } });
            for (const r of due) {
                await SessionReminder.findByIdAndUpdate(r._id, { fired: true });
                const session = await Session.findById(r.sessionId).catch(() => null);
                if (!session) continue;
                const ts = Math.floor(new Date(session.sessionFireAt).getTime() / 1000);
                const isNow = r.when === 'ontime';
                const { EmbedBuilder } = require('discord.js');
                const reminderEmbed = new EmbedBuilder()
                    .setColor(isNow ? 0xe74c3c : 0x5865f2)
                    .setTitle(isNow ? '⏰ Session Starting Now!' : '🔔 Upcoming Session Reminder')
                    .setDescription(
                        isNow
                            ? `Your **${session.shiftType || 'Regular Shift'}** session is starting **right now!**\n> Scheduled for <t:${ts}:F>`
                            : `Your **${session.shiftType || 'Regular Shift'}** session is coming up!\n> Starts <t:${ts}:R> (<t:${ts}:F>)`
                    )
                    .setFooter({ text: 'Kavià Café Staff Bot' })
                    .setTimestamp();
                const payload = { content: `<@${r.userId}>`, embeds: [reminderEmbed] };
                try {
                    if (r.how === 'dm') {
                        const user = await client.users.fetch(r.userId);
                        await user.send(payload);
                    } else {
                        const ch = await client.channels.fetch(SESSION_REMINDER_CHANNEL_ID);
                        if (ch?.isTextBased()) await ch.send(payload);
                    }
                } catch (e) { console.warn('[sessionReminder] Could not deliver reminder:', e.message); }
            }
        } catch (e) { console.error('[sessionReminders] Error:', e); }
    }
    await fireSessionReminders();
    setInterval(fireSessionReminders, 60 * 1000);

    // ── Application auto-close scheduler ─────────────────────────────────────
    async function checkAppAutoClose() {
        try {
            const { AppForm } = require('./db');
            const { refreshStatusBoard } = require('./commands/application');
            const now = new Date();
            const forms = await AppForm.find({ open: true, closeAt: { $ne: null } });
            for (const form of forms) {
                if (!form.closeAt) continue;
                const msUntilClose = form.closeAt.getTime() - now.getTime();

                // Send 24h warning DM if not yet sent and within 24h–25h window
                if (!form.closeWarningDmSent && msUntilClose > 0 && msUntilClose <= 25 * 60 * 60 * 1000) {
                    if (form.openedById) {
                        try {
                            const opener = await client.users.fetch(form.openedById).catch(() => null);
                            if (opener) {
                                const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
                                const warnEmbed = new EmbedBuilder()
                                    .setColor(0xf0a500)
                                    .setTitle('⏰ Application Closing Soon')
                                    .setDescription(
                                        `**${form.name}** is set to auto-close <t:${Math.floor(form.closeAt.getTime() / 1000)}:R> (<t:${Math.floor(form.closeAt.getTime() / 1000)}:F>).\n\n` +
                                        `Would you like to extend it or keep the scheduled close time?`
                                    );
                                const row = new ActionRowBuilder().addComponents(
                                    new ButtonBuilder()
                                        .setCustomId(`appextend_extend_${form._id}`)
                                        .setLabel('⏳ Extend by 7 Days')
                                        .setStyle(ButtonStyle.Primary),
                                    new ButtonBuilder()
                                        .setCustomId(`appextend_keep_${form._id}`)
                                        .setLabel('✅ Keep Scheduled Time')
                                        .setStyle(ButtonStyle.Secondary)
                                );
                                await opener.send({ embeds: [warnEmbed], components: [row] });
                            }
                        } catch (e) { console.error('[autoclose warning DM error]', e); }
                    }
                    await AppForm.findByIdAndUpdate(form._id, { closeWarningDmSent: true });
                }

                // Auto-close if past closeAt
                if (msUntilClose <= 0) {
                    await AppForm.findByIdAndUpdate(form._id, { open: false });
                    // Remove the button from the posted message
                    if (form.openChannelId && form.openMessageId) {
                        try {
                            const ch  = await client.channels.fetch(form.openChannelId).catch(() => null);
                            const msg = ch ? await ch.messages.fetch(form.openMessageId).catch(() => null) : null;
                            if (msg && msg.author.id === client.user.id) await msg.edit({ components: [] });
                        } catch {}
                    }
                    await refreshStatusBoard(client);
                    // DM the opener to let them know
                    if (form.openedById) {
                        try {
                            const opener = await client.users.fetch(form.openedById).catch(() => null);
                            if (opener) await opener.send({ content: `🔴 **${form.name}** has been automatically closed as scheduled.` });
                        } catch {}
                    }
                    console.log(`[autoclose] Closed "${form.name}" (${form._id}) at scheduled time.`);
                }
            }
        } catch (e) { console.error('[checkAppAutoClose error]', e); }
    }
    await checkAppAutoClose();
    // Redraw the application board on startup so button changes show without opening/closing a form
    try { await require('./commands/appbuilder').refreshStatusBoard(client); } catch (err) { console.error('[startup] board refresh failed:', err.message); }
    // Redraw verification panels so they always use the latest design (edits the existing message)
    require('./commands/verification').refreshAllVerifyPanels(client)
        .then(n => console.log(`✅ Verification panels refreshed: ${n}`))
        .catch(err => console.error('[verify panels] refresh failed:', err.message));
    // Keep the Beta Testing roster message in sync with the Beta Tester role (Kavià Café Development server)
    try { require('./utils/betaRoster').setupBetaRoster(client); } catch (err) { console.error('[beta roster] setup failed:', err.message); }
    // Awards: auto-close voting at each event's closing time
    try { client.commands.get('awards')?.startAwardsTicker(client); } catch (err) { console.error('[awards] ticker failed:', err.message); }
    // MR promotion request panel (HR server)
    require('./utils/promotionRequests').setupPromotionPanel(client);

    // Keep the application queues' "waiting Xh" times fresh
    const refreshAllAppQueues = async () => {
        try {
            const { AppQueueBoard } = require('./db');
            for (const b of await AppQueueBoard.find({})) {
                if (await remindStaleApps(client, b)) await refreshAppQueue(client, b.channelId, { moveToBottom: true });
                else await refreshAppQueue(client, b.channelId);
            }
        } catch (err) { console.error('[app queue] periodic refresh failed:', err.message); }
    };
    refreshAllAppQueues();
    setInterval(refreshAllAppQueues, 30 * 60 * 1000);
    addOfferButtonToOpenApps(client).catch(err => console.error('[apps] adding offer buttons failed:', err.message));

    // Tickets: inactivity pings + "needing attention" board, every hour (restart-safe)
    const ticketSweep = async () => {
        await closeOrphanTickets().catch(err => console.error('[ticket orphans]', err.message));
        for (const panel of await TicketPanel.find({}).catch(() => [])) {
            const g = await client.guilds.fetch(panel.serverId).catch(() => null);
            if (g) await updatePanelWorkload(panel, g).catch(() => {});
        }
        await require('./commands/strike').checkUnacknowledged(client).catch(err => console.error('[discipline ack]', err.message)); await checkTicketInactivity().catch(err => console.error('[ticket sweep]', err.message)); await refreshTicketBoards().catch(err => console.error('[ticket board]', err.message)); };
    setTimeout(ticketSweep, 60 * 1000);
    // A ticket channel deleted by hand → close its record and update the panel right away
    client.on('channelDelete', async (ch) => {
        try {
            const t = await Ticket.findOneAndUpdate({ channelId: ch.id, status: { $in: ['open', 'claimed'] } }, { status: 'closed', closedAt: new Date() });
            if (!t) return;
            const panel = await TicketPanel.findOne({ serverId: t.serverId });
            if (panel && ch.guild) await updatePanelWorkload(panel, ch.guild);
        } catch (err) { console.error('[ticket channelDelete]', err.message); }
    });
    setInterval(ticketSweep, 60 * 60 * 1000);

    // Session requests nobody accepted → DM ownership (checked every 10 minutes)
    setTimeout(() => checkUnacceptedSessions().catch(() => {}), 90 * 1000);
    setInterval(() => checkUnacceptedSessions().catch(err => console.error('[session alert]', err.message)), 10 * 60 * 1000);
    setInterval(() => checkAcceptedGroupJoins(client).catch(err => console.error('[group join watch]', err.message)), 15 * 60 * 1000);
    setInterval(checkAppAutoClose, 60 * 1000);

    // Session schedule reminders (24h / 12h / 10min DM reminders for claimed slots)
    setInterval(() => checkAndSendReminders(client).catch(err =>
        console.error('[reminder] checkAndSendReminders error:', err.message)
    ), 5 * 60 * 1000);
  await restoreLOAs();
    await restoreTicketInactivity();
    await checkBirthdays();
    setInterval(checkBirthdays, 60 * 60 * 1000);

    // Restore weekly stats — and keep saving them so an update/restart never resets the week
    const hadSavedStats = await restoreWeeklyStats();
    setInterval(() => saveWeeklyStats(), 5 * 60 * 1000);
    process.once('SIGTERM', async () => { // Railway sends this before restarting the bot
        await saveWeeklyStats();
        process.exit(0);
    });

    // Roblox group tracker — silently bootstrap last count so restart doesn't fire a fake update
    try {
        const bootCount = await getRobloxGroupCount();
        if (bootCount) {
            lastRobloxMemberCount = bootCount;
            // Only set the start-of-week count the very first time; after that it comes from the DB
            if (!hadSavedStats) { weekStartRobloxCount = bootCount; await saveWeeklyStats(); }
            // Advance goal past any already-hit milestones
            while (robloxMemberGoal <= bootCount) robloxMemberGoal += 1000;
            console.log(`✅ Roblox group baseline set to ${bootCount}, next goal ${robloxMemberGoal}`);
        }
    } catch (e) { console.error('[roblox bootstrap]', e.message); }
    setInterval(() => checkRobloxGroupCount(client), 5 * 60 * 1000);

    // Weekly mod report
    scheduleWeeklyReport(client);

    // Alliance role sync
    await syncAllianceRole(client);
    setInterval(() => syncAllianceRole(client), 6 * 60 * 60 * 1000);

    // Restore giveaways (re-schedule timers, end any that expired during downtime)
    const { restoreGiveaways } = require('./commands/giveaway');
    await restoreGiveaways(client);

    // Provision resign-log channels for each department (creates if missing, no-ops if already exists)
    try {
        const { provisionResignChannels } = require('./commands/resign');
        await provisionResignChannels(client);
    } catch (err) {
        console.error('❌ Failed to provision resign channels:', err.message);
    }

    // Weekly session schedule system
    try {
        await initScheduleSystem(client);
    } catch (err) {
        console.error('❌ Failed to init session schedule system:', err.message);
    }

    // Bot onboarding — restore active sessions after restart, then run cleanup every 10 minutes
    await restoreOnboardingSessions(client).catch(err => console.error('[botonboarding restore]', err));
    setInterval(() => checkOnboardingCleanup(client).catch(console.error), 10 * 60 * 1000);


    // ========== APP TICKET WATCH — 48h expiry check ==========
    // Runs every 30 minutes; alerts staff if an applicant never opened a ticket
    async function checkExpiredTicketWatches() {
        try {
            const { AppTicketWatch } = require('./db');
            const expired = await AppTicketWatch.find({
                triggered: false,
                expiresAt: { $lt: new Date() }
            });
            for (const watch of expired) {
                try {
                    const logCh = await client.channels.fetch(watch.logChannelId).catch(() => null);
                    if (logCh) {
                        const alertEmbed = new EmbedBuilder()
                            .setTitle('⚠️ Application Ticket — No Ticket Opened')
                            .setDescription(
                                `<@${watch.userId}> was sent to open a ticket for their **${watch.formName}** application **48 hours ago** but never opened one.\n\n` +
                                `**Recommendation:** Consider declining this application.\n\n` +
                                `Sent to ticket by: <@${watch.staffId}>`
                            )
                            .setColor(0xe74c3c)
                            .setTimestamp();

                        if (watch.logMessageId) {
                            const logMsg = await logCh.messages.fetch(watch.logMessageId).catch(() => null);
                            if (logMsg) await logMsg.reply({ embeds: [alertEmbed] }).catch(() => logCh.send({ embeds: [alertEmbed] }));
                            else await logCh.send({ embeds: [alertEmbed] });
                        } else {
                            await logCh.send({ embeds: [alertEmbed] });
                        }
                    }
                } catch (err) { console.error('[appwatch expiry] Error alerting for watch', watch._id, err); }
                // Delete the watch so it doesn't fire again
                await AppTicketWatch.findByIdAndDelete(watch._id).catch(() => {});
            }
            if (expired.length > 0) console.log(`[appwatch] Processed ${expired.length} expired ticket watch(es).`);
        } catch (err) { console.error('[appwatch expiry check]', err); }
    }
    // Run immediately on startup, then every 30 minutes
    checkExpiredTicketWatches();
    setInterval(checkExpiredTicketWatches, 30 * 60 * 1000);
});


// ========== WELCOME MESSAGE ==========
client.on('guildMemberAdd', async member => {
    // Track Discord joins for weekly stats
    if (member.guild.id === MOD_REPORT_GUILD_ID) {
        weeklyDiscordJoins++;
    }

    // Welcome message
    if (member.guild.id === WELCOME_GUILD_ID) {
        try {
            const channel = await client.channels.fetch(WELCOME_CHANNEL_ID).catch(() => null);
            if (channel?.isTextBased()) {
                const embed = new EmbedBuilder()
                    .setColor(0xF4A83A)
                    .setTitle('Welcome to Kavià Cafe!')
                    .setDescription(
                        `🎉 Welcome to Kavià Café, <@${member.id}>! 🎉\n\n` +
                        `We're thrilled to have you join our Roblox community! 🍵\n\n` +
                        `🍵 Be sure to check out:\n` +
                        `📋 <#1370946530894413824> – to stay out of trouble\n` +
                        `👥 <#1370947213689098280> – to view information\n` +
                        `📣 <#1370946554587906189> – for important updates\n\n` +
                        `🧡 Need help? Just ask our friendly staff team!\n\n` +
                        `Enjoy your stay and grab a virtual latte with us!`
                    )
                    .setThumbnail(WELCOME_THUMBNAIL)
                    .setImage(WELCOME_BANNER)
                    .setFooter({ text: `Member joined • ${new Date().toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric' })} ${new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}` });
                await channel.send({ content: `<@${member.id}>`, embeds: [embed] });
            }
        } catch (err) { console.error('Error sending welcome message:', err); }
    }

    // Alliance role sync - if joining main server check if in alliance server
    if (member.guild.id === MOD_REPORT_GUILD_ID) {
        try {
            const allianceGuild = await client.guilds.fetch(ALLIANCE_SERVER_ID).catch(() => null);
            if (allianceGuild) {
                const allianceMember = await allianceGuild.members.fetch(member.id).catch(() => null);
                if (allianceMember) await member.roles.add(ALLIANCE_ROLE_ID).catch(() => {});
            }
        } catch (err) { console.error('Error handling alliance role on join:', err); }
    }

    // Alliance role sync - if joining alliance server give role in main
    if (member.guild.id === ALLIANCE_SERVER_ID) {
        try {
            const mainGuild = await client.guilds.fetch(MOD_REPORT_GUILD_ID).catch(() => null);
            if (mainGuild) {
                const mainMember = await mainGuild.members.fetch(member.id).catch(() => null);
                if (mainMember && !mainMember.roles.cache.has(ALLIANCE_ROLE_ID)) {
                    await mainMember.roles.add(ALLIANCE_ROLE_ID).catch(() => {});
                }
            }
        } catch (err) { console.error('Error handling alliance role on alliance join:', err); }
    }
});

client.on('guildCreate', async guild => {
    if (!ALLOWED_GUILD_IDS.has(guild.id)) {
        console.log(`⚠️ Joined unauthorized guild: ${guild.name} (${guild.id}) — leaving.`);
        await guild.leave().catch(() => {});
        return;
    }
    console.log(`✅ Joined new guild: ${guild.name} (${guild.id})`);
    const rest = new REST({ version: '10' }).setToken(process.env.TOKEN);
    try {
        await rest.put(Routes.applicationGuildCommands(client.user.id, guild.id), { body: cmds });
        console.log(`✅ Commands registered in new guild: ${guild.name}`);
    } catch (err) {
        console.error(`❌ Failed in ${guild.name} (${guild.id}): ${err.message}`);
        console.error(err.rawError || err);
    }
});

connectDB().then(() => {
    createServer(client);
    client.login(process.env.TOKEN);
    console.log('✅ Bot started successfully!');
}).catch(err => {
    console.error('❌ Failed to connect to MongoDB:', err);
    process.exit(1);
});