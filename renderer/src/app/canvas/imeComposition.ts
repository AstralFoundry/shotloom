/**
 * WebKit 在输入法确认候选词的 keydown 上可能只保留 229，
 * 因此不能仅依赖标准的 isComposing 字段判断组合输入。
 */
export function isImeKeyEvent(event: { isComposing?: boolean; keyCode?: number }) {
  return event.isComposing === true || event.keyCode === 229;
}
