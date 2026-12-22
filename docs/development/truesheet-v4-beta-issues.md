# TrueSheet v4 迁移与 Android 复测

2026 年 12 月 22 日，`iteration/1.0.0` 升级到 TrueSheet `4.2.3`，搭配 react-native-screens `4.31.0` 和 React Native `0.88.2`。从搜索返回后，首页重新获得焦点就恢复详情，不等待 `transitionEnd`。若旧弹层仍在关闭，则在收到原生关闭回调后再打开。

TrueSheet v4 计划随 `1.0.0` 整包发布，沿用 `${appVersion}-sdk58` 规则。在基础版本仍为 `0.9.0` 时，不发布依赖 TrueSheet v4 的热更新。具体步骤见[发版说明](../releases/README.md)。

Android 真机使用测试分支的安装包 8602。深色和浅色模式各测试了 5 次带详情返回和 1 次纯地图返回，均未复现[搜索返回黑区](https://github.com/lodev09/react-native-true-sheet/issues/1080)。日志中出现 6 次输入框 `blur` 命令找不到目标视图的非致命异常。此次复测只覆盖上述场景，未覆盖 iOS 或下文列出的全部操作。

## 历史记录

2026 年 12 月 3 日，开发分支 `iteration/1.0.0` 回到 TrueSheet `3.11.18`，v4 升级延后。`4.1.2` 的迁移和等待 Android 搜索返回转场结束的处理保存在 `a42701d`。

2026 年 10 月 10 日决定暂缓 beta 升级。当时的开发分支 `feature/v0.7.0-testing` 继续使用 TrueSheet `3.11.18`，迁移代码、技能更新和迁移说明保存在 `codex/truesheet-v4-migration`。

## 打开详情期间返回导致原生闪退

- 版本：TrueSheet `4.0.0-beta.24`、Expo SDK 57、React Native `0.86.3`，Android 开发客户端。
- 复现：首页打开作品详情，弹层刚开始打开时按系统返回。
- logcat：2026-10-10 的 11:31:24、11:32:01、11:34:01 出现相同的 `NullPointerException`。

关键调用链：

```text
TrueSheetStateUpdater.nativeUpdateState
TrueSheetStateUpdater.updateContainerSize
TrueSheetView.updateState
TrueSheetView.viewControllerDidChangeSize
TrueSheetViewController.setStateDimensions
TrueSheetViewController.setupSheetDetents
TrueSheetViewController.coordinatorLayoutDidLayout
TrueSheetCoordinatorLayout.onLayout
```

原有返回保护在弹层打开期间清除 `openedBangumiDetailsId`，随即卸载宿主。React Native 删除视图时先销毁 Fabric state wrapper 内的原生状态，再执行 view drop；beta.24 的 drop 清理没有立即清空 wrapper，后续布局仍可能进入 JNI 的 `impl->cthis()->getState()`，绕过 React Native 正常 `updateState()` 的有效性检查。这条源代码路径与异常栈一致。

## 处理决定

应用侧曾尝试“请求关闭 → 等呈现完成后 dismiss → 原生关闭完成后卸载”的规避，并通过 6 项状态测试及静态检查。该方案没有修复库内部生命周期缺陷，且没有完成真机验收。按用户决定已撤回关闭请求状态、时序控制和对应测试，不保留应用兼容层，也不添加原生依赖 patch。

迁移分支保留原关闭逻辑，因此 beta.24 下的原生崩溃是当时暂缓升级的原因。

## 当时拟定的正式版复测步骤

1. 核实 npm 已发布 v4 正式版本，并查看相关原生生命周期修复；不能把相邻 issue 或静态检查当作此问题已修复的证据。
2. 在迁移分支升级到明确的正式版本，继续使用原关闭逻辑，保持没有时序规避和 native patch。
3. 使用与依赖版本匹配的原生开发客户端。按项目约定，构建和 prebuild 需要单独授权。
4. 真机检查打开立即返回、打开中连续返回、顶部关闭、正常滑动关闭、路由失焦及切换作品；对照 logcat，确认没有同类原生 NPE。
5. 再执行迁移说明中的列表定位、吸顶、图片预览、键盘、安全区和 footer 验收。通过后才考虑合入；若正式版仍复现，继续暂缓，由用户决定下一步。

完整迁移说明保存在迁移分支的 `docs/development/truesheet-v4-migration.md`。
