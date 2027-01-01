// Loaded into a process that a test starts, so that it ends when the test does,
// also when the test is killed and can end nothing itself.

const parent = process.ppid

setInterval(() => {
  // An orphan is given another parent:
  if (process.ppid !== parent || parent === 1) process.exit(1)
}, 500).unref()
