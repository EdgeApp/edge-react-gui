// A process that opens the ledger in the directory it is given and holds it
// until it is killed. It prints `held`, or why it was refused.

import { Ledger } from '../ledger'

try {
  const ledger = new Ledger(process.argv[2], () => new Date())
  console.log('held')
  setInterval(() => ledger.available, 1000)
} catch (error) {
  console.log(String(error))
}
