const {
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder
} = require('discord.js');
const { hasManagementRole } = require('../utils/permissions');
const {
  baseEmbed,
  dmEmbed,
  SUCCESS_COLOR,
  WARNING_COLOR,
  DANGER_COLOR,
  INFO_COLOR
} = require('../utils/embeds');
const { generateCaseId } = require('../utils/ids');

function matches(interaction) {
  const id = interaction.customId || '';
  return (
    id.startsWith('mgmt_') ||
    id === 'modal_create_case' ||
    id === 'modal_mgmt_warn' ||
    id === 'modal_mgmt_invest' ||
    id === 'modal_mgmt_regular' ||
    id === 'select_view_case'
  );
}

async function tryHandle(interaction, client) {
  if (!matches(interaction)) return false;

  try {
    if (interaction.isButton()) {
      if (!hasManagementRole(interaction.member)) {
        await interaction.reply({
          content: 'Only management can use the management panel.',
          flags: MessageFlags.Ephemeral
        });
        return true;
      }

      const id = interaction.customId;

      if (id === 'mgmt_create_case') {
        const modal = new ModalBuilder().setCustomId('modal_create_case').setTitle('Create a Case');
        modal.addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('case_name')
              .setLabel('Case Name')
              .setStyle(TextInputStyle.Short)
              .setRequired(true)
              .setMaxLength(120)
          ),
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('info')
              .setLabel('Case Information')
              .setStyle(TextInputStyle.Paragraph)
              .setRequired(true)
              .setMaxLength(3500)
          ),
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('evidence')
              .setLabel('Evidence (optional)')
              .setStyle(TextInputStyle.Paragraph)
              .setRequired(false)
              .setMaxLength(1000)
          )
        );
        await interaction.showModal(modal);
        return true;
      }

      if (id === 'mgmt_view_case') {
        await handleViewCaseList(interaction);
        return true;
      }

      if (id === 'mgmt_reset_tracking') {
        const { setConfig } = require('../database');
        const now = new Date().toISOString();
        setConfig('tracking_reset_at', now);
        setConfig('last_weekly_report', '');
        await interaction.reply({
          embeds: [
            baseEmbed()
              .setColor(SUCCESS_COLOR)
              .setTitle('Tracking Reset')
              .setDescription(
                'Tracking has been reset.\n**New period starts:** <t:' +
                  Math.floor(Date.now() / 1000) +
                  ':F>\n\nPayment logs were **not** deleted.'
              )
          ],
          flags: MessageFlags.Ephemeral
        });
        return true;
      }

      if (id === 'mgmt_staff_activity') {
        await handleStaffActivity(interaction);
        return true;
      }

      if (id === 'mgmt_send_message') {
        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId('mgmt_msg_warning')
            .setLabel('Warning Message')
            .setStyle(ButtonStyle.Danger),
          new ButtonBuilder()
            .setCustomId('mgmt_msg_investigation')
            .setLabel('Investigation Message')
            .setStyle(ButtonStyle.Primary),
          new ButtonBuilder()
            .setCustomId('mgmt_msg_regular')
            .setLabel('Regular Message')
            .setStyle(ButtonStyle.Secondary)
        );
        await interaction.reply({
          content: 'Select the type of message to send to staff:',
          components: [row],
          flags: MessageFlags.Ephemeral
        });
        return true;
      }

      if (id === 'mgmt_msg_warning') {
        await showStaffMsgModal(interaction, 'modal_mgmt_warn', 'Send Warning');
        return true;
      }
      if (id === 'mgmt_msg_investigation') {
        await showStaffMsgModal(interaction, 'modal_mgmt_invest', 'Send Investigation Notice');
        return true;
      }
      if (id === 'mgmt_msg_regular') {
        await showStaffMsgModal(interaction, 'modal_mgmt_regular', 'Send Regular Message');
        return true;
      }
    }

    if (interaction.isStringSelectMenu() && interaction.customId === 'select_view_case') {
      if (!hasManagementRole(interaction.member)) {
        await interaction.reply({ content: 'Only management.', flags: MessageFlags.Ephemeral });
        return true;
      }
      await handleViewCaseSelected(interaction);
      return true;
    }

    if (interaction.isModalSubmit()) {
      if (!hasManagementRole(interaction.member)) {
        await interaction.reply({ content: 'Only management.', flags: MessageFlags.Ephemeral });
        return true;
      }
      if (interaction.customId === 'modal_create_case') {
        await handleCreateCase(interaction, client);
        return true;
      }
      if (interaction.customId === 'modal_mgmt_warn') {
        await handleSendStaffMsg(interaction, client, 'warning');
        return true;
      }
      if (interaction.customId === 'modal_mgmt_invest') {
        await handleSendStaffMsg(interaction, client, 'investigation');
        return true;
      }
      if (interaction.customId === 'modal_mgmt_regular') {
        await handleSendStaffMsg(interaction, client, 'regular');
        return true;
      }
    }
  } catch (e) {
    console.error('management handler:', e);
    try {
      const payload = { content: 'Management action failed: ' + (e.message || 'error'), flags: MessageFlags.Ephemeral };
      if (interaction.replied || interaction.deferred) await interaction.followUp(payload);
      else await interaction.reply(payload);
    } catch {}
  }
  return true;
}

function ensureCasesTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cases (
      id TEXT PRIMARY KEY,
      case_name TEXT NOT NULL,
      info TEXT NOT NULL,
      evidence TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_message_counts (
      user_id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      message_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now'))
    )
  `);
}

async function showStaffMsgModal(interaction, customId, title) {
  const modal = new ModalBuilder().setCustomId(customId).setTitle(title);
  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('user_id')
        .setLabel('Staff User ID')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setPlaceholder('Discord user ID of the staff member')
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('reason')
        .setLabel('Reason / Message')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(2000)
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('extra')
        .setLabel('Additional Information (optional)')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false)
        .setMaxLength(1500)
    )
  );
  await interaction.showModal(modal);
}

async function handleCreateCase(interaction, client) {
  const { db, getConfig } = require('../database');
  ensureCasesTable(db);

  const caseName = interaction.fields.getTextInputValue('case_name').trim();
  const info = interaction.fields.getTextInputValue('info').trim();
  const evidence = (interaction.fields.getTextInputValue('evidence') || '').trim() || null;
  const caseId = generateCaseId();

  db.prepare(
    'INSERT INTO cases (id, case_name, info, evidence, created_by) VALUES (?, ?, ?, ?, ?)'
  ).run(caseId, caseName, info, evidence, interaction.user.id);

  const embed = baseEmbed()
    .setColor(INFO_COLOR)
    .setTitle('Case Created')
    .setDescription('**Case Number:** `' + caseId + '`')
    .addFields(
      { name: 'Case Name', value: caseName },
      { name: 'Information', value: info.slice(0, 1024) },
      { name: 'Created by', value: '<@' + interaction.user.id + '>', inline: true }
    );
  if (evidence) embed.addFields({ name: 'Evidence', value: evidence.slice(0, 1024) });

  const logChannelId = getConfig('cases_channel') || getConfig('complaint_channel');
  if (logChannelId) {
    const ch = await client.channels.fetch(logChannelId).catch(() => null);
    if (ch) await ch.send({ embeds: [embed] }).catch(() => {});
  }

  await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

async function handleViewCaseList(interaction) {
  const { db } = require('../database');
  ensureCasesTable(db);

  const rows = db.prepare('SELECT id, case_name, created_at FROM cases ORDER BY created_at DESC LIMIT 25').all();
  if (!rows.length) {
    return interaction.reply({
      content: 'No cases found. Use **Create a Case** first.',
      flags: MessageFlags.Ephemeral
    });
  }

  const menu = new StringSelectMenuBuilder()
    .setCustomId('select_view_case')
    .setPlaceholder('Select a case to view')
    .addOptions(
      rows.map((r) => ({
        label: (r.case_name || r.id).slice(0, 100),
        description: r.id + ' · ' + String(r.created_at || '').slice(0, 16),
        value: r.id
      }))
    );

  await interaction.reply({
    content: 'Select a case:',
    components: [new ActionRowBuilder().addComponents(menu)],
    flags: MessageFlags.Ephemeral
  });
}

async function handleViewCaseSelected(interaction) {
  const { db } = require('../database');
  ensureCasesTable(db);
  const caseId = interaction.values[0];
  const row = db.prepare('SELECT * FROM cases WHERE id = ?').get(caseId);
  if (!row) {
    return interaction.reply({ content: 'Case not found.', flags: MessageFlags.Ephemeral });
  }

  const embed = baseEmbed()
    .setColor(INFO_COLOR)
    .setTitle('Case — ' + row.case_name)
    .setDescription('**Case Number:** `' + row.id + '`')
    .addFields(
      { name: 'Information', value: (row.info || '—').slice(0, 1024) },
      { name: 'Created by', value: '<@' + row.created_by + '>', inline: true },
      { name: 'Created at', value: row.created_at || '—', inline: true }
    );
  if (row.evidence) embed.addFields({ name: 'Evidence', value: row.evidence.slice(0, 1024) });

  await interaction.update({ content: null, embeds: [embed], components: [] });
}

async function handleStaffActivity(interaction) {
  const { db, getConfig } = require('../database');
  ensureCasesTable(db);

  let since = getConfig('tracking_reset_at');
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  if (!since || since < weekAgo) {
    // show last 7 days of activity for outreach; message counts are all-time or since table created
  }
  const sinceOutreach = since || '1970-01-01';

  const outreach = db.prepare(`
    SELECT user_id,
      SUM(CASE WHEN type = 'Mutual' THEN 1 ELSE 0 END) as mutuals,
      SUM(CASE WHEN type = 'Partner' THEN 1 ELSE 0 END) as partners,
      COUNT(*) as total
    FROM outreach_logs
    WHERE created_at >= ?
    GROUP BY user_id
    ORDER BY total DESC
    LIMIT 20
  `).all(sinceOutreach);

  const messages = db.prepare(`
    SELECT user_id, message_count FROM staff_message_counts
    WHERE guild_id = ?
    ORDER BY message_count DESC
    LIMIT 20
  `).all(interaction.guildId);

  const outreachLines = outreach.length
    ? outreach
        .map(
          (r, i) =>
            (i + 1) +
            '. <@' +
            r.user_id +
            '> — **' +
            r.total +
            '** (M:' +
            r.mutuals +
            ' / P:' +
            r.partners +
            ')'
        )
        .join('\n')
    : 'No outreach logs in this period.';

  const msgLines = messages.length
    ? messages
        .map((r, i) => (i + 1) + '. <@' + r.user_id + '> — **' + r.message_count + '** messages')
        .join('\n')
    : 'No message counts yet (counts start after this update).';

  const period = since
    ? 'Since tracking reset <t:' + Math.floor(new Date(since).getTime() / 1000) + ':f>'
    : 'All-time outreach (no tracking reset set)';

  const embed = baseEmbed()
    .setColor(0x000000)
    .setTitle('Staff Activity')
    .setDescription(period)
    .addFields(
      { name: 'Outreach Logs', value: outreachLines.slice(0, 1024) },
      { name: 'Messages Sent (tracked)', value: msgLines.slice(0, 1024) }
    );

  await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

async function handleSendStaffMsg(interaction, client, type) {
  const userId = interaction.fields.getTextInputValue('user_id').replace(/[<@!>]/g, '').trim();
  const reason = interaction.fields.getTextInputValue('reason').trim();
  const extra = (interaction.fields.getTextInputValue('extra') || '').trim();

  if (!/^\d{17,20}$/.test(userId)) {
    return interaction.reply({
      content: 'Invalid user ID. Right-click the user → Copy User ID.',
      flags: MessageFlags.Ephemeral
    });
  }

  const user = await client.users.fetch(userId).catch(() => null);
  if (!user) {
    return interaction.reply({ content: 'Could not find that user.', flags: MessageFlags.Ephemeral });
  }

  let embed;
  if (type === 'warning') {
    embed = baseEmbed()
      .setColor(DANGER_COLOR)
      .setTitle('⚠️ Official Warning')
      .setDescription(
        'You have received an **official warning** from Vanilla Works management.\n\n**Reason:**\n' +
          reason +
          (extra ? '\n\n**Additional Information:**\n' + extra : '') +
          '\n\nPlease review this carefully. Further issues may result in escalated action.'
      )
      .setFooter({ text: 'Vanilla Works | Disciplinary Notice' });
  } else if (type === 'investigation') {
    embed = baseEmbed()
      .setColor(WARNING_COLOR)
      .setTitle('🔎 Investigation Notice')
      .setDescription(
        'You are receiving an **investigation notice** from Vanilla Works management.\n\n**Details:**\n' +
          reason +
          (extra ? '\n\n**Additional Information:**\n' + extra : '') +
          '\n\nPlease cooperate fully. You may be contacted for further information.'
      )
      .setFooter({ text: 'Vanilla Works | Investigation' });
  } else {
    embed = baseEmbed()
      .setColor(INFO_COLOR)
      .setTitle('Message from Management')
      .setDescription(
        reason + (extra ? '\n\n**Additional Information:**\n' + extra : '')
      )
      .setFooter({ text: 'Vanilla Works | Management' });
  }

  try {
    await user.send({ embeds: [embed] });
  } catch {
    return interaction.reply({
      content: 'Could not DM that user (DMs closed or no shared server).',
      flags: MessageFlags.Ephemeral
    });
  }

  await interaction.reply({
    embeds: [
      baseEmbed()
        .setColor(SUCCESS_COLOR)
        .setTitle('Message Sent')
        .setDescription(
          '**Type:** ' +
            type +
            '\n**To:** <@' +
            userId +
            '>\n**Preview delivered to their DMs.**'
        )
    ],
    flags: MessageFlags.Ephemeral
  });
}

module.exports = { tryHandle, matches, ensureCasesTable };
