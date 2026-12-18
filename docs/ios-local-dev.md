# iOS 本地开发实践

本文档总结 **OctopBot** 在本地 macOS 环境下的 iOS 开发、真机/模拟器调试、热更新与打包工作流。

## 1. 开发模式与重建边界

| 环节                                       | 命令                     | 说明                                                                |
| ------------------------------------------ | ------------------------ | ------------------------------------------------------------------- |
| JS/TS 业务代码修改与热更新（Fast Refresh） | `pnpm start`             | 直接修改 `src/` 下代码实时生效，无需重编原生工程                    |
| 编译并安装 Dev Client 到模拟器 / 真机      | `pnpm run ios`           | 调用 `expo run:ios`，生成/更新 `ios/` 并编译 `com.tencent.octopbot` |
| 导出 `.ipa` 安装包                         | `pnpm run build:ios:ipa` | 执行 [scripts/build-ios-ipa.sh](../scripts/build-ios-ipa.sh) 打包   |

> 本项目依赖原生能力（语音识别、音频、图片选择、毛玻璃等），统一使用 **Dev Client**（`com.tencent.octopbot`），不使用 Expo Go。

### 什么时候需要重新执行 `pnpm run ios`？

- **不需要重编（直接 Metro 热更新）**：修改 `src/` 下的页面、组件、业务逻辑、样式、i18n 文案等纯 JS/TS 代码。
- **需要重编原生工程**：
  - 在 `package.json` 中增删带原生代码的依赖，或更新 `ios/Podfile` / CocoaPods 依赖；
  - 修改 `app.json`、`app.config.js`、`plugins/` 或 `ios/` 原生配置（例如 `expo-font` 字体、`scheme`、`infoPlist` 权限等）。

---

## 2. 环境准备

1. 安装 **Node.js 22** 与 **pnpm ≥ 10**（`package.json` 中的 `packageManager` 字段已固定版本，执行 `corepack enable` 即可）。
2. 安装完整版 **Xcode**（位于 `/Applications/Xcode.app`）及 **CocoaPods**（`pod`）。
3. **检查 `xcode-select` / `DEVELOPER_DIR`**：
   如果机器上 `xcode-select -p` 指向 `/Library/Developer/CommandLineTools`，执行 `expo run:ios`、`xcrun simctl`、`xcodebuild` 或 `maestro` 会失败。建议在当前终端导出环境变量，或直接切换系统默认路径：

   ```zsh
   export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
   # 或永久切换（需要管理员权限）：
   # sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
   ```

---

## 3. 日常开发流程

### Step 1：首次安装依赖并编译启动

```zsh
pnpm install
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer

# 默认启动（自动选择可用模拟器或已连接真机）
pnpm run ios

# 或指定特定模拟器（推荐 iOS 26.x 运行时，原因见第 5 节）
npx expo run:ios --device "iPhone 17"
```

查看本机可用的 iOS 模拟器列表：

```zsh
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcrun simctl list devices available
```

### Step 2：日常纯 JS/TS 热更新

当模拟器或真机上已经装好最新的 **OctopBot** Dev Client 后，日常开发只需启动 Metro：

```zsh
pnpm start
```

如果本机 `8081` 端口被其他进程（如 Harmony Metro 或代理工具）占用，可指定其他端口启动：

```zsh
pnpm start -- --port 8082
```

在模拟器桌面打开 **OctopBot** 即可连接 Metro 进行 Fast Refresh。

### Step 3：修改原生配置或依赖后重建

当改动了 `app.json`（如新增字体、修改 `scheme` 或插件权限）或增删了原生依赖时，建议清理并重新生成/编译：

```zsh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
npx expo prebuild --platform ios --clean
pnpm run ios
```

> 若仅更新了原生依赖版本而未改 `app.json` 插件配置，也可以直接执行 `(cd ios && pod install) && pnpm run ios`。

---

## 4. 打包 `.ipa`

仓库提供了打包脚本 [scripts/build-ios-ipa.sh](../scripts/build-ios-ipa.sh)：

```zsh
pnpm run build:ios:ipa
```

- **已配置签名**：设置 `IOS_TEAM_ID`（或 `IOS_EXPORT_OPTIONS_PLIST`）后，脚本会执行 `xcodebuild archive` 并通过 `-exportArchive` 导出已签名 `.ipa`。
- **无签名凭据回退**：未提供签名变量时，脚本自动以 `CODE_SIGNING_ALLOWED=NO` 构建并打包未签名 `.ipa` 到 `dist/` 目录，供外部重签名或侧载使用。

---

## 5. E2E 测试（Maestro）与模拟器版本说明

Maestro 流程位于 `.maestro/` 目录，在 iOS 上运行前需同样确保 `DEVELOPER_DIR` 指向 Xcode：

```zsh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
maestro test .maestro/
```

> **iOS 27 模拟器已知限制**：由于上游 React Native 在 iOS 27.x 模拟器上存在 XCUITest 无障碍树缺失问题（`react-native#57282`），虽然应用可正常渲染，但 Maestro 元素断言会失败。如需在本地调试或验证 iOS E2E，请使用 **iOS 26.x** 模拟器；当前项目的 E2E 基准环境仍以 Android 为准。

---

## 6. 常见问题排查

| 现象 / 报错                                                    | 原因                                                         | 解决方法                                                                                           |
| -------------------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `xcodebuild` / `simctl` 报错找不到工具或 SDK                   | `xcode-select -p` 指向 `/Library/Developer/CommandLineTools` | 执行 `export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer` 或用 `xcode-select -s` 切换 |
| `Unable to load script` 或连接不到 Metro                       | `8081` 端口未启动、被其他进程占用或真机与电脑不在同一局域网  | 确认 `pnpm start` 正常运行；端口冲突时换 `--port`；真机调试确认本地网络权限已授予                  |
| `Cannot find native module '...'` 或字体/URL Scheme 修改未生效 | 新增原生依赖或修改 `app.json` 后未重建 Dev Client            | 执行 `npx expo prebuild --platform ios` 并重新运行 `pnpm run ios`                                  |
| CocoaPods 编译失败或头文件找不到                               | `ios/Pods` 与 `package.json` 依赖不一致                      | 执行 `(cd ios && pod install --repo-update)` 后重新运行 `pnpm run ios`                             |
| Maestro 在 iOS 27 模拟器上找不到界面元素                       | `react-native#57282` 导致的 XCUITest 无障碍树缺失            | 切换到 **iOS 26.x** 模拟器运行，或使用 Android 模拟器跑 Maestro 基线                               |

---

## 7. 提交前检查

提交代码前请确保本地门禁全部通过（遵循 [AGENTS.md](../AGENTS.md) 中的工程规范，不要在 `src/` 页面组件中直接引入 `Platform.OS` 或硬编码颜色/尺寸）：

```zsh
pnpm run lint
pnpm run typecheck
pnpm test
pnpm run check:version
```
