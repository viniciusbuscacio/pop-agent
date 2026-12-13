import { isSidebarContext, type SidebarContextDTO } from '@pop-agent/shared';

/** Request one snapshot from this frame's extension parent. No cached titles or listeners. */
export async function captureSidebarContext(): Promise<SidebarContextDTO | undefined> {
  if (window.parent === window || window.parent !== window.top || (window as Window & { __popDesktop?: boolean }).__popDesktop) return;
  const origin = window.location.ancestorOrigins?.[0];
  if (!origin || !/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) return;
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    const finish = (value?: SidebarContextDTO) => { clearTimeout(timer); port1.close(); resolve(value); };
    const timer = setTimeout(finish, 500);
    port1.onmessage = event => finish(isSidebarContext(event.data) ? event.data : undefined);
    try { window.parent.postMessage({ type: 'pop-sidebar:snapshot' }, origin, [port2]); }
    catch { port2.close(); finish(); }
  });
}
