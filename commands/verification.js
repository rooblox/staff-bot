'use strict';
// commands/verification.js
// Verification setup wizard + verify flows for all 4 methods.
// ─────────────────────────────────────────────────────────────
// Methods:
//   1. button   — embed with "Verify" button, role assigned instantly on click
//   2. slash    — /verify command, role assigned instantly
//   3. dm       — bot DMs custom questions; answers submitted; staff approves
//   4. format   — user posts in verify channel (strict or any); staff approves
//
// Setup: /setup verification  (bot-perms-role only)
// One-time ping per server on first boot (stored in VerifySetupPing collection)
// ─────────────────────────────────────────────────────────────

const {
    SlashCommandBuilder,
    EmbedBuilder,
    ButtonBuilder,
    ButtonStyle,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    RoleSelectMenuBuilder,
    ChannelSelectMenuBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    PermissionFlagsBits,
    ChannelType,
    LabelBuilder,
    FileUploadBuilder,
    AttachmentBuilder
} = require('discord.js');

let _canvas;
function getCanvas() {
    if (!_canvas) _canvas = require('@napi-rs/canvas');
    return _canvas;
}
const path = require('path');

// ── Helpers: resolve role/channel from mention, name, or ID ──────────────────
function resolveRole(guild, raw) {
    const s = raw.trim();
    const mentionMatch = s.match(/^<@&(\d+)>$/);
    if (mentionMatch) return mentionMatch[1];
    if (/^\d+$/.test(s)) return s;
    const name = s.replace(/^@/, '').toLowerCase();
    const found = guild.roles.cache.find(r => r.name.toLowerCase() === name);
    return found ? found.id : null;
}

function resolveChannel(guild, raw) {
    const s = raw.trim();
    const mentionMatch = s.match(/^<#(\d+)>$/);
    if (mentionMatch) return mentionMatch[1];
    if (/^\d+$/.test(s)) return s;
    const name = s.replace(/^#/, '').toLowerCase();
    const found = guild.channels.cache.find(c => c.name.toLowerCase() === name);
    return found ? found.id : null;
}

// ── Pending setup sessions (in-memory, keyed by userId) ──────────────────────
const pendingSetups = new Map();
// ── Pending DM verify sessions (userId → { config, guildId, answers, qIndex, rankRoleIds }) ──
const pendingDMVerify = new Map();
// ── Pending rank picks (userId → { config, guildId, next }) ──────────────────
// next = 'dm_start' | 'instant' | 'format_wait'
const pendingRankPick = new Map();

// ─────────────────────────────────────────────────────────────
// SLASH COMMAND DEFINITIONS
// ─────────────────────────────────────────────────────────────

const setupVerificationCommand = new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Server setup commands')
    .addSubcommand(sub =>
        sub.setName('verification')
           .setDescription('Set up the verification system for this server')
    );

const verifyCommand = new SlashCommandBuilder()
    .setName('verify')
    .setDescription('Verify yourself in this server');

// ─────────────────────────────────────────────────────────────
// IMAGE GENERATION
// ─────────────────────────────────────────────────────────────

// Background image path — place bg.png in assets/verification/bg.png
const BG_PATH = path.join(__dirname, '..', 'assets', 'verification', 'bg.png');

// Same look as the session / applications banners: blurred café background, glowing title, pills.
// mode 'panel' = the verify panel · mode 'verified' = the "you're verified" card
async function generateVerifyCard(serverName, { mode = 'panel', pills = null } = {}) {
    const { createCanvas, loadImage, GlobalFonts } = getCanvas();
    try { GlobalFonts.registerFromPath(path.join(__dirname, 'banner-font-bold.ttf'), 'KaviaFont'); } catch {}
    try { GlobalFonts.registerFromPath(path.join(__dirname, 'banner-font-regular.ttf'), 'KaviaFontReg'); } catch {}
    const W = 1200, H = 300;
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext('2d');
    try {
        ctx.drawImage(await loadImage(path.join(__dirname, 'banner-bg1.png')), 0, 0, W, H);
    } catch {
        const grad = ctx.createLinearGradient(0, 0, W, H);
        grad.addColorStop(0, '#1a0a2e'); grad.addColorStop(1, '#2d1b6b');
        ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);
    }
    ctx.fillStyle = mode === 'verified' ? 'rgba(5,25,15,0.38)' : 'rgba(10,0,25,0.34)';
    ctx.fillRect(0, 0, W, H);

    const glow = mode === 'verified' ? 'rgba(60,220,140,' : 'rgba(200,80,255,';
    ctx.save();
    ctx.font = 'bold 100px KaviaFont, sans-serif'; ctx.textAlign = 'center';
    ctx.shadowColor = glow + '0.9)'; ctx.shadowBlur = 32; ctx.fillStyle = glow + '0.4)'; ctx.fillText('KAVIA CAFÉ', W / 2, 108);
    ctx.shadowBlur = 14; ctx.fillStyle = glow + '0.3)'; ctx.fillText('KAVIA CAFÉ', W / 2, 108);
    ctx.shadowBlur = 0; ctx.fillStyle = '#ffffff'; ctx.fillText('KAVIA CAFÉ', W / 2, 108);
    ctx.restore();

    ctx.save();
    ctx.font = '26px KaviaFontReg, sans-serif'; ctx.textAlign = 'center';
    ctx.fillStyle = mode === 'verified' ? 'rgba(190,255,215,0.95)' : 'rgba(220,185,255,0.95)';
    ctx.fillText(`${String(serverName || '').replace(/[^\x20-\x7E\u00C0-\u017F|·]/g, '').trim()}  ·  ${mode === 'verified' ? 'Welcome in!' : 'Verification'}`, W / 2, 142);
    ctx.restore();

    const list = pills || (mode === 'verified'
        ? [{ label: '✓ VERIFIED', bg: 'rgba(20,110,60,0.88)', fg: 'rgba(170,255,200,1)', glow: true }]
        : [{ label: '1  PICK', bg: 'rgba(60,40,110,0.85)', fg: 'rgba(225,210,255,1)' },
           { label: '2  VERIFY', bg: 'rgba(20,90,55,0.85)', fg: 'rgba(170,255,200,1)' },
           { label: '3  GET APPROVED', bg: 'rgba(110,20,70,0.82)', fg: 'rgba(255,175,230,1)', glow: true }]);
    ctx.save();
    ctx.font = 'bold 22px KaviaFont, sans-serif';
    const PAD_X = 18, GAP = 16, R = 20, py = 200, ph = 44;
    const widths = list.map(p => ctx.measureText(p.label).width + PAD_X * 2);
    let px = (W - (widths.reduce((a, b) => a + b, 0) + GAP * (list.length - 1))) / 2;
    list.forEach((p, i) => {
        ctx.beginPath(); ctx.roundRect(px, py, widths[i], ph, R); ctx.fillStyle = p.bg; ctx.fill();
        if (p.glow) { ctx.shadowColor = glow + '0.8)'; ctx.shadowBlur = 14; }
        ctx.fillStyle = p.fg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(p.label, px + widths[i] / 2, py + ph / 2 + 1);
        ctx.shadowBlur = 0; px += widths[i] + GAP;
    });
    ctx.restore();
    return canvas.encode('png');
}

// ─────────────────────────────────────────────────────────────
// DB HELPERS (lazy-required to avoid circular deps)
// ─────────────────────────────────────────────────────────────

function db() { return require('../db'); }

// ─────────────────────────────────────────────────────────────
// SETUP WIZARD HELPERS
// ─────────────────────────────────────────────────────────────

function stepEmbed(title, desc) {
    return new EmbedBuilder()
        .setColor(0x7c3aed)
        .setTitle(`🔧 Verification Setup — ${title}`)
        .setDescription(desc)
        .setFooter({ text: 'Kavià Café • Verification Setup' });
}

async function sendStep(interaction, session, isDeferred = false) {
    const { step } = session;
    let embed, components = [];

    if (step === 'pick_method') {
        embed = stepEmbed('Step 1: Verify Method', 'How should members verify in this server?');
        components = [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`vsetup_method_button_${interaction.user.id}`).setLabel('🔘 Button').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`vsetup_method_slash_${interaction.user.id}`).setLabel('⌨️ /verify Command').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`vsetup_method_dm_${interaction.user.id}`).setLabel('💬 DM Questions').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId(`vsetup_method_format_${interaction.user.id}`).setLabel('📋 Channel Format').setStyle(ButtonStyle.Secondary)
        )];

    } else if (step === 'pick_roles') {
        embed = stepEmbed('Step 2: Role EVERYONE gets', 'Pick the role(s) **every** verified member gets, like `Verified`.\n\n👉 **Don\'t pick department roles here.** You\'ll pick those in the **Departments** step, where members choose their own department and each one gets only theirs.\n\nNo shared role? Press **Skip**.');
        components = [
            new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder().setCustomId(`vsel_roles_${interaction.user.id}`).setPlaceholder('Pick the role everyone gets…').setMinValues(1).setMaxValues(10)),
            new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`vsetup_noroles_${interaction.user.id}`).setLabel('⏭️ Skip — no shared role').setStyle(ButtonStyle.Secondary))];

    } else if (step === 'pick_channel') {
        embed = stepEmbed('Step 3: Verify Channel', 'Which channel should the verification panel be posted in? Pick it from the list.');
        components = [new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId(`vsel_channel_${interaction.user.id}`).setPlaceholder('Pick the verify channel…').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))];

    } else if (step === 'pick_format_strictness') {
        embed = stepEmbed('Step 3b: Format Strictness', 'Should the bot be strict about the format, or accept any message in the channel?\n\n**Strict** — only messages matching the required fields are accepted.\n**Any message** — any message in the channel counts as a verification attempt.');
        components = [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`vsetup_strict_yes_${interaction.user.id}`).setLabel('📐 Strict Format').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`vsetup_strict_no_${interaction.user.id}`).setLabel('💬 Any Message').setStyle(ButtonStyle.Secondary)
        )];

    } else if (step === 'pick_format_fields') {
        embed = stepEmbed('Step 3c: Format Fields', 'Enter the required field names for the format, separated by commas.\n\nExample: `Roblox Username, Discord Username, Rank, Proof of Invite`\n\nMembers will be shown this template when verifying.');
        components = [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`vsetup_enterfields_${interaction.user.id}`).setLabel('Enter Fields').setStyle(ButtonStyle.Primary)
        )];

    } else if (step === 'pick_dm_questions') {
        embed = stepEmbed('Step 3b: DM Questions', 'Enter the questions you want to ask members in DMs, one per line.\n\nUse the button below to open the input box.');
        components = [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`vsetup_enterdmq_${interaction.user.id}`).setLabel('Enter Questions').setStyle(ButtonStyle.Primary)
        )];

    } else if (step === 'pick_approval_role') {
        embed = stepEmbed('Step 4: Approver Role', 'Which role can approve or deny verification requests? Pick it from the list.');
        components = [new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder().setCustomId(`vsel_approle_${interaction.user.id}`).setPlaceholder('Pick the approver role…').setMinValues(1).setMaxValues(1))];

    } else if (step === 'pick_review_channel') {
        embed = stepEmbed('Step 5: Review Channel', 'Which channel should verification requests go to for staff to review? Pick it from the list.');
        components = [new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId(`vsel_reviewch_${interaction.user.id}`).setPlaceholder('Pick the review channel…').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))];

    } else if (step === 'pick_log_channel') {
        embed = stepEmbed('Step 6: Log Channel', 'Which channel should approvals and denials be logged in? Pick it from the list.');
        components = [new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId(`vsel_logch_${interaction.user.id}`).setPlaceholder('Pick the log channel…').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))];

    } else if (step === 'pick_rank_categories') {
        const existing = (session.rankCategories || []).map(c => `• **${c.name}** → <@&${c.roleId}>`).join('\n') || '*None added yet*';
        embed = stepEmbed('Departments / Ranks', `Have more than one department or team in this server? **Pick each department\'s role here.**\n\nMembers pick their department from a dropdown on the panel and only get **that** role (after its leads approve). Each role becomes a choice, named after the role. Use **➕ Custom name** for a different name.\n\n**Departments so far:**\n${existing}`);
        components = [new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder().setCustomId(`vsel_ranks_${interaction.user.id}`).setPlaceholder('Pick the department roles…').setMinValues(1).setMaxValues(25)), new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`vsetup_addrank_${interaction.user.id}`).setLabel('➕ Custom name').setStyle(ButtonStyle.Secondary),
            ...(session.rankCategories?.length ? [new ButtonBuilder().setCustomId(`vsetup_rankdone_${interaction.user.id}`).setLabel('✅ Done Adding Ranks').setStyle(ButtonStyle.Success)] : []),
            new ButtonBuilder().setCustomId(`vsetup_skipranks_${interaction.user.id}`).setLabel('⏭️ Skip').setStyle(ButtonStyle.Secondary)
        )];

    } else if (step === 'pick_dept_settings') {
        const cats = session.rankCategories || [];
        const queue = cats.map((_, j) => j);
        const p = deptScreen(cats, session.deptIndex ?? 0, interaction.user.id, 's', queue);
        embed = p.embeds[0]; components = p.components;

    } else if (step === 'pick_notify_role') {
        embed = stepEmbed('Optional: Notify Role', 'Should a role be pinged when someone verifies or submits a request? Pick it from the list, or skip.');
        components = [new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder().setCustomId(`vsel_notify_${interaction.user.id}`).setPlaceholder('Pick a role to ping…').setMinValues(1).setMaxValues(1)), new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`vsetup_skipnotify_${interaction.user.id}`).setLabel('⏭️ Skip').setStyle(ButtonStyle.Secondary)
        )];

    } else if (step === 'pick_embed_desc') {
        embed = stepEmbed('Final Step: Embed Description', 'Enter a custom description for the verification embed that members will see, or skip to use the default.');
        components = [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`vsetup_enterdesc_${interaction.user.id}`).setLabel('Enter Description').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`vsetup_skipdesc_${interaction.user.id}`).setLabel('⏭️ Skip').setStyle(ButtonStyle.Secondary)
        )];
    }

    const payload = { embeds: [embed], components };
    if (isDeferred) return interaction.editReply(payload);
    // Already answered (e.g. "✅ Roles saved") — send the next step as a follow-up instead
    if (interaction.replied || interaction.deferred) return interaction.followUp({ ...payload, flags: 64 });
    if (interaction.isModalSubmit?.() || interaction.isChatInputCommand?.()) return interaction.reply({ ...payload, flags: 64 });
    if (interaction.isButton?.() || interaction.isAnySelectMenu?.()) return interaction.update(payload);
    return interaction.reply({ ...payload, flags: 64 });
}

// ─────────────────────────────────────────────────────────────
// FINISH SETUP — save config and post embed
// ─────────────────────────────────────────────────────────────

// The verification panel (embed + department dropdown + button), built from a saved config or a setup session
async function buildVerifyPanel(cfg) {
    const guildId = cfg.guildId;
    const hasRanksForCard = cfg.rankCategories?.length > 0;
    const imgBuf = await generateVerifyCard(cfg.guildName, hasRanksForCard ? {} : {
        pills: [{ label: 'PRESS VERIFY', bg: 'rgba(20,90,55,0.85)', fg: 'rgba(170,255,200,1)', glow: true }] }).catch(() => null);
    const attachment = imgBuf ? { attachment: imgBuf, name: 'verify.png' } : null;

    const verifyEmbed = new EmbedBuilder()
        .setColor(0x7c3aed)
        .setTitle(`✅ Verify — ${cfg.guildName || 'Kavià Café'}`.slice(0, 256))
        .setDescription(cfg.embedDescription || 'Click the button below to verify yourself in this server.')
        .setImage(attachment ? 'attachment://verify.png' : null)
        .setFooter({ text: 'Kavià Café' });

    const hasRanks = cfg.rankCategories?.length > 0;
    const needsButton = cfg.method === 'button';

    // Build instructions note
    const methodNote = {
        button: hasRanks
            ? '**How it works**\n> **1.** Pick your department in the dropdown below\n> **2.** Press **✅ Verify** and enter your Roblox username\n> **3.** That department\'s leads approve you, and you get your role 🎉'
            : '> Press **✅ Verify** below to get access.',
        slash:  hasRanks ? '> Pick your department below, then run **/verify**.' : '> Run **/verify** to verify yourself.',
        dm:     hasRanks ? '> Pick your department below, then click **Start Verification**.' : '> Click the button below — the bot will DM you a few questions.',
        format: hasRanks
            ? (cfg.formatStrict
                ? `> Pick your department below, then post your verification using the required format:\n${(cfg.formatFields || []).map(f => `> **${f}:**`).join('\n')}`
                : '> Pick your department below, then send a message in this channel.')
            : (cfg.formatStrict
                ? `> Post your verification in this channel using the required format:\n${(cfg.formatFields || []).map(f => `> **${f}:**`).join('\n')}`
                : '> Send a message in this channel to submit your verification.')
    }[cfg.method] || '';
    verifyEmbed.setDescription((cfg.embedDescription || 'Welcome!') + (methodNote ? `\n\n${methodNote}` : ''));

    const components = [];

    // Rank dropdown (shown first if ranks exist)
    if (hasRanks) {
        components.push(new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(`verify_pick_rank_${guildId}`)
                .setPlaceholder('🏢 Pick your department…')
                .addOptions(cfg.rankCategories.map(c => ({ label: c.name.slice(0, 100), value: c.roleId, emoji: '🏢',
                    description: deptApprovers(c).length ? 'Your department\'s leads approve your request' : 'Staff approve your request' })))
        ));
    }

    // Action button
    if (needsButton || cfg.method === 'dm') {
        components.push(new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(cfg.method === 'dm' ? `verify_dm_start_${guildId}` : `verify_click_${guildId}`)
                .setLabel(cfg.method === 'dm' ? '💬 Start Verification' : '✅ Verify')
                .setStyle(cfg.method === 'dm' ? ButtonStyle.Primary : ButtonStyle.Success)
        ));
    }

    const msgPayload = {
        embeds: [verifyEmbed],
        ...(attachment ? { files: [attachment] } : {}),
        ...(components.length ? { components } : {})
    };

    return msgPayload;
}


// ─────────────────────────────────────────────────────────────
// EDIT an existing setup (add/remove departments, approvers, text) without starting over
// ─────────────────────────────────────────────────────────────
async function refreshVerifyPanel(client, config, { postIfMissing = true } = {}) {
    const ch = config.channelId ? await client.channels.fetch(config.channelId).catch(() => null) : null;
    if (!ch?.isTextBased()) return false;
    const cfg = { ...(config.toObject ? config.toObject() : config), guildId: config.guildId };
    const payload = await buildVerifyPanel(cfg);
    let msg = config.panelMessageId ? await ch.messages.fetch(config.panelMessageId).catch(() => null) : null;
    if (!msg) {
        const recent = await ch.messages.fetch({ limit: 50 }).catch(() => null);
        msg = recent ? [...recent.values()].find(m => m.author.id === client.user.id &&
            m.components.some(r => r.components.some(c => String(c.customId || '').startsWith('verify_') && String(c.customId).endsWith(`_${config.guildId}`)))) : null;
    }
    if (msg) {
        await msg.edit({ ...payload, attachments: [] }).catch(() => {});
    } else if (postIfMissing) {
        msg = await ch.send(payload).catch(() => null);
    } else {
        return false;
    }
    if (msg) { const { VerifyConfig } = db(); await VerifyConfig.updateOne({ guildId: config.guildId }, { panelMessageId: msg.id }); }
    return !!msg;
}

function verifyEditMenu(config, userId, note = '') {
    const cats = config.rankCategories || [];
    const embed = new EmbedBuilder().setColor(0x7c3aed).setTitle(`⚙️ Verification — ${config.guildName || 'this server'}`)
        .setDescription('Verification is already set up here. Change what you need below — the panel updates by itself.')
        .addFields(
            { name: '👥 Role everyone gets', value: config.roleIds?.length ? config.roleIds.map(r => `<@&${r}>`).join(', ') : '*None*', inline: true },
            { name: '📍 Panel channel', value: config.channelId ? `<#${config.channelId}>` : '—', inline: true },
            { name: `🏢 Departments (${cats.length})`, value: cats.length
                ? cats.map(c => `• **${c.name}** → <@&${c.roleId}>\n  ${deptSummary(c)}`).join('\n').slice(0, 1024)
                : '*None — members just press Verify*' });
    const rows = [
        new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder().setCustomId(`vsel_edadd_${userId}`)
            .setPlaceholder('➕ Add department roles…').setMinValues(1).setMaxValues(Math.max(1, Math.min(10, 25 - cats.length)))),
    ];
    if (cats.length) {
        const opts = cats.slice(0, 25).map((c, i) => ({ label: c.name.slice(0, 100), value: String(i) }));
        rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`vsetup_edappr_${userId}`).setPlaceholder('⚙️ Department settings (channel, pings, who accepts)…').addOptions(opts)));
        rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`vsetup_edremove_${userId}`).setPlaceholder('➖ Remove a department…').addOptions(opts)));
    }
    rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`vsetup_eddesc_${userId}`).setLabel('✏️ Edit welcome text').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`vsetup_edrestart_${userId}`).setLabel('🔄 Start over').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`vsetup_eddone_${userId}`).setLabel('✅ Done').setStyle(ButtonStyle.Success)));
    return { content: note || null, embeds: [embed], components: rows };
}

// ── Per-department settings: where requests go, who's pinged, who can accept/deny ──
function deptApprovers(d) {
    const a = (d?.approverRoleIds || []).filter(Boolean);
    return a.length ? a : (d?.approverRoleId ? [d.approverRoleId] : []);
}
function deptPings(d) {
    if (d?.pingNone) return [];
    const p = (d?.pingRoleIds || []).filter(Boolean);
    return p.length ? p : deptApprovers(d);
}
function deptOf(config, roleId) {
    return roleId ? (config.rankCategories || []).find(c => c.roleId === roleId) || null : null;
}
function deptSummary(d) {
    const appr = deptApprovers(d);
    const pings = deptPings(d);
    return `📥 ${d.reviewChannelId ? `<#${d.reviewChannelId}>` : '*shared #verify-requests*'} · 🔔 ${d.pingNone ? '*nobody*' : pings.length ? pings.map(r => `<@&${r}>`).join(' ') : '*general*'} · ✅ ${appr.length ? appr.map(r => `<@&${r}>`).join(' ') : '*general approvers*'}`;
}

// mode: 's' = first-time setup (session), 'e' = editing a saved setup
function deptScreen(cats, i, userId, mode, queue = []) {
    const d = cats[i];
    const pos = queue.indexOf(i);
    const isLast = pos === -1 || pos === queue.length - 1;
    const appr = deptApprovers(d);
    const embed = new EmbedBuilder().setColor(0x7c3aed)
        .setTitle(`🏢 ${d.name}${queue.length > 1 ? ` (${pos + 1} of ${queue.length})` : ''}`.slice(0, 256))
        .setDescription(`Set up how **${d.name}** verifications work. Use the 3 menus, then press **${isLast ? 'Done' : 'Next'}**.`)
        .addFields(
            { name: '📥 Requests go to', value: d.reviewChannelId ? `<#${d.reviewChannelId}>` : '*Not picked — the shared #verify-requests channel*' },
            { name: '🔔 Pinged on a new request', value: d.pingNone ? '*Nobody*' : (d.pingRoleIds?.length ? d.pingRoleIds.map(r => `<@&${r}>`).join(' ') : (appr.length ? `*Same as who accepts*` : '*The general notify role*')) },
            { name: '✅ Can accept / deny', value: appr.length ? `${appr.map(r => `<@&${r}>`).join(' ')} *(or anyone ranked above)*` : '*Not picked — the general approvers*' });
    const chSel = new ChannelSelectMenuBuilder().setCustomId(`vsel_dept_ch_${mode}_${i}_${userId}`)
        .setPlaceholder(`📥 Which channel should ${d.name} requests go to?`.slice(0, 150))
        .addChannelTypes(ChannelType.GuildText).setMinValues(0).setMaxValues(1);
    if (d.reviewChannelId) chSel.setDefaultChannels(d.reviewChannelId);
    const pingSel = new RoleSelectMenuBuilder().setCustomId(`vsel_dept_ping_${mode}_${i}_${userId}`)
        .setPlaceholder('🔔 Which roles get pinged? (clear it = nobody)').setMinValues(0).setMaxValues(5);
    if (d.pingRoleIds?.length) pingSel.setDefaultRoles(...d.pingRoleIds.slice(0, 5));
    const apprSel = new RoleSelectMenuBuilder().setCustomId(`vsel_dept_appr_${mode}_${i}_${userId}`)
        .setPlaceholder('✅ Which roles can accept / deny?').setMinValues(1).setMaxValues(5);
    if (appr.length) apprSel.setDefaultRoles(...appr.slice(0, 5));
    const prev = pos > 0 ? cats[queue[pos - 1]] : null;
    const buttons = [new ButtonBuilder().setCustomId(`vsetup_dnext_${mode}_${i}_${userId}`)
        .setLabel(isLast ? '✅ Done' : 'Next ➡️').setStyle(isLast ? ButtonStyle.Success : ButtonStyle.Primary)];
    if (prev) buttons.push(new ButtonBuilder().setCustomId(`vsetup_dcopy_${mode}_${i}_${userId}`)
        .setLabel(`📋 Same as ${prev.name}`.slice(0, 80)).setStyle(ButtonStyle.Secondary));
    if (mode === 'e') buttons.push(new ButtonBuilder().setCustomId(`vsetup_edback_${userId}`).setLabel('⬅️ Back').setStyle(ButtonStyle.Secondary));
    return { content: null, embeds: [embed], components: [
        new ActionRowBuilder().addComponents(chSel),
        new ActionRowBuilder().addComponents(pingSel),
        new ActionRowBuilder().addComponents(apprSel),
        new ActionRowBuilder().addComponents(...buttons)] };
}

// Make sure the roles that handle a department can actually see its channel
async function ensureDeptAccess(ch, roleIds) {
    for (const rid of [...new Set(roleIds.filter(Boolean))]) {
        if (ch.permissionsFor?.(rid)?.has(PermissionFlagsBits.ViewChannel)) continue;
        await ch.permissionOverwrites?.edit(rid, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true }).catch(() => {});
    }
}

// Which channel a request goes to: the department's own channel, else the shared one
async function getRequestChannel(client, config, rankRoleId) {
    const d = deptOf(config, rankRoleId);
    if (d?.reviewChannelId) {
        const ch = await client.channels.fetch(d.reviewChannelId).catch(() => null);
        if (ch?.isTextBased?.()) { await ensureDeptAccess(ch, [...deptApprovers(d), ...deptPings(d)]); return ch; }
    }
    return ensureReviewChannel(client, config);
}

async function finishSetup(interaction, session, client) {
    const { VerifyConfig } = db();
    const guildId = interaction.guild?.id || session.guildId;

    // Save to DB
    await VerifyConfig.findOneAndUpdate(
        { guildId },
        {
            guildId,
            guildName: session.guildName,
            method: session.method,
            roleIds: session.roleIds,
            channelId: session.channelId,
            embedDescription: session.embedDescription || null,
            // approval flow (dm / format)
            approvalRoleId: session.approvalRoleId || null,
            reviewChannelId: session.reviewChannelId || null,
            logChannelId: session.logChannelId || null,
            // dm questions
            dmQuestions: session.dmQuestions || [],
            // format
            formatStrict: session.formatStrict ?? false,
            formatFields: session.formatFields || [],
            // rank categories
            rankCategories: session.rankCategories || [],
            // notify role
            notifyRoleId: session.notifyRoleId || null,
            updatedAt: new Date()
        },
        { upsert: true, returnDocument: 'after' }
    );

    pendingSetups.delete(interaction.user.id);

    // Post the verification embed in the chosen channel
    const channel = await client.channels.fetch(session.channelId).catch(() => null);
    if (!channel) {
        const payload = { content: '✅ Config saved! But I couldn\'t find the verify channel — double-check the ID and re-run setup.', embeds: [], components: [] };
        if (interaction.deferred || interaction.replied) return interaction.editReply(payload);
        return interaction.update(payload);
    }

    const msgPayload = await buildVerifyPanel({ ...session, guildId });
    const sentPanel = await channel.send(msgPayload);
    await VerifyConfig.updateOne({ guildId }, { panelMessageId: sentPanel.id }).catch(() => {});

    const successPayload = { content: `✅ Verification system set up! Embed posted in <#${session.channelId}>.`, embeds: [], components: [] };
    if (interaction.deferred || interaction.replied) return interaction.editReply(successPayload);
    return interaction.update(successPayload);
}

// ─────────────────────────────────────────────────────────────
// VERIFY HELPERS — assign roles + send card
// ─────────────────────────────────────────────────────────────

async function doVerify(interaction, config, client, rankRoleId = null) {
    const member = interaction.member;
    const guildId = interaction.guild.id;

    // Check already verified (has ALL configured roles)
    const hasAll = config.roleIds.length > 0 && config.roleIds.every(rid => member.roles.cache.has(rid));
    if (hasAll) {
        const reply = interaction.deferred ? interaction.editReply.bind(interaction) : (p) => interaction.reply({ ...p, flags: 64 });
        return reply({ content: '✅ You\'re already verified in this server!' });
    }

    // Assign base verify roles
    for (const rid of config.roleIds) {
        await member.roles.add(rid).catch(() => {});
    }

    // Assign rank role (if selected)
    if (rankRoleId) {
        await member.roles.add(rankRoleId).catch(() => {});
    }

    // Notify role ping in log channel (if configured)
    if (config.notifyRoleId && config.logChannelId) {
        const logCh = await client.channels.fetch(config.logChannelId).catch(() => null);
        if (logCh) {
            const rankInfo = rankRoleId
                ? config.rankCategories?.find(c => c.roleId === rankRoleId)
                : null;
            await logCh.send({
                content: `<@&${config.notifyRoleId}>`,
                embeds: [new EmbedBuilder()
                    .setColor(0x22c55e)
                    .setTitle('✅ Member Verified')
                    .setDescription(`<@${interaction.user.id}> (${interaction.user.tag}) verified in **${config.guildName}**${rankInfo ? `\n**Rank:** ${rankInfo.name}` : ''}`)
                    .setTimestamp()]
            }).catch(() => {});
        }
    }

    // Send card to user
    const imgBuf = await generateVerifyCard(config.guildName, { mode: 'verified' }).catch(() => null);
    const payload = {
        content: `✅ You've been verified in **${config.guildName}**!`,
        ...(imgBuf ? { files: [{ attachment: imgBuf, name: 'verified.png' }] } : {})
    };
    if (interaction.deferred) return interaction.editReply(payload);
    return interaction.reply({ ...payload, flags: 64 });
}

// Send a pending verification request to the review channel for staff approval
async function sendApprovalRequest(client, config, userId, userTag, guildId, answers, interaction, rankName = null, rankRoleId = null, robloxLine = null, extra = {}) {
    const { VerifyRequest } = db();

    const req = await VerifyRequest.create({
        guildId,
        userId,
        userTag,
        answers,
        rankName: rankName || null,
        rankRoleId: rankRoleId || null,
        status: 'pending',
        reviewChannelId: config.reviewChannelId,
        logChannelId: config.logChannelId,
        createdAt: new Date()
    });

    const reviewCh = await getRequestChannel(client, config, rankRoleId);
    if (!reviewCh) return;
    if (reviewCh.id !== req.reviewChannelId) await VerifyRequest.updateOne({ _id: req._id }, { reviewChannelId: reviewCh.id }).catch(() => {});

    let desc = `**User:** <@${userId}> (${userTag})\n**Server:** ${config.guildName}`;
    if (rankName) desc += `\n**Selected Rank:** ${rankName}`;
    if (robloxLine) desc += `\n**Roblox:** ${robloxLine}`;
    if (extra.invitedBy) {
        // Try to match "vee" to a member so staff can click them
        const g = client.guilds.cache.get(guildId);
        const q = extra.invitedBy.replace(/^@/, '').toLowerCase();
        const idHit = extra.invitedBy.match(/(\d{17,20})/)?.[1];
        const found = g ? (idHit ? g.members.cache.get(idHit) : null) || [...((await g.members.search({ query: q.slice(0, 32), limit: 5 }).catch(() => null))?.values() || [])].find(m =>
            [m.user.username, m.displayName, m.user.globalName].filter(Boolean).some(n => n.toLowerCase() === q)) : null;
        desc += `\n**Invited by:** ${found ? `${found} (${found.user.username})` : extra.invitedBy.slice(0, 80)}`;
    }

    const embed = new EmbedBuilder()
        .setColor(0xf59e0b)
        .setTitle('📋 Verification Request')
        .setDescription(desc)
        .setFooter({ text: `Request ID: ${req._id}` })
        .setTimestamp();

    const proofFiles = await downloadProofFiles(extra.proofFiles);
    if (extra.proof || proofFiles.length) {
        const lines = [];
        if (extra.proof) lines.push(cleanProofText(extra.proof));
        if (proofFiles.length) lines.push(`📷 ${proofFiles.length} screenshot${proofFiles.length === 1 ? '' : 's'} attached below`);
        embed.addFields({ name: '📎 Proof', value: lines.join('\n').slice(0, 1024) });
        const firstImg = proofFiles.find(f => f.isImage);
        if (firstImg) embed.setImage(`attachment://${firstImg.name}`);
        else {
            const img = extra.proof?.match(/https?:\/\/\S+\.(png|jpe?g|gif|webp)(\?\S*)?/i)?.[0];
            if (img) embed.setImage(img);
        }
    }

    if (answers && answers.length) {
        const fields = config.method === 'dm'
            ? answers.map((a, i) => ({ name: config.dmQuestions[i] || `Q${i + 1}`, value: a || '*no answer*', inline: false }))
            : [{ name: 'Submission', value: answers[0] || '*empty*', inline: false }];
        embed.addFields(fields.slice(0, 25));
    }

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`verify_approve_${req._id}`).setLabel('✅ Approve').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`verify_deny_${req._id}`).setLabel('❌ Deny').setStyle(ButtonStyle.Danger)
    );

    // Ping: that department's approver if it has one, otherwise the general approver + notify role
    const dept = deptOf(config, rankRoleId);
    const deptAppr = deptApprovers(dept);
    const pings = dept && (deptAppr.length || dept.pingNone || dept.pingRoleIds?.length) ? deptPings(dept).map(r => `<@&${r}>`).join(' ') : [
        config.approvalRoleId ? `<@&${config.approvalRoleId}>` : '',
        config.notifyRoleId && config.notifyRoleId !== config.approvalRoleId ? `<@&${config.notifyRoleId}>` : ''
    ].filter(Boolean).join(' ');
    if (deptAppr.length) embed.addFields({ name: '👥 Can accept / deny', value: `${deptAppr.map(r => `<@&${r}>`).join(' ')} (or anyone ranked above)` });
    await reviewCh.send({ content: pings || undefined, embeds: [embed], components: [row], allowedMentions: { roles: (pings.match(/\d{17,20}/g) || []) },
        files: proofFiles.map(f => new AttachmentBuilder(f.buffer, { name: f.name })) });

    // Acknowledge to user
    if (interaction) {
        await interaction.reply({ content: '📋 Your verification has been submitted! Staff will review it shortly.', flags: 64 }).catch(() => {});
    }
}

// ─────────────────────────────────────────────────────────────
// RANK APPROVAL — picking a rank (e.g. Beta Tester) on a Verify-button or /verify
// panel no longer gives roles instantly: staff approve it first.
// ─────────────────────────────────────────────────────────────

// Private #verify-requests channel next to the verify channel (made once, saved to the config)
async function ensureReviewChannel(client, config) {
    if (config.reviewChannelId) {
        const ch = await client.channels.fetch(config.reviewChannelId).catch(() => null);
        if (ch) {
            // Make sure every department's approvers can see it (added later = no access yet)
            for (const rid of (config.rankCategories || []).filter(c => !c.reviewChannelId).flatMap(deptApprovers)) {
                if (!ch.permissionOverwrites?.cache.has(rid)) await ch.permissionOverwrites.edit(rid, { ViewChannel: true, SendMessages: true }).catch(() => {});
            }
            return ch;
        }
    }
    const guild = client.guilds.cache.get(config.guildId) || await client.guilds.fetch(config.guildId).catch(() => null);
    if (!guild) return null;
    const verifyCh = config.channelId ? await client.channels.fetch(config.channelId).catch(() => null) : null;
    const overwrites = [
        { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks] },
    ];
    for (const rid of [config.approvalRoleId, config.notifyRoleId, ...(config.rankCategories || []).filter(c => !c.reviewChannelId).flatMap(deptApprovers)]) {
        if (rid && guild.roles.cache.has(rid) && !overwrites.some(o => o.id === rid)) overwrites.push({ id: rid, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] });
    }
    const ch = await guild.channels.create({
        name: 'verify-requests',
        type: ChannelType.GuildText,
        parent: verifyCh?.parentId || undefined,
        topic: 'Rank verification requests — approve or deny with the buttons.',
        permissionOverwrites: overwrites,
    }).catch(err => { console.error('[verify] could not create review channel:', err.message); return null; });
    if (!ch) return null;
    const { VerifyConfig } = db();
    await VerifyConfig.updateOne({ guildId: config.guildId }, { reviewChannelId: ch.id });
    config.reviewChannelId = ch.id;
    console.log(`[verify] Created #verify-requests in ${guild.name}`);
    return ch;
}

// ── Roblox account + Kavià Café group check ──
const KAVIA_GROUP_ID = '13827902';
const KAVIA_GROUP_URL = 'https://www.roblox.com/communities/13827902/Kavi-Cafe#!/about';

// { id, username, inGroup: true/false/null, rank } — null if no such account
async function robloxGroupCheck(input) {
    const name = String(input || '').trim().replace(/^@/, '');
    try {
        let user;
        const byId = name.match(/roblox\.com\/users\/(\d+)/i);
        if (byId) {
            const r = await fetch(`https://users.roblox.com/v1/users/${byId[1]}`);
            if (!r.ok) return r.status === 404 || r.status === 400 ? null : { username: name, inGroup: null };
            const u = await r.json(); user = { id: String(u.id), username: u.name };
        } else {
            if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) return null;
            const r = await fetch('https://users.roblox.com/v1/usernames/users', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ usernames: [name], excludeBannedUsers: false })
            });
            if (!r.ok) return { username: name, inGroup: null };
            const u = (await r.json())?.data?.[0];
            if (!u) return null;
            user = { id: String(u.id), username: u.name };
        }
        const g = await fetch(`https://groups.roblox.com/v1/users/${user.id}/groups/roles`).then(r => r.ok ? r.json() : null).catch(() => null);
        if (!g) return { ...user, inGroup: null };
        const m = (g.data || []).find(x => String(x.group?.id) === KAVIA_GROUP_ID);
        return { ...user, inGroup: !!m, rank: m?.role?.name || null };
    } catch { return { username: name, inGroup: null }; }
}

function robloxStaffLine(rbx) {
    if (!rbx) return null;
    const who = rbx.id ? `[${rbx.username}](https://www.roblox.com/users/${rbx.id}/profile)` : `**${rbx.username}**`;
    if (rbx.inGroup === true)  return `${who} — ✅ In the group (**${rbx.rank}**)`;
    if (rbx.inGroup === false) return `${who} — ❌ Not in the Kavià Café group`;
    return `${who} — ⚠️ Couldn't check the group (Roblox didn't respond)`;
}

function robloxUsernameModal(guildId) {
    return new ModalBuilder().setCustomId(`verify_rbxmodal_${guildId}`).setTitle('Verify').addLabelComponents(
        new LabelBuilder().setLabel('Your Roblox username').setDescription('Your username, not your display name')
            .setTextInputComponent(new TextInputBuilder().setCustomId('roblox_username')
                .setStyle(TextInputStyle.Short).setMinLength(3).setMaxLength(60).setRequired(true)),
        new LabelBuilder().setLabel('Who invited you? (optional)')
            .setTextInputComponent(new TextInputBuilder().setCustomId('invited_by')
                .setPlaceholder('Their Discord name, e.g. vee').setStyle(TextInputStyle.Short).setMaxLength(80).setRequired(false)),
        new LabelBuilder().setLabel('Proof screenshot (optional)').setDescription('Upload a screenshot straight from your phone or PC')
            .setFileUploadComponent(new FileUploadBuilder().setCustomId('proof_file').setRequired(false).setMinValues(0).setMaxValues(3)),
        new LabelBuilder().setLabel('Proof note (optional)').setDescription('Or explain who can confirm you')
            .setTextInputComponent(new TextInputBuilder().setCustomId('proof')
                .setPlaceholder('e.g. "I was a tester in the old server, ask Vee"').setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(false))
    );
}

// Discord message/channel links show as "#unknown" when staff can't see that channel (another server, or someone's DMs).
// Turn them into a labelled link instead.
function cleanProofText(text) {
    return String(text).replace(/https?:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/channels\/(\d+|@me)\/(\d+)(?:\/(\d+))?/gi,
        (url, g, c, m) => `[🔗 Discord ${m ? 'message' : 'channel'} link](${url})${g === '@me' ? ' *(in their DMs — staff can\'t open it)*' : ''}`);
}

// Modal uploads are temporary links → download them so they can be re-posted with the request (they'd expire otherwise)
async function downloadProofFiles(files) {
    const out = [];
    for (const [i, f] of (files || []).slice(0, 3).entries()) {
        try {
            if (f.size && f.size > 8 * 1024 * 1024) continue;
            const r = await fetch(f.url);
            if (!r.ok) continue;
            const ext = (f.name?.match(/\.(png|jpe?g|gif|webp|mp4|mov)$/i)?.[0] || '.png').toLowerCase();
            out.push({ buffer: Buffer.from(await r.arrayBuffer()), name: `proof_${i + 1}${ext}`, isImage: /\.(png|jpe?g|gif|webp)$/.test(ext) });
        } catch { /* skip that file */ }
    }
    return out;
}

// interaction must already be deferred (ephemeral)
async function requestRankApproval(interaction, config, client, rankPick, rbx = null, extra = {}) {
    const { VerifyRequest } = db();
    const member = interaction.member;
    if (config.roleIds.every(r => member.roles.cache.has(r)) && member.roles.cache.has(rankPick.rankRoleId)) {
        return interaction.editReply({ content: `✅ You're already verified as **${rankPick.rankName}**!` });
    }
    const existing = await VerifyRequest.findOne({ guildId: config.guildId, userId: interaction.user.id, status: 'pending' });
    if (existing) {
        return interaction.editReply({ content: `⏳ You already have a verification waiting for staff${existing.rankName ? ` (**${existing.rankName}**)` : ''}. You'll get a DM once it's handled.` });
    }
    const reviewCh = await getRequestChannel(client, config, rankPick.rankRoleId);
    if (!reviewCh) {
        return interaction.editReply({ content: '❌ Verification requests can\'t be sent right now. Please contact a staff member.' });
    }
    await sendApprovalRequest(client, config, interaction.user.id, interaction.user.tag, config.guildId, [], null, rankPick.rankName, rankPick.rankRoleId, robloxStaffLine(rbx), extra);
    const notInGroup = rbx?.inGroup === false;
    return interaction.editReply({
        content: `📋 Your request to verify as **${rankPick.rankName}** has been sent to staff. You'll get a DM once it's approved.` +
            (notInGroup ? `\n\n⚠️ **${rbx.username}** isn't in the Kavià Café Roblox group yet — join it so staff can approve you.` : ''),
        components: notInGroup ? [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Join Kavià Café Group').setEmoji('👥').setURL(KAVIA_GROUP_URL))] : []
    });
}

// ─────────────────────────────────────────────────────────────
// ONE-TIME PING PER SERVER
// ─────────────────────────────────────────────────────────────

async function sendOneTimePings(client, botPermsRoleMap) {
    const { VerifyConfig, VerifySetupPing } = db();

    for (const guild of client.guilds.cache.values()) {
        try {
            // Skip if already pinged
            const pinged = await VerifySetupPing.findOne({ guildId: guild.id });
            if (pinged) continue;

            // Skip if already configured
            const existing = await VerifyConfig.findOne({ guildId: guild.id });
            if (existing) {
                // Mark as pinged anyway so we never ping a configured server
                await VerifySetupPing.create({ guildId: guild.id, sentAt: new Date() });
                continue;
            }

            // Find the bot perms role in this guild
            const botPermsRoleId = botPermsRoleMap[guild.id];
            if (!botPermsRoleId) continue;

            // Post in the first text channel the bot can send in
            const channel = guild.channels.cache
                .filter(c => c.type === ChannelType.GuildText && c.permissionsFor(guild.members.me)?.has('SendMessages'))
                .sort((a, b) => a.position - b.position)
                .first();
            if (!channel) continue;

            const embed = new EmbedBuilder()
                .setColor(0x7c3aed)
                .setTitle('🔐 Verification System Available')
                .setDescription(`Hey <@&${botPermsRoleId}>! 👋\n\nWould you like to set up a **verification system** for this server?\n\nStaff with the bot permissions role can run **/setup verification** to configure it — choose from buttons, slash commands, DM questions, or channel format verification.\n\n*This message will only appear once.*`)
                .setFooter({ text: 'Kavià Café Staff Bot' });

            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`verify_setup_start_${guild.id}`).setLabel('🔧 Set Up Verification').setStyle(ButtonStyle.Primary),
                new ButtonBuilder().setCustomId(`verify_setup_dismiss_${guild.id}`).setLabel('Not Now').setStyle(ButtonStyle.Secondary)
            );

            await channel.send({ embeds: [embed], components: [row] });
            await VerifySetupPing.create({ guildId: guild.id, sentAt: new Date() });
        } catch (e) {
            console.warn(`[verify] One-time ping failed for ${guild.name}:`, e.message);
        }
    }
}

// ─────────────────────────────────────────────────────────────
// INTERACTION HANDLER  (export this — called from index.js)
// ─────────────────────────────────────────────────────────────

async function handleVerificationInteraction(interaction, client) {
    const { VerifyConfig, VerifyRequest } = db();
    const userId = interaction.user.id;
    const id = interaction.customId || '';

    // ── /setup verification ───────────────────────────────────────────────────
    if (interaction.isChatInputCommand?.() && interaction.commandName === 'setup' && interaction.options.getSubcommand() === 'verification') {
        // Permission check: bot perms role only (checked via REQUIRED_BUTTON_ROLE_ID passed in or member perms)
        if (!interaction.member.permissions.has(PermissionFlagsBits.ManageGuild) &&
            !interaction.member.roles.cache.has(process.env.BOT_PERMS_ROLE_ID)) {
            return interaction.reply({ content: '❌ You need the bot permissions role to run this command.', flags: 64 });
        }
        const existing = await VerifyConfig.findOne({ guildId: interaction.guild.id });
        if (existing) {
            pendingSetups.set(userId, { guildId: interaction.guild.id, guildName: interaction.guild.name, editing: true });
            return interaction.reply({ ...verifyEditMenu(existing, userId), flags: 64 });
        }
        const session = {
            guildId: interaction.guild.id,
            guildName: interaction.guild.name,
            step: 'pick_method'
        };
        pendingSetups.set(userId, session);
        return sendStep(interaction, session);
    }

    // ── /verify ───────────────────────────────────────────────────────────────
    if (interaction.isChatInputCommand?.() && interaction.commandName === 'verify') {
        const config = await VerifyConfig.findOne({ guildId: interaction.guild.id });
        if (!config) return interaction.reply({ content: '❌ Verification isn\'t set up for this server yet.', flags: 64 });
        if (config.method !== 'slash') return interaction.reply({ content: '❌ This server uses a different verification method.', flags: 64 });

        // Pick up rank selection if present
        const rankPick = pendingRankPick.get(userId);
        const rankRoleId = (rankPick?.guildId === interaction.guild.id) ? rankPick.rankRoleId : null;
        if (config.rankCategories?.length && !rankRoleId) {
            return interaction.reply({ content: '⚠️ Please pick your department from the dropdown in the verify channel before running `/verify`.', flags: 64 });
        }
        if (rankRoleId) return interaction.showModal(robloxUsernameModal(interaction.guild.id));
        return doVerify(interaction, config, client, rankRoleId);
    }

    // ── One-time ping buttons ─────────────────────────────────────────────────
    if (id.startsWith('verify_setup_start_')) {
        const guildId = id.replace('verify_setup_start_', '');
        if (interaction.guild?.id !== guildId) return;
        if (!interaction.member.permissions.has(PermissionFlagsBits.ManageGuild) &&
            !interaction.member.roles.cache.has(process.env.BOT_PERMS_ROLE_ID)) {
            return interaction.reply({ content: '❌ You need the bot permissions role to do this.', flags: 64 });
        }
        const session = { guildId, guildName: interaction.guild.name, step: 'pick_method' };
        pendingSetups.set(userId, session);
        return interaction.reply({ embeds: [stepEmbed('Step 1: Verify Method', 'How should members verify in this server?')], components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`vsetup_method_button_${userId}`).setLabel('🔘 Button').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`vsetup_method_slash_${userId}`).setLabel('⌨️ /verify Command').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`vsetup_method_dm_${userId}`).setLabel('💬 DM Questions').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId(`vsetup_method_format_${userId}`).setLabel('📋 Channel Format').setStyle(ButtonStyle.Secondary)
        )], flags: 64 });
    }

    if (id.startsWith('verify_setup_dismiss_')) {
        return interaction.update({ content: 'Got it! You can run **/setup verification** any time to set it up.', embeds: [], components: [] });
    }

    // ── Setup wizard buttons ──────────────────────────────────────────────────
    const session = pendingSetups.get(userId);

    // ── Editing an existing setup ──
    if (id.startsWith('vsetup_ed') && id.endsWith(`_${userId}`)) {
        if (!session?.editing) return interaction.reply({ content: '❌ This menu expired. Run `/setup verification` again.', flags: 64 });
        const config = await VerifyConfig.findOne({ guildId: session.guildId });
        if (!config) return interaction.update({ content: '❌ Verification isn\'t set up anymore.', embeds: [], components: [] });
        const action = id.slice('vsetup_ed'.length, -(userId.length + 1));
        if (action === 'done') { pendingSetups.delete(userId); return interaction.update({ content: '✅ All saved.', embeds: [], components: [] }); }
        if (action === 'back') return interaction.update(verifyEditMenu(config, userId));
        if (action === 'restart') {
            const fresh = { guildId: session.guildId, guildName: session.guildName, step: 'pick_method' };
            pendingSetups.set(userId, fresh);
            return sendStep(interaction, fresh);
        }
        if (action === 'desc') {
            return interaction.showModal(new ModalBuilder().setCustomId(`vsetup_modal_eddesc_${userId}`).setTitle('Welcome text').addComponents(
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Shown on the verification panel')
                    .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1500).setValue((config.embedDescription || 'Welcome!').slice(0, 1500)))));
        }
        if (action === 'remove') {
            const i = Number(interaction.values[0]);
            const [gone] = config.rankCategories.splice(i, 1);
            await config.save();
            await refreshVerifyPanel(client, config);
            return interaction.update(verifyEditMenu(config, userId, gone ? `🗑️ Removed **${gone.name}**. The panel is updated.` : ''));
        }
        if (action === 'appr') {
            const i = Number(interaction.values[0]);
            session.deptQueue = [i];
            pendingSetups.set(userId, session);
            return interaction.update(deptScreen(config.rankCategories, i, userId, 'e', [i]));
        }
        return false;
    }

    // ── Setup wizard: role / channel pickers (no IDs needed) ──
    if (id.startsWith('vsel_') && id.endsWith(`_${userId}`)) {
        if (!session) return interaction.reply({ content: '❌ Session expired. Run `/setup verification` again.', flags: 64 });
        const what = id.slice(5, -(userId.length + 1));
        const v = interaction.values || [];
        let note = '';
        const dsel = what.match(/^dept_(ch|ping|appr)_(s|e)_(\d+)$/);
        if (dsel) {
            const [, field, mode, idxStr] = dsel; const i = Number(idxStr);
            const config = mode === 'e' ? await VerifyConfig.findOne({ guildId: session.guildId }) : null;
            if (mode === 'e' && !config) return interaction.update({ content: '❌ Verification isn\'t set up anymore.', embeds: [], components: [] });
            const cats = mode === 'e' ? config.rankCategories : (session.rankCategories || []);
            const d = cats[i];
            if (!d) return interaction.reply({ content: '❌ That department is gone.', flags: 64 });
            let warn = '';
            if (field === 'ch') {
                d.reviewChannelId = v[0] || null;
                const ch = v[0] ? interaction.guild.channels.cache.get(v[0]) : null;
                const me = interaction.guild.members.me;
                if (ch && me && !ch.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks]))
                    warn = `⚠️ I can't post in <#${v[0]}> — give the bot **View Channel**, **Send Messages** and **Embed Links** there.`;
            } else if (field === 'ping') {
                d.pingRoleIds = v; d.pingNone = v.length === 0;
            } else {
                d.approverRoleIds = v; d.approverRoleId = v[0] || null;
            }
            if (d.reviewChannelId) {
                const ch = interaction.guild.channels.cache.get(d.reviewChannelId);
                if (ch) await ensureDeptAccess(ch, [...deptApprovers(d), ...deptPings(d)]);
            }
            if (mode === 'e') { config.markModified('rankCategories'); await config.save(); await refreshVerifyPanel(client, config, { postIfMissing: false }); }
            else pendingSetups.set(userId, session);
            const queue = mode === 'e' ? (session.deptQueue || [i]) : cats.map((_, j) => j);
            await interaction.update(deptScreen(cats, i, userId, mode, queue));
            if (warn) await interaction.followUp({ content: warn, flags: 64 }).catch(() => {});
            return;
        }
        if (session.editing && what === 'edadd') {
            const config = await VerifyConfig.findOne({ guildId: session.guildId });
            if (!config) return interaction.update({ content: '❌ Verification isn\'t set up anymore.', embeds: [], components: [] });
            config.rankCategories = config.rankCategories || [];
            const added = [];
            for (const rid of v) {
                if (config.rankCategories.some(c => c.roleId === rid) || config.rankCategories.length >= 25) continue;
                config.rankCategories.push({ name: interaction.guild.roles.cache.get(rid)?.name || 'Department', roleId: rid });
                added.push(config.rankCategories.length - 1);
            }
            await config.save();
            await refreshVerifyPanel(client, config);
            if (!added.length) return interaction.update(verifyEditMenu(config, userId, 'Those are already departments.'));
            session.deptQueue = added;
            pendingSetups.set(userId, session);
            await interaction.update(deptScreen(config.rankCategories, added[0], userId, 'e', added));
            return interaction.followUp({ content: `✅ Added **${added.map(i => config.rankCategories[i].name).join('**, **')}** to the panel. Now set where their requests go and who handles them.`, flags: 64 });
        }
        if (what === 'roles') {
            session.roleIds = v;
            session.step = 'pick_channel';
            note = `✅ Roles: ${v.map(r => `<@&${r}>`).join(', ')}`;
        } else if (what === 'channel') {
            session.channelId = v[0];
            session.step = (session.method === 'button' || session.method === 'slash') ? 'pick_rank_categories'
                : session.method === 'dm' ? 'pick_dm_questions' : 'pick_format_strictness';
            note = `✅ Verify channel: <#${v[0]}>`;
        } else if (what === 'approle') {
            session.approvalRoleId = v[0];
            session.step = 'pick_review_channel';
            note = `✅ Approver role: <@&${v[0]}>`;
        } else if (what === 'reviewch') {
            session.reviewChannelId = v[0];
            session.step = 'pick_log_channel';
            note = `✅ Review channel: <#${v[0]}>`;
        } else if (what === 'logch') {
            session.logChannelId = v[0];
            session.step = 'pick_rank_categories';
            note = `✅ Log channel: <#${v[0]}>`;
        } else if (what === 'ranks') {
            session.rankCategories = session.rankCategories || [];
            for (const rid of v) {
                if (session.rankCategories.some(c => c.roleId === rid)) continue;
                const role = interaction.guild.roles.cache.get(rid);
                session.rankCategories.push({ name: role?.name || 'Rank', roleId: rid });
            }
            session.rankCategories = session.rankCategories.slice(0, 25);
            session.step = 'pick_rank_categories';
            note = `✅ Ranks: ${session.rankCategories.map(c => c.name).join(', ')}`;
        } else if (what === 'notify') {
            session.notifyRoleId = v[0];
            session.step = 'pick_embed_desc';
            note = `✅ Notify role: <@&${v[0]}>`;
        } else return false;
        pendingSetups.set(userId, session);
        await sendStep(interaction, session);
        return interaction.followUp({ content: note, flags: 64 }).catch(() => {});
    }

    if (id.startsWith('vsetup_method_') && id.endsWith(`_${userId}`)) {
        if (!session) return interaction.reply({ content: '❌ No active setup. Run `/setup verification` to start.', flags: 64 });
        const method = id.replace(`vsetup_method_`, '').replace(`_${userId}`, '');
        session.method = method;
        session.step = 'pick_roles';
        pendingSetups.set(userId, session);
        return sendStep(interaction, session);
    }

    if (id === `vsetup_enterroles_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`vsetup_modal_roles_${userId}`).setTitle('Roles to Assign');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('role_ids').setLabel('Roles (mentions or IDs, comma-separated)').setStyle(TextInputStyle.Short).setPlaceholder('e.g. @Verified, @Member or 123456789').setRequired(true)
        ));
        return interaction.showModal(modal);
    }

    if (id === `vsetup_enterchannel_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`vsetup_modal_channel_${userId}`).setTitle('Verification Channel');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('channel_id').setLabel('Channel (mention, name, or ID)').setStyle(TextInputStyle.Short).setPlaceholder('e.g. #verify or 123456789').setRequired(true)
        ));
        return interaction.showModal(modal);
    }

    if (id === `vsetup_enterfields_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`vsetup_modal_fields_${userId}`).setTitle('Format Fields');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('fields').setLabel('Fields (one per line)').setStyle(TextInputStyle.Paragraph)
                .setPlaceholder('Roblox Username\nDiscord Username\nRank\nProof of Invite').setRequired(true)
        ));
        return interaction.showModal(modal);
    }

    if (id === `vsetup_enterdmq_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`vsetup_modal_dmq_${userId}`).setTitle('DM Questions');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('questions').setLabel('Questions (one per line, max 10)').setStyle(TextInputStyle.Paragraph)
                .setPlaceholder('What is your Roblox username?\nWhat rank do you hold?\nWhy do you want to join?').setRequired(true)
        ));
        return interaction.showModal(modal);
    }

    if (id === `vsetup_enterapprole_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`vsetup_modal_approle_${userId}`).setTitle('Approver Role');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('role_id').setLabel('Approver Role (mention, name, or ID)').setStyle(TextInputStyle.Short).setPlaceholder('e.g. @Staff or 123456789').setRequired(true)
        ));
        return interaction.showModal(modal);
    }

    if (id === `vsetup_enterreviewch_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`vsetup_modal_reviewch_${userId}`).setTitle('Review Channel');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('channel_id').setLabel('Review Channel (mention, name, or ID)').setStyle(TextInputStyle.Short).setPlaceholder('e.g. #verify-review or 123456789').setRequired(true)
        ));
        return interaction.showModal(modal);
    }

    if (id === `vsetup_enterlogch_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`vsetup_modal_logch_${userId}`).setTitle('Log Channel');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('channel_id').setLabel('Log Channel (mention, name, or ID)').setStyle(TextInputStyle.Short).setPlaceholder('e.g. #verify-log or 123456789').setRequired(true)
        ));
        return interaction.showModal(modal);
    }

    if (id === `vsetup_enterdesc_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`vsetup_modal_desc_${userId}`).setTitle('Embed Description');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('description').setLabel('Description').setStyle(TextInputStyle.Paragraph)
                .setPlaceholder('Welcome! Click below to verify.').setRequired(true)
        ));
        return interaction.showModal(modal);
    }

    // ── Rank category buttons ─────────────────────────────────────────────────
    if (id === `vsetup_addrank_${userId}`) {
        if (!session) return;
        const modal = new ModalBuilder().setCustomId(`vsetup_modal_addrank_${userId}`).setTitle('Add Rank Category');
        modal.addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder().setCustomId('rank_name').setLabel('Rank Name (e.g. SHR, HR, MR)').setStyle(TextInputStyle.Short).setRequired(true)
            ),
            new ActionRowBuilder().addComponents(
                new TextInputBuilder().setCustomId('rank_role').setLabel('Role — paste ID or mention (e.g. @HR)').setStyle(TextInputStyle.Short)
                    .setPlaceholder('123456789012345678 or @RoleName').setRequired(true)
            )
        );
        return interaction.showModal(modal);
    }

    if (id === `vsetup_noroles_${userId}`) {
        if (!session) return;
        session.roleIds = [];
        session.step = 'pick_channel';
        pendingSetups.set(userId, session);
        return sendStep(interaction, session);
    }

    if (id === `vsetup_rankdone_${userId}` || id === `vsetup_skipranks_${userId}`) {
        if (!session) return;
        if (id === `vsetup_skipranks_${userId}`) session.rankCategories = [];
        if (!session.roleIds?.length && !session.rankCategories?.length)
            return interaction.reply({ content: '⚠️ You skipped the shared role, so pick at least one department role — otherwise verifying wouldn\'t give anything.', flags: 64 });
        session.step = session.rankCategories?.length ? 'pick_dept_settings' : 'pick_notify_role';
        session.deptIndex = 0;
        pendingSetups.set(userId, session);
        return sendStep(interaction, session);
    }

    if (id === `vsetup_enternotifyrole_${userId}`) {
        if (!session) return;
        const modal = new ModalBuilder().setCustomId(`vsetup_modal_notifyrole_${userId}`).setTitle('Notify Role');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('role_id').setLabel('Role — paste ID or mention (e.g. @Staff)').setStyle(TextInputStyle.Short)
                .setPlaceholder('123456789012345678 or @RoleName').setRequired(true)
        ));
        return interaction.showModal(modal);
    }

    // ── Department settings screen: Next / Same as previous ──
    const dm = id.match(/^vsetup_d(next|copy)_(s|e)_(\d+)_(\d+)$/);
    if (dm && dm[4] === userId) {
        if (!session) return interaction.reply({ content: '❌ Session expired. Run `/setup verification` again.', flags: 64 });
        const [, act, mode, idxStr] = dm; const i = Number(idxStr);
        const config = mode === 'e' ? await VerifyConfig.findOne({ guildId: session.guildId }) : null;
        if (mode === 'e' && !config) return interaction.update({ content: '❌ Verification isn\'t set up anymore.', embeds: [], components: [] });
        const cats = mode === 'e' ? config.rankCategories : (session.rankCategories || []);
        const queue = mode === 'e' ? (session.deptQueue || [i]) : cats.map((_, j) => j);
        const pos = queue.indexOf(i);
        if (!cats[i]) return interaction.update(mode === 'e' ? verifyEditMenu(config, userId) : { content: '❌ That department is gone.', embeds: [], components: [] });
        if (act === 'copy' && pos > 0) {
            const src = cats[queue[pos - 1]];
            Object.assign(cats[i], { reviewChannelId: src.reviewChannelId || null, pingRoleIds: [...(src.pingRoleIds || [])], pingNone: !!src.pingNone,
                approverRoleIds: deptApprovers(src), approverRoleId: deptApprovers(src)[0] || null });
            if (mode === 'e') { config.markModified('rankCategories'); await config.save(); } else pendingSetups.set(userId, session);
            return interaction.update(deptScreen(cats, i, userId, mode, queue));
        }
        // Next / Done
        const next = pos >= 0 && pos < queue.length - 1 ? queue[pos + 1] : null;
        if (next !== null) {
            if (mode === 's') { session.deptIndex = next; pendingSetups.set(userId, session); }
            return interaction.update(deptScreen(cats, next, userId, mode, queue));
        }
        if (mode === 'e') {
            delete session.deptQueue;
            return interaction.update(verifyEditMenu(config, userId, `✅ Saved:\n${queue.filter(j => cats[j]).map(j => `• **${cats[j].name}** — ${deptSummary(cats[j])}`).join('\n')}`.slice(0, 2000)));
        }
        session.step = 'pick_notify_role';
        pendingSetups.set(userId, session);
        return sendStep(interaction, session);
    }

    if (id === `vsetup_skipnotify_${userId}`) {
        if (!session) return;
        session.notifyRoleId = null;
        session.step = 'pick_embed_desc';
        pendingSetups.set(userId, session);
        return sendStep(interaction, session);
    }

    if (id === `vsetup_skipdesc_${userId}`) {
        if (!session) return;
        await interaction.deferUpdate();
        return finishSetup(interaction, session, client);
    }

    if (id === `vsetup_strict_yes_${userId}`) {
        if (!session) return;
        session.formatStrict = true;
        session.step = 'pick_format_fields';
        pendingSetups.set(userId, session);
        return sendStep(interaction, session);
    }

    if (id === `vsetup_strict_no_${userId}`) {
        if (!session) return;
        session.formatStrict = false;
        session.step = 'pick_approval_role';
        pendingSetups.set(userId, session);
        return sendStep(interaction, session);
    }

    // ── Setup wizard MODALS ───────────────────────────────────────────────────
    if (interaction.isModalSubmit?.()) {
        if (id === `vsetup_modal_roles_${userId}`) {
            if (!session) return interaction.reply({ content: '❌ Session expired. Run `/setup verification` again.', flags: 64 });
            const raw = interaction.fields.getTextInputValue('role_ids');
            // Accept role mentions <@&123>, @RoleName resolved via guild, or bare IDs
            session.roleIds = raw.split(',').map(s => resolveRole(interaction.guild, s)).filter(Boolean);
            // After roles: for button/slash → channel; for dm → dm questions; for format → channel then strictness
            session.step = 'pick_channel';
            pendingSetups.set(userId, session);
            await interaction.reply({ content: `✅ Roles saved: ${session.roleIds.map(r => `<@&${r}>`).join(', ')}`, flags: 64 });
            return sendStep(interaction, session, false);
        }

        if (id === `vsetup_modal_channel_${userId}`) {
            if (!session) return interaction.reply({ content: '❌ Session expired.', flags: 64 });
            session.channelId = resolveChannel(interaction.guild, interaction.fields.getTextInputValue('channel_id'));
            // Route next step by method
            if (session.method === 'button' || session.method === 'slash') {
                // button/slash skip approval flow → go straight to rank categories
                session.step = 'pick_rank_categories';
            } else if (session.method === 'dm') {
                session.step = 'pick_dm_questions';
            } else if (session.method === 'format') {
                session.step = 'pick_format_strictness';
            }
            pendingSetups.set(userId, session);
            await interaction.reply({ content: `✅ Channel saved: <#${session.channelId}>`, flags: 64 });
            return sendStep(interaction, session, false);
        }

        if (id === `vsetup_modal_dmq_${userId}`) {
            if (!session) return interaction.reply({ content: '❌ Session expired.', flags: 64 });
            const raw = interaction.fields.getTextInputValue('questions');
            session.dmQuestions = raw.split('\n').map(s => s.trim()).filter(Boolean).slice(0, 10);
            session.step = 'pick_approval_role';
            pendingSetups.set(userId, session);
            await interaction.reply({ content: `✅ ${session.dmQuestions.length} question(s) saved.`, flags: 64 });
            return sendStep(interaction, session, false);
        }

        if (id === `vsetup_modal_fields_${userId}`) {
            if (!session) return interaction.reply({ content: '❌ Session expired.', flags: 64 });
            const raw = interaction.fields.getTextInputValue('fields');
            session.formatFields = raw.split('\n').map(s => s.trim()).filter(Boolean);
            session.step = 'pick_approval_role';
            pendingSetups.set(userId, session);
            await interaction.reply({ content: `✅ Fields saved: ${session.formatFields.join(', ')}`, flags: 64 });
            return sendStep(interaction, session, false);
        }

        if (id === `vsetup_modal_approle_${userId}`) {
            if (!session) return interaction.reply({ content: '❌ Session expired.', flags: 64 });
            session.approvalRoleId = resolveRole(interaction.guild, interaction.fields.getTextInputValue('role_id'));
            session.step = 'pick_review_channel';
            pendingSetups.set(userId, session);
            await interaction.reply({ content: `✅ Approver role saved: <@&${session.approvalRoleId}>`, flags: 64 });
            return sendStep(interaction, session, false);
        }

        if (id === `vsetup_modal_reviewch_${userId}`) {
            if (!session) return interaction.reply({ content: '❌ Session expired.', flags: 64 });
            session.reviewChannelId = resolveChannel(interaction.guild, interaction.fields.getTextInputValue('channel_id'));
            session.step = 'pick_log_channel';
            pendingSetups.set(userId, session);
            await interaction.reply({ content: `✅ Review channel saved: <#${session.reviewChannelId}>`, flags: 64 });
            return sendStep(interaction, session, false);
        }

        if (id === `vsetup_modal_logch_${userId}`) {
            if (!session) return interaction.reply({ content: '❌ Session expired.', flags: 64 });
            session.logChannelId = resolveChannel(interaction.guild, interaction.fields.getTextInputValue('channel_id'));
            session.step = 'pick_rank_categories';
            pendingSetups.set(userId, session);
            await interaction.reply({ content: `✅ Log channel saved: <#${session.logChannelId}>`, flags: 64 });
            return sendStep(interaction, session, false);
        }

        // Also route button/slash method (which skips approval flow) to rank categories before embed desc
        // This is handled via pick_channel modal → pick_embed_desc route below ↓

        if (id === `vsetup_modal_addrank_${userId}`) {
            if (!session) return interaction.reply({ content: '❌ Session expired.', flags: 64 });
            const rankName = interaction.fields.getTextInputValue('rank_name').trim();
            const roleId = resolveRole(interaction.guild, interaction.fields.getTextInputValue('rank_role'));
            if (!roleId) return interaction.reply({ content: '❌ Couldn\'t find that role. Try @RoleName or paste the role ID.', flags: 64 });
            if (!session.rankCategories) session.rankCategories = [];
            session.rankCategories.push({ name: rankName, roleId });
            session.step = 'pick_rank_categories'; // stay on same step to add more
            pendingSetups.set(userId, session);
            await interaction.reply({ content: `✅ Added rank **${rankName}** → <@&${roleId}>`, flags: 64 });
            return sendStep(interaction, session, false);
        }

        if (id === `vsetup_modal_notifyrole_${userId}`) {
            if (!session) return interaction.reply({ content: '❌ Session expired.', flags: 64 });
            const roleId = resolveRole(interaction.guild, interaction.fields.getTextInputValue('role_id'));
            if (!roleId) return interaction.reply({ content: '❌ Couldn\'t find that role. Try @RoleName or paste the role ID.', flags: 64 });
            session.notifyRoleId = roleId;
            session.step = 'pick_embed_desc';
            pendingSetups.set(userId, session);
            await interaction.reply({ content: `✅ Notify role set: <@&${roleId}>`, flags: 64 });
            return sendStep(interaction, session, false);
        }

        if (id === `vsetup_modal_eddesc_${userId}`) {
            const config = session?.editing ? await VerifyConfig.findOne({ guildId: session.guildId }) : null;
            if (!config) return interaction.reply({ content: '❌ This menu expired. Run `/setup verification` again.', flags: 64 });
            config.embedDescription = interaction.fields.getTextInputValue('description');
            await config.save();
            await refreshVerifyPanel(client, config);
            if (interaction.isFromMessage?.()) return interaction.update(verifyEditMenu(config, userId, '✅ Welcome text updated on the panel.'));
            return interaction.reply({ ...verifyEditMenu(config, userId, '✅ Welcome text updated on the panel.'), flags: 64 });
        }

        if (id === `vsetup_modal_desc_${userId}`) {
            if (!session) return interaction.reply({ content: '❌ Session expired.', flags: 64 });
            session.embedDescription = interaction.fields.getTextInputValue('description');
            await interaction.deferReply({ flags: 64 });
            return finishSetup(interaction, session, client);
        }
    }

    // ── Rank selection (select menu on verify embed) ──────────────────────────
    if (id.startsWith('verify_pick_rank_')) {
        const guildId = id.replace('verify_pick_rank_', '');
        await interaction.deferReply({ flags: 64 });
        const config = await VerifyConfig.findOne({ guildId });
        if (!config) return interaction.editReply({ content: '❌ Config not found.' });

        const selectedRoleId = interaction.values?.[0];
        const rankEntry = config.rankCategories?.find(c => c.roleId === selectedRoleId);
        if (!rankEntry) return interaction.editReply({ content: '❌ Unknown rank selection.' });

        // Store pending rank pick
        pendingRankPick.set(userId, {
            config,
            guildId,
            rankName: rankEntry.name,
            rankRoleId: selectedRoleId
        });

        return interaction.editReply({ content: `✅ Rank **${rankEntry.name}** selected! Now continue to verify — staff will approve your rank.` });
    }

    // ── Instant verify (button method) ────────────────────────────────────────
    if (id.startsWith('verify_click_')) {
        const guildId = id.replace('verify_click_', '');
        // Picked a rank → ask for their Roblox username first (modal must open before any DB call)
        if (pendingRankPick.get(userId)?.guildId === guildId) return interaction.showModal(robloxUsernameModal(guildId));
        await interaction.deferReply({ flags: 64 });
        const config = await VerifyConfig.findOne({ guildId });
        if (!config || config.method !== 'button') return interaction.editReply({ content: '❌ Verification isn\'t configured correctly.' });

        // Pick up any pending rank selection
        const rankPick = pendingRankPick.get(userId);
        const rankRoleId = (rankPick?.guildId === guildId) ? rankPick.rankRoleId : null;
        if (config.rankCategories?.length && !rankRoleId) {
            return interaction.editReply({ content: '⚠️ Please pick your department from the dropdown before clicking Verify.' });
        }
        return doVerify(interaction, config, client, null);
    }

    // ── Roblox username (after picking a rank) → group check → staff approval ──
    if (interaction.isModalSubmit?.() && id.startsWith('verify_rbxmodal_')) {
        const guildId = id.replace('verify_rbxmodal_', '');
        await interaction.deferReply({ flags: 64 });
        const config = await VerifyConfig.findOne({ guildId });
        if (!config) return interaction.editReply({ content: '❌ Verification isn\'t configured correctly.' });
        const rankPick = pendingRankPick.get(userId);
        if (!rankPick || rankPick.guildId !== guildId) return interaction.editReply({ content: '⚠️ Please pick your rank from the dropdown again, then verify.' });
        const typed = interaction.fields.getTextInputValue('roblox_username');
        const rbx = await robloxGroupCheck(typed);
        if (!rbx) return interaction.editReply({ content: `❌ I couldn't find a Roblox account called **${typed.slice(0, 40)}**. Check the spelling and press **Verify** again (use your username, not your display name).` });
        pendingRankPick.delete(userId);
        const extra = {
            invitedBy: (() => { try { return interaction.fields.getTextInputValue('invited_by').trim() || null; } catch { return null; } })(),
            proof: (() => { try { return interaction.fields.getTextInputValue('proof').trim() || null; } catch { return null; } })(),
            proofFiles: (() => { try { return [...(interaction.fields.getUploadedFiles('proof_file', false)?.values() || [])].map(a => ({ url: a.url, name: a.name, size: a.size })); } catch { return []; } })(),
        };
        return requestRankApproval(interaction, config, client, rankPick, rbx, extra);
    }

    // ── DM method — start ─────────────────────────────────────────────────────
    if (id.startsWith('verify_dm_start_')) {
        const guildId = id.replace('verify_dm_start_', '');
        const config = await VerifyConfig.findOne({ guildId });
        if (!config || config.method !== 'dm') return;

        const member = interaction.member;
        const hasAll = config.roleIds.length > 0 && config.roleIds.every(rid => member.roles.cache.has(rid));
        if (hasAll) return interaction.reply({ content: '✅ You\'re already verified!', flags: 64 });

        if (!config.dmQuestions?.length) return interaction.reply({ content: '❌ No questions configured — contact a staff member.', flags: 64 });

        // Pick up rank selection if present
        const rankPick = pendingRankPick.get(userId);
        const rankRoleId = (rankPick?.guildId === guildId) ? rankPick.rankRoleId : null;
        const rankName   = rankRoleId ? rankPick.rankName : null;
        if (config.rankCategories?.length && !rankRoleId) {
            return interaction.reply({ content: '⚠️ Please pick your department from the dropdown before starting verification.', flags: 64 });
        }
        if (rankRoleId) pendingRankPick.delete(userId);

        // Start DM session (store rank info)
        pendingDMVerify.set(userId, { config, guildId, answers: [], qIndex: 0, rankName, rankRoleId });

        try {
            const dmChannel = await interaction.user.createDM();
            await dmChannel.send({
                embeds: [new EmbedBuilder()
                    .setColor(0x7c3aed)
                    .setTitle('🔐 Verification')
                    .setDescription(`**Question 1 of ${config.dmQuestions.length}:**\n${config.dmQuestions[0]}`)
                    .setFooter({ text: 'Answer in this DM. Type your response and send it.' })]
            });
            return interaction.reply({ content: '📬 Check your DMs! I\'ve sent you the first question.', flags: 64 });
        } catch {
            return interaction.reply({ content: '❌ I couldn\'t DM you. Please open your DMs and try again.', flags: 64 });
        }
    }

    // ── Approval buttons ──────────────────────────────────────────────────────
    // ── Staff: ✅ Approve  /  ❌ Deny (asks for a reason first) ──
    if (id.startsWith('verify_deny_')) {
        const reqId = id.replace('verify_deny_', '');
        return interaction.showModal(new ModalBuilder().setCustomId(`verify_denymodal_${reqId}`).setTitle('Deny verification').addComponents(
            new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason').setLabel('Reason (they\'ll see this)')
                .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(800)
                .setPlaceholder('e.g. Couldn\'t confirm you\'re on the Media Team — ask your team lead to vouch for you.'))));
    }
    if (id.startsWith('verify_approve_') || (interaction.isModalSubmit?.() && id.startsWith('verify_denymodal_'))) {
        const isApprove = id.startsWith('verify_approve_');
        const reqId = id.replace('verify_approve_', '').replace('verify_denymodal_', '');
        const reason = isApprove ? null : interaction.fields.getTextInputValue('reason').trim();
        await interaction.deferUpdate();
        const { VerifyRequest } = db();
        const req = await VerifyRequest.findById(reqId);
        if (!req) return interaction.followUp({ content: '❌ Request not found.', flags: 64 });
        if (req.status !== 'pending') return interaction.followUp({ content: `⚠️ This request was already **${req.status}**${req.handledByTag ? ` by ${req.handledByTag}` : ''}.`, flags: 64 });

        const config = await VerifyConfig.findOne({ guildId: req.guildId });
        if (!config) return interaction.followUp({ content: '❌ Verify config not found.', flags: 64 });

        // Check approver: the department's approver role (or anyone ranked above it), else the general approver role
        const deptAppr = deptApprovers(deptOf(config, req.rankRoleId));
        const isAdmin = interaction.member.permissions.has(PermissionFlagsBits.ManageGuild);
        if (deptAppr.length && !isAdmin) {
            const top = Math.max(...deptAppr.map(r => interaction.guild.roles.cache.get(r)?.position ?? Infinity));
            const ok = deptAppr.some(r => interaction.member.roles.cache.has(r)) || interaction.member.roles.highest.position > top;
            if (!ok) return interaction.followUp({ content: `❌ Only ${deptAppr.map(r => `<@&${r}>`).join(' / ')} (or someone ranked above) can handle **${req.rankName}** requests.`, flags: 64 });
        } else if (!deptAppr.length && config.approvalRoleId && !interaction.member.roles.cache.has(config.approvalRoleId) && !isAdmin) {
            return interaction.followUp({ content: '❌ You don\'t have permission to handle verification requests.', flags: 64 });
        }

        // Approving someone who already left → say so instead of pretending it worked
        let member = null;
        const guild = client.guilds.cache.get(req.guildId);
        if (isApprove) {
            member = guild ? await guild.members.fetch(req.userId).catch(() => null) : null;
            if (!member) return interaction.followUp({ content: `⚠️ <@${req.userId}> isn't in the server anymore, so they can't be given roles. Deny it instead, or wait for them to rejoin.`, flags: 64 });
        }

        await VerifyRequest.findByIdAndUpdate(reqId, {
            status: isApprove ? 'approved' : 'denied',
            handledBy: interaction.user.id,
            handledByTag: interaction.user.tag,
            handledAt: new Date(),
            ...(reason ? { denyReason: reason } : {}),
        });

        const failed = [];
        if (isApprove) {
            for (const rid of [...(config.roleIds || []), ...(req.rankRoleId ? [req.rankRoleId] : [])]) {
                const ok = await member.roles.add(rid).then(() => true).catch(() => false);
                if (!ok) failed.push(rid);
            }
        }

        // Update the request message itself (keep all the info, show the result)
        const orig = interaction.message?.embeds?.[0];
        const handled = orig ? EmbedBuilder.from(orig) : new EmbedBuilder().setTitle('📋 Verification Request');
        handled.setColor(isApprove ? 0x22c55e : 0xef4444)
            .setTitle(isApprove ? '✅ Verification Approved' : '❌ Verification Denied')
            .addFields({ name: isApprove ? '✅ Approved by' : '❌ Denied by', value: `${interaction.user}${reason ? `\n> ${reason.slice(0, 900)}` : ''}` });
        if (failed.length) handled.addFields({ name: '⚠️ Couldn\'t give', value: failed.map(r => `<@&${r}>`).join(', ') + '\nMy role is probably below these — move the bot\'s role higher.' });
        await interaction.editReply({ content: null, embeds: [handled], components: [] }).catch(() => {});

        // Log it (if a separate log channel is set)
        if (config.logChannelId && config.logChannelId !== interaction.channelId) {
            const logCh = await client.channels.fetch(config.logChannelId).catch(() => null);
            if (logCh) {
                let logDesc = `**User:** <@${req.userId}> (${req.userTag})\n**By:** ${interaction.user}`;
                if (req.rankName) logDesc += `\n**Department:** ${req.rankName}`;
                if (reason) logDesc += `\n**Reason:** ${reason}`;
                const notifyPing = isApprove && config.notifyRoleId ? `<@&${config.notifyRoleId}>` : undefined;
                await logCh.send({ content: notifyPing, embeds: [new EmbedBuilder()
                    .setColor(isApprove ? 0x22c55e : 0xef4444)
                    .setTitle(isApprove ? '✅ Verification Approved' : '❌ Verification Denied')
                    .setDescription(logDesc).setTimestamp()] }).catch(() => {});
            }
        }

        // DM them
        let dmOk = true;
        try {
            const target = await client.users.fetch(req.userId);
            const imgBuf = isApprove ? await generateVerifyCard(config.guildName, { mode: 'verified' }).catch(() => null) : null;
            await target.send(isApprove
                ? { content: `✅ Your verification in **${config.guildName}** has been **approved**${req.rankName ? ` — welcome to **${req.rankName}**` : ''}! 🎉`,
                    ...(imgBuf ? { files: [{ attachment: imgBuf, name: 'verified.png' }] } : {}) }
                : { embeds: [new EmbedBuilder().setColor(0xef4444).setTitle('❌ Verification denied')
                    .setDescription(`Your verification in **${config.guildName}**${req.rankName ? ` for **${req.rankName}**` : ''} was denied.\n\n> ${reason}\n\nIf you think this is a mistake, fix what's mentioned above and press **Verify** again, or open a ticket.`)] });
        } catch { dmOk = false; }

        return interaction.followUp({ content: `${isApprove ? '✅ Approved' : '❌ Denied'} — ${dmOk ? 'they were DMed.' : 'their DMs are closed, so they weren\'t told.'}${failed.length ? ' ⚠️ Some roles couldn\'t be given (see the request).' : ''}`, flags: 64 });
    }

    return false; // not handled
}

// ─────────────────────────────────────────────────────────────
// MESSAGE HANDLER  (for channel-format and DM-question methods)
// ─────────────────────────────────────────────────────────────

async function handleVerificationMessage(message, client) {
    if (message.author.bot) return false;
    const { VerifyConfig } = db();

    // ── DM: answer to verify questions ───────────────────────────────────────
    if (!message.guild) {
        const dmSession = pendingDMVerify.get(message.author.id);
        if (!dmSession) return false;

        const { config, guildId } = dmSession;
        dmSession.answers.push(message.content);
        dmSession.qIndex++;

        if (dmSession.qIndex < config.dmQuestions.length) {
            await message.reply({
                embeds: [new EmbedBuilder()
                    .setColor(0x7c3aed)
                    .setTitle('🔐 Verification')
                    .setDescription(`**Question ${dmSession.qIndex + 1} of ${config.dmQuestions.length}:**\n${config.dmQuestions[dmSession.qIndex]}`)],
                allowedMentions: { repliedUser: false }
            });
        } else {
            // All answered — submit
            pendingDMVerify.delete(message.author.id);
            await message.reply({ content: '✅ All questions answered! Your verification has been submitted for review.', allowedMentions: { repliedUser: false } });
            await sendApprovalRequest(client, config, message.author.id, message.author.tag, guildId, dmSession.answers, null, dmSession.rankName || null, dmSession.rankRoleId || null);
        }
        return true;
    }

    // ── Channel format method ─────────────────────────────────────────────────
    const config = await VerifyConfig.findOne({ guildId: message.guild.id, method: 'format' }).catch(() => null);
    if (!config || config.channelId !== message.channel.id) return false;

    // Check already verified
    const member = message.member;
    const hasAll = config.roleIds.length > 0 && config.roleIds.every(rid => member?.roles.cache.has(rid));
    if (hasAll) {
        await message.reply({ content: '✅ You\'re already verified!', allowedMentions: { repliedUser: false } });
        return true;
    }

    // Strict check
    if (config.formatStrict && config.formatFields?.length) {
        const content = message.content;
        const missing = config.formatFields.filter(field => {
            const regex = new RegExp(field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            return !regex.test(content);
        });
        if (missing.length) {
            await message.reply({
                content: `❌ Your verification is missing required fields:\n${missing.map(f => `• **${f}**`).join('\n')}\n\nPlease re-submit with the correct format.`,
                allowedMentions: { repliedUser: false }
            });
            return true;
        }
    }

    // Pull in any pending rank selection
    const rankPick = pendingRankPick.get(message.author.id);
    const rankRoleId = (rankPick?.guildId === message.guild.id) ? rankPick.rankRoleId : null;
    const rankName   = rankRoleId ? rankPick.rankName : null;
    if (rankRoleId) pendingRankPick.delete(message.author.id);

    if (config.rankCategories?.length && !rankRoleId) {
        await message.reply({ content: '⚠️ Please pick your department from the dropdown in the verify channel before submitting.', allowedMentions: { repliedUser: false } });
        return true;
    }

    // Send for approval
    await sendApprovalRequest(client, config, message.author.id, message.author.tag, message.guild.id, [message.content], null, rankName, rankRoleId);
    await message.reply({ content: '📋 Your verification has been submitted for staff review!', allowedMentions: { repliedUser: false } });
    return true;
}

// ─────────────────────────────────────────────────────────────
// EXPORTS
// ─────────────────────────────────────────────────────────────

module.exports = {
    // Slash command data for registration
    commands: [setupVerificationCommand, verifyCommand],
    // Main interaction handler
    handleVerificationInteraction,
    // Redraw every server's verification panel (used on startup so panels always have the latest look)
    async refreshAllVerifyPanels(client) {
        const { VerifyConfig } = db();
        let n = 0;
        for (const cfg of await VerifyConfig.find({}).catch(() => [])) {
            if (!client.guilds.cache.has(cfg.guildId)) continue;
            if (await refreshVerifyPanel(client, cfg, { postIfMissing: false }).catch(() => false)) n++;
        }
        return n;
    },
    // Message handler (DM answers + channel format)
    handleVerificationMessage,
    // Call once from ready event
    sendOneTimePings
};