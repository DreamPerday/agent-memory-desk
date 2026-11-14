# 官方适配器收尾

官方Core客户端固定项目tenant/session与目的地址，逐请求取凭据并检查generation。Memory/Skill五角色、整数版本、资源文件、官方元数据权限/资产绑定与Panel知识BFF路由按源码契约映射。metadata分页已由错误的200改为100，真实context返回partial=false。

借入chat-memory的来源仅从当前项目活绑定目录与ACL解析，最多两个同team直接来源，不允许模型提供tenant或借入写，不递归。读取前后复核撤销；project_recall仅在至少一路实际成功且最终权限仍有效时报告ok。Core离线24/24，覆盖全失败、部分成功、空成功、同team、跨team、未绑定、即时/在途撤销。

Panel同源代理保持原方法/status/cookie/流式响应，临时本机alias需当前cookie+default instance，真实credential不会回前端。5项代理测试覆盖credential旋转、无cookie拒绝、上传大于512K和大于2MiB的SSE响应。真实本机alias官方认证通过，去掉cookie为401。

Windows/Linux最终总套件各148/148，官方L0/L1/L2/L3与Skill提取/资源版本实测见[核心闭环](<D:/养猪/软件编写调试/memory-desk/verification/full-core-live.json>)与[当前运行](<D:/养猪/软件编写调试/memory-desk/verification/runtime-live-2.0.2.json>)。本机没有borrowed源/绑定知识内容，借入及Wiki/CodeGraph内容读取的真实资产验收仍未完成，不以离线测试冒充。
