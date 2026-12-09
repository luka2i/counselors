import type { Command } from 'commander';
import { getAllBuiltInAdapters } from '../../adapters/index.js';
import { findBinary } from '../../core/discovery.js';
import { setupModels } from '../../core/model-catalog.js';

export function registerModelsCommand(program: Command): void {
  program
    .command('models [provider]')
    .description(
      'List selectable model presets, including live Grok and Antigravity catalogs',
    )
    .option('--json', 'Print model IDs and flags as JSON')
    .action((provider: string | undefined, opts: { json?: boolean }) => {
      const adapters = getAllBuiltInAdapters().filter(
        (a) => !provider || a.id === provider,
      );
      if (!adapters.length) throw new Error(`Unknown adapter: ${provider}`);
      const catalog = Object.fromEntries(
        adapters.map((a) => [a.id, setupModels(a, findBinary(a.commands[0]))]),
      );
      if (opts.json) {
        console.log(JSON.stringify(catalog, null, 2));
        return;
      }
      for (const [id, models] of Object.entries(catalog)) {
        console.log(id);
        for (const model of models) console.log(`  ${model.id}\t${model.name}`);
      }
    });
}
