import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dndMocks = vi.hoisted(() => ({
  onDragEnd: undefined as ((event: { active: { id: string }; over: { id: string } | null }) => void) | undefined
}));

vi.mock("@dnd-kit/core", () => ({
  DndContext: ({ children, onDragEnd }: { children: ReactNode; onDragEnd: typeof dndMocks.onDragEnd }) => {
    dndMocks.onDragEnd = onDragEnd;
    return children;
  },
  KeyboardSensor: class KeyboardSensor {},
  PointerSensor: class PointerSensor {
    static activators = [];
  },
  TouchSensor: class TouchSensor {
    static activators = [];
  },
  closestCenter: vi.fn(),
  useSensor: vi.fn((sensor, options) => ({ sensor, options })),
  useSensors: vi.fn((...sensors) => sensors)
}));

vi.mock("@dnd-kit/sortable", () => ({
  SortableContext: ({ children }: { children: ReactNode }) => children,
  arrayMove: (items: unknown[], from: number, to: number) => {
    const copy = [...items];
    const [item] = copy.splice(from, 1);
    copy.splice(to, 0, item);
    return copy;
  },
  rectSortingStrategy: {},
  sortableKeyboardCoordinates: vi.fn(),
  useSortable: ({ id, disabled }: { id: string; disabled: boolean }) => ({
    attributes: { "data-sortable-id": id, "aria-disabled": disabled ? "true" : "false" },
    listeners: disabled ? undefined : { onPointerDown: vi.fn() },
    setNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isDragging: false
  })
}));

vi.mock("@dnd-kit/utilities", () => ({
  CSS: { Transform: { toString: vi.fn(() => undefined) } }
}));

import Dashboard from "../src/components/Dashboard";
import type { Account } from "../src/lib/types";

const paidAccount: Account = {
  id: "paid-1",
  name: "Work",
  createdAt: "2026-05-28T00:00:00.000Z",
  updatedAt: "2026-05-28T00:00:00.000Z",
  usage: {
    tier: "paid",
    status: "ok",
    source: "dom",
    fetchedAt: "2026-05-28T00:00:00.000Z",
    windows: [
      {
        kind: "five_hour",
        label: "5 hours",
        remaining: 12,
        limit: 30,
        resetAt: "2 hours",
        rawText: ""
      },
      {
        kind: "weekly",
        label: "1 week",
        remaining: 75,
        limit: 150,
        resetAt: "Jun 2",
        rawText: ""
      }
    ]
  }
};

const freeAccount: Account = {
  id: "free-1",
  name: "Personal",
  createdAt: "2026-05-28T00:00:00.000Z",
  updatedAt: "2026-05-28T00:00:00.000Z",
  usage: {
    tier: "free",
    status: "ok",
    source: "dom",
    fetchedAt: "2026-05-28T00:00:00.000Z",
    windows: [
      {
        kind: "single",
        label: "Free usage",
        remaining: 4,
        limit: 10,
        rawText: ""
      }
    ]
  }
};

beforeEach(() => {
  dndMocks.onDragEnd = undefined;
  vi.stubGlobal("fetch", vi.fn());
  vi.stubGlobal("confirm", vi.fn(() => true));
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn(() => "blob:state")
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: vi.fn()
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("dashboard", () => {
  it("shows empty state", async () => {
    mockFetch([{ accounts: [] }]);

    render(<Dashboard />);

    expect(await screen.findByText("No accounts yet")).toBeInTheDocument();
  });

  it("shows loading bar while accounts load", async () => {
    const accounts = deferred<Response>();
    vi.mocked(fetch).mockImplementation(async (input, options) => {
      if (input === "/api/accounts" && !options?.method) return accounts.promise;
      return jsonResponse({});
    });

    render(<Dashboard />);

    expect(screen.getByText("Loading accounts...")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Loading accounts..." })).toBeInTheDocument();

    await act(async () => {
      accounts.resolve(jsonResponse({ accounts: [] }));
      await accounts.promise;
    });

    expect(await screen.findByText("No accounts yet")).toBeInTheDocument();
  });

  it("renders paid and free cards", async () => {
    mockFetch([{ accounts: [paidAccount, freeAccount] }]);

    render(<Dashboard />);

    expect(await screen.findByText("Work")).toBeInTheDocument();
    expect(screen.getByText("Personal")).toBeInTheDocument();
    expect(screen.getByText("5 hours")).toBeInTheDocument();
    expect(screen.getByText("1 week")).toBeInTheDocument();
    expect(screen.getByText("12 / 30 left")).toBeInTheDocument();
    expect(screen.getByText("4 / 10 left")).toBeInTheDocument();
  });

  it("adds account and starts login", async () => {
    mockFetch([
      { accounts: [] },
      { account: { ...freeAccount, id: "new-1", name: "New" } },
      { account: { ...freeAccount, id: "new-1", name: "New" } }
    ]);

    render(<Dashboard />);

    await userEvent.click(await screen.findByRole("button", { name: "Add account" }));

    await waitFor(() => expect(screen.getByText("New")).toBeInTheDocument());
    expect(fetch).toHaveBeenCalledWith(
      "/api/accounts",
      expect.objectContaining({ method: "POST", body: "{}" })
    );
    expect(fetch).toHaveBeenCalledWith(
      "/api/accounts/new-1/login",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("does not block add account while one card refreshes", async () => {
    const refresh = deferred<Response>();
    vi.mocked(fetch).mockImplementation(async (input, options) => {
      if (input === "/api/accounts" && !options?.method) {
        return jsonResponse({ accounts: [paidAccount] });
      }
      if (input === "/api/accounts/paid-1/refresh") {
        return refresh.promise;
      }
      return jsonResponse({});
    });

    render(<Dashboard />);

    await userEvent.click((await screen.findAllByRole("button", { name: "Refresh usage" }))[0]);

    await waitFor(() => {
      expect(screen.getByText("Refreshing account...")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Add account" })).not.toBeDisabled();
      expect(document.querySelector('[data-sortable-id="paid-1"]')).toHaveAttribute(
        "aria-disabled",
        "true"
      );
    });

    await act(async () => {
      refresh.resolve(jsonResponse({ account: paidAccount }));
      await refresh.promise;
    });
  });

  it("reorders accounts optimistically and saves order", async () => {
    const orderSave = deferred<Response>();
    vi.mocked(fetch).mockImplementation(async (input, options) => {
      if (input === "/api/accounts" && !options?.method) {
        return jsonResponse({ accounts: [paidAccount, freeAccount] });
      }
      if (input === "/api/accounts/order") {
        expect(options).toMatchObject({
          method: "PATCH",
          body: JSON.stringify({ ids: ["free-1", "paid-1"] })
        });
        return orderSave.promise;
      }
      return jsonResponse({});
    });

    render(<Dashboard />);

    expect(await screen.findByText("Work")).toBeInTheDocument();
    expectTextOrder("Work", "Personal");

    act(() => {
      dndMocks.onDragEnd?.({ active: { id: "free-1" }, over: { id: "paid-1" } });
    });

    await waitFor(() => expectTextOrder("Personal", "Work"));
    expect(screen.getByText("Saving order...")).toBeInTheDocument();

    await act(async () => {
      orderSave.resolve(jsonResponse({ accounts: [freeAccount, paidAccount] }));
      await orderSave.promise;
    });

    expectTextOrder("Personal", "Work");
  });

  it("rolls account order back when save fails", async () => {
    const orderSave = deferred<Response>();
    vi.mocked(fetch).mockImplementation(async (input, options) => {
      if (input === "/api/accounts" && !options?.method) {
        return jsonResponse({ accounts: [paidAccount, freeAccount] });
      }
      if (input === "/api/accounts/order") return orderSave.promise;
      return jsonResponse({});
    });

    render(<Dashboard />);

    expect(await screen.findByText("Work")).toBeInTheDocument();
    act(() => {
      dndMocks.onDragEnd?.({ active: { id: "free-1" }, over: { id: "paid-1" } });
    });

    await waitFor(() => expectTextOrder("Personal", "Work"));

    await act(async () => {
      orderSave.resolve(
        jsonResponse({ error: "Could not save account order." }, { ok: false, status: 400 })
      );
      await orderSave.promise;
    });

    await waitFor(() => expectTextOrder("Work", "Personal"));
    expect(screen.getByText("Could not save account order.")).toBeInTheDocument();
  });

  it("opens watched refresh in visible browser mode", async () => {
    mockFetch([
      { accounts: [paidAccount] },
      { account: paidAccount }
    ]);

    render(<Dashboard />);

    await userEvent.click(await screen.findByRole("button", { name: "Watch refresh" }));

    expect(fetch).toHaveBeenCalledWith(
      "/api/accounts/paid-1/watch-refresh",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("renames account from card header", async () => {
    mockFetch([
      { accounts: [paidAccount] },
      { account: { ...paidAccount, name: "Main paid" } }
    ]);

    render(<Dashboard />);

    await userEvent.click(await screen.findByRole("button", { name: "Edit account name" }));
    const input = screen.getByRole("textbox", { name: "Account name" });
    await userEvent.clear(input);
    await userEvent.type(input, "Main paid");
    await userEvent.click(screen.getByRole("button", { name: "Save account name" }));

    await waitFor(() => expect(screen.getByText("Main paid")).toBeInTheDocument());
    expect(fetch).toHaveBeenCalledWith(
      "/api/accounts/paid-1",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ name: "Main paid" })
      })
    );
  });

  it("cancels account rename without saving", async () => {
    mockFetch([{ accounts: [paidAccount] }]);

    render(<Dashboard />);

    await userEvent.click(await screen.findByRole("button", { name: "Edit account name" }));
    const input = screen.getByRole("textbox", { name: "Account name" });
    await userEvent.clear(input);
    await userEvent.type(input, "Do not save");
    await userEvent.click(screen.getByRole("button", { name: "Cancel account name edit" }));

    expect(screen.getByText("Work")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("downloads exported state", async () => {
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);

    vi.mocked(fetch).mockImplementation(async (input) => {
      if (input === "/api/accounts") return jsonResponse({ accounts: [] });
      if (input === "/api/state/export") {
        return blobResponse(new Blob(["state"]), 'attachment; filename="state.tcdx"');
      }
      return jsonResponse({});
    });

    render(<Dashboard />);

    await userEvent.click(await screen.findByRole("button", { name: "Export" }));

    expect(fetch).toHaveBeenCalledWith("/api/state/export");
    expect(clickSpy).toHaveBeenCalled();
    await waitFor(() => {
      expect(
        screen.getByText("Exported .tcdx state file. Keep it private; it contains session data.")
      ).toBeInTheDocument();
    });
  });

  it("imports selected state file", async () => {
    const importedAccount = { ...freeAccount, id: "imported-1", name: "Imported" };

    vi.mocked(fetch).mockImplementation(async (input, options) => {
      if (input === "/api/accounts" && !options?.method) {
        return jsonResponse({ accounts: [] });
      }
      if (input === "/api/state/import") {
        expect(options).toMatchObject({ method: "POST" });
        expect(options?.body).toBeInstanceOf(FormData);
        return jsonResponse({
          summary: { accountsImported: 1 },
          accounts: [importedAccount]
        });
      }
      return jsonResponse({});
    });

    render(<Dashboard />);

    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).toBeTruthy();
    await userEvent.upload(input!, new File(["state"], "state.tcdx"));

    await waitFor(() => expect(screen.getByText("Imported")).toBeInTheDocument());
    expect(screen.getByText("Imported 1 accounts from .tcdx.")).toBeInTheDocument();
  });

  it("cancels import confirmation without uploading", async () => {
    vi.mocked(confirm).mockReturnValue(false);
    mockFetch([{ accounts: [] }]);

    render(<Dashboard />);

    expect(await screen.findByText("No accounts yet")).toBeInTheDocument();
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).toBeTruthy();
    await userEvent.upload(input!, new File(["state"], "state.tcdx"));

    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps stale card visible when refresh cannot find local account", async () => {
    vi.mocked(fetch).mockImplementation(async (input, options) => {
      if (input === "/api/accounts" && !options?.method) {
        return jsonResponse({ accounts: [paidAccount] });
      }
      if (input === "/api/accounts/paid-1/refresh") {
        return jsonResponse({ error: "Account not found." }, { ok: false, status: 404 });
      }
      return jsonResponse({});
    });

    render(<Dashboard />);

    expect(await screen.findByText("Work")).toBeInTheDocument();
    await userEvent.click((await screen.findAllByRole("button", { name: "Refresh usage" }))[0]);

    await waitFor(() => {
      expect(screen.getByText("Work")).toBeInTheDocument();
    });
    expect(screen.getAllByText("Account not found in local storage. Session card kept.")).toHaveLength(2);
  });
});

function mockFetch(payloads: unknown[]) {
  const responses = [...payloads];
  vi.mocked(fetch).mockImplementation(async () => {
    const payload = responses.shift();
    return jsonResponse(payload ?? {});
  });
}

function jsonResponse(
  payload: unknown,
  options: { ok?: boolean; status?: number } = {}
) {
  return {
    ok: options.ok ?? true,
    status: options.status ?? 200,
    json: async () => payload
  } as Response;
}

function blobResponse(blob: Blob, disposition: string) {
  return {
    ok: true,
    status: 200,
    blob: async () => blob,
    headers: new Headers({ "Content-Disposition": disposition })
  } as Response;
}

function expectTextOrder(first: string, second: string) {
  const firstElement = screen.getByText(first);
  const secondElement = screen.getByText(second);
  expect(
    firstElement.compareDocumentPosition(secondElement) & Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}
