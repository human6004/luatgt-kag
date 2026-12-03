"""Step 5: render one aggregate JSON as a self-contained Markdown report."""
import argparse
from pathlib import Path
from common import BENCH, output_file, read_json

SECTIONS = {
    'Hiệu năng hệ thống': ('api_success_rate', 'timeout_rate', 'latency_p50_ms', 'latency_p95_ms'),
    'Chất lượng câu trả lời': ('behavior_accuracy', 'correctness'),
    'Chất lượng trích dẫn pháp luật': ('citation_precision', 'citation_recall'),
}
LABELS = dict(zip((key for keys in SECTIONS.values() for key in keys),
                  ('API Success Rate', 'Timeout Rate', 'Latency P50', 'Latency P95',
                   'Behavior Accuracy', 'Correctness', 'Citation Precision', 'Citation Recall')))


def display(name, metric):
    value = metric['value']
    if name == 'correctness' and metric.get('pending_count'):
        return 'PENDING'
    if value is None:
        return 'N/A'
    return f'{value / 1000:.2f} s' if name.startswith('latency_') else f'{value:.2%}'


def table(metrics):
    """Render metric values, denominators and unavailable reasons as Markdown rows."""
    lines = ['| Chỉ số | Giá trị | Tử số / mẫu số hoặc số mẫu | Lý do thiếu điểm |', '|---|---:|---:|---|']
    for name in LABELS:
        if name not in metrics:
            continue
        m = metrics[name]
        reasons = ', '.join(f'{key} ({value})' for key, value in m.get('na_reasons', {}).items()) or m.get('reason', '')
        coverage = m['sample_count'] if 'sample_count' in m else f'{m["numerator"]}/{m["denominator"]}'
        lines.append(f'| {LABELS[name]} | {display(name, m)} | {coverage} | {reasons} |')
    return '\n'.join(lines)


def main():
    """Read aggregate metrics and write a new report; no dataset or API mutation."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--aggregate', type=Path, required=True)
    parser.add_argument('--output-dir', default=str(BENCH / 'evaluation'))
    args = parser.parse_args()
    data = read_json(args.aggregate)
    lines = [f'# Kết quả benchmark chatbot v{data.get("benchmark_evaluator", "4.1")}', '', f'- Run: `{data["run_id"]}`',
             f'- Dataset: `{data["dataset_id"]}`', f'- Evaluation: `{data["evaluation_id"]}`',
             f'- Thời điểm tổng hợp: {data["created_at"]}',
             f'- Đã ghi nhận: {data["row_count"]}/{data["planned_row_count"]} câu.',
             f'- Trạng thái: {data["status_counts"]}', '',
             f'- Tái sử dụng cho chất lượng: {data.get("reused_count", data["row_count"])} lượt.',
             f'- Cần chạy lại: {", ".join(data.get("rerun_qids", [])) or "0 lượt"}.',
             f'- Correctness đã xác nhận: {data["overall"]["correctness"].get("confirmed_count", 0)} lượt.',
             f'- Correctness chờ xác nhận: {data["overall"]["correctness"].get("pending_count", 0)} lượt.', '',
             'Rubric và công thức nằm trong benchmark/docs/definition.md. '
             'P50/P95 dùng tất cả lượt có latency đo được trong run lưu trữ. '
             'Đọc N/A cùng độ phủ.']
    for section, keys in SECTIONS.items():
        lines += ['', f'## {section}', '', table({key: data['overall'][key] for key in keys})]
    for group, values in data['groups'].items():
        lines += ['', f'## Theo {group}', '']
        for label, value in values.items():
            lines += [f'### {label} ({value["row_count"]} câu)', '', table(value['metrics']), '']
    path = output_file(args.output_dir, 'report', 'md')
    with path.open('x', encoding='utf-8') as stream:
        stream.write('\n'.join(lines) + '\n')
    print(path)


if __name__ == '__main__':
    main()
