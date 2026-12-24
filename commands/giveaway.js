const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits, SnowflakeUtil, ChannelType } = require('discord.js');

// In-memory store: giveawayId -> { config, participants: Map<userId, msgCount>, endAt, ended, timeoutId }
// These are kept in sync with MongoDB — DB is the source of truth across restarts.
const activeGiveaways = new Map();

// Keep ended giveaway data for rerolls (also persisted to DB now, no limit)
const endedGiveaways = new Map();

function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function pickWinners(participants, count, weighted) {
    const entries = [...participants.entries()].filter(([, msgs]) => msgs >= 0);
    if (entries.length === 0) return [];

    const winners = [];
    const pool = [...entries];

    for (let i = 0; i < count && pool.length > 0; i++) {
        let chosen;
        if (weighted) {
            const totalTickets = pool.reduce((sum, [, msgs]) => sum + Math.max(1, msgs), 0);
            let rand = Math.random() * totalTickets;
            chosen = pool[pool.length - 1][0];
            for (const [uid, msgs] of pool) {
                rand -= Math.max(1, msgs);
                if (rand <= 0) { chosen = uid; break; }
            }
        } else {
            chosen = pool[Math.floor(Math.random() * pool.length)][0];
        }
        winners.push(chosen);
        const idx = pool.findIndex(([uid]) => uid === chosen);
        if (idx !== -1) pool.splice(idx, 1);
    }
    return winners;
}

async function endGiveaway(client, giveawayId) {
    const gw = activeGiveaways.get(giveawayId);
    if (!gw || gw.ended) return;
    gw.ended = true;
    if (gw.timeoutId) clearTimeout(gw.timeoutId);

    const { config, participants } = gw;

    const qualified = new Map([...participants.entries()].filter(([, msgs]) => msgs >= config.requiredMessages));
    const winners = pickWinners(qualified, config.winnersCount, config.weighted);

    const channel = await client.channels.fetch(config.channelId).catch(() => null);

    let resultEmbed;
    if (winners.length === 0) {
        resultEmbed = new EmbedBuilder()
            .setTitle('🎉 Giveaway Ended')
            .setDescription(`**Prize:** ${config.prize}\n\nNo one qualified for this giveaway.${config.requiredMessages > 0 ? ` (Required ${config.requiredMessages} messages)` : ''}`)
            .setColor(0xff0000)
            .setFooter({ text: `Giveaway ID: ${giveawayId}` })
            .setTimestamp();
    } else {
        const winnerMentions = winners.map(id => `<@${id}>`).join(', ');
        resultEmbed = new EmbedBuilder()
            .setTitle('🎉 Giveaway Ended!')
            .setDescription(`**Prize:** ${config.prize}\n\n🏆 **Winner${winners.length > 1 ? 's' : ''}:** ${winnerMentions}`)
            .addFields(
                { name: 'Total Participants', value: `${participants.size}`, inline: true },
                { name: 'Qualified', value: `${qualified.size}`, inline: true },
                { name: 'Selection', value: config.weighted ? 'Weighted (by messages)' : 'Random', inline: true }
            )
            .setColor(0x57f287)
            .setFooter({ text: `Giveaway ID: ${giveawayId} · reroll with /giveaway reroll` })
            .setTimestamp();
        if (config.description) resultEmbed.addFields({ name: 'Description', value: config.description });
    }

    if (channel) {
        const msg = await channel.messages.fetch(config.messageId).catch(() => null);
        if (msg) {
            const endedRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId(`giveaway_ended_${giveawayId}`)
                    .setLabel('Giveaway Ended')
                    .setStyle(ButtonStyle.Secondary)
                    .setDisabled(true)
            );
            await msg.edit({ embeds: [resultEmbed], components: [endedRow] }).catch(() => {});
        }
        await channel.send({ embeds: [resultEmbed] }).catch(() => {});
    }

    for (const winnerId of winners) {
        const user = await client.users.fetch(winnerId).catch(() => null);
        if (user) {
            await user.send({
                embeds: [new EmbedBuilder()
                    .setTitle('🎉 You Won!')
                    .setDescription(`You won the **${config.prize}** giveaway in **${config.guildName}**!`)
                    .setColor(0x57f287)
                    .setTimestamp()]
            }).catch(() => {});
        }
    }

    // Save to ended store (in-memory for reroll)
    endedGiveaways.set(giveawayId, { config, qualified, lastWinners: winners });

    // Persist to DB: mark ended, save winners, keep participant data
    try {
        const { Giveaway } = require('../db');
        await Giveaway.findOneAndUpdate(
            { giveawayId },
            {
                status: 'ended',
                endedAt: new Date(),
                winners,
                qualifiedCount: qualified.size
            }
        );
    } catch (err) {
        console.error('[giveaway] DB end save error:', err);
    }

    activeGiveaways.delete(giveawayId);
}

// ─── Recount: count each entrant's messages across the WHOLE server ─────────────
// Used to fix giveaways that ended while messages were only counted in the giveaway channel.
// Scans every text channel / thread the bot can read between the giveaway start and end.
async function recountMessages(guild, userIds, startMs, endMs, onProgress) {
    const counts = new Map(userIds.map(id => [id, 0]));
    const channels = [];
    const all = await guild.channels.fetch().catch(() => null);
    for (const ch of all?.values() || []) {
        if (!ch) continue;
        if ([ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(ch.type)) channels.push(ch);
        // Archived threads that might have been active during the giveaway
        if ((ch.type === ChannelType.GuildText || ch.type === ChannelType.GuildAnnouncement || ch.type === ChannelType.GuildForum) && ch.threads) {
            const arch = await ch.threads.fetchArchived({ type: 'public', limit: 100 }).catch(() => null);
            for (const t of arch?.threads?.values() || []) if ((t.archiveTimestamp || 0) >= startMs) channels.push(t);
        }
    }
    const active = await guild.channels.fetchActiveThreads().catch(() => null);
    for (const t of active?.threads?.values() || []) channels.push(t);

    const me = guild.members.me;
    let scanned = 0, skipped = 0, messages = 0, done = 0;
    for (const ch of channels) {
        done++;
        const perms = me ? ch.permissionsFor(me) : null;
        if (!perms?.has(PermissionFlagsBits.ViewChannel) || !perms.has(PermissionFlagsBits.ReadMessageHistory)) { skipped++; continue; }
        // Skip channels with no messages after the start
        if (ch.lastMessageId && SnowflakeUtil.timestampFrom(ch.lastMessageId) < startMs) continue;
        let before = SnowflakeUtil.generate({ timestamp: endMs }).toString();
        scanned++;
        for (;;) {
            const batch = await ch.messages.fetch({ limit: 100, before }).catch(() => null);
            if (!batch || !batch.size) break;
            let reachedStart = false;
            for (const m of batch.values()) {
                if (m.createdTimestamp < startMs) { reachedStart = true; continue; }
                if (counts.has(m.author.id)) { counts.set(m.author.id, counts.get(m.author.id) + 1); messages++; }
            }
            if (reachedStart || batch.size < 100) break;
            before = batch.last().id;
        }
        if (onProgress && done % 10 === 0) await onProgress(done, channels.length).catch(() => {});
    }
    return { counts, scanned, skipped, messages, totalChannels: channels.length };
}

// ─── Called once on bot startup — restores active giveaways from DB ───────────
async function restoreGiveaways(client) {
    try {
        const { Giveaway } = require('../db');

        // Restore ended giveaways for reroll support
        const recentEnded = await Giveaway.find({ status: 'ended' }).sort({ endedAt: -1 }).limit(50);
        for (const doc of recentEnded) {
            endedGiveaways.set(doc.giveawayId, {
                config: doc.config,
                qualified: new Map(doc.participants.filter(p => p.msgCount >= doc.config.requiredMessages).map(p => [p.userId, p.msgCount])),
                lastWinners: doc.winners || []
            });
        }

        // Restore active giveaways and reschedule timers
        const active = await Giveaway.find({ status: 'active' });
        let restored = 0;

        for (const doc of active) {
            const now = Date.now();
            const endAt = new Date(doc.endAt);
            const remaining = endAt.getTime() - now;

            // Expired while bot was down — end it now
            if (remaining <= 0) {
                const participants = new Map(doc.participants.map(p => [p.userId, p.msgCount]));
                activeGiveaways.set(doc.giveawayId, {
                    config: doc.config,
                    participants,
                    endAt,
                    ended: false,
                    timeoutId: null
                });
                await endGiveaway(client, doc.giveawayId);
                continue;
            }

            // Still has time — restore and reschedule
            const participants = new Map(doc.participants.map(p => [p.userId, p.msgCount]));
            const timeoutId = setTimeout(() => {
                endGiveaway(client, doc.giveawayId);
            }, remaining);

            activeGiveaways.set(doc.giveawayId, {
                config: doc.config,
                participants,
                endAt,
                ended: false,
                timeoutId
            });
            restored++;
        }

        if (active.length > 0) {
            console.log(`[giveaway] Restored ${restored} active giveaway(s), ended ${active.length - restored} that expired during downtime.`);
        }
        if (recentEnded.length > 0) {
            console.log(`[giveaway] Loaded ${recentEnded.length} ended giveaway(s) for reroll support.`);
        }
    } catch (err) {
        console.error('[giveaway] Restore error:', err);
    }
}

module.exports = {
    activeGiveaways,
    endedGiveaways,
    endGiveaway,
    restoreGiveaways,

    data: new SlashCommandBuilder()
        .setName('giveaway')
        .setDescription('Giveaway system')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)

        .addSubcommand(sub => sub
            .setName('start')
            .setDescription('Start a giveaway')
            .addStringOption(opt => opt.setName('prize').setDescription('What are you giving away?').setRequired(true))
            .addIntegerOption(opt => opt.setName('duration').setDescription('How long should the giveaway run?').setRequired(true).setMinValue(1))
            .addStringOption(opt => opt.setName('duration_unit').setDescription('Unit for duration').setRequired(true)
                .addChoices(
                    { name: 'Minutes', value: 'minutes' },
                    { name: 'Hours', value: 'hours' },
                    { name: 'Days', value: 'days' }
                ))
            .addIntegerOption(opt => opt.setName('winners').setDescription('How many winners? (default: 1)').setMinValue(1).setMaxValue(20))
            .addIntegerOption(opt => opt.setName('required_messages').setDescription('Min messages to enter (default: 0 = any)').setMinValue(0))
            .addStringOption(opt => opt.setName('selection').setDescription('How winners are picked (default: random)').addChoices(
                { name: 'Random (equal chance)', value: 'random' },
                { name: 'Weighted (more messages = higher chance)', value: 'weighted' }
            ))
            .addChannelOption(opt => opt.setName('channel').setDescription('Channel to post giveaway in (defaults to current)'))
            .addStringOption(opt => opt.setName('description').setDescription('Optional extra details about the giveaway'))
        )

        .addSubcommand(sub => sub
            .setName('recount')
            .setDescription('Recount entrants\' messages across the whole server for an ended giveaway')
            .addStringOption(opt => opt.setName('giveaway_id').setDescription('Leave blank = latest giveaway in this channel. Or paste the ID / message link').setRequired(false))
            .addBooleanOption(opt => opt.setName('announce').setDescription('False = just show the counts to you (default). True = pick winners and announce them'))
        )

        .addSubcommand(sub => sub
            .setName('reroll')
            .setDescription('Reroll winners for an ended giveaway')
            .addStringOption(opt => opt.setName('giveaway_id').setDescription('Leave blank = latest giveaway in this channel. Or paste the ID / message link').setRequired(false))
            .addIntegerOption(opt => opt.setName('winners').setDescription('How many new winners to pick? (defaults to original count)').setMinValue(1).setMaxValue(20))
        ),

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();

        if (sub === 'start') {
            const prize             = interaction.options.getString('prize');
            const duration          = interaction.options.getInteger('duration');
            const unit              = interaction.options.getString('duration_unit');
            const winnersCount      = interaction.options.getInteger('winners') ?? 1;
            const requiredMessages  = interaction.options.getInteger('required_messages') ?? 0;
            const selection         = interaction.options.getString('selection') ?? 'random';
            const targetChannel     = interaction.options.getChannel('channel') ?? interaction.channel;
            const description       = interaction.options.getString('description');

            const msMap      = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };
            const durationMs = duration * msMap[unit];
            const endAt      = new Date(Date.now() + durationMs);
            const giveawayId = generateId();

            const embed = new EmbedBuilder()
                .setTitle('🎉 Giveaway!')
                .setDescription([
                    `**Prize:** ${prize}`,
                    description ? `**Details:** ${description}` : null,
                    ``,
                    `**Ends:** <t:${Math.floor(endAt.getTime() / 1000)}:R>`,
                    `**Winners:** ${winnersCount}`,
                    `**Required messages:** ${requiredMessages === 0 ? 'None (just click Enter)' : `${requiredMessages} (any channel, after entering)`}`,
                    `**Selection:** ${selection === 'weighted' ? 'Weighted by message count' : 'Random'}`,
                    ``,
                    `Click **Enter Giveaway** to participate!`
                ].filter(Boolean).join('\n'))
                .setColor(0xf1c40f)
                .setFooter({ text: `Giveaway ID: ${giveawayId}` })
                .setTimestamp(endAt);

            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId(`giveaway_enter_${giveawayId}`)
                    .setLabel('Enter Giveaway 🎉')
                    .setStyle(ButtonStyle.Success),
                new ButtonBuilder()
                    .setCustomId(`giveaway_leave_${giveawayId}`)
                    .setLabel('Leave Giveaway')
                    .setStyle(ButtonStyle.Secondary),
                new ButtonBuilder()
                    .setCustomId(`giveaway_end_${giveawayId}`)
                    .setLabel('End Early')
                    .setStyle(ButtonStyle.Danger)
            );

            const msg = await targetChannel.send({ embeds: [embed], components: [row] });

            const config = {
                prize, description, winnersCount, requiredMessages,
                weighted: selection === 'weighted',
                channelId: targetChannel.id,
                messageId: msg.id,
                guildName: interaction.guild.name,
                guildId: interaction.guild.id,
                hostId: interaction.user.id,
                endAt
            };

            const timeoutId = setTimeout(() => {
                endGiveaway(interaction.client, giveawayId);
            }, durationMs);

            activeGiveaways.set(giveawayId, {
                config, participants: new Map(), endAt, ended: false, timeoutId
            });

            // Persist to DB
            try {
                const { Giveaway } = require('../db');
                await Giveaway.create({
                    giveawayId,
                    status: 'active',
                    config,
                    participants: [],
                    endAt,
                    createdAt: new Date()
                });
            } catch (err) {
                console.error('[giveaway] DB create error:', err);
            }

            await interaction.reply({
                content: `✅ Giveaway started in ${targetChannel}! Ends <t:${Math.floor(endAt.getTime() / 1000)}:R>.`,
                flags: 64
            });
        }

        if (sub === 'recount') {
            if (!interaction.deferred && !interaction.replied) await interaction.deferReply({ flags: 64 });
            const say = content => interaction.editReply({ content, embeds: [] });
            const announce = interaction.options.getBoolean('announce') ?? false;
            const { Giveaway } = require('../db');

            // Find the giveaway (same rules as reroll)
            let giveawayId = (interaction.options.getString('giveaway_id') || '').trim();
            const msgId = giveawayId.match(/(\d{17,20})\/?$/)?.[1];
            let doc = null;
            if (!giveawayId) doc = await Giveaway.findOne({ status: 'ended', 'config.channelId': interaction.channelId }).sort({ endedAt: -1, endAt: -1 });
            else if (msgId) doc = await Giveaway.findOne({ 'config.messageId': msgId });
            else doc = await Giveaway.findOne({ giveawayId });
            if (!doc) return say('❌ No ended giveaway found. Run this in the giveaway\'s channel, or paste its ID / message link.');
            if (doc.status !== 'ended') return say('⚠️ That giveaway is still running — it now counts messages in every channel, so no recount is needed.');
            giveawayId = doc.giveawayId;

            const config = doc.config;
            const userIds = (doc.participants || []).map(p => p.userId);
            if (!userIds.length) return say('❌ Nobody entered that giveaway, so there is nothing to recount.');
            const guild = interaction.client.guilds.cache.get(config.guildId) || interaction.guild;
            const startMs = config.messageId ? SnowflakeUtil.timestampFrom(config.messageId) : new Date(doc.createdAt).getTime();
            const endMs = new Date(doc.endedAt || doc.endAt).getTime();

            // Reuse a recount already done for this giveaway (so announcing doesn't scan twice)
            let counts;
            let scanNote = '';
            if (doc.recountedAt && announce) {
                counts = new Map(doc.participants.map(p => [p.userId, p.msgCount || 0]));
                scanNote = `Using the recount from <t:${Math.floor(new Date(doc.recountedAt).getTime() / 1000)}:R>.`;
            } else {
                await say(`🔎 Counting messages from **${userIds.length}** entrants across the whole server (<t:${Math.floor(startMs / 1000)}:f> → <t:${Math.floor(endMs / 1000)}:f>)… this can take a few minutes.`);
                const r = await recountMessages(guild, userIds, startMs, endMs,
                    (d, t) => say(`🔎 Counting messages… **${d}/${t}** channels checked.`));
                counts = r.counts;
                scanNote = `Scanned ${r.scanned} channels${r.skipped ? ` (${r.skipped} I can't read were skipped)` : ''} · ${r.messages} messages from entrants.`;
                // Save the real counts on the giveaway
                await Giveaway.updateOne({ giveawayId }, { $set: {
                    participants: [...counts.entries()].map(([userId, msgCount]) => ({ userId, msgCount })),
                    recountedAt: new Date(),
                } });
            }

            const need = config.requiredMessages || 0;
            const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
            const qualified = new Map(ranked.filter(([, n]) => n >= need));
            const top = ranked.slice(0, 15).map(([id, n], i) => `${i + 1}. <@${id}> — **${n}** ${n >= need ? '✅' : '❌'}`).join('\n');
            const summary = new EmbedBuilder().setColor(0xf1c40f).setTitle(`🔎 Recount — ${config.prize}`.slice(0, 256))
                .setDescription(`**${qualified.size}/${counts.size}** entrants have **${need}+** messages (counted in every channel during the giveaway).\n\n${top}`.slice(0, 4000))
                .setFooter({ text: `${scanNote} · Giveaway ID: ${giveawayId}`.slice(0, 2048) });

            if (!announce) {
                return interaction.editReply({ content: qualified.size
                    ? 'Nothing has been posted yet. Run `/giveaway recount announce:True` to pick and announce the winners.'
                    : 'Nothing has been posted.', embeds: [summary], allowedMentions: { parse: [] } });
            }
            if (!qualified.size) return interaction.editReply({ content: '❌ Still nobody reached the requirement, so no winners were picked.', embeds: [summary], allowedMentions: { parse: [] } });

            const winners = pickWinners(qualified, config.winnersCount || 1, config.weighted);
            const winnerMentions = winners.map(id => `<@${id}>`).join(', ');
            const resultEmbed = new EmbedBuilder()
                .setTitle('🎉 Giveaway Ended!')
                .setDescription(`**Prize:** ${config.prize}\n\n🏆 **Winner${winners.length > 1 ? 's' : ''}:** ${winnerMentions}\n\n*Messages were recounted across the whole server — sorry for the earlier mix-up!*`)
                .addFields(
                    { name: 'Total Participants', value: `${counts.size}`, inline: true },
                    { name: 'Qualified', value: `${qualified.size}`, inline: true },
                    { name: 'Selection', value: config.weighted ? 'Weighted (by messages)' : 'Random', inline: true })
                .setColor(0x57f287)
                .setFooter({ text: `Giveaway ID: ${giveawayId} · reroll with /giveaway reroll` })
                .setTimestamp();

            const channel = await interaction.client.channels.fetch(config.channelId).catch(() => null);
            if (channel) {
                const msg = await channel.messages.fetch(config.messageId).catch(() => null);
                if (msg) await msg.edit({ embeds: [resultEmbed] }).catch(() => {});
                await channel.send({ content: `🎉 Congratulations ${winnerMentions}!`, embeds: [resultEmbed] }).catch(() => {});
            }
            for (const winnerId of winners) {
                const user = await interaction.client.users.fetch(winnerId).catch(() => null);
                if (user) await user.send({ embeds: [new EmbedBuilder().setTitle('🎉 You Won!')
                    .setDescription(`You won the **${config.prize}** giveaway in **${config.guildName}**!`).setColor(0x57f287).setTimestamp()] }).catch(() => {});
            }
            await Giveaway.updateOne({ giveawayId }, { $set: { winners, qualifiedCount: qualified.size } });
            endedGiveaways.set(giveawayId, { config, qualified, lastWinners: winners });
            return interaction.editReply({ content: `✅ Announced in <#${config.channelId}>! Winner${winners.length > 1 ? 's' : ''}: ${winnerMentions}`, embeds: [summary], allowedMentions: { parse: [] } });
        }

        if (sub === 'reroll') {
            // index.js already defers /giveaway reroll (private), so answer with editReply
            const respond = p => (interaction.deferred || interaction.replied) ? interaction.editReply({ content: p.content ?? null, embeds: p.embeds ?? [] }) : interaction.reply(p);
            const newCount = interaction.options.getInteger('winners');
            // Blank → the latest ended giveaway in this channel. Also accepts the giveaway's message link or message ID.
            let giveawayId = (interaction.options.getString('giveaway_id') || '').trim();
            try {
                const { Giveaway } = require('../db');
                const msgId = giveawayId.match(/(\d{17,20})\/?$/)?.[1];
                if (!giveawayId) {
                    const doc = await Giveaway.findOne({ status: 'ended', 'config.channelId': interaction.channelId }).sort({ endedAt: -1, endAt: -1 });
                    if (doc) giveawayId = doc.giveawayId;
                } else if (msgId) {
                    const doc = await Giveaway.findOne({ 'config.messageId': msgId });
                    if (doc) giveawayId = doc.giveawayId;
                }
            } catch (err) { console.error('[giveaway] reroll lookup error:', err); }
            if (!giveawayId) {
                return respond({ content: '❌ No ended giveaway found in this channel. Run this in the channel the giveaway was in, or paste its message link.', flags: 64 });
            }

            const active = activeGiveaways.get(giveawayId);
            if (active && !active.ended) {
                return respond({ content: `⚠️ That giveaway is still running! End it first.`, flags: 64 });
            }

            // Check in-memory first, then DB
            let ended = endedGiveaways.get(giveawayId);
            if (!ended) {
                try {
                    const { Giveaway } = require('../db');
                    const doc = await Giveaway.findOne({ giveawayId, status: 'ended' });
                    if (doc) {
                        ended = {
                            config: doc.config,
                            qualified: new Map(doc.participants.filter(p => p.msgCount >= doc.config.requiredMessages).map(p => [p.userId, p.msgCount])),
                            lastWinners: doc.winners || []
                        };
                        endedGiveaways.set(giveawayId, ended);
                    }
                } catch (err) {
                    console.error('[giveaway] DB reroll lookup error:', err);
                }
            }

            if (!ended) {
                return respond({
                    content: `❌ Giveaway \`${giveawayId}\` not found.\n\nTry running \`/giveaway reroll\` with no ID in the channel the giveaway was in, or paste the giveaway message's link.`,
                    flags: 64
                });
            }

            const { config, qualified, lastWinners } = ended;
            const count   = newCount ?? config.winnersCount;
            const winners = pickWinners(qualified, count, config.weighted);

            if (winners.length === 0) {
                return respond({ content: `❌ No eligible participants to reroll from.`, flags: 64 });
            }

            const winnerMentions = winners.map(id => `<@${id}>`).join(', ');

            const embed = new EmbedBuilder()
                .setTitle('🎲 Giveaway Rerolled!')
                .setDescription(`**Prize:** ${config.prize}\n\n🏆 **New Winner${winners.length > 1 ? 's' : ''}:** ${winnerMentions}`)
                .addFields(
                    { name: 'Previous Winners', value: lastWinners.length ? lastWinners.map(id => `<@${id}>`).join(', ') : 'None', inline: false },
                    { name: 'Rerolled by', value: `<@${interaction.user.id}>`, inline: true }
                )
                .setColor(0xf1c40f)
                .setFooter({ text: `Giveaway ID: ${giveawayId}` })
                .setTimestamp();

            // Update in-memory and DB
            ended.lastWinners = winners;
            try {
                const { Giveaway } = require('../db');
                await Giveaway.findOneAndUpdate({ giveawayId }, { winners, rerolledBy: interaction.user.id, rerolledAt: new Date() });
            } catch (err) {
                console.error('[giveaway] DB reroll save error:', err);
            }

            // Announce publicly in the channel, confirm privately to whoever rerolled
            await interaction.channel?.send({ embeds: [embed] }).catch(() => {});
            await respond({ content: `✅ Rerolled! New winner${winners.length > 1 ? 's' : ''}: ${winnerMentions}`, flags: 64 });

            for (const winnerId of winners) {
                const user = await interaction.client.users.fetch(winnerId).catch(() => null);
                if (user) {
                    await user.send({
                        embeds: [new EmbedBuilder()
                            .setTitle('🎉 You Won (Reroll)!')
                            .setDescription(`You won the **${config.prize}** giveaway in **${config.guildName}** via a reroll!`)
                            .setColor(0xf1c40f)
                            .setTimestamp()]
                    }).catch(() => {});
                }
            }
        }
    }
};