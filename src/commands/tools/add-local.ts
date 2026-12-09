import { Argument, type Command } from 'commander';
import { SAFE_ID_RE } from '../../constants.js';
import { addToolToConfig, loadConfig, saveConfig } from '../../core/config.js';
import { findBinary } from '../../core/discovery.js';
import { success } from '../../ui/logger.js';

export function registerLocalProfileCommand(program: Command): void {
  program
    .command('add-local')
    .description(
      'Configure an installed Ollama or LM Studio model through Codex CLI',
    )
    .addArgument(new Argument('<provider>').choices(['ollama', 'lmstudio']))
    .argument('<model>', 'Exact model ID served by the local provider')
    .option('--name <id>', 'Profile name (defaults to the provider name)')
    .action((provider: string, model: string, opts: { name?: string }) => {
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
      const binary = findBinary('codex');
      if (!binary)
        throw new Error('Install the Codex CLI to use a local model profile.');
      const config = loadConfig();
      if (Object.hasOwn(config.tools, id)) {
        throw new Error(
          `Profile "${id}" already exists. Choose another --name or remove the existing profile first.`,
        );
      }
      saveConfig(
        addToolToConfig(config, id, {
          adapter: 'codex',
          binary,
          extraFlags: [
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
    });
}
