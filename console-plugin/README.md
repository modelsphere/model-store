# Model Store 控制台插件

模型文件列表采用简洁单表结构，展示来源、节点、状态（含下载/核验进度及活跃负载使用数量）、存储路径（点击复制）、文件大小、创建时间与操作。筛选支持路径查询与按节点筛选。

行操作包含快捷部署按钮（通过节点模型标签 `model.modelsphere.dev/<key>=ready` 与本地路径自动调度到已下载节点，不锁定主机名），以及精简 2 项下拉菜单：远程下载模型显示 **重新下载** + **删除**，本地目录模型（`Local`）显示 **重新核验** + **删除**。

默认 `labelPublishPolicy: ready` 模式下，文件核验通过后由 `model-store-agent` 自动发布节点就绪标签；删除前自动检查活跃推理 Pod 引用，存在引用时需勾选强制删除。

静态检查：在本目录运行 `npm ci`、`npm run typecheck`、`node --test tests/node-health.test.mjs`、`npm run build` 和 `helm lint --strict ../deploy/helm/model-store`。
