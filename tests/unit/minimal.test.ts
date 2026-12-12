import { describe, expect, it } from 'vitest';
import { getAdapter, getBuiltInToolIds } from '../../src/adapters/index.js';
import { prepareMinimal } from '../../src/core/minimal.js';
import { localFlags } from '../../src/core/model-catalog.js';
import { ConfigSchema, type ToolConfig } from '../../src/types.js';

function profile(
  adapter: string,
  extraFlags: string[] = [],
  custom: Partial<ToolConfig> = {},
) {
  return ConfigSchema.parse({
    version: 1,
    tools: {
      member: {
        binary: adapter,
        adapter,
        extraFlags,
        readOnly: { level: 'enforced' },
        ...custom,
      },
    },
  });
}
const strict = { minimalStrict: true };
const plan = { strict: true, partial: [] };

describe('minimal profile checks', () => {
  it('leaves profiles and flags alone unless requested', () => {
    const cfg = profile('custom', ['--plugin-dir', 'foo']);
    expect(prepareMinimal(cfg, ['member'], {})).toBeUndefined();
    for (const adapter of getBuiltInToolIds()) {
      const cfg = profile(adapter);
      if (['codex', 'claude'].includes(adapter)) {
        expect(
          prepareMinimal(cfg, ['member', undefined, 'member'], strict),
        ).toEqual(plan);
      } else
        expect(() => prepareMinimal(cfg, ['member'], strict)).toThrow(
          /stopped before dispatch|does not support/,
        );
    }
  });
  it.each([
    ['codex', ['-c', 'features.plugins=true']],
    ['codex', ['--profile', 'unsafe']],
    ['codex', ['--model', '--enable']],
    ['claude', ['--plugin-dir', 'foo']],
    ['claude', ['--resume', 'session']],
    ['claude', ['--model', 'example', '--settings=x']],
    ['grok', ['--always-approve']],
    ['gemini', ['--extensions', 'foo']],
    ['antigravity', ['--settings', '{}']],
    ['amp', ['--settings-file', 'settings.json']],
    ['opencode', ['--agent', 'other']],
    ['custom', []],
    ['cursor', []],
  ] as const)(
    'rejects incompatible %s flags %j even in best-effort mode',
    (adapter, flags) => {
      expect(() =>
        prepareMinimal(profile(adapter, [...flags]), ['member'], {
          minimal: true,
        }),
      ).toThrow(/Minimal mode/);
    },
  );
  it.each(['ollama', 'lmstudio'])(
    'accepts native and Codex %s profiles from add-local',
    (provider) => {
      const binary = provider === 'ollama' ? 'ollama' : 'lms';
      const native = profile('custom', localFlags(provider, 'org/model:1.0'), {
        binary,
        custom: true,
        stdin: true,
        inlinePriorOutputs: true,
      });
      expect(prepareMinimal(native, ['member'], strict)).toEqual(plan);
      native.tools.member.readOnly.flags = ['--plugin'];
      expect(() => prepareMinimal(native, ['member'], strict)).toThrow(
        /custom/,
      );
      const flags = [
        '--ignore-user-config',
        '--oss',
        '--local-provider',
        provider,
        '-m',
        'org/model:1.0',
      ];
      const cfg = profile('codex', flags);
      expect(prepareMinimal(cfg, ['member'], strict)).toEqual(plan);
      const args = getAdapter('codex').buildInvocation({
        toolId: 'member',
        timeout: 60,
        prompt: 'Question',
        promptFilePath: 'prompt.md',
        cwd: '.',
        outputDir: '.',
        minimal: true,
        readOnlyPolicy: 'enforced',
        extraFlags: flags,
      }).args;
      expect(args.filter((x) => x === '--ignore-user-config')).toHaveLength(1);
      expect(args).toContain('skills.include_instructions=false');
      expect(args.join(' ')).toContain('--disable plugins');
    },
  );
});
