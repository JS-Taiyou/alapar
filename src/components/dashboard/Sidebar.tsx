import { useEffect, useMemo, useRef, useState } from "react";
import type { DefaultSplit, Entity, Registry, User } from "../../lib/types";
import { cache } from "../../lib/cache";
import { clearSupabaseBrowserStorage } from "../../lib/auth-storage";
import EntityManager from "./EntityManager";
import DefaultSplitConfig from "./DefaultSplitConfig";
import LocaleToggle from "../ui/LocaleToggle";
import ThemeToggle from "../ui/ThemeToggle";
import UpgradeButton from "../ui/UpgradeButton";
import Modal from "../ui/Modal";
import ProBadge from "../ui/ProBadge";
import { showUpgradeToast } from "../ui/toast-store";
import { t as translate, type Locale } from "../../lib/i18n";

interface SidebarProps {
  registries: Registry[];
  activeRegistryId: string;
  userName: string;
  userInitials: string;
  /** The current user's personal Pro status (drives the crown by the name). */
  userPro: User["pro"];
  isOwner: boolean;
  ownerRegistryIds: Set<string>;
  entities: Entity[];
  registryUsers: User[];
  defaultSplit: DefaultSplit | null;
  deletableRegistryIds: Set<string>;
  initialCollapsed?: boolean;
  locale?: Locale;
  /** Show the "Upgrade to Pro" CTA (free-plan active registry only). */
  showUpgrade?: boolean;
  /**
   * Registry switch, owned by the dashboard shell (cache + fetch + state
   * apply). Absent on server-rendered pages (history): switching there
   * records the choice and lands on /dashboard instead.
   */
  onRegistrySwitch?: (id: string) => void;
  /** Entity-list updates propagated to the owning store (shell mode only). */
  onEntitiesChanged?: (entities: Entity[], lastModified?: string | null) => void;
  /**
   * Demo mode (/demo): there is no session behind the sidebar. Logout,
   * invite and the default-split config are not rendered; rename and "new
   * book" stay in memory; the collapsed state is not persisted to the cookie.
   */
  isDemo?: boolean;
  /**
   * Hands the owner a function that opens the mobile drawer, so it can render
   * the trigger itself (`MobileMenuButton`) inside its header. The owner sets
   * `floatingTrigger` for as long as it has no header to host the trigger, so
   * the floating button still shows there.
   */
  onMobileMenu?: (open: () => void) => void;
  floatingTrigger?: boolean;
}

const REGISTRY_COLORS = ["#3b82f6", "#22c55e", "#f97316", "#a855f7", "#ef4444", "#14b8a6"];

/**
 * Stable color per registry: a deterministic hash of its ID. List-index
 * coloring made colors SWAP when the active registry jumped to the top of
 * the sort — the same button turned different colors between clicks. The
 * hash keeps a registry's color constant forever, across sessions and
 * devices, with nothing stored.
 */
function registryColor(id: string): string {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return REGISTRY_COLORS[Math.abs(hash) % REGISTRY_COLORS.length];
}

/** True once the app is known to run as an installed PWA (no browser chrome). */
export function useIsStandalone(): boolean {
  const [standalone, setStandalone] = useState(false);
  useEffect(() => {
    setStandalone(
      globalThis.matchMedia("(display-mode: standalone)").matches ||
        (navigator as unknown as { standalone?: boolean }).standalone === true,
    );
  }, []);
  return standalone;
}

/**
 * The button that opens the mobile drawer. Hidden from md up (the rail is
 * always on screen) and in the installed PWA, where a swipe opens the drawer.
 *
 * It floats over the bottom-left corner by default. Where there is room, the
 * owner renders it with `inHeader` instead — putting it beside the balance —
 * using the opener Sidebar hands over through `onMobileMenu`.
 */
export function MobileMenuButton(props: {
  onClick: () => void;
  label: string;
  inHeader?: boolean;
  hidden?: boolean;
}) {
  return (
    <button
      type="button"
      data-tour="sidebar-open"
      aria-label={props.label}
      onClick={props.onClick}
      className={`${
        props.inHeader
          ? "md:hidden shrink-0 p-3 bg-[var(--color-hover-strong)] hover:bg-[var(--color-hover-strong)] border border-[var(--color-border-custom)] transition-colors rounded-custom text-[var(--color-text-secondary)]"
          : "md:hidden fixed bottom-20 left-4 z-40 w-12 h-12 bg-surface border border-border-custom rounded-full text-[var(--color-text)] shadow-lg flex items-center justify-center hover:bg-[var(--color-hover-strong)] active:scale-95 transition-all"
      } ${props.hidden ? "hidden" : ""}`}
    >
      <svg
        className={props.inHeader ? "w-6 h-6" : "w-5 h-5"}
        fill="none"
        stroke="currentColor"
        viewBox="0 0 24 24"
      >
        <path
          d="M4 6h16M4 12h16M4 18h16"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
        />
      </svg>
    </button>
  );
}

export default function Sidebar(props: SidebarProps) {
  const t = (key: string, params?: Record<string, string | number>) =>
    translate(props.locale ?? "es", key, params);
  const [registries, setRegistries] = useState(props.registries);
  const [collapsed, setCollapsed] = useState(props.initialCollapsed ?? false);
  const [mobileOpen, setMobileOpenState] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const isStandalone = useIsStandalone();
  const [dragOffset, setDragOffsetState] = useState<number | null>(null);
  const SIDEBAR_WIDTH = 288;

  // Local entity-list mirror: seeded from props (the shell's store, or the
  // server render on standalone pages) and kept fresh through the
  // EntityManager announcements below.
  const [entityList, setEntityList] = useState(props.entities);
  useEffect(() => {
    setEntityList(props.entities);
  }, [props.entities]);

  function handleEntitiesChanged(announcement: Entity[] | null, lastModified?: string | null) {
    if (announcement) {
      setEntityList(announcement);
      props.onEntitiesChanged?.(announcement, lastModified);
      return;
    }
    // Fallback recovery if a caller explicitly requests a server refresh.
    const rid = activeRegistryId;
    if (!rid) return;
    fetch(`/api/entities?registryId=${rid}`)
      .then((res) => (res.ok ? (res.json() as Promise<Entity[]>) : null))
      .then((data) => {
        if (!data) return;
        setEntityList(data);
        props.onEntitiesChanged?.(data);
      })
      .catch(() => {
        // ignore
      });
  }

  const [inviteLoading, setInviteLoading] = useState(false);
  const [inviteCode, setInviteCode] = useState("");
  const [inviteError, setInviteError] = useState("");
  const [copied, setCopied] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [showSplitConfig, setShowSplitConfig] = useState<string | null>(null);
  const [entitiesOpen, setEntitiesOpen] = useState(false);
  const [showNewRegistry, setShowNewRegistry] = useState(false);
  const [newRegistryName, setNewRegistryName] = useState("");
  const [newRegistryLoading, setNewRegistryLoading] = useState(false);
  const [newRegistryPendingId, setNewRegistryPendingId] = useState<string | null>(null);

  // The touch handlers below read/write these from long-lived listeners;
  // refs keep the listeners current without re-registering them.
  const mobileOpenRef = useRef(mobileOpen);
  function setMobileOpen(v: boolean) {
    mobileOpenRef.current = v;
    setMobileOpenState(v);
  }
  const dragOffsetRef = useRef<number | null>(null);
  function setDragOffset(v: number | null) {
    dragOffsetRef.current = v;
    setDragOffsetState(v);
  }

  const switchRegistry = props.onRegistrySwitch
    ? props.onRegistrySwitch
    : (id: string) => {
        // Standalone sidebar (server-rendered pages): remember the choice and
        // land on the dashboard, whose shell picks the registry up.
        cache.setLastActiveRegistry(id).catch(() => {});
        globalThis.location.assign("/dashboard");
      };

  const activeRegistryId = props.activeRegistryId;

  useEffect(() => {
    let touchStartX = 0;
    let touchStartY = 0;
    let touchStartTime = 0;
    let twoFingerActive = false;
    let dragging = false;

    const SWIPE_THRESHOLD = 80;
    const MAX_VERTICAL_RATIO = 0.5;
    const SETTLE_RATIO = 0.4;

    function getX(e: TouchEvent): number {
      if (e.touches.length >= 2) {
        return (e.touches[0].clientX + e.touches[1].clientX) / 2;
      }
      return e.changedTouches.length > 0 ? e.changedTouches[0].clientX : e.touches[0].clientX;
    }

    function getY(e: TouchEvent): number {
      if (e.touches.length >= 2) {
        return (e.touches[0].clientY + e.touches[1].clientY) / 2;
      }
      return e.changedTouches.length > 0 ? e.changedTouches[0].clientY : e.touches[0].clientY;
    }

    function onTouchStart(e: TouchEvent) {
      if (globalThis.innerWidth >= 768) return;
      dragging = false;

      if (e.touches.length === 2) {
        twoFingerActive = true;
        touchStartX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        touchStartY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        touchStartTime = Date.now();
        dragging = true;
      } else if (e.touches.length === 1 && isStandalone) {
        twoFingerActive = false;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        touchStartTime = Date.now();
        dragging = true;
      }
    }

    function onTouchMove(e: TouchEvent) {
      if (!dragging) return;
      if (globalThis.innerWidth >= 768) {
        dragging = false;
        setDragOffset(null);
        return;
      }
      if (twoFingerActive && e.touches.length < 2) {
        dragging = false;
        setDragOffset(null);
        return;
      }

      const currentX = getX(e);
      const currentY = getY(e);
      const dx = currentX - touchStartX;
      const dy = Math.abs(currentY - touchStartY);
      if (dy / (Math.abs(dx) + 1) > MAX_VERTICAL_RATIO) {
        dragging = false;
        setDragOffset(null);
        return;
      }

      if (!mobileOpenRef.current) {
        if (dx > 0) {
          setDragOffset(Math.min(dx, SIDEBAR_WIDTH));
        }
      } else {
        if (dx < 0) {
          setDragOffset(SIDEBAR_WIDTH + Math.max(dx, -SIDEBAR_WIDTH));
        } else {
          setDragOffset(SIDEBAR_WIDTH);
        }
      }
    }

    function onTouchEnd(e: TouchEvent) {
      if (!dragging) return;
      dragging = false;
      const isMobile = globalThis.innerWidth < 768;
      if (!isMobile) {
        setDragOffset(null);
        return;
      }

      const dt = Date.now() - touchStartTime;
      const endX = getX(e);
      const endY = getY(e);
      const dx = endX - touchStartX;
      const dy = Math.abs(endY - touchStartY);

      twoFingerActive = false;

      if (dt > 800 || dy / (Math.abs(dx) + 1) > MAX_VERTICAL_RATIO) {
        setDragOffset(null);
        return;
      }

      if (!mobileOpenRef.current) {
        const offset = dragOffsetRef.current ?? 0;
        if (dx > SWIPE_THRESHOLD || offset > SIDEBAR_WIDTH * SETTLE_RATIO) {
          setMobileOpen(true);
        }
      } else {
        const offset = dragOffsetRef.current ?? SIDEBAR_WIDTH;
        if (dx < -SWIPE_THRESHOLD || offset < SIDEBAR_WIDTH * (1 - SETTLE_RATIO)) {
          setMobileOpen(false);
        }
      }

      setDragOffset(null);
    }

    function onTouchCancel() {
      dragging = false;
      setDragOffset(null);
    }

    document.addEventListener("touchstart", onTouchStart, { passive: true });
    document.addEventListener("touchmove", onTouchMove, { passive: true });
    document.addEventListener("touchend", onTouchEnd, { passive: true });
    document.addEventListener("touchcancel", onTouchCancel, { passive: true });

    return () => {
      document.removeEventListener("touchstart", onTouchStart);
      document.removeEventListener("touchmove", onTouchMove);
      document.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("touchcancel", onTouchCancel);
    };
    // Re-registered once the PWA check resolves, so the swipe rule matches.
  }, [isStandalone]);

  // One-time hand-off: `setMobileOpen` only touches a ref and a state setter,
  // so the function the owner keeps stays good for the life of the page.
  useEffect(() => {
    props.onMobileMenu?.(() => setMobileOpen(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sortedRegistries = useMemo(() => {
    const active = activeRegistryId;
    const list = registries;
    const rest = list.filter((r) => r.id !== active).sort((a, b) => a.name.localeCompare(b.name));
    const activeReg = list.find((r) => r.id === active);
    return activeReg ? [activeReg, ...rest] : rest;
  }, [registries, activeRegistryId]);

  /** `/api/dashboard` response shape (fields we consume on switch). */
  type DashboardApiResponse = {
    transactions: unknown[];
    transactionPayments?: unknown[];
    balance: number;
    balanceEntries: unknown[];
    users: unknown[];
    defaultSplit: DefaultSplit | null;
    spawnCandidates?: unknown[];
    entityIds?: string[];
    entities?: Entity[];
    lastModified: string | null;
  };

  async function handleLogout() {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // Server unreachable — proceed with client-side cleanup anyway.
    }
    // Drop every cached response so nothing authenticated lingers on a
    // shared device. Done from the page directly (the Cache API is available
    // to window contexts) and via the service worker's CLEAR_CACHES handler
    // as a belt-and-braces backup.
    try {
      const names = await caches.keys();
      await Promise.all(names.map((n) => caches.delete(n)));
      const reg = await navigator.serviceWorker?.getRegistration();
      reg?.active?.postMessage({ type: "CLEAR_CACHES" });
    } catch {
      // Cache/SW APIs unavailable — nothing more to clear.
    }
    // IndexedDB registry snapshots hold transaction data — drop them too.
    cache.clearAll().catch(() => {});
    // Defensive: no auth artifacts should be in localStorage, but wipe any
    // leftovers (e.g. from older builds) before leaving.
    clearSupabaseBrowserStorage();
    globalThis.location.href = "/login";
  }

  async function handleCreateInvite() {
    setInviteLoading(true);
    setInviteError("");
    try {
      const res = await fetch("/api/invitations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ registryId: activeRegistryId }),
      });
      const data = await res.json();
      if (data.code) {
        setInviteCode(data.code);
      } else {
        setInviteError(data.error || t("sidebar.invite_error"));
      }
    } catch {
      setInviteError(t("common.error_connection"));
    }
    setInviteLoading(false);
  }

  function copyCode() {
    navigator.clipboard
      .writeText(`${globalThis.location.origin}/join/${inviteCode}`)
      .then(() => {
        setCopied(true);
        setTimeout(() => {
          setCopied(false);
        }, 2000);
      })
      .catch(() => {
        // Permission denied — show nothing rather than a false "Copiado!"
      });
  }

  function closeInviteModal() {
    setShowInvite(false);
    setInviteCode("");
    setInviteError("");
    setCopied(false);
  }

  function startRename(id: string, currentName: string) {
    setRenamingId(id);
    setRenameValue(currentName);
  }

  async function confirmRename(id: string) {
    const name = renameValue.trim();
    if (!name) {
      setRenamingId(null);
      return;
    }
    const original = registries.find((r) => r.id === id)?.name ?? "";
    if (name === original) {
      setRenamingId(null);
      return;
    }
    const oldRegistries = registries;
    setRegistries(registries.map((r) => (r.id === id ? { ...r, name } : r)));
    setRenamingId(null);
    if (props.isDemo) return;
    try {
      const res = await fetch(`/api/registries/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) setRegistries(oldRegistries);
    } catch {
      setRegistries(oldRegistries);
    }
  }

  async function handleDeleteRegistry(id: string) {
    if (!confirm(t("sidebar.delete_confirm"))) {
      return;
    }
    let res: Response;
    try {
      res = await fetch(`/api/registries/${id}`, { method: "DELETE" });
    } catch {
      return; // offline — nothing was deleted, nothing to update
    }
    if (res.status === 409) {
      alert(t("sidebar.delete_has_tx"));
      return;
    }
    if (!res.ok) return;

    setRegistries((prev) => prev.filter((r) => r.id !== id));
    cache.invalidateRegistry(id).catch(() => {});

    if (activeRegistryId === id) {
      const remaining = registries.filter((r) => r.id !== id);
      if (remaining.length > 0) {
        switchRegistry(remaining[0].id);
      } else {
        globalThis.location.href = "/";
      }
    }
  }

  async function handleCreateRegistry() {
    const name = newRegistryName.trim();
    if (!name || newRegistryLoading) return;

    if (props.isDemo) {
      // In memory only: the shell picks up the unknown id as an empty book.
      const id = crypto.randomUUID();
      setRegistries((prev) => [
        ...prev,
        {
          id,
          name,
          isDefault: false,
          latestAccessed: new Date(),
          defaultSplit: null,
          defaultSplitMemberCount: null,
          lastModified: null,
          remainderQueue: [],
        },
      ]);
      setShowNewRegistry(false);
      setNewRegistryName("");
      switchRegistry(id);
      return;
    }

    const tempId = crypto.randomUUID();
    setNewRegistryLoading(true);
    setNewRegistryPendingId(tempId);

    setRegistries((prev) => [
      ...prev,
      {
        id: tempId,
        name,
        isDefault: false,
        latestAccessed: new Date(),
        defaultSplit: null,
        defaultSplitMemberCount: null,
        lastModified: null,
        remainderQueue: [],
      },
    ]);

    setShowNewRegistry(false);
    setNewRegistryName("");

    try {
      const res = await fetch("/api/registries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (res.status === 402) {
        // Free-plan owned-registry cap: the optimistic row rolls back below;
        // the toast carries the limit message plus a path to /pricing.
        showUpgradeToast(props.locale ?? "es", "billing.registries_full");
      }
      if (!res.ok) throw new Error("create failed");
      const { registry } = (await res.json()) as { registry: Registry };
      setRegistries((prev) => prev.map((r) => (r.id === tempId ? registry : r)));
      setNewRegistryPendingId(null);

      cache
        .setRegistrySnapshot({
          registryId: registry.id,
          transactions: [],
          transactionPayments: [],
          balance: 0,
          balanceEntries: [],
          users: [],
          currentUserId: "",
          defaultSplit: null,
          spawnCandidates: [],
          entityIds: [],
          entities: [],
          lastModified: null,
          remainderQueue: [],
        })
        .catch(() => {});
    } catch {
      setRegistries((prev) => prev.filter((r) => r.id !== tempId));
    } finally {
      setNewRegistryLoading(false);
    }
  }

  const sidebarContent = (
    <>
      <div
        className={`border-b border-[var(--color-border-custom)] flex items-center transition-all duration-300 ${
          collapsed && !mobileOpen ? "p-1.5 justify-center" : "p-4 justify-between"
        }`}
      >
        <div
          className={`flex items-center gap-3 min-w-0 transition-opacity duration-200 overflow-hidden ${
            collapsed && !mobileOpen ? "opacity-0 w-0" : "opacity-100"
          }`}
        >
          <div className="w-10 h-10 rounded-full bg-primary flex items-center justify-center font-bold text-white shrink-0">
            {props.userInitials}
          </div>
          <div className="flex flex-col min-w-0 whitespace-nowrap">
            <span className="text-sm font-semibold text-[var(--color-text)] truncate flex items-center gap-1.5">
              {props.userName}
              <ProBadge pro={props.userPro} locale={props.locale} size="md" />
            </span>
            <span className="text-xs text-[var(--color-text-muted)]">A la par</span>
          </div>
        </div>
        <button
          type="button"
          aria-label={t(collapsed ? "sidebar.expand" : "sidebar.collapse")}
          onClick={() => {
            if (globalThis.innerWidth < 768) {
              setMobileOpen(false);
            } else {
              // Store the NEW value — `collapsed` in this closure is still
              // the previous state (stale closure), so negate it to match
              // what setCollapsed just applied.
              setCollapsed(!collapsed);
              // Demo changes reset on reload — the cookie would outlive them.
              if (props.isDemo) return;
              document.cookie = `sidebar-collapsed=${!collapsed};path=/;max-age=${
                60 * 60 * 24 * 365
              };samesite=lax`;
            }
          }}
          className={`hover:bg-[var(--color-hover-strong)] rounded-custom text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-all duration-300 shrink-0 hidden md:flex items-center justify-center bg-[var(--color-hover)] border border-[var(--color-border-custom)] ${
            collapsed && !mobileOpen ? "p-2.5 w-full" : "p-2.5"
          }`}
        >
          <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            {collapsed ? (
              <path
                d="M13 5l7 7-7 7M5 5l7 7-7 7"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
              />
            ) : (
              <path
                d="M11 19l-7-7 7-7m8 14l-7-7 7-7"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
              />
            )}
          </svg>
        </button>
      </div>
      <div
        data-tour="sidebar-books"
        className={`flex-1 overflow-hidden space-y-2 transition-all duration-300 ${
          collapsed && !mobileOpen ? "p-1.5" : "p-4 overflow-y-auto custom-scrollbar"
        }`}
      >
        <h3
          className={`px-2 text-xs font-bold text-[var(--color-text-muted)] uppercase tracking-widest mb-4 whitespace-nowrap transition-opacity duration-200 ${
            collapsed && !mobileOpen ? "opacity-0 h-0" : "opacity-100"
          }`}
        >
          {t("sidebar.registries")}
        </h3>
        {sortedRegistries.map((r) => {
          const isPending = r.id === newRegistryPendingId;
          const isOwnedByMe = isPending || props.ownerRegistryIds.has(r.id);
          const isDeletable = isPending || props.deletableRegistryIds.has(r.id);
          return (
            <div key={r.id} className="group relative">
              {renamingId === r.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    confirmRename(r.id);
                  }}
                  className={`w-full flex items-center rounded-custom ${
                    collapsed && !mobileOpen ? "justify-center p-2.5" : "gap-3 px-3 py-2.5"
                  } bg-[var(--color-hover)] border border-[var(--color-border-custom)] text-[var(--color-text)]`}
                >
                  <div
                    className="w-2 h-2 rounded-full flex-shrink-0"
                    style={{ backgroundColor: registryColor(r.id) }}
                  />
                  <input
                    type="text"
                    value={renameValue}
                    onInput={(e) => setRenameValue(e.currentTarget.value)}
                    onBlur={() => confirmRename(r.id)}
                    className={`flex-1 min-w-0 bg-[var(--color-hover)] border border-border-field rounded text-sm font-medium text-[var(--color-text)] p-1 px-2 focus:outline-none focus:ring-1 focus:ring-primary-text ${
                      collapsed && !mobileOpen ? "opacity-0 w-0 p-0" : ""
                    }`}
                    autoFocus
                  />
                </form>
              ) : (
                // A row must be a div-with-button-role, NOT a <button>: the
                // rename/split/delete actions nested inside are buttons too,
                // and <button> inside <button> is invalid HTML — the browser
                // parser auto-closes the outer one and restructures the DOM,
                // breaking hydration (React #418 on every dashboard load).
                <div
                  role="button"
                  tabIndex={isPending ? -1 : 0}
                  aria-disabled={isPending || undefined}
                  onClick={() => !isPending && switchRegistry(r.id)}
                  onKeyDown={(e) => {
                    if (!isPending && (e.key === "Enter" || e.key === " ")) {
                      e.preventDefault();
                      switchRegistry(r.id);
                    }
                  }}
                  className={`w-full flex items-center rounded-custom transition-all duration-300 cursor-pointer ${
                    collapsed && !mobileOpen ? "justify-center p-2.5" : "gap-3 px-3 py-2.5"
                  } ${
                    isPending
                      ? "bg-primary/10 border border-primary/30 text-primary-text"
                      : collapsed && !mobileOpen
                        ? r.id === activeRegistryId
                          ? ""
                          : "collapsed-row-inactive border border-transparent"
                        : r.id === activeRegistryId
                          ? "row-active bg-[var(--color-hover-strong)] border border-[var(--color-border-custom)] text-[var(--color-text)]"
                          : "border border-transparent hover:bg-[var(--color-hover)] hover:border-[var(--color-border-custom)] text-[var(--color-text-secondary)] hover:text-[var(--color-text)]"
                  }`}
                  style={
                    collapsed && !mobileOpen && !isPending && r.id === activeRegistryId
                      ? {
                          backgroundColor: `${registryColor(r.id)}20`,
                          border: `1px solid ${registryColor(r.id)}40`,
                        }
                      : undefined
                  }
                  title={r.name}
                >
                  {/* Expanded: 8px color dot. Collapsed: the registry's
                      avatar — a filled circle in its color carrying the
                      name's initials (first letter of up to two words). */}
                  {collapsed && !mobileOpen ? (
                    <div
                      className="w-8 h-8 rounded-full flex-shrink-0 flex items-center justify-center text-[11px] font-bold text-white"
                      style={{ backgroundColor: registryColor(r.id) }}
                    >
                      {r.name
                        .split(/\s+/)
                        .slice(0, 2)
                        .map((w) => w[0])
                        .join("")
                        .toUpperCase()}
                    </div>
                  ) : (
                    <div
                      className="rounded-full flex-shrink-0 transition-all duration-300 w-2 h-2"
                      style={{ backgroundColor: registryColor(r.id) }}
                    />
                  )}
                  <span
                    className={`text-sm font-medium truncate min-w-0 whitespace-nowrap transition-all duration-200 flex items-center ${
                      collapsed && !mobileOpen
                        ? "opacity-0 w-0 overflow-hidden"
                        : "opacity-100 flex-1 text-left"
                    }`}
                  >
                    {r.name}
                    {isPending && (
                      <svg
                        className="w-3.5 h-3.5 ml-2 animate-spin text-primary-text shrink-0"
                        fill="none"
                        viewBox="0 0 24 24"
                      >
                        <circle
                          className="opacity-25"
                          cx="12"
                          cy="12"
                          r="10"
                          stroke="currentColor"
                          strokeWidth="4"
                        />
                        <path
                          className="opacity-75"
                          fill="currentColor"
                          d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                        />
                      </svg>
                    )}
                  </span>
                  <span
                    style={{ opacity: 0 }}
                    className={`sidebar-action-btns items-center gap-1.5 flex-shrink-0 transition-opacity duration-200 ${
                      collapsed && !mobileOpen ? "w-0 overflow-hidden hidden" : "flex"
                    }`}
                  >
                    {isOwnedByMe && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          startRename(r.id, r.name);
                        }}
                        className="p-2 hover:bg-[var(--color-hover-strong)] rounded text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors"
                        title={t("sidebar.rename")}
                        aria-label={t("sidebar.rename")}
                      >
                        <svg
                          className="w-4.5 h-4.5"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth="2"
                          />
                        </svg>
                      </button>
                    )}
                    {isOwnedByMe && !isPending && !props.isDemo && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setShowSplitConfig(r.id);
                        }}
                        className="p-2 hover:bg-[var(--color-hover-strong)] rounded text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors text-sm font-bold"
                        title={t("sidebar.default_split")}
                        aria-label={t("sidebar.default_split")}
                      >
                        %
                      </button>
                    )}
                    {isOwnedByMe && isDeletable && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteRegistry(r.id);
                        }}
                        className="p-2 hover:bg-[var(--color-accent-negative)]/20 rounded text-[var(--color-text-muted)] hover:text-[var(--color-accent-negative)] transition-colors"
                        title={t("sidebar.delete")}
                        aria-label={t("sidebar.delete")}
                      >
                        <svg
                          className="w-4.5 h-4.5"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth="2"
                          />
                        </svg>
                      </button>
                    )}
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {!props.isDemo && props.isOwner && activeRegistryId && (
        <div
          className={`transition-all duration-300 ${
            collapsed && !mobileOpen ? "px-1.5 pb-1.5" : "px-4 pb-2"
          }`}
        >
          <button
            type="button"
            onClick={() => {
              setShowInvite(true);
            }}
            className={`w-full flex items-center bg-[var(--color-accent-positive)]/10 hover:bg-[var(--color-accent-positive)]/20 border border-[var(--color-accent-positive)]/20 rounded-custom text-sm font-semibold text-[var(--color-accent-positive)] transition-all duration-300 ${
              collapsed && !mobileOpen ? "justify-center p-2.5" : "justify-center gap-2 py-2.5 px-3"
            }`}
          >
            <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                d="M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
              />
            </svg>
            <span
              className={`whitespace-nowrap transition-opacity duration-200 ${
                collapsed && !mobileOpen ? "opacity-0 w-0 overflow-hidden" : "opacity-100"
              }`}
            >
              {t("sidebar.invite")}
            </span>
          </button>
        </div>
      )}

      {activeRegistryId && (
        <div
          className={`transition-all duration-300 ${
            collapsed && !mobileOpen ? "px-1.5 pb-1.5" : "px-4 pb-2"
          }`}
        >
          <button
            type="button"
            onClick={() => {
              setMobileOpen(false);
              setEntitiesOpen(true);
            }}
            className={`w-full flex items-center bg-[var(--color-hover)] hover:bg-[var(--color-hover-strong)] border border-[var(--color-border-custom)] rounded-custom text-sm font-semibold text-[var(--color-text)] justify-center ${
              collapsed && !mobileOpen ? "p-2.5" : "gap-2 py-2.5 px-3"
            }`}
            title={t("sidebar.third_parties")}
            aria-label={t("sidebar.third_parties")}
          >
            <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
              />
            </svg>
            {(!collapsed || mobileOpen) && <span>{t("entities.title")}</span>}
          </button>
        </div>
      )}

      <div
        className={`border-t border-[var(--color-border-custom)] space-y-2 transition-all duration-300 ${
          collapsed && !mobileOpen ? "p-1.5" : "p-4"
        }`}
      >
        <button
          type="button"
          onClick={() => setShowNewRegistry(true)}
          className={`w-full flex items-center bg-[var(--color-hover)] hover:bg-[var(--color-hover-strong)] border border-[var(--color-border-custom)] rounded-custom text-sm font-semibold text-[var(--color-text)] transition-all duration-300 ${
            collapsed && !mobileOpen ? "justify-center p-2.5" : "justify-center gap-2 py-3 px-4"
          }`}
        >
          <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path d="M12 4v16m8-8H4" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" />
          </svg>
          <span
            className={`whitespace-nowrap transition-opacity duration-200 ${
              collapsed && !mobileOpen ? "opacity-0 w-0 overflow-hidden" : "opacity-100"
            }`}
          >
            {t("sidebar.new_registry")}
          </span>
        </button>
        {props.showUpgrade && activeRegistryId && (
          <UpgradeButton locale={props.locale ?? "es"} collapsed={collapsed && !mobileOpen} />
        )}
        <div
          className={`flex items-center gap-2 my-1 ${collapsed && !mobileOpen ? "justify-center" : ""}`}
        >
          {(!collapsed || mobileOpen) && <LocaleToggle locale={props.locale ?? "es"} full />}
          <ThemeToggle large={collapsed && !mobileOpen} />
        </div>
        {!props.isDemo && (
          <button
            type="button"
            onClick={handleLogout}
            className={`w-full flex items-center bg-[var(--color-hover)] hover:bg-[var(--color-hover-strong)] border border-[var(--color-border-custom)] rounded-custom text-sm font-semibold text-[var(--color-text-muted)] hover:text-[var(--color-accent-negative)] transition-all duration-300 ${
              collapsed && !mobileOpen ? "justify-center p-2.5" : "justify-center gap-2 py-2.5 px-4"
            }`}
          >
            <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
              />
            </svg>
            <span
              className={`whitespace-nowrap transition-opacity duration-200 ${
                collapsed && !mobileOpen ? "opacity-0 w-0 overflow-hidden" : "opacity-100"
              }`}
            >
              {t("sidebar.logout")}
            </span>
          </button>
        )}
      </div>
    </>
  );

  return (
    <>
      {props.floatingTrigger !== false && (
        <MobileMenuButton
          onClick={() => setMobileOpen(true)}
          label={t("sidebar.menu")}
          hidden={isStandalone}
        />
      )}

      {(mobileOpen || dragOffset !== null) && (
        <div
          className="md:hidden fixed inset-0 z-40 bg-black/60 transition-opacity duration-300"
          style={dragOffset !== null ? { opacity: (dragOffset / SIDEBAR_WIDTH) * 0.6 } : undefined}
          onClick={() => {
            setMobileOpen(false);
            setDragOffset(null);
          }}
        />
      )}

      <aside
        className={`hidden md:flex ${
          collapsed ? "w-16" : "w-72"
        } bg-[var(--color-surface)] border-r border-[var(--color-border-custom)] flex-col h-full overflow-hidden transition-[width] duration-300`}
      >
        {sidebarContent}
      </aside>

      <aside
        className={`md:hidden fixed top-0 left-0 z-50 w-72 bg-[var(--color-surface)] border-r border-[var(--color-border-custom)] flex flex-col h-full ${
          dragOffset !== null ? "transition-none" : "transition-transform duration-300"
        }`}
        style={{
          transform: `translateX(${
            dragOffset !== null ? `${dragOffset - SIDEBAR_WIDTH}px` : mobileOpen ? "0" : "-100%"
          })`,
        }}
      >
        <div className="flex items-center justify-between p-4 border-b border-[var(--color-border-custom)]">
          <span className="text-lg font-bold text-[var(--color-text)]">{t("sidebar.menu")}</span>
          <button
            type="button"
            aria-label={t("common.close")}
            onClick={() => setMobileOpen(false)}
            className="p-2 hover:bg-[var(--color-hover)] rounded-custom text-[var(--color-text-muted)]"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                d="M6 18L18 6M6 6l12 12"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
              />
            </svg>
          </button>
        </div>
        {sidebarContent}
      </aside>

      {activeRegistryId && (
        <EntityManager
          registryId={activeRegistryId}
          registryName={registries.find((r) => r.id === activeRegistryId)?.name}
          entities={entityList}
          onEntitiesChanged={handleEntitiesChanged}
          isOpen={entitiesOpen}
          onOpen={() => setEntitiesOpen(true)}
          onClose={() => setEntitiesOpen(false)}
          locale={props.locale}
          isDemo={props.isDemo}
        />
      )}

      {showInvite && (
        <Modal
          onClose={closeInviteModal}
          closeLabel={t("common.close")}
          title={t("sidebar.invite_title")}
          subtitle={t("sidebar.invite_subtitle")}
          footer={
            <div className="ml-auto">
              <button
                type="button"
                onClick={closeInviteModal}
                className="px-6 py-2 text-sm font-semibold text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors"
              >
                {t("common.close")}
              </button>
            </div>
          }
        >
          <div className="p-6 space-y-4">
            {!inviteCode ? (
              <button
                type="button"
                onClick={handleCreateInvite}
                disabled={inviteLoading}
                className="w-full py-3 bg-primary hover:bg-primary-light text-white font-semibold rounded-custom transition-all active:scale-95 disabled:opacity-50"
              >
                {inviteLoading ? t("sidebar.invite_generating") : t("sidebar.invite_generate")}
              </button>
            ) : (
              <div className="space-y-3">
                <div className="text-center">
                  <p className="text-sm text-[var(--color-text-muted)] mb-2">
                    {t("sidebar.invite_code_label")}
                  </p>
                  <div className="flex items-center justify-center gap-2">
                    <span className="text-3xl font-mono font-bold text-[var(--color-text)] tracking-widest">
                      {inviteCode}
                    </span>
                    <button
                      type="button"
                      onClick={copyCode}
                      className="p-2 hover:bg-[var(--color-hover-strong)] rounded-custom text-primary-text transition-colors"
                      title={t("sidebar.invite_copy")}
                      aria-label={t("sidebar.invite_copy")}
                    >
                      <svg
                        className="w-5 h-5"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path
                          d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth="2"
                        />
                      </svg>
                    </button>
                  </div>
                  {copied && (
                    <p className="text-xs text-[var(--color-accent-positive)] mt-1">
                      {t("sidebar.invite_copied")}
                    </p>
                  )}
                </div>
                <p className="text-xs text-[var(--color-text-muted)] text-center">
                  {t("sidebar.invite_share", {
                    url: `${globalThis.location.origin}/join/${inviteCode}`,
                  })}
                </p>
              </div>
            )}
            {inviteError && (
              <p className="text-sm text-[var(--color-accent-negative)]">{inviteError}</p>
            )}
          </div>
        </Modal>
      )}

      {showNewRegistry && (
        <Modal
          onClose={() => setShowNewRegistry(false)}
          closeLabel={t("common.close")}
          title={t("sidebar.new_title")}
          subtitle={t("sidebar.new_subtitle")}
          footer={
            <>
              <button
                type="button"
                onClick={() => setShowNewRegistry(false)}
                className="px-6 py-2 text-sm font-semibold text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors"
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                onClick={handleCreateRegistry}
                disabled={!newRegistryName.trim() || newRegistryLoading}
                className="px-8 py-2 text-sm font-semibold bg-primary hover:bg-primary-light text-white rounded-custom transition-all shadow-lg active:scale-95 disabled:opacity-50"
              >
                {t("sidebar.new_create")}
              </button>
            </>
          }
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleCreateRegistry();
            }}
            className="p-6"
          >
            <input
              type="text"
              value={newRegistryName}
              onInput={(e) => setNewRegistryName(e.currentTarget.value)}
              placeholder={t("sidebar.new_placeholder")}
              className="block w-full px-4 py-2.5 bg-background border border-border-field rounded-custom text-[var(--color-text)] focus:ring-primary-text focus:border-primary-text"
              autoFocus
            />
          </form>
        </Modal>
      )}

      {showSplitConfig && (
        <DefaultSplitConfig
          registryId={showSplitConfig}
          users={props.registryUsers}
          defaultSplit={registries.find((r) => r.id === showSplitConfig)?.defaultSplit ?? null}
          isOwner={props.ownerRegistryIds.has(showSplitConfig)}
          autoOpen
          locale={props.locale}
          onClose={() => setShowSplitConfig(null)}
        />
      )}
    </>
  );
}
