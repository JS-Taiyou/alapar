import { useMemo, useState, type MouseEvent } from "react";
import { formatMoney } from "../../lib/format";
import { DISPLAY_TIME_ZONE, formatDate, t as translate, type Locale } from "../../lib/i18n";
import type { SerializedExercise } from "../../lib/cache";
import { HistoryListSkeleton } from "../ui/Skeleton";

export interface HistoryListData {
  registryId: string;
  lastModified: string | null;
  isPro: boolean;
  exercises: SerializedExercise[];
  personalTotals: Record<string, number>;
  lockedCount: number | null;
}

interface HistoryViewProps {
  locale: Locale;
  registryId: string;
  data: HistoryListData | null;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onBack: (e: MouseEvent<HTMLAnchorElement>) => void;
  onOpenExercise: (e: MouseEvent<HTMLAnchorElement>, exerciseId: string) => void;
}

const yearFormatter = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  timeZone: DISPLAY_TIME_ZONE,
});

function exerciseYear(endDate: string): number {
  return Number(yearFormatter.format(new Date(endDate)));
}

export default function HistoryView(props: HistoryViewProps) {
  const { locale, registryId, data, loading, error } = props;
  const [searchQuery, setSearchQuery] = useState("");
  const t = (key: string, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  const { years, grouped } = useMemo(() => {
    const exercises = data?.exercises ?? [];
    const personalTotals = data?.personalTotals ?? {};
    const q = searchQuery.trim().toLowerCase();

    const byYear: Record<number, SerializedExercise[]> = {};
    for (const ex of exercises) {
      if (q) {
        const monthLong = formatDate(ex.endDate, locale, {
          month: "long",
          year: "numeric",
          day: undefined,
        });
        const fullDate = formatDate(ex.endDate, locale, {
          day: "numeric",
          month: "short",
          year: "numeric",
        });
        const total = personalTotals[ex.id];
        const totalStr =
          total !== undefined
            ? `${total >= 0 ? "+" : "-"}$${formatMoney(Math.abs(total))}`
            : `$${formatMoney(ex.totalAmount)}`;
        const searchable =
          `${t("history.cut_label")} ${monthLong} ${fullDate} ${totalStr}`.toLowerCase();
        if (!searchable.includes(q)) continue;
      }

      const year = exerciseYear(ex.endDate);
      if (!byYear[year]) byYear[year] = [];
      byYear[year].push(ex);
    }

    const sortedYears = Object.keys(byYear)
      .map(Number)
      .sort((a, b) => b - a);
    return { years: sortedYears, grouped: byYear };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, searchQuery, locale]);

  const lockedCount = data?.lockedCount ?? null;
  const isEmpty =
    !loading &&
    !error &&
    data !== null &&
    data.exercises.length === 0 &&
    (lockedCount === null || lockedCount === 0);

  return (
    <main className="flex-1 overflow-y-auto overscroll-contain custom-scrollbar">
      <div className="max-w-2xl mx-auto px-4 py-8">
        <header className="mb-8 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <a
              className="p-2 hover:bg-[var(--color-hover)] rounded-custom text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors"
              href="/dashboard"
              onClick={props.onBack}
            >
              <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  d="M10 19l-7-7m0 0l7-7m-7 7h18"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                />
              </svg>
            </a>
            <div>
              <h1 className="text-2xl font-bold tracking-tight">{t("history.title")}</h1>
              <p className="text-[var(--color-text-muted)] text-sm">{t("history.subtitle")}</p>
            </div>
          </div>
        </header>

        <div className="mb-6">
          <div className="relative">
            <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-[var(--color-text-muted)]">
              <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                />
              </svg>
            </span>
            <input
              className="w-full bg-surface border border-border-field rounded-custom pl-10 text-[var(--color-text)] placeholder-[var(--color-text-muted)] focus:ring-primary-text focus:border-primary-text py-2.5"
              placeholder={t("history.search_placeholder")}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        {loading && data === null ? (
          <HistoryListSkeleton />
        ) : error && data === null ? (
          <div className="flex flex-col items-center justify-center py-16 text-center gap-3">
            <p className="text-[var(--color-text-muted)] text-sm">{t("cortar.error_conn")}</p>
            <button
              type="button"
              onClick={props.onRetry}
              className="px-4 py-2 text-sm btn-primary rounded-custom"
            >
              {t("billing.success_retry")}
            </button>
          </div>
        ) : (
          <section className="space-y-4 mt-6">
            {lockedCount !== null && lockedCount > 0 && (
              <div className="relative rounded-custom border border-dashed border-[var(--color-border-custom)] bg-card p-5 text-center overflow-hidden">
                <div className="absolute inset-x-0 top-0 h-full pointer-events-none select-none opacity-30 blur-[2px]">
                  <div className="h-4 bg-[var(--color-hover)] rounded-custom mb-2 w-3/4 mx-auto" />
                  <div className="h-4 bg-[var(--color-hover)] rounded-custom mb-2 w-2/3 mx-auto" />
                  <div className="h-4 bg-[var(--color-hover)] rounded-custom w-5/6 mx-auto" />
                </div>
                <div className="relative z-10">
                  <span className="inline-block text-[10px] font-bold tracking-widest bg-primary/20 text-primary-text px-2 py-0.5 rounded-full mb-2">
                    {t("billing.pro_badge")}
                  </span>
                  <p className="text-sm text-[var(--color-text-secondary)] font-medium mb-1">
                    {t("billing.history_locked")} ({lockedCount})
                  </p>
                  <a
                    href={registryId ? `/pricing?registry_id=${registryId}` : "/pricing"}
                    className="inline-block mt-2 px-4 py-2 text-sm btn-primary rounded-custom transition-all shadow-lg active:scale-95"
                  >
                    {t("billing.history_locked_cta")}
                  </a>
                </div>
              </div>
            )}

            {years.map((year) => (
              <div key={year} className="space-y-2">
                <h2 className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-widest px-2 py-1">
                  {year}
                </h2>
                {grouped[year].map((ex) => {
                  const monthName = formatDate(ex.endDate, locale, {
                    month: "short",
                    day: undefined,
                    year: undefined,
                  })
                    .toUpperCase()
                    .substring(0, 3);
                  const personalTotal = data?.personalTotals[ex.id];
                  const totalDisplay =
                    personalTotal !== undefined
                      ? `${personalTotal >= 0 ? "+" : "-"}$${formatMoney(Math.abs(personalTotal))}`
                      : `$${formatMoney(ex.totalAmount)}`;

                  return (
                    <a
                      key={ex.id}
                      href={`/dashboard/history/${ex.id}`}
                      onClick={(e) => props.onOpenExercise(e, ex.id)}
                      data-exercise-card=""
                      className="w-full flex items-center justify-between p-4 bg-surface border border-[var(--color-border-custom)] rounded-custom hover:bg-[var(--color-hover)] hover:translate-x-1 transition-all group text-left"
                    >
                      <div className="flex items-center gap-4">
                        <div className="h-10 w-10 bg-[var(--color-hover-strong)] rounded-custom flex items-center justify-center text-[var(--color-text-secondary)] font-bold text-xs">
                          {monthName}
                        </div>
                        <div>
                          <p className="font-medium text-[var(--color-text)] leading-tight">
                            {t("history.cut_label")}{" "}
                            {formatDate(ex.endDate, locale, {
                              month: "long",
                              year: "numeric",
                              day: undefined,
                            })}
                          </p>
                          <p className="text-xs text-[var(--color-text-muted)]">
                            {ex.transactionCount === 1
                              ? t("history.expenses_one")
                              : t("history.expenses_other", { n: ex.transactionCount })}{" "}
                            &bull; {t("history.total_label")} {totalDisplay} &bull;{" "}
                            {formatDate(ex.endDate, locale, {
                              day: "numeric",
                              month: "short",
                              year: "numeric",
                            })}
                          </p>
                        </div>
                      </div>
                      <svg
                        className="h-5 w-5 text-[var(--color-text-muted)] group-hover:text-primary-text"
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
                    </a>
                  );
                })}
              </div>
            ))}
          </section>
        )}

        {isEmpty && (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="bg-[var(--color-hover)] p-4 rounded-full mb-4">
              <svg
                className="h-12 w-12 text-[var(--color-text-muted)]"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                />
              </svg>
            </div>
            <h3 className="text-lg font-medium text-[var(--color-text-secondary)]">
              {t("history.empty_title")}
            </h3>
            <p className="text-[var(--color-text-muted)] mt-2 max-w-xs mx-auto">
              {t("history.empty_desc")}
            </p>
          </div>
        )}

        <footer className="mt-12 text-center border-t border-[var(--color-border-custom)] pt-6">
          <p className="text-[var(--color-text-muted)] text-xs italic">
            {t("history.footer_note")}
          </p>
        </footer>
      </div>
    </main>
  );
}
