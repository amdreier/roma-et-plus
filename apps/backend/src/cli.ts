#!/usr/bin/env node
import { Command, CommanderError } from 'commander';

export function buildCli(): Command {
  const root = new Command()
    .name('repctl')
    .description('Roma Et Plus owner CLI (Phase 1 scaffold)')
    .version('0.1.0')
    .allowExcessArguments(false)
    .showHelpAfterError()
    .exitOverride();
  // Groups are intentionally empty until their services exist. Help works offline.
  for (const [name, description] of [
    ['user', 'User management (Phase 3+)'],
    ['nation', 'Nation management (Phase 4+)'],
    ['sync', 'Integration reconciliation (Phase 6+)'],
    ['outbox', 'Durable job management (Phase 6+)'],
    ['access', 'Network access inspection (Phase 8+)'],
  ] as const) {
    const group = root
      .command(name)
      .description(description)
      .allowExcessArguments(false)
      .showHelpAfterError()
      .exitOverride();
    group.action(() => group.help());
  }
  root.action(() => root.help());
  return root;
}

const args = process.argv.slice(2);
// Commander provides --help; also accept a trailing help word at every level.
if (args.at(-1) === 'help') args[args.length - 1] = '--help';
try {
  buildCli().parse(args, { from: 'user' });
} catch (error) {
  if (error instanceof CommanderError) process.exitCode = error.exitCode === 0 ? 0 : 2;
  else {
    console.error('repctl: operation failed');
    process.exitCode = 1;
  }
}
