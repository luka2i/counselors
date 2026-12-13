import { Command } from 'commander';
import { expect, it, vi } from 'vitest';
import { registerTestCommand } from '../../src/commands/tools/test.js';

const { stop } = vi.hoisted(() => ({ stop: vi.fn() }));
vi.mock('../../src/core/config.js', () => ({
  loadConfig: () => ({
    tools: {
      check: {
        binary: 'agent',
        adapter: 'grok',
        readOnly: { level: 'bestEffort' },
      },
    },
  }),
}));
vi.mock('../../src/ui/output.js', () => ({
  createSpinner: () => ({ start: () => ({ stop }) }),
}));
vi.mock('../../src/core/executor.js', () => ({
  executeTest: async () => {
    throw new Error('Cannot verify agent as unified Grok Build.');
  },
}));

it('stops the interactive spinner if a provider alias check throws', async () => {
  const program = new Command();
  registerTestCommand(program);
  await expect(
    program.parseAsync(['test', 'check'], { from: 'user' }),
  ).rejects.toThrow(/Cannot verify/);
  expect(stop).toHaveBeenCalledTimes(1);
});
