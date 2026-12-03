# 发布到 DSH 插件市场（dsh-market）的完整路径

> 结论：**dsh-market 没有“上传接口”。** 它读的是精选列表 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 的目录
> （`https://awesome-dsh-plugin.com/plugins.json`，国内走 npm 镜像的同一份）。上架 = 往那个仓库提一个 YAML 文件的 PR。
> 合并后目录 CI 每日刷新，通常一天内出现在市场的“发现”页与宿主 Discover 索引里。

## 0. 发布前检查（本仓库已通过）

```bash
node scripts/publish-check.mjs     # 不允许：账号名/私有仓库 URL/launchd 标签/家目录路径
node --test "test/*.test.mjs"      # 101 例
node scripts/verify.mjs            # 安装形态
```

## 1. 发布包（任选其一；推荐两个都做）

**A. npm（已发布）**

`dsh-syn-config@0.8.14` 已在 registry 上：<https://www.npmjs.com/package/dsh-syn-config>。0.8.15 起由 tag 触发的 Publish 自动发布（见 §9）。

首次发布踩到的两个坑，记下来免得下台机器重踩：

1. granular token 若用「Only select packages」选一个**还不存在**的包，作用域是空集 → 403 `You may not perform that action with these credentials`；
2. 首次发布时 registry 会先挂一个 `0.0.0-stage` 占位版本（staged publishing 机制），真实版本在几分钟后出现，`npm view <name> version` 一开始会看到占位号，不要慌。

```bash
npm login
npm publish --access public       # 手工兜底；正常走 tag + CI
npm view dsh-syn-config version   # 0.8.15
```

**B. GitHub Release tarball（不发 npm 时的兜底，市场会优先展示它）**

```bash
npm pack                           # dsh-syn-config-0.8.15.tgz
gh release create v0.8.15 dsh-syn-config-0.8.15.tgz
```

## 2. 公开仓库：单一仓库

市场和 npm 都指向 `Dreamaniax/dsh-config-sync`（public，2026-11-11 创建）。不再从开发仓库另建快照仓：
公开历史就是发布历史，发布流水线每次跑 `publish-check --deep` 复检。

旧快照仓 `Dreamaniax/dsh-syn-config` 已于 2026-12-01 删除；已发布的 `dsh-syn-config@0.8.14` 及更早版本的
npm 元数据仍记录旧地址，属于历史版本，不再维护。0.8.15 起元数据指向 `Dreamaniax/dsh-config-sync`。

仓库需带 `dsh-plugin` topic，默认分支为 `main`。

## 3. 提 PR（一个文件）

仓库 `awesome-dsh-plugin/awesome-dsh-plugin`，新增 `data/plugins/Dreamaniax__dsh-config-sync.yml`：

```yaml
url: https://github.com/Dreamaniax/dsh-config-sync
name: Dreamaniax/dsh-config-sync
category: workflow
description:
  en: 'Syncs DSH skills, cross-agent skills, AGENTS.md and marketplace state with a private git repository: status, six-section health check, pull, secret redaction, and a snapshot-plus-push flow. Profile settings and weekly scripts stay local.'
  zh: '把 DSH 技能、跨 agent 技能、AGENTS.md 与市场状态同私有 git 仓库同步：状态、六节体检、拉取、密钥脱敏，以及快照+推送；profile 设置与周报脚本留在本机。'
icon: https://raw.githubusercontent.com/Dreamaniax/dsh-config-sync/main/assets/icon-180.png
```

## 4. 会被 CI 挡住的硬条件

| 条件 | 我们的状态 |
|---|---|
| 仓库声明 `dsh.bundle`（可 `dsh plugin add`） | ✅ `dsh.bundle.patch` |
| 仓库**创建满 1 天** | ✅ 2026-11-11 创建，已满足 |
| 有真实可用的代码 | ✅ 6 个工具 + 命令 + 状态卡 + 101 例测试 |
| 加 `dsh-plugin` topic | 步骤 2 已带 |
| 描述与代码一致 | 描述里只写真实存在的工具与行为 |
| 官方 `@deepseek-ai/*` 用 peerDependencies | ✅ 本插件不依赖官方包 |

## 5. 合并之后

- 目录 CI 每日重建 `plugins.json` → dsh-market 搜索即可命中；
- 宿主 DSH 0.2.1+ 的「插件 → 发现 → 索引源」也可直接加 `https://awesome-dsh-plugin.com/index.json`；
- 安装走 `dsh plugin add dsh-syn-config`（npm）或市场一键安装（源码/ tarball）。

## 6. 安全边界（写给使用者）

插件以宿主全权运行：能执行 `git`、读写 `~/.dsh`、注册一个本机 HTTP 路由。它**默认不写盘**（`pull`/`push` 的 `dry_run` 默认 true），不接受任何网络上报，密钥只在本机 `secrets.env`。

## 7. 隐私复检（0.7.1）

- **占位值不再误报**：`API_KEY=dummy_test_value_0001` 这类测试夹具被识别为占位值放过；带真实凭据前缀（`as_sk_`/`ghp_`/`sk-`/`AKIA`…）的一律不放过。
- **凭据形状的键**：`*api_key / *token / *secret / *password / Authorization / private_key` 且值 ≥16 位、含字母+数字 → 判为错误（提示改用 `__KEY__`）；`vaultSyncS3Key` 这类标识符不算。
- **历史扫描不再因体积失败**：单次 diff 超过缓冲时，自动收窄到 `profiles/ scripts/ AGENTS.md weekly/` 重试。
- **定时任务标签**：不再硬编码个人反域名——读 `DSH_WEEKLY_LAUNCHD_LABEL` / `learning/schedule.env`，都没有就按 `*.dsh.weekly-retro` 后缀匹配。
- 复检结果：`publish-check` 0 命中；`dsh_sync_doctor` 0 阻塞、2 警告（都是本机与仓库的正常漂移）。

## 8. 只读路由与面板（0.8.0）

浏览器这一半只读，所有写操作仍走 `/syn-dsh … now`：

| 路由 | 回答 | 缓存 |
| --- | --- | --- |
| `GET /plugins/dsh-syn-config/status` | 分支 / 上游 / ahead / behind / dirty | 不缓存 |
| `GET /plugins/dsh-syn-config/doctor` | 六节体检的计数与最差一条 | 60 s |
| `GET /plugins/dsh-syn-config/secrets` | 明文命中数与掩码样本 | 60 s |
| `GET /plugins/dsh-syn-config/plan?action=pull|push` | dry-run 的变更计数（不是 diff 正文） | 60 s |

服务端只放行 `GET`/`HEAD`，所以任何跨站请求都写不了东西；每个载荷都不含文件名与密钥值。面板的四个按钮（体检 / 拉取计划 / 推送计划 / 密钥扫描）就是这四条路由，结果旁有「复制命令」——真正的写操作仍是 `/syn-dsh pull now` / `push now`。

## 9. CI 与自动发布（0.8.9 起）

两条流水线，发布动作不再由人手执行：

| 工作流 | 位置 | 触发 | 做什么 |
| --- | --- | --- | --- |
| `CI` | 同一公开仓库 `.github/workflows/ci.yml` | push main / PR | 仅 Linux（ubuntu-latest）× Node 20/22：单测、`publish-check`、打包冒烟（省额度） |
| `CI`（手动） | 同上 | workflow_dispatch | 3 系统 × Node 20/22 全矩阵，手动触发才跑 |
| `Publish` | 同一公开仓库 `.github/workflows/publish.yml` | 推 `v*` tag / 手动（默认 dry-run） | 校验 tag 与版本一致 → 单测 → 门禁 `--deep` → 打包冒烟 → `npm publish --provenance` → 建 Release 并附 tarball |

发布一个新版本：

```bash
npm version patch --no-git-tag-version   # 或 minor/major
# 同步 index.json 的 version 与 publishTimestamp
git commit -am "plugins: dsh-syn-config X.Y.Z"
git push origin main
git tag vX.Y.Z && git push origin vX.Y.Z   # tag 触发 Publish
gh run watch -R Dreamaniax/dsh-config-sync
```

凭据（二选一，配置在 `Dreamaniax/dsh-config-sync`）：

1. **npm trusted publisher（推荐）**：npmjs.com → 包设置 → Trusted Publisher →
   GitHub `Dreamaniax/dsh-config-sync`、workflow `publish.yml`。之后不需要任何 secret。
   注意：0.8.14 及更早版本的 trusted publisher 指向已删除的 `Dreamaniax/dsh-syn-config`；
   发布 0.8.15 前必须先在 npm 网站改成新仓库，否则 tag 触发的 Publish 会在 npm 步失败。
2. **`NPM_TOKEN` secret**：`gh secret set NPM_TOKEN -R Dreamaniax/dsh-config-sync`，用能发布该包的 granular token。

没有凭据时，tag 触发的 Publish 会在发布步失败，但前面的门禁仍会跑——这正是要的信号：
**先把闸门跑绿，再谈发布。**

## 10. macOS runner label（2026-11 实测）

本账号上 `macos-14` 会以 `configuration 'macos-14-arm64-us-default' is not supported` 直接取消，
而 `macos-15`、`macos-15-intel`、`macos-latest` 都能正常调度。CI 现用 `macos-15`。
遇到 job 在启动前 `cancelled`、日志为空时，先看 job 的 annotation，再决定换 label 还是查额度。
