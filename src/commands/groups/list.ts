import type { Command } from 'commander';
import { loadConfig } from '../../core/config.js';
import type { Config } from '../../types.js';
import { info } from '../../ui/logger.js';

function formatGroupList({ groups, councils }: Config): string {
  const names = Object.keys(groups).sort();
  if (names.length === 0) {
    return '\nNo groups configured. Use "counselors groups add <name> --tools <list>" to create one.\n';
  }

  const lines: string[] = ['', 'Configured groups:', ''];
  for (const name of names) {
    const toolIds = groups[name] ?? [];
    const roles = councils?.[name];
    lines.push(
      `  ${name}: ${toolIds.length > 0 ? toolIds.join(', ') : '(empty)'}`,
    );
    if (roles?.chair) lines.push(`    Chair: ${roles.chair}`);
    if (roles?.answerOnly?.length)
      lines.push(`    Answer only: ${roles.answerOnly.join(', ')}`);
  }
  lines.push('');
  return lines.join('\n');
}

export function registerGroupListCommand(program: Command): void {
  program
    .command('list')
    .alias('ls')
    .description('List configured groups')
    .action(async () => {
      const config = loadConfig();
      info(formatGroupList(config));
    });
}
