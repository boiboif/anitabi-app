# GitHub Actions 发版与更新

需要让 Codex 协助准备并发布版本时，可复制[发版请求模板](./发版请求模板.md)，先审核文案，再单独授权发布。

本项目使用 GitHub Actions 构建 Android APK，使用 EAS Update 发布热更新。Android APK 不需要上传应用商店，用户从 GitHub Release 下载或由应用内整包更新流程安装。

## 首次配置

### GitHub Variables

在仓库 `Settings` → `Secrets and variables` → `Actions` → `Variables` 中配置：

- `EXPO_PROJECT_ID`：Expo 项目的 project ID。
- `EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN`：Mapbox token。
- `ANDROID_VERSION_CODE_OFFSET`：首次启用自动构建号时使用的基线，必须不小于迁移前已发布 APK 的最大 `versionCode`。不配置时默认为 `1000`；已有更新清单后不再需要手动调整。

### GitHub Secrets

在同一页面的 `Secrets` 中配置：

- `EXPO_TOKEN`：用于发布 EAS Update 的 Expo token。
- `ANDROID_KEYSTORE_BASE64`：现有 EAS 签名 keystore 的 Base64 内容。
- `ANDROID_KEYSTORE_PASSWORD`：旧 EAS 凭据文件中的 Android upload keystore password。
- `ANDROID_KEY_ALIAS`：旧 EAS 凭据文件中的 Android key alias。
- `ANDROID_KEY_PASSWORD`：旧 EAS 凭据文件中的 Android key password。
- `SENTRY_AUTH_TOKEN`：如果构建需要上传 Sentry source map，则配置；否则可以不配置。

`keystore/@codehero_bbf__anitabi-app-keystore.bak.jks` 是之前 EAS 使用的签名文件，应继续复用它。不要生成新 keystore，也不要将 `.jks`、凭据 Markdown 文件或密码提交到 Git。可以在本地 PowerShell 7 中直接将文件内容写入 GitHub Secret，Base64 不会保存到仓库：

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes('.\keystore\@codehero_bbf__anitabi-app-keystore.bak.jks')) | gh secret set ANDROID_KEYSTORE_BASE64
```

随后从本地凭据文件中分别设置 `ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS` 和 `ANDROID_KEY_PASSWORD`。三个字段分别对应 keystore 密码、alias 和 key 密码，不要默认假设它们相同。执行 `gh secret set` 前需先通过 `gh auth login` 登录有仓库写权限的 GitHub 账号。

`ANDROID_VERSION_CODE_OFFSET` 的选择很重要。整包工作流共享 `binary-release` 串行队列，取得锁后读取最新 `main` 与当前提交中的升级、下载清单，以及 GitHub Release 中的构建号记录，计算真正写入 APK 的 Android `versionCode`：

```text
versionCode = max(offset, 升级清单构建号, 下载清单构建号, 已发布 Release 构建号) + 1
```

因此 production、preview、Android-only 和 OTA 补充整包共用一个严格递增的构建号序列。Release 正文中的隐藏 `anitabi-build-number` 标记保留已用编号，即使清单提交失败也不会复用它。客户端先比较基础版本，版本相同时再比较 `buildNumber`。首次迁移时，应将 offset 设为不小于旧 EAS APK 的最大 versionCode。

### 升级入口与下载入口

- `latest.json` / `preview.json` 是客户端整包升级清单，原有 URL 保持不变。`version` 和 `buildNumber` 是原生升级门槛，只有常规原生发版才推进；安装资源可以随 OTA 配套整包刷新。
- `download.json` / `download-preview.json` 是最新可下载安装包清单，`buildNumber` 记录产物的实际构建号。官网读取 production 的 `download.json`。
- 常规原生发版同时更新对应的升级清单和下载清单。OTA 配套整包成功发布后，更新下载清单，并将升级清单的 `apkUrl`、`fileName`、`releaseUrl`、`iosAvailable` 指向同一产物，使用 `artifactBuildNumber` 记录该产物的实际构建号；保留升级门槛、标题、跨版本更新说明及强制更新策略。较旧版本直接下载包含最新 OTA 的整包，已经达到原生基线的用户继续接收 OTA，不因配套包构建号增大收到整包提示。
- production 清单提交后显式触发官网部署。不能依赖 Actions 的 `GITHUB_TOKEN` 提交自动触发另一条 `push` 工作流。

## 整包发版

整包发布由 GitHub Actions 完成。先在 `app.config.ts` 修改 `appVersion`，提交到 `main`，再进入 GitHub 的 `Actions` → `Android Release` → `Run workflow`，选择 `production` 或 `preview`，填写更新说明。工作流会自动读取该基础版本号，计算 Android `versionCode`、构建签名 APK、创建 GitHub Release，并生成对应的 `latest.json` 或 `preview.json`。

也可以直接推送 tag 触发发版（`Mobile Release` 工作流，Android APK 与 iOS IPA 一起构建发布），无需打开 GitHub 网页：

```bash
git tag -a v0.0.5 -m "修复地图加载问题

优化图片缓存"
git push origin v0.0.5
```

tag 的格式必须是 `v<version>`（production）或 `v<version>-preview`（preview），且必须与 `app.config.ts` 的 `appVersion` 一致。GitHub Release 说明取自 annotated tag 的消息（`git tag -a`），支持多行。应用内更新弹窗优先读取仓库中的 `release-notes/<最终tag>-app.txt`，没有该文件时才使用 GitHub Release 正文。应用内文案应在发版前单独审核并提交。例如：

```bash
git tag -a v0.4.0 -F release-notes/v0.4.0.md
git push origin v0.4.0
```

### 分版本更新内容与重点更新

正式版每次只需在 `release-notes/v<version>-app.txt` 中写**本次版本**的简短更新内容。`release-notes/v<version>.md` 继续用于 GitHub Release 的完整说明。如需将某次发布作为重点更新，在同一个提交中增加 `release-notes/v<version>.meta.json`：

```json
{
  "importance": "major"
}
```

没有元数据文件时默认为 `normal`；也可以显式写 `"importance": "normal"`。这个标记由发版者决定，与版本号的 major/minor 数字无关，也不影响 `mandatory`、最低支持版本等强制更新规则。推送 tag 和手动运行 Actions 都读取提交中的元数据文件，因此发版前必须先提交文案和元数据。

生成清单时，脚本收集目标版本及以前的正式版 `-app.txt`，写入 `releaseNotesHistory`。新版客户端按已安装的原生版本筛选：弹窗只显示本次版本，以及用户尚未安装的最近一次重大更新；如果本次版本本身是重大更新，就只显示本次版本。其他历史版本不会自动堆进弹窗。旧客户端只读取 `releaseNotes`，无法按当前版本筛选；这个字段默认只放本次版本的 App 短文案。

例如最新版为 v1.2.1，v1.1.0 与 v1.2.0 都标为重大更新，且这些已安装版本都包含新版弹窗逻辑：v1.1.0 用户先看到 v1.2.0 的重大更新，再看到 v1.2.1 的本次更新；v1.2.0 用户只看到 v1.2.1。已安装的重大更新不会重复展示。

如果某次发版确实需要向仍在使用旧客户端的人介绍跨版本的重要变化，可单独提交 `release-notes/v<version>-upgrade.txt`。它应包含本次版本的变化及人工挑选的旧版重点，会覆盖旧客户端读取的 `releaseNotes`；发布前需完整审核，不自动拼接历史版本。它不影响新版客户端使用的 `releaseNotesHistory`。首次启用前可为需要回顾的历史正式版补充 `-app.txt` 和 `.meta.json`，不要仅凭版本号推断其重要性。

预览版与正式版分开；当前预览版清单只收录本次预览发布的说明。预览版可提前提交 `release-notes/v1.2.0-preview-app.txt`、`release-notes/v1.2.0-preview.meta.json` 和可选的 `release-notes/v1.2.0-preview-upgrade.txt`，适用于这个基础版本的各次预览发布；若需要为特定预览构建单独撰写，可使用最终 tag 命名的文件，例如 `v1.2.0-preview.2-app.txt`、`v1.2.0-preview.2.meta.json` 和 `v1.2.0-preview.2-upgrade.txt`，优先级更高。

Release 会同时上传 APK 的 `.sha256` 校验文件，可用于验证下载完整性。preview 推送 `v<version>-preview` 后，工作流仍会自动计算 `preview.N` 后缀并创建对应的 Release。`mandatory`、`min_supported_version` 等仅在手动 dispatch 时可设置；tag 触发的发版默认非强制，需要强制更新时使用手动 dispatch。iOS 产物为未签名 IPA（`*-unsigned.ipa`），不能直接安装到设备，仅供侧载签名或存档；面向用户的步骤见 [iOS 侧载安装指南](../guide/ios-sideloading.md)。`Android Release` 工作流保留为仅手动触发的 Android-only 快速兜底；tag 触发统一走 `Mobile Release`，避免同一版本被两个入口重复构建。

production 发版流程如下：

1. 确保代码已合并到 `main`，并从 `main` 分支运行 `Android Release`。
2. 选择 `production`，填写 GitHub Release 使用的 `release_notes`。Actions 输入框是单行控件，需要换行时输入字面量 `\n`，例如 `修复地图加载问题\n优化图片缓存\n调整更新提示`。应用内文案请提前写入并审核 `release-notes/v<version>-app.txt`。版本号不在 Actions 页面填写，以 `app.config.ts` 的 `appVersion` 为准。
3. 需要强制更新时勾选 `mandatory`；也可以填写 `min_supported_version` 或 `min_supported_build_number`。
4. Actions 使用旧 EAS keystore 构建签名 APK，创建 `v<version>` GitHub Release。
5. Actions 自动生成并提交 `docs/releases/latest.json` 和 `docs/releases/download.json`，并触发官网部署。客户端随后可发现该 APK，官网也使用该包。

`preview` 使用独立的 EAS `preview` channel、GitHub prerelease tag 和 `docs/releases/preview.json`，不会影响 production 用户。工作流会查询当前版本已有的 `v<version>-preview.N` Release，取最大 `N` 后自动 `+1`。当前已有 `preview.1` 到 `preview.8` 时，下一次会生成 `preview.9`。该完整标签保留于 Release、产物名称和清单的 `displayVersion`，用于显示待升级版本；APK 的 Android `versionName` 统一使用基础版本，Android `versionCode` 仍独立递增。

常规 production 原生发版使用精确 tag `v<version>`，例如 `v0.0.1`。如果同名 GitHub Release 或 Git tag 已存在，工作流会在 Android 构建前直接报错；常规原生发版前必须先修改 `app.config.ts` 的 `appVersion`。OTA 补充整包使用下面介绍的独立标签，不需要修改基础版本。

清单中的 `version` 是基础版本，用于运行时兼容和版本比较；`displayVersion` 是待升级目标的完整发布版本。测试、production 和 preview 整包的原生版本统一使用基础版本，不附加 `test.N` 或 `preview.N`，避免原生生成插件无法识别带后缀的版本号。常规原生发版的 `buildNumber` 对应 Android `versionCode`，客户端在基础版本相同时比较它，因此同一个基础版本可以发布多个需要升级的原生构建。OTA 配套整包只更新安装资源：升级清单的 `buildNumber` 保留原生升级门槛，`artifactBuildNumber` 和下载清单的 `buildNumber` 才是实际产物的 `versionCode`。

应用内“我的”和“关于”的当前版本只在运行 OTA 内容或安装其配套整包时附加内容 SHA：普通 0.9.0 整包显示 `v0.9.0`；应用 OTA 后显示 `v0.9.0-<SHA 前 8 位>`，直接安装该 OTA 的配套整包也显示相同版本。发布 OTA 和构建配套整包时显式设置 `APP_CONTENT_REVISION` 为同一个来源提交 SHA，普通整包不设置它；`GITHUB_SHA` 不会自动成为内容版本后缀。原生版本、构建号、runtime 和整包升级判断不受此展示规则影响。

手动生成清单的命令仍然可用。GitHub Release 创建完成后运行：

```bash
yarn release:manifest --from-github --version 0.0.2 --build-number 1002
```

脚本会读取对应的 `v<version>` GitHub Release，自动获取标题、Release Notes 和 APK 下载地址，然后生成 `docs/releases/latest.json`。如需与 GitHub Release 区分应用内文案，可同时传入 `--notes-file release-notes/v<version>-app.txt`；它作为本次版本的简短内容进入 `releaseNotesHistory`，同时默认作为旧客户端的 `releaseNotes`。如存在对应的 `-upgrade.txt`，旧客户端改为显示经过审核的跨版本摘要。

也可以在 GitHub Release 创建前手动提供更新说明：

```bash
yarn release:manifest --notes "修复地图加载问题并优化图片缓存"
yarn release:manifest --notes-file ./release-notes.md
```

强制更新：

```bash
yarn release:manifest --from-github --mandatory
```

仅强制过旧版本更新：

```bash
yarn release:manifest --from-github --min-supported-version 0.0.1
yarn release:manifest --from-github --min-supported-build-number 1001
```

可通过 `yarn release:manifest --help` 查看全部参数。生成后：

1. 检查生成的 `docs/releases/latest.json`。客户端先比较 `version`，版本相同时再比较 `buildNumber`；OTA 配套整包不得推进这两个升级门槛字段。
2. 提交该文件到 `main` 分支。
3. 如果旧版本低于 `minSupportedVersion`，应用会按强制更新处理。

应用启动后会根据构建时写入的更新频道读取对应清单：production 使用本仓库 `main` 分支的 `docs/releases/latest.json`，preview 使用 `docs/releases/preview.json`。清单地址由 `app.config.ts` 根据 `EXPO_UPDATE_CHANNEL` 自动生成，不需要额外配置 GitHub Variable。

未设置 `EXPO_UPDATE_CHANNEL` 时，应用使用 `development` 频道并同时禁用 EAS 热更新和整包更新检查。本地 debug 与本地 release 构建因此都不会收到 preview 或 production 更新。GitHub Actions 会在构建或发布更新时显式设置 `preview` 或 `production`，对应发布包的更新能力不受影响。

## 测试 Release APK

需要从任意分支生成可安装的测试包时，进入 GitHub 的 `Actions` → `Android Test Build (Release APK)` → `Run workflow`，在 GitHub 自带的分支选择器中选择要构建的分支后运行。

该工作流使用 `APP_VARIANT=test` 构建经过 release 优化的 arm64-v8a APK，并将结果保存为 14 天有效的 Actions Artifact。测试包显示为 `Anitabi Test`，Android applicationId 为 `bbf.anitabiapp.test`，可以与正式版 `bbf.anitabiapp` 同时安装。测试包使用 `development` 更新频道，因此不会接收 preview 或 production 更新。

此流程不会创建 Git tag 或 GitHub Release，不会修改更新清单，也不会提交代码或发布 EAS Update。APK 使用调试证书签署，仅用于内部测试，不能用于覆盖安装正式版或对外发布。

## 热更新

热更新只适用于 JavaScript、资源和配置中不涉及原生代码的改动。进入 `Actions` → `EAS Hot Update` → `Run workflow`，选择目标 channel、填写更新说明，并选择 `publication_mode`。原生版本以当前 `app.config.ts` 的 `version` 和已安装应用为准。两种模式都会自动构建 Android APK 与 iOS 未签名 IPA，运行此入口即会启动双端构建。

| `publication_mode`    | OTA 何时对用户可见                          | 整包构建失败时                                                    |
| --------------------- | ------------------------------------------- | ----------------------------------------------------------------- |
| `coordinated`（默认） | APK、IPA 与清单都准备好后，进入统一上线阶段 | 候选 OTA 保持 0%，整包 Release 保持草稿，现有用户继续使用先前更新 |
| `ota-first`（应急）   | 上传 OTA 成功后立即可见                     | OTA 保持上线，配套整包等待重试                                    |

默认流程先在真实 channel 对应的 branch 上传 0% 候选，不改变应用的生产／预览环境配置：

```bash
npx eas-cli@21.8.0 update --channel production --environment production --platform all --message "更新说明" --rollout-percentage 0 --json --non-interactive
```

`ota-first` 省略 `--rollout-percentage 0`，沿用立即发布的行为。EAS 的更新消息末尾会附加当前 Actions run 与模式的内部身份标记，GitHub Release 正文不包含它。候选上传后，工作流保存双端 update ID、group、`createdAt`、完整来源 SHA、runtime 和实际频道映射，并归档为 `ota-release-state` Artifact。若上传成功但后续记录或归档失败，同一运行重试会先核验并复用所属候选，跳过再次上传；原始发布结果即使后续校验失败也会尽量归档。随后复用 `Mobile Release`，各任务显式检出同一个 commit SHA，将该内容内置到新的 APK/IPA。

默认模式等双端构建和资产校验通过、下载清单与升级清单均生成成功后，才公开已上传完整资源的 GitHub Release，然后将原候选的两端发布比例提升到 100%，核验公开 OTA 端点，最后提交清单并刷新官网。推广只修改原 update ID 的发布比例，不重新发布 OTA，因此候选时间仍早于新整包的内嵌时间。新装整包不需要再次下载相同内容的 OTA。频道映射保持不变，同一频道其他 runtime 的历史更新也继续可用。[EAS 发布比例说明](https://docs.expo.dev/eas/workflows/pre-packaged-jobs/#update)、[更新比例的官方实现](https://github.com/expo/eas-cli/blob/v21.8.0/packages/eas-cli/src/graphql/mutations/PublishMutation.ts)。

GitHub、EAS、Git 清单与官网部署不是一个原子事务；“统一上线”指全部准备完成后才开始这个短暂的上线阶段，不保证各入口在同一毫秒可见。上线中途失败时可能已有部分入口可见，应在原 Actions 运行中选择 **Re-run failed jobs** 继续完成，不自动回滚或覆盖其他更新。

production 标签为 `v<version>-ota.<buildNumber>`，preview 为 `v<version>-preview-ota.<buildNumber>`。例如 `v0.9.0-ota.1028` 中的 `1028` 是整包构建号，同时用于 Android `versionCode` 和 iOS 构建号，不是日期或 OTA 次数。工作流取现有清单、Release 和已预留草稿中的最大构建号再加 1；正式版、预览版、OTA 配套整包共用序列，因此下次通常是 `1029`，有其他发布或失败草稿占号时可以跳号。分配编号后会先创建带来源及运行身份的草稿 Release 预留该编号。原生版本仍为基础版本，runtime 与更新频道不变。

OTA 配套整包的 GitHub Release 正文会自动添加说明：“本安装包基于 `<当前版本>`，已内置本次热更新。已安装 `<当前版本>` 的用户可直接通过 OTA 更新。”版本号取自本次发布的 `APP_VERSION`，随后以“本次更新：”引出填写的 `Update message`，发版时只需填写具体更新内容。官网下载清单默认沿用这份 Release 正文，App 内升级清单仍保留原生基线的更新说明。

OTA 发布任务和 Android/iOS 配套构建任务均显式传入该来源 SHA 的 `APP_CONTENT_REVISION`，写入 `extra.contentRevision`，使通过 OTA 更新的旧安装和直接安装配套整包的新安装显示相同内容版本。常规 native 发版不携带此内容标识。

配套整包成功发布后，生成 `download.json` 或 `download-preview.json`，再以最新 `origin/main` 的对应升级清单为基线，刷新安装资源及 `artifactBuildNumber`。`latest.json` / `preview.json` 的 `version`、`buildNumber`、标题、更新说明和强制更新策略保持不变；两个清单一起提交。不得将下载清单整体复制为升级清单，否则其更大的构建号会让已有同版本用户收到整包提示。production 配套包会标记为 GitHub 最新 Release 并刷新官网下载；preview 仍为 prerelease。新用户安装后已经包含本次代码，新旧安装都继续接收相同 runtime、channel 的后续 OTA。

OTA 的清单提交在临时 worktree 中以已校验的 `origin/main` 为父提交，源码检出仍固定于 OTA 的来源 SHA，避免同一来源重复发布时与上次清单地址产生 rebase 冲突。清单生成后若远端再次变化，普通 push 会拒绝覆盖，应重新检查当前 OTA 来源后重试。

例如原生基线为 `0.9.0 / build 1027`，本次 OTA 配套包为 `0.9.0 / build 1030`：

| 清单            | `version` | `buildNumber` | `artifactBuildNumber` | 下载目标          |
| --------------- | --------- | ------------- | --------------------- | ----------------- |
| `latest.json`   | `0.9.0`   | `1027`        | `1030`                | 本次 OTA 配套整包 |
| `download.json` | `0.9.0`   | `1030`        | 无需单列              | 本次 OTA 配套整包 |

Android `0.8.0` 用户下次检查更新后可以直接下载安装该配套整包，无需先安装原始 `0.9.0` 再应用本次 OTA。原始 `0.9.0 / build 1027` 用户仍只接收 OTA，安装配套包的用户也不会再收到基线整包提示。旧客户端无需修改代码；已经打开的旧更新弹窗或已经开始的下载，需要重新检查更新才能采用新地址。iOS 的 App 内整包提示从 `0.9.0` 才开始支持，更早的 iOS 安装仍需手动下载并侧载。

如果排队期间当前原生升级基线已换成其他基础版本，补充构建会在编译前停止，避免用旧 runtime 的包覆盖官网下载。若双端构建任一失败，则不公开此次整包或推进下载清单；默认模式的候选 OTA 仍未向用户开放，应急模式中已经上线的 OTA 不撤回。应从该次 Actions 运行选择 **Re-run failed jobs**，保留成功的 OTA 与构建产物。全部重跑虽不会再次上传同一候选，但会重新分配构建号、重新构建，且可能与已存在的同名构建 Artifact 冲突。

上传前先检查目标 channel 实际映射的 branch：如果相同 runtime 任一平台已有其他运行未完成的 rollout，新运行会停止，包括 `ota-first`，防止覆盖等待整包的候选。应先恢复原运行，或由发布负责人明确处理现有候选；工作流不会自动删除或回退它。旧运行的重试若找不到仍属自己的最新候选，也会停止，不能重新上传旧内容覆盖后来更新；若上次在上传前就已失败，应重新发起一次 workflow dispatch。暂停频道、多分支 rollout 或不受支持的映射也会停止，需要先恢复明确的单分支发布状态。

编译前、公开安装包前、开放 OTA 前及提交清单前，均重新校验该 channel／runtime 两个平台最新 update ID，必须仍为本次记录的候选；即使来源 SHA 相同，也不能替换成另一次发布。精确候选 manifest 的 `extra.expoClient.extra.contentRevision`、runtime、ID、`createdAt` 都必须匹配，拒绝缺失内容标识、rollback directive、错误响应和其他来源。候选通过精确 manifest 地址检查；完全开放后再读取正常 channel／runtime 公开端点核对双端 ID。校验和推广使用已有 `EXPO_TOKEN`，不依赖频道和 branch 同名。

双端发布比例由 EAS 分别保存。若只成功开放一个平台，重试会核对同一候选并只补齐尚未达到 100% 的平台，不重建 update ID／时间，也不覆盖后来的更新。草稿资产只允许所属运行重传；已公开 Release 的重试会校验并复用原资源，拒绝覆盖不同内容。内部的构建号与运行身份 HTML 标记不会进入下载清单的更新文案。

这项检查保留了此前的过期任务保护：例如应急模式 A 的 OTA 成功但补包失败，随后 B 的 OTA 已发布，即使 B 的整包还没成功，A 的旧任务也不能靠分配更大构建号发布一个更晚内嵌旧 JS 的包。否则该包的内嵌时间晚于 B OTA，可能不再接收已经存在的 B 更新。此时应重试当前 B 的补包任务，不能增大构建号或关闭守卫绕过保护。相同候选仍为当前最新更新时可正常重试。常规 native 发版不执行这一 OTA 守卫。

同一 channel 的本工作流发布保持串行；外部命令或其他发布入口需要与该流程协调，避免在检查与发布之间并发改变 channel。实时读取防护不等同于跨 EAS/GitHub 的原子发布事务。

工作流只能从 `main` 分支运行，并会在发布前检查 `app.config.ts` 的基础版本是否与目标 channel 最新整包清单中的 `version` 相同。基础版本不一致时工作流会直接报错。

SDK 58 的 `runtimeVersion` 使用 `${appVersion}-sdk58`，不包含 `preview.N` 展示后缀。工作流只比较基础版本，无法确认相同 runtime 的原生包已经发布。更换 runtime 后必须先发布使用新 runtime 的整包，再发布热更新。

TrueSheet v4 计划随 `1.0.0` 整包发布。准备首个预览包或正式包时，先将 `app.config.ts` 的 `appVersion` 从 `0.9.0` 改为 `1.0.0`。新包使用 `1.0.0-sdk58`，仍使用 TrueSheet v3 的 `0.9.0-sdk58` 旧包不会收到新包的热更新。

`preview` 和 `production` 分别使用独立的 EAS channel、EAS environment 和整包更新清单。工作流会自动创建首次使用的 EAS channel；Preview 热更新固定注入 `docs/releases/preview.json`，Production 热更新使用 `docs/releases/latest.json`，更新配置中的应用版本统一使用基础版本。清单的 `displayVersion` 继续用于待升级版本展示。热更新会同时发布 Android 和 iOS Update，各平台只会接收与自身 runtime version 匹配的更新。

应用启动时静默检查并下载 EAS Update。没有更高整包可用时，下载完成后提示重启生效；已检测到更高整包时，兼容 OTA 只静默下载，不显示重启提示，也不主动重启，等待下次冷启动应用。关闭整包弹窗不会转而显示 OTA 提示；发现整包时也会清除此前已显示的 OTA 提示。修改原生依赖、权限、Expo config plugin、Android/iOS 原生配置或需要变更 `versionCode` 时，必须走整包发版。

整包检测与 OTA 检查、下载并行进行：整包结果返回就立即显示，不等待 OTA；OTA 下载完成后的重启提示则等待本轮整包判定，避免 OTA 先返回时误弹。此前已显示的 OTA 重启按钮也会等待当前整包判定；若发现更高整包，则不执行重启。整包检查失败且没有已知更高整包时，仍保留正常 OTA 提示，并报告整包检查失败。重复检查在本轮两路任务结束前会被去重。

整包更新当前针对 Android arm64-v8a APK，覆盖绝大多数现代 Android 真机，不支持仅有 32 位 CPU 的旧设备。Android 首次安装或从旧 EAS APK 升级时，必须使用同一 applicationId 和同一签名 keystore；复用上述旧 EAS keystore 可以保持升级兼容。iOS 不能由应用直接安装 IPA；如果未来需要 iOS 整包更新，应将 `releaseUrl` 指向可分发页面或 TestFlight。
