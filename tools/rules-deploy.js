/*
 * rules-deploy.js — 파이어스토어 보안 규칙에 학습 허브 칸(study_cards)만 덧붙인다.
 *
 *   node rules-deploy.js --backup   지금 규칙을 파일로 백업만 (아무것도 안 바꿈)
 *   node rules-deploy.js --dry      바뀔 내용만 보여주기
 *   node rules-deploy.js --apply    실제로 게시
 *
 * ⚠️ 이 규칙 파일은 니가교수 앱 + 워크스페이스 포털이 함께 쓴다. 기존 내용은 한 줄도 지우지 않고
 *    아래 한 덩어리만 끼워 넣는다. 게시 전에 반드시 백업이 남는다.
 */
const admin = require('C:/Users/kevin/.claude/yonathan-tools/node_modules/firebase-admin');
const sa = require('C:/Users/kevin/.claude/yonathan-tools/firebase-service-account.json');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PROJECT = 'yourprofessor-94a2d';
const HOST = 'firebaserules.googleapis.com';
const BACKUP_DIR = path.join(__dirname, '..', 'local');

const ANCHOR = '    // 워크스페이스 컬렉션(ws_*)';
const BLOCK = `    // 학습 허브(study-hub): 대표님이 슬랙에 모은 학습 자료 카드. 2026-07-26 추가.
    // 이 프로젝트는 익명 로그인이 꺼져 있어(다른 앱과 공유하는 설정이라 켜지 않음)
    // meus_rooms 와 같은 방식으로 로그인 없이 읽게 두고, 화면은 비밀번호로 가린다.
    // 카드를 만들고 지우는 건 요나단(서버 키)만 — 화면에서 바뀌는 건 상태 두 칸뿐이다.
    match /study_cards/{id} {
      allow read: if true;
      allow update: if
        request.resource.data.diff(resource.data).affectedKeys().hasOnly(['status', 'statusAt'])
        && request.resource.data.status in ['todo', 'learned', 'adopted', 'dropped'];
      allow create, delete: if false;
    }

`;

if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(sa) });

function req(method, pathname, body, token) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = https.request({
      host: HOST, path: pathname, method,
      headers: Object.assign({ Authorization: 'Bearer ' + token },
        data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const t = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 400) return reject(new Error(`HTTP ${res.statusCode}: ${t.slice(0, 400)}`));
        resolve(JSON.parse(t || '{}'));
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

async function main() {
  const mode = process.argv[2] || '--dry';
  const token = (await admin.credential.cert(sa).getAccessToken()).access_token;

  const rel = await req('GET', `/v1/projects/${PROJECT}/releases/cloud.firestore`, null, token);
  const rs = await req('GET', `/v1/${rel.rulesetName}`, null, token);
  const file = rs.source.files.find(f => /firestore/.test(f.name)) || rs.source.files[0];
  const current = file.content;

  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = rel.rulesetName.split('/').pop().slice(0, 8);
  const backup = path.join(BACKUP_DIR, `firestore-rules-backup-${stamp}.rules`);
  fs.writeFileSync(backup, current, 'utf8');
  console.log('백업 저장: ' + backup);
  console.log('현재 규칙: ' + rel.rulesetName);

  if (mode === '--backup') return;

  // 이미 들어 있는 학습 허브 규칙을 새 내용으로 바꾸려면 --replace 를 함께 준다.
  const EXISTING = /    \/\/ 학습 허브\(study-hub\)[\s\S]*?\n    \}\n\n/;
  const replacing = process.argv.includes('--replace');
  if (current.includes('study_cards') && !replacing) {
    console.log('\n이미 study_cards 규칙이 들어 있습니다. 바꿀 것이 없습니다.');
    console.log('(내용을 새로 바꾸려면 --replace 를 같이 주세요)');
    return;
  }
  if (replacing) {
    if (!EXISTING.test(current)) throw new Error('바꿀 학습 허브 규칙을 못 찾았습니다. 손대지 않고 멈춥니다.');
    const swapped = current.replace(EXISTING, BLOCK);
    console.log('\n=== 학습 허브 규칙만 새 내용으로 교체 (다른 규칙은 그대로) ===');
    console.log(BLOCK);
    console.log(`줄 수: ${current.split('\n').length} → ${swapped.split('\n').length}`);
    if (mode !== '--apply') { console.log('\n(미리보기만 했습니다. 실제로 게시하려면 --apply --replace)'); return; }
    const made = await req('POST', `/v1/projects/${PROJECT}/rulesets`,
      { source: { files: [{ name: file.name, content: swapped }] } }, token);
    console.log('\n새 규칙 만듦: ' + made.name);
    await req('PATCH', `/v1/projects/${PROJECT}/releases/cloud.firestore`,
      { release: { name: `projects/${PROJECT}/releases/cloud.firestore`, rulesetName: made.name } }, token);
    console.log('게시 완료 ✅');
    return;
  }
  if (!current.includes(ANCHOR)) throw new Error('끼워 넣을 자리를 못 찾았습니다 — 규칙 구조가 바뀐 것 같습니다. 손대지 않고 멈춥니다.');

  const next = current.replace(ANCHOR, BLOCK + ANCHOR);
  console.log('\n=== 덧붙일 내용 (기존 줄은 하나도 안 지웁니다) ===');
  console.log(BLOCK);
  console.log(`줄 수: ${current.split('\n').length} → ${next.split('\n').length}`);

  if (mode !== '--apply') { console.log('\n(미리보기만 했습니다. 실제로 게시하려면 --apply)'); return; }

  const created = await req('POST', `/v1/projects/${PROJECT}/rulesets`,
    { source: { files: [{ name: file.name, content: next }] } }, token);
  console.log('\n새 규칙 만듦: ' + created.name);
  await req('PATCH', `/v1/projects/${PROJECT}/releases/cloud.firestore`,
    { release: { name: `projects/${PROJECT}/releases/cloud.firestore`, rulesetName: created.name } }, token);
  console.log('게시 완료 ✅');
  console.log('되돌리려면: 이 백업 파일 내용을 파이어베이스 콘솔에 그대로 붙여넣으면 됩니다.');
}

main().catch(e => { console.error('오류:', e.message); process.exit(1); });
