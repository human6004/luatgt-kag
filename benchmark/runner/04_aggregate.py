"""Step 4: aggregate saved evaluation fractions with explicit denominators and coverage."""
import argparse
import json
import math
from collections import Counter, defaultdict
from pathlib import Path
from common import BENCH, ROOT, dataset_id, dumps, load_csv, now, output_file, finite_number

FRACTIONS = ('api_success_rate', 'timeout_rate', 'behavior_accuracy', 'correctness',
             'citation_precision', 'citation_recall')


def percentile(values, p):
    """Return a linearly interpolated quantile, or None when latency is unobserved."""
    if not values:
        return None
    values = sorted(values)
    position = (len(values) - 1) * p
    lower, upper = math.floor(position), math.ceil(position)
    return values[lower] + (values[upper] - values[lower]) * (position - lower)


def aggregate(rows):
    """Pool fraction numerators/denominators; report N/A counts, reasons and latency tails."""
    result = {}
    for name in FRACTIONS:
        values = [r['metrics'][name] for r in rows if name in r['metrics']]
        known = [v for v in values if v['value'] is not None]
        n = sum(v['numerator'] for v in known)
        d = sum(v['denominator'] for v in known)
        pending = sum(v['reason'] == 'HUMAN_REVIEW_REQUIRED' for v in values)
        publish = d and (name != 'correctness' or not pending)
        result[name] = dict(value=n/d if publish else None, numerator=n, denominator=d,
                            eligible_count=len(known), na_count=len(values)-len(known),
                            na_reasons=dict(Counter(v['reason'] for v in values if v['value'] is None)))
        if name == 'correctness':
            result[name].update(confirmed_count=len(known), pending_count=pending)
    latency = [r['metrics']['latency_ms']['value'] for r in rows
               if r['metrics']['latency_ms']['value'] is not None]
    for name, p in (('latency_p50_ms', .5), ('latency_p95_ms', .95)):
        result[name] = dict(value=percentile(latency, p), sample_count=len(latency),
                            reason='' if latency else 'NO_OBSERVED_LATENCIES')
    return result


def main():
    """Read one evaluation CSV and output a new aggregate JSON without chatbot requests."""
    from common import read_json
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--evaluation', type=Path, required=True)
    parser.add_argument('--output-dir', default=str(BENCH / 'evaluation'))
    args = parser.parse_args()
    rows = load_csv(args.evaluation)
    if not rows or len({(r['run_id'], r['dataset_id'], r['evaluation_id']) for r in rows}) != 1:
        raise ValueError('Evaluation must contain exactly one run/dataset/evaluation')
    if len({r['qid'] for r in rows}) != len(rows):
        raise ValueError('Duplicate evaluation qid')
    for r in rows:
        for key in ('metrics', 'expression_tags', 'content_tags', 'provenance'):
            r[key] = json.loads(r[key])
        for value in r['metrics'].values():
            if value['value'] is not None and not finite_number(value['value']):
                raise ValueError('Invalid metric value')
    provenance = rows[0]['provenance']
    for key in ('checkpoint', 'source_dataset_id', 'result_id', 'benchmark_evaluator'):
        if len({r['provenance'].get(key) for r in rows}) != 1:
            raise ValueError('Evaluation contains inconsistent provenance')
    checkpoint = read_json(ROOT / provenance['checkpoint'])
    if (checkpoint['run_id'] != rows[0]['run_id']
            or checkpoint['dataset_id'] != provenance.get('source_dataset_id', rows[0]['dataset_id'])
            or ('result_id' in provenance and
                provenance['result_id'] != dataset_id(list(checkpoint['results'].values())))):
        raise ValueError('Evaluation/checkpoint mismatch')
    if {r['qid'] for r in rows} != set(checkpoint['results']):
        raise ValueError('Evaluation QIDs differ from the checkpoint results')
    groups = {}
    for key in ('category', 'case_group', 'reasoning_level', 'expected_behavior', 'conversation_type', 'expression_tags', 'content_tags'):
        grouped = defaultdict(list)
        for r in rows:
            labels = r[key] if isinstance(r[key], list) else [r[key]]
            for label in labels or ['none']:
                grouped[label].append(r)
        groups[key] = {label: dict(row_count=len(items), metrics=aggregate(items)) for label, items in grouped.items()}
    result = dict(run_id=rows[0]['run_id'], dataset_id=rows[0]['dataset_id'],
                  evaluation_id=rows[0]['evaluation_id'], created_at=now(),
                  benchmark_evaluator=provenance.get('benchmark_evaluator', '4.1'),
                  source_dataset_id=checkpoint['dataset_id'],
                  evaluation_file=(args.evaluation.resolve().relative_to(ROOT).as_posix()
                                   if args.evaluation.resolve().is_relative_to(ROOT) else str(args.evaluation.resolve())),
                  row_count=len(rows),
                  planned_row_count=len(checkpoint['selected_qids']),
                  reused_count=sum(r['provenance'].get('reusable', True) for r in rows),
                  rerun_qids=[r['qid'] for r in rows if not r['provenance'].get('reusable', True)],
                  status_counts=dict(Counter(r['status'] for r in rows)),
                  overall=aggregate(rows), groups=groups,
                  aggregation='Pooled numerators/denominators; tags can overlap. N/A excluded with coverage reported.')
    path = output_file(args.output_dir, 'aggregate', 'json')
    with path.open('x', encoding='utf-8') as stream:
        stream.write(dumps(result) + '\n')
    print(path)


if __name__ == '__main__':
    main()
