const {
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle
} = require('discord.js');
const { hasStaffRole, hasManagementRole, canApproveRequests } = require('../utils/permissions');
const { baseEmbed, dmEmbed, SUCCESS_COLOR, WARNING_COLOR, statusColor } = require('../utils/embeds');
const { generateComplaintId } = require('../utils/ids');

function matches(interaction) {
  const id = interaction.customId || '';
  return (
    id === 'pr_make_complaint' ||
    id === 'modal_complaint' ||
    id.startsWith('complaint_investigate_') ||
    id.startsWith('complaint_close_') ||
    id.startsWith('modal_complaint_close_')
  );
}

async function tryHandle(interaction, client) {
  if (!matches(interaction)) return false;

  try {
    if (interaction.isButton() && interaction.customId === 'pr_make_complaint') {
      if (!hasStaffRole(interaction.member)) {
        await interaction.reply({ content: 'You do not have permission.', flags: MessageFlags.Ephemeral });
        return true;
      }
      const modal = new ModalBuilder().setCustomId('modal_complaint').setTitle('Make a Complaint');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('subject')
            .setLabel('Complaint Subject')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setPlaceholder('Staff misconduct, other issue, etc.')
            .setMaxLength(150)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('incident_date')
            .setLabel('Date of Incident')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setPlaceholder('e.g. 02/12/2026')
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('details')
            .setLabel('What Happened (in detail)')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setMaxLength(3500)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('evidence')
            .setLabel('Evidence (links, optional)')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false)
            .setPlaceholder('Image/video links, message links, etc.')
            .setMaxLength(1000)
        )
      );
      await interaction.showModal(modal);
      return true;
    }

    if (interaction.isModalSubmit() && interaction.customId === 'modal_complaint') {
      await handleComplaintSubmit(interaction, client);
      return true;
    }

    if (interaction.isButton() && interaction.customId.startsWith('complaint_investigate_')) {
      await handleInvestigate(interaction, client);
      return true;
    }

    if (interaction.isButton() && interaction.customId.startsWith('complaint_close_')) {
      const cmpId = interaction.customId.replace('complaint_close_', '');
      if (!canApproveRequests(interaction.member) && !hasManagementRole(interaction.member)) {
        await interaction.reply({ content: 'Only management can close investigations.', flags: MessageFlags.Ephemeral });
        return true;
      }
      const modal = new ModalBuilder()
        .setCustomId('modal_complaint_close_' + cmpId)
        .setTitle('Close Investigation');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('outcome')
            .setLabel('Outcome / Reason (required)')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setMaxLength(1500)
            .setPlaceholder('Explain the investigation outcome...')
        )
      );
      await interaction.showModal(modal);
      return true;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith('modal_complaint_close_')) {
      await handleClose(interaction, client);
      return true;
    }
  } catch (e) {
    console.error('complaints handler:', e);
    try {
      const payload = { content: 'Complaint action failed: ' + (e.message || 'error'), flags: MessageFlags.Ephemeral };
      if (interaction.replied || interaction.deferred) await interaction.followUp(payload);
      else await interaction.reply(payload);
    } catch {}
  }
  return true;
}

function ensureComplaintsTable(db) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS complaints (' +
      'id TEXT PRIMARY KEY,' +
      'submitter_id TEXT NOT NULL,' +
      'subject TEXT NOT NULL,' +
      'incident_date TEXT NOT NULL,' +
      'details TEXT NOT NULL,' +
      'evidence TEXT,' +
      "status TEXT NOT NULL DEFAULT 'pending'," +
      'manager_id TEXT,' +
      'outcome TEXT,' +
      "created_at TEXT DEFAULT (datetime('now'))," +
      'updated_at TEXT,' +
      'closed_at TEXT,' +
      'message_id TEXT,' +
      'channel_id TEXT)'
  );
}

async function handleComplaintSubmit(interaction, client) {
  const { db, getConfig } = require('../database');
  ensureComplaintsTable(db);

  const subject = interaction.fields.getTextInputValue('subject').trim();
  const incidentDate = interaction.fields.getTextInputValue('incident_date').trim();
  const details = interaction.fields.getTextInputValue('details').trim();
  const evidence = (interaction.fields.getTextInputValue('evidence') || '').trim() || null;

  const cmpId = generateComplaintId();
  const userId = interaction.user.id;

  db.prepare(
    'INSERT INTO complaints (id, submitter_id, subject, incident_date, details, evidence, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(cmpId, userId, subject, incidentDate, details, evidence, 'pending');

  const channelId = getConfig('complaint_channel') || getConfig('approval_channel');
  if (!channelId) {
    return interaction.reply({
      content: 'Complaint channel is not configured. Ask management to set it with `/config set`.',
      flags: MessageFlags.Ephemeral
    });
  }

  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel) {
    return interaction.reply({ content: 'Could not find the complaint channel.', flags: MessageFlags.Ephemeral });
  }

  const embed = baseEmbed()
    .setColor(statusColor('pending'))
    .setTitle('New Staff Complaint')
    .setDescription('**Complaint ID:** `' + cmpId + '`\n**Status:** Pending Review')
    .addFields(
      { name: 'Submitted by', value: '<@' + userId + '> (`' + userId + '`)', inline: false },
      { name: 'Subject', value: subject, inline: true },
      { name: 'Date of Incident', value: incidentDate, inline: true },
      { name: 'What Happened', value: details.slice(0, 1024) }
    );

  if (evidence) embed.addFields({ name: 'Evidence', value: evidence.slice(0, 1024) });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('complaint_investigate_' + cmpId)
      .setLabel('Put under investigation')
      .setStyle(ButtonStyle.Primary)
      .setEmoji('🔎')
  );

  const pingRole = getConfig('complaint_ping_role');
  const content = pingRole ? '<@&' + pingRole + '>' : null;
  const msg = await channel.send({ content, embeds: [embed], components: [row] });
  db.prepare('UPDATE complaints SET message_id = ?, channel_id = ? WHERE id = ?').run(msg.id, channel.id, cmpId);

  await interaction.reply({
    embeds: [
      dmEmbed(
        'Complaint Submitted',
        'Your complaint **' + cmpId + '** has been sent to management.\nSubject: **' + subject + '**',
        WARNING_COLOR
      )
    ],
    flags: MessageFlags.Ephemeral
  });

  try {
    const user = await client.users.fetch(userId);
    await user.send({
      embeds: [
        dmEmbed(
          'Complaint Received',
          'We received your complaint **' + cmpId + '**. Management will review it shortly.',
          WARNING_COLOR
        )
      ]
    });
  } catch {}
}

async function handleInvestigate(interaction, client) {
  const { db } = require('../database');
  ensureComplaintsTable(db);

  if (!canApproveRequests(interaction.member) && !hasManagementRole(interaction.member)) {
    return interaction.reply({ content: 'Only management can update complaint status.', flags: MessageFlags.Ephemeral });
  }

  const cmpId = interaction.customId.replace('complaint_investigate_', '');
  const row = db.prepare('SELECT * FROM complaints WHERE id = ?').get(cmpId);
  if (!row) return interaction.reply({ content: 'Complaint not found.', flags: MessageFlags.Ephemeral });
  if (row.status === 'closed') {
    return interaction.reply({ content: 'This complaint is already closed.', flags: MessageFlags.Ephemeral });
  }
  if (row.status === 'investigating') {
    return interaction.reply({ content: 'Already under investigation.', flags: MessageFlags.Ephemeral });
  }

  db.prepare(
    'UPDATE complaints SET status = ?, manager_id = ?, updated_at = datetime(?) WHERE id = ?'
  ).run('investigating', interaction.user.id, 'now', cmpId);

  // Use simpler update
  db.prepare("UPDATE complaints SET status = 'investigating', manager_id = ? WHERE id = ?").run(
    interaction.user.id,
    cmpId
  );

  const embed = baseEmbed()
    .setColor(statusColor('investigating'))
    .setTitle('Complaint — Under Investigation')
    .setDescription(
      '**Complaint ID:** `' +
        cmpId +
        '`\n**Status:** Under Investigation\n**Opened by:** <@' +
        interaction.user.id +
        '>'
    )
    .addFields(
      { name: 'Submitted by', value: '<@' + row.submitter_id + '>', inline: true },
      { name: 'Subject', value: row.subject, inline: true },
      { name: 'Date of Incident', value: row.incident_date, inline: true },
      { name: 'What Happened', value: (row.details || '').slice(0, 1024) }
    );
  if (row.evidence) embed.addFields({ name: 'Evidence', value: row.evidence.slice(0, 1024) });

  const rowBtns = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('complaint_close_' + cmpId)
      .setLabel('Investigation Closed')
      .setStyle(ButtonStyle.Success)
      .setEmoji('✅')
  );

  await interaction.update({ embeds: [embed], components: [rowBtns] });

  try {
    const user = await client.users.fetch(row.submitter_id);
    await user.send({
      embeds: [
        dmEmbed(
          'Complaint Acknowledged — Investigation Opened',
          'Your complaint **' +
            cmpId +
            '** has been acknowledged.\n\nWe are now **investigating** this matter. You will be notified when the investigation is closed.',
          WARNING_COLOR
        )
      ]
    });
  } catch {}
}

async function handleClose(interaction, client) {
  const { db } = require('../database');
  ensureComplaintsTable(db);

  if (!canApproveRequests(interaction.member) && !hasManagementRole(interaction.member)) {
    return interaction.reply({ content: 'Only management can close investigations.', flags: MessageFlags.Ephemeral });
  }

  const cmpId = interaction.customId.replace('modal_complaint_close_', '');
  const outcome = interaction.fields.getTextInputValue('outcome').trim();
  const row = db.prepare('SELECT * FROM complaints WHERE id = ?').get(cmpId);
  if (!row) return interaction.reply({ content: 'Complaint not found.', flags: MessageFlags.Ephemeral });
  if (row.status === 'closed') {
    return interaction.reply({ content: 'Already closed.', flags: MessageFlags.Ephemeral });
  }

  db.prepare(
    "UPDATE complaints SET status = 'closed', outcome = ?, manager_id = ?, closed_at = datetime('now') WHERE id = ?"
  ).run(outcome, interaction.user.id, cmpId);

  const embed = baseEmbed()
    .setColor(statusColor('closed'))
    .setTitle('Complaint — Investigation Closed')
    .setDescription(
      '**Complaint ID:** `' +
        cmpId +
        '`\n**Status:** Closed\n**Closed by:** <@' +
        interaction.user.id +
        '>'
    )
    .addFields(
      { name: 'Submitted by', value: '<@' + row.submitter_id + '>', inline: true },
      { name: 'Subject', value: row.subject, inline: true },
      { name: 'Outcome', value: outcome.slice(0, 1024) }
    );

  try {
    if (row.channel_id && row.message_id) {
      const channel = await client.channels.fetch(row.channel_id).catch(() => null);
      if (channel) {
        const msg = await channel.messages.fetch(row.message_id).catch(() => null);
        if (msg) await msg.edit({ embeds: [embed], components: [] });
      }
    }
  } catch (e) {
    console.error('complaint close message edit:', e.message);
  }

  await interaction.reply({
    content: 'Investigation **' + cmpId + '** closed. Complainant notified.',
    flags: MessageFlags.Ephemeral
  });

  try {
    const user = await client.users.fetch(row.submitter_id);
    await user.send({
      embeds: [
        dmEmbed(
          'Investigation Closed',
          'Your complaint **' +
            cmpId +
            '** has been investigated and the case is now **closed**.\n\n**Outcome:**\n' +
            outcome,
          SUCCESS_COLOR
        )
      ]
    });
  } catch {}
}

module.exports = { tryHandle, matches, ensureComplaintsTable };
