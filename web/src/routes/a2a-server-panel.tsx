import { RestAllowedIps } from './rest-allowed-ips';
import { useEffect, useState } from 'react';

import { a2aModuleService as integrationsService } from '../services/a2a-module';
import type { A2aInboundPeerDTO } from '@pop-agent/shared';
import { Button, Card, TextField } from '../ui/controls';
export function A2aServerPanel({ enabled, changing = false, onToggle }: { enabled: boolean; changing?: boolean; onToggle: () => void }) {

    const [peers, setPeers] = useState<A2aInboundPeerDTO[]>();
    const [name, setName] = useState<string>();
    const [shown, setShown] = useState<{ peer: A2aInboundPeerDTO; secret: string }>();
    const [confirm, setConfirm] = useState<{ peer: A2aInboundPeerDTO; operation: 'rotate' | 'revoke' }>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [status, setStatus] = useState('');
    const origin = window.location.origin;
    const instructions = [
      `Base URL: ${origin}`,
      `Header:   Authorization: Bearer ${shown?.secret ?? ''}`,
      'Agent Card: ' + origin + '/.well-known/agent-card.json',
      'Protocol: A2A 1.0 (JSON-RPC)',
      'Endpoint: ' + origin + '/a2a/rpc',
      'Operations: SendMessage, GetTask, CancelTask',
      'Use a unique messageId. Reuse it only when retrying the same message.',
      'Text only. Streaming and push notifications are not supported.',
    ].join('\n');
    useEffect(() => {
      let active = true;
      void integrationsService.peers().then(result => { if (active) setPeers(result.peers); }).catch(() => { if (active) setError('Could not load paired peers. Reopen this screen to try again.'); });
      return () => { active = false; };
    }, []);
    const change = async (action: () => Promise<void>): Promise<void> => {
      setBusy(true); setError(''); setStatus(''); setShown(undefined); setConfirm(undefined);
      try { await action(); }
      catch { setError('Could not confirm the operation. Reopen this screen to check the current pairings and keys.'); }
      finally { setBusy(false); }
    };
    const copy = async (text: string): Promise<void> => { try {
        await navigator.clipboard.writeText(text);
        setStatus('Copied.');
    }
    catch {
        setError('Copy failed. Select and copy the text manually.');
    } };
    return <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" data-testid="a2a-server-power" variant="primary" disabled={changing} onClick={onToggle}>{enabled ? 'Stop' : 'Start'}</Button>
        <span data-testid="a2a-server-status" role="status" className={`text-sm ${enabled ? 'text-[var(--success)]' : 'text-[var(--muted)]'}`}>{enabled ? 'Enabled' : 'Stopped'}</span>
      </div>
      <p className="text-sm text-[var(--muted)]">This state is saved and restored when Pop Agent starts. Stopping A2A Server keeps the app and A2A Client available.</p>
      {error ? <p role="alert">{error}</p> : null}{status ? <p role="status">{status}</p> : null}
      <div className="grid gap-3">
        <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0"><h2 className="text-base font-semibold">Server address</h2><p className="break-all font-mono text-sm">{origin}</p></div>
          <div className="flex shrink-0 flex-wrap gap-2"><Button type="button" size="md" variant="ghost" onClick={() => void copy(origin)}>Copy URL</Button></div>
        </Card>
        <Card><h2 className="text-base font-semibold">Access control</h2><p className="text-sm text-[var(--muted)]">A paired key lets another agent send requests to Pop and retrieve their results. Pop can use its available tools to carry out those requests. The key does not grant access to REST API or browser UI control. It remains valid until replaced; incoming requests must also pass Allowed IP addresses and your server network rules.</p></Card>
      </div>
      <Button type="button" variant="ghost" disabled={!enabled} onClick={() => { void integrationsService.test().then(value => { if (!value.ok) throw new Error(); setStatus('Server is enabled. Test the key and IP permissions from your remote agent.'); }).catch(() => setError('Connection test failed.')); }}>Test connection</Button>
      <RestAllowedIps service={integrationsService} protocol="A2A Server" />
      <section className="space-y-3" aria-labelledby="a2a-paired-peers">
        <h2 id="a2a-paired-peers" className="text-base font-semibold">Paired peers</h2>
        <p className="text-sm text-[var(--muted)]">Pair each incoming agent with a separate key. Its name appears on incoming messages. No outbound agent or URL is required.</p>
        {name === undefined ? <Button disabled={!peers || busy} onClick={() => setName('')}>New peer</Button> : <form className="space-y-2" onSubmit={e => { e.preventDefault(); void change(async () => {
          const result = await integrationsService.createPeer(name.trim());
          setPeers(items => [...(items ?? []), result.peer]); setName(undefined); setShown(result);
        }); }}>
          <TextField id="a2a-peer-name" label="Peer name" maxLength={80} required value={name} onChange={e => setName(e.target.value)} />
          <div className="flex gap-2"><Button type="submit" disabled={!peers || busy || !name.trim()}>Pair peer</Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setName(undefined)}>Cancel</Button></div>
        </form>}
        {peers?.map(peer => <Card key={peer.id} className="space-y-2">
          <h3 className="font-medium">{peer.name}</h3>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} variant="ghost" onClick={() => void change(async () => setShown({ peer, ...await integrationsService.peerKey(peer.id) }))}>Show instructions</Button>
            <Button disabled={busy} variant="ghost" onClick={() => setConfirm({ peer, operation: 'rotate' })}>Rotate key</Button>
            <Button disabled={busy} variant="ghost" onClick={() => setConfirm({ peer, operation: 'revoke' })}>Revoke peer</Button>
          </div>
          {confirm?.peer.id === peer.id && <div className="space-y-2"><p>The current key will immediately stop working for every caller using it. {confirm.operation === 'revoke' ? 'This pairing cannot be recovered.' : 'Copy the new instructions to the peer.'}</p>
            <Button onClick={() => void change(async () => {
              if (confirm.operation === 'rotate') setShown({ peer, ...await integrationsService.rotatePeer(peer.id) });
              else { await integrationsService.revokePeer(peer.id); setPeers(items => items?.filter(item => item.id !== peer.id)); }
            })}>Confirm {confirm.operation}</Button>
            <Button variant="ghost" onClick={() => setConfirm(undefined)}>Cancel</Button>
          </div>}
        </Card>)}
      </section>
      {shown && <section className="space-y-3" aria-labelledby="a2a-agent-instructions">
        <h2 id="a2a-agent-instructions" className="text-base font-semibold">Agent instructions: {shown.peer.name}</h2>
        <Card><pre data-ui-private data-testid="a2a-agent-instructions" className="overflow-x-auto text-xs leading-relaxed">{instructions}</pre></Card>
        <div className="flex gap-2"><Button variant="ghost" onClick={() => void copy(instructions)}>Copy instructions</Button>
          <Button variant="ghost" onClick={() => void copy(shown.secret)}>Copy key</Button>
          <Button variant="ghost" onClick={() => setShown(undefined)}>Hide</Button></div>
      </section>}
      <Button type="button" variant="ghost" onClick={() => {
        void integrationsService.card().then(card => {
          const url = URL.createObjectURL(new Blob([JSON.stringify(card, null, 2)], { type: 'application/json' }));
          const link = document.createElement('a'); link.href = url; link.download = 'pop-agent-card.json'; link.click(); URL.revokeObjectURL(url);
        }).catch(() => setError('Could not download the Agent Card.'));
      }}>Download Agent Card</Button>
  </div>;
}
