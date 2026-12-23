// swift-tools-version: 6.0
import Foundation
import PackageDescription

// Swift Package Manager support for React Native >= 0.89 and Expo SDK >= 59.
// CocoaPods users are unaffected; see react-native-update.podspec.
//
// This one manifest describes two packages, because an Expo app reaches it
// through two symlinks and builds both:
//
//   <autolinking>/rnupdate/RNUpdate                spm/autolinking-plugin.js,
//       in every app. The native module: Objective-C++ and the C/C++ core.
//   <autolinking>/expo/direct/react-native-update  Expo's plugin, Expo apps
//       only. The Swift glue in ios/Expo, on top of the package above.
//
// SwiftPM derives a package's identity from the link's name and resolves
// relative paths against the link, so the two never collide and the native
// module is compiled once. Expo's plugin also reads the manifest in place, in
// node_modules, and has to see the Expo package there: it is the default.
let isNativePackage =
    URL(fileURLWithPath: Context.packageDirectory).lastPathComponent == "RNUpdate"

// SwiftPM walks the target's whole `path` before `sources` narrows it down.
// Only a source checkout has these; naming a missing path is a warning.
let excludedPaths = [
    "Example",
    "harmony",
    "node_modules",
    "scripts",
    "cpp/patch_core/tests",
    "cpp/update_flow_core/tests",
].filter { FileManager.default.fileExists(atPath: "\(Context.packageDirectory)/\($0)") }

// SwiftPM reports the last Package a manifest creates, so only one of the two
// may be constructed: these are functions on purpose.
func makeNativePackage() -> Package {
    Package(
        name: "RNUpdate",
        platforms: [.iOS("15.1")],
        products: [
            .library(name: "RNUpdate", targets: ["RNUpdate"]),
        ],
        dependencies: [
            .package(name: "ReactNative", path: "../../../../xcframeworks"),
            .package(name: "React-GeneratedCode", path: "../../../ios"),
            // 2.5.0 raised its floor to iOS 15.5, above React Native's own 15.1,
            // and SwiftPM refuses such a dependency instead of skipping it.
            .package(url: "https://github.com/ZipArchive/ZipArchive.git", .upToNextMinor(from: "2.4.3")),
        ],
        targets: [
            .target(
                name: "RNUpdate",
                dependencies: [
                    .product(name: "ReactHeaders", package: "ReactNative"),
                    .product(name: "ReactNativeHeaders", package: "ReactNative"),
                    .product(name: "ReactNativeDependenciesHeaders", package: "ReactNative"),
                    .product(name: "ReactAppHeaders", package: "React-GeneratedCode"),
                    .product(name: "ZipArchive", package: "ZipArchive"),
                ],
                path: ".",
                exclude: excludedPaths,
                // Keep in sync with the Core and RCTPushy subspecs.
                sources: [
                    "ios/RCTPushy",
                    "cpp/patch_core",
                    "cpp/update_flow_core",
                    "cpp/hpatch",
                    // <generated:vendored-sources> (scripts/contract.ts; bun scripts/generate-contract.ts)
                    "android/jni/HDiffPatch/libHDiffPatch/HPatch/patch.c",
                    "android/jni/HDiffPatch/file_for_patch.c",
                    "android/jni/lzma/C/LzmaDec.c",
                    "android/jni/lzma/C/Lzma2Dec.c",
                    // </generated:vendored-sources>
                ],
                // Not ios/pushy_build_time.txt: a resource lands in this
                // package's bundle with the committed, frozen value. The
                // plugin's build phase writes the file into the app instead.
                resources: [.copy("ios/PrivacyInfo.xcprivacy")],
                publicHeadersPath: "ios/include",
                cSettings: [
                    .define("NDEBUG", .when(configuration: .release)),
                ],
                cxxSettings: [
                    .define("RCT_NEW_ARCH_ENABLED", to: "1"),
                    .define("DEBUG", .when(configuration: .debug)),
                    .define("NDEBUG", .when(configuration: .release)),
                ],
                linkerSettings: [
                    .linkedLibrary("bz2"),
                    .linkedLibrary("z"),
                    .linkedFramework("Foundation"),
                    .linkedFramework("UIKit"),
                ]
            ),
        ],
        cxxLanguageStandard: .cxx20
    )
}

func makeExpoPackage() -> Package {
    Package(
        name: "react-native-update",
        platforms: [.iOS("16.4")],
        products: [
            // Expo's plugin looks the product up by the pod's name.
            .library(name: "react-native-update", targets: ["react_native_update"]),
        ],
        dependencies: [
            .package(path: "../ExpoModulesCoreHeaders"),
            .package(name: "RNUpdate", path: "../../../rnupdate/RNUpdate"),
        ],
        targets: [
            .target(
                // The module Expo's generated ExpoModulesProvider.swift imports.
                name: "react_native_update",
                dependencies: [
                    .product(name: "ExpoModulesCoreHeaders", package: "ExpoModulesCoreHeaders"),
                    .product(name: "RNUpdate", package: "RNUpdate"),
                ],
                path: "ios/Expo",
                // Every Expo SDK with SwiftPM support has the bundleURL hook.
                swiftSettings: [.define("EXPO_SUPPORTS_BUNDLEURL")]
            ),
        ],
        swiftLanguageModes: [.v5]
    )
}

let package = isNativePackage ? makeNativePackage() : makeExpoPackage()
