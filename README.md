# Codex Token Dashboard

本地 Codex token 使用量仪表盘。启动时会扫描本机 `~/.codex`：

- `state_5.sqlite`：读取项目路径、对话标题、线程索引。
- `sessions/**/rollout-*.jsonl` 与 `archived_sessions/*.jsonl`：读取 `token_count` 事件。

页面只展示聚合后的 token 数据，不读取对话正文。生成的数据文件位于 `public/codex-token-usage.json`，已加入 `.gitignore`。

## 使用

```bash
npm run dev
```

默认地址是 `http://localhost:5173`。如需指定端口：

```bash
PORT=5188 npm run dev
```

只刷新数据：

```bash
npm run refresh
```

只启动静态服务：

```bash
npm run serve
```

如果你的 Codex 目录不在默认位置，可以指定：

```bash
CODEX_HOME=/path/to/.codex npm run dev
```
