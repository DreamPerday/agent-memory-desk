# 2026-11-13 排查与证据更正

本记录取代此前缺陷报告中未经证实的定性，原报告与会话历史保留。用户要求修复的原生 Skill provider 错误已通过 Lead 与真实成员的原生 skill 调用复验；完整核心不是此前 v1 的原文搜索界面。

## 已坐实的修复

- 候选 Skill 的 provider 必须等于注册 provider 名称；此前写死 `tencent-project-memory` 导致原错误。名称还须符合 kebab-case，非拉丁名称需要非空兜底，描述不可空。这些依据当前已安装 DSH Skills 校验和真实调用。
- 官方 metadata 页大小最大100；原200请求失败，改100后真实官方context无错误。这是分页问题，与provider身份错误是两个不同问题。
- 原生 ToolCallId 可能带 `|fc`；仅ID放开竖线，保留原值。工具名继续拒绝竖线/空白/控制字符。
- 同step可先记录失败的 assistant/attempt，再由原生重试提交一条成功消息；校验turn/step后忽略attempt语义，仅收最终提交正文，失败终局仍跳过。错位attempt仍拒绝。

同步引擎稳定基线 SHA256 为 `2722b899771ab374c3b219fbc93167088c92be915da353557502b1a4c3b2cb99`，可从原作者日志tool/call seq887写入到seq1409编辑重建。恢复严格校验后仅保留上述ID与重试两项语义改动。新增重启、ID配对、成功/错位重试、非法名称、undefined/object参数回归。

## 撤回的错误归因

此前探针把字符串 `surfaceOp:'append'` 包成 `{op:'append'}`，并显式添加原事件没有的 `surfaceOp/sourceEventSeqs:undefined` 键。规范化拒绝这类探针输入，不能证明真实事件有循环/共享引用问题或应放宽产品。

当前DSH的surface操作是字符串append或严格replace对象；持久tool-call参数是字符串；data快照拒绝undefined。DAG原来已由seen.delete正确支持，真正环仍拒绝。注入/system/compaction登记本来不进入原文；非completed轮本来会跳过并推进。相应伪兼容代码已撤回，未继续把“尚未结束”“额度失败”“inbox插入”当作未经证实的根因。

## 账本边界操作的影响与处理

此前已经执行过一次没有必要依据的reanchor：主对话activation从9629改到9630，清header/prefix并重置lastTurn。稳定引擎本来支持接入点落在旧轮中间，头哈希也不包含activation，因此此前解释错误。

执行前诊断记录显示该v2账本outbox为空、confirmed=0、nextSeq=9630。被排除的seq9629是agent/inbox/spliced登记事件，没有原文正文；未改DSH会话日志与旧历史导入。当前账本已能读取原日志并推进至11833，error=null。此次不再自动重置或回滚账本，避免破坏坐标和未知投递证据。历史reanchor脚本的--apply入口已禁用，不进入发行包。

## 加载与服务状态的更正

同一进程内的ESM模块及包导出解析可能缓存；新进程不会继承旧进程缓存。此前用自报文件仍旧版本就断言“重启后缓存未刷新”不充分，也忽略了同URL子依赖仍缓存。此次保留实际结果：版本化包子路径安装遇到ERR_PACKAGE_PATH_NOT_EXPORTED，随后按Loader支持的相对物理模块入口加载；插件管理器返回applied，实际状态自报2.0.2，原生Skill读取和上下文实测成功。

重启后Memory Desk与Docker服务未运行，TRANSPORT_ERROR不能归因于provider。已恢复本任务8436服务与原有三个腾讯容器，未改变模型上游/默认模型。

## 其余历史边界

此前有协作者的工具调用设置了用户明确禁止的sandbox_permissions字段，Lead已停止相关协作并记录；本轮后续调用均未设置该字段。不能以之后成功替代或洗去历史违规记录。

不再使用“所有缺陷均由真实数据证明”“所有界面均点击验收”等表述。实际运行证据、离线测试和未验证内容分别列于功能矩阵与最新报告。旧v1归档与原报告保留，不作为完整核心发布。
