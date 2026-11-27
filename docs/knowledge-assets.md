# 知识库资产分配：登记在哪一层，出错看哪里

面板上「把 wiki 分配给 agent」这个动作涉及**三层独立存储**。任何一层缺记录，表面症状都可能是同一句「资源不存在或已被删除」，所以排查必须分层核对，不能只看一处。

## 三层存储

| 层 | 位置 | 管什么 | 谁读它 |
|---|---|---|---|
| **Hub 内容** | 容器 `tdai-memory-hub`，端口 8424 | 实际文件、页面、ingest 状态 | `/v3/wiki/*` |
| **Core 知识实体** | 容器 `tdai-memory-core`，`vectors.db` 的 `entity_knowledge` | 知识资源与团队/项目的归属 | `/v3/knowledge/*` |
| **元数据资产** | 容器 `tdai-memory-core`，`metadata/tdai_metadata_default/metadata.db` 的 `meta_assets` + `meta_agent_fixed_assets` | 资产登记与 agent 绑定 | 面板、`/v3/meta/*` |

**关键点**：`/v3/wiki/create`（8424）只写第一层。建完之后必须补后两层，否则 wiki 在 hub 里可见、在面板的资产列表里也能被选中，但一分配就报错。

## 正确的新建顺序

```powershell
# 1. hub 建库（拿 wiki_id）
POST http://127.0.0.1:8424/v3/wiki/create   {team_id, name}

# 2. 写源文件（content 必须是 base64，单次最多 10 个）
POST http://127.0.0.1:8424/v3/wiki/raw/write {team_id, wiki_id, files:[{filename, content}]}

# 3. 触发 ingest
POST http://127.0.0.1:8424/v3/wiki/ingest   {wiki_id}

# 4. core 登记知识实体
POST http://127.0.0.1:8420/v3/knowledge/create {knowledge_id, type:"wiki", service_url, name, team_id}

# 5. 元数据登记资产（status 用 approved，不是 active）
POST http://127.0.0.1:8420/v3/meta/asset/create {asset_id, team_id, asset_type:"llm_wiki", name, owner_user_id, source_type, visibility, status:"approved"}

# 6. 绑定到 agent
POST http://127.0.0.1:8420/v3/meta/agent-fixed-asset/set {agent_id, bindings:[...]}
```

第 4~6 步要带 `x-tdai-user-key: sk-...`（**真实用户 key，39 字符**，不是 `usr-` 开头的 id），
以及 `x-tdai-service-id: default`。user key 存在元数据库 `meta_user_keys` 表里。

## 第 6 步是整体替换，不是追加

`setAgentFixedAssets` 的注释写明「不同于 setAgentFixedAssets 的全量替换」，而它自己的实现就是全量替换：
先删该 agent 的全部绑定，再写入传入的列表。

**所以只发一条 wiki 绑定，会把这个 agent 的几十个 skill 绑定全部清空。**

正确做法：

```javascript
// 先读全量，追加，再整体写回
const existing = await post('/v3/meta/agent-fixed-asset/list', {agent_id, limit: 100});
const next = [...existing.items.map(toBinding), newWikiBinding];
await post('/v3/meta/agent-fixed-asset/set', {agent_id, bindings: next});
```

`bindings` 里**每一条都必须带 `created_by`**（schema 要求，不是只有新增那条）。

绑定完成后核对总数没有减少：

```sql
SELECT asset_type, COUNT(*) FROM meta_agent_fixed_assets WHERE agent_id=? GROUP BY asset_type;
```

## 删除知识库时会留下悬空登记

`/v3/wiki/delete` 只删第一层。第二、三层的记录和 agent 绑定会留下，表现为：

```
panels 显示该 wiki → 点开报「资源不存在或已被删除」
```

清理同样要分三层做，顺序反过来：先删 agent 绑定（`set` 时剔除），再删 `meta_assets`
（`/v3/meta/asset/delete`），最后删 `entity_knowledge`（`/v3/knowledge/delete`）。

## 排查命令

```sh
# 一层：hub 里到底有什么
POST 8424 /v3/wiki/list {team_id}

# 二层：core 认为有哪些知识实体
POST 8420 /v3/knowledge/list {team_id}

# 三层：元数据资产与绑定
sqlite3 metadata.db "SELECT asset_id,name,status FROM meta_assets WHERE asset_type='llm_wiki'"
sqlite3 metadata.db "SELECT agent_id,asset_id FROM meta_agent_fixed_assets WHERE asset_type='llm_wiki'"
```

把三份清单对起来看，缺哪层补哪层。

## 枚举值（容易记错）

```
asset_type   skill | llm_wiki | code_graph | chat_memory
status       draft | candidate | approved | deprecated | archived | failed     ← 没有 active
visibility   private | team | restricted | agent | task
injection    direct | summary | tool | reference
```

`status: "active"` 会直接返回 400，错误信息只提到枚举，不提示该填哪个。
