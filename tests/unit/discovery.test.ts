import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildBinaryCandidatesForScan,
  findBinary,
  getWindowsExecutableExtensions,
  grokProtocol,
} from '../../src/core/discovery.js';

describe('findBinary', () => {
  it('finds node binary', () => {
    const path = findBinary('node');
    expect(path).toBeTruthy();
    expect(path).toContain('node');
  });

  it('returns null for nonexistent binary', () => {
    const path = findBinary('totally-nonexistent-binary-xyz-123');
    expect(path).toBeNull();
  });

  it('finds npm binary', () => {
    const path = findBinary('npm');
    expect(path).toBeTruthy();
  });
});

describe('getWindowsExecutableExtensions', () => {
  it('normalizes and preserves order from PATHEXT', () => {
    expect(getWindowsExecutableExtensions('.EXE;.Cmd;.BAT')).toEqual([
      '.exe',
      '.cmd',
      '.bat',
      '.com',
    ]);
  });

  it('falls back to default executable extensions when PATHEXT is empty', () => {
    expect(getWindowsExecutableExtensions('')).toEqual([
      '.com',
      '.exe',
      '.bat',
      '.cmd',
    ]);
  });
});

describe('buildBinaryCandidatesForScan', () => {
  it('returns one candidate on non-windows', () => {
    expect(
      buildBinaryCandidatesForScan('/tools', 'codex', 'linux', '.EXE;.CMD'),
    ).toEqual([join('/tools', 'codex')]);
  });

  it('returns extension candidates on windows', () => {
    expect(
      buildBinaryCandidatesForScan('/tools', 'codex', 'win32', '.EXE;.CMD'),
    ).toEqual([
      join('/tools', 'codex.exe'),
      join('/tools', 'codex.cmd'),
      join('/tools', 'codex.com'),
      join('/tools', 'codex.bat'),
      join('/tools', 'codex'),
    ]);
  });

  it('does not append extensions when command already has one', () => {
    expect(
      buildBinaryCandidatesForScan('/tools', 'codex.cmd', 'win32', '.EXE;.CMD'),
    ).toEqual([join('/tools', 'codex.cmd')]);
  });
});

describe('Grok Build aliases', () => {
  it('distinguishes verified aliases from legacy and unrelated installs on both platforms', () => {
    const version = 'grok 2.0.15 (f5c6f2a85b5a, public 1.0.106) [unified]';
    for (const path of [
      '/local/bin/agent',
      'C:\\bin\\Agent.EXE',
      'cursor-agent.cmd',
    ]) {
      expect(grokProtocol(path, version)).toBe('grok');
      expect(grokProtocol(path, null)).toBeNull();
      expect(grokProtocol(path, 'grok 1.0.0')).toBeNull();
      expect(grokProtocol(path, 'Other 2.0.0 [unified]')).toBeNull();
    }
    expect(grokProtocol('grok', null)).toBe('grok');
    expect(grokProtocol('cursor-agent', '2026.12.10-bbb5732', true)).toBe(
      'legacy-cursor',
    );
    expect(grokProtocol('cursor-agent', null, true)).toBeNull();
    expect(grokProtocol('agent', '2026.12.10-bbb5732', true)).toBeNull();
  });
});
