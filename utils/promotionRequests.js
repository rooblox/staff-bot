// ─────────────────────────────────────────────────────────────────────────────
// MR Promotion Requests — HRs request a promotion for an MR, anyone who can see
// the (locked) channel approves or denies, and approving ranks them in Roblox.
//
// Panel: posted (and kept) in PANEL_CHANNEL_ID with a 📈 Request Promotion button.
// Flow:  button → type their Roblox username + reason → bot finds them in the
//        group and shows their current rank → pick the new rank → request is
//        posted in the channel with ✅ Approve / ❌ Deny.
// No database: everything a request needs lives in its message + button IDs.
// ─────────────────────────────────────────────────────────────────────────────
const {
    EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
    ModalBuilder, TextInputBuilder, TextInputStyle, PermissionFlagsBits,
} = require('discord.js');
const roblox = require('../commands/roblox');

const GROUP_ID = 13827902;
const PANEL_CHANNEL_ID = '1584687043911483674';
const PANEL_MARKER = '📈 MR Promotion Requests';
// MR ranks (group rank numbers): Lead Barista, Cafe Supervisor, Assistant Manager, Manager
const MR_MIN = 11, MR_MAX = 14;

// Only Human Resources server leadership can request, approve or deny:
// the HR | Leadership role, anyone ranked above it, or server admins.
const HR_SERVER_ID = '1434556801096876034';
const HR_LEADERSHIP_ROLE_ID = '1439608585381478471';
function isHrLeadership(interaction) {
    if (interaction.guildId !== HR_SERVER_ID || !interaction.member) return false;
    const m = interaction.member;
    if (m.permissions?.has?.(PermissionFlagsBits.Administrator)) return true;
    const roles = m.roles?.cache;
    if (roles?.has(HR_LEADERSHIP_ROLE_ID)) return true;
    const role = interaction.guild?.roles.cache.get(HR_LEADERSHIP_ROLE_ID);
    return !!(role && m.roles?.highest && m.roles.highest.position > role.position);
}

// The username/reason typed in step 1, kept for a few minutes while they pick the rank
const pending = new Map(); // token -> { robloxId, username, currentRank, currentName, reason, requesterId, at }

function panelMessage() {
    return {
        embeds: [new EmbedBuilder().setColor(0x2ecc71).setTitle(PANEL_MARKER)
            .setDescription('Want to promote one of our MRs? Press the button below.\n\n' +
                '**1.** Type their **Roblox username** and why they deserve it\n' +
                '**2.** The bot finds them in the group and shows their current rank\n' +
                '**3.** Pick their new rank\n\n' +
                'Your request is posted here for someone else to **✅ Approve** or **❌ Deny**. Approving ranks them in the group automatically.')
            .addFields({ name: 'MR ranks', value: 'Lead Barista → Cafe Supervisor → Assistant Manager → Manager' })
            .setFooter({ text: "HR Leadership only · You can't approve your own request" })],
        components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('promo_start').setLabel('Request Promotion').setEmoji('📈').setStyle(ButtonStyle.Success))],
    };
}

// Posts the panel once, then leaves it alone (refreshes it if the text changed)
async function setupPromotionPanel(client) {
    try {
        const ch = await client.channels.fetch(PANEL_CHANNEL_ID).catch(() => null);
        if (!ch?.isTextBased()) return console.error('[promotions] panel channel not found');
        const recent = await ch.messages.fetch({ limit: 50 }).catch(() => null);
        const existing = recent?.find(m => m.author.id === client.user.id && m.embeds[0]?.title === PANEL_MARKER);
        const msg = panelMessage();
        if (existing) {
            if (existing.embeds[0]?.description !== msg.embeds[0].data.description
                || existing.embeds[0]?.footer?.text !== msg.embeds[0].data.footer?.text) await existing.edit(msg).catch(() => {});
        } else {
            await ch.send(msg);
            console.log('[promotions] posted the promotion request panel');
        }
    } catch (err) { console.error('[promotions] panel setup failed:', err.message); }
}

const profileUrl = id => `https://www.roblox.com/users/${id}/profile`;

async function lookup(username) {
    const id = await roblox.getRobloxIdFromUsername(username);
    if (!id) return { error: `❌ I couldn't find a Roblox user called **${username}**. Check the spelling (username, not display name).` };
    const [name, role, ranks] = await Promise.all([
        roblox.getRobloxUsername(id).catch(() => null),
        roblox.getUserRankInGroup(GROUP_ID, id),
        roblox.getGroupRanks(GROUP_ID),
    ]);
    return { id, name: name || username, role, ranks };
}

function requestButtons(robloxId, roleId, requesterId, disabled = false) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`promo_ok_${robloxId}_${roleId}_${requesterId}`).setLabel('Approve').setEmoji('✅').setStyle(ButtonStyle.Success).setDisabled(disabled),
        new ButtonBuilder().setCustomId(`promo_no_${robloxId}_${roleId}_${requesterId}`).setLabel('Deny').setEmoji('❌').setStyle(ButtonStyle.Danger).setDisabled(disabled),
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Roblox Profile').setEmoji('👤').setURL(profileUrl(robloxId)));
}

// Returns true if it handled the interaction
async function handlePromotionInteraction(interaction, client) {
    const id = interaction.customId || '';
    if (!id.startsWith('promo_')) return false;

    // 🔒 HR leadership only — for every step (request, pick, approve, deny)
    if (!isHrLeadership(interaction)) {
        const msg = { content: `🔒 Promotion requests are only for <@&${HR_LEADERSHIP_ROLE_ID}> in the Human Resources server.`, flags: 64, allowedMentions: { parse: [] } };
        await (interaction.deferred || interaction.replied ? interaction.followUp(msg) : interaction.reply(msg)).catch(() => {});
        return true;
    }

    // ── Step 1: button → username + reason ──
    if (interaction.isButton() && id === 'promo_start') {
        await interaction.showModal(new ModalBuilder().setCustomId('promo_who').setTitle('Request a promotion').addComponents(
            new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('username').setLabel('Their Roblox username')
                .setStyle(TextInputStyle.Short).setRequired(true).setMinLength(3).setMaxLength(20).setPlaceholder('e.g. Builderman')),
            new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason').setLabel('Why do they deserve it?')
                .setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(10).setMaxLength(800)
                .setPlaceholder('e.g. Hosts 3+ sessions a week, helps train new staff, always professional'))));
        return true;
    }

    // ── Step 2: find them in the group → pick the new rank ──
    if (interaction.isModalSubmit() && id === 'promo_who') {
        await interaction.deferReply({ flags: 64 });
        const username = interaction.fields.getTextInputValue('username').trim().replace(/^@/, '');
        const reason = interaction.fields.getTextInputValue('reason').trim();
        const r = await lookup(username);
        if (r.error) return interaction.editReply({ content: r.error }), true;
        if (!r.role) return interaction.editReply({ content: `❌ [${r.name}](${profileUrl(r.id)}) isn't in the Kavià Café group.` }), true;
        if (r.role.rank < MR_MIN || r.role.rank >= MR_MAX) {
            return interaction.editReply({ content: `❌ [${r.name}](${profileUrl(r.id)}) is **${r.role.name.trim()}** — only **Lead Barista**, **Cafe Supervisor** and **Assistant Manager** can be promoted here (Manager is the top MR rank).` }), true;
        }
        const options = r.ranks.filter(x => x.rank > r.role.rank && x.rank <= MR_MAX).sort((a, b) => a.rank - b.rank);
        if (!options.length) return interaction.editReply({ content: '❌ There are no higher MR ranks to promote them to.' }), true;
        const token = Math.random().toString(36).slice(2, 10);
        pending.set(token, { robloxId: r.id, username: r.name, currentRank: r.role.rank, currentName: r.role.name, reason, requesterId: interaction.user.id, at: Date.now() });
        for (const [k, v] of pending) if (Date.now() - v.at > 15 * 60 * 1000) pending.delete(k);
        await interaction.editReply({
            content: `✅ Found [**${r.name}**](${profileUrl(r.id)}) — currently **${r.role.name.trim()}**.\nWhat should they be promoted to?`,
            components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`promo_pick_${token}`)
                .setPlaceholder('Pick their new rank…')
                .addOptions(options.map((x, i) => ({ label: x.name.trim(), value: String(x.id), emoji: '📈',
                    description: i === 0 ? 'Next rank up' : `Skips ${i} rank${i === 1 ? '' : 's'}` }))))],
        });
        return true;
    }

    // ── Step 3: rank picked → post the request ──
    if (interaction.isStringSelectMenu() && id.startsWith('promo_pick_')) {
        const p = pending.get(id.replace('promo_pick_', ''));
        if (!p || p.requesterId !== interaction.user.id) {
            return interaction.update({ content: '⌛ That request timed out — press **Request Promotion** again.', components: [] }), true;
        }
        pending.delete(id.replace('promo_pick_', ''));
        const ranks = await roblox.getGroupRanks(GROUP_ID);
        const target = ranks.find(x => String(x.id) === interaction.values[0]);
        if (!target) return interaction.update({ content: '❌ That rank no longer exists.', components: [] }), true;
        const avatar = await roblox.getAvatarUrl?.(p.robloxId).catch(() => null);
        const embed = new EmbedBuilder().setColor(0xf1c40f).setTitle('📈 Promotion Request')
            .addFields(
                { name: 'Staff Member', value: `[${p.username}](${profileUrl(p.robloxId)})`, inline: true },
                { name: 'Promotion', value: `${p.currentName.trim()} → **${target.name.trim()}**`, inline: true },
                { name: 'Requested By', value: `<@${interaction.user.id}>`, inline: true },
                { name: 'Reason', value: p.reason.slice(0, 1024) },
                { name: 'Status', value: '⏳ Waiting for approval' })
            .setFooter({ text: `Roblox ID ${p.robloxId}` }).setTimestamp();
        if (typeof avatar === 'string' && avatar.startsWith('http')) embed.setThumbnail(avatar);
        await interaction.channel.send({ embeds: [embed], components: [requestButtons(p.robloxId, target.id, interaction.user.id)] });
        await interaction.update({ content: `✅ Request posted for **${p.username}** → **${target.name.trim()}**. Someone else needs to approve it.`, components: [] });
        return true;
    }

    // ── Approve / Deny ──
    const m = id.match(/^promo_(ok|no|nomodal)_(\d+)_(\d+)_(\d+)$/);
    if (!m) return false;
    const [, action, robloxId, roleId, requesterId] = m;
    const setStatus = (color, status) => EmbedBuilder.from(interaction.message.embeds[0])
        .setColor(color).spliceFields(4, 1, { name: 'Status', value: status });

    if (interaction.isButton() && (action === 'ok' || action === 'no') && interaction.user.id === requesterId) {
        return interaction.reply({ content: "❌ You can't approve or deny your own request — someone else has to.", flags: 64 }), true;
    }

    if (interaction.isButton() && action === 'no') {
        await interaction.showModal(new ModalBuilder().setCustomId(`promo_nomodal_${robloxId}_${roleId}_${requesterId}`).setTitle('Deny promotion')
            .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason')
                .setLabel('Why? (the requester sees this)').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(500))));
        return true;
    }

    if (interaction.isModalSubmit() && action === 'nomodal') {
        const why = interaction.fields.getTextInputValue('reason').trim();
        await interaction.update({ embeds: [setStatus(0xe74c3c, `❌ Denied by <@${interaction.user.id}>\n> ${why.replace(/\n/g, '\n> ')}`)], components: [requestButtons(robloxId, roleId, requesterId, true)] });
        return true;
    }

    if (interaction.isButton() && action === 'ok') {
        await interaction.deferUpdate();
        const [current, ranks] = await Promise.all([roblox.getUserRankInGroup(GROUP_ID, robloxId), roblox.getGroupRanks(GROUP_ID)]);
        const target = ranks.find(x => String(x.id) === roleId);
        if (!current) {
            await interaction.editReply({ embeds: [setStatus(0xe74c3c, `❌ Couldn't promote — they're no longer in the group (checked by <@${interaction.user.id}>)`)], components: [requestButtons(robloxId, roleId, requesterId, true)] });
            return true;
        }
        if (target && current.rank >= target.rank) {
            await interaction.editReply({ embeds: [setStatus(0x95a5a6, `ℹ️ No change needed — they're already **${current.name.trim()}** (checked by <@${interaction.user.id}>)`)], components: [requestButtons(robloxId, roleId, requesterId, true)] });
            return true;
        }
        const ok = await roblox.setRank(GROUP_ID, robloxId, roleId);
        if (!ok) {
            // Leave the buttons on so it can be approved again (e.g. after updating an expired Roblox cookie)
            await interaction.editReply({ embeds: [setStatus(0xe67e22, `⚠️ Approved by <@${interaction.user.id}>, but the Roblox rank change failed. If the bot's Roblox cookie expired, update it in Railway and press **Approve** again.`)] });
            return true;
        }
        await interaction.editReply({ embeds: [setStatus(0x2ecc71, `✅ Approved by <@${interaction.user.id}> — ranked from ${current.name.trim()} to **${(target?.name || 'new rank').trim()}**`)], components: [requestButtons(robloxId, roleId, requesterId, true)] });
        return true;
    }
    return false;
}

module.exports = { setupPromotionPanel, handlePromotionInteraction };
