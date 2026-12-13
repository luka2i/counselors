import { resolve } from 'node:path';

const google = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
] as const;

// Only named account variables may be forwarded by a trusted global profile.
// Never let config add arbitrary runtime or loader options.
export const accountKeys = [
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR',
  'OLLAMA_MODELS',
  'LMSTUDIO_HOME',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'OPENAI_ORG_ID',
  'AMP_API_KEY',
  'XAI_API_KEY',
  'CURSOR_API_KEY',
  ...google,
] as const;
type Key = (typeof accountKeys)[number];
const paths: Record<string, readonly Key[]> = {
  codex: ['CODEX_HOME'],
  claude: ['CLAUDE_CONFIG_DIR'],
  ollama: ['OLLAMA_MODELS'],
  lmstudio: ['LMSTUDIO_HOME'],
};
const credentials: Record<string, readonly Key[]> = {
  codex: ['OPENAI_API_KEY', 'OPENAI_ORG_ID'],
  openai: ['OPENAI_API_KEY', 'OPENAI_ORG_ID'],
  anthropic: ['ANTHROPIC_API_KEY'],
  google: google,
  claude: ['ANTHROPIC_API_KEY'],
  gemini: google,
  antigravity: google,
  amp: ['AMP_API_KEY'],
  grok: ['XAI_API_KEY'],
};
const directories = new Set([
  ...Object.values(paths).flat(),
  'GOOGLE_APPLICATION_CREDENTIALS',
]);

export function providerEnv(
  provider: string,
  options: { probe?: boolean; passEnv?: readonly Key[] } = {},
) {
  const env: Record<string, string> = {};
  const keys = [
    ...(Object.hasOwn(paths, provider) ? paths[provider] : []),
    ...(!options.probe && Object.hasOwn(credentials, provider)
      ? credentials[provider]
      : []),
    ...(options.passEnv ?? []),
  ];
  for (const key of keys) {
    const value = process.env[key];
    if (value && accountKeys.includes(key))
      env[key] = directories.has(key) ? resolve(value) : value;
  }
  return env;
}

// Version and feature probes need the chosen account directory but no API keys.
export function diagnosticEnv(provider = '') {
  const env: Record<string, string> = {
    NO_COLOR: '1',
    CI: 'true',
    ...providerEnv(provider, { probe: true }),
  };
  for (const [key, value] of Object.entries(process.env)) {
    if (
      value &&
      /^(PATH|PATHEXT|HOME|USER|LANG|USERPROFILE|SystemRoot|WINDIR|ComSpec|TMPDIR|TMP|TEMP|LOCALAPPDATA|APPDATA|XDG_(CONFIG|DATA|CACHE|STATE)_HOME)$/i.test(
        key,
      )
    )
      env[key] = value;
  }
  return env;
}
