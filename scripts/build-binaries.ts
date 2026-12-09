import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8'));
const version: string = pkg.version;
const outDir = 'release';

mkdirSync(outDir, { recursive: true });

const presetDir = 'assets/presets';
const presets = Object.fromEntries(
  readdirSync(presetDir)
    .filter((name) => name.endsWith('.yml'))
    .map((name) => [
      name.slice(0, -4),
      readFileSync(`${presetDir}/${name}`, 'utf8'),
    ]),
);

const targets = [
  { bun: 'bun-darwin-arm64', suffix: 'darwin-arm64' },
  { bun: 'bun-darwin-x64', suffix: 'darwin-x64' },
  { bun: 'bun-linux-x64', suffix: 'linux-x64' },
  { bun: 'bun-linux-arm64', suffix: 'linux-arm64' },
];

for (const target of targets) {
  const outfile = `${outDir}/counselors-${target.suffix}`;
  const args = [
    'build',
    '--compile',
    '--target',
    target.bun,
    '--define',
    `__VERSION__="${version}"`,
    '--define',
    `__BUNDLED_PRESETS__=${JSON.stringify(presets)}`,
    '--outfile',
    outfile,
    './src/cli.ts',
  ];

  console.log(`Building ${outfile}...`);
  execFileSync('bun', args, { stdio: 'inherit' });
  if (process.platform === 'darwin' && target.suffix.startsWith('darwin-')) {
    const identity = process.env.COUNSELORS_CODESIGN_IDENTITY;
    const signature = identity
      ? [
          '--options',
          'runtime',
          '--timestamp',
          '--entitlements',
          'scripts/bun-entitlements.plist',
          '--sign',
          identity,
        ]
      : ['--sign', '-'];
    execFileSync('codesign', ['--force', ...signature, outfile], {
      stdio: 'inherit',
    });
    execFileSync('codesign', ['--verify', '--strict', outfile], {
      stdio: 'inherit',
    });
  }
}

console.log('Done.');
