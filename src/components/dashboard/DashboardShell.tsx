import { useEffect, useReducer, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type {
  BalanceBreakdownEntry,
  DefaultSplit,
  Entity,
  EnrichedTransaction,
  Participant,
  Registry,
  SpawnCandidate,
  TransactionPayment,
  User,
} from "../../lib/types";
import { cache, isHistoryCacheFresh } from "../../lib/cache";
import { isAuthFailure, redirectToLogin } from "../../lib/auth-client";
import { formatDate, t, type Locale } from "../../lib/i18n";
import Sidebar, { MobileMenuButton, useIsStandalone } from "./Sidebar";
import TransactionList from "./TransactionList";
import BalanceBreakdown from "./BalanceBreakdown";
import RecurringSpawn from "./RecurringSpawn";
import CortarButton from "./CortarButton";
import HistoryView, { type HistoryListData } from "../history/HistoryView";
import ExerciseDetailView, { type ExerciseDetailData } from "../history/ExerciseDetailView";
import Toaster from "../ui/Toaster";
import { dashboardReducer, type DashboardState, type RegistrySnapshot } from "./dashboard-store";
import { DashboardSkeleton } from "../ui/Skeleton";

export type DashboardView =
  | { kind: "active" }
  | { kind: "history" }
  | { kind: "exercise"; exerciseId: string };

/**
 * The /dashboard* hydration root. Hosts the active book, history list, and
 * individual cut detail inside one React tree so moving between them is an
 * instant client transition backed by IndexedDB, while keeping real URLs,
 * SSR direct loads, F5 reloads, and browser Back/Forward intact.
 */
interface DashboardShellProps {
  // Sidebar chrome (server data)
  registries: Registry[];
  userName: string;
  userInitials: string;
  userPro: User["pro"];
  isOwner: boolean;
  ownerRegistryIds: Set<string>;
  entities: Entity[];
  registryUsers: User[];
  defaultSplit: DefaultSplit | null;
  deletableRegistryIds: Set<string>;
  initialCollapsed: boolean;
  locale: Locale;
  showUpgrade: boolean;
  // Active-book content (server data — empty when SSR landed on history)
  transactions: EnrichedTransaction[];
  transactionPayments: TransactionPayment[];
  balance: number;
  currentUserId: string;
  spawnCandidates: SpawnCandidate[];
  balanceBreakdown: BalanceBreakdownEntry[];
  participants: Participant[];
  registryId: string;
  lastModified: string | null;
  /** The book's line for leftover cents, as the server keeps it. */
  remainderQueue: string[];
  hasTransactions: boolean;
  /** Initial view when SSR renders /dashboard/history or /dashboard/history/[id]. */
  initialView?: DashboardView;
  /** False when SSR rendered history without loading active transactions. */
  activeHydrated?: boolean;
  /** SSR payload for /dashboard/history. */
  initialHistory?: HistoryListData | null;
  /** SSR payload for /dashboard/history/[id]. */
  initialExerciseDetail?: ExerciseDetailData | null;
  /** True when /dashboard/history/[id] SSR found no exercise for that id. */
  initialExerciseNotFound?: boolean;
  /**
   * Demo mode (/demo): books come from `demoSnapshots` and every write stays
   * in memory — no API, no IndexedDB, no cookie.
   */
  isDemo?: boolean;
  /** Demo only: each seed book's snapshot, keyed by registry id. */
  demoSnapshots?: Record<string, RegistrySnapshot>;
  /** Laid over the content column (the demo mounts its tour button here). */
  children?: ReactNode;
}

function parseDashboardPathname(pathname: string): DashboardView | null {
  const trimmed = pathname.replace(/\/+$/, "");
  if (trimmed === "/dashboard") return { kind: "active" };
  if (trimmed === "/dashboard/history") return { kind: "history" };
  const match = /^\/dashboard\/history\/([^/]+)$/.exec(trimmed);
  if (match) return { kind: "exercise", exerciseId: decodeURIComponent(match[1]) };
  return null;
}

function isPlainLeftClick(e: MouseEvent<HTMLAnchorElement>): boolean {
  return !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0;
}

export default function DashboardShell(props: DashboardShellProps) {
  const [state, dispatch] = useReducer(dashboardReducer, props, initialReducerArg);
  const initialView: DashboardView = props.initialView ?? { kind: "active" };
  const [view, setView] = useState<DashboardView>(initialView);
  const [activeHydrated, setActiveHydrated] = useState<boolean>(props.activeHydrated ?? true);

  // Per-book history list and immutable cut details kept in memory so moving
  // back and forth inside the session is literally a 0 ms synchronous read,
  // with IndexedDB backing it across sessions/reloads.
  const historyMemRef = useRef<Record<string, HistoryListData>>(
    props.initialHistory ? { [props.initialHistory.registryId]: props.initialHistory } : {},
  );
  const detailMemRef = useRef<Record<string, ExerciseDetailData>>(
    props.initialExerciseDetail
      ? { [props.initialExerciseDetail.exercise.id]: props.initialExerciseDetail }
      : {},
  );

  const [historyData, setHistoryData] = useState<HistoryListData | null>(
    props.initialHistory ?? null,
  );
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState(false);

  const [exerciseDetail, setExerciseDetail] = useState<ExerciseDetailData | null>(
    props.initialExerciseDetail ?? null,
  );
  const [exerciseLoading, setExerciseLoading] = useState(false);
  const [exerciseNotFound, setExerciseNotFound] = useState(props.initialExerciseNotFound ?? false);

  // Staleness guards for async flows.
  const switchGen = useRef(0);
  const historyGen = useRef(0);
  const detailGen = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;
  const viewRef = useRef(view);
  viewRef.current = view;
  const activeHydratedRef = useRef(activeHydrated);
  activeHydratedRef.current = activeHydrated;
  const [switching, setSwitching] = useState(false);

  const isPro = !props.showUpgrade;

  // Demo: the last state of every book visited this session.
  const demoVisited = useRef<Record<string, RegistrySnapshot | undefined>>({});

  /** Apply a registry snapshot after any await, unless a newer switch won. */
  function applySnapshot(snapshot: RegistrySnapshot) {
    dispatch({ type: "APPLY_SNAPSHOT", snapshot });
  }

  function updateDocumentTitle(nextView: DashboardView, detail?: ExerciseDetailData | null) {
    if (typeof document === "undefined" || props.isDemo) return;
    if (nextView.kind === "active") {
      document.title = "A la par - Dashboard";
    } else if (nextView.kind === "history") {
      document.title = t(props.locale, "history.page_title");
    } else if (detail) {
      const monthYear = formatDate(detail.exercise.endDate, props.locale, {
        month: "long",
        year: "numeric",
        day: undefined,
      });
      document.title = t(props.locale, "history.cut_page_title", { monthYear });
    }
  }

  /**
   * Ensure the active dashboard data is loaded when returning from an SSR
   * history/detail page where active transactions were skipped on initial load.
   */
  async function loadActiveIfNeeded(registryId: string) {
    if (activeHydratedRef.current || props.isDemo || !registryId) return;
    const gen = ++switchGen.current;

    if (typeof globalThis.indexedDB !== "undefined") {
      const cached = await cache.getRegistrySnapshot(registryId).catch(() => undefined);
      if (gen !== switchGen.current) return;
      if (cached && cached.transactions && cached.entities) {
        setSwitching(false);
        setActiveHydrated(true);
        applySnapshot({
          registryId,
          transactions: cached.transactions,
          transactionPayments: cached.transactionPayments as TransactionPayment[] | undefined,
          balance: cached.balance,
          balanceEntries: cached.balanceEntries as BalanceBreakdownEntry[],
          users: cached.users as Participant[],
          currentUserId: cached.currentUserId,
          defaultSplit: cached.defaultSplit as DefaultSplit | null,
          spawnCandidates: cached.spawnCandidates as SpawnCandidate[],
          entityIds: cached.entityIds ?? [],
          entities: cached.entities,
          lastModified: cached.lastModified,
          remainderQueue: cached.remainderQueue ?? [],
        });
        void validateCacheInBackground(registryId, cached.lastModified, gen);
        return;
      }
    }

    setSwitching(true);
    try {
      const res = await fetch(`/api/dashboard?registryId=${registryId}`, { cache: "no-store" });
      if (gen !== switchGen.current) return;
      if (isAuthFailure(res)) {
        redirectToLogin();
        return;
      }
      if (!res.ok) throw new Error();
      const data = (await res.json()) as RegistrySnapshot;
      setSwitching(false);
      setActiveHydrated(true);
      applySnapshot({ ...data, registryId });
    } catch {
      if (gen !== switchGen.current) return;
      setSwitching(false);
      globalThis.location.href = "/dashboard";
    }
  }

  /**
   * Cache-first history loader:
   * 1. Memory hit or IndexedDB hit → 0 ms render.
   * 2. If `lastModified` and `isPro` match the active book → 0 Cloudflare calls.
   * 3. Otherwise revalidates `/api/exercises?registryId=...` in the background
   *    (or shows a skeleton if nothing was cached yet).
   */
  async function loadHistoryForRegistry(registryId: string, forceNetwork = false) {
    if (!registryId || props.isDemo) return;
    const gen = ++historyGen.current;
    setHistoryError(false);

    const liveLastModified = stateRef.current.lastModified;
    let cached: HistoryListData | undefined = historyMemRef.current[registryId];

    if (cached) {
      setHistoryData(cached);
    } else if (typeof globalThis.indexedDB !== "undefined") {
      const fromDb = await cache.getHistoryList(registryId).catch(() => undefined);
      if (gen !== historyGen.current) return;
      if (fromDb) {
        cached = {
          registryId: fromDb.registryId,
          lastModified: fromDb.lastModified,
          isPro: fromDb.isPro,
          exercises: fromDb.exercises,
          personalTotals: fromDb.personalTotals,
          lockedCount: fromDb.lockedCount,
        };
        historyMemRef.current[registryId] = cached;
        setHistoryData(cached);
      }
    }

    if (
      !forceNetwork &&
      cached &&
      isHistoryCacheFresh({ ...cached, cachedAt: 0 }, liveLastModified, isPro)
    ) {
      setHistoryLoading(false);
      return;
    }

    if (!cached) {
      setHistoryData(null);
      setHistoryLoading(true);
    }

    try {
      const res = await fetch(`/api/exercises?registryId=${encodeURIComponent(registryId)}`, {
        cache: "no-store",
      });
      if (gen !== historyGen.current) return;
      if (isAuthFailure(res)) {
        redirectToLogin();
        return;
      }
      if (!res.ok) throw new Error();
      const fresh = (await res.json()) as HistoryListData;
      if (gen !== historyGen.current) return;
      historyMemRef.current[registryId] = fresh;
      setHistoryData(fresh);
      setHistoryLoading(false);
      setHistoryError(false);
      if (typeof globalThis.indexedDB !== "undefined") {
        void cache.setHistoryList(fresh).catch(() => {});
      }
    } catch {
      if (gen !== historyGen.current) return;
      setHistoryLoading(false);
      if (!cached) setHistoryError(true);
    }
  }

  /**
   * Immutable closed-cut loader:
   * Closed exercises never change, so once cached in memory or IndexedDB,
   * opening a past cut makes 0 calls to Cloudflare forever (until logout).
   */
  async function loadExerciseDetail(exerciseId: string, registryId: string) {
    if (props.isDemo) return;
    const gen = ++detailGen.current;
    setExerciseNotFound(false);

    const inMem = detailMemRef.current[exerciseId];
    if (inMem) {
      setExerciseDetail(inMem);
      setExerciseLoading(false);
      updateDocumentTitle({ kind: "exercise", exerciseId }, inMem);
      return;
    }

    if (typeof globalThis.indexedDB !== "undefined" && registryId) {
      const fromDb = await cache.getExerciseDetail(registryId, exerciseId).catch(() => undefined);
      if (gen !== detailGen.current) return;
      if (fromDb) {
        const detail: ExerciseDetailData = {
          exercise: fromDb.exercise,
          transactions: fromDb.transactions,
          participants: fromDb.participants,
          personalTotal: fromDb.personalTotal,
        };
        detailMemRef.current[exerciseId] = detail;
        setExerciseDetail(detail);
        setExerciseLoading(false);
        updateDocumentTitle({ kind: "exercise", exerciseId }, detail);
        return;
      }
    }

    setExerciseDetail(null);
    setExerciseLoading(true);
    try {
      const res = await fetch(`/api/exercises/${encodeURIComponent(exerciseId)}/transactions`, {
        cache: "no-store",
      });
      if (gen !== detailGen.current) return;
      if (isAuthFailure(res)) {
        redirectToLogin();
        return;
      }
      if (res.status === 404) {
        setExerciseLoading(false);
        setExerciseNotFound(true);
        return;
      }
      if (!res.ok) throw new Error();
      const fresh = (await res.json()) as ExerciseDetailData;
      if (gen !== detailGen.current) return;
      detailMemRef.current[exerciseId] = fresh;
      setExerciseDetail(fresh);
      setExerciseLoading(false);
      updateDocumentTitle({ kind: "exercise", exerciseId }, fresh);
      if (typeof globalThis.indexedDB !== "undefined") {
        void cache
          .setExerciseDetail({
            registryId: fresh.exercise.registry_id,
            exerciseId: fresh.exercise.id,
            exercise: fresh.exercise,
            transactions: fresh.transactions,
            participants: fresh.participants,
            personalTotal: fresh.personalTotal,
          })
          .catch(() => {});
      }
    } catch {
      if (gen !== detailGen.current) return;
      setExerciseLoading(false);
      setExerciseNotFound(true);
    }
  }

  function applyView(nextView: DashboardView, pushUrl?: string) {
    if (pushUrl && typeof globalThis.history !== "undefined") {
      globalThis.history.pushState(null, "", pushUrl);
    }
    setView(nextView);
    updateDocumentTitle(nextView);

    const rid = stateRef.current.registryId;
    if (nextView.kind === "active") {
      void loadActiveIfNeeded(rid);
    } else if (nextView.kind === "history") {
      void loadHistoryForRegistry(rid);
    } else {
      void loadExerciseDetail(nextView.exerciseId, rid);
    }
  }

  function handleOpenHistory(e: MouseEvent<HTMLAnchorElement>) {
    if (props.isDemo || !isPlainLeftClick(e)) return;
    e.preventDefault();
    applyView({ kind: "history" }, "/dashboard/history");
  }

  function handleBackToActive(e: MouseEvent<HTMLAnchorElement>) {
    if (props.isDemo || !isPlainLeftClick(e)) return;
    e.preventDefault();
    applyView({ kind: "active" }, "/dashboard");
  }

  function handleOpenExercise(e: MouseEvent<HTMLAnchorElement>, exerciseId: string) {
    if (props.isDemo || !isPlainLeftClick(e)) return;
    e.preventDefault();
    applyView({ kind: "exercise", exerciseId }, `/dashboard/history/${exerciseId}`);
  }

  function handleBackToHistory(e: MouseEvent<HTMLAnchorElement>) {
    if (props.isDemo || !isPlainLeftClick(e)) return;
    e.preventDefault();
    applyView({ kind: "history" }, "/dashboard/history");
  }

  async function switchRegistry(id: string) {
    const leavingHistory = viewRef.current.kind !== "active";
    if (id === stateRef.current.registryId && activeHydratedRef.current) {
      if (leavingHistory) {
        applyView({ kind: "active" }, "/dashboard");
      }
      return;
    }

    if (props.isDemo) {
      const current = stateRef.current;
      demoVisited.current[current.registryId] = snapshotOf(current);
      dispatch({
        type: "APPLY_SNAPSHOT",
        snapshot: demoVisited.current[id] ??
          props.demoSnapshots?.[id] ?? {
            registryId: id,
            transactions: [],
            transactionPayments: [],
            balance: 0,
            balanceEntries: [],
            users: current.users.filter((u) => u.id === props.currentUserId),
            currentUserId: props.currentUserId,
            defaultSplit: null,
            spawnCandidates: [],
            entityIds: [],
            entities: [],
            lastModified: null,
            remainderQueue: [],
          },
      });
      return;
    }

    if (leavingHistory) {
      setView({ kind: "active" });
      if (typeof globalThis.history !== "undefined") {
        globalThis.history.pushState(null, "", "/dashboard");
      }
      updateDocumentTitle({ kind: "active" });
    }

    const gen = ++switchGen.current;
    cache.setLastActiveRegistry(id).catch(() => {});

    const cached = await cache.getRegistrySnapshot(id).catch(() => undefined);
    if (gen !== switchGen.current) return;

    if (cached && cached.transactions && cached.entities) {
      setSwitching(false);
      setActiveHydrated(true);
      // The IndexedDB snapshot stores dates as ISO strings; the reducer
      // re-coerces them on apply.
      applyRegistrySwitch({
        registryId: id,
        transactions: cached.transactions,
        transactionPayments: cached.transactionPayments as TransactionPayment[] | undefined,
        balance: cached.balance,
        balanceEntries: cached.balanceEntries as BalanceBreakdownEntry[],
        users: cached.users as Participant[],
        currentUserId: cached.currentUserId,
        defaultSplit: cached.defaultSplit as DefaultSplit | null,
        spawnCandidates: cached.spawnCandidates as SpawnCandidate[],
        entityIds: cached.entityIds ?? [],
        entities: cached.entities,
        lastModified: cached.lastModified,
        remainderQueue: cached.remainderQueue ?? [],
      });

      void validateCacheInBackground(id, cached.lastModified, gen);
      return;
    }

    setSwitching(true);
    try {
      const res = await fetch(`/api/dashboard?registryId=${id}`, {
        cache: "no-store",
      });
      if (gen !== switchGen.current) return;
      if (isAuthFailure(res)) {
        redirectToLogin();
        return;
      }
      if (!res.ok) throw new Error();
      const data = (await res.json()) as RegistrySnapshot;
      setSwitching(false);
      setActiveHydrated(true);
      applyRegistrySwitch({ ...data, registryId: id });
    } catch {
      if (gen !== switchGen.current) return;
      setSwitching(false);
      globalThis.location.href = "/dashboard";
    }
  }

  function applyRegistrySwitch(snapshot: RegistrySnapshot) {
    applySnapshot(snapshot);
  }

  function handleEntitiesChanged(entities: Entity[]) {
    if (props.isDemo) {
      const { users, entityIds, registryId } = stateRef.current;
      dispatch({ type: "SET_ENTITIES", entities });
      dispatch({
        type: "APPLY_SNAPSHOT",
        snapshot: {
          registryId,
          users: [
            ...users.filter((u) => !entityIds.has(u.id)),
            ...entities.map(({ id, name, color }) => ({ id, name, color })),
          ],
        },
      });
      return;
    }
    dispatch({ type: "SET_ENTITIES", entities });
  }

  async function validateCacheInBackground(
    registryId: string,
    cachedLastModified: string | null,
    gen: number,
  ) {
    try {
      const stampRes = await fetch(`/api/stamp/${registryId}`, {
        method: "POST",
        cache: "no-store",
      });
      if (gen !== switchGen.current) return;
      if (!stampRes.ok) return;
      const { lastModified } = (await stampRes.json()) as {
        lastModified: string | null;
      };

      // Null stamp = version unknown → always refetch, never "in sync".
      if (lastModified && lastModified === cachedLastModified) return;

      const dashRes = await fetch(`/api/dashboard?registryId=${registryId}`, {
        cache: "no-store",
      });
      if (gen !== switchGen.current) return;
      if (!dashRes.ok) return;
      const data = (await dashRes.json()) as RegistrySnapshot;
      applyRegistrySwitch({ ...data, registryId, lastModified });
    } catch {
      /* background validation failure is non-critical */
    }
  }

  // Browser / Android Back & Forward navigation between /dashboard,
  // /dashboard/history, and /dashboard/history/[id] — instant, zero reloads.
  useEffect(() => {
    if (props.isDemo) return;
    function onPopState() {
      const parsed = parseDashboardPathname(globalThis.location.pathname);
      if (parsed) {
        applyView(parsed);
      }
    }
    globalThis.addEventListener("popstate", onPopState);
    return () => globalThis.removeEventListener("popstate", onPopState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.isDemo]);

  // On mount: drop IndexedDB snapshots for deleted registries, seed IndexedDB
  // with any SSR history/detail payload, and (on /dashboard only) restore the
  // last active registry from IndexedDB.
  useEffect(() => {
    if (props.isDemo) return;
    if (typeof globalThis.indexedDB === "undefined") return;
    cache.cleanOrphanedEntries(props.registries.map((r) => r.id)).catch(() => {});

    if (props.initialHistory) {
      void cache.setHistoryList(props.initialHistory).catch(() => {});
    }
    if (props.initialExerciseDetail) {
      void cache
        .setExerciseDetail({
          registryId: props.initialExerciseDetail.exercise.registry_id,
          exerciseId: props.initialExerciseDetail.exercise.id,
          exercise: props.initialExerciseDetail.exercise,
          transactions: props.initialExerciseDetail.transactions,
          participants: props.initialExerciseDetail.participants,
          personalTotal: props.initialExerciseDetail.personalTotal,
        })
        .catch(() => {});
    }

    if (initialView.kind === "active") {
      void cache
        .getLastActiveRegistry()
        .then((cachedId) => {
          if (
            cachedId &&
            cachedId !== props.registryId &&
            props.registries.some((r) => r.id === cachedId)
          ) {
            void switchRegistry(cachedId);
          }
        })
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasMultipleParticipants = state.users.length + state.entities.length > 1;

  // The sidebar owns the mobile drawer; this is how a trigger rendered here
  // reaches it.
  const openMobileMenu = useRef<(() => void) | null>(null);
  const isStandalone = useIsStandalone();

  const menuInHeader = props.isDemo === true && hasMultipleParticipants;

  const balance = (
    <BalanceBreakdown
      balance={state.balance}
      entries={state.balanceEntries}
      users={state.users}
      locale={props.locale}
    />
  );

  const isActiveView = view.kind === "active";

  return (
    <div className="flex h-screen overflow-hidden">
      <Sidebar
        registries={props.registries}
        activeRegistryId={state.registryId}
        userName={props.userName}
        userInitials={props.userInitials}
        userPro={props.userPro}
        isOwner={props.isOwner}
        ownerRegistryIds={props.ownerRegistryIds}
        entities={state.entities}
        registryUsers={props.registryUsers}
        defaultSplit={props.defaultSplit}
        deletableRegistryIds={props.deletableRegistryIds}
        initialCollapsed={props.initialCollapsed}
        locale={props.locale}
        showUpgrade={props.showUpgrade}
        onMobileMenu={props.isDemo ? (open) => (openMobileMenu.current = open) : undefined}
        floatingTrigger={!menuInHeader}
        isDemo={props.isDemo}
        onRegistrySwitch={switchRegistry}
        onEntitiesChanged={handleEntitiesChanged}
      />

      {/* Active dashboard column: kept mounted (via `hidden`) once hydrated so
          returning from History is 0 ms, preserves scroll/search, and never
          remounts TransactionList or triggers extra version polls. */}
      {activeHydrated && (
        <div className={isActiveView ? "flex-1 flex flex-col min-w-0 relative" : "hidden"}>
          {switching ? (
            <DashboardSkeleton />
          ) : (
            <>
              {hasMultipleParticipants && (
                <header className="p-4 sm:p-6 bg-[#0a0a0a] border-b border-white/10 flex justify-between items-center gap-2">
                  {menuInHeader ? (
                    <div className="flex items-center gap-2 min-w-0">
                      <MobileMenuButton
                        inHeader
                        label={t(props.locale, "sidebar.menu")}
                        hidden={isStandalone}
                        onClick={() => openMobileMenu.current?.()}
                      />
                      {balance}
                    </div>
                  ) : (
                    balance
                  )}
                  <div className="flex flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-4 shrink-0">
                    <div className="flex items-center gap-2 sm:gap-4">
                      <RecurringSpawn
                        candidates={state.spawnCandidates}
                        registryId={state.registryId}
                        locale={props.locale}
                      />
                      {props.isDemo ? (
                        <a
                          href="/"
                          className="p-3 bg-white/10 hover:bg-white/15 border border-white/15 transition-colors rounded-custom text-gray-300"
                          title={t(props.locale, "shell.home_title")}
                          aria-label={t(props.locale, "shell.home_title")}
                        >
                          <svg
                            className="w-6 h-6"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                          >
                            <path
                              d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth="2"
                            />
                          </svg>
                        </a>
                      ) : (
                        <a
                          href="/dashboard/history"
                          onClick={handleOpenHistory}
                          className="p-3 bg-white/10 hover:bg-white/15 border border-white/15 transition-colors rounded-custom text-gray-300"
                          title={t(props.locale, "shell.history_title")}
                          aria-label={t(props.locale, "shell.history_title")}
                        >
                          <svg
                            className="w-6 h-6"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                          >
                            <path
                              d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth="2"
                            />
                          </svg>
                        </a>
                      )}
                    </div>
                    <CortarButton
                      hasTransactions={state.transactions.length > 0}
                      registryId={state.registryId}
                      locale={props.locale}
                      isDemo={props.isDemo}
                    />
                  </div>
                </header>
              )}
              <TransactionList
                state={state}
                dispatch={dispatch}
                isDemo={props.isDemo}
                locale={props.locale}
              />
            </>
          )}
          {props.children}
        </div>
      )}

      {/* Returning to /dashboard from a direct SSR /dashboard/history load before
          IndexedDB or /api/dashboard resolves. */}
      {!activeHydrated && isActiveView && (
        <div className="flex-1 flex flex-col min-w-0 relative">
          <DashboardSkeleton />
        </div>
      )}

      {view.kind === "history" && (
        <HistoryView
          locale={props.locale}
          registryId={state.registryId}
          data={historyData}
          loading={historyLoading}
          error={historyError}
          onRetry={() => void loadHistoryForRegistry(state.registryId, true)}
          onBack={handleBackToActive}
          onOpenExercise={handleOpenExercise}
        />
      )}

      {view.kind === "exercise" && (
        <ExerciseDetailView
          locale={props.locale}
          currentUserId={state.currentUserId}
          data={exerciseDetail}
          loading={exerciseLoading}
          notFound={exerciseNotFound}
          onBack={handleBackToHistory}
        />
      )}

      <Toaster />
    </div>
  );
}

/** Seed the reducer from the server-rendered props. */
function initialReducerArg(props: DashboardShellProps): DashboardState {
  return {
    registryId: props.registryId,
    transactions: props.transactions,
    transactionPayments: props.transactionPayments,
    users: props.participants,
    currentUserId: props.currentUserId,
    balance: props.balance,
    balanceEntries: props.balanceBreakdown,
    defaultSplit: props.defaultSplit,
    spawnCandidates: props.spawnCandidates,
    lastModified: props.lastModified,
    remainderQueue: props.remainderQueue,
    entityIds: new Set(props.entities.map((e) => e.id)),
    entities: props.entities,
  };
}

/** Snapshot of the currently displayed book, used by demo mode on switch. */
function snapshotOf(s: DashboardState): RegistrySnapshot {
  return {
    registryId: s.registryId,
    transactions: s.transactions,
    transactionPayments: s.transactionPayments,
    balance: s.balance,
    balanceEntries: s.balanceEntries,
    users: s.users,
    currentUserId: s.currentUserId,
    defaultSplit: s.defaultSplit,
    spawnCandidates: s.spawnCandidates,
    entityIds: [...s.entityIds],
    entities: s.entities,
    lastModified: s.lastModified,
    remainderQueue: s.remainderQueue,
  };
}
