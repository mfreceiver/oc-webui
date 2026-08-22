<script setup lang="ts">
import { syncedSpinnerStyle } from '../../utils/spin'

/**
 * 同相位 spinner（全局 .spinner + 800ms 网格对齐 delay）。
 *
 * delay 在**本组件 setup**（= spinner 元素实际挂载的时刻）采样一次，此后渲染
 * 不再重写——两个不可兼得的坑：
 *  - 消费组件 setup 采样：条件渲染（busy 徽标/操作 spinner/刷新指示）晚于
 *    消费组件 setup 挂载，拿到陈旧 delay，与同屏其他 spinner 相位可差近 800ms；
 *  - 每次渲染实时采样：反复重写内联 animation-delay 会让浏览器 seek 运行中
 *    的动画，高频重渲染下视觉冻结（详见 utils/spin.ts）。
 * 条件渲染使本组件的 setup 恰在元素出现时执行 → 采样时机即挂载时机。
 */
const style = syncedSpinnerStyle()
</script>

<template>
  <span class="spinner" :style="style" />
</template>
