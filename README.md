# dsh-plugins

A small monorepo for personal DeepSeek Harness (DSH) plugins. The repository root is a DSH plugin index (`index.json`); each bundle package lives under `packages/`.

## Layout

- `index.json` — DSH plugin index in format 1. DSH reads this repository as a Git index source.
- `packages/session-manager` — the Session manager plugin (`@local/dsh-session-manager`, 0.2.1).
- Each package keeps its own `package.json`, `cordis.patch.yml`, Host/Client code, locales, icon, and README.

## Add this repository as an index source

Enable **Plugins → Custom plugin indexes** (`@deepseek-ai/dsh-experimental-plugin-market-bundle`), then use **Discover → Add index source** with:

- Public repository: `git+https://github.com/casitnull/dsh-plugins.git`
- Private repository: `git+ssh://git@github.com/casitnull/dsh-plugins.git`

DSH reads `index.json` from the default branch. An index entry points at a precise source commit; installation itself is done by DSH from that pinned commit, not from the branch tip.

## Publish or upgrade a plugin

1. Change the package and its version in `packages/<name>/package.json`.
2. Commit and push the source. Record the resulting 40-character commit SHA.
3. Update the matching entry in `index.json` with the new version, `publishTimestamp`, `source.commit`, and `source.path`.
4. Commit and push `index.json` separately. The index cannot contain the SHA of the commit that contains the index itself.

The index entry's Git `url` must use `https`. Keep `engines.dsh` in sync with the package manifest.

## 中文

这个仓库用于托管个人 DSH 插件。根目录的 `index.json` 是 DSH 插件索引，每个插件位于 `packages/` 下。

- 索引源（公开仓库）：`git+https://github.com/casitnull/dsh-plugins.git`
- 索引源（私有仓库）：`git+ssh://git@github.com/casitnull/dsh-plugins.git`
- 索引条目用完整 40 位 commit 固定安装来源；升级时需要先提交插件代码，再单独提交引用该 commit 的 `index.json`。
