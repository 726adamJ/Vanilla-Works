const { EmbedBuilder } = require('discord.js');

async function resolveOwnerId(client) {
  if (process.env.OWNER_ID && /^\d{17,20}$/.test(process.env.OWNER_ID.trim())) {
    return process.env.OWNER_ID.trim();
  }
  try {
    const app = client.application || await client.application.fetch();
    if (app.owner) {
      if (app.owner.id) return app.owner.id;
      if (app.owner.ownerId) return app.owner.ownerId;
    }
  } catch (e) {
    console.warn('Could not resolve application owner:', e.message);
  }
  return null;
}

function trackStaffMessage(message) {
  try {
    if (!message.guild || !message.author || message.author.bot) return;
    const { db } = require('../database');
    const { hasStaffRole } = require('../utils/permissions');
    if (!message.member) return;
    if (!hasStaffRole(message.member)) return;

    db.exec(
      'CREATE TABLE IF NOT EXISTS staff_message_counts (' +
        'user_id TEXT PRIMARY KEY,' +
        'guild_id TEXT NOT NULL,' +
        'message_count INTEGER NOT NULL DEFAULT 0,' +
        "updated_at TEXT DEFAULT (datetime('now')))"
    );

    const existing = db.prepare(
      'SELECT message_count FROM staff_message_counts WHERE user_id = ? AND guild_id = ?'
    ).get(message.author.id, message.guild.id);

    if (existing) {
      db.prepare(
        "UPDATE staff_message_counts SET message_count = message_count + 1, updated_at = datetime('now') WHERE user_id = ? AND guild_id = ?"
      ).run(message.author.id, message.guild.id);
    } else {
      db.prepare(
        'INSERT INTO staff_message_counts (user_id, guild_id, message_count) VALUES (?, ?, 1)'
      ).run(message.author.id, message.guild.id);
    }
  } catch (e) {
    // non-fatal
  }
}

module.exports = {
  name: 'messageCreate',
  async execute(message, client) {
    try {
      // Track staff message activity in guilds
      if (message.guild) {
        trackStaffMessage(message);
        return;
      }

      // DM forward to owner
      if (!message.author || message.author.bot) return;

      if (message.partial) {
        try { await message.fetch(); } catch { /* ignore */ }
      }

      const ownerId = await resolveOwnerId(client);
      if (!ownerId) {
        console.warn('[DM Forward] No OWNER_ID set and could not resolve app owner.');
        return;
      }
      if (message.author.id === ownerId) return;

      const owner = await client.users.fetch(ownerId).catch(() => null);
      if (!owner) return;

      const content = (message.content && message.content.trim())
        ? message.content.trim().slice(0, 1024)
        : '*[no text content]*';

      const embed = new EmbedBuilder()
        .setColor(0x3498DB)
        .setTitle('New DM to Bot')
        .addFields(
          { name: 'From', value: (message.author.tag || 'Unknown') + ' (`' + message.author.id + '`)', inline: false },
          { name: 'User', value: '<@' + message.author.id + '>', inline: true },
          { name: 'Date', value: '<t:' + Math.floor((message.createdTimestamp || Date.now()) / 1000) + ':F>', inline: true },
          { name: 'Message', value: content }
        )
        .setTimestamp(message.createdAt || new Date())
        .setFooter({ text: 'Vanilla Works | DM Forward' });

      try {
        embed.setThumbnail(message.author.displayAvatarURL({ size: 128 }));
      } catch {}

      if (message.attachments && message.attachments.size > 0) {
        const links = [...message.attachments.values()].map(a => a.url).join('\n');
        embed.addFields({ name: 'Attachments', value: links.slice(0, 1024) });
      }

      await owner.send({ embeds: [embed] });
    } catch (err) {
      console.error('[DM Forward] Failed:', err.message);
    }
  }
};
