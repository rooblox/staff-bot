const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { StaffRecord } = require('../db');
const { canDiscipline, getStaffRank, deliverPunishment } = require('./strike');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('terminate')
    .setDescription('Terminate a staff member')
    .addUserOption(option =>
      option.setName('user')
        .setDescription('Staff member to terminate')
        .setRequired(true))
    .addStringOption(option =>
      option.setName('reason')
        .setDescription('Reason for termination')
        .setRequired(true))
    .addStringOption(option =>
      option.setName('rank')
        .setDescription('Their rank (leave blank and the bot fills it in)')
        .setRequired(false))
    .addStringOption(option =>
      option.setName('proof')
        .setDescription('Proof (optional)')
        .setRequired(false)),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true }).catch(() => {});

    try {
      const logChannelID = process.env.LOG_CHANNEL_ID;
      const user = interaction.options.getUser('user');
      const gate = await canDiscipline(interaction, user);
      if (!gate.ok) return interaction.editReply({ content: gate.msg });
      const rank = interaction.options.getString('rank') || await getStaffRank(interaction.client, user.id);
      const reason = interaction.options.getString('reason');
      const proof = interaction.options.getString('proof') || 'Not provided';

      let record = await StaffRecord.findById(user.id);
      if (!record) {
        record = new StaffRecord({ _id: user.id, rank, strikes: [], terminations: [], blacklists: [], warnings: [] });
      }

      record.rank = rank;
      record.terminations.push({
        reason,
        date: new Date().toISOString(),
        addedBy: { id: interaction.user.id, username: interaction.user.username },
        proof,
        removed: false
      });

      const entry = record.terminations[record.terminations.length - 1];
      await deliverPunishment(interaction.client, {
        type: 'termination', target: user, record, entry, presidential: gate.presidential,
        dm: `# 📢 Termination Notice\n\nGreetings, ${user},\n\nWe regret to inform you that you have been **terminated** from **Kavià Café**.\n\n> 🗒️ Reason: **${reason}**\n\n*Signed,*\n**${interaction.user.username}**\n|| ***Human Resources Department***`,
        embed: new EmbedBuilder()
          .setTitle('⚡ Staff Terminated')
          .setDescription('A staff member has been terminated.')
          .setColor(0xE74C3C)
          .addFields(
            { name: '👮 Staff User', value: interaction.user.username },
            { name: '⚡ Staff Member Terminated', value: `${user.username} (<@${user.id}>)` },
            { name: '🏷️ Rank', value: rank },
            { name: '📝 Reason', value: reason.slice(0, 1024) },
            { name: '📎 Proof', value: proof.slice(0, 1024) })
          .setFooter({ text: 'Human Resources Department' })
          .setTimestamp(),
      });

      await interaction.editReply({ content: `✅ ${user.tag} has been terminated.` });

    } catch (err) {
      console.error('Error in /terminate command:', err);
      try { await interaction.editReply({ content: '❌ Error running command.' }); } catch {}
    }
  }
};