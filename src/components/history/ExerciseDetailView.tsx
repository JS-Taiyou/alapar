import type { MouseEvent } from "react";
import { formatMoney } from "../../lib/format";
import { formatDate, formatTime, t as translate, type Locale } from "../../lib/i18n";
import type { SerializedExercise, SerializedTransaction } from "../../lib/cache";
import type { Participant } from "../../lib/types";
import { ExerciseDetailSkeleton } from "../ui/Skeleton";

export interface ExerciseDetailData {
  exercise: SerializedExercise;
  transactions: SerializedTransaction[];
  participants: Participant[];
  personalTotal: number;
}

interface ExerciseDetailViewProps {
  locale: Locale;
  currentUserId: string;
  data: ExerciseDetailData | null;
  loading: boolean;
  notFound: boolean;
  onBack: (e: MouseEvent<HTMLAnchorElement>) => void;
}

export default function ExerciseDetailView(props: ExerciseDetailViewProps) {
  const { locale, currentUserId, data, loading, notFound } = props;
  const t = (key: string, params?: Record<string, string | number>) =>
    translate(locale, key, params);

  if (loading && data === null) {
    return (
      <main className="flex-1 overflow-y-auto custom-scrollbar">
        <div className="max-w-2xl mx-auto px-4 py-8">
          <header className="mb-8 flex items-center gap-4">
            <a
              className="p-2 hover:bg-slate-800 rounded-custom text-slate-400 hover:text-white transition-colors"
              href="/dashboard/history"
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
            <div className="space-y-2">
              <div className="h-7 w-48 animate-pulse rounded-custom bg-white/[0.06]" />
              <div className="h-4 w-36 animate-pulse rounded-custom bg-white/[0.06]" />
            </div>
          </header>
          <ExerciseDetailSkeleton />
        </div>
      </main>
    );
  }

  if (notFound || !data) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center">
          <h1 className="text-2xl font-bold text-white mb-2">{t("history.not_found")}</h1>
          <a
            href="/dashboard/history"
            onClick={props.onBack}
            className="text-primary-text hover:underline"
          >
            {t("history.back")}
          </a>
        </div>
      </div>
    );
  }

  const { exercise, transactions, participants, personalTotal } = data;
  const participantMap = new Map(participants.map((p) => [p.id, p]));
  const monthYear = formatDate(exercise.endDate, locale, {
    month: "long",
    year: "numeric",
    day: undefined,
  });

  return (
    <main className="flex-1 overflow-y-auto custom-scrollbar">
      <div className="max-w-2xl mx-auto px-4 py-8">
        <header className="mb-8 flex items-center gap-4">
          <a
            className="p-2 hover:bg-slate-800 rounded-custom text-slate-400 hover:text-white transition-colors"
            href="/dashboard/history"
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
            <h1 className="text-2xl font-bold tracking-tight">
              {t("history.cut_label")} {monthYear}
            </h1>
            <p className="text-slate-400 text-sm">
              {exercise.transactionCount === 1
                ? t("history.movements_one")
                : t("history.movements_other", { n: exercise.transactionCount })}{" "}
              &bull; {t("history.total_label")} {personalTotal >= 0 ? "+" : "-"}$
              {formatMoney(Math.abs(personalTotal))}
            </p>
          </div>
        </header>

        <div className="space-y-4">
          {transactions.map((tx) => {
            const paidByUser = participantMap.get(tx.userPaid) ?? null;
            const relatedDesc = tx.relatedTransactionId
              ? transactions.find((other) => other.id === tx.relatedTransactionId)?.description
              : undefined;

            if (tx.type === "pago" || tx.type === "ajuste") {
              const isPayer = tx.userPaid === currentUserId;
              const recipientSplit = tx.splitJson.splits[0];
              const recipientUser = recipientSplit
                ? (participantMap.get(recipientSplit.userId) ?? null)
                : null;
              const formattedAmount = formatMoney(tx.originalAmount);
              const badgeBg =
                tx.type === "pago"
                  ? "bg-indigo-500/20 text-indigo-300 border-l-indigo-500"
                  : "bg-amber-500/20 text-amber-300 border-l-amber-500";
              const badgeText =
                tx.type === "pago" ? t("tx.badge_payment") : t("tx.badge_adjustment");
              const amountColor = tx.type === "pago" ? "text-indigo-400" : "text-amber-400";

              let label = "";
              if (isPayer && recipientUser) {
                label = t("tx.paid_to", { name: recipientUser.name });
              } else if (!isPayer && paidByUser) {
                label = t("tx.received_from", { name: paidByUser.name });
              }

              return (
                <div
                  key={tx.id}
                  className={`bg-card p-5 rounded-custom border-l-4 ${badgeBg} border border-white/5 flex justify-between items-center`}
                >
                  <div className="flex flex-col">
                    <span className="text-lg font-semibold text-white flex items-center gap-2">
                      {tx.description}
                      <span className={`text-xs font-medium px-2 py-0.5 rounded ${badgeBg}`}>
                        {badgeText}
                      </span>
                    </span>
                    <span className="text-sm text-zinc-400">
                      {formatDate(tx.createdAt, locale)} &bull; {formatTime(tx.createdAt, locale)}
                      {label && (
                        <>
                          {" "}
                          &bull; <span className={amountColor}>{label}</span>
                        </>
                      )}
                      {relatedDesc && (
                        <>
                          {" "}
                          &bull;{" "}
                          <span className="text-slate-400">
                            {t("history.linked", { description: relatedDesc })}
                          </span>
                        </>
                      )}
                    </span>
                  </div>
                  <div className="text-right flex flex-col items-end">
                    <span className={`text-xl font-bold ${amountColor}`}>
                      {isPayer ? "+" : "-"}${formattedAmount}
                    </span>
                  </div>
                </div>
              );
            }

            const isPaidByMe = tx.userPaid === currentUserId;
            const userSplit = tx.splitJson.splits.find((s) => s.userId === currentUserId);
            const divisor =
              tx.type === "parcialidad" && tx.installmentTotal ? tx.installmentTotal : 1;
            const perInstallmentTotal = tx.originalAmount / divisor;
            const perInstallmentSplit = (userSplit?.amount ?? 0) / divisor;
            const personalBalance = isPaidByMe
              ? perInstallmentTotal - perInstallmentSplit
              : -perInstallmentSplit;
            const isPositive = personalBalance >= 0;

            return (
              <div
                key={tx.id}
                className="bg-card p-5 rounded-custom border border-white/5 flex justify-between items-center"
              >
                <div className="flex flex-col">
                  <span className="text-lg font-semibold text-white">{tx.description}</span>
                  <span className="text-sm text-zinc-400">
                    {formatDate(tx.createdAt, locale)} &bull; {formatTime(tx.createdAt, locale)}
                    {paidByUser && (
                      <>
                        {" "}
                        &bull;{" "}
                        <span
                          className={`text-xs px-1.5 py-0.5 rounded ${
                            isPaidByMe
                              ? "bg-emerald-500/20 text-emerald-400"
                              : "bg-slate-300 text-slate-800 font-bold"
                          }`}
                        >
                          {isPaidByMe ? t("tx.paid_by_you") : paidByUser.name}
                        </span>
                      </>
                    )}
                    {tx.type === "parcialidad" && tx.installmentCurrent && tx.installmentTotal && (
                      <>
                        {" "}
                        &bull;{" "}
                        <span className="text-xs font-semibold px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-400">
                          {t("tx.badge_installment", {
                            current: tx.installmentCurrent,
                            total: tx.installmentTotal,
                          })}
                        </span>
                      </>
                    )}
                  </span>
                </div>
                <div className="text-right flex flex-col items-end">
                  <span
                    className={`text-xl font-bold ${isPositive ? "text-emerald-400" : "text-red-400"}`}
                  >
                    {isPositive ? "+" : "-"} ${formatMoney(Math.abs(personalBalance))}
                  </span>
                  <span className="text-xs text-zinc-400">
                    {t("tx.of_total", {
                      total: formatMoney(perInstallmentTotal),
                    })}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </main>
  );
}
