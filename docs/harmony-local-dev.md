# 鸿蒙（HarmonyOS）本地 + 远端混合开发实践

本文档总结在 **远端 Linux 编译 `.hap`、本地 Mac 预览与热更新** 的鸿蒙日常开发工作流。

## 1. 架构与分工

| 环节                                       | 执行位置                 | 说明                                                          |
| ------------------------------------------ | ------------------------ | ------------------------------------------------------------- |
| JS/TS 业务代码修改与热更新（Fast Refresh） | **本地 Mac**             | 运行 `pnpm run start:harmony`，直接修改 `src/` 下代码实时生效 |
| 模拟器 / 真机运行与调试                    | **本地 Mac**             | 通过 DevEco Studio 模拟器或真机连接 `hdc`                     |
| 原生工程编译（C++ / ArkTS / `.hap` 打包）  | **远端 Linux**（或本机） | 运行 `pnpm run build:harmony` 生成 `.hap`                     |

### 什么时候需要去远端重编 `.hap`？

- **不需要重编（本地改完直接热更新）**：修改 `src/` 下的页面、组件、逻辑、样式、i18n 文案等纯 JS/TS 代码。
- **需要重编 `.hap`**：
  - 在 `package.json` 中增删带原生代码的依赖（或修改 `@react-native-ohos/*` / `@expo-harmony/*` 版本）；
  - 修改 `app.json`、`app.config.js`、`plugins/` 或 `harmony/` 原生配置。

---

## 2. 远端 Linux 编译 `.hap`

### 环境准备

1. 安装 **Node.js 22** 与 **pnpm ≥ 10**。
2. 安装华为官方 **Command Line Tools for HarmonyOS (Linux)**（包含 `ohpm`、`hvigorw`、HarmonyOS SDK 与内置 JBR），并配置环境变量：
   ```bash
   export DEVECO_SDK_HOME="<linux-cli-tools>/sdk"
   export JAVA_HOME="<linux-cli-tools>/jbr" # 或工具链自带 JDK 目录
   export PATH="<linux-cli-tools>/bin:<linux-cli-tools>/tools/ohpm/bin:<linux-cli-tools>/tools/hvigor/bin:$PATH"
   ```

### 编译命令

```bash
git pull
pnpm install --frozen-lockfile

# 1. 编译 Debug 版 HAP（用于连接本地 Metro 热更新，日常开发推荐）
HARMONY_VARIANT=debug pnpm run build:harmony

# 2. 编译 Release 版 HAP（内嵌 Hermes JS Bundle，不连 Metro 离线直接预览）
pnpm run build:harmony
```

产物默认输出至：`dist/octopbot-<version>-harmony-unsigned.hap`（可通过 `EXPO_HARMONY_SIGNING_CONFIG_FILE` 注入签名配置生成已签名 `.hap`）。

---

## 3. 本地 Mac 安装与热更新启动

### 环境准备

- 安装 DevEco Studio（Mac），确保已创建并启动至少一个 HarmonyOS 模拟器（或在真机开启 USB 调试）。
- 将 `hdc` 加入 `PATH`：
  ```zsh
  export PATH="/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/toolchains:$PATH"
  ```

### Step 1：确认设备在线并安装 `.hap`

```zsh
# 若未启动模拟器，可先从 DevEco Studio Device Manager 启动，或命令行启动：
# /Applications/DevEco-Studio.app/Contents/tools/emulator/Emulator -hvd "Mate 90 Pro" &

hdc list targets   # 看到设备标识（如 127.0.0.1:5555）即就绪
hdc install -r ./octopbot-<version>-harmony-unsigned.hap
```

> 若安装的是 **Release 版 `.hap`**，至此直接点击桌面图标即可离线运行，无需后续 Metro 步骤。

### Step 2：本地随机端口启动 Metro 并建立端口转发

RNOH 在 Debug 模式下**设备端默认请求 `localhost:8081`**。由于本机 Mac 的 `8081` 常被 iOS Metro 或 VPN/代理软件占用，推荐在本机使用**随机空闲端口**启动 Metro，并通过 `hdc rport` 把设备端的 `8081` 转发到该随机端口（无需为此重编 HAP）：

```zsh
export PATH="/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/toolchains:$PATH"

# 1. 随机获取一个本机空闲端口
PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("",0)); print(s.getsockname()[1]); s.close()')
echo "Using local Metro port: $PORT"

# 2. 将设备/模拟器内的 8081 转发到本机随机端口 $PORT
hdc rport tcp:8081 tcp:$PORT

# 3. 启动 Harmony 专用 Metro
pnpm run start:harmony --port $PORT
```

> 关键检查：`hdc rport` 必须输出 `Forwardport result:OK`。如果出现 `[Fail]TCP Port listen failed at 8081`，说明模拟器内残留了旧端口监听，见下方排查。

### Step 3：启动应用并热更新

确保模拟器屏幕处于**解锁状态**，另开一个终端启动应用：

```zsh
export PATH="/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/toolchains:$PATH"
hdc shell aa force-stop com.tencent.octopbot
hdc shell aa start -a EntryAbility -b com.tencent.octopbot
```

Metro 终端输出 `harmony Bundled ...ms node_modules/expo-router/entry.js` 后，App 即加载完成；之后在本地修改 `src/` 代码保存即可自动热更新。

---

## 4. 常见问题排查

| 现象 / 报错                                                         | 原因                                                                                 | 解决方法                                                                                               |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `hdc list targets` 返回 `[Empty]`                                   | 模拟器未启动或真机未连接                                                             | 在 Device Manager 启动模拟器后再执行 `hdc install` / `hdc rport`                                       |
| `[Fail]TCP Port listen failed at 8081`                              | 模拟器内 `hdcd` 进程仍持有之前绑定的 `8081` 监听（`hdc kill -r` 无法释放设备侧监听） | **彻底关闭并重启模拟器**（或执行 `hdc shell reboot`），待上线后重新运行 `hdc rport tcp:8081 tcp:$PORT` |
| 打开应用白屏约 60 秒后报错 `Unable to prepare the Expo React root.` | `hdc rport` 未生效，或本机 `8081` 被 VPN/其他进程占用导致请求超时                    | 确认 `hdc rport tcp:8081 tcp:$PORT` 返回 `OK`，且不要把本机 Metro 启在被占用的 `8081` 上               |
| `Error Code: 10106102`（`screen is locked`）                        | 模拟器当前处于锁屏状态，系统禁止自动解锁拉起 Ability                                 | 在模拟器上手动划屏解锁后重新启动应用                                                                   |
| `Cannot find native module '...'` 或图标不显示                      | 缺少对应 `@react-native-ohos/*` / `@expo-harmony/*` 原生适配，或未重编 Debug HAP     | 确认依赖已正确 autolinking（`npx expo-harmony modules list`），并在远端重新编译安装 Debug HAP          |
