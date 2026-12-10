# 社区 Shell 模板

使用 `@orahako/sdk` 编写 API v1 替代 Shell 的最小示例，不依赖宿主私有模块。

```bash
pnpm plugin pack packages/plugin-shell-template
```

安装 ZIP 后，在「我的 → 插件 → 应用界面」选择 **Community Shell**；替代界面右上角提供「恢复默认界面」，停用、卸载或渲染异常也会自动回退到默认 Shell。

实现要点与完整契约见 [SDK 指南](../core/sdk/README.md)：

- 在作用域内认领并渲染公共 Slot（直接复用 `@orahako/sdk` 导出的 `STANDARD_SHELL_SLOTS`：`shell.gate`、`shell.banner`、`shell.activity`、`shell.header.actions`、`shell.header.below`、`shell.sidebar.footer`、`shell.dock`、`shell.overlay`），并以 `declareChildren: false` 注册 Shell。
- 通过 `BackLayerProvider` 桥接 `ctx.router.registerBackGuard`，以保证弹层优先响应 Android 返回键。
- 若发现替换 Shell 所需的公开 Slot 或宿主服务缺失，请直接提交 [能力扩展 Issue](https://github.com/Youwenqwq/orahako/issues/new?template=plugin-capability-request.yml)，不要依赖宿主私有 DOM 结构或内部状态做绕过。
