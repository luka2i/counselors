import { Argument, type Command, Option } from 'commander';
import { SAFE_ID_RE } from '../../constants.js';
import { addToolToConfig, loadConfig, saveConfig } from '../../core/config.js';
import { findBinary } from '../../core/discovery.js';
import { success } from '../../ui/logger.js';

export function registerLocalProfileCommand(program: Command): void {
  program
    .command('add-local')
    .description(
      'Configure an installed Ollama or LM Studio model with its native CLI or Codex',
    )
    .addArgument(new Argument('<provider>').choices(['ollama', 'lmstudio']))
    .argument('<model>', 'Exact model ID served by the local provider')
    .addOption(
      new Option('--driver <driver>', 'Use native chat or the Codex agent')
        .choices(['native', 'codex'])
        .default('native'),
    )
    .option('--name <id>', 'Profile name (defaults to the provider name)')
    .action(
      (
        provider: string,
        model: string,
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
        if (!/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,255}$/.test(model)) {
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
              ? provider === 'ollama'
                ? ['run', model]
                : [
                    'chat',
                    model,
                    '--dont-fetch-catalog',
                    '-p',
                    'Respond to the supplied prompt.',
                  ]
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
