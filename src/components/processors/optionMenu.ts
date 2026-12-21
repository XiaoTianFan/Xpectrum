// A phone's timeline dock may show only one or two rows under a picker.
// Keep the trigger still (a second tap resets it), put the list on the
// roomier side, and scroll just the list to the current choice.
export function positionOptions(menu: HTMLDivElement, trigger: HTMLButtonElement) {
  const floating = typeof menu.showPopover === 'function';
  function place() {
    const r = trigger.getBoundingClientRect();
    const pad = 6;
    const screen = document.documentElement;
    const width = Math.min(screen.clientWidth - pad * 2, r.width + 65);
    const below = screen.clientHeight - r.bottom - pad;
    const above = r.top - pad;
    const style = menu.style;
    style.minWidth = Math.min(r.width, width) + 'px';
    style.maxWidth = width + 'px';
    const w = menu.offsetWidth;
    style.left = Math.min(screen.clientWidth - w - pad, Math.max(pad, r.right - w)) + 'px';
    const down = below >= Math.min(menu.scrollHeight + 2, 300) || below >= above;
    style.maxHeight = Math.min(300, Math.max(44, (down ? below : above) - 3)) + 'px';
    style.top = (down ? r.bottom + 3 : r.top - menu.offsetHeight - 3) + 'px';
  }
  function follow(e: Event) {
    if (e.target !== menu) place();
  }
  if (floating) {
    menu.popover = 'manual';
    menu.showPopover();
    place();
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', place);
  }
  const current = menu.querySelector<HTMLButtonElement>('[aria-pressed=true]');
  if (current) menu.scrollTop = current.offsetTop + (current.offsetHeight - menu.clientHeight) / 2;
  return () => {
    window.removeEventListener('scroll', follow, true);
    window.removeEventListener('resize', place);
    if (floating && menu.matches(':popover-open')) menu.hidePopover();
  };
}
