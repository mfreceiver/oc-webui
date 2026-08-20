# baseline-failures.md — 基线失败记录

- **vitest（CMD-002）**：无失败——68 文件 / 1415 用例全部通过（13s，退出码 0）；R4 复跑一致（17s，退出码 0）。
- **build（CMD-003）**：无失败——vue-tsc -b + vite build 退出码 0（7s）；R4 复跑一致（退出码 0）。
- **npm audit（CMD-004/005）**：退出码 1，ENOLOCK——仓库锁文件为 pnpm-lock.yaml，npm audit 需 package-lock.json；按禁改依赖红线不生成。属环境事实而非基线失败；依赖审计结论【无法验证-ENOLOCK】（40-security.md §7）。建议获取途径：维护者执行 `pnpm audit --prod`。
- **CMD-001（--reporter=basic）**：vitest 4.1.10 已移除 basic reporter，启动失败退出码 1——审计工具方法问题（已按 §13.5 替换为默认 reporter，非仓库缺陷）。
