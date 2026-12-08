import { useLang } from "@/hooks/use-lang";
import { api } from "@/lib/api";
import { Explain } from "@/components/detail/explain";
import type { StudyMethodResult } from "@/lib/api-types";

const GROUP_HEAD: Record<string, { zh: string; en: string }> = {
  group: { zh: "组别", en: "Group" }, n: { zh: "人数", en: "Patients" }, events: { zh: "发生人数", en: "Events" },
  percent: { zh: "比例 (95% CI)", en: "Percent (95% CI)" }, mean: { zh: "均值 (95% CI)", en: "Mean (95% CI)" }, median: { zh: "中位数 [四分位距]", en: "Median [IQR]" },
};

/** The outcome in each group (events and percent, or mean and median), the table a report quotes beside the figure. */
function GroupOutcomes({ rows }: { rows: Array<Record<string, unknown>> }) {
  const { lang } = useLang();
  const keys = Object.keys(rows[0] ?? {});
  return (
    <table className="w-full text-sm">
      <thead><tr>{keys.map((key) => <th key={key} className="border-b px-2 py-1 text-left font-medium">{GROUP_HEAD[key]?.[lang] ?? key}</th>)}</tr></thead>
      <tbody>{rows.map((row, i) => <tr key={i}>{keys.map((key) => <td key={key} className="border-b px-2 py-1">{String(row[key] ?? "")}</td>)}</tr>)}</tbody>
    </table>
  );
}

export function FiguresPanel({ runId, run }: { runId: string; run: StudyMethodResult | undefined }) {
  const groups = run?.tables.group_outcomes ?? [];
  if (!run?.figures.length && !groups.length) return <p className="text-sm text-muted-foreground">–</p>;
  if (!run) return null;
  return (
    <div className="space-y-2">
    {groups.length > 0 && <GroupOutcomes rows={groups} />}
    <Explain id="figures" />
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      {run.figures.map((figure, index) => (
        <figure key={index} className="rounded-md border p-2">
          <img loading="lazy" src={api.figureUrl(runId, run.output_dir, figure.file)} alt={figure.title} className="w-full rounded" />
          <figcaption className="mt-1.5 text-center text-xs text-muted-foreground">{figure.title}</figcaption>
          <div className="flex justify-center"><Explain id={figure.file} /></div>
        </figure>
      ))}
    </div>
    </div>
  );
}
