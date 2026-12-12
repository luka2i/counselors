import type { Command } from 'commander';
import { getAllBuiltInAdapters } from '../../adapters/index.js';
import { loadCatalog, localProviders } from '../../core/model-catalog.js';

export function registerModelsCommand(program: Command): void {
  program
    .command('models [provider]')
    .description('List model presets, installed CLI catalogs and local models')
    .option(
      '--changes',
      'Refresh and compare IDs with the previous successful snapshot',
    )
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
          changes?: boolean;
          offline?: boolean;
          details?: boolean;
        },
      ) => {
        if (opts.changes && opts.offline)
          throw new Error(
            '--changes requires a refresh and cannot be combined with --offline.',
          );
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
                results.map(([id, data]) => {
                  const { models, ...metadata } = data;
                  return [
                    id,
                    opts.details ? data : opts.changes ? metadata : models,
                  ];
                }),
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
            opts.changes ||
              opts.details ||
              ['stale', 'fallback', 'unavailable'].includes(data.status)
              ? `${id} (${details})`
              : id,
          );
          if (data.changes) {
            const { status, added, removed, saved } = data.changes;
            if (status === 'unavailable')
              console.log('  Refresh failed. No changes inferred.');
            else {
              if (status === 'baseline')
                console.log('  No previous snapshot to compare.');
              else if (status === 'source-changed')
                console.log('  Catalog source changed. Skipping comparison.');
              else if (!added.length && !removed.length)
                console.log('  No model ID changes.');
              for (const id of added) console.log(`  + ${id}`);
              for (const id of removed) console.log(`  - ${id}`);
              if (!saved) console.log('  Could not save the new snapshot.');
            }
            continue;
          }
          for (const model of data.models)
            console.log(`  ${model.id}\t${model.name}`);
          if (!data.models.length) console.log('  No models found.');
        }
      },
    );
}
