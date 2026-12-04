import type { ReactNode } from "react";
import { formatDate, formatTime, t as translate, type Locale } from "../../lib/i18n";

/**
 * A label stitched into one of the card's edges, right-aligned.
 *
 * A card-coloured tab with only the text coloured: the card's border runs
 * behind it, so the label reads as cut into the edge.
 *
 * - top: the card's kind. It rises 9px above the card, inside the list's
 *   12px gap between cards. It used to sit at the end of the title row, a
 *   `truncate` flex container: the description can't shrink and the badge
 *   couldn't either, so a long one pushed it under the overflow ("Pen…").
 * - bottom: where an instalment stands. Flush with the card — it must not
 *   hang below it, or it would meet the next card's top label in that gap.
 *
 * The active book's list and the history's cut detail both build their cards
 * from these, so the two can't drift apart again.
 */
export function EdgeLabel(props: {
  edge: "top" | "bottom";
  tone: "amber" | "indigo" | "sky";
  children: ReactNode;
}) {
  const tone = {
    amber: "text-amber-300",
    indigo: "text-indigo-300",
    sky: "text-sky-300",
  }[props.tone];
  return (
    <span
      className={`pointer-events-none absolute right-3 px-2 text-[10px] font-semibold uppercase tracking-wide leading-4 rounded-t bg-card ${
        props.edge === "top" ? "-top-2.5" : "-bottom-px"
      } ${tone}`}
    >
      {props.children}
    </span>
  );
}

/**
 * The line under an expense's description: when it was made, then who paid.
 *
 * Phones: date and the paid-by chip share one row so the card stays short; a
 * chip that doesn't fit (a long name next to a "15 ene 2024 • 04:30 a.m."
 * date) drops to its own row rather than being cut. From sm up the wrapper is
 * inline again and its children flow as before.
 */
export function PaidByMeta(props: {
  createdAt: Date | string;
  paidByUser: { name: string } | null | undefined;
  isPaidByMe: boolean;
  locale?: Locale;
}) {
  const locale = props.locale ?? "es";
  const badge = `text-xs px-1.5 py-0.5 rounded ${
    props.isPaidByMe
      ? "bg-emerald-500/20 text-emerald-400"
      : "bg-slate-300 text-slate-800 font-bold"
  }`;
  const name = props.isPaidByMe ? translate(locale, "tx.paid_by_you") : props.paidByUser?.name;

  return (
    <div className="text-sm text-zinc-400">
      <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 sm:inline">
        <span className="shrink-0">
          {formatDate(props.createdAt, locale)} &bull; {formatTime(props.createdAt, locale)}
        </span>
        {props.paidByUser && name && (
          <>
            <span className="hidden sm:inline">
              {" • "}
              <span className={badge}>{name}</span>
            </span>
            <span className={`min-w-0 truncate sm:hidden ${badge}`}>{name}</span>
          </>
        )}
      </span>
    </div>
  );
}

/**
 * The money column of a card: what the movement means for you, and for an
 * instalment what each one costs.
 *
 * It keeps its width and never wraps. It used to be a flex item like any
 * other, so a long description could squeeze it until "de $149.00" broke
 * after "de"; the description is what gives way now (it truncates).
 */
export function AmountBlock(props: { tone: string; of?: string; children: ReactNode }) {
  return (
    <div className="text-right flex flex-col items-end shrink-0">
      <span className={`text-xl font-bold ${props.tone}`}>{props.children}</span>
      {props.of && <span className="text-xs text-zinc-400 whitespace-nowrap">{props.of}</span>}
    </div>
  );
}
