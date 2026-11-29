import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode, type SyntheticEvent } from 'react';
import { healthMonitor } from '../services/health';

// Opt in individual local compose/delivery controls, never a whole composer:
// its model, plan and stop actions still require the server.
const LOCAL_CONTROL = 'button[data-offline-local="true"], a[data-offline-local="true"], input[data-offline-local="true"], textarea[data-offline-local="true"]';

/** Keep remote branches inert while explicitly marked local controls stay usable. */
export function ServerAvailabilityGate({ children, bypass = false }: { children: ReactNode; bypass?: boolean }) {
  const state = useSyncExternalStore(healthMonitor.subscribe, healthMonitor.getState);
  const unavailable = !bypass && (state.kind === 'offline' || state.kind === 'device-offline');
  const root = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const gate = root.current;
    if (!gate || !unavailable) return;
    const owned = new Set<Element>();
    const restore = () => {
      for (const element of owned) element.removeAttribute('inert');
      owned.clear();
    };
    const visit = (element: Element) => {
      // Respect independently locked controls and their ancestors.
      if (element.hasAttribute('inert') || element.matches(LOCAL_CONTROL)) return;
      if (!element.querySelector(LOCAL_CONTROL)) {
        element.setAttribute('inert', '');
        owned.add(element);
        return;
      }
      for (const child of element.children) visit(child);
    };
    const update = () => {
      restore();
      visit(gate);
    };
    update();
    // Routes and delivery controls can mount/change while the server is down.
    const observer = new MutationObserver(update);
    observer.observe(gate, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-offline-local'] });
    return () => {
      observer.disconnect();
      restore();
    };
  }, [unavailable]);

  const guard = (event: SyntheticEvent) => {
    if (!unavailable) return;
    const target = event.target;
    if (target instanceof Element && target.closest(LOCAL_CONTROL) && !target.closest('[inert]')) return;
    // Ancestors of local controls cannot themselves be inert. Do not let their
    // unmarked surface (or a newly mounted remote control) invoke actions.
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      ref={root}
      className="contents"
      data-testid="server-availability-gate"
      data-server-unavailable={unavailable ? 'true' : 'false'}
      onClickCapture={guard}
      onKeyDownCapture={guard}
      onSubmitCapture={guard}
      onDropCapture={guard}
    >
      {children}
    </div>
  );
}
