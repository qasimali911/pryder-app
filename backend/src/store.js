'use strict';
const fs = require('node:fs');

/**
 * Tiny JSON-file store so the project runs with zero setup.
 * Pass ':memory:' as the file for tests.
 * Swap for PostgreSQL before real launch (see README, "Next steps").
 */
class Store {
  constructor(file) {
    this.file = file;
    this.data = { users: [], rides: [], supportChats: [] };
    if (file !== ':memory:' && fs.existsSync(file)) {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.data.users ||= [];
      this.data.rides ||= [];
      this.data.supportChats ||= [];
    }
  }

  save() {
    if (this.file === ':memory:') return;
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Store };
