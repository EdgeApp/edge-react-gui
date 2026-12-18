// Live contract tests (`*.nettest.ts`). They need the network and keys, so
// the default Jest run and CI leave them out; the `nettest` script runs them.
const base = require('./jest.config.js')

module.exports = {
  ...base,
  testMatch: ['**/*.nettest.ts'],
  testPathIgnorePatterns: ['/node_modules/']
}
