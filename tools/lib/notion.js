/*
 * notion.js — 공개 노션 페이지를 "한 글자도 안 흘리고" 마크다운으로 되살린다.
 *
 * 노션 페이지는 브라우저에서 자바스크립트로 그려지기 때문에, 주소를 그냥 받아오면
 * 본문이 통째로 비어 온다. 그래서 노션이 자기 화면을 그릴 때 쓰는 통로
 * (www.notion.so/api/v3/loadPageChunk)로 블록 원본을 받아 직접 마크다운으로 조립한다.
 *
 * 쓰는 곳: study-fetch.js
 */

const https = require('https');

const API = 'www.notion.so';

function post(pathname, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = https.request({
      host: API, path: pathname, method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36',
        'Accept': 'application/json',
      },
    }, res => {
      // ★ 조각을 문자열로 바로 이어붙이면 한글이 두 조각에 걸칠 때 깨진다.
      //    반드시 Buffer 로 모은 뒤 한 번에 UTF-8 로 푼다.
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const d = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 400) return reject(new Error(`notion ${pathname} → HTTP ${res.statusCode}: ${d.slice(0, 200)}`));
        try { resolve(JSON.parse(d)); } catch (e) { reject(new Error('노션 응답을 읽지 못했습니다: ' + d.slice(0, 200))); }
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

/** 주소에서 32자리 페이지 id를 뽑아 하이픈 uuid로 바꾼다. */
function parseId(url) {
  const m = String(url).match(/([0-9a-f]{32})/i);
  if (m) {
    const h = m[1].toLowerCase();
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  const dashed = String(url).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  return dashed ? dashed[1].toLowerCase() : null;
}

/** 응답 포맷 두 가지(구·신)를 모두 받아 블록 값만 꺼낸다. */
function unwrap(entry) {
  if (!entry) return null;
  if (entry.value && entry.value.value) return entry.value.value;   // 신형: {spaceId, value:{value, role}}
  if (entry.value) return entry.value;                              // 구형: {role, value}
  return null;
}
function spaceOf(entry) {
  return (entry && (entry.spaceId || (entry.value && entry.value.spaceId))) || null;
}

/** 페이지 전체 블록을 모은다(청크 넘김 + 빠진 자식 보충). */
async function loadBlocks(pageId) {
  const blocks = {};
  let spaceId = null;
  let cursor = { stack: [] };
  let chunk = 0;

  while (true) {
    const res = await post('/api/v3/loadPageChunk', {
      pageId, limit: 100, cursor, chunkNumber: chunk, verticalColumns: false,
    });
    const map = (res.recordMap && res.recordMap.block) || {};
    for (const [id, entry] of Object.entries(map)) {
      const v = unwrap(entry);
      if (v) blocks[id] = v;
      if (!spaceId) spaceId = spaceOf(entry) || (v && v.space_id) || null;
    }
    cursor = res.cursor || { stack: [] };
    chunk += 1;
    if (!cursor.stack || cursor.stack.length === 0 || chunk > 30) break;
  }

  // content 로 참조됐지만 아직 안 받아온 블록들을 보충한다(최대 3바퀴).
  for (let round = 0; round < 3; round++) {
    const missing = new Set();
    for (const b of Object.values(blocks)) {
      for (const cid of b.content || []) if (!blocks[cid]) missing.add(cid);
    }
    if (!missing.size) break;
    const ids = [...missing].slice(0, 300);
    const res = await post('/api/v3/syncRecordValues', {
      requests: ids.map(id => ({ pointer: { table: 'block', id, spaceId }, version: -1 })),
    }).catch(() => null);
    const map = (res && (res.recordMap ? res.recordMap.block : res.recordMapWithRoles && res.recordMapWithRoles.block)) || {};
    let got = 0;
    for (const [id, entry] of Object.entries(map)) {
      const v = unwrap(entry);
      if (v) { blocks[id] = v; got++; }
    }
    if (!got) break;
  }

  return { blocks, spaceId };
}

/* ---------- 서식 있는 글자(rich text) → 마크다운 ---------- */

function rich(props, { raw = false } = {}) {
  if (!Array.isArray(props)) return '';
  let out = '';
  for (const seg of props) {
    if (!Array.isArray(seg)) continue;
    let text = seg[0] == null ? '' : String(seg[0]);
    const fmts = seg[1] || [];
    if (raw) { out += text; continue; }

    // 이모지·멘션 자리표시자(‣)는 그대로 둔다
    for (const f of fmts) {
      const kind = f[0];
      if (kind === 'c') text = '`' + text + '`';
      else if (kind === 'b') text = '**' + text + '**';
      else if (kind === 'i') text = '*' + text + '*';
      else if (kind === 's') text = '~~' + text + '~~';
      else if (kind === 'e') text = '$' + (f[1] || text) + '$';
      else if (kind === 'a') {
        let href = f[1] || '';
        if (href.startsWith('/')) href = 'https://www.notion.so' + href;
        text = '[' + text + '](' + href + ')';
      }
    }
    out += text;
  }
  return out;
}

const rawText = props => rich(props, { raw: true });

/* ---------- 블록 → 마크다운 ---------- */

const HEADINGS = { header: '# ', sub_header: '## ', sub_sub_header: '### ' };

function renderBlock(id, ctx, indent, numbering) {
  const { blocks, codeBlocks, seen } = ctx;
  const b = blocks[id];
  if (!b || seen.has(id)) return '';
  seen.add(id);

  const p = b.properties || {};
  const fmt = b.format || {};
  const pad = '  '.repeat(indent);
  const kids = () => renderChildren(b.content, ctx, indent + 1);
  let out = '';

  switch (b.type) {
    case 'page': {
      // 최상위 페이지는 호출부에서 제목을 붙이므로 여기선 자식만.
      // 본문 중간의 하위 페이지는 링크로 남긴다.
      if (indent === 0 && ctx.root === id) return renderChildren(b.content, ctx, 0);
      out = `${pad}- 📄 [${rich(p.title) || '하위 페이지'}](https://www.notion.so/${String(id).replace(/-/g, '')})\n`;
      return out;
    }
    case 'text': {
      const t = rich(p.title);
      out = t ? `${pad}${t}\n\n` : '\n';
      return out + kids();
    }
    case 'header': case 'sub_header': case 'sub_sub_header':
      return `\n${HEADINGS[b.type]}${rich(p.title)}\n\n` + kids();

    case 'bulleted_list':
      return `${pad}- ${rich(p.title)}\n` + kids();

    case 'numbered_list': {
      const n = numbering || 1;
      return `${pad}${n}. ${rich(p.title)}\n` + kids();
    }
    case 'to_do': {
      const done = (rawText(p.checked) || '').toLowerCase() === 'yes';
      return `${pad}- [${done ? 'x' : ' '}] ${rich(p.title)}\n` + kids();
    }
    case 'toggle':
      return `${pad}<details><summary>${rich(p.title)}</summary>\n\n` + kids() + `\n${pad}</details>\n\n`;

    case 'quote':
      return `${pad}> ${rich(p.title).replace(/\n/g, `\n${pad}> `)}\n\n` + kids();

    case 'callout': {
      const icon = (fmt.page_icon && !/^http/.test(fmt.page_icon)) ? fmt.page_icon + ' ' : '💡 ';
      return `${pad}> ${icon}${rich(p.title).replace(/\n/g, `\n${pad}> `)}\n\n` + kids();
    }
    case 'code': {
      // ★ 코드는 서식을 벗겨 원문 그대로 — 여기서 한 글자라도 바뀌면 안 된다.
      const code = rawText(p.title);
      const lang = (rawText(p.language) || '').toLowerCase().replace(/\s+/g, '');
      const caption = rawText(p.caption);
      codeBlocks.push({ lang: lang || '', code, caption: caption || '' });
      const fence = code.includes('```') ? '````' : '```';
      return `${fence}${lang}\n${code}\n${fence}\n${caption ? `_${caption}_\n` : ''}\n`;
    }
    case 'equation':
      return `$$\n${rawText(p.title)}\n$$\n\n`;

    case 'divider':
      return `\n---\n\n`;

    case 'image': case 'video': case 'file': case 'pdf': case 'audio': {
      const src = rawText(p.source) || fmt.display_source || '';
      const cap = rich(p.caption);
      const label = b.type === 'image' ? '이미지' : b.type === 'video' ? '영상' : '파일';
      if (!src) return '';
      return b.type === 'image'
        ? `![${cap || label}](${src})\n${cap ? `_${cap}_\n` : ''}\n`
        : `[${label}${cap ? ': ' + cap : ''}](${src})\n\n`;
    }
    case 'bookmark': case 'embed': case 'tweet': case 'gist': case 'figma': case 'drive': {
      const src = rawText(p.source) || fmt.display_source || '';
      const title = rich(p.title) || src;
      return src ? `🔗 [${title}](${src})\n\n` : '';
    }
    case 'table_of_contents':
      return '';

    case 'column_list': case 'column':
      return kids();

    case 'table': {
      const order = fmt.table_block_column_order || [];
      const header = fmt.table_block_column_header;
      const rows = (b.content || []).map(rid => {
        const r = blocks[rid];
        if (!r) return null;
        seen.add(rid);
        return order.map(col => rich((r.properties || {})[col]).replace(/\|/g, '\\|') || ' ');
      }).filter(Boolean);
      if (!rows.length) return '';
      let md = '';
      const head = header ? rows[0] : order.map((_, i) => `열${i + 1}`);
      const body = header ? rows.slice(1) : rows;
      md += `| ${head.join(' | ')} |\n`;
      md += `| ${head.map(() => '---').join(' | ')} |\n`;
      for (const r of body) md += `| ${r.join(' | ')} |\n`;
      return md + '\n';
    }
    case 'collection_view': case 'collection_view_page':
      return `_[노션 데이터베이스 — 표 안의 내용은 원문 링크에서 확인하세요]_\n\n`;

    case 'transclusion_container': case 'transclusion_reference':
      return kids();

    default: {
      const t = rich(p.title);
      return t ? `${pad}${t}\n\n` + kids() : kids();
    }
  }
}

// 번호 목록 중간에 코드·설명이 끼어도 번호가 1로 되돌아가지 않게 한다.
// (제목이나 구분선이 나오면 새 목록으로 보고 번호를 리셋)
const RESETS_NUMBERING = new Set(['header', 'sub_header', 'sub_sub_header', 'divider', 'page']);

function renderChildren(ids, ctx, indent) {
  let out = '';
  let counter = 0;
  for (const id of ids || []) {
    const b = ctx.blocks[id];
    if (b && b.type === 'numbered_list') counter += 1;
    else if (b && RESETS_NUMBERING.has(b.type)) counter = 0;
    out += renderBlock(id, ctx, indent, counter);
  }
  return out;
}

/**
 * 공개 노션 페이지 → { title, markdown, codeBlocks, blockCount }
 */
async function fetchNotion(url) {
  const pageId = parseId(url);
  if (!pageId) throw new Error('노션 페이지 id를 주소에서 못 찾았습니다: ' + url);

  const { blocks } = await loadBlocks(pageId);
  const root = blocks[pageId];
  if (!root) throw new Error('페이지를 못 받아왔습니다(비공개이거나 삭제된 페이지일 수 있습니다)');

  const title = rich((root.properties || {}).title) || '(제목 없음)';
  const ctx = { blocks, codeBlocks: [], seen: new Set(), root: pageId };
  ctx.seen.add(pageId);
  let markdown = renderChildren(root.content, ctx, 0);

  markdown = markdown.replace(/\n{4,}/g, '\n\n\n').trim();

  // 본문 첫 줄이 이미 같은 제목이면 제목을 두 번 얹지 않는다.
  const firstHeading = (markdown.match(/^#{1,3} (.+)$/m) || [])[1] || '';
  const same = firstHeading.trim().replace(/\s+/g, ' ') === title.trim().replace(/\s+/g, ' ');
  const doc = same ? markdown.replace(/^#{2,3} /m, '# ') : `# ${title}\n\n${markdown}`;

  return {
    title,
    markdown: doc + '\n',
    codeBlocks: ctx.codeBlocks,
    blockCount: Object.keys(blocks).length,
  };
}

module.exports = { fetchNotion, parseId };
