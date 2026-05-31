import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type PointerSensorOptions,
  type TouchSensorOptions
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Check,
  Download,
  Eye,
  LogIn,
  Pencil,
  Plus,
  RefreshCcw,
  RotateCw,
  Trash2,
  Upload,
  UserRound,
  X
} from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
  useEffect,
  useRef,
  useState
} from "react";
import type { Account, UsageWindow } from "~/lib/types";

type PendingMap = Record<string, string | undefined>;

class SafePointerSensor extends PointerSensor {
  static activators = [
    {
      eventName: "onPointerDown" as const,
      handler: (
        { nativeEvent: event }: ReactPointerEvent,
        { onActivation }: PointerSensorOptions
      ) => {
        if (!canStartDrag(event.target)) return false;
        if (!event.isPrimary || event.button !== 0) return false;
        onActivation?.({ event });
        return true;
      }
    }
  ];
}

class SafeTouchSensor extends TouchSensor {
  static activators = [
    {
      eventName: "onTouchStart" as const,
      handler: ({ nativeEvent: event }: ReactTouchEvent, { onActivation }: TouchSensorOptions) => {
        if (!canStartDrag(event.target)) return false;
        if (event.touches.length > 1) return false;
        onActivation?.({ event });
        return true;
      }
    }
  ];
}

export default function Dashboard() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [pending, setPending] = useState<PendingMap>({});
  const [loadingAccounts, setLoadingAccounts] = useState(true);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const importInputRef = useRef<HTMLInputElement>(null);
  const busy = Object.values(pending).some(Boolean);
  const loadingLabel = loadingAccounts ? "Loading accounts..." : pendingLabel(pending);
  const loadingActive = loadingAccounts || busy;
  const dragDisabled = loadingAccounts || busy;
  const sensors = useSensors(
    useSensor(SafePointerSensor, {
      activationConstraint: { distance: 8 }
    }),
    useSensor(SafeTouchSensor, {
      activationConstraint: { delay: 160, tolerance: 8 }
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates
    })
  );

  useEffect(() => {
    void loadAccounts();
  }, []);

  async function loadAccounts() {
    setError("");
    setLoadingAccounts(true);

    try {
      const data = await requestJson<{ accounts: Account[] }>("/api/accounts");
      setAccounts(data.accounts);
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setLoadingAccounts(false);
    }
  }

  async function addAccount() {
    setPending((current) => ({ ...current, new: "login" }));
    setMessage("Opening ChatGPT login. Finish Google login; app waits for ChatGPT home before scraping.");
    setError("");

    try {
      const data = await requestJson<{ account: Account }>("/api/accounts", {
        method: "POST",
        body: JSON.stringify({})
      });
      setAccounts((current) => [...current, data.account]);
      await loginAccount(data.account.id);
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setMessage("");
      setPending((current) => ({ ...current, new: undefined }));
    }
  }

  async function loginAccount(id: string) {
    await withPending(id, "login", async () => {
      setMessage("Browser opened at ChatGPT login. Keep it open until ChatGPT home loads.");
      const data = await requestJson<{ account: Account }>(`/api/accounts/${id}/login`, {
        method: "POST"
      });
      replaceAccount(data.account);
      setMessage("");
    });
  }

  async function refreshAccount(id: string) {
    await withPending(id, "refresh", async () => {
      const data = await requestJson<{ account: Account }>(`/api/accounts/${id}/refresh`, {
        method: "POST"
      });
      replaceAccount(data.account);
    });
  }

  async function renameAccount(id: string, name: string) {
    await withPending(id, "rename", async () => {
      const data = await requestJson<{ account: Account }>(`/api/accounts/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ name })
      });
      replaceAccount(data.account);
    });
  }

  async function watchRefreshAccount(id: string) {
    await withPending(id, "watch", async () => {
      setMessage("Watch refresh opened a mini browser. Close it when done; app updates after it closes.");
      const data = await requestJson<{ account: Account }>(`/api/accounts/${id}/watch-refresh`, {
        method: "POST"
      });
      replaceAccount(data.account);
      setMessage("");
    });
  }

  async function refreshAll() {
    setPending({ all: "refresh" });
    setError("");
    try {
      const data = await requestJson<{ accounts: Account[] }>("/api/refresh-all", {
        method: "POST"
      });
      setAccounts(data.accounts);
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setPending({});
    }
  }

  async function exportState() {
    await withPending("state", "export", async () => {
      const { blob, filename } = await requestBlob("/api/state/export");
      downloadBlob(blob, filename);
      setMessage("Exported .tcdx state file. Keep it private; it contains session data.");
    });
  }

  async function importState(file: File | undefined | null) {
    if (!file) return;
    if (
      !window.confirm(
        "Importing this .tcdx file will replace all current accounts and sessions. Only import private files you trust; .tcdx files contain session data."
      )
    ) {
      return;
    }

    await withPending("state", "import", async () => {
      const formData = new FormData();
      formData.append("file", file);
      const data = await requestJson<{ accounts: Account[]; summary: { accountsImported: number } }>(
        "/api/state/import",
        {
          method: "POST",
          body: formData
        }
      );
      setAccounts(data.accounts);
      setMessage(`Imported ${data.summary.accountsImported} accounts from .tcdx.`);
    });
  }

  async function removeAccount(account: Account) {
    if (!window.confirm(`Remove ${account.name}? Stored session profile will be deleted.`)) {
      return;
    }

    await withPending(account.id, "remove", async () => {
      await requestJson(`/api/accounts/${account.id}`, { method: "DELETE" });
      setAccounts((current) => current.filter((item) => item.id !== account.id));
    });
  }

  async function reorderAccounts(event: DragEndEvent) {
    const overId = event.over?.id;
    const activeId = event.active.id;
    if (!overId || activeId === overId || dragDisabled) return;

    const oldIndex = accounts.findIndex((account) => account.id === String(activeId));
    const newIndex = accounts.findIndex((account) => account.id === String(overId));
    if (oldIndex === -1 || newIndex === -1) return;

    const previousAccounts = accounts;
    const nextAccounts = arrayMove(accounts, oldIndex, newIndex);

    setAccounts(nextAccounts);
    setPending((current) => ({ ...current, order: "save order" }));
    setMessage("");
    setError("");

    try {
      const data = await requestJson<{ accounts: Account[] }>("/api/accounts/order", {
        method: "PATCH",
        body: JSON.stringify({ ids: nextAccounts.map((account) => account.id) })
      });
      setAccounts(data.accounts);
    } catch (requestError) {
      setAccounts(previousAccounts);
      setError(errorMessage(requestError));
    } finally {
      setPending((current) => ({ ...current, order: undefined }));
    }
  }

  async function withPending(id: string, label: string, action: () => Promise<void>) {
    setPending((current) => ({ ...current, [id]: label }));
    setMessage("");
    setError("");
    try {
      await action();
    } catch (requestError) {
      if (requestError instanceof HttpRequestError && requestError.status === 404) {
        markAccountError(id, "Account not found in local storage. Session card kept.");
        setError("Account not found in local storage. Session card kept.");
      } else {
        setError(errorMessage(requestError));
      }
    } finally {
      setPending((current) => ({ ...current, [id]: undefined }));
    }
  }

  function replaceAccount(account: Account | null) {
    if (!account) return;
    setAccounts((current) => current.map((item) => (item.id === account.id ? account : item)));
  }

  function markAccountError(id: string, errorText: string) {
    setAccounts((current) =>
      current.map((account) =>
        account.id === id
          ? {
              ...account,
              usage: account.usage
                ? {
                    ...account.usage,
                    status: "error",
                    source: "cache",
                    fetchedAt: new Date().toISOString(),
                    error: errorText
                  }
                : {
                    tier: "unknown",
                    windows: [],
                    fetchedAt: new Date().toISOString(),
                    status: "error",
                    source: "cache",
                    error: errorText
                  }
            }
          : account
      )
    );
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8">
      <header className="flex flex-col gap-4 border-b border-slate-200 pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-sm font-semibold uppercase text-cyan-700">
            Local tracker
          </p>
          <h1 className="mt-2 text-3xl font-semibold tracking-normal text-slate-950">
            Codex usage
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={importInputRef}
            className="hidden"
            type="file"
            accept=".tcdx,application/octet-stream"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              void importState(file);
            }}
          />
          <button
            className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-cyan-700 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-cyan-800 disabled:cursor-not-allowed disabled:opacity-50"
            onClick={addAccount}
            disabled={!!pending.new || !!pending.state}
            type="button"
          >
            <Plus className="h-4 w-4" />
            Add account
          </button>
          <button
            className="inline-flex h-10 items-center gap-2 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 shadow-sm transition hover:border-cyan-500 hover:text-cyan-700 disabled:cursor-not-allowed disabled:opacity-50"
            onClick={() => void exportState()}
            disabled={busy}
            type="button"
          >
            <Download className="h-4 w-4" />
            Export
          </button>
          <button
            className="inline-flex h-10 items-center gap-2 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 shadow-sm transition hover:border-cyan-500 hover:text-cyan-700 disabled:cursor-not-allowed disabled:opacity-50"
            onClick={() => importInputRef.current?.click()}
            disabled={busy}
            type="button"
          >
            <Upload className="h-4 w-4" />
            Import
          </button>
          <IconButton
            label="Reload view"
            title="Reload view"
            onClick={() => window.location.reload()}
          >
            <RotateCw className="h-4 w-4" />
          </IconButton>
          <button
            className="inline-flex h-10 items-center gap-2 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 shadow-sm transition hover:border-cyan-500 hover:text-cyan-700 disabled:cursor-not-allowed disabled:opacity-50"
            onClick={refreshAll}
            disabled={busy || accounts.length === 0}
            type="button"
          >
            <RefreshCcw className="h-4 w-4" />
            Refresh all usage
          </button>
        </div>
      </header>

      <LoadingBar active={loadingActive} label={loadingLabel} />
      <StatusText message={message} error={error} />

      {loadingAccounts ? (
        <LoadingScene />
      ) : accounts.length === 0 ? (
        <section className="flex min-h-72 items-center justify-center rounded-md border border-dashed border-slate-300 bg-white/70 p-8 text-center">
          <div>
            <UserRound className="mx-auto h-8 w-8 text-slate-400" />
            <h2 className="mt-3 text-lg font-semibold text-slate-900">No accounts yet</h2>
            <p className="mt-1 text-sm text-slate-600">
              Add account, login once, cached usage stays across refresh.
            </p>
          </div>
        </section>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={reorderAccounts}>
          <SortableContext items={accounts.map((account) => account.id)} strategy={rectSortingStrategy}>
            <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {accounts.map((account) => (
                <SortableAccountCard
                  key={account.id}
                  account={account}
                  dragDisabled={dragDisabled}
                  pending={pending.all ?? pending.state ?? pending.order ?? pending[account.id]}
                  onRename={(name) => renameAccount(account.id, name)}
                  onLogin={() => void loginAccount(account.id)}
                  onRefresh={() => void refreshAccount(account.id)}
                  onWatchRefresh={() => void watchRefreshAccount(account.id)}
                  onRemove={() => void removeAccount(account)}
                />
              ))}
            </section>
          </SortableContext>
        </DndContext>
      )}
    </main>
  );
}

function SortableAccountCard({
  account,
  dragDisabled,
  ...props
}: {
  account: Account;
  dragDisabled: boolean;
  pending?: string;
  onRename: (name: string) => Promise<void>;
  onLogin: () => void;
  onRefresh: () => void;
  onWatchRefresh: () => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: account.id,
    disabled: dragDisabled
  });

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        zIndex: isDragging ? 20 : undefined,
        opacity: isDragging ? 0.72 : undefined
      }}
      className={`min-w-0 touch-manipulation outline-none ${
        dragDisabled ? "" : "cursor-grab active:cursor-grabbing"
      }`}
      {...attributes}
      {...listeners}
    >
      <AccountCard account={account} {...props} />
    </div>
  );
}

function AccountCard({
  account,
  pending,
  onRename,
  onLogin,
  onRefresh,
  onWatchRefresh,
  onRemove
}: {
  account: Account;
  pending?: string;
  onRename: (name: string) => Promise<void>;
  onLogin: () => void;
  onRefresh: () => void;
  onWatchRefresh: () => void;
  onRemove: () => void;
}) {
  const usage = account.usage;
  const tier = usage?.tier ?? "unknown";
  const windows = visibleWindows(account);
  const plan = usage?.planName ?? (tier === "paid" ? "Paid" : tier === "free" ? "Free" : "Unknown");
  const [isEditingName, setIsEditingName] = useState(false);
  const [draftName, setDraftName] = useState(account.name);

  useEffect(() => {
    setDraftName(account.name);
  }, [account.name]);

  async function saveName(event?: { preventDefault: () => void }) {
    event?.preventDefault();
    const cleanName = draftName.trim();
    if (!cleanName || cleanName === account.name) {
      setDraftName(account.name);
      setIsEditingName(false);
      return;
    }

    await onRename(cleanName);
    setIsEditingName(false);
  }

  function cancelNameEdit() {
    setDraftName(account.name);
    setIsEditingName(false);
  }

  return (
    <article className="flex min-h-72 flex-col rounded-md border border-slate-200 bg-white shadow-sm">
      <div className="flex items-start justify-between gap-3 border-b border-slate-100 p-4">
        <div className="min-w-0">
          {isEditingName ? (
            <form
              className="flex min-w-0 items-center gap-2"
              onSubmit={(event) => void saveName(event)}
            >
              <input
                aria-label="Account name"
                className="h-8 min-w-0 flex-1 rounded-md border border-cyan-300 bg-white px-2 text-base font-semibold text-slate-950 outline-none ring-cyan-200 focus:ring-2"
                autoFocus
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") cancelNameEdit();
                }}
                disabled={!!pending}
              />
              <SmallIconButton
                label="Save account name"
                title="Save account name"
                disabled={!!pending}
                type="submit"
              >
                <Check className="h-4 w-4" />
              </SmallIconButton>
              <SmallIconButton
                label="Cancel account name edit"
                title="Cancel"
                disabled={!!pending}
                onClick={cancelNameEdit}
              >
                <X className="h-4 w-4" />
              </SmallIconButton>
            </form>
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="truncate text-lg font-semibold text-slate-950">{account.name}</h2>
              <SmallIconButton
                label="Edit account name"
                title="Edit account name"
                disabled={!!pending}
                onClick={() => setIsEditingName(true)}
              >
                <Pencil className="h-4 w-4" />
              </SmallIconButton>
            </div>
          )}
          <p className="mt-1 text-xs text-slate-500">
            {usage?.email ?? "Email not found"}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {usage?.fetchedAt ? `Fetched ${formatDate(usage.fetchedAt)}` : "Not fetched"}
          </p>
        </div>
        <TierBadge tier={tier} status={usage?.status} plan={plan} />
      </div>

      <div className="grid flex-1 gap-3 p-4">
        {windows.length ? (
          windows.map((window) => <UsageRow key={window.kind} window={window} />)
        ) : (
          <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            {usage?.error ?? "Login or refresh needed."}
          </div>
        )}

        {usage?.status === "needs_login" ? (
          <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            Session expired. Cached usage shown.
          </div>
        ) : null}

        {usage?.status === "error" && usage.error ? (
          <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900">
            {usage.error}
          </div>
        ) : null}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-slate-100 p-3">
        <div className="text-xs text-slate-500">{pending ? `${pending}...` : "Ready"}</div>
        <div className="flex items-center gap-2">
          <IconButton
            label="Refresh usage"
            title="Refresh usage"
            onClick={onRefresh}
            disabled={!!pending}
          >
            <RefreshCcw className="h-4 w-4" />
          </IconButton>
          <IconButton
            label="Watch refresh"
            title="Watch refresh"
            onClick={onWatchRefresh}
            disabled={!!pending}
          >
            <Eye className="h-4 w-4" />
          </IconButton>
          <IconButton
            label="Login again"
            title="Login again"
            onClick={onLogin}
            disabled={!!pending}
          >
            <LogIn className="h-4 w-4" />
          </IconButton>
          <IconButton
            label="Remove account"
            title="Remove account"
            onClick={onRemove}
            disabled={!!pending}
          >
            <Trash2 className="h-4 w-4" />
          </IconButton>
        </div>
      </div>
    </article>
  );
}

function UsageRow({ window }: { window: UsageWindow }) {
  const percent =
    window.percentRemaining !== undefined
      ? Math.max(0, Math.min(100, window.percentRemaining))
      : window.remaining !== undefined && window.limit
        ? Math.max(0, Math.min(100, (window.remaining / window.limit) * 100))
        : undefined;

  return (
    <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-semibold text-slate-800">{window.label}</div>
        <div className="text-sm font-semibold text-slate-950">{formatWindow(window)}</div>
      </div>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-200">
        <div
          className="h-full rounded-full bg-cyan-600 transition-all"
          style={{ width: `${percent ?? 0}%` }}
        />
      </div>
      <div className="mt-3 flex items-center justify-between gap-2 text-xs text-slate-500">
        <span>{window.used !== undefined ? `${window.used} used` : "Usage left"}</span>
        <span>{window.resetAt ? `Resets ${window.resetAt}` : "No reset shown"}</span>
      </div>
    </div>
  );
}

function TierBadge({
  tier,
  status,
  plan
}: {
  tier: string;
  status?: string;
  plan: string;
}) {
  const className =
    tier === "paid"
      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
      : tier === "free"
        ? "border-sky-200 bg-sky-50 text-sky-800"
        : "border-slate-200 bg-slate-50 text-slate-700";

  return (
    <span
      className={`inline-flex h-7 shrink-0 items-center rounded-md border px-2 text-xs font-semibold uppercase ${className}`}
    >
      {status === "needs_login" ? "login" : plan}
    </span>
  );
}

function IconButton({
  label,
  title,
  onClick,
  disabled,
  children
}: {
  label: string;
  title: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      aria-label={label}
      title={title}
      className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-slate-300 bg-white text-slate-700 shadow-sm transition hover:border-cyan-500 hover:text-cyan-700 disabled:cursor-not-allowed disabled:opacity-50"
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  );
}

function SmallIconButton({
  label,
  title,
  onClick,
  disabled,
  type = "button",
  children
}: {
  label: string;
  title: string;
  onClick?: () => void;
  disabled?: boolean;
  type?: "button" | "submit";
  children: ReactNode;
}) {
  return (
    <button
      aria-label={label}
      title={title}
      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-300 bg-white text-slate-700 shadow-sm transition hover:border-cyan-500 hover:text-cyan-700 disabled:cursor-not-allowed disabled:opacity-50"
      disabled={disabled}
      onClick={onClick}
      type={type}
    >
      {children}
    </button>
  );
}

function LoadingBar({ active, label }: { active: boolean; label: string }) {
  if (!active) return <div className="hidden" aria-hidden="true" />;

  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-md border border-cyan-200 bg-cyan-50 p-3 text-sm text-cyan-950"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="font-medium">{label}</span>
        <span className="text-xs uppercase text-cyan-700">Working</span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        className="mt-2 h-2 overflow-hidden rounded-full bg-cyan-100"
      >
        <div className="h-full w-1/3 rounded-full bg-cyan-700 shadow-sm shadow-cyan-700/30 [animation:loading-slide_1.15s_ease-in-out_infinite]" />
      </div>
      <style>
        {`@keyframes loading-slide {
  0% { transform: translateX(-120%); }
  50% { transform: translateX(95%); }
  100% { transform: translateX(320%); }
}`}
      </style>
    </div>
  );
}

function LoadingScene() {
  return (
    <section className="flex min-h-72 items-center justify-center rounded-md border border-slate-200 bg-white/80 p-8">
      <div className="w-full max-w-sm">
        <div className="h-5 w-40 rounded-md bg-slate-200" />
        <div className="mt-4 space-y-3">
          <div className="h-3 rounded-full bg-slate-200" />
          <div className="h-3 w-4/5 rounded-full bg-slate-200" />
          <div className="h-3 w-2/3 rounded-full bg-slate-200" />
        </div>
      </div>
    </section>
  );
}

function StatusText({ message, error }: { message: string; error: string }) {
  if (!message && !error) return <div className="hidden lg:block" />;
  return (
    <div
      className={`rounded-md border p-3 text-sm ${
        error
          ? "border-red-200 bg-red-50 text-red-900"
          : "border-cyan-200 bg-cyan-50 text-cyan-900"
      }`}
    >
      {error || message}
    </div>
  );
}

function pendingLabel(pending: PendingMap) {
  const active = Object.entries(pending).find(([, value]) => Boolean(value));
  if (!active) return "";

  const [id, label] = active;
  if (id === "order") return "Saving order...";
  if (id === "all") return "Refreshing all usage...";
  if (id === "state" && label === "export") return "Exporting state file...";
  if (id === "state" && label === "import") return "Importing state file...";
  if (id === "new") return "Adding account...";
  if (label === "login") return "Opening login...";
  if (label === "refresh") return "Refreshing account...";
  if (label === "watch") return "Opening watch refresh...";
  if (label === "rename") return "Saving account name...";
  if (label === "remove") return "Removing account...";
  return `${label ?? "Working"}...`;
}

function canStartDrag(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return true;
  return !target.closest(
    'button, input, textarea, select, a, [contenteditable="true"], [data-no-drag]'
  );
}

function visibleWindows(account: Account) {
  const windows = account.usage?.windows ?? [];
  if (account.usage?.tier === "paid") {
    const paidWindows = windows.filter(
      (window) => window.kind === "five_hour" || window.kind === "weekly"
    );
    return paidWindows.length ? paidWindows : windows;
  }
  const single = windows.find((window) => window.kind === "single");
  return single ? [single] : windows.slice(0, 1);
}

function formatWindow(window: UsageWindow) {
  if (window.percentRemaining !== undefined) {
    return `${window.percentRemaining}% remaining`;
  }
  if (window.remaining !== undefined && window.limit !== undefined) {
    return `${window.remaining} / ${window.limit} left`;
  }
  if (window.remaining !== undefined) return `${window.remaining} left`;
  if (window.limit !== undefined) return `${window.limit} limit`;
  return "Unknown";
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(value));
}

async function requestJson<T>(url: string, options: RequestInit = {}): Promise<T> {
  const isFormData = options.body instanceof FormData;
  const response = await fetch(url, {
    headers: isFormData
      ? options.headers
      : { "Content-Type": "application/json", ...(options.headers ?? {}) },
    ...options
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new HttpRequestError(
      typeof data.error === "string" ? data.error : "Request failed.",
      response.status
    );
  }
  return data as T;
}

async function requestBlob(url: string) {
  const response = await fetch(url);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new HttpRequestError(
      typeof data.error === "string" ? data.error : "Request failed.",
      response.status
    );
  }

  return {
    blob: await response.blob(),
    filename: filenameFromContentDisposition(response.headers.get("Content-Disposition"))
  };
}

function filenameFromContentDisposition(value: string | null) {
  const match = value?.match(/filename="?([^";]+)"?/i);
  return match?.[1] ?? "codex-usage-tracker.tcdx";
}

function downloadBlob(blob: Blob, filename: string) {
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(href);
}

class HttpRequestError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = "HttpRequestError";
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
