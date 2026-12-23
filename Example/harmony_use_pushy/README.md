## 运行harmony_use_pushy项目步骤

基于 React Native 0.86.3 + RNOH（`@rnoh/react-native-openharmony`）0.86.2。

工程引用的是 npm 包 `@react-native-oh/react-native-harmony` 自带的预编译包 `react_native_openharmony_release2.har`（C++ 与 ArkTS 均已编译）。ohpm 上的同版本源码包需要 HarmonyOS API 26 的 SDK 才能编译（`webSocket.WebSocketOpenInfo`）。

**注意⚠️**：`harmony/entry/src/main/ets/pages/Index.ets` 的 `RNApp` 配置适用于 RNOH 0.77 及以上。RNOH 0.72 仍会读取以下配置，接入时必须保留：

```ts
rnInstanceConfig: {
  createRNPackages,
  enableNDKTextMeasuring: true,
  enableBackgroundExecutor: false,
  enableCAPIArchitecture: true, // 默认 false，缺少会退回 ArkTS 架构
  arkTsComponentNames: [], // 必填
},
onSetUp: (rnInstance) => {
  rnInstance.enableFeatureFlag('ENABLE_RN_INSTANCE_CLEAN_UP')
},
```

### 1. 在项目根目录执行下面命令安装第三方依赖。
```
bun install
```

### 2. 本地debug 模式
```
bun run start
```
![image](./debug.png)

### 3. release 模式: 在项目根目录执行下面命令生成bundle包文件。
```
bun run build
```
说明：这个命令会在harmony/entry/src/main/resources/rawfile目录生成Hbundle.harmony.js和assets文件，同时会基于该内容在.pushy/output目录生成ppk包。

**注意⚠️**：在使用pushy bundle --platform harmony命令进行打包的默认bundle包名是Hbundle.harmony.js，不要随意修改包名，因为diff是匹配该包名进行生成的。

### 4. 使用DevEco Studio IDE打开harmony目录然后执行sync运行项目

**注意⚠️**：RNOH 0.82 的 debug 构建会把 `isDebugModeEnabled` 置为 true，此时 pushy 不会执行 markSuccess，热更新在下次启动时会被回滚。验证热更新请使用 release 构建（`buildMode=release`）。

![image](./sync.png)

### 5 运行效果图
![image](./demo.png)
