import type { Command } from 'commander';
import { getAllBuiltInAdapters } from '../../adapters/index.js';
import { loadCatalog, localProviders } from '../../core/model-catalog.js';

export function registerModelsCommand(program: Command): void {
  program
    .command('models [provider]')
    .description('List model presets, installed CLI catalogs and local models')
    .option('--refresh', 'Refresh now, ignoring cache age')
    .option('--offline', 'Use only the saved catalog or built-in presets')
    .option(
      '--details',
      'Include the source, refresh status and last check time',
    )
    .option('--json', 'Print model IDs and flags as JSON')
    .action(
      async (
        provider: string | undefined,
        opts: {
          json?: boolean;
          refresh?: boolean;
          offline?: boolean;
          details?: boolean;
        },
      ) => {
        if (opts.refresh && opts.offline)
          throw new Error('Choose either --refresh or --offline.');
        const adapters = [...getAllBuiltInAdapters(), ...localProviders].filter(
          (a) => !provider || a.id === provider,
        );
        if (!adapters.length) throw new Error(`Unknown adapter: ${provider}`);
        const results = await Promise.all(
          adapters.map(
            async (a) => [a.id, await loadCatalog(a, opts)] as const,
          ),
        );
        if (opts.json) {
          console.log(
            JSON.stringify(
              Object.fromEntries(
                results.map(([id, data]) => [
                  id,
                  opts.details ? data : data.models,
                ]),
              ),
              null,
              2,
            ),
          );
          return;
        }
        for (const [id, data] of results) {
          const details = [data.status, data.source, data.checkedAt]
            .filter(Boolean)
            .join(' · ');
          console.log(
            opts.details ||
              ['stale', 'fallback', 'unavailable'].includes(data.status)
              ? `${id} (${details})`
              : id,
          );
          for (const model of data.models)
            console.log(`  ${model.id}\t${model.name}`);
          if (!data.models.length) console.log('  No models found.');
        }
      },
    );
}
