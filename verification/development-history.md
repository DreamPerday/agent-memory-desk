# 验证历史与修正

以下为本次开发中实际发现的失败，不替换为成功记录。原始工具返回保留在本 DSH 会话。

1. 第一批19项应用/连接器测试18通过1失败：Node fetch 未按测试预期透传 Host，得到401而非403。改用node:http构造真实Host请求，验证Host拒绝403；不是放宽服务器校验。
2. 项目/成员需求修订后，旧root-only测试及旧source-session搜索断言失败。新规则依用户明确要求支持DSH队友；搜索收紧为已授权确定bucket（legacy另包含原历史来源），不继续无条件查任意源会话。测试随契约修订。
3. Linux向导引用不存在launch-linux.sh，改为实际start-linux.sh；对应断言修正。
4. 真实DSH Tool注册拒绝output schema中的type数组（UNSUPPORTED_SCHEMA）。移除该属性声明中的union数组，保留object输出合同。静态node --check无法发现此运行时schema限制。
5. 第一次真实队友status报PROJECT_SELECTION_DISABLED/SESSION_NOT_REPORTED；源码确认DSH团队队友ID为裸UUID，原本只接受session-前缀。store与engine增加标准UUID支持，保持旧哈希与账本兼容，新增真实UUID fixture。
6. 更换包名但复用同一物理Host入口时，Node模块缓存仍可能执行旧实现。最终使用从未加载过的team-host-v1.3.0.mjs，index和engine使用独立版本查询URL；本地connector-status明确记录实际运行version1.3.0。Plugin Manager的restart-required/module-comparison与真实运行状态单独报告。
7. 新成员首轮poll及Agent teardown竞态：串行等待同一心跳；正常scope退出等待最终同步完成，显式撤销先abort。新增bare UUID member创建/首工具查询/最终轮次drain测试。
8. 前端默认搜索limit20超过后端上限10，改为10；真实API检索另行验证。没有通过模拟DOM或假截图冒充浏览器验收。

当前Windows与Debian Linux最终完整测试各61/61通过，原始输出同目录windows-tests.txt、linux-tests.txt。真实服务核验和源文件SHA另见live-check.json。DeepSeek原代理仍使用腾讯账户默认空间，未宣称其自动写入/注入已随项目隔离。
