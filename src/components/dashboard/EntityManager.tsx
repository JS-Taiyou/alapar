import { useEffect, useRef, useState } from "react";
import type { Entity, EntityKind } from "../../lib/types";
import { initials } from "../../lib/format";
import { t as translate, type Locale } from "../../lib/i18n";
import Modal from "../ui/Modal";

interface EntityManagerProps {
  registryId: string;
  /** Name of the active book, shown in the subtitle to reinforce per-book scope. */
  registryName?: string;
  entities: Entity[];
  /**
   * Announce the updated entity list (and optional new server stamp) to the
   * owning dashboard shell. Null triggers a fallback server refetch.
   */
  onEntitiesChanged: (entities: Entity[] | null, lastModified?: string | null) => void;
  isOpen: boolean;
  onOpen: () => void;
  onClose: () => void;
  locale?: Locale;
  /**
   * Demo mode (/demo): create and edit are applied in memory through
   * `onEntitiesChanged`; delete is not offered (the server is what checks
   * that a third party has no active transactions).
   */
  isDemo?: boolean;
}

const ENTITY_COLORS: { hex: string; label: string }[] = [
  { hex: "#64748b", label: "Slate" },
  { hex: "#f97316", label: "Orange" },
  { hex: "#ef4444", label: "Red" },
  { hex: "#8b5cf6", label: "Violet" },
  { hex: "#ec4899", label: "Pink" },
  { hex: "#14b8a6", label: "Teal" },
  { hex: "#eab308", label: "Amber" },
  { hex: "#06b6d4", label: "Cyan" },
];

const QUICK_SUGGESTIONS: { labelKey: string; kind: EntityKind; color: string }[] = [
  { labelKey: "entities.quick_bank", kind: "account", color: "#14b8a6" },
  { labelKey: "entities.quick_card", kind: "account", color: "#8b5cf6" },
  { labelKey: "entities.quick_savings", kind: "account", color: "#06b6d4" },
  { labelKey: "entities.quick_family", kind: "person", color: "#f97316" },
];

function KindIcon({ kind, className = "w-3.5 h-3.5" }: { kind?: EntityKind; className?: string }) {
  if (kind === "account") {
    return (
      <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          d="M3 10h18M5 10v8m4-8v8m6-8v8m4-8v8M2 18h20M12 3l9 5H3l9-5z"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.8"
        />
      </svg>
    );
  }
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path
        d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.8"
      />
    </svg>
  );
}

export default function EntityManager(props: EntityManagerProps) {
  const t = (key: string, params?: Record<string, string | number>) =>
    translate(props.locale ?? "es", key, params);
  const { isOpen } = props;

  const [step, setStep] = useState<"list" | "form">("list");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [color, setColor] = useState(ENTITY_COLORS[0].hex);
  const [kind, setKind] = useState<EntityKind>("person");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState("");
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());

  // Live ref so async reconciliations after rapid consecutive creates/edits
  // never overwrite each other with a stale closure snapshot.
  const entitiesRef = useRef(props.entities);
  entitiesRef.current = props.entities;
  const registryIdRef = useRef(props.registryId);
  registryIdRef.current = props.registryId;
  const nameInputRef = useRef<HTMLInputElement>(null);

  // Reset form state whenever the modal switches books or closes.
  useEffect(() => {
    setStep("list");
    setEditingId(null);
    setConfirmingDelete(false);
    setError("");
  }, [props.registryId]);

  function closeModal() {
    props.onClose();
    setStep("list");
    setEditingId(null);
    setConfirmingDelete(false);
    setError("");
  }

  function markPending(id: string, active: boolean) {
    setPendingIds((prev) => {
      const next = new Set(prev);
      if (active) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function openCreate(preset?: { name?: string; kind?: EntityKind; color?: string }) {
    setEditingId(null);
    setName(preset?.name ?? "");
    setKind(preset?.kind ?? "person");
    setColor(preset?.color ?? ENTITY_COLORS[1].hex);
    setConfirmingDelete(false);
    setError("");
    setStep("form");
    // Select preset text so users can refine e.g. "Banco" → "BBVA" immediately.
    if (preset?.name) {
      requestAnimationFrame(() => nameInputRef.current?.select());
    }
  }

  function openEdit(entity: Entity) {
    if (pendingIds.has(entity.id)) return;
    setEditingId(entity.id);
    setName(entity.name);
    setKind(entity.kind ?? "person");
    setColor(entity.color || ENTITY_COLORS[0].hex);
    setConfirmingDelete(false);
    setError("");
    setStep("form");
  }

  function backToList() {
    setStep("list");
    setEditingId(null);
    setConfirmingDelete(false);
    setError("");
  }

  async function handleSave() {
    const trimmed = name.trim();
    if (!trimmed) return;

    const rid = props.registryId;
    const isEditing = editingId !== null;
    setError("");

    if (props.isDemo) {
      if (isEditing) {
        const id = editingId;
        props.onEntitiesChanged(
          entitiesRef.current.map((e) => (e.id === id ? { ...e, name: trimmed, color, kind } : e)),
        );
      } else {
        const created: Entity = { id: crypto.randomUUID(), name: trimmed, color, kind };
        props.onEntitiesChanged([...entitiesRef.current, created]);
      }
      backToList();
      return;
    }

    if (!isEditing) {
      // Optimistic create: append immediately and return to the list in 0 ms;
      // reconcile the server UUID on response or roll back & reopen on error.
      const tempId = `temp-${crypto.randomUUID()}`;
      const optimistic: Entity = { id: tempId, name: trimmed, color, kind };
      const draftKind = kind;
      const draftColor = color;
      markPending(tempId, true);
      props.onEntitiesChanged([...entitiesRef.current, optimistic]);
      backToList();

      try {
        const res = await fetch("/api/entities", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: trimmed,
            color: draftColor,
            kind: draftKind,
            registryId: rid,
          }),
        });
        if (rid !== registryIdRef.current) return;
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          props.onEntitiesChanged(entitiesRef.current.filter((e) => e.id !== tempId));
          setEditingId(null);
          setName(trimmed);
          setColor(draftColor);
          setKind(draftKind);
          setError(data.error || t("entities.create_error"));
          setStep("form");
          props.onOpen();
          return;
        }
        const created = (await res.json()) as Entity & { lastModified?: string | null };
        const serverEntity: Entity = {
          id: created.id,
          name: created.name,
          color: created.color,
          ...(created.kind ? { kind: created.kind } : {}),
        };
        props.onEntitiesChanged(
          entitiesRef.current.map((e) => (e.id === tempId ? serverEntity : e)),
          created.lastModified,
        );
      } catch {
        if (rid !== registryIdRef.current) return;
        props.onEntitiesChanged(entitiesRef.current.filter((e) => e.id !== tempId));
        setEditingId(null);
        setName(trimmed);
        setColor(draftColor);
        setKind(draftKind);
        setError(t("common.error_connection"));
        setStep("form");
        props.onOpen();
      } finally {
        markPending(tempId, false);
      }
      return;
    }

    // Optimistic update: apply immediately and return to the list in 0 ms.
    const targetId = editingId;
    const previous = entitiesRef.current.find((e) => e.id === targetId);
    if (!previous) {
      backToList();
      return;
    }
    const updatedOptimistic: Entity = { id: targetId, name: trimmed, color, kind };
    const draftKind = kind;
    const draftColor = color;
    props.onEntitiesChanged(
      entitiesRef.current.map((e) => (e.id === targetId ? updatedOptimistic : e)),
    );
    backToList();

    try {
      const res = await fetch(`/api/entities/${encodeURIComponent(targetId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: trimmed,
          color: draftColor,
          kind: draftKind,
          registryId: rid,
        }),
      });
      if (rid !== registryIdRef.current) return;
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        props.onEntitiesChanged(entitiesRef.current.map((e) => (e.id === targetId ? previous : e)));
        setEditingId(targetId);
        setName(trimmed);
        setColor(draftColor);
        setKind(draftKind);
        setError(data.error || t("entities.update_error"));
        setStep("form");
        props.onOpen();
        return;
      }
      const saved = (await res.json()) as Entity & { lastModified?: string | null };
      const serverEntity: Entity = {
        id: saved.id,
        name: saved.name,
        color: saved.color,
        ...(saved.kind ? { kind: saved.kind } : {}),
      };
      props.onEntitiesChanged(
        entitiesRef.current.map((e) => (e.id === targetId ? serverEntity : e)),
        saved.lastModified,
      );
    } catch {
      if (rid !== registryIdRef.current) return;
      props.onEntitiesChanged(entitiesRef.current.map((e) => (e.id === targetId ? previous : e)));
      setEditingId(targetId);
      setName(trimmed);
      setColor(draftColor);
      setKind(draftKind);
      setError(t("common.error_connection"));
      setStep("form");
      props.onOpen();
    }
  }

  async function handleConfirmDelete() {
    if (!editingId) return;
    const rid = props.registryId;
    const targetId = editingId;
    const index = entitiesRef.current.findIndex((e) => e.id === targetId);
    if (index === -1) {
      backToList();
      return;
    }
    const removed = entitiesRef.current[index];

    // Optimistic delete: remove immediately and return to the list in 0 ms;
    // on 409 (active transactions) or error, restore at the original position
    // and surface the explanation clearly inside the modal.
    props.onEntitiesChanged(entitiesRef.current.filter((e) => e.id !== targetId));
    backToList();

    const restore = () => {
      const current = [...entitiesRef.current];
      if (!current.some((e) => e.id === removed.id)) {
        current.splice(Math.min(index, current.length), 0, removed);
        props.onEntitiesChanged(current);
      }
    };

    try {
      const res = await fetch(
        `/api/entities/${encodeURIComponent(targetId)}?registryId=${encodeURIComponent(rid)}`,
        { method: "DELETE" },
      );
      if (rid !== registryIdRef.current) return;
      if (res.status === 204) {
        const stamp = res.headers.get("X-Registry-Stamp");
        if (stamp) {
          props.onEntitiesChanged(entitiesRef.current, stamp);
        }
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      restore();
      setError(data.error || t("entities.delete_error"));
      props.onOpen();
    } catch {
      if (rid !== registryIdRef.current) return;
      restore();
      setError(t("common.error_connection"));
      props.onOpen();
    }
  }

  const isEditing = editingId !== null;
  const entities = props.entities;
  const previewName =
    name.trim() || (kind === "account" ? t("entities.quick_bank") : t("entities.kind_person"));

  function kindLabel(entityKind?: EntityKind): string {
    if (entityKind === "person") return t("entities.kind_person");
    if (entityKind === "account") return t("entities.kind_account");
    return t("entities.badge");
  }

  const listSubtitle = props.registryName
    ? t("entities.subtitle_book", { book: props.registryName })
    : t("entities.subtitle");

  const modalTitle =
    step === "list" ? (
      t("entities.title")
    ) : (
      <span className="inline-flex items-center gap-2">
        <button
          type="button"
          onClick={backToList}
          aria-label={t("entities.back")}
          className="-ml-1.5 p-1 rounded-custom text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-hover)] transition-colors"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
              d="M15 19l-7-7 7-7"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
            />
          </svg>
        </button>
        <span>{isEditing ? t("entities.edit_title") : t("entities.new_title")}</span>
      </span>
    );

  const modalSubtitle =
    step === "list"
      ? listSubtitle
      : isEditing
        ? t("entities.edit_subtitle")
        : t("entities.new_subtitle");

  const footer =
    step === "list" ? (
      <>
        <button
          type="button"
          onClick={closeModal}
          className="px-4 py-2 text-sm font-semibold text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors"
        >
          {t("common.close")}
        </button>
        <button
          type="button"
          onClick={() => openCreate()}
          className="px-5 py-2 text-sm font-semibold bg-primary hover:bg-primary-light text-white rounded-custom transition-all shadow-lg active:scale-95 inline-flex items-center gap-1.5"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path d="M12 4v16m8-8H4" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" />
          </svg>
          <span>{t("entities.add")}</span>
        </button>
      </>
    ) : confirmingDelete ? (
      <div className="w-full flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <span className="text-sm font-medium text-red-300">
          {t("entities.delete_confirm_name", { name: name.trim() || previewName })}
        </span>
        <div className="flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setConfirmingDelete(false)}
            className="px-4 py-2 text-sm font-semibold text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            onClick={() => void handleConfirmDelete()}
            className="px-4 py-2 text-sm font-semibold bg-red-600 hover:bg-red-500 text-white rounded-custom transition-all active:scale-95"
          >
            {t("entities.delete_confirm_yes")}
          </button>
        </div>
      </div>
    ) : (
      <>
        <div>
          {isEditing && !props.isDemo && (
            <button
              type="button"
              onClick={() => setConfirmingDelete(true)}
              className="px-3 py-2 text-sm font-semibold text-red-400 hover:text-red-300 transition-colors"
            >
              {t("common.delete")}
            </button>
          )}
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={backToList}
            className="px-4 py-2 text-sm font-semibold text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={!name.trim()}
            onClick={() => void handleSave()}
            className="px-6 py-2 text-sm font-semibold bg-primary hover:bg-primary-light text-white rounded-custom transition-all shadow-lg active:scale-95 disabled:opacity-50"
          >
            {t("common.save")}
          </button>
        </div>
      </>
    );

  if (!isOpen) return null;

  return (
    <Modal
      onClose={closeModal}
      closeLabel={t("common.close")}
      title={modalTitle}
      subtitle={modalSubtitle}
      widthClass="max-w-lg"
      closeOnBackdrop={step === "list"}
      footer={footer}
    >
      {step === "list" ? (
        <div className="p-4 sm:p-6 space-y-4 overflow-y-auto max-h-[65vh]">
          {error && (
            <div
              role="alert"
              className="px-3.5 py-2.5 text-sm text-red-300 bg-red-500/10 border border-red-500/30 rounded-custom"
            >
              {error}
            </div>
          )}

          {entities.length === 0 ? (
            <div className="py-4 text-center space-y-4">
              <div className="w-12 h-12 mx-auto rounded-full bg-[var(--color-hover)] border border-[var(--color-border-custom)] flex items-center justify-center text-[var(--color-text-secondary)]">
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="1.8"
                  />
                </svg>
              </div>
              <div className="space-y-1.5 max-w-sm mx-auto">
                <p className="text-sm font-semibold text-[var(--color-text)]">
                  {t("entities.empty_title")}
                </p>
                <p className="text-xs text-[var(--color-text-muted)] leading-relaxed">
                  {t("entities.empty_desc")}
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2 pt-1">
                {QUICK_SUGGESTIONS.map((s) => (
                  <button
                    key={s.labelKey}
                    type="button"
                    onClick={() =>
                      openCreate({ name: t(s.labelKey), kind: s.kind, color: s.color })
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[var(--color-text)] bg-background hover:bg-[var(--color-hover)] border border-border-custom hover:border-[var(--color-border-custom)] rounded-full transition-colors"
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: s.color }}
                    />
                    <span>+ {t(s.labelKey)}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {entities.map((entity) => {
                const isPending = pendingIds.has(entity.id);
                return (
                  <button
                    key={entity.id}
                    type="button"
                    disabled={isPending}
                    onClick={() => openEdit(entity)}
                    className="w-full flex items-center gap-3.5 px-3.5 py-3 bg-background hover:bg-[var(--color-hover)] border border-border-custom hover:border-[var(--color-border-custom)] rounded-custom transition-all text-left group disabled:opacity-65"
                  >
                    <div
                      className="w-10 h-10 rounded-full shrink-0 flex items-center justify-center text-xs font-bold text-white border"
                      style={{
                        backgroundColor: `${entity.color}30`,
                        borderColor: `${entity.color}99`,
                      }}
                    >
                      {initials(entity.name)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-[var(--color-text)] truncate">
                        {entity.name}
                      </p>
                      <p className="text-xs text-[var(--color-text-muted)] inline-flex items-center gap-1.5 mt-0.5">
                        <KindIcon kind={entity.kind} className="w-3.5 h-3.5 shrink-0" />
                        <span>{isPending ? t("common.saving") : kindLabel(entity.kind)}</span>
                      </p>
                    </div>
                    <svg
                      className="w-4 h-4 text-[var(--color-text-muted)] group-hover:text-[var(--color-text)] group-hover:translate-x-0.5 transition-all shrink-0"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        d="M9 5l7 7-7 7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth="2"
                      />
                    </svg>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSave();
          }}
          className="p-4 sm:p-6 space-y-5 overflow-y-auto max-h-[70vh]"
        >
          {error && (
            <div
              role="alert"
              className="px-3.5 py-2.5 text-sm text-red-300 bg-red-500/10 border border-red-500/30 rounded-custom"
            >
              {error}
            </div>
          )}

          {/* Live preview matching the list & participant avatar style */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium uppercase tracking-wider text-[var(--color-text-muted)]">
              {t("entities.preview")}
            </span>
            <div className="flex items-center gap-3.5 px-3.5 py-3 bg-background border border-border-custom rounded-custom">
              <div
                className="w-10 h-10 rounded-full shrink-0 flex items-center justify-center text-xs font-bold text-white border transition-colors"
                style={{
                  backgroundColor: `${color}30`,
                  borderColor: `${color}99`,
                }}
              >
                {initials(previewName)}
              </div>
              <div className="min-w-0 flex-1">
                <p
                  className={`text-sm font-semibold truncate ${
                    name.trim() ? "text-[var(--color-text)]" : "text-[var(--color-text-muted)]"
                  }`}
                >
                  {previewName}
                </p>
                <p className="text-xs text-[var(--color-text-muted)] inline-flex items-center gap-1.5 mt-0.5">
                  <KindIcon kind={kind} className="w-3.5 h-3.5 shrink-0" />
                  <span>{kindLabel(kind)}</span>
                </p>
              </div>
            </div>
          </div>

          {/* Kind segmented toggle — sibling of TransactionModal's split mode */}
          <div className="space-y-2">
            <span className="block text-sm font-medium text-[var(--color-text-secondary)]">
              {t("entities.kind_label")}
            </span>
            <div
              role="radiogroup"
              aria-label={t("entities.kind_label")}
              className="grid grid-cols-2 p-1 bg-background border border-border-custom rounded-custom gap-1"
            >
              {(["person", "account"] as const).map((option) => {
                const active = kind === option;
                return (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setKind(option)}
                    className={`inline-flex items-center justify-center gap-2 px-3 py-2 text-xs sm:text-sm font-semibold rounded-custom transition-colors ${
                      active
                        ? "bg-primary text-white shadow-sm"
                        : "text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-hover)]"
                    }`}
                  >
                    <KindIcon kind={option} className="w-4 h-4 shrink-0" />
                    <span>
                      {option === "person" ? t("entities.kind_person") : t("entities.kind_account")}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-[var(--color-text-muted)]">
              {kind === "person" ? t("entities.kind_person_hint") : t("entities.kind_account_hint")}
            </p>
          </div>

          {/* Name field — matches TransactionModal input style */}
          <div className="space-y-2">
            <label
              className="block text-sm font-medium text-[var(--color-text-secondary)]"
              htmlFor="entity-name"
            >
              {t("entities.name_label")}
            </label>
            <input
              ref={nameInputRef}
              id="entity-name"
              type="text"
              autoFocus
              value={name}
              onInput={(e) => setName(e.currentTarget.value)}
              placeholder={
                kind === "person"
                  ? t("entities.name_placeholder_person")
                  : t("entities.name_placeholder_account")
              }
              className="block w-full px-4 py-2.5 bg-background border border-border-field rounded-custom text-[var(--color-text)] placeholder-[var(--color-text-muted)] focus:ring-primary-text focus:border-primary-text"
            />
          </div>

          {/* Full 8-color picker */}
          <div className="space-y-2">
            <span className="block text-sm font-medium text-[var(--color-text-secondary)]">
              {t("entities.color_label")}
            </span>
            <div className="grid grid-cols-8 gap-2 justify-items-center">
              {ENTITY_COLORS.map((swatch) => {
                const selected = color.toLowerCase() === swatch.hex.toLowerCase();
                return (
                  <button
                    key={swatch.hex}
                    type="button"
                    onClick={() => setColor(swatch.hex)}
                    aria-label={swatch.label}
                    aria-pressed={selected}
                    className={`w-8 h-8 sm:w-9 sm:h-9 rounded-full flex items-center justify-center transition-transform hover:scale-105 ${
                      selected
                        ? "ring-2 ring-white ring-offset-2 ring-offset-surface scale-105"
                        : "opacity-80 hover:opacity-100"
                    }`}
                    style={{ backgroundColor: swatch.hex }}
                  >
                    {selected && (
                      <svg
                        className="w-4 h-4 text-white drop-shadow"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path
                          d="M5 13l4 4L19 7"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth="3"
                        />
                      </svg>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </form>
      )}
    </Modal>
  );
}
