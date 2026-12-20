// The control server's entry point. Node 24 strips the TypeScript types
// itself, so this zero-dependency package runs on a stack with no build step.
import { main } from './server.ts'

try {
  main(process.argv.slice(2))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(2)
}
