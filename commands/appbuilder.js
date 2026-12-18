/**
 * appbuilder.js — Unified application form management
 *
 * All subcommands previously in /application are merged here.
 *
 * Subcommands:
 *   /appbuilder create <name>          — Build a new form's questions via DM, then setup wizard
 *   /appbuilder edit <form_search>     — Edit an existing form's questions via DM
 *   /appbuilder setup <form_search>    — Configure log/ticket channels for a form
 *   /appbuilder open <form_search>     — Post the Apply button for a form
 *   /appbuilder close <form_search>    — Close a form (remove Apply button)
 *   /appbuilder list                   — List all forms
 *   /appbuilder delete <form_search>   — Delete a form
 *   /appbuilder setclosedate           — Set/clear auto-close date on an open form
 *   /appbuilder statusboard            — Post/update the status board
 *   /appbuilder send <form_search>     — Resend Apply button for already-open form
 *   /appbuilder messages <form>        — Panel to add/edit the Accepted / Declined / Pending messages + links
 */

'use strict';

const {
    SlashCommandBuilder, EmbedBuilder, ActionRowBuilder,
    ButtonBuilder, ButtonStyle, ModalBuilder, StringSelectMenuBuilder,
    TextInputBuilder, TextInputStyle, PermissionFlagsBits
} = require('discord.js');

// ─── In-memory sessions ───────────────────────────────────────────────────────
const builderSessions  = new Map(); // userId → builder wizard session
const pendingSetups    = new Map(); // userId → setup wizard session
const pendingOpens     = new Map(); // userId → open wizard session
const pendingCloses    = new Map(); // userId → close wizard session

// ─── Helper builders ──────────────────────────────────────────────────────────

function builderEmbed(title, desc, color = 0x5865f2) {
    return new EmbedBuilder().setColor(color).setTitle(title).setDescription(desc);
}

function questionPreviewText(q, index) {
    const num = index + 1;
    const type = q.type === 'scale'  ? '🔢 Scale (1–10)'
               : q.type === 'choice' ? `🔘 Choice (${(q.choices || []).join(' | ')})`
               : '💬 Text';
    const minWords = q.minWords ? `\n> 📏 Min words: **${q.minWords}**` : '';
    const hint     = q.hint     ? `\n> 💡 Hint: *${q.hint}*`           : '';
    const req      = q.required ? '' : '\n> *(optional)*';
    return `**Q${num}.** ${q.text}\n> ${type}${minWords}${hint}${req}`;
}

function fullPreviewEmbed(session) {
    const lines = session.questions.map((q, i) => questionPreviewText(q, i));
    return new EmbedBuilder()
        .setColor(0x2ecc71)
        .setTitle(`📋 Preview — ${session.formName}`)
        .setDescription(lines.join('\n\n') || '*No questions yet.*')
        .setFooter({ text: `${session.questions.length} question${session.questions.length !== 1 ? 's' : ''}` });
}

/** Build guild select options from the guilds the bot is in */
function guildOptions(client) {
    return client.guilds.cache.map(g => ({ label: g.name.slice(0, 100), value: g.id })).slice(0, 25);
}

/** Build channel options for a given guild (text channels only) */
async function channelOptions(client, guildId) {
    const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
    if (!guild) return [];
    const channels = guild.channels.cache.filter(c => c.isTextBased && c.isTextBased() && !c.isVoiceBased());
    return [...channels.values()]
        .sort((a, b) => (a.rawPosition || 0) - (b.rawPosition || 0))
        .map(c => ({ label: `#${c.name}`.slice(0, 100), value: c.id }))
        .slice(0, 25);
}

// Roles in a server, highest first (for "pick a role" dropdowns — no IDs needed)
async function roleOptions(client, guildId) {
    const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
    if (!guild) return [];
    const roles = await guild.roles.fetch().catch(() => guild.roles.cache);
    return [...roles.values()]
        .filter(r => r.id !== guild.id && !r.managed)
        .sort((a, b) => b.position - a.position)
        .map(r => ({ label: `@${r.name}`.slice(0, 100), value: r.id }))
        .slice(0, 25);
}
// "@Role", "Role name", "<@&id>" or an ID → role ID in that server
async function resolveRoleIn(client, guildId, raw) {
    const s = String(raw || '').trim();
    const id = s.match(/(\d{17,20})/)?.[1];
    const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
    if (!guild) return id || null;
    const roles = await guild.roles.fetch().catch(() => guild.roles.cache);
    if (id && roles.get(id)) return id;
    const name = s.replace(/^@/, '').toLowerCase();
    const hit = [...roles.values()].find(r => r.name.toLowerCase() === name) || [...roles.values()].find(r => r.name.toLowerCase().includes(name));
    return hit?.id || id || null;
}

/** Create the "type a channel ID" button */
function manualIdButton(customId, label = '✏️ Enter channel ID manually') {
    return new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(ButtonStyle.Secondary);
}

/** Render a step embed for the setup wizard */
function stepEmbed(title, desc) {
    return new EmbedBuilder().setColor(0x5865f2).setTitle(title).setDescription(desc);
}

/** Parse a question string with legacy [SCALE] / [CHOICE: ...] prefixes */
function parseQuestion(raw) {
    if (typeof raw === 'object' && raw !== null) return { type: raw.type || 'text', display: raw.text || '', choices: raw.choices || [] };
    if (typeof raw !== 'string') return { type: 'text', display: String(raw), choices: [] };
    if (raw.startsWith('[SCALE]')) return { type: 'scale', display: raw.slice(7).trim(), choices: [] };
    const choiceMatch = raw.match(/^\[CHOICE:\s*([^\]]+)\]/i);
    if (choiceMatch) {
        const choices = choiceMatch[1].split('|').map(s => s.trim()).filter(Boolean);
        return { type: 'choice', display: raw.slice(choiceMatch[0].length).trim(), choices };
    }
    return { type: 'text', display: raw, choices: [] };
}

// ─── Setup wizard step renderer ───────────────────────────────────────────────

async function sendSetupStep(interaction, session, client, isUpdate = false) {
    const { step } = session;
    let embed, components = [];

    if (step === 'log_server') {
        embed = stepEmbed('⚙️ Setup — Step 1/5: Log Server', 'Select the **server** where application logs should be posted.');
        const opts = guildOptions(client);
        if (opts.length) {
            components = [new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder().setCustomId(`absetup_log_server_${interaction.user.id}`).setPlaceholder('Select a server').addOptions(opts)
            )];
        } else {
            components = [new ActionRowBuilder().addComponents(manualIdButton(`absetup_manual_log_server_${interaction.user.id}`))];
        }
    } else if (step === 'log_channel') {
        embed = stepEmbed('⚙️ Setup — Step 2/5: Log Channel', `Server: **${session.logServerName}**\n\nSelect the **channel** for application logs.`);
        const opts = await channelOptions(client, session.logServerId);
        const rows = [];
        if (opts.length) {
            rows.push(new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder().setCustomId(`absetup_log_channel_${interaction.user.id}`).setPlaceholder('Select a channel').addOptions(opts)
            ));
        }
        rows.push(new ActionRowBuilder().addComponents(manualIdButton(`absetup_manual_log_channel_${interaction.user.id}`)));
        components = rows;
    } else if (step === 'ticket_server') {
        embed = stepEmbed('⚙️ Setup — Step 3/5: Ticket Server', 'Select the **server** where the support ticket channel is.');
        const opts = guildOptions(client);
        if (opts.length) {
            components = [new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder().setCustomId(`absetup_ticket_server_${interaction.user.id}`).setPlaceholder('Select a server').addOptions(opts)
            )];
        } else {
            components = [new ActionRowBuilder().addComponents(manualIdButton(`absetup_manual_ticket_server_${interaction.user.id}`))];
        }
    } else if (step === 'ticket_channel') {
        embed = stepEmbed('⚙️ Setup — Step 4/5: Ticket Channel', `Server: **${session.ticketServerName}**\n\nSelect the **support ticket channel**.`);
        const opts = await channelOptions(client, session.ticketServerId);
        const rows = [];
        if (opts.length) {
            rows.push(new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder().setCustomId(`absetup_ticket_channel_${interaction.user.id}`).setPlaceholder('Select a channel').addOptions(opts)
            ));
        }
        rows.push(new ActionRowBuilder().addComponents(manualIdButton(`absetup_manual_ticket_channel_${interaction.user.id}`)));
        components = rows;
    } else if (step === 'notify_role') {
        embed = stepEmbed('⚙️ Setup — Step 5/5: Notify Role', 'Which role should be pinged when a new application comes in?\n\n**Pick it from the list**, or press **Type the role name** if it isn\'t there.');
        const ropts = await roleOptions(interaction.client, session.logServerId);
        components = [
            ...(ropts.length ? [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`absetup_role_pick_${interaction.user.id}`).setPlaceholder('Pick the role to ping…').addOptions(ropts))] : []),
            new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`absetup_role_modal_${interaction.user.id}`).setLabel('Type the role name').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId(`absetup_role_skip_${interaction.user.id}`).setLabel('Skip (use default)').setStyle(ButtonStyle.Secondary)
        )];
    } else if (step === 'details') {
        embed = stepEmbed('⚙️ Setup — Form Details', 'Fill in the department, description, and optional Roblox game link for this form.');
        components = [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`absetup_details_modal_${interaction.user.id}`).setLabel('Fill in details').setStyle(ButtonStyle.Primary)
        )];
    }

    const payload = { embeds: [embed], components };
    if (isUpdate) {
        if (interaction.deferred) return interaction.editReply(payload);
        return interaction.update(payload);
    }
    if (interaction.deferred) return interaction.editReply(payload);
    if (interaction.replied) return interaction.followUp({ ...payload, flags: 64 });
    return interaction.reply({ ...payload, flags: 64 });
}

// ─── Open wizard step renderer ────────────────────────────────────────────────

async function sendOpenStep(interaction, session, client, isUpdate = false) {
    const { step } = session;
    let embed, components = [];

    if (step === 'pick_form') {
        const { AppForm } = require('../db');
        const forms = await AppForm.find({ open: false }).sort({ name: 1 });
        if (!forms.length) {
            const payload = { content: '✅ No closed forms — nothing to open!', embeds: [], components: [] };
            if (isUpdate) return interaction.deferred ? interaction.editReply(payload) : interaction.update(payload);
            return interaction.reply({ ...payload, flags: 64 });
        }
        embed = stepEmbed('📂 Open Form — Step 1: Pick a Form', 'Which form do you want to open?');
        components = [new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(`abopen_pick_form_${interaction.user.id}`)
                .setPlaceholder('Select a form')
                .addOptions(forms.map(f => ({ label: f.name.slice(0, 100), value: String(f._id) })).slice(0, 25))
        )];
    } else if (step === 'pick_apply_type') {
        embed = stepEmbed('📂 Open Form — Step 2: Apply Type', `Form: **${session.formName}**\n\nHow should applicants apply?`);
        components = [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`abopen_type_dm_${interaction.user.id}`).setLabel('📬 Bot DM (default)').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`abopen_type_redirect_${interaction.user.id}`).setLabel('📋 Redirect to channel').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId(`abopen_type_game_${interaction.user.id}`).setLabel('🎮 Roblox game link').setStyle(ButtonStyle.Secondary)
        )];
    } else if (step === 'pick_redirect_channel') {
        embed = stepEmbed('📂 Open Form — Redirect Channel', `Select the **channel** to redirect applicants to, or enter its ID.`);
        const opts = session.redirectServerId ? await channelOptions(client, session.redirectServerId) : [];
        const rows = [];
        if (opts.length) {
            rows.push(new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder().setCustomId(`abopen_redirect_channel_${interaction.user.id}`).setPlaceholder('Select channel').addOptions(opts)
            ));
        }
        rows.push(new ActionRowBuilder().addComponents(manualIdButton(`abopen_manual_redirect_${interaction.user.id}`, '✏️ Enter channel ID')));
        components = rows;
    } else if (step === 'pick_close_date') {
        embed = stepEmbed('📂 Open Form — Step 3: Close Date', `Form: **${session.formName}**\n\nShould this form auto-close at a specific date and time?`);
        components = [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`abopen_closedate_set_${interaction.user.id}`).setLabel('📅 Set a close date').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`abopen_closedate_skip_${interaction.user.id}`).setLabel('⏭️ No close date').setStyle(ButtonStyle.Secondary)
        )];
    } else if (step === 'pick_server') {
        embed = stepEmbed('📂 Open Form — Step 4: Post Server', 'Which server should the Apply button be posted in?\n\nOr skip posting — the form will open silently and only appear on the status board.');
        const opts = guildOptions(client);
        components = [
            new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder().setCustomId(`abopen_server_${interaction.user.id}`).setPlaceholder('Select server').addOptions(opts)
            ),
            new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`abopen_skip_post_${interaction.user.id}`).setLabel('⏭️ Skip — don\'t post anywhere').setStyle(ButtonStyle.Secondary)
            )
        ];
    } else if (step === 'pick_channel') {
        embed = stepEmbed('📂 Open Form — Step 5: Post Channel', `Server: **${session.postServerName || '—'}**\n\nWhich channel should the Apply button be posted in?`);
        const opts = session.postServerId ? await channelOptions(client, session.postServerId) : [];
        const rows = [];
        if (opts.length) {
            rows.push(new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder().setCustomId(`abopen_channel_${interaction.user.id}`).setPlaceholder('Select channel').addOptions(opts)
            ));
        }
        rows.push(new ActionRowBuilder().addComponents(
            manualIdButton(`abopen_manual_channel_${interaction.user.id}`),
            new ButtonBuilder().setCustomId(`abopen_attach_msg_${interaction.user.id}`).setLabel('📌 Attach to existing message').setStyle(ButtonStyle.Secondary)
        ));
        components = rows;
    }

    const payload = { embeds: [embed], components };
    if (isUpdate) {
        return interaction.deferred ? interaction.editReply(payload) : interaction.update(payload);
    }
    if (interaction.deferred) return interaction.editReply(payload);
    if (interaction.replied) return interaction.followUp({ ...payload, flags: 64 });
    return interaction.reply({ ...payload, flags: 64 });
}

// ─── Close wizard step renderer ───────────────────────────────────────────────

async function sendCloseStep(interaction, session, client, isUpdate = false) {
    const { step } = session;
    let embed, components = [];

    if (step === 'pick_form') {
        const { AppForm } = require('../db');
        const forms = await AppForm.find({ open: true }).sort({ name: 1 });
        if (!forms.length) {
            const payload = { content: '✅ No open forms to close!', embeds: [], components: [] };
            if (isUpdate) return interaction.deferred ? interaction.editReply(payload) : interaction.update(payload);
            return interaction.reply({ ...payload, flags: 64 });
        }
        embed = stepEmbed('🔒 Close Form — Pick a Form', 'Which form do you want to close?');
        components = [new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(`abclose_pick_form_${interaction.user.id}`)
                .setPlaceholder('Select a form')
                .addOptions(forms.map(f => ({ label: f.name.slice(0, 100), value: String(f._id) })).slice(0, 25))
        )];
    }

    const payload = { embeds: [embed], components };
    if (isUpdate) {
        return interaction.deferred ? interaction.editReply(payload) : interaction.update(payload);
    }
    if (interaction.deferred) return interaction.editReply(payload);
    if (interaction.replied) return interaction.followUp({ ...payload, flags: 64 });
    return interaction.reply({ ...payload, flags: 64 });
}

// ─── Status board refresh ─────────────────────────────────────────────────────

// ── Application board banner (same look as the session banner) ────────────────
// Drawn fresh each time the board updates, with live Open / Closed counts.
// (The old image was a Discord CDN link — those links expire, so it vanished.)
async function buildBoardBanner(forms) {
    try {
        const path = require('path');
        const { AttachmentBuilder } = require('discord.js');
        const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');
        try { GlobalFonts.registerFromPath(path.join(__dirname, 'banner-font-bold.ttf'), 'KaviaFont'); } catch {}
        try { GlobalFonts.registerFromPath(path.join(__dirname, 'banner-font-regular.ttf'), 'KaviaFontReg'); } catch {}
        const openCount = forms.filter(f => f.open).length + 1; // +1 = Barista (Interview Center, always open)
        const closedCount = forms.filter(f => !f.open).length;

        const BW = 1200, BH = 300;
        const canvas = createCanvas(BW, BH);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(await loadImage(path.join(__dirname, 'banner-bg1.png')), 0, 0, BW, BH);
        ctx.fillStyle = 'rgba(10,0,25,0.32)';
        ctx.fillRect(0, 0, BW, BH);

        ctx.save();
        ctx.font = 'bold 100px KaviaFont, sans-serif';
        ctx.textAlign = 'center';
        ctx.shadowColor = 'rgba(200,80,255,0.9)'; ctx.shadowBlur = 32; ctx.fillStyle = 'rgba(200,80,255,0.4)';
        ctx.fillText('KAVIA CAFÉ', BW / 2, 108);
        ctx.shadowBlur = 14; ctx.fillStyle = 'rgba(200,80,255,0.3)';
        ctx.fillText('KAVIA CAFÉ', BW / 2, 108);
        ctx.shadowBlur = 0; ctx.fillStyle = '#ffffff';
        ctx.fillText('KAVIA CAFÉ', BW / 2, 108);
        ctx.restore();

        ctx.save();
        ctx.font = '26px KaviaFontReg, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(220,185,255,0.95)';
        ctx.fillText('Applications  ·  Join the Team', BW / 2, 142);
        ctx.restore();

        const pills = [
            { label: `${openCount} Open`,     bg: 'rgba(20,90,55,0.85)', fg: 'rgba(170,255,200,1)' },
            { label: `${closedCount} Closed`, bg: 'rgba(60,55,75,0.85)', fg: 'rgba(215,210,230,1)' },
            { label: 'APPLY BELOW',           bg: 'rgba(110,20,70,0.82)', fg: 'rgba(255,175,230,1)', glow: true },
        ];
        ctx.save();
        ctx.font = 'bold 22px KaviaFont, sans-serif';
        const PAD_X = 18, GAP = 16, R = 20, py = 200, ph = 44;
        const widths = pills.map(p => ctx.measureText(p.label).width + PAD_X * 2);
        let px = (BW - (widths.reduce((a, b) => a + b, 0) + GAP * (pills.length - 1))) / 2;
        pills.forEach((p, i) => {
            ctx.beginPath(); ctx.roundRect(px, py, widths[i], ph, R); ctx.fillStyle = p.bg; ctx.fill();
            if (p.glow) { ctx.shadowColor = 'rgba(220,60,180,0.8)'; ctx.shadowBlur = 14; }
            ctx.fillStyle = p.fg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(p.label, px + widths[i] / 2, py + ph / 2 + 1);
            ctx.shadowBlur = 0;
            px += widths[i] + GAP;
        });
        ctx.restore();
        return new AttachmentBuilder(canvas.toBuffer('image/png'), { name: 'applications.png' });
    } catch (err) {
        console.error('[board banner] failed:', err.message);
        return null;
    }
}

async function refreshStatusBoard(client) {
    try {
        const { AppForm, AppStatusBoard } = require('../db');
        const boards = await AppStatusBoard.find();
        if (!boards.length) return;
        const forms = await AppForm.find().sort({ department: 1, name: 1 });

        const descSections = [];

        // Hardcoded barista entry
        descSections.push('**Barista**\n> 📋 Apply via the Interview Center — always open!');

        const byDept = {};
        for (const f of forms) {
            const dept = f.department || 'General';
            if (!byDept[dept]) byDept[dept] = [];
            byDept[dept].push(f);
        }
        for (const [dept, dForms] of Object.entries(byDept)) {
            const lines = dForms.map(f => `> ${f.open ? '🟢' : '🔴'} **${f.name}** — ${f.open ? 'Open' : 'Closed'}`);
            descSections.push(`**${dept}**\n${lines.join('\n')}`);
        }

        const embed = new EmbedBuilder()
            .setTitle('Kavia Applications')
            .setDescription(
                'Here you can find all Kavià Café applications, along with their current status — whether they are open or closed.\n\n' +
                'Start your journey with Kavià Café today!\n\n' +
                descSections.join('\n\n') +
                '\n\n—\nIf you have any questions about your application or once you have submitted one, please open a support ticket in <#1370946382550011925> to get your results.\n\nWe look forward to our future applicants!'
            )
            .setColor(0x5865f2)
            .setThumbnail('https://cdn.discordapp.com/attachments/1420962537096351836/1428133141377187940/kaviacafe_single.png')
            
            .setFooter({ text: 'Last updated' })
            .setTimestamp();

        const components = [];
        const deptButtons = new Map();
        deptButtons.set('Barista', [
            new ButtonBuilder()
                .setURL('https://www.roblox.com/games/88140934632053/Kavia-Cafe-Interview-Center')
                .setLabel('Join Interview Center — Barista')
                .setStyle(ButtonStyle.Link)
        ]);
        let applyIdx = 0;
        for (const f of forms) {
            const dept = f.department || 'General';
            if (!deptButtons.has(dept)) deptButtons.set(dept, []);
            let btn;
            if (f.open) {
                if (f.gameLink) {
                    btn = styleApplyButton(new ButtonBuilder().setURL(f.gameLink).setLabel(`Apply — ${f.name}`).setStyle(ButtonStyle.Link), f, 0, { link: true });
                } else if (f.redirectChannelId) {
                    let guildId = '';
                    try {
                        const postCh = await client.channels.fetch(f.openChannelId).catch(() => null);
                        guildId = postCh?.guildId || '';
                    } catch {}
                    btn = styleApplyButton(new ButtonBuilder()
                        .setURL(`https://discord.com/channels/${guildId}/${f.redirectChannelId}`)
                        .setLabel(`Apply — ${f.name}`)
                        .setStyle(ButtonStyle.Link), f, 0, { link: true });
                } else {
                    btn = styleApplyButton(new ButtonBuilder()
                        .setCustomId(`app_apply_${f._id}`)
                        .setLabel(`Apply — ${f.name}`), f, applyIdx++);
                }
            } else {
                btn = styleApplyButton(new ButtonBuilder()
                    .setCustomId(`app_closed_${f._id}`)
                    .setLabel(`${f.name} — Closed`)
                    .setStyle(ButtonStyle.Secondary)
                    .setDisabled(true), f, 0, { link: true });
            }
            deptButtons.get(dept).push(btn);
        }
        // Pack all buttons together into rows of 5 (instead of one row per dept)
        let allButtons = [];
        for (const [, buttons] of deptButtons) allButtons.push(...buttons);
        allButtons = [...allButtons.slice(0, 24), myApplicationsButton()];
        for (let i = 0; i < allButtons.length && components.length < 5; i += 5) {
            components.push(new ActionRowBuilder().addComponents(allButtons.slice(i, i + 5)));
        }

        const banner = await buildBoardBanner(forms);
        for (const board of boards) {
            try {
                const ch  = await client.channels.fetch(board.channelId).catch(() => null);
                if (!ch) continue;
                const msg = await ch.messages.fetch(board.messageId).catch(() => null);
                if (!msg) continue;
                await msg.edit(banner
                    ? { embeds: [EmbedBuilder.from(embed).setImage('attachment://applications.png')], components, files: [banner], attachments: [] }
                    : { embeds: [embed], components });
                const { AppStatusBoard } = require('../db');
                await AppStatusBoard.findByIdAndUpdate(board._id, { updatedAt: new Date() });
            } catch (err) {
                console.error('[statusboard refresh error]', err);
            }
        }
    } catch (err) {
        console.error('[refreshStatusBoard error]', err);
    }
}

// ─── Save form (after setup wizard completes) ─────────────────────────────────

async function saveFormSetup(dmChannel, userId, session) {
    const { AppForm } = require('../db');
    pendingSetups.delete(userId);

    const questions = session.questions || [];

    if (!session.gameLink && questions.length < 2) {
        return dmChannel.send({ content: '❌ Need at least 2 questions. The form was **not** saved.', embeds: [] });
    }

    let form;
    if (session.formId) {
        // Update existing form with setup details
        form = await AppForm.findByIdAndUpdate(session.formId, {
            logServerId: session.logServerId,       logServerName: session.logServerName,
            logChannelId: session.logChannelId,     logChannelName: session.logChannelName,
            ticketServerId: session.ticketServerId,  ticketServerName: session.ticketServerName,
            ticketChannelId: session.ticketChannelId, ticketChannelName: session.ticketChannelName,
            notifyRoleId: session.notifyRoleId || '1480839573390233702',
            department: session.department || 'General',
            description: session.description || '',
            gameLink: session.gameLink || null
        }, { returnDocument: 'after' });
    } else {
        form = await AppForm.create({
            name: session.name || session.formName,
            description: session.description || '',
            department: session.department || 'General',
            gameLink: session.gameLink || null,
            questions,
            createdBy: userId,
            logServerId: session.logServerId, logServerName: session.logServerName,
            logChannelId: session.logChannelId, logChannelName: session.logChannelName,
            ticketServerId: session.ticketServerId, ticketServerName: session.ticketServerName,
            ticketChannelId: session.ticketChannelId, ticketChannelName: session.ticketChannelName,
            notifyRoleId: session.notifyRoleId || '1480839573390233702',
            createdAt: new Date(), open: false
        });
    }

    const embed = new EmbedBuilder()
        .setTitle('✅ Application Form Saved')
        .setColor(0x57f287)
        .addFields(
            { name: 'Form Name',      value: form.name,                                                 inline: true },
            { name: 'Department',     value: form.department || 'General',                              inline: true },
            { name: 'Questions',      value: `${questions.length}`,                                     inline: true },
            { name: 'Log Channel',    value: `#${form.logChannelName} in **${form.logServerName}**`,   inline: true },
            { name: 'Ticket Channel', value: `#${form.ticketChannelName} in **${form.ticketServerName}**`, inline: true },
            { name: 'Notify Role',    value: `<@&${form.notifyRoleId}>`,                               inline: true }
        )
        .setFooter({ text: 'Use /appbuilder open to post the Apply button' });

    await dmChannel.send({ embeds: [embed] });
    return form;
}

// ─── Finish open (post Apply button) ─────────────────────────────────────────

async function finishOpen(interaction, session, channelId, client, isDeferred = false) {
    const { AppForm } = require('../db');
    pendingOpens.delete(interaction.user.id);

    const replyOrUpdate = (payload) => {
        if (isDeferred) return interaction.editReply(payload);
        if (interaction.isModalSubmit()) return interaction.reply({ ...payload, flags: 64 });
        return interaction.update(payload);
    };

    // Skip-post mode: open the form silently (status board only, no channel announcement)
    if (channelId === null) {
        await AppForm.findByIdAndUpdate(session.formId, {
            open: true, openMessageId: null, openChannelId: null,
            redirectChannelId: null, redirectChannelName: null,
            openedById: interaction.user.id,
            openedByTag: interaction.user.tag,
            closeAt: session.closeAt || null,
            closeWarningDmSent: false
        }, { returnDocument: 'after' });
        await refreshStatusBoard(client);
        const closeDateNote = session.closeAt
            ? `\n📅 Auto-closes <t:${Math.floor(session.closeAt.getTime() / 1000)}:F> — you'll get a DM 24 hours before.`
            : '';
        return replyOrUpdate({ content: `✅ **${session.formName}** is now open! No button posted — it will appear on the status board only.${closeDateNote}`, embeds: [], components: [] });
    }

    const targetChannel = await client.channels.fetch(channelId).catch(() => null);
    if (!targetChannel) {
        return replyOrUpdate({ content: `❌ Couldn't find channel \`${channelId}\`. Make sure the ID is correct and the bot is in that server.`, embeds: [], components: [] });
    }

    const isRedirect = !!(session.redirectChannelId && session.redirectChannelId !== 'pending');
    let row;
    if (isRedirect) {
        const redirectCh = await client.channels.fetch(session.redirectChannelId).catch(() => null);
        const chMention  = redirectCh ? `#${redirectCh.name}` : `#${session.redirectChannelName || session.redirectChannelId}`;
        row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setURL(`https://discord.com/channels/${redirectCh?.guildId || targetChannel.guildId}/${session.redirectChannelId}`)
                .setLabel(`📋 Go to ${chMention}`)
                .setStyle(ButtonStyle.Link)
        );
    } else {
        row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`app_apply_${session.formId}`)
                .setLabel('Apply Now 📝')
                .setStyle(ButtonStyle.Primary)
        );
    }

    let openMessageId;
    if (session.messageId) {
        const existing = await targetChannel.messages.fetch(session.messageId).catch(() => null);
        if (!existing) return replyOrUpdate({ content: `❌ Couldn't find message \`${session.messageId}\` in <#${channelId}>.`, embeds: [], components: [] });
        if (existing.author.id !== client.user.id) return replyOrUpdate({ content: `❌ That message wasn't sent by me — I can only add buttons to my own messages.`, embeds: [], components: [] });
        await existing.edit({ components: [row] });
        openMessageId = session.messageId;
    } else {
        const redirectNote = isRedirect ? `\n> 📋 **Head to <#${session.redirectChannelId}> to apply!**` : '\n> Click below to apply. Make sure your DMs are open!';
        const msg = await targetChannel.send({
            content: `> 📝 **${session.formName}**${session.formDesc ? ` — ${session.formDesc}` : ''}${redirectNote}`,
            components: [row]
        });
        openMessageId = msg.id;
    }

    await AppForm.findByIdAndUpdate(session.formId, {
        open: true, openMessageId, openChannelId: channelId,
        redirectChannelId: session.redirectChannelId || null,
        redirectChannelName: session.redirectChannelName || null,
        openedById: interaction.user.id,
        openedByTag: interaction.user.tag,
        closeAt: session.closeAt || null,
        closeWarningDmSent: false
    }, { returnDocument: 'after' });
    await refreshStatusBoard(client);

    const closeDateNote = session.closeAt
        ? `\n📅 Auto-closes <t:${Math.floor(session.closeAt.getTime() / 1000)}:F> — you'll get a DM 24 hours before.`
        : '';
    const successNote = isRedirect
        ? `✅ **${session.formName}** is now open! Button posted in <#${channelId}> — redirects to <#${session.redirectChannelId}>.${closeDateNote}`
        : `✅ **${session.formName}** is now open! Apply button posted in <#${channelId}>.${closeDateNote}`;
    return replyOrUpdate({ content: successNote, embeds: [], components: [] });
}

// ─── DM step senders (question builder) ───────────────────────────────────────

async function sendGreeting(user, session) {
    const embed = builderEmbed(
        '👋 Welcome to the Application Builder!',
        [
            `You're about to build the questions for **${session.formName}**.`,
            '',
            '**Here\'s how it works:**',
            '1. I\'ll ask you to type each question one at a time',
            '2. After each question you\'ll set the type, min word count, and a hint if needed',
            '3. When you\'re done, I\'ll show you a full preview and you can save or make changes',
            '',
            '> You can type **cancel** at any time to stop without saving.',
            '> You can type **done** when you\'ve added all your questions.',
            '',
            'Ready to begin?'
        ].join('\n')
    );

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`ab_start_${user.id}`).setLabel('✅ Let\'s go!').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`ab_remind_${user.id}`).setLabel('⏰ Remind me later').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`ab_cancel_${user.id}`).setLabel('❌ Never mind').setStyle(ButtonStyle.Danger)
    );

    const dm = await user.createDM();
    return dm.send({ embeds: [embed], components: [row] });
}

async function sendAskQuestion(dmChannel, session) {
    const num = session.questions.length + 1;
    const embed = builderEmbed(
        `➕ Question ${num}`,
        [
            `Type your **Question ${num}** below and send it as a message.`,
            '',
            '**Tips:**',
            '• Keep it clear and concise',
            '• You\'ll be able to set type, min words, and a hint after',
            '',
            'When you\'ve added all questions, type **done**.',
            'Type **cancel** to stop without saving.'
        ].join('\n')
    );
    return dmChannel.send({ embeds: [embed] });
}

async function sendQuestionOptions(dmChannel, userId, questionText) {
    const embed = builderEmbed(
        '✏️ Configure This Question',
        [`**Your question:**`, `> ${questionText}`, '', 'What **type** of answer should this question accept?'].join('\n')
    );
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`ab_type_text_${userId}`).setLabel('💬 Text (typed answer)').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`ab_type_scale_${userId}`).setLabel('🔢 Scale (1–10)').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`ab_type_choice_${userId}`).setLabel('🔘 Choice (buttons)').setStyle(ButtonStyle.Secondary)
    );
    return dmChannel.send({ embeds: [embed], components: [row] });
}

async function sendTextOptions(dmChannel, userId, session) {
    const embed = builderEmbed(
        '📏 Text Options',
        [`**Question:** ${session.currentQ.text}`, '', 'Would you like to set a **minimum word count**?', 'This forces applicants to write more than a one-word answer.'].join('\n')
    );
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`ab_minwords_set_${userId}`).setLabel('📏 Set min words').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`ab_minwords_skip_${userId}`).setLabel('⏭️ No minimum').setStyle(ButtonStyle.Secondary)
    );
    return dmChannel.send({ embeds: [embed], components: [row] });
}

async function sendHintStep(dmChannel, userId, session) {
    const embed = builderEmbed(
        '💡 Add a Hint (optional)',
        [`**Question:** ${session.currentQ.text}`, '', 'Would you like to add a **hint** shown to applicants under this question?', 'Example: *"Be specific — at least 3 sentences."*'].join('\n')
    );
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`ab_hint_set_${userId}`).setLabel('💡 Add hint').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`ab_hint_skip_${userId}`).setLabel('⏭️ No hint').setStyle(ButtonStyle.Secondary)
    );
    return dmChannel.send({ embeds: [embed], components: [row] });
}

async function sendRequiredStep(dmChannel, userId, session) {
    const embed = builderEmbed(
        '❓ Required?',
        [`**Question:** ${session.currentQ.text}`, '', 'Should applicants be **required** to answer this question?'].join('\n')
    );
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`ab_req_yes_${userId}`).setLabel('✅ Required').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`ab_req_no_${userId}`).setLabel('⏭️ Optional').setStyle(ButtonStyle.Secondary)
    );
    return dmChannel.send({ embeds: [embed], components: [row] });
}

async function sendQuestionConfirm(dmChannel, userId, session) {
    const q = session.currentQ;
    const embed = builderEmbed(
        '✅ Question Preview',
        [questionPreviewText(q, session.questions.length), '', 'Does this look right?'].join('\n'),
        0x2ecc71
    );
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`ab_qconfirm_yes_${userId}`).setLabel('✅ Save this question').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`ab_qconfirm_redo_${userId}`).setLabel('🔄 Redo this question').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`ab_qconfirm_done_${userId}`).setLabel('🏁 Done — no more questions').setStyle(ButtonStyle.Primary)
    );
    return dmChannel.send({ embeds: [embed], components: [row] });
}

async function sendFinalPreview(dmChannel, userId, session) {
    const embed = fullPreviewEmbed(session);
    embed.setTitle(`📋 Final Preview — ${session.formName}`);

    const buttonRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`ab_save_${userId}`).setLabel('💾 Save & finish').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`ab_addmore_${userId}`).setLabel('➕ Add more').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`ab_cancel_${userId}`).setLabel('🗑️ Discard').setStyle(ButtonStyle.Danger)
    );

    const components = [buttonRow];

    // Add question-jump dropdown if there are any questions
    if (session.questions.length) {
        const jumpRow = new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(`ab_jumpq_${userId}`)
                .setPlaceholder('✏️ Edit a question…')
                .addOptions(session.questions.map((q, i) => ({
                    label: `Q${i + 1}: ${q.text.slice(0, 90)}${q.text.length > 90 ? '…' : ''}`,
                    value: String(i)
                })).slice(0, 25))
        );
        components.push(jumpRow);
    }

    return dmChannel.send({ embeds: [embed], components });
}

// ─── After questions saved — kick off setup wizard in DM ─────────────────────

async function startSetupWizardDM(user, session) {
    const dm = await user.createDM();
    pendingSetups.set(user.id, {
        step: 'log_server',
        formId: session.formId || null,
        formName: session.formName,
        name: session.formName,
        questions: session.questions || []
    });
    await dm.send({
        embeds: [builderEmbed('⚙️ Now let\'s set up the form channels', 'Great work on the questions! Now I need a couple of channel details so applications get routed correctly.\n\nThis won\'t take long — just 5 quick steps.')],
    });

    // We need a fake interaction-like object for sendSetupStep since it expects interaction
    // Instead we'll send directly
    const setupSession = pendingSetups.get(user.id);
    const opts = []; // We'll send the first step as a direct DM
    await dm.send(await buildSetupStepPayload('log_server', setupSession, null));
}

async function buildSetupStepPayload(step, session, client) {
    let embed, components = [];
    if (step === 'log_server') {
        embed = stepEmbed('⚙️ Setup — Step 1/5: Log Server', 'Reply with the **server ID** for application logs, or use the button below.');
        components = [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`absetup_manual_log_server_${session._userId || 'dm'}`).setLabel('✏️ Type server ID').setStyle(ButtonStyle.Primary)
        )];
    }
    return { embeds: [embed], components };
}

// ─── Main interaction handler (all ab_/absetup_/abopen_/abclose_ buttons) ────

async function handleBuilderInteraction(interaction, client) {
    const id = interaction.customId;
    if (!id) return false;

    // ── Question builder (ab_) buttons ────────────────────────────────────────
    if (id.startsWith('ab_')) {
        return handleBuilderButtonInteraction(interaction, client);
    }

    // ── Setup wizard (absetup_) buttons + selects ─────────────────────────────
    if (id.startsWith('absetup_')) {
        return handleSetupInteraction(interaction, client);
    }

    // ── Open wizard (abopen_) buttons + selects ───────────────────────────────
    if (id.startsWith('abopen_')) {
        return handleOpenInteraction(interaction, client);
    }

    // ── Close wizard (abclose_) selects ──────────────────────────────────────
    if (id.startsWith('abclose_')) {
        return handleCloseInteraction(interaction, client);
    }

    // ── Send pick (absend_) selects ───────────────────────────────────────────
    if (id.startsWith('absend_')) {
        return handleSendPick(interaction, client);
    }

    return false;
}

// ─── Question builder button handler ─────────────────────────────────────────

async function handleBuilderButtonInteraction(interaction, client) {
    const id     = interaction.customId;
    const userId = interaction.user.id;
    const session = builderSessions.get(userId);

    if (id === `ab_start_${userId}`) {
        if (!session) return interaction.update({ embeds: [builderEmbed('⚠️ Session Expired', 'Your builder session expired. Run the command again.')], components: [] });
        await interaction.update({ embeds: [builderEmbed('✅ Let\'s go!', 'Loading your questions…')], components: [] });
        const dm = await interaction.user.createDM();
        if (session.questions.length) {
            // Edit mode — show preview with jump dropdown first
            session.step = 'final_preview';
            await sendFinalPreview(dm, userId, session);
        } else {
            // Create mode — go straight to adding questions
            session.step = 'awaiting_question';
            await sendAskQuestion(dm, session);
        }
        return true;
    }

    if (id === `ab_remind_${userId}`) {
        if (!session) return interaction.update({ embeds: [builderEmbed('⚠️ Session Expired', 'Run the command again.')], components: [] });
        session.remindAt = Date.now() + 60 * 60 * 1000;
        builderSessions.set(userId, session);
        await interaction.update({
            embeds: [builderEmbed('⏰ Reminder Set', 'I\'ll send you a reminder in **1 hour** to come back and build your questions.')],
            components: []
        });
        setTimeout(async () => {
            try {
                const s = builderSessions.get(userId);
                if (!s || s.step !== 'reminded') return;
                await sendGreeting(interaction.user, s);
                s.step = 'greeting';
                builderSessions.set(userId, s);
            } catch {}
        }, 60 * 60 * 1000);
        session.step = 'reminded';
        return true;
    }

    if (id === `ab_cancel_${userId}`) {
        builderSessions.delete(userId);
        await interaction.update({
            embeds: [builderEmbed('❌ Cancelled', 'No changes were saved. Run the command again whenever you\'re ready.', 0xe74c3c)],
            components: []
        });
        return true;
    }

    if (!session) {
        await interaction.update({ embeds: [builderEmbed('⚠️ Session Expired', 'Your builder session expired. Run the command again.')], components: [] }).catch(() => {});
        return true;
    }

    if (id === `ab_type_text_${userId}`) {
        session.currentQ.type = 'text';
        await interaction.update({ embeds: [builderEmbed('💬 Text selected', `**Question:** ${session.currentQ.text}\n\nGreat — applicants will type a free-form answer.`)], components: [] });
        const dm = await interaction.user.createDM();
        await sendTextOptions(dm, userId, session);
        return true;
    }

    if (id === `ab_type_scale_${userId}`) {
        session.currentQ.type = 'scale';
        session.currentQ.choices = [];
        await interaction.update({ embeds: [builderEmbed('🔢 Scale selected', `**Question:** ${session.currentQ.text}\n\nApplicants will pick a number from 1–10.`)], components: [] });
        const dm = await interaction.user.createDM();
        await sendHintStep(dm, userId, session);
        return true;
    }

    if (id === `ab_type_choice_${userId}`) {
        session.currentQ.type = 'choice';
        session.step = 'awaiting_choices';
        await interaction.update({ embeds: [builderEmbed('🔘 Choice selected', `**Question:** ${session.currentQ.text}\n\nType the choices separated by **|** (pipe).\n\nExample: \`Yes | No | Maybe\``)], components: [] });
        return true;
    }

    if (id === `ab_minwords_set_${userId}`) {
        session.step = 'awaiting_minwords';
        await interaction.update({ embeds: [builderEmbed('📏 Min Words', 'Type the **minimum word count** for this question (e.g. `50`).')], components: [] });
        return true;
    }

    if (id === `ab_minwords_skip_${userId}`) {
        session.currentQ.minWords = null;
        await interaction.update({ embeds: [builderEmbed('⏭️ No minimum', 'No word minimum set.')], components: [] });
        const dm = await interaction.user.createDM();
        await sendHintStep(dm, userId, session);
        return true;
    }

    if (id === `ab_hint_set_${userId}`) {
        session.step = 'awaiting_hint';
        await interaction.update({ embeds: [builderEmbed('💡 Add Hint', 'Type the hint text to show applicants under this question.')], components: [] });
        return true;
    }

    if (id === `ab_hint_skip_${userId}`) {
        session.currentQ.hint = null;
        await interaction.update({ embeds: [builderEmbed('⏭️ No hint', 'No hint set.')], components: [] });
        const dm = await interaction.user.createDM();
        await sendRequiredStep(dm, userId, session);
        return true;
    }

    if (id === `ab_req_yes_${userId}`) {
        session.currentQ.required = true;
        await interaction.update({ embeds: [builderEmbed('✅ Marked as required', 'Applicants must answer this question.')], components: [] });
        const dm = await interaction.user.createDM();
        await sendQuestionConfirm(dm, userId, session);
        return true;
    }

    if (id === `ab_req_no_${userId}`) {
        session.currentQ.required = false;
        await interaction.update({ embeds: [builderEmbed('⏭️ Optional', 'Applicants may skip this question.')], components: [] });
        const dm = await interaction.user.createDM();
        await sendQuestionConfirm(dm, userId, session);
        return true;
    }

    if (id === `ab_qconfirm_yes_${userId}`) {
        // If we were editing an existing question, re-insert at its original index
        if (session.editIndex !== undefined && session.editIndex !== null) {
            session.questions.splice(session.editIndex, 0, { ...session.currentQ });
            session.editIndex = null;
        } else {
            session.questions.push({ ...session.currentQ });
        }
        session.currentQ = {};
        session.step = 'final_preview';
        await interaction.update({ embeds: [builderEmbed('✅ Question saved!', `You now have **${session.questions.length}** question${session.questions.length !== 1 ? 's' : ''}. Here's your updated preview.`)], components: [] });
        const dm = await interaction.user.createDM();
        await sendFinalPreview(dm, userId, session);
        return true;
    }

    if (id === `ab_qconfirm_redo_${userId}`) {
        // Keep editIndex so the re-entered question still lands in the right slot
        session.currentQ = {};
        session.step = 'awaiting_question';
        await interaction.update({ embeds: [builderEmbed('🔄 Let\'s redo that', 'Type your question again below.')], components: [] });
        return true;
    }

    if (id === `ab_qconfirm_done_${userId}`) {
        // If we were editing an existing question, re-insert it at its original slot before finishing
        if (session.editIndex !== undefined && session.editIndex !== null && session.currentQ?.text) {
            session.questions.splice(session.editIndex, 0, { ...session.currentQ });
        }
        session.currentQ = {};
        session.editIndex = null;
        session.step = 'final_preview';
        await interaction.update({ embeds: [builderEmbed('🏁 All done!', 'Here\'s your full preview.')], components: [] });
        const dm = await interaction.user.createDM();
        await sendFinalPreview(dm, userId, session);
        return true;
    }

    if (id === `ab_save_${userId}`) {
        if (!session.questions.length) {
            await interaction.update({ embeds: [builderEmbed('⚠️ No questions', 'Add at least one question before saving.')], components: [] });
            return true;
        }
        try {
            const { AppForm } = require('../db');
            await interaction.deferUpdate();

            if (session.formId) {
                // Edit mode — update questions only
                await AppForm.findByIdAndUpdate(session.formId, { questions: session.questions });
                builderSessions.delete(userId);
                const embed = fullPreviewEmbed(session);
                embed.setTitle(`💾 Saved — ${session.formName}`);
                await interaction.editReply({ embeds: [embed], components: [] });
            } else {
                // Create mode — save questions to a draft form, then kick off setup wizard
                const form = await AppForm.create({
                    name: session.formName,
                    questions: session.questions,
                    createdBy: userId,
                    logServerId: '', logServerName: '',
                    logChannelId: '', logChannelName: '',
                    ticketServerId: '', ticketServerName: '',
                    ticketChannelId: '', ticketChannelName: '',
                    open: false
                });
                session.formId = String(form._id);
                builderSessions.delete(userId);

                // Transition into setup wizard
                pendingSetups.set(userId, {
                    step: 'log_server',
                    formId: session.formId,
                    formName: session.formName,
                    name: session.formName,
                    questions: session.questions
                });

                const embed = fullPreviewEmbed(session);
                embed.setTitle(`💾 Questions Saved — ${session.formName}`);
                await interaction.editReply({ embeds: [embed], components: [] });

                // Send setup wizard step into DM
                const dm = await interaction.user.createDM();
                await dm.send({ embeds: [builderEmbed('⚙️ Almost done!', 'Questions saved! Now let\'s configure the log and ticket channels.\n\nI\'ll guide you through 5 quick steps right here in DM.')] });
                await sendSetupStepDM(dm, userId, pendingSetups.get(userId), client);
            }
        } catch (err) {
            console.error('[appbuilder save]', err);
            await interaction.editReply({ embeds: [builderEmbed('❌ Error', 'Failed to save. Please try again.', 0xe74c3c)], components: [] }).catch(() => {});
        }
        return true;
    }

    if (id === `ab_addmore_${userId}`) {
        session.step = 'awaiting_question';
        session.currentQ = {};
        await interaction.update({ embeds: [builderEmbed('➕ Adding more', `You have **${session.questions.length}** questions so far. Type your next one below.`)], components: [] });
        const dm = await interaction.user.createDM();
        await sendAskQuestion(dm, session);
        return true;
    }

    // ab_jumpq_ is a select menu — handled in handleBuilderInteraction top-level
    // (falls through to false here, caught by isStringSelectMenu branch)

    return false;
}

// ─── DM setup wizard step sender ─────────────────────────────────────────────
// Used after question builder saves, to send setup steps in DM without an interaction

async function sendSetupStepDM(dmChannel, userId, session, client) {
    const { step } = session;
    let embed, components = [];

    if (step === 'log_server') {
        embed = stepEmbed('⚙️ Setup 1/5 — Log Server', 'Which server should application logs be posted in?\n\nReply with the **server ID** or select below.');
        const opts = client ? guildOptions(client) : [];
        if (opts.length) {
            components = [new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder().setCustomId(`absetup_log_server_${userId}`).setPlaceholder('Select server').addOptions(opts)
            )];
        } else {
            components = [new ActionRowBuilder().addComponents(manualIdButton(`absetup_manual_log_server_${userId}`))];
        }
    } else if (step === 'log_channel') {
        embed = stepEmbed('⚙️ Setup 2/5 — Log Channel', `Server: **${session.logServerName}**\n\nWhich channel should logs go in?`);
        const opts = client ? await channelOptions(client, session.logServerId) : [];
        const rows = [];
        if (opts.length) rows.push(new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder().setCustomId(`absetup_log_channel_${userId}`).setPlaceholder('Select channel').addOptions(opts)
        ));
        rows.push(new ActionRowBuilder().addComponents(manualIdButton(`absetup_manual_log_channel_${userId}`)));
        components = rows;
    } else if (step === 'ticket_server') {
        embed = stepEmbed('⚙️ Setup 3/5 — Ticket Server', 'Which server has the support ticket channel?');
        const opts = client ? guildOptions(client) : [];
        if (opts.length) {
            components = [new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder().setCustomId(`absetup_ticket_server_${userId}`).setPlaceholder('Select server').addOptions(opts)
            )];
        } else {
            components = [new ActionRowBuilder().addComponents(manualIdButton(`absetup_manual_ticket_server_${userId}`))];
        }
    } else if (step === 'ticket_channel') {
        embed = stepEmbed('⚙️ Setup 4/5 — Ticket Channel', `Server: **${session.ticketServerName}**\n\nWhich channel is the support ticket channel?`);
        const opts = client ? await channelOptions(client, session.ticketServerId) : [];
        const rows = [];
        if (opts.length) rows.push(new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder().setCustomId(`absetup_ticket_channel_${userId}`).setPlaceholder('Select channel').addOptions(opts)
        ));
        rows.push(new ActionRowBuilder().addComponents(manualIdButton(`absetup_manual_ticket_channel_${userId}`)));
        components = rows;
    } else if (step === 'notify_role') {
        embed = stepEmbed('⚙️ Setup 5/5 — Notify Role', 'What role should be pinged when a new application comes in?\n\n**Pick it from the list**, or press **Type the role name** if it isn\'t there.');
        const ropts = client ? await roleOptions(client, session.logServerId) : [];
        components = [
            ...(ropts.length ? [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`absetup_role_pick_${userId}`).setPlaceholder('Pick the role to ping…').addOptions(ropts))] : []),
            new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`absetup_role_modal_${userId}`).setLabel('Type the role name').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId(`absetup_role_skip_${userId}`).setLabel('Skip (use default)').setStyle(ButtonStyle.Secondary)
        )];
    } else if (step === 'details') {
        embed = stepEmbed('⚙️ Setup — Form Details', 'Fill in optional details like department and description.');
        components = [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`absetup_details_modal_${userId}`).setLabel('Fill in details').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`absetup_details_skip_${userId}`).setLabel('Skip').setStyle(ButtonStyle.Secondary)
        )];
    }

    return dmChannel.send({ embeds: [embed], components });
}

// ─── Setup wizard interaction handler ────────────────────────────────────────

async function handleSetupInteraction(interaction, client) {
    const id     = interaction.customId;
    const userId = interaction.user.id;
    const session = pendingSetups.get(userId);

    if (!session) {
        await interaction.update({ embeds: [builderEmbed('⚠️ Session Expired', 'Setup session expired. Run `/appbuilder setup` again.')], components: [] }).catch(() => {});
        return true;
    }

    // ── Log server select ─────────────────────────────────────────────────────
    if (id === `absetup_log_server_${userId}`) {
        const guildId = interaction.values[0];
        const guild   = client.guilds.cache.get(guildId);
        session.logServerId   = guildId;
        session.logServerName = guild?.name || guildId;
        session.step = 'log_channel';
        pendingSetups.set(userId, session);
        await interaction.deferUpdate();
        const dm = await interaction.user.createDM();
        await sendSetupStepDM(dm, userId, session, client);
        await interaction.editReply({ embeds: [builderEmbed('✅', `Log server: **${session.logServerName}**`)], components: [] });
        return true;
    }

    if (id === `absetup_manual_log_server_${userId}`) {
        // Show modal for manual ID
        const modal = new ModalBuilder().setCustomId(`absetup_modal_log_server_${userId}`).setTitle('Log Server ID');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('server_id').setLabel('Server ID').setStyle(TextInputStyle.Short).setRequired(true)
        ));
        return interaction.showModal(modal);
    }

    if (id === `absetup_modal_log_server_${userId}`) {
        const guildId = interaction.fields.getTextInputValue('server_id').trim();
        const guild   = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
        if (!guild) return interaction.reply({ content: `❌ Couldn't find server \`${guildId}\`.`, flags: 64 });
        session.logServerId   = guildId;
        session.logServerName = guild.name;
        session.step = 'log_channel';
        pendingSetups.set(userId, session);
        await interaction.reply({ content: `✅ Log server: **${guild.name}**`, flags: 64 });
        const dm = await interaction.user.createDM();
        await sendSetupStepDM(dm, userId, session, client);
        return true;
    }

    // ── Log channel select ────────────────────────────────────────────────────
    if (id === `absetup_log_channel_${userId}`) {
        const channelId = interaction.values[0];
        const ch = client.channels.cache.get(channelId) || await client.channels.fetch(channelId).catch(() => null);
        session.logChannelId   = channelId;
        session.logChannelName = ch?.name || channelId;
        session.step = 'ticket_server';
        pendingSetups.set(userId, session);
        await interaction.deferUpdate();
        const dm = await interaction.user.createDM();
        await sendSetupStepDM(dm, userId, session, client);
        await interaction.editReply({ embeds: [builderEmbed('✅', `Log channel: **#${session.logChannelName}**`)], components: [] });
        return true;
    }

    if (id === `absetup_manual_log_channel_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`absetup_modal_log_channel_${userId}`).setTitle('Log Channel ID');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('channel_id').setLabel('Channel ID').setStyle(TextInputStyle.Short).setRequired(true)
        ));
        return interaction.showModal(modal);
    }

    if (id === `absetup_modal_log_channel_${userId}`) {
        const channelId = interaction.fields.getTextInputValue('channel_id').trim();
        const ch = client.channels.cache.get(channelId) || await client.channels.fetch(channelId).catch(() => null);
        if (!ch) return interaction.reply({ content: `❌ Couldn't find channel \`${channelId}\`.`, flags: 64 });
        session.logChannelId   = channelId;
        session.logChannelName = ch.name;
        session.step = 'ticket_server';
        pendingSetups.set(userId, session);
        await interaction.reply({ content: `✅ Log channel: **#${ch.name}**`, flags: 64 });
        const dm = await interaction.user.createDM();
        await sendSetupStepDM(dm, userId, session, client);
        return true;
    }

    // ── Ticket server select ──────────────────────────────────────────────────
    if (id === `absetup_ticket_server_${userId}`) {
        const guildId = interaction.values[0];
        const guild   = client.guilds.cache.get(guildId);
        session.ticketServerId   = guildId;
        session.ticketServerName = guild?.name || guildId;
        session.step = 'ticket_channel';
        pendingSetups.set(userId, session);
        await interaction.deferUpdate();
        const dm = await interaction.user.createDM();
        await sendSetupStepDM(dm, userId, session, client);
        await interaction.editReply({ embeds: [builderEmbed('✅', `Ticket server: **${session.ticketServerName}**`)], components: [] });
        return true;
    }

    if (id === `absetup_manual_ticket_server_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`absetup_modal_ticket_server_${userId}`).setTitle('Ticket Server ID');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('server_id').setLabel('Server ID').setStyle(TextInputStyle.Short).setRequired(true)
        ));
        return interaction.showModal(modal);
    }

    if (id === `absetup_modal_ticket_server_${userId}`) {
        const guildId = interaction.fields.getTextInputValue('server_id').trim();
        const guild   = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
        if (!guild) return interaction.reply({ content: `❌ Couldn't find server \`${guildId}\`.`, flags: 64 });
        session.ticketServerId   = guildId;
        session.ticketServerName = guild.name;
        session.step = 'ticket_channel';
        pendingSetups.set(userId, session);
        await interaction.reply({ content: `✅ Ticket server: **${guild.name}**`, flags: 64 });
        const dm = await interaction.user.createDM();
        await sendSetupStepDM(dm, userId, session, client);
        return true;
    }

    // ── Ticket channel select ─────────────────────────────────────────────────
    if (id === `absetup_ticket_channel_${userId}`) {
        const channelId = interaction.values[0];
        const ch = client.channels.cache.get(channelId) || await client.channels.fetch(channelId).catch(() => null);
        session.ticketChannelId   = channelId;
        session.ticketChannelName = ch?.name || channelId;
        session.step = 'notify_role';
        pendingSetups.set(userId, session);
        await interaction.deferUpdate();
        const dm = await interaction.user.createDM();
        await sendSetupStepDM(dm, userId, session, client);
        await interaction.editReply({ embeds: [builderEmbed('✅', `Ticket channel: **#${session.ticketChannelName}**`)], components: [] });
        return true;
    }

    if (id === `absetup_manual_ticket_channel_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`absetup_modal_ticket_channel_${userId}`).setTitle('Ticket Channel ID');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('channel_id').setLabel('Channel ID').setStyle(TextInputStyle.Short).setRequired(true)
        ));
        return interaction.showModal(modal);
    }

    if (id === `absetup_modal_ticket_channel_${userId}`) {
        const channelId = interaction.fields.getTextInputValue('channel_id').trim();
        const ch = client.channels.cache.get(channelId) || await client.channels.fetch(channelId).catch(() => null);
        if (!ch) return interaction.reply({ content: `❌ Couldn't find channel \`${channelId}\`.`, flags: 64 });
        session.ticketChannelId   = channelId;
        session.ticketChannelName = ch.name;
        session.step = 'notify_role';
        pendingSetups.set(userId, session);
        await interaction.reply({ content: `✅ Ticket channel: **#${ch.name}**`, flags: 64 });
        const dm = await interaction.user.createDM();
        await sendSetupStepDM(dm, userId, session, client);
        return true;
    }

    // ── Notify role ───────────────────────────────────────────────────────────
    if (id === `absetup_role_modal_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`absetup_modal_notify_role_${userId}`).setTitle('Notify Role');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('role_id').setLabel('Role name (or @mention / ID)').setStyle(TextInputStyle.Short).setRequired(true).setPlaceholder('e.g. HR | Leadership')
        ));
        return interaction.showModal(modal);
    }

    if (id === `absetup_role_pick_${userId}`) {
        session.notifyRoleId = interaction.values[0];
        session.step = 'details';
        pendingSetups.set(userId, session);
        await interaction.update({ embeds: [builderEmbed('✅ Notify role set', `<@&${session.notifyRoleId}> will be pinged for new applications.`)], components: [] });
        const dm = await interaction.user.createDM();
        await sendSetupStepDM(dm, userId, session, client);
        return true;
    }

    if (id === `absetup_modal_notify_role_${userId}`) {
        const roleId = await resolveRoleIn(client, session.logServerId, interaction.fields.getTextInputValue('role_id'));
        if (!roleId) return interaction.reply({ content: '❌ Couldn\'t find a role with that name in the log server. Check the spelling and try again.', flags: 64 });
        session.notifyRoleId = roleId;
        session.step = 'details';
        pendingSetups.set(userId, session);
        await interaction.reply({ content: `✅ Notify role set to <@&${roleId}>`, flags: 64 });
        const dm = await interaction.user.createDM();
        await sendSetupStepDM(dm, userId, session, client);
        return true;
    }

    if (id === `absetup_role_skip_${userId}`) {
        session.notifyRoleId = '1480839573390233702'; // default
        session.step = 'details';
        pendingSetups.set(userId, session);
        await interaction.update({ embeds: [builderEmbed('✅ Default role set', 'Using default notify role.')], components: [] });
        const dm = await interaction.user.createDM();
        await sendSetupStepDM(dm, userId, session, client);
        return true;
    }

    // ── Details modal ─────────────────────────────────────────────────────────
    if (id === `absetup_details_modal_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`absetup_modal_details_${userId}`).setTitle('Form Details');
        modal.addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder().setCustomId('department').setLabel('Department (e.g. Kitchen, Bar)').setStyle(TextInputStyle.Short).setRequired(false).setValue(session.department || '')
            ),
            new ActionRowBuilder().addComponents(
                new TextInputBuilder().setCustomId('description').setLabel('Short description (shown in Apply post)').setStyle(TextInputStyle.Paragraph).setRequired(false).setValue(session.description || '')
            ),
            new ActionRowBuilder().addComponents(
                new TextInputBuilder().setCustomId('gameLink').setLabel('Roblox game link (optional)').setStyle(TextInputStyle.Short).setRequired(false).setValue(session.gameLink || '')
            )
        );
        return interaction.showModal(modal);
    }

    if (id === `absetup_modal_details_${userId}`) {
        session.department  = interaction.fields.getTextInputValue('department').trim()  || 'General';
        session.description = interaction.fields.getTextInputValue('description').trim() || '';
        session.gameLink    = interaction.fields.getTextInputValue('gameLink').trim()    || null;
        pendingSetups.set(userId, session);
        await interaction.reply({ content: '✅ Details saved! Finishing up…', flags: 64 });
        const dm = await interaction.user.createDM();
        await completeSetup(dm, userId, session, client);
        return true;
    }

    if (id === `absetup_details_skip_${userId}`) {
        session.department  = 'General';
        session.description = '';
        session.gameLink    = null;
        await interaction.update({ embeds: [builderEmbed('✅ Skipped', 'Using default department.')], components: [] });
        const dm = await interaction.user.createDM();
        await completeSetup(dm, userId, session, client);
        return true;
    }

    return false;
}

async function completeSetup(dmChannel, userId, session, client) {
    const { AppForm } = require('../db');
    pendingSetups.delete(userId);
    try {
        let form;
        if (session.formId) {
            form = await AppForm.findByIdAndUpdate(session.formId, {
                logServerId: session.logServerId, logServerName: session.logServerName,
                logChannelId: session.logChannelId, logChannelName: session.logChannelName,
                ticketServerId: session.ticketServerId, ticketServerName: session.ticketServerName,
                ticketChannelId: session.ticketChannelId, ticketChannelName: session.ticketChannelName,
                notifyRoleId: session.notifyRoleId || '1480839573390233702',
                department: session.department || 'General',
                description: session.description || '',
                gameLink: session.gameLink || null
            }, { returnDocument: 'after' });
        } else {
            form = await AppForm.create({
                name: session.name || session.formName,
                description: session.description || '',
                department: session.department || 'General',
                gameLink: session.gameLink || null,
                questions: session.questions || [],
                createdBy: userId,
                logServerId: session.logServerId, logServerName: session.logServerName,
                logChannelId: session.logChannelId, logChannelName: session.logChannelName,
                ticketServerId: session.ticketServerId, ticketServerName: session.ticketServerName,
                ticketChannelId: session.ticketChannelId, ticketChannelName: session.ticketChannelName,
                notifyRoleId: session.notifyRoleId || '1480839573390233702',
                createdAt: new Date(), open: false
            });
        }
        const embed = new EmbedBuilder()
            .setTitle('✅ Form Ready!')
            .setColor(0x57f287)
            .addFields(
                { name: 'Form Name',      value: form.name,                                                   inline: true },
                { name: 'Department',     value: form.department || 'General',                                inline: true },
                { name: 'Log Channel',    value: `#${form.logChannelName} in **${form.logServerName}**`,     inline: false },
                { name: 'Ticket Channel', value: `#${form.ticketChannelName} in **${form.ticketServerName}**`, inline: false },
                { name: 'Notify Role',    value: `<@&${form.notifyRoleId}>`,                                 inline: true }
            )
            .setFooter({ text: 'Use /appbuilder open to post the Apply button' });
        await dmChannel.send({ embeds: [embed] });
        // Last (optional) step: Accepted / Declined / Pending messages + links
        mpMainView._client = client;
        const panel = mpMainView(form, '📨 **Last step (optional):** set the messages applicants get when they\'re accepted, declined, or when they apply. Skip it to use the defaults — you can change them anytime with `/appbuilder messages`.');
        await dmChannel.send(panel).catch(() => {});
    } catch (err) {
        console.error('[appbuilder completeSetup]', err);
        await dmChannel.send({ content: '❌ Failed to save form setup. Please try again.' });
    }
}

// ─── Open wizard interaction handler ─────────────────────────────────────────

async function handleOpenInteraction(interaction, client) {
    const id     = interaction.customId;
    const userId = interaction.user.id;
    const session = pendingOpens.get(userId);

    if (!session) {
        await interaction.update({ embeds: [builderEmbed('⚠️ Session Expired', 'Open session expired. Run `/appbuilder open` again.')], components: [] }).catch(() => {});
        return true;
    }

    if (id === `abopen_pick_form_${userId}`) {
        const { AppForm } = require('../db');
        const form = await AppForm.findById(interaction.values[0]);
        if (!form) return interaction.update({ content: '❌ Form not found.', embeds: [], components: [] });
        session.formId   = String(form._id);
        session.formName = form.name;
        session.formDesc = form.description || '';
        session.step = 'pick_apply_type';
        pendingOpens.set(userId, session);
        await interaction.deferUpdate();
        await sendOpenStep(interaction, session, client, true);
        return true;
    }

    if (id === `abopen_type_dm_${userId}`) {
        session.redirectChannelId = null;
        session.step = 'pick_close_date';
        pendingOpens.set(userId, session);
        await interaction.deferUpdate();
        await sendOpenStep(interaction, session, client, true);
        return true;
    }

    if (id === `abopen_type_redirect_${userId}`) {
        session.step = 'pick_redirect_channel';
        pendingOpens.set(userId, session);
        await interaction.deferUpdate();
        await sendOpenStep(interaction, session, client, true);
        return true;
    }

    if (id === `abopen_type_game_${userId}`) {
        // Show modal for game link
        const modal = new ModalBuilder().setCustomId(`abopen_modal_game_${userId}`).setTitle('Roblox Game Link');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('game_link').setLabel('Paste the Roblox game link').setStyle(TextInputStyle.Short).setRequired(true)
        ));
        return interaction.showModal(modal);
    }

    if (id === `abopen_modal_game_${userId}`) {
        session.gameLink = interaction.fields.getTextInputValue('game_link').trim();
        session.step = 'pick_close_date';
        pendingOpens.set(userId, session);
        await interaction.reply({ content: '✅ Game link set!', flags: 64 });
        // Now go to close date
        await sendOpenStep(interaction, session, client, false);
        return true;
    }

    if (id === `abopen_redirect_channel_${userId}`) {
        const channelId = interaction.values[0];
        const ch = client.channels.cache.get(channelId) || await client.channels.fetch(channelId).catch(() => null);
        session.redirectChannelId   = channelId;
        session.redirectChannelName = ch?.name || channelId;
        session.step = 'pick_close_date';
        pendingOpens.set(userId, session);
        await interaction.deferUpdate();
        await sendOpenStep(interaction, session, client, true);
        return true;
    }

    if (id === `abopen_manual_redirect_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`abopen_modal_redirect_${userId}`).setTitle('Redirect Channel ID');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('channel_id').setLabel('Channel ID').setStyle(TextInputStyle.Short).setRequired(true)
        ));
        return interaction.showModal(modal);
    }

    if (id === `abopen_modal_redirect_${userId}`) {
        const channelId = interaction.fields.getTextInputValue('channel_id').trim();
        const ch = client.channels.cache.get(channelId) || await client.channels.fetch(channelId).catch(() => null);
        session.redirectChannelId   = channelId;
        session.redirectChannelName = ch?.name || channelId;
        session.step = 'pick_close_date';
        pendingOpens.set(userId, session);
        await interaction.reply({ content: `✅ Redirect channel: **#${session.redirectChannelName}**`, flags: 64 });
        await sendOpenStep(interaction, session, client, false);
        return true;
    }

    if (id === `abopen_closedate_set_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`abopen_modal_closedate_${userId}`).setTitle('Auto-close Date');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('close_date').setLabel('Date & time (YYYY-MM-DD HH:MM UTC)').setStyle(TextInputStyle.Short).setRequired(true).setPlaceholder('2025-12-31 23:59')
        ));
        return interaction.showModal(modal);
    }

    if (id === `abopen_modal_closedate_${userId}`) {
        const raw  = interaction.fields.getTextInputValue('close_date').trim();
        const date = new Date(raw.replace(' ', 'T') + (raw.includes('Z') ? '' : 'Z'));
        if (isNaN(date.getTime()) || date <= new Date()) {
            return interaction.reply({ content: '❌ Invalid date or date in the past. Use format: `YYYY-MM-DD HH:MM`', flags: 64 });
        }
        session.closeAt = date;
        session.step = 'pick_server';
        pendingOpens.set(userId, session);
        await interaction.reply({ content: `✅ Auto-close set to <t:${Math.floor(date.getTime() / 1000)}:F>`, flags: 64 });
        await sendOpenStep(interaction, session, client, false);
        return true;
    }

    if (id === `abopen_closedate_skip_${userId}`) {
        session.closeAt = null;
        session.step = 'pick_server';
        pendingOpens.set(userId, session);
        await interaction.deferUpdate();
        await sendOpenStep(interaction, session, client, true);
        return true;
    }

    if (id === `abopen_skip_post_${userId}`) {
        session.skipPost = true;
        pendingOpens.set(userId, session);
        await interaction.deferUpdate();
        await finishOpen(interaction, session, null, client, true);
        return true;
    }

    if (id === `abopen_server_${userId}`) {
        const guildId = interaction.values[0];
        const guild   = client.guilds.cache.get(guildId);
        session.postServerId   = guildId;
        session.postServerName = guild?.name || guildId;
        session.step = 'pick_channel';
        pendingOpens.set(userId, session);
        await interaction.deferUpdate();
        await sendOpenStep(interaction, session, client, true);
        return true;
    }

    if (id === `abopen_channel_${userId}`) {
        const channelId = interaction.values[0];
        await interaction.deferUpdate();
        await finishOpen(interaction, session, channelId, client, true);
        return true;
    }

    if (id === `abopen_manual_channel_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`abopen_modal_channel_${userId}`).setTitle('Post Channel ID');
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('channel_id').setLabel('Channel ID').setStyle(TextInputStyle.Short).setRequired(true)
        ));
        return interaction.showModal(modal);
    }

    if (id === `abopen_modal_channel_${userId}`) {
        const channelId = interaction.fields.getTextInputValue('channel_id').trim();
        await finishOpen(interaction, session, channelId, client, false);
        return true;
    }

    if (id === `abopen_attach_msg_${userId}`) {
        const modal = new ModalBuilder().setCustomId(`abopen_modal_attach_${userId}`).setTitle('Attach to Message');
        modal.addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder().setCustomId('channel_id').setLabel('Channel ID').setStyle(TextInputStyle.Short).setRequired(true)
            ),
            new ActionRowBuilder().addComponents(
                new TextInputBuilder().setCustomId('message_id').setLabel('Message ID (must be my message)').setStyle(TextInputStyle.Short).setRequired(true)
            )
        );
        return interaction.showModal(modal);
    }

    if (id === `abopen_modal_attach_${userId}`) {
        const channelId = interaction.fields.getTextInputValue('channel_id').trim();
        const messageId = interaction.fields.getTextInputValue('message_id').trim();
        session.messageId = messageId;
        pendingOpens.set(userId, session);
        await finishOpen(interaction, session, channelId, client, false);
        return true;
    }

    return false;
}

// ─── Close wizard interaction handler ─────────────────────────────────────────

async function handleCloseInteraction(interaction, client) {
    const id     = interaction.customId;
    const userId = interaction.user.id;
    const session = pendingCloses.get(userId);

    if (!session) {
        await interaction.update({ embeds: [builderEmbed('⚠️ Session Expired', 'Close session expired. Run `/appbuilder close` again.')], components: [] }).catch(() => {});
        return true;
    }

    if (id === `abclose_pick_form_${userId}`) {
        const { AppForm } = require('../db');
        const form = await AppForm.findById(interaction.values[0]);
        if (!form) return interaction.update({ content: '❌ Form not found.', embeds: [], components: [] });

        await interaction.deferUpdate();

        // Remove the Apply button from the channel
        if (form.openChannelId && form.openMessageId) {
            try {
                const ch  = await client.channels.fetch(form.openChannelId).catch(() => null);
                const msg = ch ? await ch.messages.fetch(form.openMessageId).catch(() => null) : null;
                if (msg) await msg.edit({ components: [] });
            } catch (err) {
                console.error('[appbuilder close button remove]', err);
            }
        }

        await AppForm.findByIdAndUpdate(form._id, {
            open: false, openMessageId: null, openChannelId: null,
            closedById: userId, closedByTag: interaction.user.tag, closeAt: null
        });
        await refreshStatusBoard(client);
        pendingCloses.delete(userId);
        await interaction.editReply({ content: `🔒 **${form.name}** is now closed. The Apply button has been removed.`, embeds: [], components: [] });
        return true;
    }

    return false;
}

// ─── Send pick handler ────────────────────────────────────────────────────────

async function handleSendPick(interaction, client) {
    const id     = interaction.customId;
    const userId = interaction.user.id;

    if (!id.startsWith(`absend_pick_form_${userId}`)) return false;

    const { AppForm } = require('../db');
    const formId  = interaction.values[0];
    const form    = await AppForm.findById(formId);
    if (!form || !form.open) return interaction.update({ content: '❌ That form is not currently open.', embeds: [], components: [] });

    // Kick into open wizard at pick_channel step (skipping form pick)
    const session = {
        formId: String(form._id),
        formName: form.name,
        formDesc: form.description || '',
        redirectChannelId: form.redirectChannelId || null,
        redirectChannelName: form.redirectChannelName || null,
        closeAt: null,
        step: 'pick_server'
    };
    pendingOpens.set(userId, session);
    await interaction.deferUpdate();
    await sendOpenStep(interaction, session, client, true);
    return true;
}

// ─── DM message handler ───────────────────────────────────────────────────────

async function handleBuilderMessage(message, client) {
    if (message.author.bot) return false;
    if (message.guild) return false; // DMs only

    const userId  = message.author.id;
    const text    = message.content.trim();

    // ── Question builder session ──────────────────────────────────────────────
    const bSession = builderSessions.get(userId);
    if (bSession) {
        if (text.toLowerCase() === 'cancel') {
            // If mid-edit, put the original question back before cancelling the whole session
            if (bSession.editIndex !== null && bSession.editIndex !== undefined && bSession.currentQ?.text) {
                bSession.questions.splice(bSession.editIndex, 0, { ...bSession.currentQ });
                bSession.editIndex = null;
                bSession.currentQ = {};
                bSession.step = 'final_preview';
                await message.reply({ embeds: [builderEmbed('↩️ Edit cancelled', 'Your original question was kept. Here\'s your preview.')] });
                const dm = await message.author.createDM();
                await sendFinalPreview(dm, userId, bSession);
                return true;
            }
            builderSessions.delete(userId);
            await message.reply({ embeds: [builderEmbed('❌ Cancelled', 'No changes were saved.', 0xe74c3c)] });
            return true;
        }
        if (text.toLowerCase() === 'done' && bSession.step === 'awaiting_question') {
            if (!bSession.questions.length) {
                await message.reply({ embeds: [builderEmbed('⚠️ No questions yet', 'You need at least one question. Type it below.')] });
                return true;
            }
            bSession.step = 'final_preview';
            const dm = await message.author.createDM();
            await sendFinalPreview(dm, userId, bSession);
            return true;
        }
        if (bSession.step === 'awaiting_question') {
            if (text.length < 5) {
                await message.reply({ embeds: [builderEmbed('⚠️ Too short', 'Please type a full question.')] });
                return true;
            }
            bSession.currentQ = { text, type: 'text', choices: [], minWords: null, hint: null, required: true };
            bSession.step = 'awaiting_type';
            const dm = await message.author.createDM();
            await sendQuestionOptions(dm, userId, text);
            return true;
        }
        if (bSession.step === 'awaiting_choices') {
            const choices = text.split('|').map(c => c.trim()).filter(Boolean);
            if (choices.length < 2) {
                await message.reply({ embeds: [builderEmbed('⚠️ Need at least 2 choices', 'Separate them with `|` e.g. `Yes | No | Maybe`')] });
                return true;
            }
            bSession.currentQ.choices = choices.slice(0, 5);
            bSession.step = 'awaiting_hint_step';
            await message.reply({ embeds: [builderEmbed('✅ Choices saved', `Choices: **${bSession.currentQ.choices.join(' | ')}**`)] });
            const dm = await message.author.createDM();
            await sendHintStep(dm, userId, bSession);
            return true;
        }
        if (bSession.step === 'awaiting_minwords') {
            const n = parseInt(text, 10);
            if (isNaN(n) || n < 1 || n > 500) {
                await message.reply({ embeds: [builderEmbed('⚠️ Invalid number', 'Enter a number between 1 and 500.')] });
                return true;
            }
            bSession.currentQ.minWords = n;
            bSession.step = 'awaiting_hint_step';
            await message.reply({ embeds: [builderEmbed('✅ Min words set', `Minimum **${n} words** required.`)] });
            const dm = await message.author.createDM();
            await sendHintStep(dm, userId, bSession);
            return true;
        }
        if (bSession.step === 'awaiting_hint') {
            bSession.currentQ.hint = text.slice(0, 200);
            bSession.step = 'awaiting_required';
            await message.reply({ embeds: [builderEmbed('✅ Hint saved', `Hint: *${bSession.currentQ.hint}*`)] });
            const dm = await message.author.createDM();
            await sendRequiredStep(dm, userId, bSession);
            return true;
        }
        return false;
    }

    return false;
}

// ─── Slash command definition ─────────────────────────────────────────────────

module.exports = {
    builderSessions,
    pendingSetups,
    pendingOpens,
    pendingCloses,
    handleBuilderInteraction,
    handleBuilderMessage,
    refreshStatusBoard,
    parseQuestion,

    data: new SlashCommandBuilder()
        .setName('appbuilder')
        .setDescription('Manage application forms')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)

        // ── create
        .addSubcommand(sub => sub
            .setName('create')
            .setDescription('Start a new application form with questions built in DM')
            .addStringOption(o => o.setName('name').setDescription('Name for this form').setRequired(true).setMaxLength(80))
        )
        // ── edit
        .addSubcommand(sub => sub
            .setName('edit')
            .setDescription('Edit the questions on an existing form via DM')
            .addStringOption(o => o.setName('form_search').setDescription('Part of the form name').setRequired(true).setMaxLength(80))
        )
        // ── setup
        .addSubcommand(sub => sub
            .setName('setup')
            .setDescription('Configure log/ticket channels for a form')
            .addStringOption(o => o.setName('form_search').setDescription('Part of the form name').setRequired(true).setMaxLength(80))
        )
        // ── open
        .addSubcommand(sub => sub
            .setName('open')
            .setDescription('Post the Apply button for a form')
        )
        // ── close
        .addSubcommand(sub => sub
            .setName('close')
            .setDescription('Close an open form and remove its Apply button')
        )
        // ── list
        .addSubcommand(sub => sub
            .setName('list')
            .setDescription('List all application forms')
        )
        // ── delete
        .addSubcommand(sub => sub
            .setName('delete')
            .setDescription('Delete an application form')
            .addStringOption(o => o.setName('form_search').setDescription('Part of the form name').setRequired(true).setMaxLength(80))
        )
        // ── setclosedate
        .addSubcommand(sub => sub
            .setName('setclosedate')
            .setDescription('Set or clear the auto-close date on an open form')
            .addStringOption(o => o.setName('form_search').setDescription('Part of the form name').setRequired(true).setMaxLength(80))
            .addStringOption(o => o.setName('date').setDescription('Date & time in UTC: YYYY-MM-DD HH:MM (leave blank to clear)').setRequired(false).setMaxLength(20))
        )
        // ── statusboard
        .addSubcommand(sub => sub
            .setName('statusboard')
            .setDescription('Post or refresh the application status board in this channel')
        )
        // ── send
        .addSubcommand(sub => sub
            .setName('send')
            .setDescription('Re-send the Apply button for an already-open form')
        )
        // ── messages
        .addSubcommand(sub => sub
            .setName('messages')
            .setDescription('Add or edit the Accepted / Declined / Pending messages and links for a form')
            .addStringOption(o => o.setName('form_search').setDescription('Part of the form name').setRequired(true).setMaxLength(80))
        ),

    async execute(interaction, client) {
        const sub    = interaction.options.getSubcommand();
        const userId = interaction.user.id;
        const { AppForm, AppStatusBoard } = require('../db');

        // ── messages ──────────────────────────────────────────────────────────
        if (sub === 'messages') {
            const search = interaction.options.getString('form_search');
            const form   = await AppForm.findOne({ name: { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } });
            if (!form) return interaction.reply({ content: `❌ No form found matching **${search}**.`, flags: 64 });
            mpMainView._client = interaction.client;
            return interaction.reply({ ...mpMainView(form), flags: 64 });
        }

        // ── create ────────────────────────────────────────────────────────────
        if (sub === 'create') {
            const name = interaction.options.getString('name');
            const existing = await AppForm.findOne({ name: { $regex: new RegExp(`^${name}$`, 'i') } });
            if (existing) {
                return interaction.reply({ content: `❌ A form named **${name}** already exists. Use \`/appbuilder edit\` to edit it.`, flags: 64 });
            }
            const session = { formId: null, formName: name, questions: [], currentQ: {}, step: 'greeting' };
            builderSessions.set(userId, session);
            await interaction.reply({ content: '📬 Check your DMs — I\'ve sent you the builder!', flags: 64 });
            await sendGreeting(interaction.user, session);
            return;
        }

        // ── edit ──────────────────────────────────────────────────────────────
        if (sub === 'edit') {
            const search = interaction.options.getString('form_search');
            const form   = await AppForm.findOne({ name: { $regex: search, $options: 'i' } });
            if (!form) return interaction.reply({ content: `❌ No form found matching **${search}**.`, flags: 64 });
            const session = {
                formId: String(form._id),
                formName: form.name,
                questions: (form.questions || []).map(q => {
                    // Normalize legacy string questions to the new object shape
                    if (typeof q === 'string') {
                        const parsed = parseQuestion(q);
                        return { text: parsed.display, type: parsed.type, choices: parsed.choices || [], minWords: null, hint: null, required: true };
                    }
                    return { text: q.text || String(q), type: q.type || 'text', choices: q.choices || [], minWords: q.minWords || null, hint: q.hint || null, required: q.required !== false };
                }),
                currentQ: {},
                step: 'greeting'
            };
            builderSessions.set(userId, session);
            await interaction.reply({ content: '📬 Check your DMs — I\'ve sent you the editor!', flags: 64 });
            const dm = await interaction.user.createDM();
            const previewEmbed = fullPreviewEmbed(session);
            previewEmbed.setTitle(`✏️ Editing — ${form.name}`);
            previewEmbed.setDescription(
                (previewEmbed.data.description || '*No questions yet.*') +
                '\n\nThis is what\'s currently saved. The builder will let you add, edit, or remove questions.'
            );
            await dm.send({ embeds: [previewEmbed] });
            await sendGreeting(interaction.user, session);
            return;
        }

        // ── setup ─────────────────────────────────────────────────────────────
        if (sub === 'setup') {
            const search = interaction.options.getString('form_search');
            const form   = await AppForm.findOne({ name: { $regex: search, $options: 'i' } });
            if (!form) return interaction.reply({ content: `❌ No form found matching **${search}**.`, flags: 64 });
            const session = {
                step: 'log_server',
                formId: String(form._id),
                formName: form.name,
                name: form.name,
                questions: form.questions || [],
                department: form.department || '',
                description: form.description || '',
                gameLink: form.gameLink || ''
            };
            pendingSetups.set(userId, session);
            await interaction.reply({ content: '📬 Check your DMs — the setup wizard is running there!', flags: 64 });
            const dm = await interaction.user.createDM();
            await sendSetupStepDM(dm, userId, session, client);
            return;
        }

        // ── open ──────────────────────────────────────────────────────────────
        if (sub === 'open') {
            const session = { step: 'pick_form' };
            pendingOpens.set(userId, session);
            return sendOpenStep(interaction, session, client);
        }

        // ── close ─────────────────────────────────────────────────────────────
        if (sub === 'close') {
            const session = { step: 'pick_form' };
            pendingCloses.set(userId, session);
            return sendCloseStep(interaction, session, client);
        }

        // ── list ──────────────────────────────────────────────────────────────
        if (sub === 'list') {
            const forms = await AppForm.find().sort({ department: 1, name: 1 });
            if (!forms.length) return interaction.reply({ content: 'No application forms found.', flags: 64 });
            const lines = forms.map(f => {
                const status = f.open ? '🟢 Open' : '🔴 Closed';
                const dept   = f.department ? ` *(${f.department})*` : '';
                const qs     = f.questions ? `${f.questions.length} Q` : '—';
                return `• **${f.name}**${dept} — ${status} — ${qs}`;
            });
            const embed = new EmbedBuilder()
                .setTitle('📋 Application Forms')
                .setDescription(lines.join('\n'))
                .setColor(0x5865f2);
            return interaction.reply({ embeds: [embed], flags: 64 });
        }

        // ── delete ────────────────────────────────────────────────────────────
        if (sub === 'delete') {
            const search = interaction.options.getString('form_search');
            const form   = await AppForm.findOne({ name: { $regex: search, $options: 'i' } });
            if (!form) return interaction.reply({ content: `❌ No form found matching **${search}**.`, flags: 64 });

            // Confirm button
            await interaction.reply({
                content: `⚠️ Are you sure you want to delete **${form.name}**? This cannot be undone.`,
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`ab_confirmdelete_${form._id}_${userId}`).setLabel('🗑️ Yes, delete it').setStyle(ButtonStyle.Danger),
                    new ButtonBuilder().setCustomId(`ab_canceldelete_${userId}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary)
                )],
                flags: 64
            });
            return;
        }

        // ── setclosedate ──────────────────────────────────────────────────────
        if (sub === 'setclosedate') {
            const search  = interaction.options.getString('form_search');
            const dateStr = interaction.options.getString('date');
            const form    = await AppForm.findOne({ name: { $regex: search, $options: 'i' }, open: true });
            if (!form) return interaction.reply({ content: `❌ No **open** form found matching **${search}**.`, flags: 64 });

            if (!dateStr) {
                await AppForm.findByIdAndUpdate(form._id, { closeAt: null, closeWarningDmSent: false });
                return interaction.reply({ content: `✅ Auto-close date cleared for **${form.name}**.`, flags: 64 });
            }

            const date = new Date(dateStr.replace(' ', 'T') + (dateStr.includes('Z') ? '' : 'Z'));
            if (isNaN(date.getTime()) || date <= new Date()) {
                return interaction.reply({ content: '❌ Invalid date or date in the past. Use format: `YYYY-MM-DD HH:MM`', flags: 64 });
            }
            await AppForm.findByIdAndUpdate(form._id, { closeAt: date, closeWarningDmSent: false });
            return interaction.reply({
                content: `✅ **${form.name}** will auto-close <t:${Math.floor(date.getTime() / 1000)}:F>.`,
                flags: 64
            });
        }

        // ── statusboard ───────────────────────────────────────────────────────
        if (sub === 'statusboard') {
            const forms  = await AppForm.find().sort({ department: 1, name: 1 });
            const embed  = new EmbedBuilder()
                .setTitle('Kavia Applications')
                .setDescription(
                    'Here you can find all Kavià Café applications, along with their current status — whether they are open or closed.\n\n' +
                    'Start your journey with Kavià Café today!\n\n' +
                    '—\nIf you have any questions about your application or once you have submitted one, please open a support ticket in <#1370946382550011925> to get your results.\n\nWe look forward to our future applicants!'
                )
                .setColor(0x5865f2)
                .setThumbnail('https://cdn.discordapp.com/attachments/1420962537096351836/1428133141377187940/kaviacafe_single.png')
                
                .setFooter({ text: 'Last updated' })
                .setTimestamp();

            const components = [];
            const deptButtons = new Map();
            deptButtons.set('Barista', [
                new ButtonBuilder().setURL('https://www.roblox.com/games/88140934632053/Kavia-Cafe-Interview-Center').setLabel('Join Interview Center — Barista').setStyle(ButtonStyle.Link)
            ]);
            let applyIdx = 0;
            for (const f of forms) {
                const dept = f.department || 'General';
                if (!deptButtons.has(dept)) deptButtons.set(dept, []);
                let btn;
                if (f.open) {
                    if (f.gameLink) {
                        btn = styleApplyButton(new ButtonBuilder().setURL(f.gameLink).setLabel(`Apply — ${f.name}`).setStyle(ButtonStyle.Link), f, 0, { link: true });
                    } else {
                        btn = styleApplyButton(new ButtonBuilder().setCustomId(`app_apply_${f._id}`).setLabel(`Apply — ${f.name}`), f, applyIdx++);
                    }
                } else {
                    btn = styleApplyButton(new ButtonBuilder().setCustomId(`app_closed_${f._id}`).setLabel(`${f.name} — Closed`).setStyle(ButtonStyle.Secondary).setDisabled(true), f, 0, { link: true });
                }
                deptButtons.get(dept).push(btn);
            }
            let allButtons2 = [];
            for (const [, buttons] of deptButtons) allButtons2.push(...buttons);
            allButtons2 = [...allButtons2.slice(0, 24), myApplicationsButton()];
            for (let i = 0; i < allButtons2.length && components.length < 5; i += 5) {
                components.push(new ActionRowBuilder().addComponents(allButtons2.slice(i, i + 5)));
            }

            const banner = await buildBoardBanner(forms);
            if (banner) embed.setImage('attachment://applications.png');
            const msg = await interaction.reply({ embeds: [embed], components, files: banner ? [banner] : [], fetchReply: true });

            // Save to AppStatusBoard
            try {
                await AppStatusBoard.create({ channelId: interaction.channelId, messageId: msg.id, updatedAt: new Date() });
            } catch {}

            return;
        }

        // ── send ──────────────────────────────────────────────────────────────
        if (sub === 'send') {
            const forms = await AppForm.find({ open: true }).sort({ name: 1 });
            if (!forms.length) return interaction.reply({ content: '❌ No open forms to resend.', flags: 64 });
            return interaction.reply({
                content: 'Which open form do you want to resend the Apply button for?',
                components: [new ActionRowBuilder().addComponents(
                    new StringSelectMenuBuilder()
                        .setCustomId(`absend_pick_form_${userId}`)
                        .setPlaceholder('Select a form')
                        .addOptions(forms.map(f => ({ label: f.name.slice(0, 100), value: String(f._id) })).slice(0, 25))
                )],
                flags: 64
            });
        }
    }
};

// ─── Extra button handlers (delete confirm) needed in index.js ────────────────
// These are handled via handleBuilderInteraction → handleBuilderButtonInteraction
// The customIds are: ab_confirmdelete_<formId>_<userId> and ab_canceldelete_<userId>

// Add to handleBuilderButtonInteraction by checking prefix
// (These are appended to the ab_ handler at runtime — handled below)

const _origBuilderBtn = handleBuilderButtonInteraction;
// Patch in delete confirm/cancel
async function handleBuilderButtonInteractionPatched(interaction, client) {
    const id     = interaction.customId;
    const userId = interaction.user.id;

    if (id.startsWith('ab_confirmdelete_') && id.endsWith(`_${userId}`)) {
        const formId = id.replace('ab_confirmdelete_', '').replace(`_${userId}`, '');
        const { AppForm } = require('../db');
        await interaction.deferUpdate();
        await AppForm.findByIdAndDelete(formId);
        await interaction.editReply({ content: '🗑️ Form deleted.', components: [] });
        return true;
    }

    if (id === `ab_canceldelete_${userId}`) {
        await interaction.update({ content: 'Cancelled.', components: [] });
        return true;
    }

    return _origBuilderBtn(interaction, client);
}

// Override the exported handler
module.exports.handleBuilderInteraction = async function(interaction, client) {
    const id = interaction.customId;
    if (!id) return false;

    // ── Question jump dropdown ────────────────────────────────────────────────
    const userId = interaction.user.id;
    if (id === `ab_jumpq_${userId}`) {
        const session = builderSessions.get(userId);
        if (!session) {
            await interaction.update({ embeds: [builderEmbed('⚠️ Session Expired', 'Run the command again.')], components: [] }).catch(() => {});
            return true;
        }
        const index = parseInt(interaction.values[0], 10);
        const q = session.questions[index];
        if (!q) {
            await interaction.update({ embeds: [builderEmbed('⚠️ Not found', 'That question no longer exists.')], components: [] }).catch(() => {});
            return true;
        }
        // Pull it out temporarily — saved back at original index on ab_qconfirm_yes
        session.editIndex = index;
        session.currentQ  = { ...q };
        session.questions.splice(index, 1);
        session.step = 'awaiting_question';
        const keepRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`ab_keepq_${userId}`).setLabel('✅ Keep as-is').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`ab_cancelq_${userId}`).setLabel('↩️ Back to preview').setStyle(ButtonStyle.Secondary)
        );
        await interaction.update({
            embeds: [builderEmbed(`✏️ Editing Q${index + 1}`, `**Current text:**\n> ${q.text}\n\nType a new question below to replace it, or use the buttons.`)],
            components: [keepRow]
        });
        return true;
    }

    // ── Keep question text as-is, continue to type/options editing ───────────
    if (id === `ab_keepq_${userId}`) {
        const session = builderSessions.get(userId);
        if (!session) {
            await interaction.update({ embeds: [builderEmbed('⚠️ Session Expired', 'Run the command again.')], components: [] }).catch(() => {});
            return true;
        }
        // currentQ already has the original question text — just move to type selection
        session.step = 'awaiting_type';
        await interaction.update({ embeds: [builderEmbed('✅ Keeping text as-is', `> ${session.currentQ.text}\n\nNow let's update the question settings below.`)], components: [] });
        const dm = await interaction.user.createDM();
        await sendQuestionOptions(dm, userId, session.currentQ.text);
        return true;
    }

    // ── Cancel back to preview from jump-edit prompt ──────────────────────────
    if (id === `ab_cancelq_${userId}`) {
        const session = builderSessions.get(userId);
        if (!session) {
            await interaction.update({ embeds: [builderEmbed('⚠️ Session Expired', 'Run the command again.')], components: [] }).catch(() => {});
            return true;
        }
        // Restore question and return to preview
        if (session.editIndex !== undefined && session.editIndex !== null && session.currentQ?.text) {
            session.questions.splice(session.editIndex, 0, { ...session.currentQ });
        }
        session.currentQ = {};
        session.editIndex = null;
        session.step = 'final_preview';
        await interaction.update({ embeds: [builderEmbed('↩️ Cancelled', 'Back to your preview.')], components: [] });
        const dm = await interaction.user.createDM();
        await sendFinalPreview(dm, userId, session);
        return true;
    }

    if (id.startsWith('ab_')) return handleBuilderButtonInteractionPatched(interaction, client);
    if (id.startsWith('absetup_')) return handleSetupInteraction(interaction, client);
    if (id.startsWith('abopen_'))  return handleOpenInteraction(interaction, client);
    if (id.startsWith('abclose_')) return handleCloseInteraction(interaction, client);
    if (id.startsWith('absend_'))  return handleSendPick(interaction, client);
    return false;
};

// ─────────────────────────────────────────────────────────────────────────────
// APPLICATION RESULT MESSAGES — Accepted / Declined / Pending
// Each form can have its own message + link buttons per result type, set with
// /appbuilder messages. Results are posted in the applicant's open ticket
// (with an @mention); if they have no open ticket, they're DMed instead.
// Placeholders: {user} {username} {form} {reason} {staff}
// ─────────────────────────────────────────────────────────────────────────────
const RESULT_TYPES = {
    accepted: { title: '✅ Application Accepted', color: 0x57f287 },
    declined: { title: '❌ Application Declined', color: 0xe74c3c },
    pending:  { title: '📨 Application Received', color: 0xf1c40f },
};
const DEFAULT_RESULT_TEXT = {
    accepted: 'Congratulations {user}! 🎉 Your application for **{form}** has been **accepted**.\n\nA staff member will follow up with your next steps shortly.',
    declined: 'Hello {user}, unfortunately your application for **{form}** has been **declined** at this time.\n\n> **Reason:** {reason}\n\nYou may reapply **one more time**. Your next submission will be marked as a resubmission, so please take the feedback above into account.',
    pending:  'Thanks for applying, {user}! Your application for **{form}** has been received and is now **pending review**.\n\nYou\'ll be notified as soon as a decision has been made.',
};

function getResultTemplate(form, type) {
    const saved = form?.resultMessages?.[type] || {};
    return {
        // smartFixTemplate is safe to run again, and upgrades messages saved before newer fixes
        text:  saved.text && saved.text.trim() ? smartFixTemplate(saved.text, type).text : DEFAULT_RESULT_TEXT[type],
        links: Array.isArray(saved.links) ? saved.links : [],
        inviteGuilds: Array.isArray(saved.inviteGuilds) ? saved.inviteGuilds : [],
        custom: !!(saved.text && saved.text.trim()),
    };
}

// ── Server invites made fresh on Accept ──
// Single-use, 7-day invites for each picked server the applicant isn't already in.
const inviteChannelScore = c => /verif|welcome|rules|start/i.test(c.name) ? 2 : /general|chat|info/i.test(c.name) ? 1 : 0;
async function makeServerInvites(client, guildIds, userId, why) {
    const { PermissionFlagsBits, ChannelType } = require('discord.js');
    const out = [];
    for (const gid of guildIds || []) {
        try {
            const g = client.guilds.cache.get(gid) || await client.guilds.fetch(gid).catch(() => null);
            if (!g) continue;
            if (userId && await g.members.fetch(userId).catch(() => null)) continue; // already in it
            const me = g.members.me || await g.members.fetchMe().catch(() => null);
            const can = c => c && c.type === ChannelType.GuildText && me && c.permissionsFor(me)?.has(PermissionFlagsBits.CreateInstantInvite);
            const channels = [...(await g.channels.fetch().catch(() => g.channels.cache)).values()].filter(can)
                .sort((a, b) => (inviteChannelScore(b) - inviteChannelScore(a)) || a.rawPosition - b.rawPosition);
            const ch = [g.rulesChannel, g.systemChannel].find(can) || channels[0];
            if (!ch) { console.warn(`[invites] No channel I can make an invite in: ${g.name}`); continue; }
            const inv = await ch.createInvite({ maxAge: 7 * 24 * 3600, maxUses: 1, unique: true, reason: why }).catch(err => { console.warn(`[invites] ${g.name}: ${err.message}`); return null; });
            if (inv) out.push({ label: `Join ${g.name}`.slice(0, 80), url: inv.url, guildId: g.id });
        } catch (err) { console.warn('[invites]', gid, err.message); }
    }
    return out;
}
function serverNames(client, ids) {
    return (ids || []).map(id => client?.guilds.cache.get(id)?.name || 'Unknown server');
}

function renderResultText(text, vars) {
    return String(text)
        .replace(/\{user\}/gi,      vars.userId  ? `<@${vars.userId}>`  : 'there')
        .replace(/\{username\}/gi,  vars.username || 'there')
        .replace(/\{form\}/gi,      vars.form     || 'this application')
        .replace(/\{reason\}/gi,    vars.reason   || 'No reason given.')
        .replace(/\{groupname\}/gi, vars.groupName || 'your group')
        .replace(/\{staffname\}/gi, vars.staffName || vars.staffTag || 'Kavià Café Staff')
        .replace(/\{staffrank\}/gi, vars.staffRank || 'Staff Team')
        .replace(/\{staff\}/gi,     vars.staffId  ? `<@${vars.staffId}>` : 'a staff member');
}

// Reviewer's display name + rank (their highest "hoisted" role, i.e. the rank shown in the member list)
function staffVars(interaction) {
    const m = interaction.member;
    const roles = m?.roles?.cache ? [...m.roles.cache.values()].filter(r => r.id !== m.guild?.id) : [];
    const rank = (roles.filter(r => r.hoist).sort((a, b) => b.position - a.position)[0]
               || roles.sort((a, b) => b.position - a.position)[0])?.name;
    return {
        staffId:   interaction.user.id,
        staffTag:  interaction.user.tag,
        staffName: m?.displayName || interaction.user.globalName || interaction.user.username,
        staffRank: rank || null,
    };
}

// Finds the applicant's group name from their answers (the question that asks for a group/community/clan name)
function getGroupName(form, answers) {
    const qs = (form?.questions || []).map(q => (typeof q === 'string' ? q : (q?.text || '')).replace(/^\[[^\]]*\]\s*/, ''));
    const i = qs.findIndex(q => /\b(group|community|clan|server|organi[sz]ation)('?s)?\b[^?]*\bname\b|\bname\b[^?]*\b(of )?(your|the)\s+(group|community|clan|organi[sz]ation)\b/i.test(q));
    const a = i >= 0 ? String(answers?.[i] || '').trim().split('\n')[0].trim() : '';
    return a ? a.slice(0, 100) : null;
}

// The opposite of smartFixTemplate: shows a saved message in plain words for editing,
// so staff never see {placeholders}. smartFixTemplate turns it back when they save.
function friendlyTemplate(text) {
    return String(text || '')
        .replace(/\{user\}/gi, '@user')
        .replace(/\{username\}/gi, '@user')
        .replace(/\{reason\}/gi, '[reason]')
        .replace(/\{form\}/gi, '[application name]')
        .replace(/\{groupname\}/gi, '[group name]')
        .replace(/\{staffname\}/gi, '[your name]')
        .replace(/\{staffrank\}/gi, '[your rank]')
        .replace(/\{staff\}/gi, '@staff');
}

// :emoji_name: → the real server emoji (bots must send custom emojis as <:name:id>)
function resolveCustomEmojis(text, client) {
    if (!client?.emojis?.cache) return text;
    return String(text).replace(/(?<![<\w]|<a):([A-Za-z0-9_]{2,32}):(?!\d)/g, (whole, name) => {
        const cache = client.emojis.cache;
        const e = cache.find(x => x.name === name) || cache.find(x => x.name?.toLowerCase() === name.toLowerCase());
        return e ? e.toString() : whole;
    });
}

// Turns a message written the "normal" way into one the bot understands, so staff
// don't need to know the {placeholders}. Returns { text, changes: [plain-English notes] }.
function smartFixTemplate(input, type) {
    let text = String(input || '').replace(/\r\n/g, '\n');
    const changes = [];
    const note = c => { if (!changes.includes(c)) changes.push(c); };

    // Applicant mention: @user, @applicant, [user], <user>, (user), [name of applicant] …
    const userRx = /@\s?\/?\s?(?:user|applicant|username|name|member|them)\b|[\[<(](?:user|applicant|username|applicant'?s? name|name of (?:the )?applicant|their name|ping|@user)[\]>)]/gi;
    if (userRx.test(text)) { text = text.replace(userRx, '{user}'); note('`@user` → pings the applicant'); }
    // Reviewer mention: @staff, @/staff, @reviewer, @me
    const staffRx = /@\s?\/?\s?(?:staff|reviewer|staffmember|me)\b/gi;
    if (staffRx.test(text)) { text = text.replace(staffRx, '{staff}'); note('`@staff` → the staff member who reviewed it'); }

    // Reason line: "Reason: insert reason…", "| Reason: [reason]", "Reason: xxx"
    let reasonFixed = false;
    text = text.split('\n').map(line => {
        const m = line.match(/^\s*[|>]?\s*\**\s*reason\s*\**\s*[:\-–]\s*\**\s*(.*)$/i);
        if (m && !/\{reason\}/i.test(line) && (m[1].trim() === '' || /\breason\b|\b(insert|input|enter|add|fill|put|type|write|place|paste|state|give|provide|explain)\b|\bhere\b|^\[.*\]$|^<.*>$|^\(.*\)$|^\{.*\}$|^x+$|^\.{2,}$|^…$|^_+$|^-+$|^\?+$|failure|^why\b|^(n\/?a|tbd|tba|todo|blank|none)$/i.test(m[1].trim()))) {
            reasonFixed = true; return '> **Reason:** {reason}';
        }
        return line;
    }).join('\n');
    // A line that is just "Reason" (maybe quoted/bold, maybe with an emoji), e.g. "> Reason 📁"
    text = text.split('\n').map(line => {
        const m = line.match(/^(\s*(?:[|>]\s*)?)(\**_*)\s*reason\s*(\**_*)\s*([\p{Extended_Pictographic}\uFE0F\u200D\s]*)$/iu);
        if (!m || type !== 'declined' || /\{reason\}/i.test(line)) return line;
        reasonFixed = true;
        const quote = /[|>]/.test(m[1]) ? '> ' : '';
        const emoji = m[4].trim();
        return `${quote}${emoji ? emoji + ' ' : ''}{reason}`;
    }).join('\n');
    const reasonRx = /\[(?:insert )?reason[^\]]*\]|<(?:insert )?reason[^>]*>|\((?:insert )?reason(?: here)?\)|insert reason(?: (?:for|of) (?:failure|declin\w*|denial))?(?: here)?/gi;
    if (reasonRx.test(text)) { text = text.replace(reasonRx, '{reason}'); reasonFixed = true; }
    if (reasonFixed) note('the reason spot → filled with the reason you type when declining');

    // "| quote" lines → Discord quote bar
    if (/^\s*\|\s?/m.test(text)) { text = text.replace(/^\s*\|\s?/gm, '> '); note('`|` lines → quote bar'); }

    // Signature after "Regards," / "Sincerely," etc: "user"/"name" → reviewer name, "rank" → reviewer rank
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
        if (!/^\s*\**\s*(kind |best |warm )?(regards|sincerely|best|thanks|thank you|cheers|signed|from)\b.*,?\s*\**\s*$/i.test(lines[i])) continue;
        for (let j = i + 1; j < Math.min(lines.length, i + 5); j++) {
            const w = lines[j].trim().replace(/^[\[<(]|[\]>)]$/g, '').replace(/\*/g, '').trim().toLowerCase();
            if (/^(user|name|your name|staff|staff name|username|@user|\{user\}|reviewer|signature)$/.test(w)) { lines[j] = '{staffname}'; note('signature name → the reviewer\'s name'); }
            else if (/^(rank|your rank|role|your role|position|title|staff rank)$/.test(w)) { lines[j] = '{staffrank}'; note('signature rank → the reviewer\'s rank'); }
        }
    }
    text = lines.join('\n');

    // Group name: [group name], [*group name PUT IN THE GROUP NAME HERE*], <group name>, @group
    const groupRx = /\[[^\]\n]*?\b(?:group|community|clan)('?s)?\s+name\b[^\]\n]*\]|<[^>\n]*?\b(?:group|community|clan)('?s)?\s+name\b[^>\n]*>|@group(?:name)?\b/gi;
    if (groupRx.test(text)) { text = text.replace(groupRx, '{groupname}'); note('`[group name]` → the group name from their application'); }

    // Application name
    const formRx = /\[(?:application|form|app)(?: name)?\]|<(?:application|form|app)(?: name)?>|\((?:application|form) name\)/gi;
    if (formRx.test(text)) { text = text.replace(formRx, '{form}'); note('`[application name]` → the form\'s name'); }

    // Declined messages must always show the reason somewhere
    if (type === 'declined' && !/\{reason\}/i.test(text) && text.trim()) {
        text = text.trimEnd() + '\n\n> **Reason:** {reason}';
        note('added a **Reason** line at the end (declines always show the reason)');
    }
    // Collapse 3+ blank lines into one blank line
    if (/\n{4,}/.test(text)) text = text.replace(/\n{4,}/g, '\n\n\n');
    return { text, changes };
}

// "Label | URL" per line (a bare URL also works). Returns { links, errors }.
function parseResultLinks(raw) {
    const links = [], errors = [];
    for (const line of String(raw || '').split('\n').map(l => l.trim()).filter(Boolean)) {
        let label, url;
        const bar = line.lastIndexOf('|');
        if (bar !== -1) { label = line.slice(0, bar).trim(); url = line.slice(bar + 1).trim(); }
        else url = line;
        if (/^discord\.gg\//i.test(url) || /^www\./i.test(url)) url = 'https://' + url;
        let parsed;
        try { parsed = new URL(url); } catch { errors.push(`\`${line.slice(0, 60)}\` — not a valid link`); continue; }
        if (!/^https?:$/.test(parsed.protocol)) { errors.push(`\`${line.slice(0, 60)}\` — must start with https://`); continue; }
        let auto = false;
        if (!label) { auto = true; label = /discord\.(gg|com\/invite)/i.test(parsed.href) ? 'Join Server' : parsed.hostname.replace(/^www\./, ''); }
        if (links.length >= 10) { errors.push('Only the first 10 links are kept.'); break; }
        links.push(auto ? { label: label.slice(0, 80), url: parsed.href, auto } : { label: label.slice(0, 80), url: parsed.href });
    }
    return { links, errors };
}
const resultLinksToText = links => (links || []).map(l => `${l.label} | ${l.url}`).join('\n');

// Picks an icon for a link button: the emoji the staff member put at the start of the
// name, otherwise one based on the site (Discord, Roblox, docs…).
// ── Apply-button look: colour + emoji per form ───────────────────────────────
// Discord buttons only come in blurple, green, red and grey (grey = closed), so
// open Apply buttons alternate blurple → green so neighbours never match (no red —
// it looks like "closed"), and each one gets an emoji that fits the form's name.
const APPLY_STYLES = [ButtonStyle.Primary, ButtonStyle.Success];
const APPLY_EMOJIS = [
    [/alliance|partner/i, '🤝'],
    [/beta|test/i, '🧪'],
    [/tik\s*tok|media|content|video|photo|graphic|design/i, '🎬'],
    [/public\s*relation|\bpr\b/i, '📣'],
    [/vice\s*pres|\bvp\b|president/i, '🎖️'],
    [/\bshr\b|senior\s*high/i, '💎'],
    [/high\s*rank|\bhr\b/i, '👑'],
    [/\bmr\b|mr\+|middle\s*rank/i, '⭐'],
    [/\blr\b|low\s*rank/i, '🌱'],
    [/mod|security|staff\s*team/i, '🛡️'],
    [/host|event/i, '🎤'],
    [/dev|build|script/i, '💻'],
    [/barista|cafe|café|kitchen|chef/i, '☕'],
    [/train/i, '🎓'],
    [/support|help/i, '💬'],
];
function applyButtonLook(form, index = 0) {
    const name = String(form?.name || '');
    const startsWithEmoji = /^\p{Extended_Pictographic}/u.test(name.trim());
    const hit = APPLY_EMOJIS.find(([re]) => re.test(name));
    return {
        style: APPLY_STYLES[index % APPLY_STYLES.length],
        emoji: startsWithEmoji ? null : (hit ? hit[1] : '📝'),
    };
}
// "Check My Applications" — on the board and in the applicant's "submitted" DM
function myApplicationsButton() {
    return new ButtonBuilder().setCustomId('app_mystatus').setLabel('My Applications').setEmoji('📋').setStyle(ButtonStyle.Secondary);
}

function styleApplyButton(btn, form, index, { link = false } = {}) {
    const look = applyButtonLook(form, index);
    if (!link) btn.setStyle(look.style);
    if (look.emoji) btn.setEmoji(look.emoji);
    return btn;
}

function linkButtonLook(link) {
    const m = String(link.label).match(/^\s*(<a?:\w{2,32}:\d{15,25}>|(?:\p{Extended_Pictographic}|\p{Regional_Indicator})(?:️|‍(?:\p{Extended_Pictographic})|\p{Emoji_Modifier})*)\s*(.*)$/u);
    if (m && m[2].trim()) return { emoji: m[1], label: m[2].trim() };
    const u = String(link.url).toLowerCase();
    const emoji = /discord\.(gg|com\/invite)/.test(u) ? '💬'
        : /roblox\.com/.test(u) ? '🎮'
        : /docs\.google|forms\.gle|notion\.|\.pdf\b/.test(u) ? '📄'
        : /youtube\.com|youtu\.be/.test(u) ? '▶️'
        : /trello\.com/.test(u) ? '📋'
        : '🔗';
    return { emoji, label: String(link.label).trim() };
}

// "[Main Server]" in the message → a clickable link when a link button has that name
function linkifyBracketNames(text, links) {
    if (!links?.length) return text;
    const norm = s => String(s).replace(/<a?:\w+:\d+>|[\p{Extended_Pictographic}️‍*_~`]/gu, '').replace(/^join\s+/i, '').trim().toLowerCase();
    const byName = new Map(links.map(l => [norm(l.label), l.url]));
    return String(text).replace(/\[([^\[\]\n]{1,80})\](?!\()/g, (whole, name) => {
        const url = byName.get(norm(name));
        return url ? `[${name.replace(/^\*+|\*+$/g, '')}](${url})` : whole;
    });
}

function buildResultPayload(type, text, links, vars) {
    const meta = RESULT_TYPES[type];
    const body = linkifyBracketNames(resolveCustomEmojis(renderResultText(text, vars), vars.client), links);
    const embed = new EmbedBuilder()
        .setTitle(`${meta.title} — ${vars.form}`.slice(0, 256))
        .setColor(meta.color)
        .setDescription(body.slice(0, 4096))
        .setTimestamp();
    if (vars.staffTag && type !== 'pending') embed.setFooter({ text: `Reviewed by ${vars.staffTag} • Kavià Café` });
    else embed.setFooter({ text: 'Kavià Café' });
    const rows = [];
    for (let i = 0; i < (links || []).length && rows.length < 2; i += 5) {
        rows.push(new ActionRowBuilder().addComponents(links.slice(i, i + 5).map(l => {
            const look = linkButtonLook(l);
            const b = new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(look.label.slice(0, 80)).setURL(l.url);
            try { b.setEmoji(look.emoji); } catch {}
            return b;
        })));
    }
    return { embeds: [embed], components: rows };
}

// Find the applicant's open ticket channel (prefers the form's ticket server, newest first)
// Only the ticket LINKED to this application (the applicant or staff picked it) —
// never "whatever ticket they have open", so 2-3 apps don't all land in one ticket.
async function findApplicantTicketChannel(client, userId, form, sub = null) {
    try {
        if (!sub?.ticketChannelId) return null;
        const { Ticket } = require('../db');
        const t = await Ticket.findOne({ channelId: sub.ticketChannelId, status: { $in: ['open', 'claimed'] } });
        if (!t) return null;
        const ch = await client.channels.fetch(t.channelId).catch(() => null);
        if (ch?.isTextBased()) return ch;
    } catch (err) { console.error('[appResult] ticket lookup failed:', err.message); }
    return null;
}

// Posts in their ticket (pinging them) or falls back to DM.
// Returns { where: 'ticket'|'dm'|'none', channelId? }
async function deliverAppResult(client, { type, form, userId, text, links, vars, dmFallback = true, sub = null }) {
    const inviteGuilds = getResultTemplate(form, type).inviteGuilds;
    if (inviteGuilds.length) {
        const invites = await makeServerInvites(client, inviteGuilds, userId, `Accepted application: ${form?.name || 'application'}`);
        links = [...(links || []), ...invites].slice(0, 10);
    }
    const payload = buildResultPayload(type, text, links, { ...vars, client });
    const ticket = await findApplicantTicketChannel(client, userId, form, sub);
    if (ticket) {
        const sent = await ticket.send({ content: `<@${userId}>`, allowedMentions: { users: [userId] }, ...payload }).catch(err => { console.error('[appResult] ticket send failed:', err.message); return null; });
        if (sent) return { where: 'ticket', channelId: ticket.id };
    }
    if (!dmFallback) return { where: 'none' };
    const user = await client.users.fetch(userId).catch(() => null);
    const dm = user ? await user.send(payload).catch(() => null) : null;
    return { where: dm ? 'dm' : 'none' };
}

const describeDelivery = r => r.where === 'ticket' ? `Posted in their ticket <#${r.channelId}>.`
    : r.where === 'dm' ? 'No ticket is linked to this application, so it was sent to their **DMs**.'
    : '⚠️ No ticket is linked to this application and their DMs are closed, so the message **could not be delivered**.';

// Modal shown by /appbuilder messages
function buildResultTemplateModal(form, type) {
    const tpl = getResultTemplate(form, type);
    const label = { accepted: 'Accepted', declined: 'Declined', pending: 'Pending' }[type];
    return new ModalBuilder()
        .setCustomId(`abmsg_${form._id}_${type}`)
        .setTitle(`${label} message — ${form.name}`.slice(0, 45))
        .addComponents(
            new ActionRowBuilder().addComponents(new TextInputBuilder()
                .setCustomId('text').setLabel('Message (clear it to reset to default)')
                .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(4000)
                .setPlaceholder('Just write it normally! Type @user where their name goes' + (type === 'declined' ? ' and "Reason:" where the reason goes.' : '.'))
                .setValue(friendlyTemplate(tpl.text).slice(0, 4000))),
            new ActionRowBuilder().addComponents(new TextInputBuilder()
                .setCustomId('links').setLabel('Links (one per line — names are automatic)')
                .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(2000)
                .setPlaceholder('https://discord.gg/abc123\nOptional custom name: Staff Server | https://discord.gg/abc123')
                .setValue(resultLinksToText(tpl.links).slice(0, 2000))),
        );
}

// Modal shown when staff press Pass / Decline (pre-filled, editable per applicant)
function buildReviewModal(customId, title, form, type, { withReason = false } = {}) {
    const tpl = getResultTemplate(form, type);
    const rows = [];
    if (withReason) rows.push(new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('reason').setLabel('Reason for declining')
        .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000)
        .setPlaceholder('Be clear and constructive — this is shown to the applicant as {reason}.')));
    rows.push(
        new ActionRowBuilder().addComponents(new TextInputBuilder()
            .setCustomId('text').setLabel('Message to applicant (edit for this one only)')
            .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000)
            .setValue(friendlyTemplate(tpl.text).slice(0, 4000))),
        new ActionRowBuilder().addComponents(new TextInputBuilder()
            .setCustomId('links').setLabel('Links (optional, one per line)')
            .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(2000)
            .setPlaceholder('Main Server | https://discord.gg/abc123')
            .setValue(resultLinksToText(tpl.links).slice(0, 2000))),
    );
    return new ModalBuilder().setCustomId(customId).setTitle(title.slice(0, 45)).addComponents(...rows);
}

// Saves the /appbuilder messages modal
async function handleResultTemplateModal(interaction) {
    const { AppForm } = require('../db');
    const [, formId, type] = interaction.customId.split('_');
    if (!RESULT_TYPES[type]) return interaction.reply({ content: '❌ Unknown message type.', flags: 64 });
    const form = await AppForm.findById(formId).catch(() => null);
    if (!form) return interaction.reply({ content: '❌ That form no longer exists.', flags: 64 });

    const raw = interaction.fields.getTextInputValue('text').trim();
    const { text, changes } = raw ? smartFixTemplate(raw, type) : { text: '', changes: [] };
    const { links, errors } = parseResultLinks(interaction.fields.getTextInputValue('links'));
    await interaction.deferReply({ flags: 64 });
    await improveLinkLabels(interaction.client, links);
    const reset = !text || text === DEFAULT_RESULT_TEXT[type];
    await AppForm.updateOne({ _id: formId }, { $set: { [`resultMessages.${type}.text`]: reset ? '' : text, [`resultMessages.${type}.links`]: links } });

    const vars = { userId: interaction.user.id, username: interaction.user.username, form: form.name, reason: 'Your answers were too short.', groupName: 'Example Group', ...staffVars(interaction), client: interaction.client };
    if (!vars.staffRank) vars.staffRank = 'Your Rank';
    const preview = buildResultPayload(type, reset ? DEFAULT_RESULT_TEXT[type] : text, links, vars);
    return interaction.editReply({
        content: `✅ **${RESULT_TYPES[type].title.slice(2)}** message saved for **${form.name}**${reset ? ' (using the default text)' : ''}.` +
            (changes.length ? `\n🪄 I tidied it up for you: ${changes.join(', ')}.` : '') +
            (errors.length ? `\n⚠️ Some links were skipped:\n${errors.join('\n')}` : '') +
            '\n\n**Preview** (this is what the applicant will see in their ticket — you show up as the applicant here):',
        ...preview,
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// Right-click a message → Apps → "Use as App Message"
// Staff write the message normally in Discord (links and all), then save it as a
// form's Accepted / Declined / Pending message without any copy-pasting.
// ─────────────────────────────────────────────────────────────────────────────
const { ContextMenuCommandBuilder, ApplicationCommandType } = require('discord.js');
const appMessageContextCommand = new ContextMenuCommandBuilder()
    .setName('Use as App Message')
    .setType(ApplicationCommandType.Message)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);

const ctxSessions = new Map(); // userId -> { text, links, formId, formName, type }

// Better button names for bare links (server invites get the server's real name)
async function improveLinkLabels(client, links) {
    for (const l of links) {
        if (!l.auto) continue;
        try {
            const u = new URL(l.url);
            if (/discord\.(gg|com\/invite)/i.test(l.url)) {
                const inv = await client.fetchInvite(l.url).catch(() => null);
                l.label = inv?.guild?.name ? `Join ${inv.guild.name}`.slice(0, 80) : 'Join Server';
            } else if (/roblox\.com$/i.test(u.hostname.replace(/^www\./, '')) && /\/(communities|groups)\//i.test(u.pathname)) l.label = 'Roblox Group';
            else if (/roblox\.com$/i.test(u.hostname.replace(/^www\./, '')) && /\/games\//i.test(u.pathname)) l.label = 'Play on Roblox';
            else if (/docs\.google\.com|forms\.gle/i.test(u.hostname)) l.label = /forms/i.test(l.url) ? 'Open Form' : 'Open Document';
            else if (/youtube\.com|youtu\.be/i.test(u.hostname)) l.label = 'Watch Video';
        } catch {}
        delete l.auto;
    }
    for (const l of links) delete l.auto;
    return links;
}

// Pulls links that sit on their own line out of a message and turns them into buttons.
// Supports: "https://…", "Label: https://…", "Label | https://…", "Label - https://…", "[Label](https://…)"
function splitMessageLinks(raw) {
    const keep = [], linkLines = [];
    for (const line of String(raw || '').split('\n')) {
        const s = line.trim().replace(/^[-•*>]\s*/, '');
        const md = s.match(/^\[([^\]]{1,80})\]\(<?(\S+?)>?\)$/);
        const lab = s.match(/^(.{1,80}?)\s*(?:\||:|-|–|—)\s*<?((?:https?:\/\/|discord\.gg\/)\S+?)>?$/i);
        const bare = s.match(/^<?((?:https?:\/\/|discord\.gg\/)\S+?)>?$/i);
        if (md) linkLines.push(`${md[1]} | ${md[2]}`);
        else if (lab && !/https?:$/i.test(lab[1])) linkLines.push(`${lab[1].replace(/\*+/g, '').trim()} | ${lab[2]}`);
        else if (bare) linkLines.push(bare[1]);
        else keep.push(line);
    }
    const { links, errors } = parseResultLinks(linkLines.join('\n'));
    return { text: keep.join('\n').replace(/\n{3,}$/,'').trim(), links, errors };
}

function ctxView(session, forms, interaction) {
    const typeLabel = { accepted: '✅ Accepted', declined: '❌ Declined', pending: '📨 Pending' };
    const ready = session.formId && session.type;
    const rows = [
        new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
            .setCustomId(`abctx_form_${interaction.user.id}`).setPlaceholder('1️⃣ Which application form?')
            .addOptions(forms.slice(0, 25).map(f => ({ label: f.name.slice(0, 100), value: String(f._id), default: String(f._id) === session.formId })))),
        new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
            .setCustomId(`abctx_type_${interaction.user.id}`).setPlaceholder('2️⃣ Which message is this?')
            .addOptions(Object.entries(typeLabel).map(([v, label]) => ({ label, value: v, default: v === session.type })))),
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`abctx_save_${interaction.user.id}`).setLabel('💾 Save').setStyle(ButtonStyle.Success).setDisabled(!ready),
            new ButtonBuilder().setCustomId(`abctx_cancel_${interaction.user.id}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary)),
    ];
    const fixed = smartFixTemplate(session.text, session.type || 'accepted');
    const vars = { userId: interaction.user.id, username: interaction.user.username, form: session.formName || 'Your Application', reason: 'Your answers were too short.', groupName: 'Example Group', ...staffVars(interaction), client: interaction.client };
    if (!vars.staffRank) vars.staffRank = 'Your Rank';
    const preview = buildResultPayload(session.type || 'accepted', fixed.text, session.links, vars);
    return {
        content: `📝 **Save this as an application message** — pick the form and which message it is, then press **Save**.\n` +
            (session.links.length ? `🔗 Found **${session.links.length}** link${session.links.length > 1 ? 's' : ''} — they'll show as buttons.\n` : '') +
            (fixed.changes.length ? `🪄 ${fixed.changes.join(', ')}.\n` : '') +
            (session.errors?.length ? `⚠️ Skipped: ${session.errors.join(', ')}\n` : '') +
            `\n**Preview:**`,
        embeds: preview.embeds,
        components: [...preview.components, ...rows].slice(0, 5),
    };
}

async function handleUseAsAppMessage(interaction) {
    const { AppForm } = require('../db');
    const msg = interaction.targetMessage;
    const raw = (msg.content || msg.embeds?.[0]?.description || '').trim();
    if (!raw) return interaction.reply({ content: '❌ That message has no text I can use.', flags: 64 });
    const forms = await AppForm.find().sort({ createdAt: -1 }).limit(25);
    if (!forms.length) return interaction.reply({ content: '❌ There are no application forms yet. Create one with `/appbuilder create` first.', flags: 64 });
    const { text, links, errors } = splitMessageLinks(raw);
    await interaction.deferReply({ flags: 64 });
    await improveLinkLabels(interaction.client, links);
    const session = { text, links, errors, formId: null, formName: null, type: null, forms: forms.map(f => ({ _id: String(f._id), name: f.name })) };
    ctxSessions.set(interaction.user.id, session);
    setTimeout(() => { if (ctxSessions.get(interaction.user.id) === session) ctxSessions.delete(interaction.user.id); }, 15 * 60 * 1000).unref?.();
    return interaction.editReply(ctxView(session, session.forms, interaction));
}

async function handleCtxComponent(interaction) {
    const [, action, ownerId] = interaction.customId.split('_');
    if (interaction.user.id !== ownerId) return interaction.reply({ content: '❌ This isn\'t your menu.', flags: 64 });
    const session = ctxSessions.get(ownerId);
    if (!session) return interaction.update({ content: '⌛ This expired. Right-click the message → Apps → **Use as App Message** again.', embeds: [], components: [] });
    if (action === 'cancel') { ctxSessions.delete(ownerId); return interaction.update({ content: '👍 Cancelled. Nothing was saved.', embeds: [], components: [] }); }
    if (action === 'form') { session.formId = interaction.values[0]; session.formName = session.forms.find(f => f._id === session.formId)?.name; }
    if (action === 'type') session.type = interaction.values[0];
    if (action === 'save') {
        const { AppForm } = require('../db');
        const form = await AppForm.findById(session.formId).catch(() => null);
        if (!form) return interaction.update({ content: '❌ That form no longer exists.', embeds: [], components: [] });
        const { text } = smartFixTemplate(session.text, session.type);
        await AppForm.updateOne({ _id: session.formId }, { $set: { [`resultMessages.${session.type}.text`]: text, [`resultMessages.${session.type}.links`]: session.links } });
        ctxSessions.delete(ownerId);
        const view = ctxView(session, session.forms, interaction);
        return interaction.update({
            content: `✅ Saved as the **${RESULT_TYPES[session.type].title.slice(2)}** message for **${form.name}**. Staff will see it pre-filled when they ${session.type === 'pending' ? 'get new applications' : session.type === 'accepted' ? 'press ✅ Pass' : 'press ❌ Decline'}.\n\n**Preview:**`,
            embeds: view.embeds, components: view.components.slice(0, view.components.length - 3),
        });
    }
    return interaction.update(ctxView(session, session.forms, interaction));
}

// ─────────────────────────────────────────────────────────────────────────────
// /appbuilder messages — one panel per form to Add/Edit the Accepted, Declined
// and Pending messages and their link buttons (added one at a time).
// Everything needed is in the button IDs, so the panel keeps working after restarts.
// IDs: abmp_<action>_<formId>[_<type>[_<index>]]
// ─────────────────────────────────────────────────────────────────────────────
const MP_TYPES = [
    { key: 'accepted', emoji: '✅', name: 'Accepted', when: 'when staff press ✅ Pass' },
    { key: 'declined', emoji: '❌', name: 'Declined', when: 'when staff press ❌ Decline' },
    { key: 'pending',  emoji: '📨', name: 'Pending',  when: 'automatically when someone submits' },
];
const mpType = k => MP_TYPES.find(t => t.key === k);

function mpMainView(form, note) {
    const embed = new EmbedBuilder()
        .setTitle(`📨 Result messages — ${form.name}`.slice(0, 256))
        .setColor(0x9B59B6)
        .setDescription(
            'These are posted in the applicant\'s **ticket** (or their DMs if they have no ticket).\n' +
            'Just **write normally**: type `@user` where their name goes and `Reason:` where the decline reason goes. ' +
            'Under "Regards," you can write `user` and `rank` and the reviewer\'s name and rank are filled in.');
    for (const t of MP_TYPES) {
        const saved = form.resultMessages?.[t.key] || {};
        const custom = !!(saved.text && saved.text.trim());
        const links = Array.isArray(saved.links) ? saved.links : [];
        const plain = friendlyTemplate(saved.text || '').replace(/\n+/g, ' ');
        const snippet = custom ? plain.slice(0, 160) + (plain.length > 160 ? '…' : '') : '*Using the default message*';
        embed.addFields({
            name: `${t.emoji} ${t.name} — ${custom ? '✏️ Custom' : 'Default'}`,
            value: `${snippet}\n🔗 ${links.length ? links.map(l => `[${l.label}](${l.url})`).join(' • ').slice(0, 700) : 'No links'}\n-# Sent ${t.when}`.slice(0, 1024),
        });
    }
    const inv = form.resultMessages?.accepted?.inviteGuilds || [];
    embed.addFields({ name: '🏠 Server invites — sent with Accepted',
        value: (inv.length ? serverNames(mpMainView._client, inv).map(n => `• ${n}`).join('\n') : '*None picked*') +
            '\n-# The bot makes a fresh one-time invite for each server (good for 7 days) and skips servers they\'re already in.' });
    embed.setFooter({ text: 'Run /appbuilder messages again anytime to change these.' });
    const id = String(form._id);
    const guilds = [...(mpMainView._client?.guilds.cache.values() || [])].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 25);
    const has = k => !!form.resultMessages?.[k]?.text?.trim();
    return {
        content: note || '',
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(MP_TYPES.map(t => new ButtonBuilder()
                .setCustomId(`abmp_msg_${id}_${t.key}`)
                .setLabel(`${has(t.key) ? '✏️ Edit' : '➕ Add'} ${t.name}`)
                .setStyle(has(t.key) ? ButtonStyle.Primary : ButtonStyle.Success))),
            new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
                .setCustomId(`abmp_links_${id}`).setPlaceholder('🔗 Add or edit link buttons for…')
                .addOptions(MP_TYPES.map(t => ({ label: `${t.name} message links`, value: t.key, emoji: '🔗',
                    description: `${(form.resultMessages?.[t.key]?.links || []).length} link(s)` })))),
            new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
                .setCustomId(`abmp_preview_${id}`).setPlaceholder('👁️ Preview what the applicant sees…')
                .addOptions(MP_TYPES.map(t => ({ label: `Preview ${t.name}`, value: t.key, emoji: t.emoji })))),
            ...(guilds.length ? [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
                .setCustomId(`abmp_servers_${id}`).setPlaceholder('🏠 Pick servers to invite them to when Accepted…')
                .setMinValues(0).setMaxValues(guilds.length)
                .addOptions(guilds.map(g => ({ label: g.name.slice(0, 100), value: g.id, emoji: '🏠', default: inv.includes(g.id) }))))] : []),
            new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`abmp_done_${id}`).setLabel('✅ Done').setStyle(ButtonStyle.Secondary)),
        ],
    };
}

function mpLinksView(form, type, sel, note) {
    const t = mpType(type);
    const links = form.resultMessages?.[type]?.links || [];
    const id = String(form._id);
    const embed = new EmbedBuilder()
        .setTitle(`🔗 ${t.name} message links — ${form.name}`.slice(0, 256))
        .setColor(0x5865f2)
        .setDescription((links.length
            ? links.map((l, i) => `**${i + 1}.** ${i === sel ? '👉 ' : ''}[${l.label}](${l.url})`).join('\n')
            : '*No links yet.* Press **➕ Add link** to add one, like a server invite or the Roblox group.') +
            '\n\n-# Each link shows as a button under the message. Up to 10.');
    const rows = [];
    if (links.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`abmp_pick_${id}_${type}`).setPlaceholder('Pick a link to edit or remove')
        .addOptions(links.map((l, i) => ({ label: `${i + 1}. ${l.label}`.slice(0, 100), value: String(i), description: l.url.slice(0, 100), default: i === sel })))));
    const s = Number.isInteger(sel) ? sel : 'x';
    rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`abmp_addlink_${id}_${type}`).setLabel('➕ Add link').setStyle(ButtonStyle.Success).setDisabled(links.length >= 10),
        new ButtonBuilder().setCustomId(`abmp_editlink_${id}_${type}_${s}`).setLabel('✏️ Edit').setStyle(ButtonStyle.Primary).setDisabled(!Number.isInteger(sel)),
        new ButtonBuilder().setCustomId(`abmp_dellink_${id}_${type}_${s}`).setLabel('🗑️ Remove').setStyle(ButtonStyle.Danger).setDisabled(!Number.isInteger(sel)),
        new ButtonBuilder().setCustomId(`abmp_back_${id}`).setLabel('⬅️ Back').setStyle(ButtonStyle.Secondary)));
    return { content: note || '', embeds: [embed], components: rows };
}

function mpTextModal(form, type) {
    const t = mpType(type);
    const tpl = getResultTemplate(form, type);
    return new ModalBuilder().setCustomId(`abmp_textmodal_${form._id}_${type}`).setTitle(`${t.name} message`.slice(0, 45))
        .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
            .setCustomId('text').setLabel('Message (clear it to use the default)')
            .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(4000)
            .setPlaceholder('Type @user where their name goes' + (type === 'declined' ? ' and "Reason:" where the reason goes' : ''))
            .setValue(friendlyTemplate(tpl.text).slice(0, 4000))));
}

function mpLinkModal(form, type, idx) {
    const link = Number.isInteger(idx) ? form.resultMessages?.[type]?.links?.[idx] : null;
    const name = new TextInputBuilder().setCustomId('name').setLabel('Button name (optional, blank = automatic)')
        .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(80).setPlaceholder('e.g. Staff Server');
    const url = new TextInputBuilder().setCustomId('url').setLabel('Link').setStyle(TextInputStyle.Short).setRequired(true)
        .setMaxLength(500).setPlaceholder('e.g. https://discord.gg/abc123');
    if (link) { name.setValue(link.label); url.setValue(link.url); }
    return new ModalBuilder().setCustomId(`abmp_linkmodal_${form._id}_${type}_${link ? idx : 'new'}`)
        .setTitle(link ? 'Edit link' : 'Add link')
        .addComponents(new ActionRowBuilder().addComponents(name), new ActionRowBuilder().addComponents(url));
}

async function handleMessagesPanel(interaction) {
    mpMainView._client = interaction.client;
    const { AppForm } = require('../db');
    const [, action, formId, type, rawIdx] = interaction.customId.split('_');
    const form = await AppForm.findById(formId).catch(() => null);
    if (!form) {
        const gone = { content: '❌ That form no longer exists.', embeds: [], components: [] };
        return interaction.isModalSubmit() || interaction.isMessageComponent() ? interaction.update(gone).catch(() => interaction.reply({ ...gone, flags: 64 })) : interaction.reply({ ...gone, flags: 64 });
    }
    const save = async (t, data) => {
        await AppForm.updateOne({ _id: formId }, { $set: { [`resultMessages.${t}`]: data } });
        form.resultMessages = { ...(form.resultMessages || {}), [t]: data };
    };
    const current = t => ({ text: form.resultMessages?.[t]?.text || '', links: [...(form.resultMessages?.[t]?.links || [])], inviteGuilds: [...(form.resultMessages?.[t]?.inviteGuilds || [])] });

    switch (action) {
        case 'msg':     return interaction.showModal(mpTextModal(form, type));
        case 'back':    return interaction.update(mpMainView(form));
        case 'done':    return interaction.update({ content: '👍 All saved! Run `/appbuilder messages` again anytime to make changes.', embeds: [], components: [] });
        case 'links':   return interaction.update(mpLinksView(form, interaction.values[0]));
        case 'servers': {
            const c = { ...(form.resultMessages?.accepted || {}), inviteGuilds: interaction.values };
            await save('accepted', c);
            const names = serverNames(interaction.client, interaction.values);
            return interaction.update(mpMainView(form, names.length
                ? `✅ When someone is **Accepted**, they'll get invites to: **${names.join('**, **')}**.`
                : '✅ No server invites will be sent.'));
        }
        case 'pick':    return interaction.update(mpLinksView(form, type, Number(interaction.values[0])));
        case 'addlink': return interaction.showModal(mpLinkModal(form, type, null));
        case 'editlink':return interaction.showModal(mpLinkModal(form, type, Number(rawIdx)));
        case 'dellink': {
            const c = current(type); const [gone] = c.links.splice(Number(rawIdx), 1);
            await save(type, c);
            return interaction.update(mpLinksView(form, type, null, gone ? `🗑️ Removed **${gone.label}**.` : ''));
        }
        case 'preview': {
            const t = interaction.values[0];
            const tpl = getResultTemplate(form, t);
            const vars = { userId: interaction.user.id, username: interaction.user.username, form: form.name, reason: 'Your answers were too short.', groupName: 'Example Group', ...staffVars(interaction), client: interaction.client };
            if (!vars.staffRank) vars.staffRank = 'Your Rank';
            await interaction.update(mpMainView(form)); // reset the dropdown
            const fakeInv = serverNames(interaction.client, tpl.inviteGuilds).map(n => ({ label: `Join ${n}`.slice(0, 80), url: 'https://discord.com' }));
            return interaction.followUp({ content: `👁️ **${mpType(t).name}** preview — you appear as the applicant, and the reason is an example:` +
                (fakeInv.length ? '\n-# The Join buttons get real one-time invites when it\'s sent for real.' : ''),
                ...buildResultPayload(t, tpl.text, [...tpl.links, ...fakeInv].slice(0, 10), vars), flags: 64 });
        }
        case 'textmodal': {
            const raw = interaction.fields.getTextInputValue('text').trim();
            const { text, changes } = raw ? smartFixTemplate(raw, type) : { text: '', changes: [] };
            const reset = !text || text === DEFAULT_RESULT_TEXT[type];
            await save(type, { ...current(type), text: reset ? '' : text });
            return interaction.update(mpMainView(form,
                `✅ **${mpType(type).name}** message ${reset ? 'reset to the default' : 'saved'}.` +
                (changes.length ? `\n🪄 I tidied it up for you: ${changes.join(', ')}.` : '') +
                '\nUse **👁️ Preview** to see exactly what applicants get.'));
        }
        case 'linkmodal': {
            const name = interaction.fields.getTextInputValue('name').trim().replace(/\|/g, '/');
            const url = interaction.fields.getTextInputValue('url').trim();
            const { links: parsed, errors } = parseResultLinks(name ? `${name} | ${url}` : url);
            if (!parsed.length) return interaction.update(mpLinksView(form, type, null, `⚠️ That link didn't work: ${errors[0] || 'not a valid link'}. Links should start with https://`));
            await improveLinkLabels(interaction.client, parsed);
            const c = current(type);
            const editing = rawIdx !== 'new' && c.links[Number(rawIdx)];
            if (editing) c.links[Number(rawIdx)] = parsed[0];
            else if (c.links.length < 10) c.links.push(parsed[0]);
            await save(type, c);
            return interaction.update(mpLinksView(form, type, null, `✅ ${editing ? 'Updated' : 'Added'} **${parsed[0].label}**.`));
        }
    }
}

// Final step of create/setup: lets the creator set the 3 messages right away
function buildResultMessagesStep(form) {
    const status = type => (form?.resultMessages?.[type]?.text ? '✏️ custom' : 'default');
    return {
        embeds: [new EmbedBuilder()
            .setTitle('📨 Last step (optional): Result messages')
            .setColor(0x5865f2)
            .setDescription(
                `When you **Pass** or **Decline** an application for **${form.name}**, the bot posts a message in the applicant's ticket ` +
                `(or DMs them if they have no ticket). A **Pending** message is posted when they submit.\n\n` +
                `Click a button and **write or paste your message normally**. Type \`@user\` where their name goes and \`Reason:\` where the reason goes; ` +
                `I'll fill those in automatically. You can also add **link buttons** (server invites, group link, etc.).\n\n` +
                `💡 **Easiest way:** write the message in any channel like a normal Discord message (links included), then **right-click it → Apps → Use as App Message**.\n\n` +
                `Skip this to use the default messages. You can change them anytime with \`/appbuilder messages\`.`)
            .addFields(
                { name: '✅ Accepted', value: status('accepted'), inline: true },
                { name: '❌ Declined', value: status('declined'), inline: true },
                { name: '📨 Pending',  value: status('pending'),  inline: true },
            )],
        components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`abresmsg_${form._id}_accepted`).setLabel('✅ Accepted message').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`abresmsg_${form._id}_declined`).setLabel('❌ Declined message').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`abresmsg_${form._id}_pending`).setLabel('📨 Pending message').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`abresmsg_${form._id}_done`).setLabel('Use defaults / Done').setStyle(ButtonStyle.Secondary),
        )],
    };
}

// Buttons from the step above
async function handleResultMessagesButton(interaction) {
    const { AppForm } = require('../db');
    const [, formId, type] = interaction.customId.split('_');
    if (type === 'done') {
        return interaction.update({ components: [] }).then(() =>
            interaction.followUp({ content: '👍 All set! Use `/appbuilder open` to post the Apply button, and `/appbuilder messages` to change these messages later.' }));
    }
    const form = await AppForm.findById(formId).catch(() => null);
    if (!form) return interaction.reply({ content: '❌ That form no longer exists.' });
    return interaction.showModal(buildResultTemplateModal(form, type));
}

module.exports.appMessageContextCommand = appMessageContextCommand;
module.exports.styleApplyButton = styleApplyButton;
module.exports.myApplicationsButton = myApplicationsButton;
module.exports.appResult = {
    linkButtonLook, linkifyBracketNames, getGroupName, friendlyTemplate, handleMessagesPanel, mpMainView, mpLinksView,
    handleUseAsAppMessage, handleCtxComponent, splitMessageLinks, improveLinkLabels,
    buildResultMessagesStep, handleResultMessagesButton, smartFixTemplate, staffVars,
    RESULT_TYPES, DEFAULT_RESULT_TEXT, getResultTemplate, renderResultText, parseResultLinks,
    buildResultPayload, findApplicantTicketChannel, deliverAppResult, describeDelivery,
    buildResultTemplateModal, buildReviewModal, handleResultTemplateModal,
};
