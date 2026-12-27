// The boxes in the sidebar, in the folders and in the order that the admin has given them.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { NavLink, useMatch, useNavigate } from 'react-router';
import { ChevronRight, Ellipsis, Folder, FolderInput, FolderOpen, FolderPlus, Pencil, Plus, RotateCw, Settings, Trash2 } from 'lucide-react';
import { run, useOp } from '@/lib/api.ts';
import { useDrag } from '@/lib/drag.ts';
import { INDENT, isIn, isSame, keyOf, moved, placeAt, rowsOf, type Entry, type Move, type Place, type Row } from '@/lib/folders.ts';
import { plural } from '@/lib/format.ts';
import { cn } from '@/lib/utils.ts';
import { useConfirm } from '@/components/confirm.tsx';
import { RunDot } from '@/components/tag.tsx';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx';
import { NewBox } from '@/pages/box.tsx';

// The look of what stands in the sidebar.
const LIST = 'flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2 pt-1.5 pb-2';
export const ROW = 'group flex h-[30px] w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-[13.5px] font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-accent aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-foreground';
const SMALL_BUTTON = 'grid size-6 place-items-center rounded-[5px] text-muted-foreground opacity-0 outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';

// A name has the whole row until the button of the menu comes up.
const ROOM_FOR_MENU = 'group-hover/row:pr-9 group-has-focus-visible/row:pr-9 group-has-data-popup-open/row:pr-9 pointer-coarse:pr-9';

// How long something is held over a closed folder before the folder opens.
const OPENS_AFTER_MS = 500;

// Which folders are closed is kept in this browser.
const CLOSED = 'closed-folders';
function useClosed() {
  const [closed, setClosed] = useState<number[]>(() => JSON.parse(localStorage.getItem(CLOSED) ?? '[]'));
  useEffect(() => localStorage.setItem(CLOSED, JSON.stringify(closed)), [closed]);
  const open = (ids: number[]) => setClosed((now) => now.filter((id) => !ids.includes(id)));
  const turn = (id: number) => setClosed((now) => (now.includes(id) ? now.filter((it) => it !== id) : [...now, id]));
  return { isOpen: ({ id }: Entry) => !closed.includes(id), open, turn };
}

const elementsOf = (list: RefObject<HTMLElement | null>) => [...list.current!.querySelectorAll<HTMLElement>('[data-row]')];

// Rows glide to where they stand now. One that has just come fades in, once the others have made room for it.
function useGlide(list: RefObject<HTMLElement | null>, landed?: Entry) {
  const before = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const isStill = matchMedia('(prefers-reduced-motion: reduce)').matches;
    before.current = new Map(elementsOf(list).map((element) => {
      const [key, top] = [element.dataset.row!, element.offsetTop];
      const was = before.current.get(key);
      const hasCome = was === undefined || (!!landed && key === keyOf(landed));
      if (was !== top && !isStill) element.animate(hasCome ? { opacity: [0, 0, 1] } : { translate: [`0 ${was - top}px`, '0'], easing: 'cubic-bezier(0.2, 0, 0, 1)' }, 160);
      return [key, top];
    }));
  });
}

// Nothing but the folders changes, so nothing else is read again.
const change = <T,>(name: string, input: object) => run<T>(name, input, undefined, 'folder_list');

export function BoxList() {
  // Where a new box goes that is being made: into a folder, or to where nobody has put it.
  const [creating, setCreating] = useState<{ folder: number | null }>();
  const boxes = useOp<any[]>('box_list', undefined, { every: 4000 }).data ?? [];
  const { data: stored } = useOp<Entry[]>('folder_list', undefined, { every: 4000 });
  // What is moved stands in its new place before the hub has answered.
  const [moves, setMoves] = useState<Move[]>([]);
  const entries = moves.reduce((now, move) => moved(now, move), stored ?? []);
  const [landed, setLanded] = useState<Entry>();
  const [renamed, setRenamed] = useState<number>();
  const { isOpen, open, turn } = useClosed();
  const list = useRef<HTMLElement>(null);
  const confirm = useConfirm();

  const move = async (it: Move) => {
    setMoves((now) => [...now, it]);
    setLanded(it.entry);
    await change(`${it.entry.kind}_move`, { id: it.entry.id, folder_id: it.folder, position: it.index });
    setMoves((now) => now.filter((other) => other !== it));
  };
  const { held, place, ghost, press } = useDrag<Row, Place>(list, {
    placeAt: ({ key }, at) => placeAt(list.current!, elementsOf(list), rows, key, at),
    drop: ({ entry }, { folder, index }) => move({ entry: entry!, folder, index }),
  });
  // A folder that is held looks closed: it is moved with everything in it.
  const looksOpen = (folder: Entry) => isOpen(folder) && !(held && isSame(held.entry!, folder));
  const rows = rowsOf(entries, looksOpen);
  useGlide(list, landed);

  const waiting = place?.edge === 'in' ? place.folder : null;
  useEffect(() => {
    if (waiting === null) return;
    const timer = setTimeout(() => open([waiting]), OPENS_AFTER_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  // The folders around a box open with its page.
  const shown: Entry = { kind: 'box', id: Number(useMatch('/boxes/:id/*')?.params.id), name: '' };
  const folders = rowsOf(entries, () => true).filter(({ entry }) => entry?.holds);
  useEffect(() => open(folders.map(({ entry }) => entry!).filter((folder) => isIn(shown, folder)).map(({ id }) => id)), [shown.id, !!stored]);

  // A new folder comes first, also in another one.
  const createFolder = async (folder: number | null = null, position = 0) => {
    const created = await change<{ id: number }>('folder_create', { name: 'New folder', folder_id: folder, position });
    if (!created) return;
    if (folder) open([folder]);
    setRenamed(created.id);
    return created.id;
  };
  // One around something comes where that stands.
  const createAround = async ({ entry, parent, index }: Row) => {
    const folder = await createFolder(parent?.entry!.id, index);
    if (folder) await change(`${entry!.kind}_move`, { id: entry!.id, folder_id: folder });
  };
  const removeFolder = async ({ id, name, holds }: Entry) => {
    if (holds!.length && !(await confirm({ title: `Remove the folder ${name}?`, description: 'The boxes in it stay and take its place in the list.', action: 'Remove' }))) return;
    await change('folder_remove', { id });
  };

  const unreadOf = ({ id, holds }: Entry): number => (holds ? holds.reduce((sum, it) => sum + unreadOf(it), 0) : boxes.find((a) => a.id === id)?.unseen ?? 0);
  const iconOf = ({ id, holds }: Entry, isOpened = false) => {
    if (holds) return isOpened ? <FolderOpen className="size-4 opacity-70" /> : <Folder className="size-4 opacity-70" />;
    const box = boxes.find((a) => a.id === id);
    return box && <RunDot state={box.state} error={box.error} />;
  };

  const show = (row: Row) => {
    const { key, entry, depth } = row;
    const item = { 'data-row': key, role: 'listitem', 'aria-level': depth + 1 };
    if (!entry) return <div key={key} {...item} style={{ paddingLeft: 32 + depth * INDENT }} className="flex h-[26px] shrink-0 items-center text-[13px] text-faint">No boxes inside</div>;
    const { id, name, holds } = entry;
    const isOpened = !!holds && looksOpen(entry);
    // Whether this is where one sees it: its own row, or the closed folder it is in.
    const has = (it?: Entry) => !!it && (isSame(it, entry) || (!isOpened && isIn(it, entry)));
    const unread = isOpened ? 0 : unreadOf(entry);
    const isRenamed = !!holds && renamed === id;
    const isHeld = held?.key === key;
    const button = {
      style: { paddingLeft: 8 + depth * INDENT },
      className: cn(ROW, 'touch-manipulation [-webkit-touch-callout:none] group-hover/row:bg-sidebar-accent', unread > 9 ? 'pr-12' : unread ? 'pr-9' : ROOM_FOR_MENU, has(shown) && 'bg-sidebar-accent text-foreground', has(landed) && 'animate-[landed_900ms]', isHeld && 'opacity-40'),
      draggable: false,
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => press(e, row),
      children: (
        <>
          {/* Under the pointer a folder has an arrow in place of its icon, which tells what a click does. */}
          <span className={cn('relative grid size-4 shrink-0 place-items-center', holds && 'group-hover/row:*:first:invisible')}>
            {iconOf(entry, isOpened)}
            {holds && <ChevronRight className={cn('invisible absolute size-4 transition-transform group-hover/row:visible', isOpened && 'rotate-90')} />}
          </span>
          <span className="flex-1 truncate" title={name}>{name}</span>
          {unread > 0 && <span className="sr-only">{plural(unread, 'unread chat')}</span>}
        </>
      ),
    };
    return (
      <div
        key={key}
        {...item}
        className={cn('relative shrink-0', !isHeld && 'group/row')}
        onAnimationEnd={(e) => { if (e.animationName === 'landed') setLanded(undefined); }}
      >
        {isRenamed ? <Rename folder={entry} icon={iconOf(entry, isOpened)} style={button.style} onDone={() => setRenamed((now) => (now === id ? undefined : now))} />
          : holds ? <button type="button" aria-expanded={isOpened} onClick={() => turn(id)} {...button} />
          : <NavLink to={`/boxes/${id}`} {...button} />}
        {unread > 0 && !isRenamed && (
          <span aria-hidden data-testid="unread" className={cn('pointer-events-none absolute top-1.5 right-2 rounded-[4px] bg-primary px-1.5 text-[11px] leading-[18px] text-primary-foreground tabular-nums group-hover/row:invisible group-has-focus-visible/row:invisible group-has-data-popup-open/row:invisible pointer-coarse:group-has-aria-[current=page]/row:invisible', isHeld && 'opacity-40')}>
            {unread > 99 ? '99+' : unread}
          </span>
        )}
        <Menu row={row} folders={folders} isHidden={isRenamed} onMove={move} onNewBox={() => setCreating({ folder: id })} onNewFolder={() => createFolder(id)} onFolderAround={() => createAround(row)} onRename={() => setRenamed(id)} onRemove={() => removeFolder(entry)} />
        {place?.row === key && <Mark {...place} />}
      </div>
    );
  };

  return (
    // Safari selects what is on the page when the pointer goes there from here, although nothing can be selected in the list.
    <nav ref={list} className={cn(LIST, 'group/list relative select-none')} onMouseDown={(e) => { if (renamed === undefined) e.preventDefault(); }}>
      <div className="flex h-7 shrink-0 items-center pr-[3px] pl-2 text-[11.5px] font-medium text-faint">
        Boxes
        <Tooltip>
          <TooltipTrigger render={<button type="button" aria-label="New folder" onClick={() => createFolder()} className={cn(SMALL_BUTTON, 'ml-auto group-hover/list:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100')} />}>
            <FolderPlus className="size-4" />
          </TooltipTrigger>
          <TooltipContent side="bottom">New folder</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger render={<button type="button" aria-label="New box" onClick={() => setCreating({ folder: null })} className={cn(SMALL_BUTTON, 'opacity-100')} />}>
            <Plus className="size-4" />
          </TooltipTrigger>
          <TooltipContent side="bottom">New box</TooltipContent>
        </Tooltip>
      </div>
      {creating && <NewBox {...creating} onClose={() => setCreating(undefined)} />}
      <div role="list" className="contents">{rows.map(show)}</div>
      {held && (
        <div ref={ghost} className="pointer-events-none fixed top-0 left-0 z-50 flex h-[30px] max-w-56 items-center gap-2 rounded-md bg-background/90 pr-3 pl-2 text-[13.5px] font-medium shadow-[0_0_0_1px_rgb(15_15_15/0.06),0_6px_18px_rgb(15_15_15/0.16)]">
          <span className="grid size-4 shrink-0 place-items-center">{iconOf(held.entry!)}</span>
          <span className="truncate">{held.entry!.name}</span>
        </div>
      )}
    </nav>
  );
}

// Where what is held would go.
function Mark({ edge, depth }: Place) {
  if (edge === 'in') return <span data-testid="drop-in" className="pointer-events-none absolute inset-0 rounded-md bg-primary/15" />;
  return <span data-testid="drop-line" style={{ left: 8 + depth * INDENT }} className={cn('pointer-events-none absolute right-0 z-10 h-[3px] rounded-full bg-primary/45', edge === 'above' ? '-top-0.5' : '-bottom-0.5')} />;
}

// The menu of a box or a folder. Its button takes the place of the number under the pointer; where there is
// none, the box that is open has it all the time, and so has an open folder.
function Menu({ row, folders, isHidden, onMove, onNewBox, onNewFolder, onFolderAround, onRename, onRemove }: {
  row: Row; folders: Row[]; isHidden: boolean; onMove: (move: Move) => void; onNewBox: () => void; onNewFolder: () => void; onFolderAround: () => void; onRename: () => void; onRemove: () => void;
}) {
  const entry = row.entry!;
  const { id, name, holds } = entry;
  const navigate = useNavigate();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={(
          <button
            type="button"
            aria-label={`More about ${name}`}
            className={cn(SMALL_BUTTON, 'absolute top-[3px] right-[3px] group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 data-popup-open:opacity-100 pointer-coarse:group-has-aria-[current=page]/row:opacity-100 pointer-coarse:group-has-aria-expanded/row:opacity-100', isHidden && 'invisible')}
          />
        )}
      >
        <Ellipsis className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        {holds ? (
          <>
            <DropdownMenuItem onClick={onNewBox}><Plus />New box</DropdownMenuItem>
            <DropdownMenuItem onClick={onNewFolder}><FolderPlus />New folder</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onRename}><Pencil />Rename</DropdownMenuItem>
          </>
        ) : (
          <>
            <DropdownMenuItem onClick={() => navigate(`/boxes/${id}/settings`)}><Settings />Settings</DropdownMenuItem>
            <DropdownMenuItem onClick={() => run('box_restart', { id })}><RotateCw />Restart</DropdownMenuItem>
          </>
        )}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger><FolderInput />Move to</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-80 w-44">
            {row.parent && <DropdownMenuItem inset onClick={() => onMove({ entry, folder: null })}>No folder</DropdownMenuItem>}
            {folders.map(({ key, entry: folder, depth }) => (
              <DropdownMenuItem
                key={key}
                style={{ paddingLeft: 6 + depth * INDENT }}
                disabled={key === row.parent?.key || key === row.key || isIn(folder!, entry)}
                onClick={() => onMove({ entry, folder: folder!.id })}
              >
                <Folder /><span className="truncate">{folder!.name}</span>
              </DropdownMenuItem>
            ))}
            {folders.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem onClick={onFolderAround}><FolderPlus />New folder</DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {holds && <DropdownMenuItem onClick={onRemove}><Trash2 />Remove</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// The name of a folder while it is changed. It counts as soon as the admin goes on, and Escape leaves it as it was.
function Rename({ folder: { id, name }, icon, style, onDone }: { folder: Entry; icon: ReactNode; style: CSSProperties; onDone: () => void }) {
  const isLeft = useRef(false);
  const finish = async (given: string) => {
    if (!isLeft.current && given.trim() && given.trim() !== name) await change('folder_rename', { id, name: given });
    onDone();
  };
  return (
    <form style={style} className={cn(ROW, 'pr-1')} onSubmit={(e) => { e.preventDefault(); e.currentTarget.querySelector('input')!.blur(); }}>
      {icon}
      <input
        name="folder-name"
        aria-label="Name of the folder"
        autoFocus
        defaultValue={name}
        className="-ml-1 h-6 min-w-0 flex-1 rounded-[5px] bg-background px-1 text-foreground ring-2 ring-ring/60 outline-none select-text"
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => finish(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          // It is not meant for Claude, whose work it would stop.
          e.preventDefault();
          isLeft.current = true;
          e.currentTarget.blur();
        }}
      />
    </form>
  );
}
