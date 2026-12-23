// SwiftPM autolinking plugin, run by React Native's `spm add` / `update` and
// by every build-time sync (react-native/scripts/spm/autolinking-plugins.js).
//
// Package.swift alone would link the library, but a package cannot add a build
// phase to the app, and the app needs one: pushy_build_time.txt in the app's
// root identifies the binary. The CLI refuses to upload an IPA without it, and
// the server compares it with the +buildTime a device reports. The podspec's
// script phase does this job for CocoaPods.
const fs = require('node:fs');
const path = require('node:path');

const NAME = 'RNUpdate';

// React Native does not link a library that has a plugin, so link it here, at
// the depth of its own libs/<name>: Package.swift's relative paths rely on it.
// Not in libs/ itself, which every sync prunes. An unchanged link is left
// alone, because Xcode loses a package whose directory is recreated.
function linkPackage(outputDir) {
  const link = path.join(outputDir, 'rnupdate', NAME);
  const target = path.resolve(__dirname, '..');
  const current = fs.lstatSync(link, { throwIfNoEntry: false });
  if (current?.isSymbolicLink() && fs.readlinkSync(link) === target) {
    return link;
  }
  fs.rmSync(link, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link);
  return link;
}

module.exports = ({ outputDir }) => ({
  packageDependencies: [{ name: NAME, path: linkPackage(outputDir) }],
  productDependencies: [{ name: NAME, package: NAME }],
  watchPaths: [path.resolve(__dirname, '../Package.swift')],
  scriptPhases: [
    {
      id: 'react-native-update/build-time',
      name: '[react-native-update] Generate build time',
      script:
        'set -e\nmkdir -p "$(dirname "$SCRIPT_OUTPUT_FILE_0")"\ndate +%s > "$SCRIPT_OUTPUT_FILE_0"\n',
      position: 'end',
      outputPaths: [
        '$(TARGET_BUILD_DIR)/$(UNLOCALIZED_RESOURCES_FOLDER_PATH)/pushy_build_time.txt',
      ],
      // Refresh the stamp on every build, incremental ones included.
      alwaysOutOfDate: true,
    },
  ],
});
