import type { Component } from 'vue'
import ToolPartCard from './ToolPartCard.vue'

export const TOOL_PRESENTERS: Readonly<Record<string, Component>> = Object.freeze({
  read: ToolPartCard,
  search: ToolPartCard,
  edit: ToolPartCard,
  write: ToolPartCard,
  execute: ToolPartCard,
  delegate: ToolPartCard,
  other: ToolPartCard,
})
