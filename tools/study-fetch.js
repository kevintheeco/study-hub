/*
 * study-fetch.js — 링크 하나를 받아 "원문 그대로" 마크다운으로 뽑는다.
 *
 *   node study-fetch.js <url>                  화면에 출력
 *   node study-fetch.js <url> --out 파일.md    파일로 저장
 *   node study-fetch.js <url> --json           메타까지 JSON으로
 *
 * 종류별로 통로가 다르다:
 *   노션   → 노션 내부 API로 블록을 받아 직접 조립 (lib/notion.js)
 *   유튜브 → 기존 yonathan-tools/yt.js 로 자막 추출
 *   구글독스/슬라이드/시트 → 공식 내보내기 주소
 *   깃허브 → README 원본
 *   그 외 웹 → HTML을 마크다운으로 (코드 블록 보존)
 *   로그인 필요(드라이브·테라박스 등) → 링크만 남기고 "직접 열어보세요" 표시
 */

const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { fetchNotion } = require('./lib/notion');

const YT = 'C:/Users/kevin/.claude/yonathan-tools/yt.js';
const YT_PY = 'C:/Users/kevin/.claude/yonathan-tools/yt-fetch.py';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/* ---------------- 주소 정리 ---------------- */

const JUNK_PARAMS = [
  'fbclid', 'gclid', 'mcp_token', 'source', 'si', 'utm_source', 'utm_medium',
  'utm_campaign', 'utm_content', 'utm_term', 'ref', 'ref_src', '_branch_match_id',
  'igshid', 'usp',
];

/** l.instagram.com/?u=... , l.facebook.com/l.php?u=... 같은 중계 주소에서 진짜 목적지를 꺼낸다. */
function unwrapSocial(u) {
  try {
    const url = new URL(String(u).replace(/&amp;/g, '&'));
    if (!/^(l\.instagram\.com|l\.facebook\.com|lm\.facebook\.com|out\.reddit\.com|href\.li)$/.test(url.hostname)) return null;
    const inner = url.searchParams.get('u') || url.searchParams.get('url');
    if (!inner) return null;
    let dest = decodeURIComponent(inner);
    if (!/^https?:/.test(dest)) return null;
    return dest;
  } catch (e) { return null; }
}

function cleanUrl(u) {
  try {
    const social = unwrapSocial(u);
    if (social) u = social;
    // 노션은 로그인 확인 주소로 한 번 튕긴다 → 진짜 목적지(returnUrl)를 되찾는다
    const sess = String(u).match(/sessionSync\?returnUrl=([^&]+)/);
    if (sess) u = decodeURIComponent(sess[1]);
    const url = new URL(String(u).replace(/&amp;/g, '&'));
    for (const p of JUNK_PARAMS) url.searchParams.delete(p);
    for (const [k] of [...url.searchParams]) if (/^_a?em$/i.test(k) || /^aem$/i.test(k)) url.searchParams.delete(k);
    let s = url.toString();
    return s.replace(/\?$/, '').replace(/\/$/, m => (url.pathname === '/' ? '/' : ''));
  } catch (e) { return u; }
}

/** 단축·추적 링크(manychat, kittychat 등)를 최종 주소까지 따라간다. */
function resolveUrl(u, depth = 0) {
  return new Promise(resolve => {
    if (depth > 6) return resolve(u);
    const sess = String(u).match(/sessionSync\?returnUrl=([^&]+)/);
    if (sess) return resolve(decodeURIComponent(sess[1]));   // 노션 로그인 확인 주소는 더 따라가지 않는다
    // 인스타·페북 중계 주소는 로그인 화면으로 튕기지만, 주소 안(u=)에 진짜 목적지가 들어 있다
    const wrapped = unwrapSocial(u);
    if (wrapped) return resolve(resolveUrl(wrapped, depth + 1));
    let target;
    try { target = new URL(u); } catch (e) { return resolve(u); }
    const lib = target.protocol === 'http:' ? http : https;
    const req = lib.request({
      host: target.hostname, port: target.port || undefined,
      path: target.pathname + target.search, method: 'GET',
      headers: { 'User-Agent': UA, 'Accept': 'text/html,*/*' },
    }, res => {
      const loc = res.headers.location;
      res.resume();
      if (res.statusCode >= 300 && res.statusCode < 400 && loc) {
        const next = loc.startsWith('http') ? loc : new URL(loc, u).toString();
        return resolve(resolveUrl(next, depth + 1));
      }
      resolve(u);
    });
    req.on('error', () => resolve(u));
    req.setTimeout(20000, () => { req.destroy(); resolve(u); });
    req.end();
  });
}

/** 본문을 받아오되, 실제로 도착한 주소(finalUrl)도 같이 알려준다. */
function getFull(u, depth = 0) {
  return new Promise((resolve, reject) => {
    if (depth > 6) return reject(new Error('리다이렉트가 너무 많습니다'));
    let target;
    try { target = new URL(u); } catch (e) { return reject(new Error('주소 형식이 이상합니다: ' + u)); }
    const lib = target.protocol === 'http:' ? http : https;
    const req = lib.get({
      host: target.hostname, port: target.port || undefined,
      path: target.pathname + target.search,
      headers: { 'User-Agent': UA, 'Accept-Language': 'ko,en;q=0.9', 'Accept': 'text/html,application/xhtml+xml,*/*' },
    }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        const next = res.headers.location.startsWith('http')
          ? res.headers.location : new URL(res.headers.location, u).toString();
        res.resume();
        return resolve(getFull(unwrapSocial(next) || next, depth + 1));
      }
      if (res.statusCode >= 400) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ body: Buffer.concat(chunks).toString('utf8'), finalUrl: u }));
    });
    req.on('error', reject);
    req.setTimeout(30000, () => { req.destroy(new Error('시간 초과')); });
  });
}

const get = (u, depth) => getFull(u, depth).then(r => r.body);

/* ---------------- 종류 판별 ---------------- */

function classify(u) {
  const h = (() => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } })();
  const p = (() => { try { return new URL(u).pathname; } catch (e) { return ''; } })();
  if (/notion\.(so|site)$/.test(h) || h === 'app.notion.com' || /\.notion\.site$/.test(h)) return 'notion';
  if (/^(youtu\.be|youtube\.com|m\.youtube\.com)$/.test(h)) return 'youtube';
  if (h === 'docs.google.com') return 'gdoc';
  if (h === 'drive.google.com') return 'drive';
  if (h === 'github.com') return 'github';
  if (/^(terabox\.app|www\.terabox\.app|1drv\.ms)$/.test(h)) return 'drive';
  if (h === 'gemini.google.com') return 'locked';
  return 'web';
}

/* ---------------- HTML → 마크다운 (코드 보존) ---------------- */

function decodeEntities(s) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”' };
  return s
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => (named[n] != null ? named[n] : m));
}

function htmlToMarkdown(html) {
  const codeBlocks = [];

  // 제목
  let title = (html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) || [])[1]
    || (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
  title = decodeEntities(title.trim());

  let s = html;
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<(script|style|noscript|svg|iframe|nav|footer|form)[\s\S]*?<\/\1>/gi, '');

  // 본문 후보 좁히기
  const main = s.match(/<article[\s\S]*?<\/article>/i) || s.match(/<main[\s\S]*?<\/main>/i);
  if (main) s = main[0];

  // 코드 블록을 먼저 뽑아 자리표시자로 치환 (안쪽 태그가 지워지지 않게)
  s = s.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (m, inner) => {
    const langM = m.match(/(?:language|lang)-([\w+#-]+)/i);
    const code = decodeEntities(inner.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''));
    codeBlocks.push({ lang: langM ? langM[1].toLowerCase() : '', code: code.replace(/^\n+|\n+$/g, ''), caption: '' });
    return `\n\u0000CODE${codeBlocks.length - 1}\u0000\n`;
  });

  s = s.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (m, i) => '`' + decodeEntities(i.replace(/<[^>]+>/g, '')) + '`');
  s = s.replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, (m, i) => `\n# ${i.replace(/<[^>]+>/g, '').trim()}\n\n`);
  s = s.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, (m, i) => `\n## ${i.replace(/<[^>]+>/g, '').trim()}\n\n`);
  s = s.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, (m, i) => `\n### ${i.replace(/<[^>]+>/g, '').trim()}\n\n`);
  s = s.replace(/<h[4-6][^>]*>([\s\S]*?)<\/h[4-6]>/gi, (m, i) => `\n#### ${i.replace(/<[^>]+>/g, '').trim()}\n\n`);
  s = s.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (m, i) => `\n> ${i.replace(/<[^>]+>/g, '').trim()}\n\n`);
  s = s.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (m, i) => `- ${i.replace(/<[^>]+>/g, '').trim()}\n`);
  s = s.replace(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (m, href, txt) => {
    const t = txt.replace(/<[^>]+>/g, '').trim();
    return t ? `[${t}](${href})` : '';
  });
  s = s.replace(/<img[^>]+src=["']([^"']+)["'][^>]*>/gi, (m, src) => `\n![](${src})\n`);
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|section|tr|ul|ol|table)>/gi, '\n\n');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);

  // 코드 자리표시자 되돌리기
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (m, i) => {
    const b = codeBlocks[+i];
    const fence = b.code.includes('```') ? '````' : '```';
    return `${fence}${b.lang}\n${b.code}\n${fence}`;
  });

  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { title, markdown: s, codeBlocks };
}

/* ---------------- 종류별 추출기 ---------------- */

async function fromGoogle(u) {
  const id = (u.match(/\/d\/([\w-]{10,})/) || [])[1];
  if (!id) throw new Error('구글 문서 id를 못 찾았습니다');
  let exportUrl;
  if (/\/presentation\//.test(u)) exportUrl = `https://docs.google.com/presentation/d/${id}/export/txt`;
  else if (/\/spreadsheets\//.test(u)) exportUrl = `https://docs.google.com/spreadsheets/d/${id}/export?format=csv`;
  else exportUrl = `https://docs.google.com/document/d/${id}/export?format=txt`;

  const text = await get(exportUrl);
  if (/<html/i.test(text.slice(0, 400))) throw new Error('로그인이 필요한 문서입니다');
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  const title = clean.split('\n')[0].trim() || '구글 문서';
  return { title, markdown: `# ${title}\n\n${clean.split('\n').slice(1).join('\n').trim()}\n`, codeBlocks: [] };
}

async function fromGithub(u) {
  const m = u.match(/github\.com\/([^/]+)\/([^/?#]+)/);
  if (!m) throw new Error('깃허브 저장소 주소가 아닙니다');
  const [, owner, repo] = m;
  const meta = JSON.parse(await get(`https://api.github.com/repos/${owner}/${repo}`).catch(() => '{}'));
  let readme = '';
  for (const br of [meta.default_branch, 'main', 'master'].filter(Boolean)) {
    for (const name of ['README.md', 'readme.md', 'README.MD']) {
      readme = await get(`https://raw.githubusercontent.com/${owner}/${repo}/${br}/${name}`).catch(() => '');
      if (readme) break;
    }
    if (readme) break;
  }
  if (!readme) throw new Error('README를 못 찾았습니다');
  const codeBlocks = [];
  readme.replace(/```(\w*)\n([\s\S]*?)```/g, (m2, lang, code) => { codeBlocks.push({ lang, code: code.replace(/\n$/, ''), caption: '' }); return m2; });
  const head = `# ${owner}/${repo}\n\n${meta.description ? `> ${meta.description}\n\n` : ''}`
    + `⭐ ${meta.stargazers_count != null ? meta.stargazers_count.toLocaleString() : '?'} · `
    + `${meta.language || '언어 미상'} · 최근 갱신 ${(meta.pushed_at || '').slice(0, 10)}\n\n---\n\n`;
  return { title: `${owner}/${repo}`, markdown: head + readme, codeBlocks };
}

function fromYoutube(u) {
  // 파이썬 쪽(youtube-transcript-api)이 유튜브 차단을 우회해 더 잘 잡는다. 실패하면 node 쪽으로.
  let d = null;
  try {
    const out = execFileSync('python', [YT_PY, u], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
    d = JSON.parse(out.slice(out.indexOf('{')));
  } catch (e) { d = null; }
  if (!d || !d.transcript) {
    try {
      const out = execFileSync('node', [YT, u, '--json'], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
      const alt = JSON.parse(out);
      if (!d || (alt.transcript && alt.transcript.length > (d.transcript || '').length)) d = alt;
    } catch (e) { if (!d) throw e; }
  }
  const body = d.transcript
    ? `## 자막 전문 (${d.lang})\n\n${d.transcript}\n`
    : '_자막이 없는 영상입니다. 원본 링크에서 직접 보셔야 합니다._\n';
  return {
    title: d.title || '유튜브 영상',
    markdown: `# ${d.title}\n\n채널: ${d.channel}\n\n${body}`,
    codeBlocks: [],
    note: d.transcript ? '' : '자막 없음 — 영상을 직접 보셔야 합니다',
  };
}

/* ---------------- 본체 ---------------- */

async function fetchOne(rawUrl) {
  const resolved = await resolveUrl(rawUrl);
  const url = cleanUrl(resolved);
  const kind = classify(url);
  const base = { originalUrl: rawUrl, sourceUrl: url, kind, note: '' };

  try {
    if (kind === 'notion') {
      const r = await fetchNotion(url);
      return { ...base, ...r };
    }
    if (kind === 'youtube') return { ...base, ...fromYoutube(url) };
    if (kind === 'gdoc') return { ...base, ...(await fromGoogle(url)) };
    if (kind === 'github') return { ...base, ...(await fromGithub(url)) };
    if (kind === 'drive' || kind === 'locked') {
      return {
        ...base,
        title: kind === 'drive' ? '공유 폴더/파일' : '로그인 필요 페이지',
        markdown: `_이 링크는 로그인이 필요해서 자동으로 내용을 가져올 수 없습니다. 아래 원본 링크를 직접 열어보셔야 합니다._\n`,
        codeBlocks: [],
        note: '로그인 필요 — 직접 열어보셔야 합니다',
      };
    }
    const res = await getFull(url);
    // 중계 주소는 여기까지 와서야 진짜 도착지가 드러난다 → 도착지 기준으로 한 번 더 판별
    const finalUrl = cleanUrl(res.finalUrl);
    const finalKind = classify(finalUrl);
    if (finalKind !== 'web' && finalUrl !== url) {
      const again = await fetchOne(finalUrl);
      return { ...again, originalUrl: rawUrl };
    }
    const r = htmlToMarkdown(res.body);
    if (r.markdown.length < 200) r.note = '본문이 거의 안 잡혔습니다(자바스크립트로 그리는 페이지일 수 있음)';
    return { ...base, sourceUrl: finalUrl, ...r };
  } catch (e) {
    return { ...base, title: '(가져오기 실패)', markdown: '', codeBlocks: [], note: '자동 추출 실패: ' + e.message };
  }
}

async function main() {
  const args = process.argv.slice(2);
  const url = args.find(a => /^https?:/.test(a));
  if (!url) { console.error('사용법: node study-fetch.js <url> [--out 파일.md] [--json]'); process.exit(1); }
  const outIdx = args.indexOf('--out');
  const r = await fetchOne(url);

  if (args.includes('--json')) {
    console.log(JSON.stringify(r, null, 2));
  } else if (outIdx >= 0 && args[outIdx + 1]) {
    const file = args[outIdx + 1];
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, r.markdown, 'utf8');
    console.log(`저장 완료 · ${r.kind} · ${r.title}`);
    console.log(`글자수 ${r.markdown.length} · 코드블록 ${r.codeBlocks.length}개 · ${file}`);
    if (r.note) console.log('⚠ ' + r.note);
  } else {
    console.log(`[${r.kind}] ${r.title}`);
    console.log(`원본: ${r.originalUrl}`);
    console.log(`정제: ${r.sourceUrl}`);
    if (r.note) console.log('⚠ ' + r.note);
    console.log('----');
    console.log(r.markdown);
  }
}

if (require.main === module) main().catch(e => { console.error('오류:', e.message); process.exit(1); });
module.exports = { fetchOne, cleanUrl, resolveUrl, classify, htmlToMarkdown };
