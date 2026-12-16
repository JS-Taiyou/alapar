import type { MouseEvent } from "react";
import { formatMoney } from "../../lib/format";
import { formatDate, formatTime, t as translate, type Locale } from "../../lib/i18n";
import type { SerializedExercise, SerializedTransaction } from "../../lib/cache";
import type { Participant } from "../../lib/types";
import { ExerciseDetailSkeleton } from "../ui/Skeleton";
import { AmountBlock, EdgeLabel, PaidByMeta } from "../ui/TransactionCardParts";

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
      <main className="flex-1 overflow-y-auto overscroll-contain custom-scrollbar">
        <div className="max-w-2xl mx-auto px-4 py-8">
          <header className="mb-8 flex items-center gap-4">
            <a
              className="p-2 hover:bg-[var(--color-hover-strong)] rounded-custom text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors"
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
              <div className="h-7 w-48 animate-pulse rounded-custom bg-[var(--color-hover-strong)]" />
              <div className="h-4 w-36 animate-pulse rounded-custom bg-[var(--color-hover-strong)]" />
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
          <h1 className="text-2xl font-bold text-[var(--color-text)] mb-2">
            {t("history.not_found")}
          </h1>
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
    <main className="flex-1 overflow-y-auto overscroll-contain custom-scrollbar">
      <div className="max-w-2xl mx-auto px-4 py-8">
        <header className="mb-8 flex items-center gap-4">
          <a
            className="p-2 hover:bg-[var(--color-hover-strong)] rounded-custom text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors"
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
            <p className="text-[var(--color-text-muted)] text-sm">
              {exercise.transactionCount === 1
                ? t("history.movements_one")
                : t("history.movements_other", { n: exercise.transactionCount })}{" "}
              &bull; {t("history.total_label")} {personalTotal >= 0 ? "+" : "-"}$
              {formatMoney(Math.abs(personalTotal))}
            </p>
          </div>
        </header>

        {/* Same cards as the active book's list (see TransactionCardParts):
            neutral surface, kind and instalment labels on the edges. A closed
            cut is read-only, so a description that truncates repeats itself in
            `title` — there is no editor to open for the full text. */}
        <div className="space-y-4">
          {transactions.map((tx) => {
            const paidByUser = participantMap.get(tx.userPaid) ?? null;
            const relatedDesc = tx.relatedTransactionId
              ? transactions.find((other) => other.id === tx.relatedTransactionId)?.description
              : undefined;

            if (tx.type === "pago" || tx.type === "ajuste") {
              const isPayment = tx.type === "pago";
              const isPayer = tx.userPaid === currentUserId;
              const recipientSplit = tx.splitJson.splits[0];
              const recipientUser = recipientSplit
                ? (participantMap.get(recipientSplit.userId) ?? null)
                : null;
              const amountColor = isPayment
                ? "text-[var(--color-accent-payment)]"
                : "text-[var(--color-accent-adjustment)]";
              // An ajuste's recipient is the debtor. Cuts made while
              // perform_corte split to the creditor left no debtor — the
              // recipient is the payer — and there is nobody to name.
              const debtor =
                recipientUser && recipientUser.id !== tx.userPaid ? recipientUser : null;

              let label = "";
              if (!isPayment) {
                if (isPayer && debtor) {
                  label = t("tx.adjustment_owed_by", { name: debtor.name });
                } else if (!isPayer && paidByUser) {
                  label = t("tx.adjustment_owed_to", { name: paidByUser.name });
                }
              } else if (isPayer && recipientUser) {
                label = t("tx.paid_to", { name: recipientUser.name });
              } else if (!isPayer && paidByUser) {
                label = t("tx.received_from", { name: paidByUser.name });
              }

              return (
                <div
                  key={tx.id}
                  className={`relative w-full bg-card p-4 sm:p-5 rounded-custom border-l-4 border border-[var(--color-border-custom)] flex justify-between items-center gap-3 ${
                    isPayment
                      ? "border-l-[var(--color-accent-payment)]"
                      : "border-l-[var(--color-accent-adjustment)]"
                  }`}
                >
                  <EdgeLabel edge="top" tone={isPayment ? "indigo" : "violet"}>
                    {isPayment ? t("tx.badge_payment") : t("tx.badge_adjustment")}
                  </EdgeLabel>
                  <div className="flex flex-col min-w-0">
                    <span
                      className="text-base sm:text-lg font-semibold text-[var(--color-text)] truncate"
                      title={tx.description}
                    >
                      {tx.description}
                    </span>
                    <span className="text-sm text-[var(--color-text-muted)]">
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
                          <span className="text-[var(--color-text-muted)]">
                            {t("history.linked", { description: relatedDesc })}
                          </span>
                        </>
                      )}
                    </span>
                  </div>
                  <AmountBlock tone={amountColor}>
                    {isPayer ? "+" : "-"}${formatMoney(tx.originalAmount)}
                  </AmountBlock>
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
            const isZero = Math.abs(personalBalance) < 0.005;
            const isPositive = personalBalance >= 0;

            return (
              <div
                key={tx.id}
                className="relative w-full bg-card p-4 sm:p-5 rounded-custom border-l-4 border-l-[var(--color-accent-expense)] border border-[var(--color-border-custom)] flex justify-between items-center gap-3"
              >
                {tx.type === "parcialidad" && tx.installmentCurrent && tx.installmentTotal && (
                  <EdgeLabel edge="bottom" tone="sky">
                    {t("tx.badge_installment", {
                      current: tx.installmentCurrent,
                      total: tx.installmentTotal,
                    })}
                  </EdgeLabel>
                )}
                <div className="flex flex-col min-w-0">
                  <span
                    className="text-base sm:text-lg font-semibold text-[var(--color-text)] truncate"
                    title={tx.description}
                  >
                    {tx.description}
                  </span>
                  <PaidByMeta
                    createdAt={tx.createdAt}
                    paidByUser={paidByUser}
                    isPaidByMe={isPaidByMe}
                    locale={locale}
                  />
                </div>
                <AmountBlock
                  tone={
                    isZero
                      ? "text-[var(--color-text-muted)]"
                      : isPositive
                        ? "text-[var(--color-accent-positive)]"
                        : "text-[var(--color-accent-negative)]"
                  }
                  of={t("tx.of_total", { total: formatMoney(perInstallmentTotal) })}
                >
                  {isZero ? "" : isPositive ? "+" : "-"}${formatMoney(Math.abs(personalBalance))}
                </AmountBlock>
              </div>
            );
          })}
        </div>
      </div>
    </main>
  );
}
