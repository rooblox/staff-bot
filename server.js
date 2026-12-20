const express = require('express');
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { Session, RobloxLink } = require('./db');

const INTERVIEW_LOG_CHANNEL = process.env.INTERVIEW_LOG_CHANNEL || '1422682430099165266';
const TRAINING_LOG_CHANNEL = process.env.TRAINING_LOG_CHANNEL || '';
const STAFF_LOG_CHANNEL = process.env.STAFF_LOG_CHANNEL || '1469767525725376595';
const WEEKLY_BOARD_CHANNEL = process.env.WEEKLY_BOARD_CHANNEL || '';
const EXPRESS_SECRET = process.env.EXPRESS_SECRET || 'kavia_secret_2026';
const GROUP_ID = '13827902';
const TRAINEE_RANK_ID = 105241068;
const BARISTA_RANK_ID = process.env.BARISTA_RANK_ID || 105241076;
// Auto-rank when someone passes (set AUTO_RANK=off in Railway to go back to staff pressing the button)
const AUTO_RANK = (process.env.AUTO_RANK || 'on').toLowerCase() !== 'off';
const REQUIRED_ROLE_ID = process.env.RANKING_REQUIRED_ROLE || '1434976120687558667';
const MAIN_GUILD_ID = '1370892833182974035';

// XP auto-promotion: only these fromRoleId → toRoleId pairs are allowed
const ALLOWED_PROMOTIONS = {
    105241068: 105241076,
    105241076: 105241070,
    105241070: 105241078,
};

async function postPromoteLog(client, { userId, username, displayName, fromRank, toRank, xp, outcome, color }) {
    try {
        if (!STAFF_LOG_CHANNEL) return;
        const logChannel = await client.channels.fetch(STAFF_LOG_CHANNEL);
        if (!logChannel?.isTextBased()) return;
        const embed = new EmbedBuilder()
            .setTitle('⬆️ XP Promotion Attempt')
            .setColor(color ?? 0x95A5A6)
            .addFields(
                { name: '👤 Player',        value: `${displayName || username} (\`${username}\`)`, inline: false },
                { name: '🆔 Roblox ID',     value: `\`${userId}\``, inline: true },
                { name: '📈 Promotion',     value: `${fromRank} → **${toRank}**`, inline: false },
                { name: '✨ XP at Rank-Up', value: `${xp ?? 'N/A'}`, inline: true },
                { name: '📋 Outcome',       value: outcome, inline: false }
            )
            .setFooter({ text: 'Kavià Café XP System • Auto Promotion' })
            .setTimestamp();
        await logChannel.send({ embeds: [embed] });
    } catch (err) {
        console.error('[postPromoteLog] Failed:', err);
    }
}

// Rank someone automatically after they pass, with safety checks.
// Returns { ok, status } — status is the line shown in the log's "Ranking Status" field.
// rule 'below'  → only rank if their current group rank is BELOW the target (interview → Trainee)
// rule 'exact'  → only rank if they're currently exactly fromRoleId (training: Trainee → Barista)
async function autoRank({ userId, toRoleId, toLabel, rule, fromRoleId }) {
    const { getUserRankInGroup, getGroupRanks, setRank } = require('./commands/roblox');
    const current = await getUserRankInGroup(GROUP_ID, userId).catch(() => null);
    if (!current) return { ok: false, status: '⚠️ Not in the Kavià Café group (or Roblox didn\'t answer). Have them join, then press **Rank User**.' };
    if (rule === 'exact' && current.id !== Number(fromRoleId)) {
        return { ok: false, skip: true, current, status: `ℹ️ Not auto-ranked — they're **${current.name}**, not Trainee. Rank them by hand if needed.` };
    }
    if (rule === 'below') {
        const roles = await getGroupRanks(GROUP_ID).catch(() => []);
        const target = roles.find(r => r.id === Number(toRoleId));
        if (!target) return { ok: false, status: '⚠️ Couldn\'t check the group ranks. Press **Rank User**.' };
        if (current.rank >= target.rank) return { ok: false, skip: true, current, status: `ℹ️ No change — they're already **${current.name}** (${toLabel} or higher).` };
    }
    const ok = await setRank(GROUP_ID, userId, Number(toRoleId)).catch(() => false);
    return ok ? { ok: true, current, status: `✅ Auto-ranked from **${current.name}** to **${toLabel}**` }
              : { ok: false, current, status: '⚠️ Auto-rank failed (bot may lack permission). Press **Rank User** to try again.' };
}

function createServer(client) {
    const app = express();
    app.use(express.json());

    // Discord webhook relay for the Roblox game (see webhookRelay.js)
    require('./webhookRelay')(app);

    process.on('uncaughtException', (err) => {
        console.error('❌ Uncaught Exception in server:', err);
    });

    // ========== INTERVIEW RESULT ENDPOINT ==========
    app.post('/interview', async (req, res) => {
        try {
            const { secret, username, userId, score, totalQuestions, duration, result, groupRole,
                displayName, accountAge, missed, avgAnswerSecs, timedOut, joinedGroupDuringInterview } = req.body;

            if (secret !== EXPRESS_SECRET) {
                return res.status(401).json({ success: false, error: 'Unauthorized' });
            }

            if (!username || !userId || score === undefined || !result) {
                return res.status(400).json({ success: false, error: 'Missing required fields' });
            }

            const isPassed = result === 'pass';
            const color = isPassed ? 0x2ECC71 : 0xE74C3C;
            const statusText = isPassed ? '✅ PASSED' : '❌ FAILED';
            let rankingStatus = isPassed ? '⏳ Awaiting Manual Rank' : '❌ Not Eligible';
            let auto = null;
            if (isPassed && AUTO_RANK) {
                auto = await autoRank({ userId, toRoleId: TRAINEE_RANK_ID, toLabel: 'Trainee', rule: 'below' });
                rankingStatus = auto.status;
            }

            const embed = new EmbedBuilder()
                .setTitle('📋 Kavià Café Interview Log')
                .setColor(color)
                .addFields(
                    { name: '👤 Applicant', value: `[${username}](https://www.roblox.com/users/${userId}/profile)${displayName && displayName !== username ? ` (${displayName})` : ''} \`${userId}\``, inline: false },
                    { name: '📊 Result', value: statusText, inline: true },
                    { name: '📝 Score', value: `${score} / ${totalQuestions || 10}`, inline: true },
                    { name: '⏱️ Duration', value: `${Math.floor((duration || 0) / 60)}m ${(duration || 0) % 60}s`, inline: true },
                    { name: '🎮 Group Rank', value: groupRole || 'Not in group / Unknown', inline: true },
                    { name: '🏷️ Ranking Status', value: rankingStatus, inline: false }
                )
                .setFooter({ text: 'Kavià Café Interview System • Automated Log' })
                .setTimestamp();

            // Extra detail from the game (only shown when sent)
            const extra = [];
            if (Number.isFinite(accountAge)) extra.push({ name: '📅 Account Age', value: `${accountAge} days${accountAge < 30 ? ' ⚠️ new account' : ''}`, inline: true });
            if (Number.isFinite(avgAnswerSecs)) extra.push({ name: '⌛ Avg per Answer', value: `${avgAnswerSecs}s${avgAnswerSecs < 3 ? ' ⚠️ very fast' : ''}`, inline: true });
            if (timedOut > 0) extra.push({ name: '⏰ Unanswered', value: `${timedOut} question${timedOut === 1 ? '' : 's'} timed out`, inline: true });
            if (joinedGroupDuringInterview) extra.push({ name: '👥 Group', value: 'Joined the group during the interview', inline: true });
            if (Array.isArray(missed)) {
                const lines = missed.slice(0, 10).map(m => `**Q${m.q}.** ${String(m.question || '').slice(0, 70)}\n> Picked: ${String(m.picked || '?').slice(0, 60)} · ✅ ${String(m.answer || '?').slice(0, 60)}`);
                extra.push({ name: `❌ Missed Questions (${missed.length})`, value: lines.length ? lines.join('\n').slice(0, 1024) : 'None 🎉', inline: false });
            }
            if (extra.length) embed.addFields(extra.slice(0, 15));

            const logChannel = await client.channels.fetch(INTERVIEW_LOG_CHANNEL);
            if (!logChannel?.isTextBased()) {
                return res.status(500).json({ success: false, error: 'Log channel not found' });
            }

            if (auto?.ok || auto?.skip) embed.setColor(auto.ok ? 0x2ECC71 : 0x5865F2);
            // Rank button only when it still needs doing by hand; Roblox profile link always
            const row = new ActionRowBuilder();
            if (isPassed && !auto?.ok && !auto?.skip) {
                row.addComponents(new ButtonBuilder()
                    .setCustomId(`rank_interview_${userId}_${username}`)
                    .setLabel('🎮 Rank User')
                    .setStyle(ButtonStyle.Success));
            }
            row.addComponents(robloxProfileButton(userId));
            await logChannel.send({ embeds: [embed], components: [row] });

            // Tell the game what happened so it can show the player and send them on
            // nextStep: 'training' = they're a Trainee now → Training Center · 'cafe' = back to the café
            const isTrainee = auto?.ok || auto?.current?.id === TRAINEE_RANK_ID;
            return res.status(200).json({ success: true, ranked: !!auto?.ok, alreadyRanked: !!auto?.skip,
                currentRank: auto?.ok ? 'Trainee' : (auto?.current?.name || null), nextStep: isPassed && isTrainee ? 'training' : 'cafe' });

        } catch (err) {
            console.error('Error handling interview result:', err);
            return res.status(500).json({ success: false, error: 'Internal server error' });
        }
    });

    // ========== TRAINING RESULT ENDPOINT ==========
    app.post('/training', async (req, res) => {
        try {
            const secret = req.headers['x-secret'];
            if (secret !== EXPRESS_SECRET) {
                return res.status(401).json({ success: false, error: 'Unauthorized' });
            }

            const { userId, username, displayName, passed, score, total,
                totalMinutes, drinkSecs, drinkAttempts, trollCorrect, trollTotal, trollAttempts, missed } = req.body;

            if (!username || !userId || score === undefined || passed === undefined) {
                return res.status(400).json({ success: false, error: 'Missing required fields' });
            }

            const color = passed ? 0x2ECC71 : 0xE74C3C;
            const statusText = passed ? '✅ PASSED' : '❌ FAILED';
            let rankingStatus = passed ? '⏳ Awaiting Rank' : '❌ Not Eligible';
            let auto = null;
            if (passed && AUTO_RANK && Number(BARISTA_RANK_ID)) {
                auto = await autoRank({ userId, toRoleId: BARISTA_RANK_ID, toLabel: 'Junior Barista', rule: 'exact', fromRoleId: TRAINEE_RANK_ID });
                rankingStatus = auto.status;
            }

            const embed = new EmbedBuilder()
                .setTitle('☕  Kavià Café Training Log')
                .setColor(color)
                .addFields(
                    { name: '👤 Trainee',  value: `${username} (${displayName}) \`${userId}\``, inline: false },
                    { name: '📊 Result',   value: statusText, inline: true },
                    { name: '📝 Score',    value: `${score} / ${total}`, inline: true },
                    { name: '🏷️ Status',  value: rankingStatus, inline: false }
                )
                .setFooter({ text: 'Kavià Café Training Center • Automated Log' })
                .setTimestamp();

            // Extra detail from the game (only shown when sent)
            const detail = [];
            if (Number.isFinite(totalMinutes)) detail.push({ name: '⏱️ Total Time', value: `${totalMinutes} min`, inline: true });
            if (Number.isFinite(drinkSecs)) detail.push({ name: '☕ Drink', value: `${Math.floor(drinkSecs / 60)}m ${drinkSecs % 60}s${drinkAttempts > 1 ? ` · ${drinkAttempts} tries` : ''}`, inline: true });
            if (Number.isFinite(trollCorrect)) detail.push({ name: '🛡️ Troll Scenarios', value: `${trollCorrect}/${trollTotal || 2}${trollAttempts > 1 ? ` · ${trollAttempts} tries` : ''}`, inline: true });
            if (Array.isArray(missed)) detail.push({ name: '❌ Missed Questions', value: missed.length ? missed.map(n => `Q${n}`).join(', ') : 'None 🎉', inline: false });
            if (detail.length) embed.addFields(detail.slice(0, 10));
            embed
                .setFooter({ text: 'Kavià Café Training Center • Automated Log' })
                .setTimestamp();

            if (!TRAINING_LOG_CHANNEL) {
                console.error('[/training] TRAINING_LOG_CHANNEL not set');
                return res.status(500).json({ success: false, error: 'TRAINING_LOG_CHANNEL not configured' });
            }

            const logChannel = await client.channels.fetch(TRAINING_LOG_CHANNEL);
            if (!logChannel?.isTextBased()) {
                return res.status(500).json({ success: false, error: 'Training log channel not found' });
            }

            if (auto?.skip) embed.setColor(0x5865F2);
            // Rank button only when it still needs doing by hand; Roblox profile link always
            const row = new ActionRowBuilder();
            if (passed && !auto?.ok && !auto?.skip) {
                row.addComponents(new ButtonBuilder()
                    .setCustomId(`rank_training_${userId}_${username}`)
                    .setLabel('🎮 Rank to Junior Barista')
                    .setStyle(ButtonStyle.Success));
            }
            row.addComponents(robloxProfileButton(userId));
            await logChannel.send({ embeds: [embed], components: [row] });

            return res.status(200).json({ success: true, ranked: !!auto?.ok, alreadyRanked: !!auto?.skip,
                currentRank: auto?.ok ? 'Junior Barista' : (auto?.current?.name || null) });

        } catch (err) {
            console.error('Error handling training result:', err);
            return res.status(500).json({ success: false, error: 'Internal server error' });
        }
    });

    // ========== TRAINING DROP-OFF ENDPOINT ==========
    // The Training Center calls this when a trainee leaves partway, or fails the quiz and doesn't retry.
    // Log only: no ranking, DMs or pings. Same x-secret check as /training.
    const TRAINING_STEPS = { 1: 'Welcome', 2: 'Kitchen', 3: 'Customers', 4: 'Quiz' };
    const recentDropoffs = new Map(); // userId -> time of the last drop-off we posted
    app.post('/training/dropoff', (req, res) => {
        if (req.headers['x-secret'] !== EXPRESS_SECRET) {
            return res.status(401).json({ ok: false, error: 'Unauthorized' });
        }
        const b = req.body || {};
        const userId = String(b.userId ?? '').trim();
        if (!/^\d+$/.test(userId)) return res.status(400).json({ ok: false, error: 'Missing or invalid userId' });

        // Same user again within 2 minutes → only the first one is posted
        const now = Date.now();
        for (const [id, t] of recentDropoffs) if (now - t > 2 * 60 * 1000) recentDropoffs.delete(id);
        const isDuplicate = recentDropoffs.has(userId);
        if (!isDuplicate) recentDropoffs.set(userId, now);

        // Answer right away — the game doesn't wait on the post
        res.status(200).json({ ok: true });
        if (isDuplicate) return;

        (async () => {
            if (!TRAINING_LOG_CHANNEL) return console.error('[/training/dropoff] TRAINING_LOG_CHANNEL not set');
            const username = String(b.username || 'Unknown').slice(0, 50);
            const displayName = String(b.displayName || username).slice(0, 50);
            const step = Number(b.step);
            const stepName = String(b.stepName || TRAINING_STEPS[step] || 'Unknown').slice(0, 50);
            const stoppedAt = Number.isInteger(step) && step >= 1 && step <= 4 ? `Step ${step} of 4 · ${stepName}` : stepName;
            const show = v => (v === null || v === undefined || v === '' ? '—' : String(v));
            const minutes = Number(b.minutesIn);

            const embed = new EmbedBuilder()
                .setTitle('Training drop-off')
                .setColor(0xE67E22)
                .addFields(
                    { name: 'Trainee', value: `[${displayName} (@${username})](https://www.roblox.com/users/${userId}/profile)`, inline: false },
                    { name: 'Stopped at', value: stoppedAt, inline: true },
                    { name: 'Reason', value: show(b.reason).slice(0, 200), inline: true },
                    { name: 'Time in training', value: Number.isFinite(minutes) ? `${minutes} min` : '—', inline: true },
                    { name: 'Drink attempts', value: show(b.drinkAttempts), inline: true },
                    { name: 'Troll attempts', value: show(b.trollAttempts), inline: true }
                )
                .setFooter({ text: 'Progress is saved for 24 hours, so they can rejoin and pick up where they left off' })
                .setTimestamp();

            const logChannel = await client.channels.fetch(TRAINING_LOG_CHANNEL);
            if (!logChannel?.isTextBased()) return console.error('[/training/dropoff] log channel not found');
            await logChannel.send({ embeds: [embed], allowedMentions: { parse: [] } });
        })().catch(err => console.error('[/training/dropoff] failed to post:', err.message));
    });

    // ========== XP AUTO-PROMOTION ENDPOINT ==========
    app.post('/staff-promote', async (req, res) => {
        try {
            const { secret, userId, username, displayName, fromRoleId, toRoleId, fromRank, toRank, xp } = req.body;

            if (secret !== EXPRESS_SECRET) {
                return res.status(401).json({ success: false, error: 'Unauthorized' });
            }

            if (!userId || !fromRoleId || !toRoleId) {
                return res.status(400).json({ success: false, error: 'Missing required fields' });
            }

            // Validate the promotion pair is allowed
            const allowedTo = ALLOWED_PROMOTIONS[parseInt(fromRoleId)];
            if (!allowedTo || allowedTo !== parseInt(toRoleId)) {
                console.warn(`[/staff-promote] Not allowed: ${fromRoleId} → ${toRoleId}`);
                res.status(200).json({ success: false, error: 'not_allowed' });
                await postPromoteLog(client, { userId, username, displayName, fromRank, toRank, xp, outcome: `⛔ Invalid promotion pair — fromRoleId \`${fromRoleId}\` → toRoleId \`${toRoleId}\` is not in ALLOWED_PROMOTIONS. **Manual rank may be needed.**`, color: 0xE74C3C });
                return;
            }

            // Verify current group rank matches fromRoleId before ranking
            const { getUserRankInGroup, setRank } = require('./commands/roblox');
            let currentRole;
            try {
                currentRole = await getUserRankInGroup(GROUP_ID, userId);
            } catch (err) {
                console.error(`[/staff-promote] getUserRankInGroup failed for ${userId}:`, err);
                res.status(200).json({ success: false, error: 'rank_check_failed' });
                await postPromoteLog(client, { userId, username, displayName, fromRank, toRank, xp, outcome: `⚠️ Roblox API error during rank check — player will retry. If this keeps appearing, **rank manually.**`, color: 0xE67E22 });
                return;
            }

            if (!currentRole) {
                res.status(200).json({ success: false, error: 'not_in_group' });
                await postPromoteLog(client, { userId, username, displayName, fromRank, toRank, xp, outcome: '❌ Not in group', color: 0xE74C3C });
                return;
            }

            if (currentRole.id !== parseInt(fromRoleId)) {
                console.warn(`[/staff-promote] Rank mismatch for ${userId}: expected ${fromRoleId}, got ${currentRole.id}`);
                res.status(200).json({ success: false, error: 'rank_changed' });
                await postPromoteLog(client, { userId, username, displayName, fromRank, toRank, xp, outcome: '⚠️ Rank mismatch — already changed', color: 0xE67E22 });
                return;
            }

            // Perform the rank-up
            const success = await setRank(GROUP_ID, userId, parseInt(toRoleId));

            // Respond to Lua immediately — async log + DM won't block it
            res.status(200).json({ success: success, error: success ? undefined : 'rank_failed' });

            if (success) {
                await postPromoteLog(client, { userId, username, displayName, fromRank, toRank, xp, outcome: '✅ Promoted successfully', color: 0xF1C40F });
            } else {
                await postPromoteLog(client, { userId, username, displayName, fromRank, toRank, xp, outcome: '❌ setRank failed — bot may lack permission', color: 0xE74C3C });
                return;
            }

            // ── DM the player via RoVer if they're linked ──
            try {
                const guild = await client.guilds.fetch(MAIN_GUILD_ID);
                const roverRes = await fetch(`https://registry.rover.link/api/guilds/${MAIN_GUILD_ID}/roblox-to-discord/${userId}`);
                if (roverRes.ok) {
                    const roverData = await roverRes.json();
                    const discordId = roverData?.discordId || roverData?.user?.id;
                    if (discordId) {
                        const member = await guild.members.fetch(discordId).catch(() => null);
                        if (member) {
                            await member.send(
                                `🎉 **Congratulations!** Your hard work in Kavià Café has paid off!\n` +
                                `You've been promoted from **${fromRank}** to **${toRank}** via the XP system.\n` +
                                `Keep it up! ☕`
                            ).catch(() => {});
                        }
                    }
                }
            } catch (dmErr) {
                console.error('[/staff-promote] RoVer DM failed:', dmErr);
            }

        } catch (err) {
            console.error('[/staff-promote] Unhandled error:', err);
            if (!res.headersSent) {
                return res.status(500).json({ success: false, error: 'Internal server error' });
            }
        }
    });

    // ========== STAFF EVENT LOG ENDPOINT ==========
    app.post('/staff-log', async (req, res) => {
        try {
            const { secret, kind, data } = req.body;

            if (secret !== EXPRESS_SECRET) {
                return res.status(401).json({ success: false, error: 'Unauthorized' });
            }

            // Respond immediately so Lua isn't waiting
            res.status(200).json({ success: true });

            // Weekly board events go to their own channel
            if (kind === 'weekly_board') {
                if (!WEEKLY_BOARD_CHANNEL) {
                    console.warn('[/staff-log] WEEKLY_BOARD_CHANNEL not set, skipping weekly_board');
                    return;
                }
                try {
                    const boardChannel = await client.channels.fetch(WEEKLY_BOARD_CHANNEL);
                    if (!boardChannel?.isTextBased()) return;

                    const embed = new EmbedBuilder()
                        .setTitle('🏆 Weekly XP Leaderboard')
                        .setColor(0x9B59B6)
                        .setDescription(data?.board || 'No data provided.')
                        .setFooter({ text: 'Kavià Café XP System • Weekly Reset' })
                        .setTimestamp();

                    await boardChannel.send({ embeds: [embed] });
                } catch (boardErr) {
                    console.error('[/staff-log] Failed to post weekly board:', boardErr);
                }
                return;
            }

            // All other events → STAFF_LOG_CHANNEL
            if (!STAFF_LOG_CHANNEL) {
                console.warn('[/staff-log] STAFF_LOG_CHANNEL not set, skipping log');
                return;
            }

            try {
                const logChannel = await client.channels.fetch(STAFF_LOG_CHANNEL);
                if (!logChannel?.isTextBased()) return;

                let embed;

                switch (kind) {
                    case 'shift_start': {
                        embed = new EmbedBuilder()
                            .setTitle('🟢 Shift Started')
                            .setColor(0x2ECC71)
                            .addFields(
                                { name: '👤 Player',    value: `${data?.displayName || data?.username} (\`${data?.username}\`)`, inline: false },
                                { name: '🆔 Roblox ID', value: `\`${data?.userId}\``, inline: true },
                                { name: '📍 Server',    value: data?.placeId ? `Place \`${data.placeId}\`` : 'Unknown', inline: true }
                            )
                            .setFooter({ text: 'Kavià Café XP System • Shift Log' })
                            .setTimestamp();
                        break;
                    }
                    case 'shift_end': {
                        embed = new EmbedBuilder()
                            .setTitle('🔴 Shift Ended')
                            .setColor(0xE74C3C)
                            .addFields(
                                { name: '👤 Player',       value: `${data?.displayName || data?.username} (\`${data?.username}\`)`, inline: false },
                                { name: '🆔 Roblox ID',    value: `\`${data?.userId}\``, inline: true },
                                { name: '⏱️ Duration',     value: data?.duration ? `${data.duration} min` : 'Unknown', inline: true },
                                { name: '✨ XP Earned',    value: `${data?.xpEarned ?? 0}`, inline: true },
                                { name: '📊 Total XP',     value: `${data?.totalXp ?? 'N/A'}`, inline: true }
                            )
                            .setFooter({ text: 'Kavià Café XP System • Shift Log' })
                            .setTimestamp();
                        break;
                    }
                    case 'xp_gain': {
                        embed = new EmbedBuilder()
                            .setTitle('✨ XP Gained')
                            .setColor(0x3498DB)
                            .addFields(
                                { name: '👤 Player',    value: `${data?.displayName || data?.username} (\`${data?.username}\`)`, inline: false },
                                { name: '🆔 Roblox ID', value: `\`${data?.userId}\``, inline: true },
                                { name: '➕ XP',        value: `+${data?.amount ?? 0}`, inline: true },
                                { name: '📊 Total XP',  value: `${data?.totalXp ?? 'N/A'}`, inline: true },
                                { name: '📝 Reason',    value: data?.reason || 'Shift', inline: false }
                            )
                            .setFooter({ text: 'Kavià Café XP System • XP Log' })
                            .setTimestamp();
                        break;
                    }
                    default: {
                        embed = new EmbedBuilder()
                            .setTitle(`📋 Staff Event: ${kind}`)
                            .setColor(0x95A5A6)
                            .setDescription('```json\n' + JSON.stringify(data, null, 2).slice(0, 1800) + '\n```')
                            .setFooter({ text: 'Kavià Café XP System • Event Log' })
                            .setTimestamp();
                        break;
                    }
                }

                if (embed) await logChannel.send({ embeds: [embed] });

            } catch (logErr) {
                console.error('[/staff-log] Failed to post log embed:', logErr);
            }

        } catch (err) {
            console.error('[/staff-log] Unhandled error:', err);
            if (!res.headersSent) {
                return res.status(500).json({ success: false, error: 'Internal server error' });
            }
        }
    });

    // ========== ROBLOX SESSION API ==========
    function requireRobloxKey(req, res, next) {
        const apiKey = process.env.ROBLOX_API_KEY;
        if (!apiKey) return next();
        const provided = req.headers['x-api-key'] || req.query.key;
        if (provided !== apiKey) return res.status(401).json({ error: 'Unauthorized' });
        next();
    }

    function getEasternOffsetHours(utcDate) {
        const year = utcDate.getUTCFullYear();
        function nthSun(y, mo, nth) {
            let count = 0;
            const d = new Date(Date.UTC(y, mo, 1));
            while (d.getUTCMonth() === mo) {
                if (d.getUTCDay() === 0) { count++; if (count === nth) break; }
                d.setUTCDate(d.getUTCDate() + 1);
            }
            d.setUTCHours(6, 0, 0, 0);
            return d;
        }
        const dstStart = nthSun(year, 2, 2);
        const dstEnd   = nthSun(year, 10, 1);
        if (utcDate >= dstStart && utcDate < dstEnd) return 4;
        return 5;
    }

    function sessionTimeToUTC(timeStr, dayLabel, weekStartStr) {
        const estPart   = timeStr.split('|')[0].trim();
        const cleanTime = estPart.replace('EST','').replace('EDT','').trim();
        const [timePart, period] = cleanTime.split(' ');
        let [hours, minutes] = timePart.split(':').map(Number);
        if (period === 'PM' && hours !== 12) hours += 12;
        if (period === 'AM' && hours === 12) hours = 0;
        const DAYS = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
        const [y, m, d] = weekStartStr.split('-').map(Number);
        const monday  = new Date(Date.UTC(y, m - 1, d));
        const dayIdx  = DAYS.indexOf(dayLabel);
        const dayDate = new Date(monday.getTime() + dayIdx * 86400 * 1000);
        const probe   = new Date(Date.UTC(dayDate.getUTCFullYear(), dayDate.getUTCMonth(), dayDate.getUTCDate(), 0, 0, 0));
        const offset  = getEasternOffsetHours(probe);
        return new Date(Date.UTC(dayDate.getUTCFullYear(), dayDate.getUTCMonth(), dayDate.getUTCDate(), hours + offset, minutes, 0, 0));
    }

    function getCurrentWeekStart() {
        const now = new Date();
        const etOffset  = getEasternOffsetHours(now);
        const etMs      = now.getTime() - etOffset * 3600 * 1000;
        const etNow     = new Date(etMs);
        const daysFromMon = (etNow.getUTCDay() + 6) % 7;
        const mon = new Date(etMs - daysFromMon * 86400 * 1000);
        return `${mon.getUTCFullYear()}-${String(mon.getUTCMonth()+1).padStart(2,'0')}-${String(mon.getUTCDate()).padStart(2,'0')}`;
    }

    app.get('/api/sessions/upcoming', requireRobloxKey, async (req, res) => {
        try {
            const weekStart = getCurrentWeekStart();
            const now = new Date();
            const sessions = await Session.find({ weekStart, status: { $in: ['pending', 'approved', 'active'] } });
            const result = [];
            for (const s of sessions) {
                if (!s.scheduledDay || !s.time) continue;
                const sessionUTC = sessionTimeToUTC(s.time, s.scheduledDay, s.weekStart || weekStart);
                const minutesUntil = (sessionUTC - now) / 60000;
                if (minutesUntil < -60 || minutesUntil > 1440) continue;
                const link = await RobloxLink.findOne({ discordId: s.hostId });
                if (!link) continue;
                result.push({
                    sessionId:      s._id.toString(),
                    robloxUserId:   link.robloxUserId,
                    robloxUsername: link.robloxUsername,
                    hostDiscordId:  s.hostId,
                    sessionTime:    sessionUTC.toISOString(),
                    day:            s.scheduledDay,
                    timeLabel:      s.time.split('|')[0].trim(),
                    minutesUntil:   Math.round(minutesUntil),
                    shiftType:      s.shiftType || 'Regular Shift',
                });
            }
            res.json(result);
        } catch (err) {
            console.error('[roblox-api] /upcoming error:', err);
            res.status(500).json({ error: 'Internal server error' });
        }
    });

    app.post('/api/sessions/:id/status', requireRobloxKey, async (req, res) => {
        try {
            const { action, robloxUserId } = req.body;
            if (!action || !robloxUserId) return res.status(400).json({ error: 'Missing action or robloxUserId' });
            const session = await Session.findById(req.params.id);
            if (!session) return res.status(404).json({ error: 'Session not found' });
            const link = await RobloxLink.findOne({ robloxUserId: String(robloxUserId) });
            if (!link || link.discordId !== session.hostId) return res.status(403).json({ error: 'Not the session host' });

            const timeLabel = session.time.split('|')[0].trim();

            async function dmHost(embedData) {
                try {
                    const user = await client.users.fetch(session.hostId);
                    await user.send({ embeds: [embedData] });
                } catch {}
            }

if (action === 'ready') {
                session.status = 'active';
                await session.save();
                await dmHost({ color: 0x57F287, title: '🟢 Session Confirmed', description: `You confirmed ready in-game! Your **${session.shiftType || 'Regular Shift'}** is now active.`, fields: [{ name: 'Time', value: timeLabel, inline: true }], footer: { text: 'Kavià Café Session System' }, timestamp: new Date().toISOString() });
                return res.json({ ok: true });
            }

            if (action === 'delay') {
                session.delayMinutes = (session.delayMinutes || 0) + 15;
                await session.save();
                await dmHost({ color: 0xFEE75C, title: '⏳ Session Delayed', description: `Your session has been delayed by **${session.delayMinutes} minutes total**.`, fields: [{ name: 'Original Time', value: timeLabel, inline: true }], footer: { text: 'Kavià Café Session System' }, timestamp: new Date().toISOString() });
                return res.json({ ok: true });
            }

            if (action === 'cancel') {
                session.status = 'cancelled';
                await session.save();
                await dmHost({ color: 0xED4245, title: '❌ Session Cancelled', description: `Your session at **${timeLabel}** has been cancelled.`, footer: { text: 'Kavià Café Session System' }, timestamp: new Date().toISOString() });
                return res.json({ ok: true });
            }

            if (action === 'finish') {
                // Mark finished and trigger the same flow as ses_finished_ button in Discord
                await Session.findByIdAndUpdate(req.params.id, { status: 'finished' });
                await dmHost({ color: 0x57F287, title: '🏁 Session Finished', description: `Your **${session.shiftType || 'Regular Shift'}** at **${timeLabel}** has been marked as finished. Great job!`, footer: { text: 'Kavià Café Session System' }, timestamp: new Date().toISOString() });
                return res.json({ ok: true });
            }

            if (action === 'extend') {
                // Host is still going — do nothing, bot will re-check in 25 min via sendFinishCheck
                return res.json({ ok: true, message: 'Session extended' });
            }

            return res.status(400).json({ error: 'Unknown action' });
        } catch (err) {
            console.error('[roblox-api] /status error:', err);
            res.status(500).json({ error: 'Internal server error' });
        }
    });

    // ========== HEALTH CHECK ==========
    app.get('/health', (req, res) => {
        res.status(200).json({ status: 'ok', bot: client.user?.tag || 'not ready' });
    });

    // ========== STAFF DASHBOARD WEBSITE (dashboard/) ==========
    // Login with Discord → applications, staff records and every command. Uses /, /login, /callback,
    // /logout, /brand and /dapi/* only — the game routes above are untouched.
    try { require('./dashboard/server')(app, client); }
    catch (err) { console.error('❌ Staff dashboard failed to start:', err); }

    const PORT = process.env.PORT || 3000;
    app.listen(PORT, '0.0.0.0', (err) => {
        if (err) {
            console.error('❌ Express failed to start:', err);
        } else {
            console.log(`✅ Express server running on port ${PORT}`);
        }
    });

    return app;
}

// Grey link button to the player's Roblox profile (shown on interview + training logs)
function robloxProfileButton(userId) {
    return new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Roblox Profile').setEmoji('👤')
        .setURL(`https://www.roblox.com/users/${userId}/profile`);
}

// ========== RANK BUTTON HANDLER ==========
async function handleRankButton(interaction, client) {
    const isInterview = interaction.customId.startsWith('rank_interview_');
    const isTraining  = interaction.customId.startsWith('rank_training_');
    if (!isInterview && !isTraining) return false;

    const prefix        = isInterview ? 'rank_interview_' : 'rank_training_';
    const rankId        = isInterview ? TRAINEE_RANK_ID : parseInt(BARISTA_RANK_ID);
    const rankLabel     = isInterview ? 'Trainee' : 'Junior Barista';
    const withoutPrefix = interaction.customId.replace(prefix, '');
    const firstUnderscore = withoutPrefix.indexOf('_');
    const userId   = withoutPrefix.substring(0, firstUnderscore);
    const username = withoutPrefix.substring(firstUnderscore + 1);

    await interaction.deferReply({ ephemeral: true }).catch(() => {});

    try {
        const mainGuild = await client.guilds.fetch(MAIN_GUILD_ID);
        const member = await mainGuild.members.fetch(interaction.user.id).catch(() => null);
        if (!member || !member.roles.cache.has(REQUIRED_ROLE_ID)) {
            await interaction.editReply({ content: '❌ You do not have permission to rank users.' });
            return true;
        }
    } catch {
        await interaction.editReply({ content: '❌ Permission check failed.' });
        return true;
    }

    try {
        const { setRank } = require('./commands/roblox');
        const success = await setRank(GROUP_ID, userId, rankId);
        const oldEmbed = interaction.message.embeds[0];

        if (success) {
            const updatedEmbed = EmbedBuilder.from(oldEmbed)
                .setColor(0x2ECC71)
                .spliceFields(isInterview ? 5 : 3, 1, {
                    name: '🏷️ Ranking Status',
                    value: `✅ Ranked to **${rankLabel}** by ${interaction.user.tag}`,
                    inline: false
                });
            await interaction.message.edit({ embeds: [updatedEmbed], components: [new ActionRowBuilder().addComponents(robloxProfileButton(userId))] });
            await interaction.editReply({ content: `✅ Successfully ranked **${username}** to ${rankLabel}!` });
            console.log(`✅ Ranked ${username} (${userId}) to rank ${rankId}`);
        } else {
            // Keep a Retry button on the log (e.g. after updating an expired Roblox cookie) and count the tries
            const prevStatus = oldEmbed.fields?.[isInterview ? 5 : 3]?.value || '';
            const tries = (parseInt(prevStatus.match(/\((\d+) tr/)?.[1] || '0', 10) || 0) + 1;
            const updatedEmbed = EmbedBuilder.from(oldEmbed)
                .setColor(0xE74C3C)
                .spliceFields(isInterview ? 5 : 3, 1, {
                    name: '🏷️ Ranking Status',
                    value: `❌ Ranking failed (${tries} tr${tries === 1 ? 'y' : 'ies'}) — last tried by ${interaction.user.tag}\nIf the bot's Roblox cookie expired, update it in Railway, then press **Retry Rank**.`,
                    inline: false
                });
            const retryRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(interaction.customId).setLabel('Retry Rank').setEmoji('🔁').setStyle(ButtonStyle.Primary),
                robloxProfileButton(userId));
            await interaction.message.edit({ embeds: [updatedEmbed], components: [retryRow] });
            await interaction.editReply({ content: `❌ Failed to rank **${username}**. They may not be in the group or the bot lacks permission.` });
        }

    } catch (err) {
        console.error('Error ranking user:', err);
        await interaction.editReply({ content: '❌ Error occurred while ranking.' });
    }

    return true;
}

module.exports = { createServer, handleRankButton };