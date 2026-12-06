// 下拉菜单的位置:菜单挂在 body 上(position: fixed),按触发按钮摆;下面放不下就往上翻。
// Select 和 MultiSelect 共用。

/**
 * 菜单开着时页面滚了、窗口变了(手机收起键盘、浏览器工具栏伸缩都会触发):还看得见触发按钮就跟着挪,滚出屏幕了才收起。
 * 以前一滚就收,手机上点下拉框时键盘收起 / 工具栏伸缩,菜单刚弹出来就没了
 */
export function inView(el: HTMLElement | null): boolean {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
}

export function menuPlace(trigger: HTMLElement, menu: HTMLElement | null): Record<string, string> {
  const r = trigger.getBoundingClientRect();
  const gap = 4;
  const edge = 8;
  const below = window.innerHeight - r.bottom - gap - edge;
  const above = r.top - gap - edge;
  const wanted = Math.min(320, menu?.scrollHeight ?? 320);
  const up = below < Math.min(wanted, 160) && above > below;
  const style: Record<string, string> = {
    minWidth: `${r.width}px`,
    maxWidth: `${Math.min(440, window.innerWidth - edge * 2)}px`,
    maxHeight: `${Math.max(120, Math.min(320, up ? above : below))}px`,
  };
  if (up) style.bottom = `${window.innerHeight - r.top + gap}px`;
  else style.top = `${r.bottom + gap}px`;
  // 靠右的触发按钮(顶栏)让菜单右对齐,免得伸出屏幕
  if (r.left + 200 > window.innerWidth) style.right = `${Math.max(edge, window.innerWidth - r.right)}px`;
  else style.left = `${Math.max(edge, r.left)}px`;
  return style;
}
