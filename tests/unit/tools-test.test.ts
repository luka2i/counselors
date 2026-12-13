import { Command } from 'commander';
import { expect, it, vi } from 'vitest';
import { registerInitCommand } from '../../src/commands/init.js';
import { registerTestCommand } from '../../src/commands/tools/test.js';

const { stop } = vi.hoisted(() => ({ stop: vi.fn() }));
vi.mock('../../src/core/config.js', () => ({
  saveConfig: vi.fn(),
  addToolToConfig: (config: unknown) => config,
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
vi.mock('../../src/ui/logger.js', () => ({
  info: vi.fn(),
  warn: vi.fn(),
  success: vi.fn(),
}));
vi.mock('../../src/ui/output.js', () => ({
  formatDiscoveryResults: () => '',
  createSpinner: () => ({ start: () => ({ stop }) }),
}));
vi.mock('../../src/core/discovery.js', () => ({
  discoverTool: () => ({ found: true, path: 'agent' }),
}));
vi.mock('../../src/core/model-catalog.js', () => ({
  setupModels: async () => [],
}));
vi.mock('../../src/ui/prompts.js', () => ({
  selectTools: async () => ['grok'],
  selectModels: async () => [{ id: 'default', compoundId: 'check' }],
  confirmAction: async () => true,
}));
vi.mock('../../src/core/executor.js', () => ({
  executeTest: async () => {
    throw new Error('Cannot verify agent as unified Grok Build.');
  },
}));

it('stops the interactive spinner if a provider alias check throws', async () => {
  const program = new Command();
  stop.mockClear();
  registerTestCommand(program);
  await expect(
    program.parseAsync(['test', 'check'], { from: 'user' }),
  ).rejects.toThrow(/Cannot verify/);
  expect(stop).toHaveBeenCalledTimes(1);
});

it('stops discovery and test spinners on an interactive init failure', async () => {
  stop.mockClear();
  const program = new Command();
  registerInitCommand(program);
  await expect(program.parseAsync(['init'], { from: 'user' })).rejects.toThrow(
    /Cannot verify/,
  );
  expect(stop).toHaveBeenCalledTimes(2);
});
