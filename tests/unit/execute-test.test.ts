import { describe, expect, it } from 'vitest';
import { executeTest } from '../../src/core/executor.js';
import type { ToolAdapter, ToolConfig } from '../../src/types.js';

const fakeAdapter: ToolAdapter = {
  id: 'test-adapter',
  displayName: 'Test Adapter',
  commands: ['test'],
  installUrl: 'https://example.com',
  readOnly: { level: 'none' },
  models: [{ id: 'model-1', name: 'Model 1' }],
  buildInvocation: (req) => ({
    cmd: 'node',
    args: ['-e', 'console.log(" OK ")', 'placeholder'],
    cwd: req.cwd,
  }),
};

const fakeToolConfig: ToolConfig = {
  binary: 'node',
  readOnly: { level: 'none' },
};

describe('executeTest', () => {
  it('uses toolName when provided', async () => {
    const result = await executeTest(
      fakeAdapter,
      fakeToolConfig,
      'my-custom-name',
    );
    expect(result.toolId).toBe('my-custom-name');
  });

  it('falls back to adapter.id when toolName is omitted', async () => {
    const result = await executeTest(fakeAdapter, fakeToolConfig);
    expect(result.toolId).toBe('test-adapter');
  });

  it.each(['NOT OK', 'OK, but access denied', 'Reply with exactly: OK'])(
    'rejects %s',
    async (reply) => {
      const result = await executeTest(
        {
          ...fakeAdapter,
          buildInvocation: () => ({
            cmd: process.execPath,
            args: [
              '-e',
              `console.log(${JSON.stringify(reply)})`,
              'placeholder',
            ],
            cwd: process.cwd(),
          }),
        },
        fakeToolConfig,
      );
      expect(result.passed).toBe(false);
    },
  );
  it('passes a standalone OK with whitespace', async () => {
    const result = await executeTest(fakeAdapter, fakeToolConfig);
    expect(result.passed).toBe(true);
    expect(result.error).toBeUndefined();
  });

  it('overrides stdin for stdin-based adapters', async () => {
    // This script echoes stdin; executeTest should override stdin with the
    // test prompt ("Reply with exactly: OK"), so output contains "OK".
    const catAdapter: ToolAdapter = {
      ...fakeAdapter,
      id: 'stdin-test',
      buildInvocation: (req) => ({
        cmd: 'node',
        args: [
          '-e',
          'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>process.stdout.write(d))',
        ],
        stdin: 'this-should-be-overridden',
        cwd: req.cwd,
      }),
    };

    const result = await executeTest(catAdapter, fakeToolConfig);
    expect(result.passed).toBe(false);
    expect(result.output).toContain('Reply with exactly: OK');
  });

  it('replaces last arg for argument-based adapters', async () => {
    // This script outputs argv[1] — executeTest should replace the last arg
    // with the test prompt, so output contains "OK".
    const echoAdapter: ToolAdapter = {
      ...fakeAdapter,
      buildInvocation: (req) => ({
        cmd: 'node',
        args: [
          '-e',
          'process.stdout.write(process.argv[1] || "")',
          'placeholder-to-be-replaced',
        ],
        cwd: req.cwd,
      }),
    };

    const result = await executeTest(echoAdapter, fakeToolConfig);
    expect(result.passed).toBe(false);
    expect(result.output).toContain('Reply with exactly: OK');
  });

  it('passes extraFlags from toolConfig to adapter', async () => {
    const configWithFlags: ToolConfig = {
      ...fakeToolConfig,
      extraFlags: ['--model', 'opus'],
    };

    let capturedReq: any;
    const spyAdapter: ToolAdapter = {
      ...fakeAdapter,
      buildInvocation: (req) => {
        capturedReq = req;
        return {
          cmd: 'node',
          args: ['-e', 'process.stdout.write(process.argv[1] || "")', 'OK'],
          cwd: req.cwd,
        };
      },
    };

    await executeTest(spyAdapter, configWithFlags);
    expect(capturedReq.extraFlags).toEqual(['--model', 'opus']);
  });

  it('returns command string for argument-based adapters', async () => {
    const result = await executeTest(fakeAdapter, fakeToolConfig);
    expect(result.command).toBeDefined();
    expect(result.command).toContain('node');
    expect(result.command).not.toContain('echo');
  });

  it('returns command string with echo pipe for stdin-based adapters', async () => {
    const stdinAdapter: ToolAdapter = {
      ...fakeAdapter,
      id: 'stdin-cmd',
      buildInvocation: (req) => ({
        cmd: 'node',
        args: [
          '-e',
          'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>process.stdout.write(d))',
        ],
        stdin: 'original',
        cwd: req.cwd,
      }),
    };

    const result = await executeTest(stdinAdapter, fakeToolConfig);
    expect(result.command).toBeDefined();
    expect(result.command).toMatch(/^echo .+ \| node /);
  });

  it('quotes args with special characters in command string', async () => {
    // executeTest replaces the last arg with the test prompt, so we need
    // an arg before it that contains special characters to verify quoting.
    const spaceAdapter: ToolAdapter = {
      ...fakeAdapter,
      buildInvocation: (req) => ({
        cmd: 'node',
        args: ['-e', 'process.stdout.write("OK")', 'placeholder'],
        cwd: req.cwd,
      }),
    };

    const result = await executeTest(spaceAdapter, fakeToolConfig);
    // The -e script has parens and quotes, so it should be single-quoted
    expect(result.command).toContain("'process.stdout.write(");
  });

  it('passes binary from toolConfig to adapter', async () => {
    const configWithBinary: ToolConfig = {
      ...fakeToolConfig,
      binary: '/custom/path/to/tool',
    };

    let capturedReq: any;
    const spyAdapter: ToolAdapter = {
      ...fakeAdapter,
      buildInvocation: (req) => {
        capturedReq = req;
        return {
          cmd: 'node',
          args: ['-e', 'process.stdout.write(process.argv[1] || "")', 'OK'],
          cwd: req.cwd,
        };
      },
    };

    await executeTest(spyAdapter, configWithBinary);
    expect(capturedReq.binary).toBe('/custom/path/to/tool');
  });

  it('reports stderr in error when output lacks OK', async () => {
    // Use stdin adapter so executeTest overrides stdin instead of last arg
    const stderrAdapter: ToolAdapter = {
      ...fakeAdapter,
      buildInvocation: (req) => ({
        cmd: 'node',
        args: [
          '-e',
          'process.stderr.write("auth failed"); process.stdout.write("nope")',
        ],
        stdin: 'ignored',
        cwd: req.cwd,
      }),
    };

    const result = await executeTest(stderrAdapter, fakeToolConfig);
    expect(result.passed).toBe(false);
    expect(result.error).toBe('auth failed');
    expect(result.output).toBe('nope');
  });

  it('fails when exit code is non-zero even if stdout contains OK', async () => {
    const crashAdapter: ToolAdapter = {
      ...fakeAdapter,
      buildInvocation: (req) => ({
        cmd: 'node',
        args: [
          '-e',
          'process.stdout.write("User instructions: OK"); process.exit(1)',
        ],
        stdin: 'ignored',
        cwd: req.cwd,
      }),
    };

    const result = await executeTest(crashAdapter, fakeToolConfig);
    expect(result.passed).toBe(false);
    expect(result.error).toBe('Process exited with code 1');
  });

  it('reports stderr when exit code is non-zero and stderr is present', async () => {
    const errAdapter: ToolAdapter = {
      ...fakeAdapter,
      buildInvocation: (req) => ({
        cmd: 'node',
        args: [
          '-e',
          'process.stderr.write("model not found"); process.stdout.write("OK"); process.exit(1)',
        ],
        stdin: 'ignored',
        cwd: req.cwd,
      }),
    };

    const result = await executeTest(errAdapter, fakeToolConfig);
    expect(result.passed).toBe(false);
    expect(result.error).toBe('model not found');
  });

  it('fails when stdout contains "User instructions" even with exit code 0', async () => {
    // Codex CLI echoes "User instructions: <prompt>" to stdout in its log
    // output. If the model doesn't exist, it exits 0 but the "OK" in the
    // echoed prompt is a false positive — not a real model response.
    const echoAdapter: ToolAdapter = {
      ...fakeAdapter,
      buildInvocation: (req) => ({
        cmd: 'node',
        args: [
          '-e',
          'process.stdout.write("User instructions:\\nReply with exactly: OK\\n[ERROR] model not found")',
        ],
        stdin: 'ignored',
        cwd: req.cwd,
      }),
    };

    const result = await executeTest(echoAdapter, fakeToolConfig);
    expect(result.passed).toBe(false);
    expect(result.error).toBe(
      'Tool echoed the prompt instead of a model response (check model access)',
    );
  });

  it('echoed prompt error takes priority even when OK is absent from output', async () => {
    // "User instructions" present but "OK" isn't — echoedPrompt should
    // still be the reported reason, not the generic "did not contain OK".
    const echoNoOkAdapter: ToolAdapter = {
      ...fakeAdapter,
      buildInvocation: (req) => ({
        cmd: 'node',
        args: [
          '-e',
          'process.stdout.write("User instructions:\\nReply with exactly: OK".replace("OK","HELLO"))',
        ],
        stdin: 'ignored',
        cwd: req.cwd,
      }),
    };

    const result = await executeTest(echoNoOkAdapter, fakeToolConfig);
    expect(result.passed).toBe(false);
    expect(result.error).toBe(
      'Tool echoed the prompt instead of a model response (check model access)',
    );
  });

  it('echoed prompt error takes priority over stderr when exit code is 0', async () => {
    // If stdout has "User instructions" AND stderr has content, the
    // echoedPrompt message should win since it's more specific.
    const echoWithStderrAdapter: ToolAdapter = {
      ...fakeAdapter,
      buildInvocation: (req) => ({
        cmd: 'node',
        args: [
          '-e',
          'process.stderr.write("some warning"); process.stdout.write("User instructions:\\nReply with exactly: OK")',
        ],
        stdin: 'ignored',
        cwd: req.cwd,
      }),
    };

    const result = await executeTest(echoWithStderrAdapter, fakeToolConfig);
    expect(result.passed).toBe(false);
    expect(result.error).toBe(
      'Tool echoed the prompt instead of a model response (check model access)',
    );
  });

  it('reports generic message when no stderr and no OK', async () => {
    // Use stdin adapter so executeTest overrides stdin instead of last arg
    const noOkAdapter: ToolAdapter = {
      ...fakeAdapter,
      buildInvocation: (req) => ({
        cmd: 'node',
        args: ['-e', 'process.stdout.write("something else")'],
        stdin: 'ignored',
        cwd: req.cwd,
      }),
    };

    const result = await executeTest(noOkAdapter, fakeToolConfig);
    expect(result.passed).toBe(false);
    expect(result.error).toBe('Expected exactly "OK"');
    expect(result.output).toContain('something else');
  });
});
