// @vitest-environment happy-dom
import { FolderTree } from './chat-list-explorers';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { FilesPage } from './files-page';
import { useFilesStore } from '../store/files';
import { filesService } from '../services/artifacts';
const reloadFiles = useFilesStore.getState().reload;
const mocks = vi.hoisted(() => ({ undo: vi.fn(), notify: vi.fn() }));
vi.mock('../services/artifacts', () => ({ filesService: { upload: vi.fn(async()=>{}), mkdir: vi.fn(async()=>{}), remove: vi.fn(), tree: vi.fn(), search: vi.fn() } }));
vi.mock('../lib/trash-undo', () => ({ useTrashUndo: () => mocks.undo }));
vi.mock('./shell-header', () => ({ ShellFooter: () => null }));
vi.mock('../ui/pull-to-refresh', () => ({ PullToRefresh: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('../ui/file-viewer', () => ({ FileViewer: (props: { name: string; onNext?: () => void; onPrevious?: () => void }) => <div data-testid="viewer" data-name={props.name} data-next={String(props.onNext !== undefined)} data-previous={String(props.onPrevious !== undefined)} onClick={() => props.onNext?.()} /> }));
vi.mock('../ui/file-thumbnail', () => ({ FileThumbnail: ({ path }: { path: string }) => <span data-testid="thumb" data-path={path} /> }));
vi.mock('../store/notifications', () => ({ useNotificationsStore: (select: (value: { notify: typeof mocks.notify }) => unknown) => select({ notify: mocks.notify }) }));
function mount() { return render(<MemoryRouter initialEntries={['/files']}><Routes><Route path="/files/*" element={<FilesPage />} /></Routes></MemoryRouter>); }
beforeEach(() => {
  vi.clearAllMocks();
  useFilesStore.setState({ tree: [
    { name: 'a.md', path: 'a.md', kind: 'file', size: 12, mtime: '' },
    { name: 'b.md', path: 'b.md', kind: 'file', size: 12, mtime: '' },
    { name: 'Docs', path: 'Docs', kind: 'dir', size: 0, mtime: '', children: [] },
  ], reload: vi.fn(async () => {}) });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  vi.mocked(filesService.remove).mockImplementation(async path => ({ name: path, originalPath: path, deletedAt: new Date().toISOString(), purgeAt: new Date().toISOString(), kind: 'file' as const, size: 12 }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });
it('Select exposes checkboxes; row taps toggle, select all includes folders and Cancel exits', () => {
  mount(); fireEvent.click(screen.getByTestId('files-select'));
  fireEvent.click(screen.getAllByTestId('file-row')[0]!);
  expect(screen.getByRole('checkbox', { name: 'a.md' })).toHaveProperty('checked', true);
  expect(screen.queryByTestId('viewer')).toBeNull();
  fireEvent.click(screen.getByTestId('folder-row'));
  expect(screen.getByRole('checkbox', { name: 'Docs' })).toHaveProperty('checked', true);
  fireEvent.click(screen.getByTestId('files-select-all'));
  expect(screen.getByText('3 selected')).toBeTruthy();
  fireEvent.click(screen.getByTestId('files-select-cancel'));
  expect(screen.queryByTestId('file-check')).toBeNull();
});
it('touch hold selects its file and suppresses the release click', () => {
  vi.useFakeTimers(); mount(); const row=screen.getAllByTestId('file-row')[0]!;
  fireEvent.pointerDown(row, { pointerType: 'touch', clientX: 20, clientY: 20 });
  act(() => { vi.advanceTimersByTime(500); });
  fireEvent.pointerUp(row); fireEvent.click(row);
  expect(screen.getByRole('checkbox', { name: 'a.md' })).toHaveProperty('checked', true);
  expect(screen.queryByTestId('viewer')).toBeNull();
});
it.each(['move', 'cancel', 'release', 'mouse'])('does not select after %s', kind => {
  vi.useFakeTimers(); mount(); const row=screen.getAllByTestId('file-row')[0]!;
  fireEvent.pointerDown(row, { pointerType: kind==='mouse'?'mouse':'touch', clientX: 20, clientY: 20 });
  if(kind==='move')fireEvent.pointerMove(row, { clientX: 20, clientY: 45 });
  if(kind==='cancel')fireEvent.pointerCancel(row);
  if(kind==='release')fireEvent.pointerUp(row);
  act(() => { vi.advanceTimersByTime(600); });
  expect(screen.queryByTestId('file-check')).toBeNull();
});
it('canceling confirmation does not delete; a partial failure retains only failed selections', async () => {
  mount(); fireEvent.click(screen.getByTestId('files-select'));
  for(const row of screen.getAllByTestId('file-row'))fireEvent.click(row);
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  fireEvent.click(screen.getByTestId('files-delete-selected'));
  expect(filesService.remove).not.toHaveBeenCalled();
  vi.mocked(filesService.remove).mockRejectedValueOnce(new Error('offline'));
  fireEvent.click(screen.getByTestId('files-delete-selected'));
  await waitFor(() => expect(screen.getByTestId('files-delete-selected')).toHaveProperty('disabled', false));
  expect(filesService.remove).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('checkbox', { name: 'a.md' })).toHaveProperty('checked', true);
  expect(screen.getByRole('checkbox', { name: 'b.md' })).toHaveProperty('checked', false);
  expect(mocks.undo).toHaveBeenCalledWith([expect.objectContaining({ originalPath: 'b.md' })]);
  expect(mocks.notify).toHaveBeenCalledWith(expect.stringContaining('1 item could not'));
});
it('prevents double submission while deleting', async () => {
  let finish!: () => void;
  vi.mocked(filesService.remove).mockImplementation(() => new Promise(resolve => { finish=()=>resolve({name:'a.md',originalPath:'a.md',deletedAt:new Date().toISOString(),purgeAt:new Date().toISOString(),kind:'file',size:12}); }));
  mount(); fireEvent.click(screen.getByTestId('files-select')); fireEvent.click(screen.getAllByTestId('file-row')[0]!);
  fireEvent.click(screen.getByTestId('files-delete-selected')); fireEvent.click(screen.getByTestId('files-delete-selected'));
  expect(filesService.remove).toHaveBeenCalledTimes(1);
  await act(async () => { finish(); });
  expect(screen.queryByTestId('files-batch-bar')).toBeNull();
});

it('keeps the last known file list when refresh fails', async () => {
  const previous=useFilesStore.getState().tree;
  vi.mocked(filesService.tree).mockRejectedValueOnce(new Error('offline'));
  await reloadFiles();
  expect(useFilesStore.getState().tree).toBe(previous);
});

it('mouse click selects, the second click does not undo selection, and double click opens', () => {
  mount();const row=screen.getAllByTestId('file-row')[0]!;
  fireEvent.pointerDown(row,{pointerType:'mouse'});fireEvent.click(row,{detail:1});
  expect(screen.getByRole('checkbox',{name:'a.md'})).toHaveProperty('checked',true);
  expect(screen.queryByTestId('viewer')).toBeNull();
  fireEvent.click(row,{detail:2});fireEvent.doubleClick(row);
  expect(screen.getByRole('checkbox',{name:'a.md'})).toHaveProperty('checked',true);
  expect(screen.getByTestId('viewer')).toBeTruthy();
});
it('touch taps open and touch double taps do not invoke desktop double-click behavior', () => {
  mount();const row=screen.getAllByTestId('file-row')[0]!;
  fireEvent.pointerDown(row,{pointerType:'touch'});fireEvent.pointerUp(row);fireEvent.click(row,{detail:1});
  expect(screen.getByTestId('viewer')).toBeTruthy();
  expect(screen.queryByTestId('file-check')).toBeNull();
});
it('Space selects and Enter opens even while selecting', () => {
  mount();const row=screen.getAllByTestId('file-row')[0]!;
  fireEvent.keyDown(row,{key:' '});
  expect(screen.getByRole('checkbox',{name:'a.md'})).toHaveProperty('checked',true);
  fireEvent.keyDown(row,{key:'Enter'});expect(screen.getByTestId('viewer')).toBeTruthy();
});
it('folder double click navigates after a single click selects', () => {
  mount();const row=screen.getByTestId('folder-row');
  fireEvent.pointerDown(row,{pointerType:'mouse'});fireEvent.click(row,{detail:1});
  expect(screen.getByRole('checkbox',{name:'Docs'})).toHaveProperty('checked',true);
  fireEvent.doubleClick(row);
  expect(screen.queryByTestId('file-row')).toBeNull();
});

it('shows Select all beside the toolbar after checking one file and selects the entire folder', () => {
  mount();fireEvent.click(screen.getByTestId('files-select'));
  fireEvent.click(screen.getByRole('checkbox',{name:'a.md'}));
  const top=screen.getByTestId('files-select');
  expect(top.textContent).toBe('Select all items');expect(top).toHaveProperty('disabled',false);
  fireEvent.click(top);
  expect(screen.getByText('3 selected')).toBeTruthy();
  expect(screen.getByRole('checkbox',{name:'b.md'})).toHaveProperty('checked',true);
  expect(screen.getByRole('checkbox',{name:'Docs'})).toHaveProperty('checked',true);
  expect(top).toHaveProperty('disabled',true);
});

 it('top bin deletes selected items instead of navigating to Trash, and respects cancellation', async () => {
  mount();
  expect(screen.getByTestId('files-trash').textContent).toContain('Trash');
  fireEvent.click(screen.getByTestId('files-select'));
  expect(screen.getByTestId('files-trash')).toHaveProperty('disabled', false);
  fireEvent.click(screen.getByRole('checkbox', { name: 'a.md' }));
  fireEvent.click(screen.getByTestId('files-select'));
  expect(screen.queryByTestId('files-trash')).toBeNull();
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  fireEvent.click(screen.getByTestId('files-delete-toolbar'));
  expect(filesService.remove).not.toHaveBeenCalled();
  expect(screen.getByText('3 selected')).toBeTruthy();
  fireEvent.click(screen.getByTestId('files-delete-toolbar'));
  await waitFor(() => expect(filesService.remove).toHaveBeenCalledTimes(3));
  expect(vi.mocked(filesService.remove).mock.calls.map(([path]) => path)).toEqual(['a.md', 'b.md', 'Docs']);
  await waitFor(() => expect(screen.getByTestId('files-trash')).toBeTruthy());
  expect(screen.queryByTestId('files-batch-bar')).toBeNull();
 });

it('uploads a dropped folder under the current folder and preserves empty children', async () => {
  render(<MemoryRouter initialEntries={['/files/Docs']}><Routes><Route path="/files/*" element={<FilesPage />} /></Routes></MemoryRouter>);
  const f=new File(['report'],'report.txt');
  let batch=0;
  const root={name:'Reports',isDirectory:true,createReader:()=>({readEntries:(done:(entries:unknown[])=>void)=>done(batch++===0?[
    {name:'report.txt',isFile:true,file:(done:(file:File)=>void)=>done(f)},
    {name:'empty',isDirectory:true,createReader:()=>({readEntries:(done:(entries:unknown[])=>void)=>done([])})},
  ]:[])})};
  fireEvent.drop(screen.getByTestId('files-view'),{dataTransfer:{files:[],items:[{kind:'file',webkitGetAsEntry:()=>root,getAsFile:()=>null}]}});
  await waitFor(()=>expect(filesService.upload).toHaveBeenCalledWith(f,'Docs/Reports',expect.any(AbortSignal)));
  expect(filesService.mkdir).toHaveBeenCalledWith('Docs/Reports/empty');
});

it('right click preserves a selected group and targets only an unselected item',()=>{
 mount();fireEvent.click(screen.getByTestId('files-select'));for(const check of screen.getAllByTestId('file-check'))fireEvent.click(check);
 fireEvent.contextMenu(screen.getAllByTestId('file-row')[0]!,{clientX:900,clientY:500});expect(screen.getByTestId('context-delete-selected')).toBeTruthy();expect(screen.getByText('2 selected',{selector:'span.px-4'})).toBeTruthy();
 fireEvent.keyDown(document.activeElement!,{key:'Escape'});
 fireEvent.contextMenu(screen.getByTestId('folder-row'),{clientX:900,clientY:500});expect(screen.getByRole('checkbox',{name:'Docs'})).toHaveProperty('checked',true);expect(screen.getByRole('checkbox',{name:'a.md'})).toHaveProperty('checked',false);expect(screen.getByTestId('folder-open')).toBeTruthy();expect(filesService.remove).not.toHaveBeenCalled();
});
it('blank-space menu preserves the search field native menu',()=>{
 mount();const e=new MouseEvent('contextmenu',{bubbles:true,cancelable:true});screen.getByTestId('files-filter').dispatchEvent(e);expect(e.defaultPrevented).toBe(false);
 fireEvent.contextMenu(screen.getByTestId('files-view'),{clientX:800,clientY:500});expect(screen.getByTestId('context-new-folder')).toBeTruthy();expect(screen.getByTestId('context-upload-folder')).toBeTruthy();
});

it('does not select the whole folder through the background menu while searching',()=>{
 mount();fireEvent.change(screen.getByTestId('files-filter'),{target:{value:'one result'}});
 fireEvent.contextMenu(screen.getByTestId('files-view'));expect(screen.queryByTestId('context-select-all')).toBeNull();expect(screen.getByTestId('context-upload')).toBeTruthy();
});

it('folder-tree blank space creates inside the current directory without navigating', async () => {
  vi.spyOn(window, 'prompt').mockReturnValue('Child');
  render(<MemoryRouter initialEntries={['/files/Docs']}><FolderTree /></MemoryRouter>);
  const background = screen.getByTestId('folder-tree');
  expect(fireEvent.contextMenu(background, { clientX: 100, clientY: 600 })).toBe(false);
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Files', 'New folder', 'Refresh']);
  fireEvent.click(screen.getByTestId('context-new-folder'));
  await waitFor(() => expect(filesService.mkdir).toHaveBeenCalledWith('Docs/Child'));
  expect(screen.queryByRole('menu')).toBeNull();
});

it('does not paint a false empty listing on first-load failure and exposes retry', () => {
  useFilesStore.setState({ tree: undefined, error: true, fresh: false });
  mount();
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  expect(screen.queryByTestId('file-row')).toBeNull();
  expect(screen.queryByText('This folder is empty.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(useFilesStore.getState().reload).toHaveBeenCalledTimes(2);
});
it('reconciles metadata without replacing the selected row or resetting its scroll container', () => {
  useFilesStore.setState({ error: false, fresh: true });
  mount();
  const row = screen.getAllByTestId('file-row')[0]!;
  fireEvent.pointerDown(row, { pointerType: 'mouse' }); fireEvent.click(row, { detail: 1 });
  const list = row.parentElement!; list.scrollTop = 75;
  act(() => { useFilesStore.setState({ tree: useFilesStore.getState().tree!.map(node => ({ ...node, size: 20 })) }); });
  expect(screen.getAllByTestId('file-row')[0]).toBe(row);
  expect(screen.getByRole('checkbox', { name: 'a.md' })).toHaveProperty('checked', true);
  expect(list.scrollTop).toBe(75);
});

const PHOTOS = [
  { name: 'a.png', path: 'a.png', kind: 'file' as const, size: 10, mtime: 't1' },
  { name: 'b.jpg', path: 'b.jpg', kind: 'file' as const, size: 20, mtime: 't2' },
  { name: 'notes.md', path: 'notes.md', kind: 'file' as const, size: 5, mtime: 't3' },
  { name: 'Trip', path: 'Trip', kind: 'dir' as const, size: 0, mtime: '', children: [
    { name: 'readme.txt', path: 'Trip/readme.txt', kind: 'file' as const, size: 1, mtime: 't4' },
    { name: 'beach.webp', path: 'Trip/beach.webp', kind: 'file' as const, size: 30, mtime: 't5' },
  ] },
  { name: 'Empty', path: 'Empty', kind: 'dir' as const, size: 0, mtime: '', children: [] },
];

it('starts as a list and remembers the grid on this device', () => {
  localStorage.removeItem('pop-agent.files-view');
  useFilesStore.setState({ tree: PHOTOS });
  const first = mount();
  expect(screen.queryByTestId('file-tile')).toBeNull();
  fireEvent.click(screen.getByTestId('files-view-toggle'));
  expect(screen.getAllByTestId('file-tile')).toHaveLength(3);
  expect(localStorage.getItem('pop-agent.files-view')).toBe('grid');
  first.unmount();
  mount();
  expect(screen.getAllByTestId('file-tile')).toHaveLength(3);
  fireEvent.click(screen.getByTestId('files-view-toggle'));
  expect(screen.queryByTestId('file-tile')).toBeNull();
  expect(localStorage.getItem('pop-agent.files-view')).toBe('list');
});

it('shows thumbnails for images only, and a folder wears its first picture', () => {
  localStorage.setItem('pop-agent.files-view', 'grid');
  useFilesStore.setState({ tree: PHOTOS });
  mount();
  const thumbs = screen.getAllByTestId('thumb').map((thumb) => thumb.getAttribute('data-path'));
  // Two image files and the cover of Trip; the Markdown file and the empty folder keep their icons.
  expect(thumbs.sort()).toEqual(['Trip/beach.webp', 'a.png', 'b.jpg']);
  expect(screen.getAllByTestId('folder-cover')).toHaveLength(2);
  localStorage.removeItem('pop-agent.files-view');
});

it('keeps selection working in the grid, from the name and from the picture', () => {
  localStorage.setItem('pop-agent.files-view', 'grid');
  useFilesStore.setState({ tree: PHOTOS });
  mount(); fireEvent.click(screen.getByTestId('files-select'));
  fireEvent.click(screen.getAllByTestId('file-row')[0]!);
  fireEvent.click(screen.getAllByTestId('file-tile')[1]!);
  expect(screen.getByRole('checkbox', { name: 'a.png' })).toHaveProperty('checked', true);
  expect(screen.getByRole('checkbox', { name: 'b.jpg' })).toHaveProperty('checked', true);
  expect(screen.queryByTestId('viewer')).toBeNull();
  localStorage.removeItem('pop-agent.files-view');
});

it('opens an image with the way to the next one in its folder, and none before the first', () => {
  useFilesStore.setState({ tree: PHOTOS });
  mount();
  fireEvent.doubleClick(screen.getAllByTestId('file-row')[0]!);
  const viewer = screen.getByTestId('viewer');
  expect([viewer.getAttribute('data-name'), viewer.getAttribute('data-previous'), viewer.getAttribute('data-next')]).toEqual(['a.png', 'false', 'true']);
  fireEvent.click(viewer);
  const second = screen.getByTestId('viewer');
  // b.jpg is the last image: the Markdown file after it is not part of the walk.
  expect([second.getAttribute('data-name'), second.getAttribute('data-previous'), second.getAttribute('data-next')]).toEqual(['b.jpg', 'true', 'false']);
});

