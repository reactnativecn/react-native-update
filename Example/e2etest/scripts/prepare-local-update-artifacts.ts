#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  LOCAL_UPDATE_FILES,
  LOCAL_UPDATE_HASHES,
  LOCAL_UPDATE_LABELS,
} from '../e2e/localUpdateConfig';

type DiffCommandRunner = {
  hdiff: (options: {
    args: [string, string];
    options: {
      output: string;
      customDiff?: (oldSource?: Buffer, newSource?: Buffer) => Buffer;
      customHdiffModule?: Pick<
        HdiffModule,
        'diff' | 'patch' | 'diffStream' | 'patchStream'
      >;
      hbcTransform?: true;
      bundleStreamThreshold?: number;
      'no-interactive': true;
    };
  }) => Promise<void>;
  hdiffFromApk: PackageDiffCommand;
  hdiffFromApp: PackageDiffCommand;
};

type PackageDiffCommand = (options: {
  args: [string, string];
  options: {
    output: string;
    customDiff: (oldSource?: Buffer, newSource?: Buffer) => Buffer;
    'no-interactive': true;
  };
}) => Promise<void>;

type HdiffModule = {
  diff?: (oldSource?: Buffer, newSource?: Buffer) => Buffer;
  patch?: (oldSource?: Buffer, patchSource?: Buffer) => Buffer;
  diffStream?: (
    oldFile: string,
    newFile: string,
    patchFile: string
  ) => Promise<void>;
  patchStream?: (
    oldFile: string,
    patchFile: string,
    newFile: string
  ) => Promise<void>;
} & ((oldSource?: Buffer, newSource?: Buffer) => Buffer);

type HdiffModuleInfo = {
  modulePath: string;
  hdiffModule: HdiffModule;
  customDiff: (oldSource?: Buffer, newSource?: Buffer) => Buffer;
};

const projectRoot = process.cwd();
const platform = process.env.E2E_PLATFORM || 'ios';
const artifactsRoot = path.join(projectRoot, '.e2e-artifacts');
const artifactsDir = path.join(artifactsRoot, platform);
const diffTimeoutMs = 5 * 60_000;
const localRegistry =
  process.env.PUSHY_REGISTRY || process.env.RNU_API || 'http://127.0.0.1:65535';
// Linux 上不再硬编码回退:node-hdiffpatch 已带 linux 预编译产物,先尝试
// 真 diff(让 Android CI 也覆盖 hpatch 路径),装载失败才回退 full 包。
// 这个盲区曾让"标 lzma2 存原文"的兼容回归只在 iOS 上暴露。
let useFullFallbackArtifacts = process.env.RNU_E2E_FULL_FALLBACK === 'true';

function resolveCliRoot() {
  const candidates = [
    process.env.RNU_CLI_ROOT,
    path.resolve(projectRoot, '../../../react-native-update-cli'),
    path.resolve(projectRoot, '../../react-native-update-cli'),
  ].filter(Boolean) as string[];

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return candidate;
    }
  }

  throw new Error(
    `react-native-update-cli not found. Tried: ${candidates.join(', ')}`
  );
}

const cliRoot = resolveCliRoot();
const cliPkg = JSON.parse(
  fs.readFileSync(path.join(cliRoot, 'package.json'), 'utf8')
);
const binRelative =
  typeof cliPkg.bin === 'string'
    ? cliPkg.bin
    : (cliPkg.bin?.pushy ?? Object.values(cliPkg.bin ?? {})[0]);
if (!binRelative) {
  throw new Error(
    `react-native-update-cli package.json has no bin entry. Tried: ${cliRoot}`
  );
}
const cliEntry = path.join(cliRoot, binRelative);

if (!['ios', 'android', 'harmony'].includes(platform)) {
  throw new Error(`Unsupported E2E_PLATFORM: ${platform}`);
}

// The harmony e2e app lives in the RNOH example project (RN 0.86; RNOH has
// no release for this project's RN version), so its bundles are built from there.
const harmonyProjectRoot = path.resolve(projectRoot, '../harmony_use_pushy');
const bundleProjectRoot =
  platform === 'harmony' ? harmonyProjectRoot : projectRoot;
// The signed release hap the device runs. Its rawfile bundle is the pdiff
// origin, so the package diff can only be made once this hap exists — which is
// after artifact prep (build-harmony-e2e.sh reruns this script with
// E2E_HARMONY_PACKAGE_DIFF_ONLY=true right after assembleHap).
const harmonyHapPath = path.join(
  harmonyProjectRoot,
  'harmony/entry/build/default/outputs/default/entry-default-signed.hap'
);

if (!fs.existsSync(cliEntry)) {
  throw new Error(`react-native-update-cli entry not found: ${cliEntry}`);
}

const { diffCommands } = require(path.join(cliRoot, 'lib/exports.js')) as {
  diffCommands: DiffCommandRunner;
};

// A cold Metro bundle on a GitHub macOS runner regularly needs well over two
// minutes, so the old 120s cap killed a healthy `pushy bundle` mid-flight
// (spawnSync ETIMEDOUT). This is a stuck-process guard, not a perf budget —
// the step and job timeouts already bound the happy path.
const PUSHY_TIMEOUT_MS = 300_000;

function runPushy(args: string[], cwd: string): string {
  const cliNodeModules = path.join(cliRoot, 'node_modules');
  const projectNodeModules = path.join(projectRoot, 'node_modules');
  const nodePath = [projectNodeModules, cliNodeModules];
  if (process.env.NODE_PATH) {
    nodePath.push(process.env.NODE_PATH);
  }
  const result = spawnSync('node', [cliEntry, ...args], {
    cwd,
    // capture the CLI's own progress lines (hermes base / verification) so the
    // artifact step can assert on them; still echo everything for the CI log
    stdio: ['inherit', 'pipe', 'pipe'],
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_PATH: nodePath.join(path.delimiter),
      NO_INTERACTIVE: 'true',
      PUSHY_REGISTRY: localRegistry,
      RNU_API: localRegistry,
    },
    timeout: PUSHY_TIMEOUT_MS,
  });

  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (output) {
    process.stdout.write(output.endsWith('\n') ? output : `${output}\n`);
  }
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `pushy ${args.join(' ')} failed with exit code ${result.status}`
    );
  }
  return output;
}

// `bundle` defaults to --hermesBase auto, which would ask the (unreachable)
// update server for a base. The artifacts are explicit instead: the chain root
// (v1) compiles without a base and every later version compiles against v1's
// HBC, so the ppk/v2-track patches applied on device exercise hermesc's delta
// mode end to end — exactly what production builds produce from v2.22 on.
const HERMES_BASE_ATTEMPTED = /-base-bytecode=/;
const HERMES_BASE_VERIFIED =
  /(verified equivalent to a plain compile|字节码与普通编译等价)/;
const HERMES_COMPILED = /(Hermes enabled, now compiling|Hermes 已启用)/;
// Android is detected from gradle.properties; iOS detection looks for
// ios/Pods/hermes-engine, which the CI job does not have when the built app
// comes from cache (pod install is skipped) — so ask for Hermes explicitly on
// both. Harmony keeps the CLI's own detection.
const FORCE_HERMES_PLATFORMS = new Set(['android', 'ios']);

function installHdiffModule() {
  const bunResult = spawnSync(
    'bun',
    ['add', '--no-save', '--trust', 'node-hdiffpatch'],
    {
      cwd: cliRoot,
      stdio: 'inherit',
      env: process.env,
      timeout: 120_000,
    }
  );
  if (bunResult.status === 0) {
    return;
  }

  const npmResult = spawnSync(
    'npm',
    [
      'install',
      '--no-save',
      '--package-lock=false',
      '--legacy-peer-deps',
      'node-hdiffpatch',
    ],
    {
      cwd: cliRoot,
      stdio: 'inherit',
      env: process.env,
      timeout: 120_000,
    }
  );
  if (npmResult.error) {
    throw npmResult.error;
  }
  if (npmResult.status !== 0) {
    throw new Error(
      `npm install node-hdiffpatch failed with exit code ${npmResult.status}`
    );
  }
}

function ensureHdiffModule(): HdiffModuleInfo {
  const modulePath = path.join(cliRoot, 'node_modules/node-hdiffpatch');
  if (!fs.existsSync(modulePath)) {
    console.log('node-hdiffpatch not found, installing...');
    installHdiffModule();
  }
  if (!fs.existsSync(modulePath)) {
    throw new Error(`Failed to install node-hdiffpatch under: ${cliRoot}`);
  }
  const hdiffModule = require(modulePath) as HdiffModule;
  const customDiff = hdiffModule.diff || hdiffModule;
  if (typeof customDiff !== 'function') {
    throw new Error(
      `node-hdiffpatch did not expose a diff function: ${modulePath}`
    );
  }
  customDiff(
    Buffer.from('rnu-hdiff-smoke-old'),
    Buffer.from('rnu-hdiff-smoke-new')
  );
  return { modulePath, hdiffModule, customDiff };
}

function prepareDir() {
  fs.rmSync(artifactsDir, { recursive: true, force: true });
  fs.mkdirSync(artifactsDir, { recursive: true });
}

function bundleTo(entryFile: string, outputFile: string, hermesBase?: string) {
  console.log(
    `Bundling ${entryFile} -> ${outputFile}${
      hermesBase ? ` (hermes base: ${path.basename(hermesBase)})` : ''
    }`
  );
  const output = runPushy(
    [
      'bundle',
      '--platform',
      platform,
      '--entryFile',
      entryFile,
      '--dev',
      'false',
      // The harmony bundler path in the CLI drives Metro itself.
      ...(platform === 'harmony' ? [] : ['--rncli']),
      '--output',
      outputFile,
      '--hermesBase',
      hermesBase ?? 'none',
      ...(FORCE_HERMES_PLATFORMS.has(platform) ? ['--hermes'] : []),
      '--no-interactive',
    ],
    bundleProjectRoot
  );
  verifyGeneratedFile(`bundle ${entryFile}`, outputFile);
  if (hermesBase && HERMES_COMPILED.test(output)) {
    // The base compile and its equivalence check must both have happened; a
    // silent fallback to the plain compile would leave the delta-mode bytecode
    // path untested while the job still goes green.
    if (
      !HERMES_BASE_ATTEMPTED.test(output) ||
      !HERMES_BASE_VERIFIED.test(output)
    ) {
      const message = `bundle ${entryFile}: expected a verified hermes base compile against ${path.basename(
        hermesBase
      )}, but the CLI output shows none`;
      if (process.env.CI) {
        throw new Error(message);
      }
      console.warn(message);
    }
  }
}

function verifyGeneratedFile(label: string, filePath: string) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${label} file not found after generation: ${filePath}`);
  }
  console.log(
    `Verified ${label}: ${filePath} (${fs.statSync(filePath).size} bytes)`
  );
}

function writeFallbackPatch(label: string, filePath: string) {
  fs.writeFileSync(
    filePath,
    [
      `Invalid ${label} placeholder.`,
      'The local e2e server advertises a full package fallback for this artifact.',
      '',
    ].join('\n')
  );
  verifyGeneratedFile(`${label} fallback`, filePath);
}

async function keepProcessAlive<T>(
  label: string,
  promise: Promise<T>,
  timeoutMs = diffTimeoutMs
) {
  const timer = setInterval(() => {}, 1000);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearInterval(timer);
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

async function generatePpkDiff(
  origin: string,
  next: string,
  output: string,
  customDiff: (oldSource?: Buffer, newSource?: Buffer) => Buffer
) {
  console.log(
    `Running hdiff ppk: ${origin} -> ${next} (${fs.statSync(origin).size} -> ${
      fs.statSync(next).size
    } bytes)`
  );
  await keepProcessAlive(
    'ppk diff',
    diffCommands.hdiff({
      args: [origin, next],
      options: {
        output,
        customDiff,
        'no-interactive': true,
      },
    })
  );
  verifyGeneratedFile('ppk diff', output);
}

async function generateV2TrackPpkDiff(
  origin: string,
  next: string,
  output: string,
  hdiff: HdiffModuleInfo
) {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(hdiff.modulePath, 'package.json'), 'utf8')
  ) as { version?: string };
  const patch = hdiff.hdiffModule.patch;
  const diffStream = hdiff.hdiffModule.diffStream;
  const patchStream = hdiff.hdiffModule.patchStream;
  if (!patch || !diffStream || !patchStream) {
    throw new Error(
      'node-hdiffpatch must expose patch, diffStream, and patchStream for v2-track diff'
    );
  }

  console.log(
    `Running v2-track hdiff ppk with node-hdiffpatch ${
      pkg.version ?? 'unknown'
    }: ${origin} -> ${next} (${fs.statSync(origin).size} -> ${
      fs.statSync(next).size
    } bytes)`
  );
  await keepProcessAlive(
    'v2-track ppk diff',
    diffCommands.hdiff({
      args: [origin, next],
      options: {
        output,
        'no-interactive': true,
        hbcTransform: true,
        bundleStreamThreshold: 1,
        customHdiffModule: {
          diff: hdiff.customDiff,
          patch,
          diffStream,
          patchStream,
        },
      },
    })
  );
  verifyGeneratedFile('v2-track ppk diff', output);
}

async function generateAndroidPackageDiff(
  apkPath: string,
  next: string,
  output: string,
  customDiff: (oldSource?: Buffer, newSource?: Buffer) => Buffer
) {
  console.log(
    `Running hdiffFromApk: ${apkPath} -> ${next} (${
      fs.statSync(apkPath).size
    } -> ${fs.statSync(next).size} bytes)`
  );
  await keepProcessAlive(
    'package diff',
    diffCommands.hdiffFromApk({
      args: [apkPath, next],
      options: {
        output,
        customDiff,
        'no-interactive': true,
      },
    })
  );
  verifyGeneratedFile('package diff', output);
}

async function generateHarmonyPackageDiff(v3: string) {
  const output = path.join(artifactsDir, LOCAL_UPDATE_FILES.packageDiff);
  if (!fs.existsSync(harmonyHapPath)) {
    // Fresh checkout: build-harmony-e2e.sh produces the hap and comes back
    // for this step. The server would serve a broken pdiff otherwise.
    console.warn(
      `Harmony hap not found yet (${harmonyHapPath}); package diff deferred.`
    );
    writeFallbackPatch('package diff', output);
    return;
  }
  if (useFullFallbackArtifacts) {
    writeFallbackPatch('package diff', output);
    return;
  }
  const { customDiff } = ensureHdiffModule();
  console.log(
    `Running hdiffFromApp: ${harmonyHapPath} -> ${v3} (${
      fs.statSync(harmonyHapPath).size
    } -> ${fs.statSync(v3).size} bytes)`
  );
  await keepProcessAlive(
    'harmony package diff',
    diffCommands.hdiffFromApp({
      args: [harmonyHapPath, v3],
      options: { output, customDiff, 'no-interactive': true },
    })
  );
  verifyGeneratedFile('harmony package diff', output);
}

async function main() {
  if (
    platform === 'harmony' &&
    process.env.E2E_HARMONY_PACKAGE_DIFF_ONLY === 'true'
  ) {
    const v3 = path.join(artifactsDir, LOCAL_UPDATE_FILES.packageFull);
    if (!fs.existsSync(v3)) {
      throw new Error(
        `v3 artifact missing: ${v3}; run the full prepare first.`
      );
    }
    await generateHarmonyPackageDiff(v3);
    return;
  }
  prepareDir();

  const v1 = path.join(artifactsDir, LOCAL_UPDATE_FILES.full);
  const v2 = path.join(artifactsDir, LOCAL_UPDATE_FILES.ppkFull);
  const v3 = path.join(artifactsDir, LOCAL_UPDATE_FILES.packageFull);
  const v4 = path.join(artifactsDir, LOCAL_UPDATE_FILES.v2TrackFull);
  const ppkDiff = path.join(artifactsDir, LOCAL_UPDATE_FILES.ppkDiff);
  const v2TrackDiff = path.join(artifactsDir, LOCAL_UPDATE_FILES.v2TrackDiff);

  // v1 is the epoch root (plain compile); v2/v3/v4 are siblings compiled with
  // hermesc -base-bytecode=v1, so every patch below carries delta-mode bytecode.
  bundleTo('e2e/entry.v1.ts', v1);
  bundleTo('e2e/entry.v2.ts', v2, v1);
  if (platform === 'android' || platform === 'harmony') {
    bundleTo('e2e/entry.v3.ts', v3, v1);
  }
  bundleTo('e2e/entry.v4.ts', v4, v1);

  if (platform === 'android') {
    const apkPath = path.join(
      projectRoot,
      'android/app/build/outputs/apk/release/app-release.apk'
    );

    if (!fs.existsSync(apkPath)) {
      throw new Error(
        `Android release apk not found: ${apkPath}. Run detox build android.emu.release first.`
      );
    }

    fs.copyFileSync(apkPath, path.join(artifactsDir, LOCAL_UPDATE_FILES.apk));
    const packageDiffPath = path.join(
      artifactsDir,
      LOCAL_UPDATE_FILES.packageDiff
    );

    let androidHdiff: HdiffModuleInfo | null = null;
    if (!useFullFallbackArtifacts) {
      try {
        androidHdiff = ensureHdiffModule();
      } catch (error) {
        // CI 上静默降级会让 hpatch/pdiff 路径悄悄失去覆盖(正是这次
        // "标 lzma2 存原文"回归被藏住的机制),必须响亮失败;
        // 本地开发机才允许退回 full 包,fallback 需要显式 env 才能在 CI 用。
        if (process.env.CI) {
          throw error;
        }
        console.warn(
          `node-hdiffpatch unavailable (${
            error instanceof Error ? error.message : String(error)
          }), falling back to full package artifacts.`
        );
        useFullFallbackArtifacts = true;
      }
    }

    if (!androidHdiff) {
      console.log('Using full package fallback artifacts for Android.');
      writeFallbackPatch('ppk diff', ppkDiff);
      writeFallbackPatch('package diff', packageDiffPath);
    } else {
      const { customDiff } = androidHdiff;

      console.log('Generating ppk diff...');
      await generatePpkDiff(v1, v2, ppkDiff, customDiff);

      console.log('Generating package diff...');
      await generateAndroidPackageDiff(
        apkPath,
        v3,
        packageDiffPath,
        customDiff
      );

      console.log('Generating v2-track ppk diff...');
      await generateV2TrackPpkDiff(v3, v4, v2TrackDiff, androidHdiff);
    }
  } else {
    if (useFullFallbackArtifacts) {
      console.log(`Using full package fallback artifacts for ${platform}.`);
      writeFallbackPatch('ppk diff', ppkDiff);
    } else {
      const hdiff = ensureHdiffModule();

      console.log('Generating ppk diff...');
      await generatePpkDiff(v1, v2, ppkDiff, hdiff.customDiff);

      // Harmony runs the same chain as Android (v2 -> pdiff v3 -> v4), so
      // its v2-track diff starts from v3.
      console.log('Generating v2-track ppk diff...');
      await generateV2TrackPpkDiff(
        platform === 'harmony' ? v3 : v2,
        v4,
        v2TrackDiff,
        hdiff
      );
    }
    if (platform === 'harmony') {
      console.log('Generating harmony package diff...');
      await generateHarmonyPackageDiff(v3);
    }
  }

  const manifestPath = path.join(artifactsDir, 'manifest.json');
  fs.writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        platform,
        generatedAt: new Date().toISOString(),
        hashes: LOCAL_UPDATE_HASHES,
        labels: LOCAL_UPDATE_LABELS,
        files: LOCAL_UPDATE_FILES,
        fullFallback: useFullFallbackArtifacts,
      },
      null,
      2
    )
  );
  console.log(`Manifest written to ${manifestPath}`);
}

main()
  .then(() => {
    console.log('prepare-local-update-artifacts completed successfully.');
  })
  .catch((error) => {
    console.error('prepare-local-update-artifacts failed:');
    console.error(error);
    process.exit(1);
  });
