import type { AnalysisReport } from '../types/analysis';

/** The report's facts in one ruled block, as a drawing keeps them in its corner. */
export function TitleBlock({ report }: { report: AnalysisReport }) {
  const { checked_records: checked, total_records: total } = report.coverage;
  const fields = [
    ['Log', report.filename],
    ['Checked', new Date(report.created_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })],
    ['Reviewed by', report.provenance.model_id ?? 'Basic checks'],
    ['Readings', `${checked.toLocaleString()} of ${total.toLocaleString()}`],
  ] as const;
  return <dl className="title-block" aria-label="Report details">
    {fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd title={value}>{value}</dd></div>)}
  </dl>;
}
