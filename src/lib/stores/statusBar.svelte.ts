/**
 * The title bar's status icons: whether they show, and which popover is open.
 * The desktop shell turns them on while it's mounted, so the phone layout,
 * pairing and the dev pages have none.
 */
export type StatusPopover = 'analysis' | 'attention';

class StatusBarStore {
  available = $state(false);
  open = $state<StatusPopover | null>(null);

  toggle(which: StatusPopover) {
    this.open = this.open === which ? null : which;
  }

  close() {
    this.open = null;
  }
}

export const statusBar = new StatusBarStore();
