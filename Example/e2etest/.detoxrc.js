const { execSync } = require('node:child_process');
// 与 CI 预热步骤共用同一份探测逻辑,避免两处各自实现选到不同设备。
const {
  detectIosSimulatorType,
} = require('./scripts/detect-ios-simulator-type.js');

function detectAndroidAvdName() {
  if (process.env.DETOX_AVD_NAME) {
    return process.env.DETOX_AVD_NAME;
  }

  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    return 'Pixel_3a_API_33_arm64-v8a';
  }

  try {
    const output = execSync('emulator -list-avds', {
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString();
    const avds = output
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    const preferredPatterns = [/^api34$/i, /\bapi[_-]?34\b/i, /\b34\b/];
    for (const pattern of preferredPatterns) {
      const preferredAvd = avds.find((item) => pattern.test(item));
      if (preferredAvd) {
        return preferredAvd;
      }
    }

    if (avds.length > 0) {
      return avds[0];
    }
  } catch {
    // fall through to default
  }

  return 'api34';
}

const iosSimulatorType = detectIosSimulatorType();
const androidAvdName = detectAndroidAvdName();
const iosSimulatorArch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
const androidArchitectures = process.env.DETOX_ANDROID_ARCHS
  ? ` -PreactNativeArchitectures=${process.env.DETOX_ANDROID_ARCHS}`
  : '';
const iosBuildBase =
  'xcodebuild -workspace ios/AwesomeProject.xcworkspace -UseNewBuildSystem=NO -scheme AwesomeProject -sdk iphonesimulator -destination "generic/platform=iOS Simulator" -derivedDataPath ios/build';

/** @type {import('detox').DetoxConfig} */
const config = {
  logger: {
    level: process.env.CI ? 'debug' : undefined,
  },
  testRunner: {
    args: {
      config: 'e2e/jest.config.js',
      // One worker everywhere; CI parallelism comes from separate jobs. A
      // second Android worker retries booting the same AVD until the job times
      // out (the 2026-07-30 e2e breakage), and two iOS simulators starve a
      // hosted macOS runner: one `simctl install` took 6 min instead of 25 s,
      // and local-merge failed its first attempt in all six sampled green runs.
      maxWorkers: 1,
      _: ['e2e'],
    },
  },
  artifacts: {
    plugins: {
      log: process.env.CI ? 'failing' : undefined,
      screenshot: process.env.CI ? 'failing' : undefined,
    },
  },
  apps: {
    'ios.debug': {
      type: 'ios.app',
      binaryPath:
        'ios/build/Build/Products/Debug-iphonesimulator/AwesomeProject.app',
      build: `${iosBuildBase} -configuration Debug ARCHS=${iosSimulatorArch} ONLY_ACTIVE_ARCH=YES`,
      start: 'scripts/start-rn.sh ios',
    },
    'ios.release': {
      type: 'ios.app',
      binaryPath:
        'ios/build/Build/Products/Release-iphonesimulator/AwesomeProject.app',
      build: `export RCT_NO_LAUNCH_PACKAGER=true && ${iosBuildBase} -configuration Release ARCHS=${iosSimulatorArch} ONLY_ACTIVE_ARCH=YES -quiet`,
    },
    'android.debug': {
      type: 'android.apk',
      binaryPath: 'android/app/build/outputs/apk/debug/app-debug.apk',
      build: `cd android && ./gradlew assembleDebug assembleAndroidTest -DtestBuildType=debug${androidArchitectures}`,
      start: 'scripts/start-rn.sh android',
      reversePorts: [8081],
    },
    'android.release': {
      type: 'android.apk',
      binaryPath: 'android/app/build/outputs/apk/release/app-release.apk',
      build: `cd android && ./gradlew assembleRelease assembleAndroidTest -DtestBuildType=release${androidArchitectures}`,
    },
  },
  devices: {
    simulator: {
      type: 'ios.simulator',
      device: {
        type: iosSimulatorType,
      },
      // CI 上没人看窗口:跳过 `open -a Simulator`(GUI 启动 + 持续渲染开销)
      headless: !!process.env.CI,
    },
    attached: {
      type: 'android.attached',
      device: {
        adbName: '.*',
      },
    },
    emulator: {
      type: 'android.emulator',
      device: {
        avdName: androidAvdName,
      },
    },
  },
  configurations: {
    'ios.sim.debug': {
      device: 'simulator',
      app: 'ios.debug',
    },
    'ios.sim.release': {
      device: 'simulator',
      app: 'ios.release',
    },
    'android.att.debug': {
      device: 'attached',
      app: 'android.debug',
    },
    'android.att.release': {
      device: 'attached',
      app: 'android.release',
    },
    'android.emu.debug': {
      device: 'emulator',
      app: 'android.debug',
    },
    'android.emu.release': {
      device: 'emulator',
      app: 'android.release',
    },
  },
};

module.exports = config;
