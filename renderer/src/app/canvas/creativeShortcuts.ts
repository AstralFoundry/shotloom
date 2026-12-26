type Binding = { shortcut?: string; key: string };
type Toolbar = { tools: Binding[]; eligible: () => boolean; open: (key: string) => void };
const toolbars = new Set<Toolbar>();

function handle(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    event.shiftKey ||
    !event.altKey ||
    event.metaKey === event.ctrlKey ||
    !/^Key[A-Z]$/.test(event.code) ||
    event.getModifierState('AltGraph')
  )
    return;
  if (
    event
      .composedPath()
      .some(
        (element) =>
          element instanceof HTMLElement &&
          (element.isContentEditable ||
            element.matches('input, textarea, select, [role="textbox"], [role="combobox"]')),
      )
  )
    return;
  const shortcut = `Mod+Alt+${event.code.slice(3)}`;
  const matches = [...toolbars].flatMap((toolbar) =>
    toolbar.eligible()
      ? toolbar.tools.filter((tool) => tool.shortcut === shortcut).map((tool) => () => toolbar.open(tool.key))
      : [],
  );
  if (matches.length !== 1) return;
  const overlays = document.querySelectorAll<HTMLElement>(
    '[role="dialog"], [role="alertdialog"], [role="menu"], dialog[open]',
  );
  if (
    Array.from(overlays).some(
      (element) =>
        !element.closest('[aria-hidden="true"]') &&
        element.getClientRects().length &&
        getComputedStyle(element).visibility !== 'hidden',
    )
  )
    return;
  event.preventDefault();
  matches[0]!();
}

export function registerCreativeShortcuts(toolbar: Toolbar) {
  toolbars.add(toolbar);
  window.addEventListener('keydown', handle);
  return () => {
    toolbars.delete(toolbar);
    if (!toolbars.size) window.removeEventListener('keydown', handle);
  };
}
