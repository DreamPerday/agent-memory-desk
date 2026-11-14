# 原生运行组件收尾

当前实施目录是full-connector；旧connector仅作为历史/迁移测试材料。2.0.2组件已通过Plugin Manager实际applied，入口使用相对物理模块文件，各内部新模块使用同版本导入URL。新包子路径在同进程安装中曾报ERR_PACKAGE_PATH_NOT_EXPORTED，保留该失败并改用Loader支持的相对入口后成功；未再次重启用户GUI。

原生provider候选provider与注册名称一致，名称满足DSH kebab-case、描述非空。Lead和真实成员均通过原生skill读取原先报错的条目。Memory/Skill/Knowledge工具注册在各agent scope，generation/owner每次检查；官方L3/L2及显式借入源上下文按需读取，借入只读和来源定位由可信后端解析。

同步源码以SHA256 `2722b899771ab374c3b219fbc93167088c92be915da353557502b1a4c3b2cb99` 为稳定基线；当前SHA256 `c27a89fca7b8d4c38b0534dc1b566a9934e0575e7aca74b5fc44a43571150ce8`。逆向去除ID后缀和同step重试两项有依据修复即可精确还原基线。错误探针引出的放松校验已撤回，ledger重定位脚本已禁用写入。

最终测试在Windows/Linux干净r2发行包各148/148。真实成员6条Memory消息和130条Skill输入已确认，新Skill task ID与其官方归档回执匹配。详见[运行闭环](<D:/养猪/软件编写调试/memory-desk/verification/runtime-live-2.0.2.json>)、[发行验证](<D:/养猪/软件编写调试/memory-desk/verification/release-validation-2.0.2-r2.json>)和[更正记录](<D:/养猪/软件编写调试/memory-desk/verification/corrections-20261113.md>)。
