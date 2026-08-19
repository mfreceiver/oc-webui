# 待办清单：V4 依赖项与挂起协调事项

> 基线：OC-WebUI `v3.1.3`（tag 已打），wire V3 正式环境，Wave 1-3 已全部上线。
> 最新提交：`23398d0`（Wave3 非协议改造）；`0361023`（Wave2 三栏增强）。
> 本文档记录所有未完成需求及其触发条件。V4 相关项受 D13 闸门约束。

## 一、V4 发布闸门（D13，硬约束）

1. 正式分支/生产环境继续使用 SlimAPI V3 + OC-WebUI `3.x.x`。
2. V4 协议适配只能进 `dev` 分支或开发环境，不得经 feature flag 在正式环境启用。
3. SlimAPI V4 正式发布、版本发现返回 V4、约定能力通过回归后，才允许默认协议与应用版本切换 `4.x.x`。
4. V4 切换必须成套发布：SlimAPI V4 + OC-WebUI `4.x.x` + git tag `v4.0.0` + 部署记录 + 回滚版本。

## 二、等 SlimAPI V4 才能做的需求

| # | 需求 | 来源 | 当前 fallback | V4 依赖 | 验收 |
|---|------|------|--------------|---------|------|
| P1 | LLM 每 turn 显示结束时间与耗时（xxhxxmxxs） | Wave3 m00189-5 | 客户端本地计时（RunningPill，仅进行中指示，不显示权威耗时） | `turn.started/finished/failed(/cancelled)` 事件 + `turnID/sessionID/startedAt/endedAt/durationMs/status/finishReason/usage`；`session_idle` 正式语义 | 历史与实时 turn 均显示服务端耗时；断线重连后耗时仍正确 |
| P2 | 项目展开接入新会话 status 清单 | Wave3 m00204-5 | useRecentSessions `projectGroups` 共享分组（完整未截断 + partial 标注 + N/M 覆盖语义） | 按 directory 的未归档 primary 根会话 status 清单（slimapi 开发中），含分页/partial 标记 | 切换数据源后展开语义不回退；干掉客户端截断推断 |
| P3 | providers 服务端脱敏 | Wave2 D10/R11 | 前端闭合 DTO 投影（纵深防御，Network 面板仍可见原始响应） | V4 服务端响应移除 `apiKey/key/env/headers/options/baseURL`，仅留 id/name/limits/capabilities/variants/status/default | curl 原始响应 grep 无密钥字段 |
| P4 | 切换 4.x.x 版本线 + `v4.0.0` tag | 版本管理 D11 | — | SlimAPI V4 正式发版 | 成套发布链（见 §一） |
| P5 | SSE 协议正式化 | V4 需求清单 H | `session_idle` 靠前端特判（protocol.ts V4_RESYNC_REASONS 与 ChatView 存在张力） | 事件统一 `seq/epoch/serverTime`；replay/replay_gap/epoch_changed 语义正式化 | 交接门不再依赖未文档化行为 |

## 三、挂起协调事项

| # | 事项 | 对象 | 状态 | 下一步 |
|---|------|------|------|--------|
| C1 | V4 能力矩阵答复 + readiness checklist | oc-slimapi 会话 `ses_fe74695ffffe5yMrpxjCHOFc2G`（项目 /home/mar/personal_projects/oc-slimapi） | 已发完整需求清单（版本分离/status 清单/turn 生命周期/消息元数据/轻量 usage/本地 attach-detach/providers 脱敏/mutations/SSE/文件），**尚未回复** | 收到回复后对照 §二 逐项定接口形态，产出 V4 适配任务书（dev 分支） |
| C2 | 消息元数据契约确认 | 同上 | 待回复 | 确认 `info.turnID/time.created/time.finished` 透传后，前端 MessageRow 投影补显式窄类型 |

## 四、触发条件摘要

- **SlimAPI V4 发版** → 启动 P4 成套切换（先 dev 分支回归 P1/P2/P5 接入，再正式发布）。
- **slimapi 会话回复** → 更新本文档 §二 接口形态列，拆解 dev 分支任务。
- **providers 脱敏落地（P3）** → 可独立于 V4 发版先行验收（若 sidecar 在 V3 线热修），前端投影保留作纵深防御。

## 五、明确不做（已决策，勿重新打开）

- 归档视图/恢复 UI（D3）；`POST /session/{sid}/model` 会话级模型持久化（D1）；`/context` 聚合端点（当前轻量算法已接受）；attach/detach 进 SlimAPI 全局状态（纯 localStorage，D-本地能力）；新增自定义请求头（禁止）。
