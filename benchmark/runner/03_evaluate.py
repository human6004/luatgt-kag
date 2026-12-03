"""Evaluate stored WebApp responses offline with the v4.2 rubric."""
import argparse
from datetime import date
from pathlib import Path
from unicodedata import normalize

from common import (BENCH, ROOT, checked_rows, dataset_id, dumps, finite_number,
                    load_csv, now, output_file, read_json, source_catalog, validate, write_csv)

VERSION = '4.2'
RUBRIC = '4.2'
FIELDS = ('run_id', 'dataset_id', 'evaluation_id', 'qid', 'category', 'case_group',
          'conversation_id', 'turn_index', 'conversation_type', 'reasoning_level',
          'expression_tags', 'content_tags', 'status', 'expected_behavior',
          'actual_behavior', 'metrics', 'review', 'provenance')
BEHAVIORS = {'ANSWERED': 'ANSWER', 'CLARIFY': 'CLARIFY', 'KAG_ABSTAINED': 'ABSTAIN'}
CITATION_METRICS = ('citation_precision', 'citation_recall')
IDENTITY = ('doc_id', 'unit_id', 'sign_id', 'field')


def metric(n=None, d=None, *, reason='', method='rule'):
    """Represent a measured fraction or explicit N/A with its denominator and reason."""
    return dict(value=n/d if n is not None and d else None, numerator=n, denominator=d,
                reason=reason if n is None or not d else '', method=method)


def quote_key(text):
    """Normalize canonical Unicode and whitespace, preserving all other characters."""
    return ' '.join(normalize('NFC', text).split())


def identity_matches(citation, gold):
    """Use exact unit or sign; the verified anchor is optional for a sign citation."""
    return (citation.get('doc_id') == gold['doc_id']
            and citation.get('sign_id') == gold['sign_id']
            and (gold['sign_id'] is not None or citation.get('unit_id') == gold['unit_id'])
            and citation.get('field') == gold['field'])


def source_problem(citation, catalog, reference_date):
    """Check the complete quote and identity before awarding any relevance credit."""
    doc_id, unit_id, sign_id, field = (citation.get(k) for k in IDENTITY)
    quote = citation.get('quote')
    if (not isinstance(doc_id, str) or not doc_id.strip()
            or any(value is not None and (not isinstance(value, str) or not value.strip())
                   for value in (unit_id, sign_id))
            or field not in (('moTa', 'ten') if sign_id else ('text',) if unit_id else ('title',))
            or not isinstance(quote, str) or not quote_key(quote)):
        return 'INVALID_SOURCE', 'INVALID_CITATION_FIELDS'
    key, identity = ('sign_id', sign_id) if sign_id else ('unit_id', unit_id) if unit_id else ('doc_id', doc_id)
    doc = catalog['doc_id'].get(doc_id)
    record = catalog[key].get(identity)
    if doc is None or record is None:
        return 'UNCONFIRMED', 'SOURCE_ID_NOT_IN_CORPUS'
    if (key != 'doc_id' and record.get('doc_id') != doc_id
            or sign_id and unit_id is not None and record.get('unit_id') != unit_id):
        return 'INVALID_SOURCE', 'SOURCE_ID_BINDING_MISMATCH'
    corpus_text = record.get({'moTa': 'mo_ta'}.get(field, field), '')
    if quote_key(quote) not in quote_key(corpus_text or ''):
        return 'INVALID_SOURCE', 'QUOTE_NOT_IN_CORPUS_FIELD'
    if 'source' in citation:
        source = citation['source']
        start, end = citation.get('start'), citation.get('end')
        if (not isinstance(source, dict) or source.get('entity_id') != identity
                or not isinstance(source.get('text'), str)
                or type(start) is not int or type(end) is not int
                or not 0 <= start < end <= len(source['text'])
                or source['text'][start:end] != quote):
            return 'INVALID_SOURCE', 'ARCHIVED_SOURCE_SPAN_MISMATCH'
    if reference_date and field != 'title':
        window = catalog.get('effective_windows', {}).get(identity, {})
        start_date = (window.get('from') or record.get('ngay_hieu_luc')
                      or doc.get('effective_from') or doc.get('consolidation_as_of'))
        end_date = window.get('until') or record.get('ngay_het_hieu_luc') or doc.get('effective_to')
        if ((start_date and reference_date < start_date)
                or (end_date and reference_date >= end_date)):
            return 'INVALID_DATE', 'OUTSIDE_DECLARED_EFFECTIVE_PERIOD'
    return None


def citation_details(citations, gold, catalog, *, reference_date=None, supplementary=()):
    """Classify each raw citation. Only explicit gold entries can satisfy groups."""
    rows, seen, seen_invalid = [], set(), set()
    for index, citation in enumerate(citations, 1):
        row = dict(citation_index=index, classification='INVALID_SOURCE',
                   reason='MALFORMED_CITATION', groups=[], counted=True)
        rows.append(row)
        problem = (source_problem(citation, catalog, reference_date) if isinstance(citation, dict)
                   else ('INVALID_SOURCE', 'MALFORMED_CITATION'))
        if problem:
            row.update(classification=problem[0], reason=problem[1])
            key = dumps(citation)
            if key in seen_invalid:
                row.update(classification='DUPLICATE', reason='SAME_INVALID_CITATION', counted=False)
            seen_invalid.add(key)
            continue
        # Validate before dedup so corrupt offsets or anchor IDs cannot hide behind a good citation.
        identity = tuple(citation.get(k) for k in IDENTITY)
        if citation.get('sign_id'):
            identity = (identity[0], None, *identity[2:])
        quote = quote_key(citation['quote'])
        key = (identity, quote)
        if key in seen:
            row.update(classification='DUPLICATE', reason='SAME_SOURCE_FIELD_AND_QUOTE', counted=False)
            continue
        seen.add(key)
        if not gold:
            row.update(classification='NOT_APPLICABLE', reason='NO_GOLD_EVIDENCE')
            continue
        candidates = [g for g in gold if identity_matches(citation, g)]
        groups = {g['requirement_group'] for g in candidates if quote_key(g['quote']) in quote}
        if groups:
            row.update(classification='GOLD', reason='', groups=sorted(groups))
        elif any(identity_matches(citation, g) and quote_key(g['quote']) in quote for g in supplementary):
            row.update(classification='SUPPLEMENTARY', reason='REVIEWED_SUPPORT')
        elif candidates:
            row.update(classification='INSUFFICIENT_SPAN', reason='GOLD_QUOTE_NOT_IN_CITATION')
        else:
            row.update(classification='UNCONFIRMED', reason='NO_REVIEWED_MATCH')
    return rows


def citation_scores(citations, gold, catalog=None, *, reference_date=None):
    """Pool citations for precision and independent evidence requirements for recall."""
    precision, recall = CITATION_METRICS
    method = 'source_comparison'
    if not gold or catalog is None:
        reason = 'SOURCE_CATALOG_REQUIRED' if gold else 'NO_GOLD_EVIDENCE'
        return {key: metric(reason=reason, method=method) for key in CITATION_METRICS}
    details = citation_details(citations, gold, catalog, reference_date=reference_date)
    counts = [row for row in details if row['counted']]
    required = {g['requirement_group'] for g in gold}
    matched = {group for row in counts for group in row['groups']}
    return {
        precision: metric(sum(row['classification'] == 'GOLD' for row in counts), len(counts),
                          method=method, reason='NO_PREDICTED_CITATIONS'),
        recall: metric(len(matched), len(required), method=method),
    }


def reviews_for(path, run, evaluated_id, result_id, reference_dates):
    """Accept only an explicitly confirmed worksheet for these exact responses and gold."""
    if path is None:
        return {}, None
    value = read_json(path)
    keys = {'run_id', 'dataset_id', 'result_id', 'rubric_version', 'reference_dates', 'reviewer', 'reviews'}
    if (not isinstance(value, dict) or set(value) != keys
            or value['run_id'] != run['run_id'] or value['dataset_id'] != evaluated_id
            or value['result_id'] != result_id or value['rubric_version'] != RUBRIC
            or value['reference_dates'] != reference_dates):
        raise ValueError('Review does not match this run, responses, dataset, legal dates and rubric')
    if not isinstance(value['reviewer'], str) or not value['reviewer'].strip():
        raise ValueError('Human reviewer name required')
    reviews = {}
    if not isinstance(value['reviews'], list):
        raise ValueError('reviews must be an array')
    for row in value['reviews']:
        if (not isinstance(row, dict) or set(row) != {'qid', 'status', 'rationale'}
                or not isinstance(row['qid'], str) or row['qid'] not in reference_dates or row['qid'] in reviews
                or row['status'] not in ('PASS', 'FAIL', 'PENDING')
                or not isinstance(row['rationale'], str) or not row['rationale'].strip()):
            raise ValueError('Review requires an eligible unique QID, PASS/FAIL/PENDING and rationale')
        reviews[row['qid']] = row
    return reviews, value['reviewer']


def reusable_qids(original, updated):
    """Reuse an archived reply only when its exact conversation prefix is unchanged."""
    original_prefixes = {}
    reusable = set()
    for rows, is_original in ((original, True), (updated, False)):
        prefixes = {}
        for row in rows:
            cid = row['conversation_id']
            prefix = prefixes.setdefault(cid, [])
            prefix.append((row['qid'], row['turn_index'], row['question']))
            signature = (cid, tuple(prefix))
            if is_original:
                original_prefixes[row['qid']] = signature
            elif original_prefixes.get(row['qid']) == signature:
                reusable.add(row['qid'])
    return reusable


def saved_run(results_path):
    """Verify immutable run snapshots and row-level source run IDs before scoring."""
    checkpoint = results_path.with_name(results_path.name.replace('ketqua_', 'checkpoint_')).with_suffix('.json')
    run = read_json(checkpoint)
    if dataset_id(run['dataset_snapshot']) != run['dataset_id']:
        raise ValueError('Checkpoint dataset snapshot changed')
    expected = list(run['results'].values())
    saved = load_csv(results_path)
    rendered = [{k: dumps(v) if isinstance(v, (dict, list)) else '' if v is None else str(v)
                 for k, v in row.items()} for row in expected]
    for row in saved + rendered:
        if 'answer' in row:
            row['answer'] = row['answer'].replace('\r\n', '\n').replace('\r', '\n')
    if saved != rendered:
        raise ValueError('Result CSV differs from checkpoint')
    questions = {q['qid']: q for q in run['dataset_snapshot']}
    replacements = {r['qid']: r['source_run_id'] for r in run.get('result_replacements', [])}
    for qid, row in run['results'].items():
        q = questions[qid]
        if (row['qid'] != qid or row['run_id'] != replacements.get(qid, run['run_id'])
                or row['conversation_id'] != q['conversation_id'] or row['turn_index'] != q['turn_index']
                or (row['response'].get('question') is not None and row['response']['question'] != q['question'])):
            raise ValueError(f'Result identity differs from checkpoint dataset: {qid}')
    return checkpoint, run


def score(question, result, review=None, catalog=None, *, reusable=True, reference_date=None):
    """Keep archived performance independent of the gold and conversation reuse."""
    actual = BEHAVIORS.get(result['status'])
    observed = reusable and actual is not None
    attempted = result['attempts'] > 0
    resolved = result['status'] not in ('SENDING', 'PROCESSING', 'INTERRUPTED')
    reason = 'REQUIRES_RERUN' if not reusable else 'NO_CHAT_BEHAVIOR_OBSERVED'
    metrics = {
        'correctness': metric(reason='HUMAN_REVIEW_REQUIRED' if observed else reason, method='human_review'),
        'behavior_accuracy': metric(int(actual == question['expected_behavior']), 1)
        if observed else metric(reason=reason),
    }
    if observed and question['expected_behavior'] == 'ANSWER':
        metrics.update(citation_scores(result['response'].get('citations') or [],
                                       question['gold_evidence'], catalog, reference_date=reference_date))
    else:
        metrics.update({key: metric(reason='NOT_APPLICABLE' if observed else reason,
                                    method='source_comparison') for key in CITATION_METRICS})
    if observed and review and review['status'] in ('PASS', 'FAIL'):
        metrics['correctness'] = metric(int(review['status'] == 'PASS'), 1, method='human_review')
    for name, numerator in (('api_success_rate', int(result['api_success'])),
                            ('timeout_rate', int(result['timeout']))):
        metrics[name] = (metric(numerator, 1) if attempted and (resolved or name == 'timeout_rate') else
                         metric(reason='REQUEST_OUTCOME_UNRESOLVED' if attempted else 'NOT_EXECUTED'))
    latency = result['latency_ms']
    metrics['latency_ms'] = (dict(value=latency, numerator=latency, denominator=1, reason='', method='measurement')
                             if attempted and finite_number(latency) else metric(reason='LATENCY_UNOBSERVED_OR_NOT_EXECUTED', method='measurement'))
    return actual, metrics


def iso_date(value):
    """Require an ISO calendar date when a benchmark reference date is supplied."""
    return date.fromisoformat(value).isoformat()


def repository_path(path):
    path = path.resolve()
    return path.relative_to(ROOT).as_posix() if path.is_relative_to(ROOT) else str(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--results', type=Path, required=True)
    parser.add_argument('--dataset', type=Path, help='Optional comparison dataset. By default use the run checkpoint snapshot.')
    parser.add_argument('--reference-date', type=iso_date, help='Gold review date, overriding the run date')
    parser.add_argument('--evidence-policy', type=Path, default=BENCH / 'data/evidence_policy.json',
                        help='Reviewed clause-level effective windows')
    parser.add_argument('--reviews', type=Path)
    parser.add_argument('--output-dir', default=str(BENCH / 'evaluation'))
    args = parser.parse_args()
    checkpoint, run = saved_run(args.results)
    original = run['dataset_snapshot']
    updated = checked_rows(args.dataset) if args.dataset else original
    errors = validate([{k: v for k, v in q.items() if k != 'legal_reference_date'} for q in updated])
    if errors:
        raise ValueError('\n'.join(errors))
    questions = {q['qid']: q for q in updated}
    if set(questions) != {q['qid'] for q in original}:
        raise ValueError('Revised dataset must have the same QIDs as the archived snapshot')
    reusable = reusable_qids(original, updated)
    evaluated_id = dataset_id(updated)
    expected = list(run['results'].values())
    result_id = dataset_id(expected)
    eligible = {r['qid'] for r in expected if r['qid'] in reusable and r['status'] in BEHAVIORS}
    dates = {r['qid']: questions[r['qid']].get('legal_reference_date') or args.reference_date
             or r.get('metadata', {}).get('query_date') for r in expected}
    review_dates = {qid: value for qid, value in dates.items() if qid in eligible}
    reviews, reviewer = reviews_for(args.reviews, run, evaluated_id, result_id, review_dates)
    path = output_file(args.output_dir, 'evaluate', 'csv')
    catalog = source_catalog(updated, citations=[c for r in expected for c in r['response'].get('citations') or []])
    catalog['effective_windows'] = read_json(args.evidence_policy)['effective_windows']
    evaluated, template = [], []
    for result in expected:
        q = questions[result['qid']]
        qid = q['qid']
        reference_date = dates[qid]
        actual, metrics = score(q, result, reviews.get(qid), catalog,
                                reusable=qid in reusable, reference_date=reference_date)
        attrs = q['question_attributes']
        evaluated.append(dict(run_id=run['run_id'], dataset_id=evaluated_id, evaluation_id=path.stem,
                              qid=qid, category=q['category'], case_group=q['case_group'],
                              conversation_id=q['conversation_id'], turn_index=q['turn_index'],
                              conversation_type=attrs['conversation_type'], reasoning_level=q['reasoning_level'],
                              expression_tags=attrs['expression_tags'], content_tags=attrs['content_tags'],
                              status=result['status'], expected_behavior=q['expected_behavior'], actual_behavior=actual,
                              metrics=metrics, review=reviews.get(qid, {}),
                              provenance=dict(evaluated_at=now(), benchmark_evaluator=VERSION,
                                              checkpoint=repository_path(checkpoint), source_run_id=result['run_id'],
                                              source_dataset_id=run['dataset_id'], result_id=result_id,
                                              reference_date=reference_date, reusable=qid in reusable, reviewer=reviewer)))
        if qid in eligible:
            template.append(dict(qid=qid, status='PENDING', rationale='Ghi lý do và căn cứ đã đối chiếu.'))
    write_csv(path, evaluated, FIELDS)
    template_path = path.with_name(path.stem + '_review_template.json')
    with template_path.open('x', encoding='utf-8') as stream:
        stream.write(dumps(dict(run_id=run['run_id'], dataset_id=evaluated_id, result_id=result_id,
                               rubric_version=RUBRIC, reference_dates=review_dates,
                               reviewer='', reviews=template)) + '\n')
    print(path)
    print(template_path)


if __name__ == '__main__':
    main()
