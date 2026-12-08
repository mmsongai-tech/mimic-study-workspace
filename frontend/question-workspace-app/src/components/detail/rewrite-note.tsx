import { useLang } from "@/hooks/use-lang";
import type { FrameReformulation } from "@/lib/api-types";

/**
 * Where an automatically rewritten aim came from: the part of the original question, what it was changed to, and what the
 * rewritten analysis cannot show. Shown on every rewritten aim of the plan and results pages.
 */
export function RewriteNote({ reformulation }: { reformulation: FrameReformulation }) {
  const { t, lang } = useLang();
  const text = t.rewrite;
  return (
    <dl className="grid gap-x-3 gap-y-1 rounded-md border border-warning/30 bg-warning/5 p-3 text-sm sm:grid-cols-[auto_1fr]">
      <dt className="font-medium text-warning">{text.from}</dt>
      <dd className="text-foreground/80">{reformulation.original_sub_question}</dd>
      <dt className="font-medium text-warning">{text.changedTo}</dt>
      <dd className="text-foreground/80">{reformulation.label[lang]}</dd>
      <dt className="font-medium text-warning">{text.note}</dt>
      <dd className="text-foreground/80">{reformulation.note[lang]}</dd>
    </dl>
  );
}
