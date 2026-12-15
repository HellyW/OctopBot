# Android 本地开发实践

本文档总结 **OctopBot** 在本地 macOS 环境下的 Android 模拟器启动、Dev Client 编译、Metro 热更新、麦克风调试与常见问题排查。

## 1. 开发模式与重建边界

| 环节                                       | 命令               | 说明                                                                   |
| ------------------------------------------ | ------------------ | ---------------------------------------------------------------------- |
| JS/TS 业务代码修改与热更新（Fast Refresh） | `pnpm start`       | 直接修改 `src/` 下代码实时生效，无需重编原生工程                       |
| 编译并安装 Dev Client 到模拟器 / 真机      | `pnpm run android` | 调用 `expo run:android`，编译 `android/` 并安装 `com.tencent.octopbot` |

> 本项目依赖原生能力（语音识别、音频、图片选择等），统一使用 **Dev Client**（`com.tencent.octopbot`），不使用 Expo Go。

### 什么时候需要重新执行 `pnpm run android`？

- **不需要重编（直接 Metro 热更新）**：修改 `src/` 下的页面、组件、业务逻辑、样式、i18n 文案等纯 JS/TS 代码。
- **需要重编原生工程**：
  - 在 `package.json` 中增删带原生代码的依赖；
  - 修改 `app.json`、`app.config.js`、`plugins/` 或 `android/` 原生配置（例如权限、`expo-font` 字体、`scheme` 等）。

---

## 2. 环境准备

1. 安装 **Node.js 22** 与 **pnpm ≥ 10**（`package.json` 中的 `packageManager` 字段已固定版本，执行 `corepack enable` 即可）。
2. 安装 **JDK 17**（可通过 `mise` 管理，如 `mise where java@17.0.2`）与 **Android SDK**（macOS 默认位于 `~/Library/Android/sdk`）。
3. 在终端配置环境变量：

   ```zsh
   export ANDROID_HOME="$HOME/Library/Android/sdk"
   export JAVA_HOME="$(mise where java@17.0.2)"   # 或本机 JDK 17 安装路径
   export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
   ```

---

## 3. 日常开发流程

### Step 1：启动 Android 模拟器

```zsh
# 查看可用 AVD
emulator -list-avds

# 后台启动指定模拟器（示例：OctopBot_API36）
emulator -avd OctopBot_API36 -no-snapshot-load &

# 等待设备上线
adb wait-for-device
adb devices
```

### Step 2：首次编译并安装 Dev Client

```zsh
# 自动编译 APK、安装并拉起 Metro
pnpm run android

# 若已在另一个终端启动了 Metro，可跳过内置 bundler：
pnpm run android -- --no-bundler
```

### Step 3：日常纯 JS/TS 热更新

当模拟器中已安装最新 Dev Client 时，只需建立端口转发并启动 Metro：

```zsh
adb reverse tcp:8081 tcp:8081
pnpm start
```

若本机 `8081` 端口被其他进程占用，可更换端口并同步调整 `adb reverse`：

```zsh
adb reverse tcp:8081 tcp:8082
pnpm start -- --port 8082
```

如果拉起应用时系统弹出多个 `Open with` 选择框，可直接通过 `adb` 启动主 Activity：

```zsh
adb shell am start -n com.tencent.octopbot/.MainActivity
```

---

## 4. 模拟器接入 Mac 麦克风（语音输入调试）

如果在模拟器中测试语音输入 / 录音上传，需确认以下 4 项均已就绪：

1. **AVD 硬件配置**：确认 `~/.android/avd/<avd_name>.avd/config.ini` 中包含：
   ```ini
   hw.audioInput = yes
   hw.audioOutput = yes
   ```
2. **模拟器虚拟麦克风开关（最易遗漏）**：
   点击模拟器右侧悬浮工具栏的 **`...`**（Extended Controls）→ **Microphone** → 打开 **`Virtual microphone uses host audio input`**。
3. **macOS 系统隐私权限**：
   在 macOS **系统设置 → 隐私与安全性 → 麦克风** 中允许 **Android Emulator**（以及启动它的终端/IDE）访问麦克风；如刚开启权限，重启模拟器使其生效。
4. **App 内录音权限**：
   首次点击语音按钮时在弹窗允许，或通过 `adb` 预先授权：
   ```zsh
   adb shell pm grant com.tencent.octopbot android.permission.RECORD_AUDIO
   ```

> **提示**：若未配置云端 STT、走系统默认语音识别，模拟器需具备可用的 Google 语音服务（`com.google.android.googlequicksearchbox`）；若配置了云端 STT 录音上传，完成以上 4 步即可正常录制 Mac 麦克风音频。

---

## 5. 常见问题排查

| 现象 / 报错                                                                          | 原因                                                                                  | 解决方法                                                                                                                    |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `Unable to locate a Java Runtime` 或 `adb: command not found`                        | 未设置 `JAVA_HOME` 或 `ANDROID_HOME/platform-tools` 不在 `PATH`                       | 按第 2 节导出 `ANDROID_HOME`、`JAVA_HOME` 与 `PATH`                                                                         |
| `Class 'kotlin.reflect.KProperty' was compiled with an incompatible version`         | 本地残留了旧版本 `android/`（例如旧 Gradle 版本与当前插件 Kotlin 编译器不匹配）       | `android/` 由 CNG 生成且不入库，执行 `CI=1 EXPO_NO_TELEMETRY=1 npx expo prebuild --platform android --clean` 重新生成后重编 |
| `resource drawable/splashscreen_logo not found`（`:app:processDebugResources` 失败） | `app.json` 中 `expo-splash-screen` 仅配了纯色背景未配图，但 `styles.xml` 引用了该资源 | 在 `android/app/src/main/res/drawable/splashscreen_logo.xml` 放置透明 `<shape>` 占位（保留纯色启动页效果）后重新编译        |
| `Failed to get the SHA-1 for: .../node_modules/@expo/ui/.../Button/index.js`         | `@expo/ui` 升级后入口位于 `src/jetpack-compose/Button/index.tsx`                      | 检查 [metro.config.js](../metro.config.js) 中的 `expoUiButtonCandidates` 路径解析并加 `--clear` 重启 Metro                  |
| 旧版 APK 打开后一直黑屏                                                              | 模拟器中残留的旧版本客户端与当前 Metro JS Bundle 不匹配                               | 重新执行 `pnpm run android` 编译安装最新客户端，并用 `adb shell am start -n com.tencent.octopbot/.MainActivity` 拉起        |

---

## 6. E2E 与提交前检查

Android 是当前项目的 **Maestro E2E 基线平台**：

```zsh
maestro test .maestro/
```

提交代码前请确保本地门禁全部通过（遵循 [AGENTS.md](../AGENTS.md) 中的跨平台与样式规范）：

```zsh
pnpm run lint
pnpm run typecheck
pnpm test
pnpm run check:version
```
