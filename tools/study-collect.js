/*
 * study-collect.js — 슬랙 #ceoworkplace 에 쌓인 링크를 걷어온다.
 *
 *   node study-collect.js              지난번 이후 새 링크만 (증분)
 *   node study-collect.js --all        채널 처음부터 전부 (백필용)
 *   node study-collect.js --save       걷어온 지점을 기록해 다음엔 그 뒤부터
 *   node study-collect.js --json       결과를 JSON으로
 *
 * 하는 일: 메시지에서 주소만 뽑아 → 단축링크 최종 주소까지 따라가고 →
 *          추적 파라미터(fbclid 등)를 떼고 → 중복을 없애고 → 날짜(한국시간)를 붙인다.
 * 결과는 local/queue.json 에 쌓인다. (원문은 여기서 안 받는다 — study-fetch.js 담당)
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { cleanUrl, resolveUrl, classify } = require('./study-fetch');

const CONFIG = require('C:/Users/kevin/.claude/yonathan-tools/slack-config.json');
const CHANNEL = 'C0BGEU4LSL8';                       // #ceoworkplace (대표님 전용)
const LOCAL = path.join(__dirname, '..', 'local');
const STATE = path.join(LOCAL, 'state.json');
const QUEUE = path.join(LOCAL, 'queue.json');

function slack(method, params) {
  const qs = new URLSearchParams(params).toString();
  return new Promise((resolve, reject) => {
    https.get({
      host: 'slack.com', path: `/api/${method}?${qs}`,
      headers: { Authorization: 'Bearer ' + CONFIG.bot_token },
    }, res => {
      // 한글이 조각 경계에 걸려 깨지지 않도록 Buffer 로 모아 한 번에 푼다
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        try {
          const j = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!j.ok) return reject(new Error(`슬랙 ${method}: ${j.error}`));
          resolve(j);
        } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

/** 슬랙 ts(초) → 한국시간 YYYY-MM-DD */
function kstDate(ts) {
  const d = new Date(Number(ts) * 1000 + 9 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

function extractUrls(text) {
  const out = [];
  // 슬랙은 <주소|보이는글자> 형태로 감싸고, & 를 &amp; 로 바꿔서 보낸다.
  // 이걸 안 풀면 주소가 깨져서(&amp%3B) 404가 난다.
  const t = String(text).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  const re = /<(https?:\/\/[^>|\s]+)(?:\|[^>]*)?>/g;
  let m;
  while ((m = re.exec(t))) out.push(m[1]);
  if (!out.length) {
    const bare = t.match(/https?:\/\/[^\s<>"']+/g);
    if (bare) out.push(...bare);
  }
  return out.map(u => u.replace(/[)\].,]+$/, ''));
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}

async function main() {
  const args = process.argv.slice(2);
  const all = args.includes('--all');
  const save = args.includes('--save');
  const asJson = args.includes('--json');

  fs.mkdirSync(LOCAL, { recursive: true });
  const state = readJson(STATE, { lastTs: '0' });
  const oldest = all ? '0' : (state.lastTs || '0');

  // 채널 전체 훑기 (페이지 넘김)
  const messages = [];
  let cursor;
  do {
    const params = { channel: CHANNEL, limit: 200 };
    if (oldest !== '0') params.oldest = oldest;
    if (cursor) params.cursor = cursor;
    const res = await slack('conversations.history', params);
    messages.push(...res.messages);
    cursor = res.response_metadata && res.response_metadata.next_cursor;
  } while (cursor && messages.length < 2000);

  messages.sort((a, b) => Number(a.ts) - Number(b.ts));

  // 주소 뽑기
  const found = [];
  for (const m of messages) {
    if (!m.text) continue;
    for (const u of extractUrls(m.text)) found.push({ ts: m.ts, url: u });
  }

  if (!found.length) {
    if (asJson) console.log('[]'); else console.log('새 링크가 없습니다.');
    return;
  }

  console.error(`슬랙에서 링크 ${found.length}개 발견 — 최종 주소 확인 중...`);

  const queue = readJson(QUEUE, []);
  const known = new Set(queue.map(q => q.sourceUrl));
  const added = [];

  for (const f of found) {
    let sourceUrl;
    try {
      sourceUrl = cleanUrl(await resolveUrl(f.url));
    } catch (e) { sourceUrl = cleanUrl(f.url); }
    if (known.has(sourceUrl)) continue;
    known.add(sourceUrl);
    const item = {
      ts: f.ts,
      date: kstDate(f.ts),
      originalUrl: f.url,
      sourceUrl,
      kind: classify(sourceUrl),
      status: 'queued',          // queued → fetched → carded
    };
    added.push(item);
    queue.push(item);
    process.stderr.write('.');
  }
  process.stderr.write('\n');

  fs.writeFileSync(QUEUE, JSON.stringify(queue, null, 2), 'utf8');

  if (save && messages.length) {
    state.lastTs = messages[messages.length - 1].ts;
    fs.writeFileSync(STATE, JSON.stringify(state, null, 2), 'utf8');
  }

  if (asJson) {
    console.log(JSON.stringify(added, null, 2));
  } else {
    const byKind = {};
    for (const a of added) byKind[a.kind] = (byKind[a.kind] || 0) + 1;
    console.log(`새로 담은 링크 ${added.length}개 (큐 총 ${queue.length}개)`);
    console.log('종류별: ' + Object.entries(byKind).map(([k, v]) => `${k} ${v}`).join(' · '));
    console.log('큐 파일: ' + QUEUE);
    if (save) console.log('체크포인트 기록됨 — 다음엔 이 뒤부터 걷습니다.');
  }
}

main().catch(e => { console.error('오류:', e.message); process.exit(1); });
