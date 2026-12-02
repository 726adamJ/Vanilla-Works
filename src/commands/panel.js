const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const {
  panelEmbed,
  panelButtons,
  managementPanelEmbed,
  managementPanelButtons
} = require('../utils/embeds');
const { db } = require('../database');
const { hasManagementRole } = require('../utils/permissions');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('panel')
    .setDescription('Create or update staff / management panels')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand(sub =>
      sub.setName('create')
        .setDescription('Create the permanent Staff PR Panel in this channel')
    )
    .addSubcommand(sub =>
      sub.setName('update')
        .setDescription('Update the existing Staff PR Panel message')
    )
    .addSubcommand(sub =>
      sub.setName('management')
        .setDescription('Create the Management Control Panel in this channel')
    ),

  async execute(interaction) {
    if (!hasManagementRole(interaction.member) && !interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({
        content: 'Only administrators/management can manage panels.',
        flags: MessageFlags.Ephemeral
      });
    }

    const sub = interaction.options.getSubcommand();

    if (sub === 'create') {
      const embed = panelEmbed();
      const components = panelButtons();
      const msg = await interaction.channel.send({ embeds: [embed], components });

      db.prepare(`
        INSERT OR REPLACE INTO panel (guild_id, channel_id, message_id)
        VALUES (?, ?, ?)
      `).run(interaction.guildId, interaction.channelId, msg.id);

      require('../database').setConfig('panel_channel', interaction.channelId);

      return interaction.reply({
        content: 'Staff PR Panel created (includes **Make a Complaint**).',
        flags: MessageFlags.Ephemeral
      });
    }

    if (sub === 'update') {
      const row = db.prepare('SELECT * FROM panel WHERE guild_id = ?').get(interaction.guildId);
      if (!row) {
        return interaction.reply({
          content: 'No panel found. Use `/panel create` first.',
          flags: MessageFlags.Ephemeral
        });
      }
      try {
        const channel = await interaction.client.channels.fetch(row.channel_id);
        const msg = await channel.messages.fetch(row.message_id);
        await msg.edit({ embeds: [panelEmbed()], components: panelButtons() });
        return interaction.reply({ content: 'Staff panel updated.', flags: MessageFlags.Ephemeral });
      } catch {
        return interaction.reply({
          content: 'Failed to update panel. Use `/panel create` again.',
          flags: MessageFlags.Ephemeral
        });
      }
    }

    if (sub === 'management') {
      const embed = managementPanelEmbed();
      const components = managementPanelButtons();
      const msg = await interaction.channel.send({ embeds: [embed], components });

      require('../database').setConfig('mgmt_panel_channel', interaction.channelId);
      require('../database').setConfig('mgmt_panel_message', msg.id);

      return interaction.reply({
        content: 'Management Control Panel created in this channel.',
        flags: MessageFlags.Ephemeral
      });
    }
  }
};
