# 官方UI保留与验证

来源为TencentDB Agent Memory commit `42d4cde50c5a83182fced8c584f9ddb32a620615`；216个原始前端文件均保留，原始来源树SHA256 `71a445b230b589acddd177ce63e68959123fa8a0cbcd2272b8815f8bcbdb26f9`。来源清单SHA256 `9cbb7fc9ff2c84f4bc094a0ed5a8eaba9f9e52baad78e2d197c5e73d811e692c`。

来源快照核对记录为[官方fork证据](<D:/养猪/软件编写调试/memory-desk/official-panel/FORK-VERIFICATION.json>)。原文件中211个未改；修改限于.gitignore、App、LoginGate、i18n入口、GlobalHeader，新增DSH连接dialog与API辅助模块。未删除官方页面/route/登录方式。

完整构建沿用官方React/Tea/Vite栈；应用8436直接服务dist，同源/api/v1代理官方Panel8125。新增本机登录返回cookie绑定临时别名，不把真实业务密钥传给浏览器；DSH接入验证当前官方user ID、默认instance和当前team，成员按宿主真实关系跟随。

实测：Windows/Linux干净发行包可启动、读取主bundle、首次使用bootstrap和平台配对；真实8436本机登录→官方auth/verify成功，不带本地cookie使用alias得到401。离线覆盖用户/instance隔离和独立pipeline状态。此次未改变前端产品代码，仅把新增契约测试改用Node24内置类型擦除，使便携包无需开发TypeScript包运行测试。

没有浏览器操控工具，未宣称视觉/点击/上传导出人工验收。官方Wiki/CodeGraph管理页面与能力保留；本机没有可控绑定知识内容作真实内容搜索验收。实际证据见[最终运行闭环](<D:/养猪/软件编写调试/memory-desk/verification/runtime-live-2.0.2.json>)和[发行验证](<D:/养猪/软件编写调试/memory-desk/verification/release-validation-2.0.2-r2.json>)。
