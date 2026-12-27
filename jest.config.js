module.exports = {
  moduleNameMapper: {
    // Force module uuid to resolve with the CJS entry point,
    // because Jest does not support package.json.exports.
    // See https://github.com/uuidjs/uuid/issues/451
    // Keys are regular expressions, so this one is anchored to leave other
    // paths containing "uuid" alone, such as @posthog/core's vendor/uuidv7.js:
    '^uuid$': require.resolve('uuid'),

    // We want the Node.js version of edge-core-js, not the RN one:
    'edge-core-js': require.resolve('edge-core-js')
  },
  preset: '@react-native/jest-preset',
  // Custom resolver: worklets -> non-native build (reanimated 4 jest crash), and
  // msw -> node export conditions (the RN preset's react-native condition nulls them).
  resolver: './scripts/jestResolver.js',
  setupFilesAfterEnv: ['./jestSetup.js'],
  // Live contract tests run through jest.nettest.config.js instead:
  testPathIgnorePatterns: ['/node_modules/', '\\.nettest\\.ts$'],
  transformIgnorePatterns: [
    '<rootDir>/node_modules/(?!(@react-native|react-native|@react-navigation|zcashname-sdk|@noble/ed25519))'
  ]
}
