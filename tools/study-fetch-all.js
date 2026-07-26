/*
 * study-fetch-all.js — 큐에 담긴 링크들의 원문을 한꺼번에 뽑아 raw/ 에 저장한다.
 *
 *   node study-fetch-all.js              아직 안 뽑은 것 전부
 *   node study-fetch-all.js --only 5     5개만 (시험용)
 *   node study-fetch-all.js --force      이미 뽑은 것도 다시
 *   node study-fetch-all.js --report     뽑은 결과 요약만 보기
 *
 * 저장 위치: local/raw/<카드id>.md  (원문 무손실 — 깃에는 올라가지 않음)
 * 큐 파일에 제목·글자수·코드블록 수·실패사유가 기록된다.
 */

const fs = require('fs');
const path = require('path');
const { fetchOne } = require('./study-fetch');

const LOCAL = path.join(__dirname, '..', 'local');
const QUEUE = path.join(LOCAL, 'queue.json');
const RAW = path.join(LOCAL, 'raw');
const CONCURRENCY = 4;

function slugify(title, url, used) {
  let base = String(title || '')
    .toLowerCase()
    .replace(/[^\w가-힣\s-]/g, '')
    .trim().replace(/\s+/g, '-')
    .replace(/[가-힣]/g, '')          // 한글은 파일명에서 빼고 영문·숫자만
    .replace(/-+/g, '-').replace(/^-|-$/g, '')
    .slice(0, 40);
  if (!base || base.length < 3) {
    try {
      const u = new URL(url);
      base = (u.hostname.replace(/^www\./, '').split('.')[0] + '-' + u.pathname.split('/').filter(Boolean).pop() || '')
        .toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    } catch (e) { base = 'link'; }
  }
  if (!base) base = 'link';
  let s = base, n = 2;
  while (used.has(s)) { s = `${base}-${n++}`; }
  used.add(s);
  return s;
}

async function run() {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const onlyIdx = args.indexOf('--only');
  const limit = onlyIdx >= 0 ? Number(args[onlyIdx + 1]) : Infinity;

  const queue = JSON.parse(fs.readFileSync(QUEUE, 'utf8'));

  if (args.includes('--report')) {
    const done = queue.filter(q => q.status === 'fetched');
    const failed = queue.filter(q => q.note && q.status !== 'fetched');
    console.log(`뽑힘 ${done.length} / 전체 ${queue.length}`);
    console.log(`코드가 들어있는 자료: ${done.filter(q => q.codeCount > 0).length}건`);
    console.log('\n[가져오지 못한 것]');
    failed.forEach(q => console.log(` · ${q.kind} ${q.sourceUrl.slice(0, 70)} → ${q.note}`));
    console.log('\n[분량 많은 순 상위 12]');
    done.slice().sort((a, b) => b.chars - a.chars).slice(0, 12)
      .forEach(q => console.log(` ${String(q.chars).padStart(6)}자 · 코드${String(q.codeCount).padStart(2)} · ${q.title}`));
    return;
  }

  fs.mkdirSync(RAW, { recursive: true });
  const used = new Set(queue.filter(q => q.slug).map(q => q.slug));
  const todo = queue.filter(q => force || q.status !== 'fetched').slice(0, limit);
  console.log(`원문을 뽑을 링크 ${todo.length}개 (동시 ${CONCURRENCY}개씩)\n`);

  let idx = 0, done = 0;
  const seenContent = new Map();      // 본문 지문 → 먼저 담긴 카드 id
  async function worker() {
    while (idx < todo.length) {
      const item = todo[idx++];
      const r = await fetchOne(item.originalUrl).catch(e => ({ note: '실패: ' + e.message, markdown: '', codeBlocks: [], title: '' }));
      item.title = r.title || '(제목 없음)';
      item.kind = r.kind || item.kind;
      item.chars = (r.markdown || '').length;
      item.codeCount = (r.codeBlocks || []).length;
      item.note = r.note || '';
      item.sourceUrl = r.sourceUrl || item.sourceUrl;

      // 서로 다른 단축링크가 같은 글로 이어지는 경우가 많다 → 내용이 같으면 중복 처리
      const fingerprint = (r.markdown || '').slice(0, 400).replace(/\s+/g, '');
      if (fingerprint.length > 100 && seenContent.has(fingerprint)) {
        item.status = 'duplicate';
        item.note = '같은 내용이 이미 있음 → ' + seenContent.get(fingerprint);
        item.duplicateOf = seenContent.get(fingerprint);
        done++;
        console.log(`↩ [${done}/${todo.length}] 중복 · ${item.title.slice(0, 45)}`);
        fs.writeFileSync(QUEUE, JSON.stringify(queue, null, 2), 'utf8');
        continue;
      }

      if (r.markdown && r.markdown.length > 40) {
        if (!item.slug) item.slug = slugify(item.title, item.sourceUrl, used);
        item.id = `${item.date}_${item.slug}`;
        fs.writeFileSync(path.join(RAW, item.id + '.md'),
          `<!-- 원본: ${item.originalUrl} -->\n<!-- 정제: ${item.sourceUrl} -->\n<!-- 종류: ${item.kind} -->\n\n${r.markdown}`, 'utf8');
        item.status = 'fetched';
        if (fingerprint.length > 100) seenContent.set(fingerprint, item.id);
        if (r.codeBlocks && r.codeBlocks.length) {
          fs.writeFileSync(path.join(RAW, item.id + '.code.json'), JSON.stringify(r.codeBlocks, null, 2), 'utf8');
        }
      } else {
        item.status = 'failed';
      }
      done++;
      const mark = item.status === 'fetched' ? '✅' : '❌';
      console.log(`${mark} [${done}/${todo.length}] ${item.kind.padEnd(7)} ${String(item.chars).padStart(6)}자 코드${String(item.codeCount).padStart(2)} · ${item.title.slice(0, 45)}${item.note ? ' ⚠' + item.note.slice(0, 40) : ''}`);
      fs.writeFileSync(QUEUE, JSON.stringify(queue, null, 2), 'utf8');
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  const ok = queue.filter(q => q.status === 'fetched').length;
  console.log(`\n완료 — 원문 확보 ${ok}개 / 큐 ${queue.length}개`);
  console.log('원문 위치: ' + RAW);
}

run().catch(e => { console.error('오류:', e.message); process.exit(1); });
