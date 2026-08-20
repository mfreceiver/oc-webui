# 命令执行日志（evidence/command-log.md）

规范：每条记录 时间戳 / 工作目录 / 完整命令行 / 退出码 / 耗时 / 是否超时 / 输出关键摘录（脱敏）。
本日志记录全部产生证据的实质命令；纯读取型 grep/find 的证据在对应 evidence 文件中附命令原文与输出。

## 前置记录：package.json scripts 段原文（A3 执行前摘录）

```json
  "scripts": {
    "dev": "vite",
    "build": "vue-tsc -b && vite build",
    "test": "vitest run",
    "preview": "vite preview"
  }
```

判定：无 npm install / npx / publish 类操作 → 允许执行 test 与 build。
注：仓库锁文件为 pnpm-lock.yaml（无 package-lock.json）；`npm audit` 依赖 package-lock.json，预计失败，按实际退出码记录。

---
## CMD-001 基线测试
- 时间: 2026-08-20T21:49:10+08:00
- 工作目录: /tmp/opencode/audit-20260820-214647/webui-run
- 命令: timeout 1800 ./node_modules/.bin/vitest run --reporter=basic （env npm_config_cache=/tmp/opencode/audit-20260820-214647/npm-cache）
- 退出码: 1
- 耗时: 0s
- 超时: 否
- 输出摘录: 见 audit-20260820-214647/vitest-run.out（尾部见下）
```

```
## CMD-002 基线测试（方法替换后）
- 时间: 2026-08-20T21:49:35+08:00
- 工作目录: /tmp/opencode/audit-20260820-214647/webui-run
- 命令: timeout 1800 ./node_modules/.bin/vitest run （env npm_config_cache=/tmp/opencode/audit-20260820-214647/npm-cache）
- 退出码: 0
- 耗时: 13s
- 超时: 否
- 方法替换说明: 方案原定 `--reporter=basic` 在 vitest 4.1.10 已移除（CMD-001 退出码=1，Failed to load custom Reporter from basic），按 §13.5 替换为默认 reporter（即 npm test 脚本原文 `vitest run`），语义等效且更忠实于 npm test。
- 输出摘录:
```
 ✓ src/utils/path.test.ts (9 tests) 7ms
 ✓ src/composables/useSessionSubtree.test.ts (4 tests) 5ms
 ✓ src/chat/expandCache.test.ts (4 tests) 7ms
 ✓ src/utils/model.test.ts (8 tests) 5ms
 ✓ src/sse/watermark.test.ts (9 tests) 5ms
 ✓ src/composables/useDrawerState.test.ts (3 tests) 3ms

 Test Files  68 passed (68)
      Tests  1415 passed (1415)
   Start at  21:49:35
   Duration  12.51s (transform 7.34s, setup 0ms, import 19.09s, tests 18.58s, environment 30.53s)
```
## CMD-003 基线构建
- 时间: 2026-08-20T21:49:53+08:00
- 工作目录: /tmp/opencode/audit-20260820-214647/webui-run
- 命令: timeout 900 npm run build （env npm_config_cache=/tmp/opencode/audit-20260820-214647/npm-cache）
- 退出码: 0
- 耗时: 7s
- 超时: 否
- 输出摘录:
```
> oc-webui@4.5.1 build
> vue-tsc -b && vite build

vite v8.2.1 building client environment for production...
[2Ktransforming...✓ 287 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                     0.46 kB │ gzip:   0.30 kB
dist/assets/index-CQ0HxciV.css     68.17 kB │ gzip:  10.91 kB
dist/assets/index-BlqPzosP.js   1,173.00 kB │ gzip: 274.96 kB

✓ built in 919ms
```
## CMD-004 依赖审计（omit=dev）
- 时间: 2026-08-20T21:50:15+08:00 / 工作目录: /tmp/opencode/audit-20260820-214647/webui-run
- 命令: timeout 300 npm audit --omit=dev
- 退出码: 1 / 耗时: 0s / 超时: 否
- 输出摘录: npm error code ENOLOCK npm error audit This command requires an existing lockfile. npm error audit Try creating one first with: npm i --package-lock-only 

## CMD-005 依赖审计（全量）
- 时间: 2026-08-20T21:50:15+08:00 / 工作目录: /tmp/opencode/audit-20260820-214647/webui-run
- 命令: timeout 300 npm audit
- 退出码: 1 / 耗时: 1s / 超时: 否
- 输出摘录: npm error code ENOLOCK npm error audit This command requires an existing lockfile. npm error audit Try creating one first with: npm i --package-lock-only 
## CMD-PROBE-versions-1
- 时间: 2026-08-20T22:01:09+08:00
- 命令: curl -sS --max-time 8 'http://192.168.3.197:14095/slimapi/versions'
- 退出码: 0 / 耗时: 18ms / 超时: 否（8s 上限）
- 输出: 原始响应存 <RUN_DIR>/probe/versions.raw（仓库内只记脱敏结论，见 evidence/live-probe.md）
## CMD-PROBE-health-1
- 时间: 2026-08-20T22:01:09+08:00
- 命令: curl -sS --max-time 8 'http://192.168.3.197:14095/slimapi/health?v=4'
- 退出码: 0 / 耗时: 20ms / 超时: 否（8s 上限）
- 输出: 原始响应存 <RUN_DIR>/probe/health.raw（仓库内只记脱敏结论，见 evidence/live-probe.md）
## CMD-PROBE-sessions-1
- 时间: 2026-08-20T22:01:09+08:00
- 命令: curl -sS --max-time 8 'http://192.168.3.197:14095/slimapi/sessions?v=4&limit=1'
- 退出码: 0 / 耗时: 17ms / 超时: 否（8s 上限）
- 输出: 原始响应存 <RUN_DIR>/probe/sessions.raw（仓库内只记脱敏结论，见 evidence/live-probe.md）
## CMD-PROBE-sessions-2
- 时间: 2026-08-20T22:01:42+08:00 / 命令: curl -sS --max-time 8 'http://192.168.3.197:14095/slimapi/sessions?v=4&limit=1'
- 退出码: 0 / 结果: 仍为 HTTPS-端口错误文本 → 判定基址1不可用于该探测，转回退
## CMD-PROBE-sessions-fb
- 时间: 2026-08-20T22:01:42+08:00 / 命令: curl -sS --max-time 8 'http://127.0.0.1:4097/slimapi/sessions?v=4&limit=1'
- 退出码: 0 / 耗时: 18ms
## CMD-PROBE-versions-2
- 时间: 2026-08-20T22:03:27+08:00 / 命令: curl -sS --max-time 8 'http://192.168.3.197:14095/slimapi/versions'
- 退出码: 0 / 结果: HTTPS 端口错误文本 → 转回退
## CMD-PROBE-versions-fb
- 时间: 2026-08-20T22:03:27+08:00 / 命令: curl -sS --max-time 8 'http://127.0.0.1:4097/slimapi/versions'
- 退出码: 0 / 耗时: 18ms
## CMD-R4-001 复跑测试（隔离副本）
- 时间: 2026-08-20T22:26:09+08:00 / 命令: timeout 1800 ./node_modules/.bin/vitest run
- 退出码: 0 / 耗时: 17s / 结果:  Test Files  68 passed (68)       Tests  1415 passed (1415) 
## CMD-R4-002 复跑构建（隔离副本）
- 时间: 2026-08-20T22:26:26+08:00 / 命令: timeout 900 npm run build
- 退出码: 0 / 耗时: 7s
