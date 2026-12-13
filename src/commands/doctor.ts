import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { profileAdapter, resolveAdapter } from '../adapters/index.js';
import {
  AMP_DEEP_SETTINGS_FILE,
  AMP_SETTINGS_FILE,
  CONFIG_FILE,
} from '../constants.js';
import { hasReadOnlyAmpSettings } from '../core/amp-utils.js';
import { createMinimalProbe } from '../core/cli-compatibility.js';
import { loadConfig } from '../core/config.js';
import { councilRoles } from '../core/council-roles.js';
import {
  findBinary,
  getBinaryVersion,
  grokProtocol,
} from '../core/discovery.js';
import { createModelCheck } from '../core/doctor-model.js';
import { minimalLimitation, planMinimal } from '../core/minimal.js';
import { detectInstallation } from '../core/upgrade.js';
import type { DoctorCheck } from '../types.js';
import { info } from '../ui/logger.js';
import { formatDoctorResults } from '../ui/output.js';

export function registerDoctorCommand(program: Command): void {
  program
    .command('doctor')
    .description('Check tool configuration and health')
    .option(
      '--group <name>',
      'Check only this group and look up its models without sending prompts',
    )
    .option(
      '--minimal',
      'Probe minimal-mode CLI flags and Codex features without model prompts',
    )
    .action(async (opts: { group?: string; minimal?: boolean }) => {
      const probe = createMinimalProbe();
      const checks: DoctorCheck[] = [];

      // Check config file
      if (existsSync(CONFIG_FILE)) {
        checks.push({
          name: 'Config file',
          status: 'pass',
          message: CONFIG_FILE,
        });
      } else {
        checks.push({
          name: 'Config file',
          status: 'warn',
          message: 'Not found. Run "counselors init" to create one.',
        });
      }

      let config;
      try {
        config = loadConfig();
      } catch (e) {
        checks.push({
          name: 'Config parse',
          status: 'fail',
          message: `Invalid config: ${e}`,
        });
        info(formatDoctorResults(checks));
        process.exitCode = 1;
        return;
      }

      const group = opts.group;
      const scoped = group !== undefined;
      if (
        scoped &&
        (!Object.hasOwn(config.groups, group) || !config.groups[group].length)
      ) {
        throw new Error(
          'Select a configured, nonempty group. Run "counselors groups list".',
        );
      }
      const groups = scoped ? { [group]: config.groups[group] } : config.groups;
      const toolIds = scoped
        ? [...new Set(config.groups[group])].filter((id) =>
            Object.hasOwn(config.tools, id),
          )
        : Object.keys(config.tools);
      for (const [name, roles] of Object.entries(config.councils ?? {})) {
        if (scoped && name !== group) continue;
        const label = `group "${name}": council`;
        try {
          const { chair } = councilRoles(config, groups[name] ?? [], {}, roles);
          if (chair && chair !== 'host' && !toolIds.includes(chair))
            toolIds.push(chair);
          checks.push({
            name: label,
            status: 'pass',
            message: `Chair: ${chair ?? 'none'}`,
          });
        } catch (e) {
          checks.push({
            name: label,
            status: 'fail',
            message: e instanceof Error ? e.message : 'Invalid council roles.',
          });
        }
      }
      const checkModel = createModelCheck();
      const versions = new Map<string, string | null>();
      if (!scoped && toolIds.length === 0) {
        checks.push({
          name: 'Tools configured',
          status: 'warn',
          message: 'No tools configured. Run "counselors init".',
        });
      }

      // Check each configured tool
      for (const id of toolIds) {
        const toolConfig = config.tools[id];

        // Binary exists + executable
        const binaryPath = findBinary(toolConfig.binary);
        if (binaryPath) {
          checks.push({
            name: `${id}: binary`,
            status: 'pass',
            message: binaryPath,
          });
        } else {
          checks.push({
            name: `${id}: binary`,
            status: 'fail',
            message: `"${toolConfig.binary}" not found in PATH`,
          });
          continue;
        }

        // Version check
        const provider = profileAdapter(id, toolConfig);
        const key = JSON.stringify([binaryPath, provider]);
        if (!versions.has(key))
          versions.set(key, getBinaryVersion(binaryPath, provider));
        const version = versions.get(key) ?? null;
        const adapter = resolveAdapter(id, toolConfig);
        const protocol =
          provider !== 'custom' && adapter.id === 'grok'
            ? grokProtocol(binaryPath, version, toolConfig.adapter === 'cursor')
            : 'standard';
        if (!protocol) {
          checks.push({
            name: `${id}: version`,
            status: 'fail',
            message:
              'The saved alias no longer identifies Grok Build. Check the binary or run counselors tools add grok.',
          });
        } else if (version) {
          checks.push({
            name: `${id}: version`,
            status: 'pass',
            message: version,
          });
        } else {
          checks.push({
            name: `${id}: version`,
            status: 'warn',
            message: 'Could not determine version',
          });
        }

        if (opts.minimal) {
          const name = `${id}: minimal`;
          try {
            const plan = planMinimal(config, [id], { minimal: true });
            probe(id, toolConfig);
            checks.push({
              name,
              status: plan?.partial.length ? 'warn' : 'pass',
              message: plan?.partial.length
                ? `Partial support. ${minimalLimitation(id, toolConfig)}`
                : 'CLI controls available for --minimal-strict.',
            });
          } catch (e) {
            checks.push({
              name,
              status: 'fail',
              message: e instanceof Error ? e.message : 'CLI probe failed.',
            });
          }
        }

        if (scoped && protocol && protocol !== 'legacy-cursor') {
          const result = await checkModel(
            id,
            toolConfig,
            adapter.id,
            binaryPath,
          );
          if (result) checks.push(result);
        }

        // Read-only capability — always the adapter's *effective* level, not
        // its static default. Amp deep mode (Bash, a write-capable tool) and
        // Antigravity (whose read-only guarantee depends on what's actually
        // in the user's shared ~/.gemini/antigravity-cli/settings.json, not
        // just what counselors itself requested) both only downgrade to
        // bestEffort through this call — reading `adapter.readOnly.level`
        // directly silently reported "enforced" even when the live grant
        // was known to be broader.
        const readOnlyLevel = adapter.getEffectiveReadOnlyLevel(toolConfig);

        checks.push({
          name: `${id}: read-only`,
          status: readOnlyLevel === 'none' ? 'warn' : 'pass',
          message: readOnlyLevel,
        });
      }

      // Check amp settings files if any amp-based tool is configured
      const hasAmp = toolIds.some(
        (id) => profileAdapter(id, config.tools[id]) === 'amp',
      );
      if (hasAmp) {
        if (hasReadOnlyAmpSettings()) {
          checks.push({
            name: 'Amp settings file',
            status: 'pass',
            message: AMP_SETTINGS_FILE,
          });
        } else {
          checks.push({
            name: 'Amp settings file',
            status: 'warn',
            message:
              'Missing or unsafe Amp settings. Restore the bundled read-only allowlist to use strict mode.',
          });
        }
        if (existsSync(AMP_DEEP_SETTINGS_FILE)) {
          checks.push({
            name: 'Amp deep settings file',
            status: 'pass',
            message: AMP_DEEP_SETTINGS_FILE,
          });
        } else {
          checks.push({
            name: 'Amp deep settings file',
            status: 'warn',
            message: 'Not found. Amp deep mode may not work.',
          });
        }
      }

      // Check groups reference valid tools
      for (const [groupName, members] of Object.entries(groups)) {
        const invalid = members.filter((m) => !Object.hasOwn(config.tools, m));
        if (invalid.length > 0) {
          checks.push({
            name: `group "${groupName}"`,
            status: 'fail',
            message: `References missing tool(s): ${invalid.join(', ')}`,
          });
        } else {
          checks.push({
            name: `group "${groupName}"`,
            status: 'pass',
            message: `${members.length} tool(s)`,
          });
        }
      }

      if (!scoped) {
        // Check for multiple installations
        const detection = detectInstallation();
        const sources: string[] = [];
        if (detection.brewVersion) sources.push('homebrew');
        if (detection.npmVersion) sources.push('npm');
        // Check standalone paths independently of the detected method
        const home = process.env.HOME ?? '';
        const standalonePaths = [
          join(home, '.local', 'bin', 'counselors'),
          join(home, 'bin', 'counselors'),
        ];
        const hasStandalone =
          home && standalonePaths.some((p) => existsSync(p));
        if (hasStandalone) sources.push('standalone');
        if (sources.length > 1) {
          checks.push({
            name: 'Multiple installations',
            status: 'warn',
            message: `Found counselors via ${sources.join(', ')}. This may cause version conflicts.`,
          });
        }
      }
      info(formatDoctorResults(checks));

      if (checks.some((c) => c.status === 'fail')) {
        process.exitCode = 1;
      }
    });
}
