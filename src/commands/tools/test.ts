import type { Command } from 'commander';
import { resolveAdapter } from '../../adapters/index.js';
import { defaultToolIds, loadConfig } from '../../core/config.js';
import { executeTest } from '../../core/executor.js';
import type { TestResult } from '../../types.js';
import { error, info } from '../../ui/logger.js';
import { createSpinner, formatTestResults } from '../../ui/output.js';

export function registerTestCommand(program: Command): void {
  program
    .command('test [tools...]')
    .description('Test configured tools with a "reply OK" prompt')
    .action(async (toolIds: string[]) => {
      const config = loadConfig();

      const idsToTest = toolIds.length > 0 ? toolIds : defaultToolIds(config);

      if (idsToTest.length === 0) {
        error('No tools configured. Run "counselors init" first.');
        process.exitCode = 1;
        return;
      }

      const results: TestResult[] = [];

      for (const id of idsToTest) {
        const toolConfig = config.tools[id];
        if (!toolConfig) {
          results.push({
            toolId: id,
            passed: false,
            output: '',
            error: 'Not configured',
            durationMs: 0,
          });
          continue;
        }

        const spinner = createSpinner(`Testing ${id}...`).start();
        try {
          const adapter = resolveAdapter(id, toolConfig);
          results.push(await executeTest(adapter, toolConfig, id));
        } finally {
          spinner.stop();
        }
      }

      info(formatTestResults(results));

      if (results.some((r) => !r.passed)) {
        process.exitCode = 1;
      }
    });
}
