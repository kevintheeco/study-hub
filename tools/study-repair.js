/*
 * study-repair.js — 원문을 다시 받아온 뒤, 이미 만들어둔 카드의 "원문·코드"를 새 원문으로 맞춘다.
 *
 *   node study-repair.js --scan     어느 카드가 깨진 글자를 안고 있는지 훑기만
 *   node study-repair.js            bodyOriginal·codeBlocks 를 새 원문으로 교체
 *
 * 왜 필요한가: 처음 수집할 때 응답 조각 경계에서 한글이 깨지는 문제가 있었다.
 * 추출기는 고쳤지만, 그 사이 만들어진 카드에는 깨진 글자가 남아 있다.
 * 원문·코드는 기계적으로 바꿔치면 되고, 한국어 번역본(body)에 깨짐이 남은 카드만
 * 사람(요나단)이 다시 봐야 한다 — 그 목록을 마지막에 알려준다.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const RAW = path.join(ROOT, 'local', 'raw');
const CARDS = path.join(ROOT, 'cards');
const BAD = /�/g;

function count(s) { return ((s || '').match(BAD) || []).length; }

function stripHeader(md) {
  // raw 파일 맨 위 주석(원본/정제/종류) 세 줄을 떼어낸다
  return md.replace(/^(<!--[^\n]*-->\n)+\n?/, '');
}

const scanOnly = process.argv.includes('--scan');
const files = fs.readdirSync(CARDS).filter(f => f.endsWith('.json'));

let fixed = 0, needsReview = [], clean = 0;

for (const f of files) {
  const p = path.join(CARDS, f);
  const card = JSON.parse(fs.readFileSync(p, 'utf8'));
  const rawFile = path.join(RAW, f.replace(/\.json$/, '.md'));
  const codeFile = path.join(RAW, f.replace(/\.json$/, '.code.json'));

  const before = count(card.bodyOriginal) + count(card.body) +
                 (card.codeBlocks || []).reduce((s, b) => s + count(b.code), 0);
  if (!before && !fs.existsSync(rawFile)) { clean++; continue; }

  let changed = false;
  if (fs.existsSync(rawFile)) {
    const fresh = stripHeader(fs.readFileSync(rawFile, 'utf8'));
    if (!count(fresh) && card.bodyOriginal !== fresh && count(card.bodyOriginal)) {
      if (!scanOnly) card.bodyOriginal = fresh;
      changed = true;
    }
  }
  if (fs.existsSync(codeFile)) {
    const freshCode = JSON.parse(fs.readFileSync(codeFile, 'utf8'));
    const blocks = card.codeBlocks || [];
    // 개수가 같을 때만 짝을 맞춰 코드 문자열을 갈아끼운다(캡션은 사람이 쓴 것이라 유지)
    if (freshCode.length === blocks.length) {
      blocks.forEach((b, i) => {
        if (count(b.code) && !count(freshCode[i].code)) {
          if (!scanOnly) b.code = freshCode[i].code;
          changed = true;
        }
      });
    } else if (blocks.some(b => count(b.code))) {
      needsReview.push([f, '코드 블록 개수가 원문과 달라 자동 교체 못함']);
    }
  }

  const bodyBad = count(card.body);
  if (bodyBad) needsReview.push([f, `번역본에 깨진 글자 ${bodyBad}곳 — 다시 봐야 함`]);

  if (changed && !scanOnly) {
    fs.writeFileSync(p, JSON.stringify(card, null, 2), 'utf8');
    fixed++;
  } else if (changed) { fixed++; }
  if (!before) clean++;
}

console.log(`${scanOnly ? '[훑어보기] ' : ''}카드 ${files.length}장 · 원문·코드 교체 ${fixed}장 · 처음부터 멀쩡 ${clean}장`);
if (needsReview.length) {
  console.log('\n사람이 다시 봐야 하는 카드:');
  needsReview.forEach(([f, why]) => console.log(' · ' + f.replace(/\.json$/, '') + ' — ' + why));
} else {
  console.log('\n다시 볼 카드 없음.');
}
