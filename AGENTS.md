# Kando

仓库：[https://github.com/LeonDing319/Kando](https://github.com/LeonDing319/Kando) 

## 文件路由

以下文件都不git


| 文件                                                                                           | 作用                                    | 何时读 / 何时写              |
| -------------------------------------------------------------------------------------------- | ------------------------------------- | ---------------------- |
| [PRD.md](https://ocnmu0h6mynu.feishu.cn/docx/S8G3dKOrjonXukxxh8mc15ucntc?from=from_copylink) | 产品 know how、用户、定位、指标、技术栈              | 接到任何新需求先读一遍，不写         |
| specs/PROGRESS.md                                                                            | 历史任务索引，含 commit 风格简述、状态、日期            | 每个任务开工时建条目，状态推进时同步更新简述 |
| specs/00N feature.md                                                                         | 每个需求在 plan mode 跑出的 plan.md，归档存盘，永不删除 | plan 被批准后立即保存为本文件      |


## 新需求开工流程

1. 读 PRD.md 对齐定位
2. 进入 plan mode 输出方案
3. 批准后，把 plan 落盘为 `specs/00N 简短功能名.md`，编号取 PROGRESS.md 里最大编号 + 1
4. 在 PROGRESS.md 追加一行索引（简述+状态+日期）
5. 按 plan 写代码
6. 完成后：跑相关测试通过，更新 PROGRESS.md（简述改成结果导向，状态：已完成，结束日期）

