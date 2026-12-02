/**
 * Routes new feature handlers first, then the main PR interaction handler.
 */
const complaints = require('../handlers/complaints');
const management = require('../handlers/management');
const main = require('../handlers/interactionCreate');

module.exports = {
  name: 'interactionCreate',
  async execute(interaction, client) {
    try {
      if (await complaints.tryHandle(interaction, client)) return;
      if (await management.tryHandle(interaction, client)) return;
    } catch (e) {
      console.error('feature router error:', e);
    }

    if (main && typeof main.execute === 'function') {
      return main.execute(interaction, client);
    }
  }
};
