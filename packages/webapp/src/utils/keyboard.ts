/**
 * 这次 Enter 是不是输入法在确认候选词。
 *
 * 中文 / 日文等输入法的合成期间按 Enter 只是「上屏」，不是提交：把它当成发送，
 * 发出去的就是半截拼音或未选定的一段文字。主流浏览器在这段 keydown 上 `isComposing` 为 true；
 * Safari 上 compositionend 先于 keydown 触发、`isComposing` 已经是 false，只能靠 keyCode 229
 * （"Process"）识别，所以两个条件要一起看。`keyCode` 虽已废弃，但这里正是它唯一可靠的用途。
 */
export function isImeEnter(event: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>): boolean {
    return event.isComposing || event.keyCode === 229;
}
