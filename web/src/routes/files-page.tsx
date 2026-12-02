import { promptNewFolder } from '../lib/new-folder';
import { menuAnchor, menuKeyboard, nativeContext, type MenuAnchor } from '../lib/context-menu';
import { useEffect, useRef, useState, type PointerEvent, type MouseEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { FileNodeDTO, GarbageEntryDTO } from '@pop-agent/shared';
import { t } from '../i18n';
import { saveFromLink } from '../lib/download';
import { useDismiss } from '../lib/dismiss';
import { MD_BREAKPOINT, useMediaQuery } from '../lib/media';
import { relativeTime } from '../lib/time';
import { collectDroppedFiles, type DroppedFiles } from '../lib/file-drop';
import { uploadFileBatch, type UploadFailure } from '../lib/file-upload';
import { useTrashUndo } from '../lib/trash-undo';
import { ApiError } from '../services/api';
import { filesService } from '../services/artifacts';
import {
  baseName,
  childrenOf,
  findNode,
  flattenDirs,
  joinPath,
  parentDir,
  useFilesStore,
} from '../store/files';
import { useNotificationsStore } from '../store/notifications';
import { Button, Checkbox, FileInput, MenuItem, SearchField, Select, Pressable, ContextMenu } from '../ui/controls';
import { Breadcrumb } from '../ui/breadcrumb';
import { PullToRefresh } from '../ui/pull-to-refresh';
import { FileViewer } from '../ui/file-viewer';
import { FileThumbnail } from '../ui/file-thumbnail';
import { isThumbnailImage } from '../lib/image-files';
import { SidebarNav } from './sidebar-nav';
import { ShellFooter } from './shell-header';

/**
 * The content pane of Files: the folders and files of ONE folder, listed at the
 * same indent, with a breadcrumb saying where that is (Vinicius, 03/08). You go
 * down by opening a folder and back up through the breadcrumb; the expandable
 * tree lives in the sidebar, where it does not compete with this list. The
 * folder's path is the rest of the URL after /files/ -- the path IS the
 * identifier now, there are no ids. Search asks the server for name matches
 * and returns folders as well as files, from anywhere in the tree, each shown
 * with its full path. On a phone the search box sits on its own full-width
 * line so the buttons do not crush it.
 */
const VIEW_KEY = 'pop-agent.files-view';

/** List or grid, remembered on this device like the theme. */
function storedGrid(): boolean {
  try {
    return localStorage.getItem(VIEW_KEY) === 'grid';
  } catch {
    return false;
  }
}

function parentOf(path: string): string {
  const cut = path.lastIndexOf('/');
  return cut === -1 ? '' : path.slice(0, cut);
}

export function FilesPage() {
  const currentPath = (useParams()['*'] ?? '').replace(/\/+$/, '');
  const navigate = useNavigate();
  const pathRef = useRef(currentPath);
  pathRef.current = currentPath;
  const tree = useFilesStore((state) => state.tree);
  const fresh = useFilesStore((state) => state.fresh);
  const error = useFilesStore((state) => state.error);
  const reload = useFilesStore((state) => state.reload);
  const notify = useNotificationsStore((state) => state.notify);
  const announceTrash = useTrashUndo();

  const [filter, setFilter] = useState('');
  const [searchHits, setSearchHits] = useState<
    { path: string; kind: 'file' | 'dir' }[] | undefined
  >(undefined);
  const [menuFor, setMenuFor] = useState<string | undefined>(undefined);
  const [backgroundMenu, setBackgroundMenu] = useState(false);
  const [anchor, setAnchor] = useState<MenuAnchor>();
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const hold = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | undefined>(undefined);
  const pointerKind = useRef('mouse');
  const heldClick = useRef<{ path: string; until: number } | undefined>(undefined);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Folders are ticked in their own set rather than sharing the file one: the
  // two obey different rules downstream (Move to… steps aside while a folder
  // is ticked, and deleting one takes its whole subtree), and a bare path
  // alone would not say which kind it is.
  const [selectedFolders, setSelectedFolders] = useState<Set<string>>(new Set());
  const [uploading, setUploading] = useState<{ done: number; total: number } | undefined>(undefined);
  const [uploadFailures, setUploadFailures] = useState<UploadFailure[]>([]);
  const [dragging, setDragging] = useState(false);
  const [viewing, setViewing] = useState<{ path: string; name: string }>();
  const [grid, setGrid] = useState(storedGrid);
  function toggleGrid(): void {
    const next = !grid;
    setGrid(next);
    try {
      localStorage.setItem(VIEW_KEY, next ? 'grid' : 'list');
    } catch {
      // Without storage the choice lasts for this visit.
    }
  }
  const picker = useRef<HTMLInputElement>(null);
  const folderPicker = useRef<HTMLInputElement>(null);
  const uploadController = useRef<AbortController | undefined>(undefined);

  useDismiss(menuFor !== undefined, () => setMenuFor(undefined));

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => () => uploadController.current?.abort(), []);

  useEffect(() => {
    setSelected(new Set());
    setSelectedFolders(new Set());
    setSelecting(false);
    setFilter('');
    setMenuFor(undefined);setBackgroundMenu(false);
  }, [currentPath]);

  function cancelHold(): void {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = undefined;
  }
  useEffect(() => {
    cancelHold();
    heldClick.current = undefined;
    return cancelHold;
  }, [currentPath, filter]);

  function selectionGesture(path: string, folder = false) {
    return {
      onPointerDown: (event: PointerEvent<HTMLLIElement>) => {
        cancelHold();
        pointerKind.current = event.pointerType || 'mouse';
        if (deletingRef.current || selecting || !['touch', 'pen'].includes(event.pointerType)
          || (event.target as HTMLElement).closest('input, [data-testid="file-menu"], [data-testid="folder-row-menu"]')) return;
        const { clientX: x, clientY: y } = event;
        hold.current = { x, y, timer: setTimeout(() => {
          hold.current = undefined;
          heldClick.current = { path, until: Date.now() + 1500 };
          setMenuFor(undefined);
          startSelection(folder ? undefined : path, folder ? path : undefined);
        }, 500) };
      },
      onPointerMove: (event: PointerEvent<HTMLLIElement>) => {
        if (hold.current && Math.hypot(event.clientX - hold.current.x, event.clientY - hold.current.y) > 10) cancelHold();
      },
      onPointerUp: cancelHold,
      onPointerCancel: cancelHold,
      onPointerLeave: cancelHold,
      onKeyDown: menuKeyboard,
      onContextMenu: (event: MouseEvent<HTMLLIElement>) => {
        if (nativeContext(event.target, false)) return;
        if (hold.current || (heldClick.current?.path === path && heldClick.current.until > Date.now())) { event.preventDefault(); return; }
        if (pointerKind.current !== 'mouse' && (event.clientX !== 0 || event.clientY !== 0)) return;
        event.preventDefault(); event.stopPropagation();
        if (deletingRef.current) return;
        const alreadySelected = folder ? selectedFolders.has(path) : selected.has(path);
        if (selecting && !alreadySelected) {
          setSelected(new Set(folder ? [] : [path])); setSelectedFolders(new Set(folder ? [path] : []));
        }
        setBackgroundMenu(false); setAnchor(menuAnchor(event)); setMenuFor(path);
      },
      onClickCapture: (event: MouseEvent<HTMLLIElement>) => {
        if (deletingRef.current || (heldClick.current?.path === path && heldClick.current.until > Date.now())) {
          event.preventDefault(); event.stopPropagation(); heldClick.current = undefined;
        }
      },
      onClick: (event: MouseEvent<HTMLLIElement>) => {
        if (!(event.target as HTMLElement).closest('button,input')) activateRow(event, path, folder);
      },
      onDoubleClick: (event: MouseEvent<HTMLLIElement>) => {
        if (pointerKind.current !== 'mouse' || deletingRef.current
          || (event.target as HTMLElement).closest('input, [data-testid="file-menu"], [data-testid="folder-row-menu"], [role="menu"]')) return;
        event.preventDefault(); openItem(path, folder);
      },
    };
  }

  /**
   * Previous and next walk the images of the folder the open image is in --
   * its real folder, which is not the one on screen when it was opened from a
   * search.
   */
  function viewerNavigation(): { onPrevious?: () => void; onNext?: () => void } {
    if (viewing === undefined || !isThumbnailImage(viewing.name)) return {};
    const images = childrenOf(tree ?? [], parentOf(viewing.path)).filter((node) => node.kind === 'file' && isThumbnailImage(node.name));
    const at = images.findIndex((node) => node.path === viewing.path);
    if (at === -1 || images.length < 2) return {};
    const go = (node: FileNodeDTO | undefined) => node === undefined ? undefined : () => setViewing({ path: node.path, name: node.name });
    const previous = go(images[at - 1]);
    const next = go(images[at + 1]);
    return { ...(previous === undefined ? {} : { onPrevious: previous }), ...(next === undefined ? {} : { onNext: next }) };
  }

  function openItem(path: string, folder: boolean): void {
    if (deletingRef.current) return;
    if (folder) void navigate(`/files/${path}`);
    else setViewing({ path, name: baseName(path) });
  }

  function activateRow(event: MouseEvent<HTMLElement>, path: string, folder: boolean): void {
    if (deletingRef.current) return;
    const mouse = event.detail > 0 && pointerKind.current === 'mouse';
    // The second click belongs to dblclick; it must not undo the first selection.
    if (mouse && event.detail > 1) return;
    if (selecting) {
      if (folder) toggleFolderSelected(path); else toggleSelected(path);
    } else if (mouse) startSelection(folder ? undefined : path, folder ? path : undefined);
    else openItem(path, folder);
  }

  function rowKey(event: ReactKeyboardEvent<HTMLElement>, path: string, folder: boolean): void {
    if (event.key === 'Enter') { event.preventDefault(); openItem(path, folder); }
    else if (event.key === ' ') {
      event.preventDefault();
      if (selecting) { if (folder) toggleFolderSelected(path); else toggleSelected(path); }
      else startSelection(folder ? undefined : path, folder ? path : undefined);
    }
  }

  const searching = filter.trim().length > 0;

  // Search asks the server for name matches (folders + files, whole tree).
  // Debounced so a fast typist does not fire a request per keystroke.
  useEffect(() => {
    const query = filter.trim();
    if (query.length === 0) {
      setSearchHits(undefined);
      return;
    }
    let live = true;
    const handle = setTimeout(() => {
      void filesService
        .search(query)
        .then((response) => {
          if (live) setSearchHits(response.hits);
        })
        .catch(() => {
          if (live) setSearchHits([]);
        });
    }, 150);
    return () => {
      live = false;
      clearTimeout(handle);
    };
  }, [filter]);

  const openFolder: FileNodeDTO | undefined =
    currentPath === '' ? undefined : findNode(tree ?? [], currentPath);

  // A dead link (deleted folder, or a file's path) falls back to the root once
  // the tree arrived.
  useEffect(() => {
    if (fresh && currentPath !== '' && tree !== undefined && openFolder?.kind !== 'dir') {
      void navigate('/files', { replace: true });
    }
  }, [currentPath, openFolder, tree, navigate, fresh]);

  const listing = childrenOf(tree ?? [], currentPath);
  const rootFolders = listing.filter((node) => node.kind === 'dir');
  const visibleFiles = listing.filter((node) => node.kind === 'file');

  function fileCount(node: FileNodeDTO): number {
    return (node.children ?? []).filter((child) => child.kind === 'file').length;
  }

  /**
   * Every file the server would trash along with this folder -- its own plus
   * each descendant's. A confirm that counted only the direct children would
   * understate the reach exactly where it matters most.
   */
  function subtreeFileCount(node: FileNodeDTO): number {
    return (node.children ?? []).reduce(
      (total, child) => total + (child.kind === 'file' ? 1 : subtreeFileCount(child)),
      0,
    );
  }

  // The breadcrumb's steps, root first: Files, then every segment of the open
  // folder's path, each crumb carrying the cumulative path as its id.
  function trail(): { id: string; name: string }[] {
    const crumbs = [{ id: '', name: t('files.rootCrumb') }];
    let walked = '';
    if (currentPath !== '') {
      for (const segment of currentPath.split('/')) {
        walked = joinPath(walked, segment);
        crumbs.push({ id: walked, name: segment });
      }
    }
    return crumbs;
  }

  function openCrumb(id: string): void {
    void navigate(id === '' ? '/files' : `/files/${id}`);
  }

  /**
   * A move that may be refused: something at the target's path already exists.
   * The refusal gets its own words -- everything else stays a thrown error.
   */
  async function movePath(from: string, to: string): Promise<void> {
    try {
      await filesService.move(from, to);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'name_taken') {
        notify(t('files.nameTaken', { name: baseName(to) }));
        return;
      }
      throw error;
    }
  }

  async function runUpload(
    entries: Array<{ file: File; destination: string }>,
    preservedFailures: UploadFailure[] = [],
    dropped?: DataTransfer,
  ): Promise<void> {
    if ((entries.length === 0 && !dropped) || uploadController.current !== undefined) return;
    const controller = new AbortController();
    uploadController.current = controller;
    setUploadFailures(preservedFailures);
    setUploading({ done: 0, total: entries.length });
    const destinationRoot = currentPath;
    let failed: UploadFailure[] = [];
    let cancelled = false;
    try {
      if (dropped) {
        const plan: DroppedFiles = await collectDroppedFiles(dropped, controller.signal);
        entries = plan.files.map(({ file, directory }) => ({ file, destination: joinPath(destinationRoot, directory) }));
        for (const directory of plan.emptyDirectories) {
          controller.signal.throwIfAborted();
          try { await filesService.mkdir(joinPath(destinationRoot, directory)); }
          catch { notify(t('files.folderUploadFailed', { name: directory })); }
        }
      }
      const destinations = new Map(entries.map((entry) => [entry.file, entry.destination]));
      const result = await uploadFileBatch(
        entries.map((entry) => entry.file),
        (file) => destinations.get(file) ?? '',
        filesService.upload,
        (done, total) => setUploading({ done, total }),
        controller.signal,
      );
      failed = result.failures;
      cancelled = result.cancelled;
    } catch {
      cancelled = controller.signal.aborted;
      if (!cancelled) notify(t('files.dropReadFailed'));
    } finally {
      if (uploadController.current === controller) uploadController.current = undefined;
      setUploading(undefined);
      try {
        await reload();
      } catch {
        // Keep the failed subset/retry controls usable; the normal foreground
        // refresh path will reconcile the tree when the server returns.
      }
    }
    const allFailures = [...preservedFailures, ...failed];
    setUploadFailures(allFailures);
    if (!cancelled) announceUploadFailures(failed, notify);
  }

  async function upload(list: FileList | File[] | null): Promise<void> {
    const files = list === null ? [] : Array.from(list);
    await runUpload(files.map((file) => ({ file, destination: currentPath })));
  }

  /**
   * A directory upload arrives as a flat list where each file remembers the
   * path it came from ("Reports/Q3/summary.pdf"), so each file is posted with
   * that path as its `dir` -- no folder pre-creation, because the server
   * mkdir -p's every missing parent on write. Flattening everything into the
   * current folder would lose the shape the user picked.
   */
  async function uploadFolder(list: FileList | null): Promise<void> {
    const files = list === null ? [] : Array.from(list);
    await runUpload(files.map((file) => ({
      file,
      destination: joinPath(currentPath, parentDir(file.webkitRelativePath)),
    })));
  }

  async function retryFailedUploads(): Promise<void> {
    const retryable = uploadFailures.filter((failure) => failure.reason === 'failed');
    const tooLarge = uploadFailures.filter((failure) => failure.reason === 'too-large');
    await runUpload(
      retryable.map((failure) => ({ file: failure.file, destination: failure.destination })),
      tooLarge,
    );
  }

  async function download(path: string): Promise<void> {
    saveFromLink(await filesService.link(path));
  }

  /** Opens the file inside the PWA, including on iOS where popup tabs are blocked. */
  function openFile(file: FileNodeDTO): void {
    setViewing({ path: file.path, name: file.name });
  }

  async function renameFile(file: FileNodeDTO): Promise<void> {
    const name = window.prompt(t('files.renamePrompt'), file.name);
    if (name === null || name.trim().length === 0 || name === file.name) return;
    await movePath(file.path, joinPath(parentDir(file.path), name.trim()));
    await reload();
  }

  async function deleteFile(file: FileNodeDTO): Promise<void> {
    const removed = await filesService.remove(file.path);
    await reload();
    announceTrash([removed]);
  }

  // A folder created here lands under the folder you are in (a subfolder), or at
  // the root when you are at the root.
  async function newFolder(): Promise<void> {
    await promptNewFolder(currentPath);
  }

  async function renameFolder(folder: FileNodeDTO): Promise<void> {
    const name = window.prompt(t('files.renamePrompt'), folder.name);
    if (name === null || name.trim().length === 0 || name === folder.name) return;
    await movePath(folder.path, joinPath(parentDir(folder.path), name.trim()));
    await reload();
  }

  /**
   * Deleting a folder takes its whole subtree, so this one asks first. YOLO
   * (31/07) is about the AGENT not stopping to ask permission in the middle of
   * a task; it was never about the person's own thumb. A ⋯ menu on a phone
   * puts Delete folder a few millimetres from Rename (Vinicius, 03/08) -- the
   * trash keeps it reversible for thirty days, but the confirm still names
   * the reach.
   */
  async function deleteFolder(folder: FileNodeDTO): Promise<void> {
    const confirmed = window.confirm(
      t('files.deleteFolderConfirm', { name: folder.name, count: subtreeFileCount(folder) }),
    );
    if (!confirmed) return;
    const removed = await filesService.remove(folder.path);
    await reload();
    announceTrash([removed]);
    if (folder.path === currentPath) void navigate('/files');
  }

  function toggleSelected(path: string): void {
    if (!deletingRef.current) setSelected((current) => toggled(current, path));
  }

  function toggleFolderSelected(path: string): void {
    if (!deletingRef.current) setSelectedFolders((current) => toggled(current, path));
  }

  /**
   * Toolbar selection starts empty; a row menu or touch hold also ticks the
   * item that started it. Already selecting, it adds to what is there rather than
   * throwing it away -- the menu is still reachable mid-selection, and losing
   * the previous ticks would be the surprise.
   */
  function startSelection(filePath?: string, folderPath?: string): void {
    if (deletingRef.current) return;
    setSelecting(true);
    if (filePath !== undefined) setSelected((current) => toggled(current, filePath, true));
    if (folderPath !== undefined) {
      setSelectedFolders((current) => toggled(current, folderPath, true));
    }
  }

  function clearSelection(): void {
    if (deletingRef.current) return;
    setSelecting(false);
    setSelected(new Set());
    setSelectedFolders(new Set());
  }

  // Files first, then folders: a folder takes its whole subtree with it, and
  // deleting a file whose folder is already gone would be a 404 either way.
  async function deleteSelected(): Promise<void> {
    if (deletingRef.current || selected.size + selectedFolders.size === 0) return;
    const message = selectedFolders.size === 0
      ? t('files.deleteSelectedConfirm', { count: selected.size })
      : t('files.deleteSelectedMixedConfirm', { files: selected.size, folders: selectedFolders.size });
    if (!window.confirm(message)) return;
    deletingRef.current = true;
    setDeleting(true);
    const originPath = currentPath;
    const removed: GarbageEntryDTO[] = [];
    const failedFiles = new Set<string>();
    const failedFolders = new Set<string>();
    try {
      for (const [paths, failures] of [[selected, failedFiles], [selectedFolders, failedFolders]] as const) {
        for (const path of paths) {
          try { removed.push(await filesService.remove(path)); }
          catch { failures.add(path); }
        }
      }
      if (pathRef.current === originPath) {
        setSelected(failedFiles);
        setSelectedFolders(failedFolders);
        setSelecting(failedFiles.size + failedFolders.size > 0);
      }
      if (removed.length > 0) announceTrash(removed);
      if (failedFiles.size + failedFolders.size > 0) notify(t('files.deleteFailed', { count: failedFiles.size + failedFolders.size }));
      try { await reload(); } catch { notify(t('files.refreshFailed')); }
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  }

  // Files only: Move to… is hidden while a folder is ticked, so the batch bar
  // never offers something it would have to refuse half of.
  async function moveSelected(targetDir: string): Promise<void> {
    for (const path of selected) await movePath(path, joinPath(targetDir, baseName(path)));
    clearSelection();
    await reload();
  }

  const folderHits = (searchHits ?? []).filter((hit) => hit.kind === 'dir');
  const fileHits = (searchHits ?? []).filter((hit) => hit.kind === 'file');

  const selectedCount = selected.size + selectedFolders.size;
  const allSelected =
    visibleFiles.length + rootFolders.length > 0 &&
    visibleFiles.every((file) => selected.has(file.path)) &&
    rootFolders.every((folder) => selectedFolders.has(folder.path));

  // Seven steps on a wide screen, four on a phone (Vinicius, 03/08). Past the
  // limit the ones in front collapse into a … that lists them in order, Files
  // first, and the … takes the first slot -- so the line never grows either
  // way. The phone number is the smaller one because names truncate there
  // long before they do on a desktop.
  const CRUMB_LIMIT = useMediaQuery(MD_BREAKPOINT) ? 7 : 4;

  // The grid is a view of a folder; search results stay a list, where the
  // path under each name is what tells two matches apart.
  const tiles = grid && !searching;
  const tileList = 'grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-1 px-2 pb-2';
  function coverOf(folder: FileNodeDTO): FileNodeDTO | undefined {
    return folder.children?.find((child) => child.kind === 'file' && isThumbnailImage(child.name));
  }

  // A folder row of the open folder's list. No indent and no expander: this
  // pane shows one level, the same way it shows its files, and the sidebar is
  // where a folder opens in place (Vinicius, 03/08).
  function renderFolder(folder: FileNodeDTO) {
    return (
      <li key={folder.path} className="relative select-none" {...selectionGesture(folder.path, true)}>
        <div className={tiles ? 'relative flex flex-col gap-1 rounded-[var(--radius-control)] p-2 hover:bg-[var(--hover-overlay)]' : 'flex items-center gap-2 px-4 py-2.5 hover:bg-[var(--hover-overlay)]'}>
          {selecting ? (
            // Same as a file row: the folder's name is the only label the
            // checkbox can carry.
            <Checkbox
              data-testid="folder-check"
              aria-label={folder.name}
              disabled={deleting}
              checked={selectedFolders.has(folder.path)}
              onChange={() => toggleFolderSelected(folder.path)}
              className={tiles ? 'absolute top-3 left-3 z-[1]' : ''}
            />
          ) : tiles ? null : <span aria-hidden="true" className="h-4 w-4 shrink-0" />}
          <Pressable
            type="button"
            data-testid="folder-row"
            onClick={(event) => activateRow(event, folder.path, true)}
            onKeyDown={(event) => rowKey(event, folder.path, true)}
            className={tiles ? 'flex min-w-0 flex-col gap-1.5 text-left' : 'flex min-w-0 flex-1 items-center gap-2 text-left'}
          >
            {tiles ? (
              // The folder wears one of its own pictures, so a folder of
              // attachments is recognisable without being opened.
              <span data-testid="folder-cover" className="block aspect-square w-full overflow-hidden rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--panel-bg)]">
                {coverOf(folder) === undefined
                  ? <span className="flex h-full w-full items-center justify-center text-[var(--muted)]"><FolderIcon /></span>
                  : <FileThumbnail path={coverOf(folder)!.path} version={`${coverOf(folder)!.mtime}:${String(coverOf(folder)!.size)}`} fallback={<FolderIcon />} />}
              </span>
            ) : <FolderIcon />}
            <span className="truncate text-sm font-medium">{folder.name}</span>
            <span className={tiles ? 'text-xs text-[var(--muted)]' : 'ml-auto shrink-0 text-xs text-[var(--muted)]'}>
              {t('files.count', { count: fileCount(folder) })}
            </span>
          </Pressable>
          <Pressable
            type="button"
            data-testid="folder-row-menu"
            aria-label={t('files.folderMenu')}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {setAnchor(menuAnchor(event));setMenuFor((v) => (v === folder.path ? undefined : folder.path));}}
            className={tiles ? 'absolute top-3 right-3 z-[1] rounded bg-[var(--panel-bg)] px-2 text-[var(--muted)] hover:bg-[var(--panel-hover)]' : 'shrink-0 rounded px-2 text-[var(--muted)] hover:bg-[var(--hover-overlay)]'}
          >
            ⋯
          </Pressable>
        </div>
        {menuFor === folder.path ? (
          <ContextMenu anchor={anchor} onClose={() => setMenuFor(undefined)}
            onPointerDown={(event) => { event.stopPropagation(); setAnchor(undefined); }}
            className="absolute top-9 right-2 z-10"
          >
            {selecting && selectedFolders.has(folder.path) && selectedCount > 1 ? batchMenu() : <>
            <MenuItem testId="folder-open" label={t('files.openFile')} onClick={()=>{setMenuFor(undefined);openItem(folder.path,true);}} />
            <MenuItem
              testId="folder-select"
              label={t('files.selectFolder')}
              onClick={() => {
                setMenuFor(undefined);
                startSelection(undefined, folder.path);
              }}
            />
            <MenuItem
              testId="folder-rename"
              label={t('files.renameFolder')}
              onClick={() => {
                setMenuFor(undefined);
                void renameFolder(folder);
              }}
            />
            <MenuItem
              testId="folder-delete"
              label={t('files.deleteFolder')}
              danger
              onClick={() => {
                setMenuFor(undefined);
                void deleteFolder(folder);
              }}
            />
            </>}
          </ContextMenu>
        ) : null}
      </li>
    );
  }

  // A file row's menu, shared between the folder listing and the search
  // results: the actions are the same wherever the file was found.
  function batchMenu() {
    return <>
      <span className="px-4 py-1 text-xs text-[var(--muted)]">{t('files.selected', {count:selectedCount})}</span>
      {selectedFolders.size === 0 ? flattenDirs(tree ?? []).filter(folder => folder.path !== currentPath).map(folder => <MenuItem key={folder.path} testId="context-move" label={`${t('files.moveTo')} ${folder.path}`} onClick={()=>{setMenuFor(undefined);void moveSelected(folder.path);}} />) : null}
      {selectedFolders.size === 0 && currentPath !== '' ? <MenuItem testId="context-move-root" label={`${t('files.moveTo')} ${t('files.rootCrumb')}`} onClick={()=>{setMenuFor(undefined);void moveSelected('');}} /> : null}
      <MenuItem testId="context-clear" label={t('files.clearSelection')} onClick={()=>{setMenuFor(undefined);clearSelection();}} />
      <MenuItem testId="context-delete-selected" danger label={t('shell.delete')} onClick={()=>{setMenuFor(undefined);void deleteSelected();}} />
    </>;
  }

  function renderFileMenu(file: FileNodeDTO, inSearch: boolean) {
    return (
      <ContextMenu anchor={anchor} onClose={() => setMenuFor(undefined)}
        onPointerDown={(event) => event.stopPropagation()}
        className="absolute top-9 right-2 z-10"
      >
        {selecting && selected.has(file.path) && selectedCount > 1 ? batchMenu() : <>
        <MenuItem
          testId="file-open"
          label={t('files.openFile')}
          onClick={() => {
            setMenuFor(undefined);
            openFile(file);
          }}
        />
        {/* No "Select file" in search: selection is a property of a folder's
            listing, and the batch bar is hidden while a search is on screen.
            An entry that did nothing would be worse than its absence. */}
        {inSearch ? null : (
          <MenuItem
            testId="file-select"
            label={t('files.selectFile')}
            onClick={() => {
              setMenuFor(undefined);
              startSelection(file.path);
            }}
          />
        )}
        <MenuItem
          testId="file-download"
          label={t('files.download')}
          onClick={() => {
            setMenuFor(undefined);
            void download(file.path);
          }}
        />
        <MenuItem
          testId="file-rename"
          label={t('shell.rename')}
          onClick={() => {
            setMenuFor(undefined);
            void renameFile(file);
          }}
        />
        <MenuItem
          testId="file-delete"
          label={t('shell.delete')}
          danger
          onClick={() => {
            setMenuFor(undefined);
            void deleteFile(file);
          }}
        />
      </>}
      </ContextMenu>
    );
  }

  return (
    <div
      className={`relative flex h-full min-h-0 flex-1 flex-col ${dragging ? 'outline-2 outline-dashed outline-[var(--accent)] -outline-offset-2' : ''}`}
      data-testid="files-view"
      onKeyDown={menuKeyboard}
      onContextMenu={event=>{
        if (nativeContext(event.target) || (event.target as Element).closest('[data-testid="artifact-row"], [data-testid="folder-row"], button')) return;
        event.preventDefault(); event.stopPropagation();
        if(deletingRef.current) return;
        setMenuFor(undefined);setAnchor(menuAnchor(event));setBackgroundMenu(true);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        void runUpload([], [], event.dataTransfer);
      }}
    >
      {/* The phone's copy of the nav. No rule under it: the sidebar's copy has
          none either, and the line only ever showed up on this one screen. */}
      <div className="md:hidden">
        <SidebarNav />
      </div>

      <div className="flex flex-col gap-2 p-3 pb-2">
        {/* Match the title to the controls' text, not to their outside border:
            the small buttons have 0.75rem horizontal padding plus a 1px border. */}
        <div className="pl-[calc(0.75rem+1px)]">
          <Breadcrumb crumbs={trail()} limit={CRUMB_LIMIT} onOpen={openCrumb} />
        </div>

        {/* On a phone the buttons alone fill the line, so the search box was
            being squeezed into a sliver. It wraps onto its own full-width line
            below them instead; from `sm` up there is room to share one row. */}
        <div className="flex flex-wrap items-center gap-2">
          <FileInput
            inputRef={picker}
            multiple
            hidden
            data-testid="files-upload-input"
            onChange={(event) => {
              void upload(event.target.files);
              event.target.value = '';
            }}
          />
          {/* React has no prop for a directory picker, but the attribute is
              what makes the browser offer one; where it is not supported the
              input simply stays a file picker. */}
          <FileInput
            inputRef={folderPicker}
            multiple
            hidden
            data-testid="files-upload-folder-input"
            {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
            onChange={(event) => {
              void uploadFolder(event.target.files);
              event.target.value = '';
            }}
          />
          {/* Ghost like the ones beside it: three ways of putting something
              into this folder, none of them more the point than the others,
              so a raised Upload file only looked like a different kind of
              control (Vinicius, 03/08). */}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="files-upload"
            disabled={uploading !== undefined}
            onClick={() => picker.current?.click()}
          >
            {t('files.uploadFile')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="files-upload-folder"
            disabled={uploading !== undefined}
            onClick={() => folderPicker.current?.click()}
          >
            {t('files.uploadFolder')}
          </Button>
          <Button type="button" variant="ghost" size="sm" data-testid="files-new-folder" onClick={() => void newFolder()}>
            {t('files.newFolder')}
          </Button>
          {/* Keep this slot stable, but make selection an action on the
              selected items rather than navigation away from them. */}
          <Button
            type="button"
            variant={selectedCount > 0 ? 'danger' : 'ghost'}
            size="sm"
            className="w-28 shrink-0"
            data-testid={selectedCount > 0 ? 'files-delete-toolbar' : 'files-trash'}
            disabled={deleting}
            onClick={() => {
              if (selectedCount > 0) void deleteSelected();
              else void navigate('/files/trash');
            }}
          >
            <TrashIcon />
            {t(selectedCount > 0 ? 'shell.delete' : 'trash.title')}
          </Button>
          {!searching ? (
            <Button type="button" variant="ghost" size="sm" className="shrink-0" data-testid="files-view-toggle" aria-pressed={grid} onClick={toggleGrid}>
              {t(grid ? 'files.viewList' : 'files.viewGrid')}
            </Button>
          ) : null}
          {!searching ? <div className="w-40 shrink-0">
            <Button type="button" variant="ghost" size="sm" className="w-full" data-testid="files-select" disabled={deleting || listing.length === 0 || (selecting && allSelected)} onClick={() => {
              if (!selecting) startSelection();
              else {
                setSelected(new Set(visibleFiles.map(file => file.path)));
                setSelectedFolders(new Set(rootFolders.map(folder => folder.path)));
              }
            }}>{t(selecting ? 'files.selectAll' : 'files.select')}</Button>
          </div> : null}
          <Pressable type="button" aria-label={t('context.actions')} data-testid="files-background-menu" className="rounded px-2 py-1 text-[var(--muted)]" onClick={event=>{setMenuFor(undefined);setAnchor(menuAnchor(event));setBackgroundMenu(true);}}>⋯</Pressable>
          <SearchField
            disabled={deleting}
            id="files-filter"
            data-testid="files-filter"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder={t('shell.filterFiles')}
            aria-label={t('shell.filterFiles')}
            className="w-full min-w-0 sm:w-auto sm:flex-1"
          />
        </div>
      </div>

      {uploading !== undefined ? (
        <div className="flex items-center gap-2 px-4 pb-2">
          <p className="text-xs text-[var(--accent)]" data-testid="files-uploading" role="status">
            {uploading.total === 0 ? t('files.preparingUpload') : t('files.uploading', {
              done: Math.min(uploading.done + 1, uploading.total),
              total: uploading.total,
            })}
          </p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="files-upload-cancel"
            onClick={() => uploadController.current?.abort()}
          >
            {t('files.uploadCancelRemaining')}
          </Button>
        </div>
      ) : uploadFailures.some((failure) => failure.reason === 'failed') ? (
        <div className="px-3 pb-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="files-upload-retry"
            onClick={() => void retryFailedUploads()}
          >
            {t('files.uploadRetryFailed')}
          </Button>
        </div>
      ) : null}

      {/* While selecting, the bar is always there: Select all is the point of
          turning selection on for a whole folder, and Cancel is the way out
          without changing folders. Move and
          Delete only join once something is actually ticked. */}
      {!searching && selecting ? (
        <div className="absolute inset-x-0 bottom-16 z-20 flex flex-wrap items-center gap-2 border-y border-[var(--border)] bg-[var(--panel-bg)] p-3 md:bottom-0" data-testid="files-batch-bar">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="files-select-all"
            disabled={deleting}
            onClick={() => {
              setSelected(allSelected ? new Set() : new Set(visibleFiles.map((file) => file.path)));
              setSelectedFolders(
                allSelected ? new Set() : new Set(rootFolders.map((folder) => folder.path)),
              );
            }}
          >
            {allSelected ? t('files.clearSelection') : t('files.selectAll')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="files-select-cancel"
            disabled={deleting}
            onClick={clearSelection}
          >
            {t('common.cancel')}
          </Button>
          <span className="text-xs text-[var(--muted)]">
            {t('files.selected', { count: selectedCount })}
          </span>
          {selectedCount === 0 ? null : (
          <>
          {/* Move to… steps aside while a folder is ticked rather than
              offering something the batch loop does not do. */}
          {selectedFolders.size > 0 ? null : (
          <Select
            id="files-move-to"
            size="sm"
            data-testid="files-move-to"
            disabled={deleting}
            aria-label={t('files.moveTo')}
            defaultValue=""
            onChange={(event) => {
              if (event.target.value === '') return;
              const target = event.target.value === 'root' ? '' : event.target.value;
              event.target.value = '';
              void moveSelected(target);
            }}
          >
            <option value="">{t('files.moveTo')}</option>
            <option value="root">{t('files.rootCrumb')}</option>
            {flattenDirs(tree ?? [])
              .filter((folder) => folder.path !== currentPath)
              .map((folder) => (
                <option key={folder.path} value={folder.path}>
                  {folder.path}
                </option>
              ))}
          </Select>
          )}
          <Button type="button" variant="danger" size="sm" data-testid="files-delete-selected" disabled={deleting} onClick={() => void deleteSelected()}>
            {t('shell.delete')}
          </Button>
          </>
          )}
        </div>
      ) : null}

      {error ? <div role="status" className="px-4 py-2 text-sm text-[var(--muted)]">
        {t('files.refreshFailed')} <Button variant="ghost" size="sm" onClick={() => void reload()}>{t('settings.sync.retry')}</Button>
      </div> : tree === undefined ? <p role="status" className="px-4 py-2 text-sm text-[var(--muted)]">{t('app.loading')}</p> : null}

      {/* pb-20 on a phone keeps the last row clear of the bottom bar below. */}
      <PullToRefresh onRefresh={reload} className={selecting ? 'pb-40 md:pb-24' : 'pb-20 md:pb-0'}>
        {searching ? (
          searchHits === undefined ? null : folderHits.length === 0 && fileHits.length === 0 ? (
            <div className="flex flex-col items-center gap-1 px-4 py-10 text-center">
              <p className="text-sm text-[var(--muted)]">{t('files.noResults', { query: filter.trim() })}</p>
            </div>
          ) : (
            <ul data-testid="files-search-results">
              {folderHits.map((hit) => {
                const node = findNode(tree ?? [], hit.path);
                return (
                  <li key={`folder-${hit.path}`} className="relative">
                    <Pressable
                      type="button"
                      data-testid="search-folder-row"
                      onClick={() => void navigate(`/files/${hit.path}`)}
                      className="flex w-full items-center gap-2 px-4 py-2.5 text-left hover:bg-[var(--hover-overlay)]"
                    >
                      <FolderIcon />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{baseName(hit.path)}</span>
                        <span className="block truncate text-xs text-[var(--muted)]">{hit.path}</span>
                      </span>
                      {node === undefined ? null : (
                        <span className="shrink-0 text-xs text-[var(--muted)]">
                          {t('files.count', { count: fileCount(node) })}
                        </span>
                      )}
                    </Pressable>
                  </li>
                );
              })}
              {fileHits.map((hit) => {
                const node = findNode(tree ?? [], hit.path);
                return (
                  <li key={`file-${hit.path}`} className="relative">
                    <div
                      data-testid="artifact-row"
                      className="flex w-full items-center gap-2 px-4 py-2.5 hover:bg-[var(--hover-overlay)]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate text-sm font-medium">{baseName(hit.path)}</span>
                          <Pressable
                            type="button"
                            data-testid="file-menu"
                            aria-label={t('files.fileMenu')}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {setAnchor(menuAnchor(event));setMenuFor((v) => (v === hit.path ? undefined : hit.path));}}
                            className="shrink-0 rounded px-2 text-[var(--muted)] hover:bg-[var(--hover-overlay)]"
                          >
                            ⋯
                          </Pressable>
                        </div>
                        <span className="block truncate text-xs text-[var(--muted)]">{hit.path}</span>
                      </div>
                    </div>
                    {menuFor === hit.path
                      ? renderFileMenu(
                          node ?? {
                            name: baseName(hit.path),
                            path: hit.path,
                            kind: 'file',
                            size: 0,
                            mtime: '',
                          },
                          true,
                        )
                      : null}
                  </li>
                );
              })}
            </ul>
          )
        ) : (
          <>
            {rootFolders.length > 0 ? (
              <ul data-testid="folder-list" className={tiles ? tileList : undefined}>
                {rootFolders.map((folder) => renderFolder(folder))}
              </ul>
            ) : null}

            {tree === undefined ? null : visibleFiles.length === 0 && rootFolders.length === 0 ? (
              <div className="flex flex-col items-center gap-1 px-4 py-10 text-center">
                <p className="text-sm text-[var(--muted)]">
                  {currentPath === '' ? t('files.none') : t('files.emptyFolder')}
                </p>
                <p className="text-xs text-[var(--muted)]">{t('files.emptyCta')}</p>
              </div>
            ) : (
              <ul data-testid="all-artifacts" className={tiles ? tileList : undefined}>
                {visibleFiles.map((file) => (
                  <li key={file.path} className="relative select-none" {...selectionGesture(file.path)}>
                    <div
                      data-testid="artifact-row"
                      className={tiles ? 'relative flex w-full flex-col gap-1.5 rounded-[var(--radius-control)] p-2 hover:bg-[var(--hover-overlay)]' : 'flex w-full items-center gap-2 px-4 py-2.5 hover:bg-[var(--hover-overlay)]'}
                    >
                      {tiles ? (
                        // Presentation only: the name below is the control. A
                        // tap here reaches the row, which treats it like a tap
                        // on the name.
                        <span
                          role="presentation"
                          data-testid="file-tile"
                          className="block aspect-square w-full overflow-hidden rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--panel-bg)]"
                        >
                          {isThumbnailImage(file.name)
                            ? <FileThumbnail path={file.path} version={`${file.mtime}:${String(file.size)}`} fallback={<FileIcon />} />
                            : <span className="flex h-full w-full items-center justify-center text-[var(--muted)]"><FileIcon /></span>}
                        </span>
                      ) : null}
                      {selecting ? (
                        // A row selector has no visible label of its own, so the
                        // file's name is the only name it can carry.
                        <Checkbox
                          data-testid="file-check"
                          aria-label={file.name}
                          disabled={deleting}
                          checked={selected.has(file.path)}
                          onChange={() => toggleSelected(file.path)}
                          className={tiles ? 'absolute top-3 left-3 z-[1]' : ''}
                        />
                      ) : tiles ? null : <span aria-hidden="true" className="h-4 w-4 shrink-0" />}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <Pressable type="button" data-testid="file-row" className="min-w-0 flex-1 truncate text-left text-sm font-medium" onClick={(event) => activateRow(event, file.path, false)} onKeyDown={(event) => rowKey(event, file.path, false)}>{file.name}</Pressable>
                          <Pressable
                            type="button"
                            data-testid="file-menu"
                            aria-label={t('files.fileMenu')}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {setAnchor(menuAnchor(event));setMenuFor((v) => (v === file.path ? undefined : file.path));}}
                            className="shrink-0 rounded px-2 text-[var(--muted)] hover:bg-[var(--hover-overlay)]"
                          >
                            ⋯
                          </Pressable>
                        </div>
                        <span className="block truncate text-xs text-[var(--muted)]">
                          {formatSize(file.size)} · {relativeTime(file.mtime)}
                        </span>
                      </div>
                    </div>
                    {menuFor === file.path ? renderFileMenu(file, false) : null}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </PullToRefresh>

      {/* On a phone Files IS the screen, not a pane beside the sidebar, so it
          carries the sidebar's bottom bar too -- otherwise Pop Agent, the health
          dot and Settings disappear the moment you open Files. */}
      <div className="md:hidden">
        <ShellFooter />
      </div>

      {backgroundMenu ? <ContextMenu anchor={anchor} onClose={()=>setBackgroundMenu(false)}>
        <MenuItem testId="context-new-folder" label={t('files.newFolder')} onClick={()=>{setBackgroundMenu(false);void newFolder();}} />
        <MenuItem testId="context-upload" label={t('files.uploadFile')} onClick={()=>{setBackgroundMenu(false);picker.current?.click();}} />
        <MenuItem testId="context-upload-folder" label={t('files.uploadFolder')} onClick={()=>{setBackgroundMenu(false);folderPicker.current?.click();}} />
        {!searching ? <MenuItem testId="context-select-all" label={t('files.selectAll')} onClick={()=>{setBackgroundMenu(false);setSelecting(true);setSelected(new Set(visibleFiles.map(file=>file.path)));setSelectedFolders(new Set(rootFolders.map(folder=>folder.path)));}} /> : null}
        <MenuItem testId="context-refresh" label={t('context.refresh')} onClick={()=>{setBackgroundMenu(false);void reload();}} />
      </ContextMenu> : null}
      {viewing === undefined ? null : (
        <FileViewer
          key={viewing.path}
          onSaved={() => void reload()}
          path={viewing.path}
          name={viewing.name}
          onClose={() => setViewing(undefined)}
          {...viewerNavigation()}
        />
      )}
    </div>
  );
}

/** The bin, drawn -- never an emoji (permanent house veto). */
/** The generic sheet shown for a file that has no picture of its own. */
function FileIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
    </svg>
  );
}

export function TrashIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 7h16M10 4h4a1 1 0 0 1 1 1v2H9V5a1 1 0 0 1 1-1ZM6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M10 11v6M14 11v6"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Line-style folder, matching the app's stroked icons. */
export function FolderIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * A new set with `path` flipped, or forced in when `addOnly`. Files and folders
 * keep separate sets and both tick the same way, so the rule lives here once.
 */
function toggled(current: Set<string>, path: string, addOnly = false): Set<string> {
  const next = new Set(current);
  if (next.has(path) && !addOnly) next.delete(path);
  else next.add(path);
  return next;
}

function announceUploadFailures(
  failures: UploadFailure[],
  notify: (message: string) => void,
): void {
  const only = failures[0];
  if (failures.length === 1 && only !== undefined) {
    notify(
      only.reason === 'too-large'
        ? t('files.uploadTooLarge', { name: only.name })
        : t('files.uploadFailedOne', { name: only.name }),
    );
  } else if (failures.length > 1) {
    notify(t('files.uploadFailedMany', { count: failures.length }));
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${String(Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
