/*
 * study-push.js — 완성된 학습 카드를 파이어베이스에 올린다.
 *
 *   node study-push.js <카드.json>        한 장 올리기
 *   node study-push.js <폴더>             폴더 안 *.json 전부 올리기
 *   node study-push.js --check <파일|폴더>  올리지 않고 검사만 (PROMPT.md 자기점검)
 *   node study-push.js --stats            지금 올라가 있는 카드 현황
 *
 * 대표님이 누르는 버튼(status)은 화면에서 직접 쓰므로, 이미 있는 카드를 다시 올려도
 * status/statusAt 은 건드리지 않는다(덮어쓰기 사고 방지).
 */

const fs = require('fs');
const path = require('path');
const admin = require('C:/Users/kevin/.claude/yonathan-tools/node_modules/firebase-admin');

const serviceAccount = require('C:/Users/kevin/.claude/yonathan-tools/firebase-service-account.json');
if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
const db = admin.firestore();
const FV = admin.firestore.FieldValue;

const VERDICTS = ['adopt', 'learn', 'have', 'skip'];
const KINDS = ['notion', 'youtube', 'gdoc', 'github', 'web', 'drive', 'locked'];

/** PROMPT.md 의 자기점검을 코드로 강제한다. */
function validate(c, file) {
  const bad = [];
  const warn = [];
  if (!c.id || !/^\d{4}-\d{2}-\d{2}_[a-z0-9_-]+$/.test(c.id)) bad.push('id 형식이 날짜_영문슬러그가 아님');
  if (!c.date || !/^\d{4}-\d{2}-\d{2}$/.test(c.date)) bad.push('date 없음');
  if (!c.title) bad.push('title 없음');
  if (!VERDICTS.includes(c.verdict)) bad.push('verdict 가 adopt/learn/have/skip 이 아님');
  if (!KINDS.includes(c.kind)) bad.push('kind 가 목록에 없음: ' + c.kind);
  if (!c.sourceUrl) bad.push('sourceUrl 없음 — 원본 링크는 필수');
  if (!c.originalUrl) bad.push('originalUrl 없음 — 대표님이 올린 원본 주소는 필수');
  if (!Array.isArray(c.summary3) || c.summary3.length !== 3) bad.push('summary3 는 정확히 3줄이어야 함');
  if (!c.review) bad.push('review 없음');
  else {
    if (!c.review.oneLine) bad.push('review.oneLine 없음');
    if (!c.review.forUs) bad.push('review.forUs 없음');
    if (!Array.isArray(c.review.compare) || c.review.compare.length === 0)
      bad.push('review.compare 가 비어 있음 — 우리 자산 대조는 필수(겹치는 게 없으면 "없음/신규"로 명시)');
    if (!c.review.verdictWhy) bad.push('review.verdictWhy 없음');
    if (c.verdict === 'adopt' && (!Array.isArray(c.review.firstSteps) || c.review.firstSteps.length < 3))
      bad.push('도입추천(adopt)인데 firstSteps 3단계가 없음');
    if ((c.verdict === 'have' || c.verdict === 'skip') && (c.review.verdictWhy || '').length < 15)
      bad.push('have/skip 판정은 근거를 제대로 대야 함');
  }
  if (!c.body || c.body.length < 100) bad.push('body(한국어 본문)가 너무 짧음');
  if (!Array.isArray(c.codeBlocks)) bad.push('codeBlocks 배열 없음(코드가 없으면 빈 배열)');

  // 본문 안 코드 울타리 수와 codeBlocks 개수 대조 — 누락 감지
  if (c.body && Array.isArray(c.codeBlocks)) {
    // 프롬프트 안에 예시 코드가 또 들어 있는 경우가 있어, 코드 안쪽 울타리는 빼고 센다
    const nested = c.codeBlocks.reduce((s, b) => s + ((b.code || '').match(/^```/gm) || []).length, 0);
    const fences = Math.max(0, (c.body.match(/^```/gm) || []).length - nested) / 2;
    if (fences > c.codeBlocks.length)
      warn.push(`본문엔 코드가 ${Math.floor(fences)}개인데 codeBlocks 는 ${c.codeBlocks.length}개 — 빠진 게 없는지 확인`);
  }
  if (Array.isArray(c.codeBlocks) && c.codeBlocks.some(b => /\.\.\.$|\(생략\)|# 이하 동일/.test(b.code || '')))
    bad.push('코드가 축약되어 있음 — 원문 그대로여야 함');

  return { bad, warn, file };
}

function loadCards(target) {
  const st = fs.statSync(target);
  const files = st.isDirectory()
    ? fs.readdirSync(target).filter(f => f.endsWith('.json')).map(f => path.join(target, f))
    : [target];
  return files.map(f => ({ file: f, card: JSON.parse(fs.readFileSync(f, 'utf8')) }));
}

async function push(target) {
  const items = loadCards(target);
  let ok = 0, failed = 0;
  for (const { file, card } of items) {
    const v = validate(card, file);
    if (v.bad.length) {
      failed++;
      console.log(`❌ ${path.basename(file)}`);
      v.bad.forEach(b => console.log('   · ' + b));
      continue;
    }
    v.warn.forEach(w => console.log(`⚠ ${path.basename(file)} — ${w}`));

    const ref = db.collection('study_cards').doc(card.id);
    const existing = await ref.get();
    const payload = {
      ...card,
      updatedAt: FV.serverTimestamp(),
      generatedBy: card.generatedBy || '요나단',
    };
    if (!existing.exists) {
      payload.status = 'todo';
      payload.statusAt = null;
      payload.createdAt = FV.serverTimestamp();
    } else {
      // 대표님이 누른 버튼 상태는 절대 덮어쓰지 않는다
      delete payload.status;
      delete payload.statusAt;
    }
    await ref.set(payload, { merge: true });
    ok++;
    console.log(`✅ ${card.id} · ${card.verdict} · ${card.title.slice(0, 40)}`);
  }
  console.log(`\n올린 카드 ${ok}개${failed ? ` / 실패 ${failed}개` : ''}`);
}

function check(target) {
  const items = loadCards(target);
  let bad = 0;
  for (const { file, card } of items) {
    const v = validate(card, file);
    if (v.bad.length || v.warn.length) {
      console.log(`— ${path.basename(file)}`);
      v.bad.forEach(b => { bad++; console.log('  ❌ ' + b); });
      v.warn.forEach(w => console.log('  ⚠ ' + w));
    }
  }
  console.log(bad ? `\n고쳐야 할 것 ${bad}건` : `\n검사 통과 (${items.length}장)`);
}

async function stats() {
  const snap = await db.collection('study_cards').get();
  const byStatus = {}, byVerdict = {}, byDate = {};
  snap.forEach(d => {
    const c = d.data();
    byStatus[c.status || 'todo'] = (byStatus[c.status || 'todo'] || 0) + 1;
    byVerdict[c.verdict] = (byVerdict[c.verdict] || 0) + 1;
    byDate[c.date] = (byDate[c.date] || 0) + 1;
  });
  const label = { todo: '학습 전', learned: '학습완료', adopted: '도입완료', dropped: '폐기' };
  const vlabel = { adopt: '도입추천', learn: '배워둘 것', have: '이미 보유', skip: '불필요' };
  console.log(`카드 총 ${snap.size}장`);
  console.log('상태: ' + Object.entries(byStatus).map(([k, v]) => `${label[k] || k} ${v}`).join(' · '));
  console.log('판정: ' + Object.entries(byVerdict).map(([k, v]) => `${vlabel[k] || k} ${v}`).join(' · '));
  console.log('날짜: ' + Object.entries(byDate).sort().map(([k, v]) => `${k} ${v}장`).join(' · '));
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--stats')) { await stats(); return; }
  const ci = args.indexOf('--check');
  if (ci >= 0) { check(args[ci + 1]); return; }
  const target = args[0];
  if (!target) {
    console.log('사용법: node study-push.js <카드.json|폴더> | --check <대상> | --stats');
    return;
  }
  await push(target);
}

main().then(() => process.exit(0)).catch(e => { console.error('오류:', e.message); process.exit(1); });
