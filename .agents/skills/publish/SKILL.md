---
name: publish
description: >-
  发版 OctopBot 移动客户端（单分支 + chore PR + Actions 构建）：从 develop 切 chore/release-x.y.z，升级 app.json 与
  package.json 版本、过质量门，开一个 chore 的 PR 合回 develop，合入后在 develop tip 打 v* tag 并推送，
  由 .github/workflows/release.yml 建草稿 Release，并行打 APK、IPA、HAP，写完说明后上传到 COS
  octopbot/release/<version>/，再发布草稿（提交商店仅在用户明确要求时）。
  在用户说「发版」「发布」「release」「bump version」「切版本」「打个 tag」「上传构建」时使用。
disable-model-invocation: true
---

# Publish / 发版

`develop` 既是集成分支也是发版分支——没有 `main`，也不切长命 release 分支。
版本改动走 **chore 分支 + PR 合回 develop**；合入后 tag 打在 `develop` tip。构建只走 `.github/workflows/release.yml`：Gradle 打 Android APK，`ios-build.yml` 打 IPA，`scripts/build-harmony-hap.sh` 打 HAP。不用 EAS，也不需要 Expo 账号。

```
chore/release-A.B.C ──PR(squash)──▶ develop ──tag vA.B.C──▶ Release
  verify → draft → APK ∥ IPA ∥ HAP → notes → COS octopbot/release/A.B.C/ → publish
```

**开始时宣告：** "正在使用 publish 技能发布版本 {VERSION}。"

## 配置项

| 配置项                   | 默认值                          | 说明                                                         |
| ------------------------ | ------------------------------- | ------------------------------------------------------------ |
| `VERSION_FILE`           | `app.json`                      | 版本唯一真源：`expo.version`                                 |
| `SECONDARY_VERSION_FILE` | `package.json`                  | 必须与 `expo.version` 相等                                   |
| `LOCK_FILE`              | `pnpm-lock.yaml`                | 不记录根包版本，升号不需要动它                               |
| `LICENSES_FILE`          | `src/legal/licenses.json`       | 依赖变更时用 `pnpm run licenses` 重建                        |
| `VERSION_GUARD`          | `pnpm run check:version`        | CI 门：两个版本号必须相等                                    |
| `TAG_PREFIX`             | `v`                             | 生成 `v1.0.0-alpha.2` 风格标签                               |
| `REMOTE`                 | `origin`                        | Git 远程仓库名                                               |
| `BRANCH`                 | `develop`                       | 唯一的集成分支，也是发版分支（PR 的目标、tag 的落点）        |
| `WORK_BRANCH_PREFIX`     | `chore/release-`                | 版本 PR 用的短命分支，命名沿用仓库 `chore/...` 习惯          |
| `MERGE_METHOD`           | `squash`                        | 与仓库既有 PR 一致：squash 后 develop 只多一条 release 提交  |
| `WORKFLOW_FILE`          | `.github/workflows/release.yml` | tag 推上去后由它构建 APK / IPA / HAP 并发布；技能不本地打包  |
| `WORKFLOW_NAME`          | `Release`                       | `gh run list --workflow Release` 用的名字                    |
| `VERSION_CODE_BASE`      | `0`                             | versionCode = 基数 + `github.run_number`，定义在 release.yml |

**一次性接入（首次发版前必须就位，否则 workflow 会在对应 job 明确报错）：**

签名四个仓库 secret，缺一不可——签名必须是真 keystore，debug 签名的包不能分发：

- `ANDROID_KEYSTORE_BASE64` — release keystore 的 base64
- `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_ALIAS` / `ANDROID_KEY_PASSWORD`

COS 五个仓库 secret，名称与 Octop 主仓相同（可以是同一个桶；对象键前缀是 `octopbot/release/<version>/`，不会写进 `octop/release/`）：

- `RELEASE_COS_SECRET_ID` / `RELEASE_COS_SECRET_KEY`
- `RELEASE_COS_BUCKET` / `RELEASE_COS_REGION` / `RELEASE_COS_ENDPOINT`

iOS 签名四个 secret **可选**。四个都在才打签名 IPA；缺任何一个，`ios-build.yml` 打 unsigned IPA，workflow 不因此失败：

- `IOS_CERTIFICATE_BASE64` / `IOS_CERTIFICATE_PASSWORD` / `IOS_PROVISIONING_PROFILE_BASE64` / `IOS_TEAM_ID`
- `IOS_EXPORT_METHOD` 也可选，缺省 `ad-hoc`；它不决定签不签名

HarmonyOS 签名 **可选**。`HARMONY_SIGNING_CONFIG_JSON` 为空则打 unsigned HAP；有值才连同下面三个一起用：

- `HARMONY_SIGNING_CONFIG_JSON`
- `HARMONY_KEYSTORE_BASE64` / `HARMONY_CERT_BASE64` / `HARMONY_PROFILE_BASE64`

```bash
for s in ANDROID_KEYSTORE_BASE64 ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_ALIAS ANDROID_KEY_PASSWORD \
  RELEASE_COS_SECRET_ID RELEASE_COS_SECRET_KEY RELEASE_COS_BUCKET RELEASE_COS_REGION RELEASE_COS_ENDPOINT; do
  gh secret list --json name --jq '.[].name' | grep -qx "$s" && echo "$s ok" || echo "$s MISSING"
done
for s in IOS_CERTIFICATE_BASE64 IOS_CERTIFICATE_PASSWORD IOS_PROVISIONING_PROFILE_BASE64 IOS_TEAM_ID \
  HARMONY_SIGNING_CONFIG_JSON HARMONY_KEYSTORE_BASE64 HARMONY_CERT_BASE64 HARMONY_PROFILE_BASE64; do
  gh secret list --json name --jq '.[].name' | grep -qx "$s" && echo "$s ok" || echo "$s absent"
done
```

签名身份是 **一对 PEM 文本文件**（`release-key.pem` + `release-cert.pem`），`.keystore` 只是容器，随时可用 `scripts/keystore-from-pem.sh` 重建，不必留二进制。**必须备份 PEM 对**：丢了就再也没法用同一个包名更新这个应用。命令写在 `{WORKFLOW_FILE}` 头部注释里。

## 调用方式

```
/publish 1.0.0-alpha.2
```

版本号可省略：按当前版本推断（`1.0.0-alpha.N` → `1.0.0-alpha.N+1`），在步骤 1 一并确认。

## 发布流程

### 步骤 1 — 预检与版本确认（只读）

1. 仓库根目录：`git rev-parse --show-toplevel`
2. 当前分支必须是 `{BRANCH}`：
   ```bash
   git rev-parse --abbrev-ref HEAD
   ```
   不是 → 中止："发版从 develop 起，先 `git checkout develop`。"
3. 同步远程并判断历史关系：
   ```bash
   git fetch {REMOTE} --tags --prune
   git status -sb | head -1
   git merge-base --is-ancestor {REMOTE}/{BRANCH} HEAD && echo "ok：远端的提交都在本地历史里"
   ```
   - **落后**（远端有本地没有的提交）→ `git pull --ff-only`，再判一次；
   - **分叉**（上面那句失败，且本地也有远端没有的提交）→ **中止**，先解决分叉。被 squash 合并过的历史最容易产生这种"假分叉"：同一份改动在本地是几十条提交、在远端是一条 squash 提交，SHA 对不上但内容重合；
   - **领先**（本地有未推提交）→ **允许**，但确认块里必须列出这些提交标题，用户要知道它们会随本次一起推上去。
4. 工作树必须干净：
   ```bash
   git status --short
   ```
   非空 → 中止，提示先提交或 stash。
5. 读当前版本并核对一致：
   ```bash
   grep -n '^\s*"version"' app.json        # 期望仅 1 行命中（expo.version）
   grep -n '^\s*"version"' package.json
   ```
   两者不等 → 中止："先修 `pnpm run check:version`。"
6. 上次发布 tag：`git tag --sort=-creatordate | head -1`
7. 目标版本自检：
   - ≤ 当前版本 → 中止："新版本必须大于 `{current}`。"
   - `{TAG_PREFIX}{目标版本}` 已存在 → 中止："这个号已经发过了，换一个。"（`v1.0.0-alpha.1` 已占用）
   - 远端已存在同名 `{WORK_BRANCH_PREFIX}{version}` → 中止，给删除指令
8. 接入前置检查。Android 签名和 COS 缺一就中止（否则 tag 推上去会在 Android job 或 COS job 失败）。iOS / Harmony 签名缺了不中止，确认块里写明将打 unsigned 包：

   ```bash
   for s in ANDROID_KEYSTORE_BASE64 ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_ALIAS ANDROID_KEY_PASSWORD \
     RELEASE_COS_SECRET_ID RELEASE_COS_SECRET_KEY RELEASE_COS_BUCKET RELEASE_COS_REGION RELEASE_COS_ENDPOINT; do
     gh secret list --json name --jq '.[].name' | grep -qx "$s" && echo "$s ok" || echo "$s MISSING"
   done
   for s in IOS_CERTIFICATE_BASE64 IOS_CERTIFICATE_PASSWORD IOS_PROVISIONING_PROFILE_BASE64 IOS_TEAM_ID \
     HARMONY_SIGNING_CONFIG_JSON HARMONY_KEYSTORE_BASE64 HARMONY_CERT_BASE64 HARMONY_PROFILE_BASE64; do
     gh secret list --json name --jq '.[].name' | grep -qx "$s" && echo "$s ok" || echo "$s absent"
   done
   gh workflow view {WORKFLOW_NAME} >/dev/null 2>&1 || echo "MISSING {WORKFLOW_FILE}"
   ```

   上面第一段任一 `MISSING` → 中止。Android 签名 secret 用生成 keystore 的命令补上（只需做一次）；`RELEASE_COS_*` 与 Octop 主仓同名，把那五个值设到本仓库。workflow 未注册 → 先把 `{WORKFLOW_FILE}` 合进 `develop`。

   iOS：四个 `IOS_CERTIFICATE_BASE64` / `IOS_CERTIFICATE_PASSWORD` / `IOS_PROVISIONING_PROFILE_BASE64` / `IOS_TEAM_ID` 都在 → 签名 IPA `octopbot-A.B.C-ios.ipa`；缺任一 → unsigned `octopbot-A.B.C-ios-unsigned.ipa`。`IOS_EXPORT_METHOD` 缺省为 `ad-hoc`，不参与这个判断。

   Harmony：`HARMONY_SIGNING_CONFIG_JSON` 在 → 签名 HAP `octopbot-A.B.C-harmony.hap`；不在 → unsigned `octopbot-A.B.C-harmony-unsigned.hap`。

9. 展示确认块：

```
当前版本 (app.json @ develop):  X.Y.Z
目标版本:                        A.B.C
上次发布 tag:                    vX.Y.Z (YYYY-MM-DD)
发版分支:                        chore/release-A.B.C → PR → develop（squash）
本地未推提交:                     N 条（会随本次一起推，逐条列出标题）
Android 签名:                    四个 secret 齐全
iOS:                             签名 IPA / unsigned IPA（按上面四个 secret）
Harmony:                         签名 HAP / unsigned HAP（按 HARMONY_SIGNING_CONFIG_JSON）
构建:                            tag → 草稿 Release → APK ∥ IPA ∥ HAP → 说明 → COS octopbot/release/A.B.C/ → 发布草稿
开源许可清单:                     依赖有变更则需 pnpm run licenses

确认发布 X.Y.Z → A.B.C？[y/N]
```

用户未输入 `y` 立即中止。

### 步骤 2 — 切出 chore 分支

```bash
git checkout -b {WORK_BRANCH_PREFIX}{version} {REMOTE}/{BRANCH}
```

### 步骤 3 — 升级版本号

**旧号 `X.Y.Z` 一律换成 `A.B.C`。** 用 Edit 工具精确替换，不用 `sed -i`，不做全库盲替换。

1. `app.json` — `expo.version`（用户和商店看到的唯一真源）
2. `package.json` — 顶层 `version`

`pnpm-lock.yaml` **不记录根包版本**，所以升号不碰 lockfile，也没有"根版本与 package.json 不一致"这个问题（旧 npm 方案里 `package-lock.json` 根版本漂移的坑在这里不存在）。改完照常 `pnpm install --frozen-lockfile` 应该零差异。

**扫尾：**

```bash
git grep -n --fixed-strings "X.Y.Z"
```

| 命中位置                                        | 处理                         |
| ----------------------------------------------- | ---------------------------- |
| `app.json` / `package.json` 的版本号            | 换成 `A.B.C`                 |
| `ios/`、`android/` 下的生成产物（已 gitignore） | 忽略，由 prebuild 重生成     |
| `src/legal/licenses.json` 里的包版本            | 保留（依赖版本，非应用版本） |
| 测试夹具里的旧号比较 / 解析示例                 | 保留                         |
| 文档里描述历史版本的句子                        | 保留                         |

提交前断言（任一命中都要补改）：

```bash
git grep -n --fixed-strings "X.Y.Z" -- app.json package.json
```

**依赖变更连带的许可清单：**

```bash
git diff --name-only {last_tag}..HEAD -- package.json pnpm-lock.yaml
```

非空 → `pnpm run licenses`，若 `{LICENSES_FILE}` 有变化则随本次 PR 一起提交。

**不要手改原生构建号。** 三个号都由 `{WORKFLOW_FILE}` 在对应 job 里注入，不要写进 `app.json`：

- Android `versionCode` = `VERSION_CODE_BASE + github.run_number`
- iOS `EXPO_IOS_BUILD_NUMBER` = `github.run_number`
- Harmony `EXPO_HARMONY_VERSION_CODE` = `github.run_number`

`eas.json` 的 `appVersionSource: remote` / `autoIncrement` 现在不起作用，也不用管。不要新增 `runtimeVersion` / OTA channel。

### 步骤 4 — 本地质量门（不通过就中止）

按顺序跑，任一步失败即中止（此时还没提交，改完重跑本技能即可）：

```bash
pnpm run check:version
pnpm run lint
pnpm run typecheck
pnpm test --ci --coverage=false
```

E2E 可选，不跑要如实记录：

```
Maestro 需要模拟器 + 真实 Octop 实例（Android 是基线）。
现在跑 .maestro/smoke.yaml + .maestro/chat-round-trip.yaml？[y/N]
```

- `y` → `maestro test .maestro/smoke.yaml .maestro/chat-round-trip.yaml`，失败即中止。
- `n` → 在最终汇报里写明"本次未跑 E2E"。

### 步骤 5 — 提交、推送、开 chore PR

1. 提交（本 PR 只应包含版本与许可清单改动）：
   ```bash
   git status --short
   git add -A
   git commit -m "chore(release): {version}"
   ```
   **不要 `--no-verify`**：commitlint 与 lint-staged 必须通过。
2. 推送：
   ```bash
   git push -u {REMOTE} {WORK_BRANCH_PREFIX}{version}
   ```
   失败即中止，给出手动命令，不要强推。
3. 开 PR（目标就是 `{BRANCH}`）：
   ```bash
   gh pr create \
     --base {BRANCH} \
     --head {WORK_BRANCH_PREFIX}{version} \
     --title "chore(release): {version}" \
     --body "$(cat <<'EOF'
   ```

版本 X.Y.Z → A.B.C。

## 本次包含

- `app.json` → `expo.version`
- `package.json` → `version`
  （若动过依赖：`src/legal/licenses.json` 已重建）

## 合并后

- [ ] 在 develop tip 打 `v{version}` tag
- [ ] Release workflow：草稿 Release → APK、IPA、HAP → 说明 → COS `octopbot/release/{version}/` → 发布草稿
- [ ] 装完在 Me → Settings → About 确认显示 `{version} (versionCode)`
      EOF
      )"
  ```
  成功则展示 PR URL。
  ```

4. 等 PR 的 CI 绿：
   ```bash
   gh pr checks {number} --watch        # 或 gh pr view {number} --json statusCheckRollup
   ```
   `Lint, typecheck, test` 必须 pass；失败 → **中止**，不要合也不要在红的树上打 tag。

### 步骤 6 — 合入 develop（squash）

1. 合入需要用户确认——这是唯一会改动 `develop` 的动作：
   ```
   PR #{number} 的 CI 已绿。用 squash 合入 develop？[y/N]
   ```
   未确认则停下，告知 PR 链接与"确认后我再合、再打 tag"。
2. 合入：
   ```bash
   gh pr merge {number} --squash --subject "chore(release): {version}"
   ```
   - 不用 `--delete-branch` 顺手删远端分支的默认行为前先确认；删分支在步骤 9 做。
   - 若被分支保护拦住 → 中止，让用户手动合，不要绕过保护。
3. 同步本地并确认落点：
   ```bash
   git checkout {BRANCH}
   git pull --ff-only {REMOTE} {BRANCH}
   git log --oneline -1
   ```

### 步骤 7 — 在 develop tip 打 tag

1. 确认 HEAD 与远端一致：
   ```bash
   git rev-parse HEAD {REMOTE}/{BRANCH}
   ```
   不等 → 中止，先同步。
2. 打 tag 前校验版本（硬门）：
   ```bash
   git show HEAD:app.json | grep -E '^\s*"version"'
   git show HEAD:package.json | grep -E '^\s*"version"'
   ```
   任一处 != `A.B.C` → **中止**，不打 tag（大概率 squash 前的分支不是基于最新 develop）。
3. 创建并推送 annotated tag：
   ```bash
   git tag -a {TAG_PREFIX}{version} HEAD -m "{TAG_PREFIX}{version}"
   git push {REMOTE} {TAG_PREFIX}{version}
   ```
   tag 已存在 → 中止，给出：
   ```bash
   git push {REMOTE} --delete {TAG_PREFIX}{version}
   git tag -d {TAG_PREFIX}{version}
   ```
4. **推 tag 就是发版指令**：`{WORKFLOW_FILE}` 已监听 `v*`，tag 一推上去就开始跑。
   Release notes 不在这里手写。`create-draft` 用 GitHub 自动生成的 notes 建草稿；三个包只上传资产；`finalize-release` 重写 notes（Assets 段里的文件名和 COS 对象键）；`publish-release` 把草稿改成已发布。不生成 `SHA256SUMS.txt`。

### 步骤 8 — 等 Release workflow 构建

1. 找到这次 tag 触发的运行，并盯住它：

   ```bash
   gh run list --workflow {WORKFLOW_NAME} --limit 3 \
     --json databaseId,headBranch,status,conclusion,displayTitle
   gh run watch {id} --exit-status
   ```

   `gh run watch --exit-status` 以 0 退出，并且 `gh release view {TAG_PREFIX}{version} --json isDraft -q .isDraft` 为 `false`，这次才算发完。在 `Publish GitHub Release` 成功之前，Release 一直是草稿。

   依赖顺序（job 的 `name`）：

   ```
   Tag matches version, gates pass
     ├─ Create draft Release
     │    ├─ Android release APK
     │    └─ HarmonyOS HAP
     └─ iOS IPA / Build IPA          # 只等 verify，和建草稿并行编译
          └─ Attach iOS IPA to the GitHub Release
               └─ Finalize release notes
                    └─ Upload release assets to COS / Upload vA.B.C
                         └─ Publish GitHub Release
   ```

   Android、Harmony 要等草稿建好才开始编译；iOS 编译不等草稿，上传 IPA 的 `Attach iOS IPA` 等草稿和 IPA 都完成。三个上传都落在草稿上之后，`Finalize release notes` 才下载资产并改 notes。COS 的 pattern 是 `octopbot-*-android.apk,octopbot-*-ios*.ipa,octopbot-*-harmony*.hap`。COS 成功后才把草稿改成已发布。不上传 `SHA256SUMS.txt`。

   `Finalize release notes` 的条件是 Android 成功（`if: always() && needs.build-android.result == 'success'`），但下载步骤要求三条文件名 pattern 各至少命中一个文件。IPA 或 HAP 没传上时，这一步失败，COS 和发布都不会跑，草稿留着。不要把只有 APK 的草稿当成已发布。

   同一个 tag 的运行排队，不会取消正在跑的那次。时限：verify 20 分钟，建草稿 10 分钟，Android 与 iOS 各 60 分钟，Harmony 90 分钟，改 notes 15 分钟，COS 120 分钟，发布 10 分钟。首次要下 NDK、Harmony CLI（setup-ohos）和 iOS 依赖，Harmony 那一档往往最久。

2. 失败处理。先看日志，再分两类。重跑之前先看草稿还在不在：`Publish GitHub Release` 已经成功时不要重跑整次 workflow——`create-draft` 对已有 Release 走 `gh release edit`，不会把它拉回草稿，后续上传会直接改公开的 Release。

   ```bash
   gh run view {id} --log-failed | tail -50
   gh release view {TAG_PREFIX}{version} --json isDraft -q .isDraft
   ```
   - **环境 / 凭证类**（Android keystore 密码错、`RELEASE_COS_*` 缺失、NDK / setup-ohos / Xcode 26 下载失败、网络、coscli 上传失败），且 Release 仍是草稿 → 补齐后只重跑失败的 job：
     ```bash
     gh run rerun {id} --failed
     ```
     资产已经在草稿上、只是 COS 失败时，也可以手动跑 `Upload release to COS`，`tag` 填 `{TAG_PREFIX}{version}`。`patterns` 留空会下载该 Release 的全部 asset；要和这次 workflow 同一批则填 `octopbot-*-android.apk,octopbot-*-ios*.ipa,octopbot-*-harmony*.hap`。
   - **代码类**（verify 的 lint / typecheck / test / 版本门，或 Android / iOS / Harmony 编译报错）→ **不要**重跑，也不要删 tag 重推；修完按新版本号走一遍完整流程（tag 已发出，那个号作废）。

3. 取产物。APK、IPA、HAP 在已发布的 Release 上，run artifact 另留 30 天。COS 公开地址在 `Upload release assets to COS` 的日志里，形如 `https://<bucket>.<endpoint>/octopbot/release/{version}/<file>`。

   ```bash
   gh release view {TAG_PREFIX}{version} --json isDraft,body
   gh release download {TAG_PREFIX}{version} \
     --pattern 'octopbot-*-android.apk' \
     --pattern 'octopbot-*-ios*.ipa' \
     --pattern 'octopbot-*-harmony*.hap'
   ```

   `isDraft` 必须是 `false`。文件名：`octopbot-{version}-android.apk`；IPA 是 `octopbot-{version}-ios.ipa` 或 `octopbot-{version}-ios-unsigned.ipa`；HAP 是 `octopbot-{version}-harmony.hap` 或 `octopbot-{version}-harmony-unsigned.hap`。带 `-unsigned` 的就是没签名的那一份，汇报里照实写。

4. 分发前校验 APK 签名：

   ```bash
   apksigner verify --print-certs octopbot-{version}-android.apk
   ```

   CN 为 `Android Debug` 或别名 `androiddebugkey` → 拒绝分发（正常情况下 workflow 已经拦过一次）。

5. 交付：`adb install -r octopbot-{version}-android.apk`。APK 只有 `arm64-v8a` + `armeabi-v7a`，x86 模拟器装不上。签名 IPA 只能装到描述文件里的设备上（缺省导出方式 `ad-hoc`）。`-unsigned` 的 IPA / HAP 不是商店包。

6. **提交商店只在用户明确要求时**，workflow 不做 submit。Android 用 Play Console，iOS 用 App Store Connect（要有 Apple Developer 账号），HarmonyOS 用 AppGallery。

### 步骤 9 — 收尾汇报

1. 删除 chore 分支（PR 已合，可安全删）：
   ```bash
   git branch -D {WORK_BRANCH_PREFIX}{version}
   git push {REMOTE} --delete {WORK_BRANCH_PREFIX}{version}
   ```
   失败仅警告（非致命），给出手动命令。
2. 留在 `{BRANCH}`（步骤 6 已切回），汇报：

- 版本 `X.Y.Z → A.B.C`、PR 链接、squash 后的 commit、tag、GitHub Release 链接（`isDraft` 为 false）、三个 COS 公开地址（APK、IPA、HAP）
- Release workflow 的 run 链接、上面九个 job 的结论、三个附件的文件名（IPA / HAP 是否带 `-unsigned`）、Android `versionCode`
- "装完去 `Me → Settings → About` 确认显示 `{version} ({versionCode})`"
- 未做的项（E2E / 商店提交）明确列出，不要默认它们做过

## 错误处理参考

| 场景                                                   | 行为                                                                                                                                         |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 当前不在 `develop`                                     | 中止，提示切分支                                                                                                                             |
| 本地落后                                               | `git pull --ff-only` 后重判                                                                                                                  |
| 本地与远端分叉（squash 造成的假分叉最常见）            | 中止：先解决分叉，不要在分叉点发版                                                                                                           |
| 本地领先（有未推提交）                                 | 允许，但确认块里必须公示这些提交                                                                                                             |
| 工作树不干净                                           | 中止：先提交或 stash                                                                                                                         |
| `app.json` 与 `package.json` 版本不一致                | 中止：先修 `check:version`                                                                                                                   |
| 目标版本 ≤ 当前版本，或 tag 已存在                     | 中止：换一个更大的版本号                                                                                                                     |
| `app.json` 里 `"version"` 命中多于 1 行                | 中止并展示命中行                                                                                                                             |
| 依赖有变更但许可清单未更新                             | 中止：`pnpm run licenses` 后一并提交                                                                                                         |
| `check:version` / lint / typecheck / test 失败         | 中止（尚未提交）                                                                                                                             |
| Maestro 失败                                           | 中止（尚未提交）                                                                                                                             |
| 推送 chore 分支失败                                    | 中止并给出手动命令，禁止强推                                                                                                                 |
| PR 目标分支被错写成别的分支                            | 中止，重建 PR（必须 base `develop`）                                                                                                         |
| PR 的 CI 红                                            | 中止：不合入、不打 tag                                                                                                                       |
| 分支保护拦住 squash merge                              | 中止，让用户手动合，不绕过保护                                                                                                               |
| 合入后 develop tip 版本号不是目标版本                  | 中止：不打 tag，先排查 squash 前的基线                                                                                                       |
| tag 已存在                                             | 中止并给删除指令                                                                                                                             |
| `ANDROID_KEYSTORE_*` secret 缺失或密码错               | 中止（步骤 1 的前置检查），补齐后重来                                                                                                        |
| iOS 四个签名 secret 不全                               | 不中止。确认块写明 unsigned IPA；不要把它说成签名包                                                                                          |
| `HARMONY_SIGNING_CONFIG_JSON` 缺失                     | 不中止。确认块写明 unsigned HAP                                                                                                              |
| `RELEASE_COS_*` secret 缺失或上传失败                  | 步骤 1 缺失则中止。tag 已发出且 Release 仍是草稿时，补齐后 `gh run rerun {id} --failed`，或手动跑 `Upload release to COS`                    |
| tag 推了但 workflow 没跑                               | `gh workflow list` 检查 `{WORKFLOW_NAME}` 是否存在、tag 是否 `v*`                                                                            |
| workflow 的 verify job 失败（代码 / 版本门）           | 不重跑、不删 tag；修完换新版本号重走流程                                                                                                     |
| Android / iOS / Harmony 编译失败                       | 代码类：不重跑、不删 tag，换新版本号。下载 NDK、setup-ohos、Xcode 26 或网络失败才算环境类，且仅在草稿还在时 `gh run rerun {id} --failed`     |
| `Finalize release notes` 失败，日志是 pattern 没有命中 | 对应的 IPA 或 HAP 没传到草稿。先看那个构建 job，不要单独重跑这一步。发布不会发生，草稿留着                                                   |
| APK / IPA / HAP 没挂到 Release                         | 看 `Upload APK to draft Release`、`Upload IPA to draft Release`、`Upload HAP to draft Release` 的日志                                        |
| 资产没传到 COS                                         | 看 `Upload release assets to COS`（内层 job `Upload vA.B.C`）。公开 URL 形如 `https://<bucket>.<endpoint>/octopbot/release/<version>/<file>` |
| `Publish GitHub Release` 已成功后又想重跑              | 不要重跑。`create-draft` 不会把已发布的 Release 拉回草稿                                                                                     |
| APK 是 debug 签名                                      | 拒绝分发                                                                                                                                     |

## 红线规则

**绝不：**

- 直接 `git commit` 到 `develop` 改版本号——版本改动必须走 chore 分支 + PR
- 在版本号未升到目标值的 commit 上打 tag
- 手改 Android `versionCode`、iOS build number、Harmony version code，或在 `app.json` 里写死它们、引入 `runtimeVersion` / OTA channel
- 把 keystore、密码、COS 密钥或它们的值提交进仓库、写进 workflow 文件或日志
- 质量门或 PR checks 未过就合入、就打 tag
- `--no-verify` 绕过钩子、`--force` 推分支、绕过分支保护
- 未经用户明确要求就提交商店，或代为登录 / 操作凭证
- 本地跑 Gradle、Xcode archive、hvigor 或 `eas build` 打正式包绕开 `{WORKFLOW_FILE}`——构建只有 Actions 一条路
- 删掉 tag 重推同一个版本号来"重试"；代码类失败一律换新号
- 分发 debug 签名 APK、仍是草稿的 Release，或把 `-unsigned` 的 IPA / HAP 说成商店签名包；也不分发本地 `prebuild` 出来的包
- 跳过步骤 1 的版本确认、步骤 6 的合入确认
- 任何步骤失败后继续往下（分支清理与 workflow 失败处理除外）
- 在 `develop` 之外的 commit 上打发版 tag

**始终：**

- 版本 PR 的 base 是 `{BRANCH}`、head 是 `{WORK_BRANCH_PREFIX}{version}`，标题 `chore(release): {version}`，squash 合入
- 一次提交里同时升级 `app.json` 和 `package.json` 的版本号，`check:version` 必过（`pnpm-lock.yaml` 不记录根版本，不用动）
- 依赖有变动就重建 `src/legal/licenses.json`
- 合入后先复核 `develop` tip 的版本号，再打 tag，再等 workflow
- Android `versionCode`、iOS build number、Harmony version code 都交给 workflow 注入；发完删掉 chore 分支
- 汇报如实写明 run 结论、`isDraft`、三个附件（含 IPA / HAP 是否 `-unsigned`）、COS 公开地址，以及省略项（E2E / 商店提交）

## 配置

需要覆盖默认值时在此追加（其余走内置默认）：

```yaml
# 示例
# VERSION_CODE_BASE: 100     # 换仓库 / 重建 workflow 后，抬高基数避免 versionCode 回退
# MERGE_METHOD: merge        # 若想保留分支历史，改成 merge commit
# WORK_BRANCH_PREFIX: chore/release-
```
