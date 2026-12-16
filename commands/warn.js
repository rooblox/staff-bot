const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { StaffRecord } = require('../db');
const { canDiscipline, getStaffRank, ordinal, WARNINGS_BEFORE_STRIKE, deliverPunishment } = require('./strike');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('warn')
        .setDescription('Give a staff member (or Presidential member) an official warning')
        .addUserOption(option => option.setName('user').setDescription('Who to warn').setRequired(true))
        .addStringOption(option => option.setName('reason').setDescription('Reason for the warning').setRequired(true))
        .addStringOption(option => option.setName('proof').setDescription('Proof (optional)').setRequired(false)),

    async execute(interaction) {
        await interaction.deferReply({ flags: 64 }).catch(() => {});
        try {
            const user = interaction.options.getUser('user');
            const reason = interaction.options.getString('reason');
            const proof = interaction.options.getString('proof') || 'Not provided';

            const gate = await canDiscipline(interaction, user);
            if (!gate.ok) return interaction.editReply({ content: gate.msg });

            const rank = await getStaffRank(interaction.client, user.id);
            let record = await StaffRecord.findById(user.id);
            if (!record) record = new StaffRecord({ _id: user.id, rank, strikes: [], terminations: [], blacklists: [], warnings: [] });
            record.rank = rank;
            record.warnings = record.warnings || [];
            record.warnings.push({ reason, proof, date: new Date().toISOString(), addedBy: { id: interaction.user.id, username: interaction.user.username }, removed: false });
            const active = record.warnings.filter(w => !w.removed).length;

            const entry = record.warnings[record.warnings.length - 1];
            const reached = active >= WARNINGS_BEFORE_STRIKE;
            await deliverPunishment(interaction.client, {
                type: 'warning', target: user, record, entry, presidential: gate.presidential,
                dm: `# ⚠️ Warning notice\n\nHi ${user},\n\nYou've received an official **warning** at **Kavià Café**. This is your **${ordinal(active)} active warning**.\n\n> 🗒️ *Reason:* **${reason}**\n\n` +
                    `A warning isn't a strike, but **${WARNINGS_BEFORE_STRIKE} active warnings** can lead to one.`,
                embed: new EmbedBuilder()
                    .setTitle(gate.presidential ? '⚠️ Presidential Warning Issued' : '⚠️ Staff Warning Issued')
                    .setDescription(reached
                        ? `**${user.username}** now has **${active} active warnings**. Leadership may want to issue a strike.`
                        : 'A warning has been issued to a staff member.')
                    .setColor(reached ? 0xE67E22 : 0xF1C40F)
                    .addFields(
                        { name: '👮 Staff User', value: interaction.user.username },
                        { name: '⚡ Warned Member', value: `${user.username} (<@${user.id}>)` },
                        { name: '🏷️ Rank', value: rank },
                        { name: '📝 Reason', value: reason.slice(0, 1024) },
                        { name: '📊 Active Warnings', value: `${active} / ${WARNINGS_BEFORE_STRIKE}` },
                        { name: '📎 Proof', value: proof.slice(0, 1024) })
                    .setFooter({ text: 'Human Resources Department' }).setTimestamp(),
                // Suggest a strike — never issues one by itself
                extraComponents: reached ? [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`disc_warnstrike_${user.id}`).setLabel('Strike them').setEmoji('🛑').setStyle(ButtonStyle.Danger))] : [],
            });

            await interaction.editReply({ content: `✅ ${user.tag} (**${rank}**) has been warned — **${active}** active warning${active === 1 ? '' : 's'}.` +
                (reached ? `\n⚠️ That's **${WARNINGS_BEFORE_STRIKE}+** — a **🛑 Strike them** button was posted in the log if leadership wants to strike.` : '') });
        } catch (err) {
            console.error('Error in /warn command:', err);
            try { await interaction.editReply({ content: '❌ Error running command.' }); } catch {}
        }
    },
};
