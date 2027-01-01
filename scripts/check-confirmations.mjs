import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import cases from '../apps/api/src/confirmation-tests.json' with { type: 'json' };

// 確認を伴う操作の検査を、削除したり飛ばしたりしない。一覧は apps/api/src/confirmation-tests.json。
// スキップや同名の別の検査で欠落を見逃さないように、指定したファイルで一度だけ成功したことを確かめる。
export function missingConfirmations(report, checks = cases) {
  if (Object.keys(checks).length === 0) return ['確認を伴う操作の一覧が空です'];
  const missing = [];
  for (const [operation, { file, titles }] of Object.entries(checks)) {
    if (!titles.length || new Set(titles).size !== titles.length) {
      missing.push(operation);
      continue;
    }
    const tests = report.testResults
      .filter((s) => s.name === resolve('apps/api/src', file))
      .flatMap((s) => s.assertionResults);
    for (const title of titles) {
      const matches = tests.filter((t) => t.title === title);
      if (matches.length !== 1 || matches[0].status !== 'passed')
        missing.push(`${operation}（${file} の「${title}」）`);
    }
  }
  return missing;
}

if (import.meta.main) {
  const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const missing = missingConfirmations(report);
  if (missing.length) {
    console.error(
      '確認後の変更を検査した結果が足りません。検査を戻すか、検査名やファイル名を変えたなら apps/api/src/confirmation-tests.json も直してください（一覧から消して通さない）。',
      ...missing,
    );
    process.exitCode = 1;
  } else {
    console.log(`確認後の変更を検査した ${Object.keys(cases).length} 操作の結果がそろいました。`);
  }
}
