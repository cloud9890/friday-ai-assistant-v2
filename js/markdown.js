/* ==========================================================================
   F.R.I.D.A.Y. // SAFE MARKDOWN RENDERER (DOM-only, zero raw HTML injection)
   Renders assistant replies with fenced code blocks (+ Copy button),
   headings, bullet/ordered lists, inline code, bold, italic, and safe links.
   ========================================================================== */

const SAFE_URL_RE = /^https?:\/\/[^\s<>"]+$/i;

/** Renders inline markdown tokens (*italic*, **bold**, `code`, [label](url)) into parent. */
function renderInline(parent, text) {
  const src = String(text ?? '');
  const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let last = 0;
  let match;

  while ((match = tokenRe.exec(src)) !== null) {
    if (match.index > last) {
      parent.appendChild(document.createTextNode(src.slice(last, match.index)));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      const code = document.createElement('code');
      code.className = 'md-inline-code';
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    } else if (token.startsWith('**') && token.endsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = token.slice(2, -2);
      parent.appendChild(strong);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      const em = document.createElement('em');
      em.textContent = token.slice(1, -1);
      parent.appendChild(em);
    } else if (match[2] && match[3] && SAFE_URL_RE.test(match[3])) {
      const a = document.createElement('a');
      a.className = 'md-link';
      a.href = match[3];
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = match[2];
      parent.appendChild(a);
    } else {
      parent.appendChild(document.createTextNode(token));
    }
    last = tokenRe.lastIndex;
  }

  if (last < src.length) {
    parent.appendChild(document.createTextNode(src.slice(last)));
  }
}

function makeCodeBlock(codeText, lang) {
  const wrap = document.createElement('div');
  wrap.className = 'md-code-block';

  const bar = document.createElement('div');
  bar.className = 'md-code-bar';

  const langSpan = document.createElement('span');
  langSpan.className = 'md-code-lang';
  langSpan.textContent = (lang || 'CODE').toUpperCase();

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'md-copy-btn';
  copyBtn.textContent = 'COPY';
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(codeText);
      copyBtn.textContent = 'COPIED';
      copyBtn.classList.add('copied');
      setTimeout(() => {
        copyBtn.textContent = 'COPY';
        copyBtn.classList.remove('copied');
      }, 1500);
    } catch {
      copyBtn.textContent = 'FAILED';
      setTimeout(() => { copyBtn.textContent = 'COPY'; }, 1500);
    }
  });

  bar.appendChild(langSpan);
  bar.appendChild(copyBtn);

  const pre = document.createElement('pre');
  const code = document.createElement('code');
  code.textContent = codeText;
  pre.appendChild(code);

  wrap.appendChild(bar);
  wrap.appendChild(pre);
  return wrap;
}

/**
 * Safely renders Markdown into `container` using DOM nodes only.
 * Never assigns raw user/model text to `innerHTML`.
 */
export function renderMarkdown(container, markdown) {
  if (!container) return;
  container.textContent = '';
  const text = String(markdown ?? '').replace(/\r\n/g, '\n');
  if (!text.trim()) return;

  const lines = text.split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fence = /^```([a-zA-Z0-9_+-]*)\s*$/.exec(line.trim());
    if (fence) {
      const lang = fence[1] || '';
      const buf = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // consume closing fence
      container.appendChild(makeCodeBlock(buf.join('\n'), lang));
      continue;
    }

    // Blank line
    if (!line.trim()) { i++; continue; }

    // Heading (# / ## / ###)
    const heading = /^(#{1,3})\s+(.+)$/.exec(line.trim());
    if (heading) {
      const h = document.createElement(`h${Math.min(4, heading[1].length + 2)}`);
      h.className = 'md-heading';
      renderInline(h, heading[2]);
      container.appendChild(h);
      i++;
      continue;
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const ul = document.createElement('ul');
      ul.className = 'md-list';
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        const li = document.createElement('li');
        renderInline(li, lines[i].replace(/^\s*[-*•]\s+/, ''));
        ul.appendChild(li);
        i++;
      }
      container.appendChild(ul);
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const ol = document.createElement('ol');
      ol.className = 'md-list';
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        const li = document.createElement('li');
        renderInline(li, lines[i].replace(/^\s*\d+[.)]\s+/, ''));
        ol.appendChild(li);
        i++;
      }
      container.appendChild(ol);
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const paraLines = [];
    while (
      i < lines.length
      && lines[i].trim()
      && !lines[i].trim().startsWith('```')
      && !/^#{1,3}\s+/.test(lines[i].trim())
      && !/^\s*[-*•]\s+/.test(lines[i])
      && !/^\s*\d+[.)]\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    const p = document.createElement('p');
    p.className = 'md-para';
    paraLines.forEach((pl, idx) => {
      if (idx > 0) p.appendChild(document.createElement('br'));
      renderInline(p, pl);
    });
    container.appendChild(p);
  }
}

/**
 * Strips markdown formatting and fenced code blocks so TTS speaks natural prose.
 */
export function stripMarkdownForSpeech(text) {
  return String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' Code snippet shown on screen. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}
