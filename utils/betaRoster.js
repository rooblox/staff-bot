// ─────────────────────────────────────────────────────────────────────────────
// Beta Testing roster — keeps the "Official Beta Testing Roster" message in the
// Kavià Café Development server in sync with whoever has the Beta Tester role.
//
// • The bot posts its own copy of the info message once (bots can't edit a
//   message a person posted), then edits that same message from then on.
// • Updates when someone gets / loses the Beta Tester role, leaves the server,
//   and once on startup.
// • SHRs (anyone who can approve Beta Tester verifications, or has Manage Server)
//   aren't listed — same as the "Not including SHRs" note.
// • Edits never ping anyone.
// ─────────────────────────────────────────────────────────────────────────────
const { PermissionFlagsBits } = require('discord.js');

const GUILD_ID   = '1462152073478017243';
const CHANNEL_ID = '1462154930704875660';
const MAX_TESTERS = 8;
const MARKER = '💎 **Official Beta Testing Roster**'; // how the bot finds its own message again

// Falls back to a role literally named "Beta Tester" if verification isn't set up for it
async function getBetaSetup(guild) {
    let roleId = null, approverRoleIds = [];
    try {
        const { VerifyConfig } = require('../db');
        const cfg = await VerifyConfig.findOne({ guildId: guild.id });
        const dept = (cfg?.rankCategories || []).find(c => /beta\s*tester/i.test(c.name || ''));
        if (dept) {
            roleId = dept.roleId;
            approverRoleIds = (dept.approverRoleIds?.length ? dept.approverRoleIds : [dept.approverRoleId]).filter(Boolean);
        }
    } catch { /* use fallback below */ }
    if (!roleId) roleId = guild.roles.cache.find(r => /^beta\s*tester$/i.test(r.name))?.id || null;
    return { roleId, approverRoleIds };
}

function buildMessage(testerIds) {
    const roster = testerIds.length
        ? testerIds.map(id => `➤ <@${id}> `).join('\n\n')
        : '*No testers yet — slots are open!*';
    return `📌 **Overview**
Welcome to the official Beta Testing Program. This channel contains all essential information for current testers, including reporting guidelines, communication channels, and access expectations. Please read carefully to ensure a smooth and productive testing experience.

⸻

🧪 **Beta Tester Responsibilities**
As a beta tester, you are helping shape upcoming versions of the game. Your feedback directly impacts gameplay improvements, bug fixes, and future features.

• Actively test new systems and mechanics
• Report bugs and issues when found
• Provide honest and constructive feedback
• Help improve overall player experience

As development continues into V2 and future projects, you will be among the first to experience new content before it becomes publicly available.

⸻

📣 **Reporting & Communication**

🔹 **Bug Reports**
Found an issue or glitch? Please report it in:
➡️ <#1462155044559261727>

🔹 **General Discussion**
Chat, collaborate, and share thoughts with other testers in:
➡️ <#1462154998224785438>

🔹 **Announcements & Updates**
Stay informed on testing phases, changes, and important notices:
➡️ <#1462154977144213666>

⸻

${MARKER}

The following users are currently approved members of the Beta Program. Slots are limited to maintain testing quality and organization.

${roster}

-# Not including SHRs · updates automatically

📊 Capacity: ${testerIds.length}/ ${MAX_TESTERS} Testers
🔒 Maximum Allowed: ${MAX_TESTERS}

⸻

✨ **Thank you** for being part of the beta team and helping bring the next generation of the game to life. Your contributions do not go unnoticed.`;
}

async function findBotMessage(channel, botId) {
    const recent = await channel.messages.fetch({ limit: 50 }).catch(() => null);
    return recent?.find(m => m.author.id === botId && m.content.includes(MARKER)) || null;
}

let running = false, again = false;
async function refreshBetaRoster(client) {
    if (running) { again = true; return; }   // one refresh at a time; run once more afterwards if asked
    running = true;
    try {
        const guild = await client.guilds.fetch(GUILD_ID).catch(() => null);
        if (!guild) return;
        const channel = await client.channels.fetch(CHANNEL_ID).catch(() => null);
        if (!channel?.isTextBased()) return console.error('[beta roster] channel not found');

        const { roleId, approverRoleIds } = await getBetaSetup(guild);
        if (!roleId) return console.error('[beta roster] no Beta Tester role found');

        await guild.members.fetch().catch(() => {}); // full member list so the role count is right
        const role = guild.roles.cache.get(roleId);
        if (!role) return console.error('[beta roster] Beta Tester role missing');

        const testers = [...role.members.values()]
            .filter(m => !m.user.bot)
            .filter(m => !approverRoleIds.some(r => m.roles.cache.has(r)))          // SHRs who approve testers
            .filter(m => !m.permissions.has(PermissionFlagsBits.ManageGuild))        // server admins
            .sort((a, b) => (a.joinedTimestamp || 0) - (b.joinedTimestamp || 0)) // longest-standing first
            .map(m => m.id);

        const content = buildMessage(testers);
        if (content.length > 2000) return console.error('[beta roster] message too long');

        const existing = await findBotMessage(channel, client.user.id);
        if (existing) {
            if (existing.content !== content) await existing.edit({ content, allowedMentions: { parse: [] } });
        } else {
            await channel.send({ content, allowedMentions: { parse: [] } });
            console.log('[beta roster] posted the roster message — you can delete the old one you posted by hand');
        }
    } catch (err) {
        console.error('[beta roster] refresh failed:', err.message);
    } finally {
        running = false;
        if (again) { again = false; setTimeout(() => refreshBetaRoster(client), 1000); }
    }
}

// Call once from the ready handler
function setupBetaRoster(client) {
    let timer = null;
    const soon = () => { clearTimeout(timer); timer = setTimeout(() => refreshBetaRoster(client), 3000); };

    client.on('guildMemberUpdate', (oldM, newM) => {
        if (newM.guild.id !== GUILD_ID) return;
        // Only when roles actually changed
        if (oldM.partial || oldM.roles.cache.size !== newM.roles.cache.size
            || [...newM.roles.cache.keys()].some(id => !oldM.roles.cache.has(id))) soon();
    });
    client.on('guildMemberRemove', m => { if (m.guild.id === GUILD_ID) soon(); });

    refreshBetaRoster(client);
}

module.exports = { setupBetaRoster, refreshBetaRoster };
