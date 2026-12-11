import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  File,
  FileArchive,
  FileCode,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  House,
  Link2,
  Pencil,
  RefreshCw,
  SquareTerminal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { reconnectTab } from "../lib/connections";
import {
  cancelTransfer,
  clearTransfer,
  copyPath,
  createFolder,
  deleteEntries,
  downloadEntries,
  goHome,
  goUp,
  loadDir,
  openInTerminal,
  refresh,
  renameEntry,
  setSelection,
  setSort,
  toggleHidden,
  uploadHere,
  visibleEntries,
} from "../lib/explorer";
import { canFollow, setFollowTerminal } from "../lib/follow";
import { breadcrumbs, dirname, formatDate, formatSize } from "../lib/format";
import { onWindowsDrives, windowsPath } from "../lib/local";
import { useStore, type ExplorerState, type SortKey, type Tab } from "../lib/store";
import type { FileEntry, TransferEvent } from "../lib/types";
import { useContextMenu, type MenuItem } from "./ContextMenu";

const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif"]);
const ARCHIVE = new Set(["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "zst"]);
const CODE = new Set([
  "js", "ts", "tsx", "jsx", "py", "rs", "go", "c", "h", "cpp", "java", "rb", "php",
  "sh", "bash", "zsh", "json", "yml", "yaml", "toml", "xml", "html", "css", "sql", "conf", "ini",
]);
const TEXT = new Set(["txt", "md", "log", "csv", "cfg"]);

function EntryIcon({ entry }: { entry: FileEntry }) {
  if (entry.isDir) return <Folder size={16} className="ico dir" />;
  if (entry.kind === "link") return <Link2 size={16} className="ico" />;
  const ext = entry.name.includes(".") ? entry.name.split(".").pop()!.toLowerCase() : "";
  if (IMAGE.has(ext)) return <FileImage size={16} className="ico" />;
  if (ARCHIVE.has(ext)) return <FileArchive size={16} className="ico" />;
  if (CODE.has(ext)) return <FileCode size={16} className="ico" />;
  if (TEXT.has(ext)) return <FileText size={16} className="ico" />;
  return <File size={16} className="ico" />;
}

export function FilesPanel() {
  const tab = useStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const ex = useStore((s) => (s.activeTabId ? s.explorers[s.activeTabId] : undefined));

  if (!tab) {
    return (
      <div className="panel">
        <div className="panel-head">
          <h2>Files</h2>
        </div>
        <div className="empty">
          <Folder size={28} />
          <p>Connect to a session to browse its files.</p>
        </div>
      </div>
    );
  }
  if (tab.status !== "connected" || !ex) {
    const waiting = tab.status === "connecting";
    return (
      <div className="panel">
        <div className="panel-head">
          <h2>Files</h2>
        </div>
        <div className="empty">
          <Folder size={28} />
          <p>{waiting ? "Waiting for the connection…" : "This session isn't connected."}</p>
          {!waiting && (
            <button className="btn" onClick={() => reconnectTab(tab.id)}>
              Reconnect
            </button>
          )}
        </div>
      </div>
    );
  }
  return <Browser key={tab.id} tab={tab} ex={ex} />;
}

function Browser({ tab, ex }: { tab: Tab; ex: ExplorerState }) {
  const id = tab.id;
  const menu = useContextMenu();
  const listRef = useRef<HTMLDivElement>(null);
  const crumbsRef = useRef<HTMLElement>(null);
  const anchor = useRef<string | null>(null);
  const cursor = useRef<string | null>(null);
  const [editingPath, setEditingPath] = useState(false);
  const [draft, setDraft] = useState("");
  const follow = useStore((s) => s.followTerminal);
  // A terminal on this computer: its files are already here, so nothing to upload or download.
  const local = Boolean(tab.target.shell);
  const drives = onWindowsDrives(tab.target.shell);
  // The list of drives: nothing in it can be made, renamed or deleted.
  const driveList = drives && ex.cwd === "/";
  const shownPath = (path: string) => (drives ? windowsPath(path) : path);

  // A connected pane whose folder was never loaded (the first load was missed): load it now.
  useEffect(() => {
    if (!ex.cwd && !ex.loading && !ex.error) void loadDir(id);
  }, [id, ex.cwd, ex.loading, ex.error]);

  const rows = useMemo(
    () => visibleEntries(ex.entries, ex.showHidden, ex.sortKey, ex.sortDir),
    [ex.entries, ex.showHidden, ex.sortKey, ex.sortDir],
  );
  const selected = useMemo(() => new Set(ex.selection), [ex.selection]);
  const selectedEntries = rows.filter((r) => selected.has(r.path));
  const hiddenCount = ex.entries.length - rows.length;

  // Show the deepest part of a long path.
  useEffect(() => {
    const el = crumbsRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [ex.cwd, editingPath]);

  const reveal = (path: string) =>
    requestAnimationFrame(() =>
      listRef.current?.querySelector(`[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "nearest" }),
    );

  function clickRow(entry: FileEntry, e: MouseEvent) {
    cursor.current = entry.path;
    if (e.shiftKey && anchor.current) {
      const a = rows.findIndex((r) => r.path === anchor.current);
      const b = rows.findIndex((r) => r.path === entry.path);
      if (a >= 0 && b >= 0) {
        setSelection(id, rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => r.path));
        return;
      }
    }
    anchor.current = entry.path;
    if (e.ctrlKey || e.metaKey) {
      setSelection(id, selected.has(entry.path) ? ex.selection.filter((p) => p !== entry.path) : [...ex.selection, entry.path]);
    } else {
      setSelection(id, [entry.path]);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (rows.length === 0) return;
    const current = rows.findIndex((r) => r.path === cursor.current);
    const move = (to: number) => {
      const next = rows[Math.max(0, Math.min(rows.length - 1, to))];
      cursor.current = next.path;
      if (e.shiftKey && anchor.current) {
        const a = rows.findIndex((r) => r.path === anchor.current);
        const b = rows.findIndex((r) => r.path === next.path);
        setSelection(id, rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => r.path));
      } else {
        anchor.current = next.path;
        setSelection(id, [next.path]);
      }
      reveal(next.path);
    };

    switch (e.key) {
      case "ArrowDown":
        move(current + 1);
        break;
      case "ArrowUp":
        move(current < 0 ? 0 : current - 1);
        break;
      case "Home":
        move(0);
        break;
      case "End":
        move(rows.length - 1);
        break;
      case "Enter": {
        const entry = rows[current];
        if (entry?.isDir) void loadDir(id, entry.path);
        break;
      }
      case "Backspace":
        goUp(id);
        break;
      case "Delete":
        if (!driveList) void deleteEntries(id, selectedEntries);
        break;
      case "F2":
        if (selectedEntries.length === 1 && !driveList) void renameEntry(id, selectedEntries[0]);
        break;
      case "a":
      case "A":
        if (e.ctrlKey || e.metaKey) setSelection(id, rows.map((r) => r.path));
        else return;
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  function rowMenu(e: MouseEvent, entry: FileEntry) {
    if (!selected.has(entry.path)) {
      setSelection(id, [entry.path]);
      anchor.current = cursor.current = entry.path;
    }
    const targets = selected.has(entry.path) ? selectedEntries : [entry];
    const one = targets.length === 1 ? targets[0] : null;
    const items: MenuItem[] = [
      ...(one?.isDir ? [{ label: "Open", icon: <FolderOpen size={14} />, onClick: () => void loadDir(id, one.path) }] : []),
      ...(local ? [] : [{ label: "Download…", icon: <Download size={14} />, onClick: () => void downloadEntries(id, targets) }]),
      ...(driveList
        ? []
        : [
            { separator: true },
            ...(one ? [{ label: "Rename…", icon: <Pencil size={14} />, hint: "F2", onClick: () => void renameEntry(id, one) }] : []),
            { label: "Delete…", icon: <Trash2 size={14} />, danger: true, hint: "Del", onClick: () => void deleteEntries(id, targets) },
          ]),
      ...(one
        ? [
            { separator: true },
            { label: "Copy path", icon: <Copy size={14} />, onClick: () => copyPath(shownPath(one.path)) },
            {
              label: "Open terminal here",
              icon: <SquareTerminal size={14} />,
              onClick: () => openInTerminal(id, one.isDir ? one.path : dirname(one.path)),
            },
          ]
        : []),
    ];
    menu.open(e, items);
  }

  const folderMenu = (): MenuItem[] => {
    const reload = { label: "Refresh", icon: <RefreshCw size={14} />, onClick: () => void refresh(id) };
    if (driveList) return [reload];
    return [
      { label: "New folder…", icon: <FolderPlus size={14} />, onClick: () => void createFolder(id) },
      ...(local
        ? []
        : [
            { label: "Upload files…", icon: <Upload size={14} />, onClick: () => void uploadHere(id) },
            { label: "Upload folder…", icon: <Upload size={14} />, onClick: () => void uploadHere(id, true) },
          ]),
      { separator: true },
      reload,
      { label: "Open terminal here", icon: <SquareTerminal size={14} />, onClick: () => openInTerminal(id, ex.cwd) },
    ];
  };

  const sortHead = (key: SortKey, label: string, cls: string) => (
    <button className={`col ${cls}${ex.sortKey === key ? " active" : ""}`} onClick={() => setSort(id, key)}>
      {label}
      {ex.sortKey === key && (ex.sortDir === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
    </button>
  );

  return (
    <div className="panel files">
      <div className="panel-head">
        <h2>Files</h2>
        <span className="panel-sub">{tab.title}</span>
      </div>

      <div className="toolbar" role="toolbar" aria-label="File actions">
        <button className="icon-btn" title="Parent folder" aria-label="Parent folder" disabled={ex.cwd === "/"} onClick={() => goUp(id)}>
          <ArrowUp size={16} />
        </button>
        <button className="icon-btn" title="Refresh" aria-label="Refresh" onClick={() => void refresh(id)}>
          <RefreshCw size={15} className={ex.loading ? "spin" : ""} />
        </button>
        <button className="icon-btn" title="Home folder" aria-label="Home folder" onClick={() => void goHome(id)}>
          <House size={16} />
        </button>
        <span className="toolbar-sep" />
        <button className="icon-btn" title="New folder" aria-label="New folder" disabled={driveList} onClick={() => void createFolder(id)}>
          <FolderPlus size={16} />
        </button>
        {!local && (
          <>
            <button
              className="icon-btn"
              title="Upload"
              aria-label="Upload"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                menu.openAt(r.left, r.bottom + 4, [
                  { label: "Upload files…", icon: <Upload size={14} />, onClick: () => void uploadHere(id) },
                  { label: "Upload folder…", icon: <Upload size={14} />, onClick: () => void uploadHere(id, true) },
                ]);
              }}
            >
              <Upload size={16} />
            </button>
            <button
              className="icon-btn"
              title="Download selected"
              aria-label="Download selected"
              disabled={selectedEntries.length === 0}
              onClick={() => void downloadEntries(id, selectedEntries)}
            >
              <Download size={16} />
            </button>
          </>
        )}
        <span className="toolbar-fill" />
        <button
          className={`icon-btn${ex.showHidden ? " on" : ""}`}
          title={ex.showHidden ? "Hide hidden files" : "Show hidden files"}
          aria-label="Show hidden files"
          aria-pressed={ex.showHidden}
          onClick={() => toggleHidden(id)}
        >
          {ex.showHidden ? <Eye size={16} /> : <EyeOff size={16} />}
        </button>
      </div>

      <div className="pathbar">
        {editingPath ? (
          <input
            className="path-input"
            autoFocus
            spellCheck={false}
            aria-label="Folder path"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => setEditingPath(false)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                void loadDir(id, draft.trim() || ex.cwd);
                setEditingPath(false);
              } else if (e.key === "Escape") {
                setEditingPath(false);
              }
            }}
            onFocus={(e) => e.currentTarget.select()}
          />
        ) : (
          <nav
            className="crumbs"
            aria-label="Current folder"
            ref={crumbsRef}
            title="Click the empty space to type a path"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setDraft(shownPath(ex.cwd));
                setEditingPath(true);
              }
            }}
          >
            {breadcrumbs(ex.cwd).map((c, i, all) => (
              <span className="crumb-wrap" key={c.path}>
                {i > 1 && <ChevronRight size={12} className="crumb-sep" />}
                <button className={`crumb${i === all.length - 1 ? " current" : ""}`} onClick={() => void loadDir(id, c.path)}>
                  {c.label}
                </button>
              </span>
            ))}
            <span
              className="crumb-fill"
              onClick={() => {
                setDraft(shownPath(ex.cwd));
                setEditingPath(true);
              }}
            />
          </nav>
        )}
        {ex.loading && <span className="loadbar" aria-hidden />}
      </div>

      <div className="file-head" role="row">
        {sortHead("name", "Name", "c-name")}
        {sortHead("size", "Size", "c-size")}
        {sortHead("modified", "Modified", "c-mod")}
      </div>

      <div
        className="file-list"
        ref={listRef}
        tabIndex={0}
        role="grid"
        aria-label="Files"
        aria-multiselectable
        onKeyDown={onKeyDown}
        onClick={(e) => {
          if (e.target === e.currentTarget) setSelection(id, []);
        }}
        onContextMenu={(e) => menu.open(e, folderMenu())}
      >
        {ex.error ? (
          <div className="empty">
            <p className="error-text">{ex.error}</p>
            <button className="btn" onClick={() => void refresh(id)}>
              Try again
            </button>
          </div>
        ) : rows.length === 0 && !ex.loading ? (
          <div className="empty">
            <p>{ex.entries.length > 0 ? "Only hidden files here." : "This folder is empty."}</p>
          </div>
        ) : (
          rows.map((entry) => {
            const isSel = selected.has(entry.path);
            return (
              <div
                key={entry.path}
                role="row"
                aria-selected={isSel}
                data-path={entry.path}
                className={`file-row${isSel ? " selected" : ""}`}
                onClick={(e) => clickRow(entry, e)}
                onDoubleClick={() => entry.isDir && void loadDir(id, entry.path)}
                onContextMenu={(e) => rowMenu(e, entry)}
              >
                <span className="file-name c-name">
                  <EntryIcon entry={entry} />
                  <span className="file-label">{entry.name}</span>
                  {entry.kind === "link" && entry.isDir && <Link2 size={11} className="link-badge" aria-label="Symbolic link" />}
                </span>
                <span className="c-size">{entry.isDir ? "" : formatSize(entry.size)}</span>
                <span className="c-mod">{formatDate(entry.modified)}</span>
              </div>
            );
          })
        )}
      </div>

      <div className="file-foot">
        <span className="file-count">
          {rows.length} {rows.length === 1 ? "item" : "items"}
          {selectedEntries.length > 0 && ` · ${selectedEntries.length} selected`}
          {hiddenCount > 0 && !ex.showHidden && ` · ${hiddenCount} hidden`}
        </span>
        {canFollow(tab.target.shell) && (
          <label className="follow-toggle" title="Show the folder the terminal is in, whenever it changes">
            <input type="checkbox" checked={follow} onChange={(e) => setFollowTerminal(e.target.checked)} />
            Follow terminal folder
          </label>
        )}
      </div>

      <Transfers connId={id} />
      {menu.element}
    </div>
  );
}

function transferStatus(t: TransferEvent): string {
  switch (t.state) {
    case "running":
      return t.total > 0 ? `${formatSize(t.bytes)} of ${formatSize(t.total)}` : formatSize(t.bytes);
    case "done":
      return t.total > 0 ? formatSize(t.total) : "Done";
    case "cancelled":
      return "Cancelled";
    case "error":
      return t.error || "Failed";
  }
}

function Transfers({ connId }: { connId: string }) {
  const all = useStore((s) => s.transfers);
  const list = all.filter((t) => t.connId === connId);
  if (list.length === 0) return null;
  const finished = list.filter((t) => t.state !== "running");

  return (
    <section className="transfers" aria-label="Transfers">
      <header>
        <h3>Transfers</h3>
        {finished.length > 0 && (
          <button className="link-btn" onClick={() => finished.forEach((t) => clearTransfer(t.id))}>
            Clear finished
          </button>
        )}
      </header>
      {list.map((t) => {
        const pct = t.total > 0 ? Math.min(100, (t.bytes / t.total) * 100) : 0;
        return (
          <div className={`transfer ${t.state}`} key={t.id}>
            {t.direction === "upload" ? <Upload size={14} /> : <Download size={14} />}
            <div className="transfer-main">
              <span className="transfer-name">{t.name}</span>
              <span className="transfer-status">{transferStatus(t)}</span>
              {t.state === "running" && (
                <span className="bar" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
                  <span style={{ width: t.total > 0 ? `${pct}%` : "30%" }} className={t.total > 0 ? "" : "indeterminate"} />
                </span>
              )}
            </div>
            <button
              className="icon-btn"
              title={t.state === "running" ? "Cancel" : "Dismiss"}
              aria-label={t.state === "running" ? `Cancel ${t.name}` : `Dismiss ${t.name}`}
              onClick={() => (t.state === "running" ? cancelTransfer(t.id) : clearTransfer(t.id))}
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </section>
  );
}
