import { select } from '@inquirer/prompts';
import { Argument, type Command, Option } from 'commander';
import { SAFE_ID_RE } from '../../constants.js';
import { addToolToConfig, loadConfig, saveConfig } from '../../core/config.js';
import { findBinary } from '../../core/discovery.js';
import {
  loadCatalog,
  localFlags,
  localProviders,
} from '../../core/model-catalog.js';
import { modelId } from '../../core/model-sources.js';
import { success } from '../../ui/logger.js';

export function registerLocalProfileCommand(program: Command): void {
  program
    .command('add-local')
    .description(
      'Configure an installed Ollama or LM Studio model with its native CLI or Codex',
    )
    .addArgument(new Argument('<provider>').choices(['ollama', 'lmstudio']))
    .argument(
      '[model]',
      'Exact model ID, or select from installed models interactively',
    )
    .addOption(
      new Option('--driver <driver>', 'Use native chat or the Codex agent')
        .choices(['native', 'codex'])
        .default('native'),
    )
    .option('--name <id>', 'Profile name (defaults to the provider name)')
    .action(
      async (
        provider: string,
        model: string | undefined,
        opts: { name?: string; driver: string },
      ) => {
        const id = opts.name ?? provider;
        if (
          !SAFE_ID_RE.test(id) ||
          id === '.' ||
          id === '..' ||
          id in Object.prototype
        ) {
          throw new Error('Invalid profile name.');
        }
        if (model === undefined) {
          if (!process.stdin.isTTY)
            throw new Error(
              'Specify a model ID when using non-interactive input.',
            );
          const catalog = await loadCatalog(
            localProviders.find((p) => p.id === provider)!,
          );
          if (!catalog.models.length || catalog.status === 'stale')
            throw new Error(
              'Cannot find installed models. Check the provider or supply the exact model ID.',
            );
          model = await select({
            message: 'Select a local model:',
            choices: catalog.models.map((m) => ({ name: m.id, value: m.id })),
          });
        }
        if (!modelId.safeParse(model).success) {
          throw new Error(
            'Invalid local model ID. Use the model identifier shown by the provider.',
          );
        }
        const native = opts.driver === 'native';
        const command = native
          ? provider === 'ollama'
            ? 'ollama'
            : 'lms'
          : 'codex';
        const binary = findBinary(command);
        if (!binary)
          throw new Error(`Install ${command} to use this local profile.`);
        const config = loadConfig();
        if (Object.hasOwn(config.tools, id)) {
          throw new Error(
            `Profile "${id}" already exists. Choose another --name or remove the existing profile first.`,
          );
        }
        saveConfig(
          addToolToConfig(config, id, {
            binary,
            ...(native
              ? {
                  adapter: 'custom',
                  custom: true,
                  stdin: true,
                  inlinePriorOutputs: true,
                }
              : { adapter: 'codex' }),
            extraFlags: native
              ? localFlags(provider, model)
              : [
                  '--ignore-user-config',
                  '--oss',
                  '--local-provider',
                  provider,
                  '-m',
                  model,
                ],
            readOnly: { level: 'enforced' },
          }),
        );
        success(`Added "${id}" using ${provider} model ${model}.`);
      },
    );
}
