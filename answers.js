// SPDX-License-Identifier: AGPL-3.0-only
// Use Marked for tokens only. A model reply cannot create arbitrary HTML,
// network resources, link targets or handlers. Only the player owns seeks.
(() => {
  'use strict';
  const tag = (name, cls = '') => {
    const el = document.createElement(name);
    if (cls) el.className = cls;
    return el;
  };
  const text = (el, value) => { el.textContent = value; return el; };
  const plain = str => str.replace(/&(amp|lt|gt|quot|#39);/g,
    (_,k)=>({amp:'&',lt:'<',gt:'>',quot:'"','#39':"'"}[k]));
  const format = t => Math.floor(t/60) + ':' + String(t%60).padStart(2,'0');
  const sec = s => s.split(/[:：]/).reduce((v,n)=>60*v+Number(n),0);
  // Timestamps are recognised only as headings, bracketed references or
  // ranges. A ratio in the middle of a sentence is ordinary text.
  const clock = /^(?:\*\*|__)?(?:[【[(（]\s*)?((?:\d{1,2}[:：])?\d{1,3}[:：][0-5]\d)(?:\s*(?:[-~–—−～至到]|->)\s*((?:\d{1,2}[:：])?\d{1,3}[:：][0-5]\d))?(?:\s*[\]】）)])?(?:\*\*|__)?(?=$|[：:\s，,、.·|｜—–-])/;
  function moment(raw) {
    const [first,...lines]=raw.trim().split('\n');
    const line=first.replace(/^((?:\*\*|__)?[【[(（][\d:：]+[\]】）)])(?=[^\s*_:：])/,'$1 ');
    const m=clock.exec(line);
    if (!m || (!m[2] && !/[【[(（]/.test(m[0]))) return null;
    const start=sec(m[1]), end=m[2]?sec(m[2]):null;
    if (end!==null && end<start) return null;
    let title=line.slice(m[0].length).replace(/^[ \t:：，,、·｜|—–-]+/,'').trim();
    if ((m[0].match(/\*\*|__/g)||[]).length===1)
      title=title.replace(/\*\*|__/,'').trim();
    title=title.replace(/^\*\*(.*?)\*\*$/,'$1').trim();
    return {start,end,title,rest:lines.join('\n').trim()};
  }
  function cleanMath(s) {
    return s.replace(/\\(?:text|mathrm|mathbf|operatorname)\s*\{([^{}]*)\}/g,'$1')
      .replace(/\\(?:dfrac|tfrac|frac)\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g,'($1) / ($2)')
      .replace(/\\sqrt\{([^{}]*)\}/g,'√($1)').replace(/\\(?:left|right)\b/g,'')
      .replace(/\\([a-zA-Z]+)/g,(_,k)=>({le:'≤',leq:'≤',ge:'≥',geq:'≥',neq:'≠',cdot:'·',
        times:'×',div:'÷',to:'→',infty:'∞',pm:'±',alpha:'α',beta:'β',pi:'π',theta:'θ',
        sum:'∑',approx:'≈',in:'∈',Rightarrow:'⇒',quad:' ',qquad:' '}[k]||k))
      .replace(/\\[ ,;!]/g,' ').replace(/\^2\b/g,'²').replace(/\^3\b/g,'³');
  }
  // Permit a long verbal explanation to wrap at a top-level comma. Do not
  // split matrices, function arguments, TeX groups or short expressions.
  function mathParts(src) {
    if (src.length<26 || !/\\text\b/.test(src) || /\\(?:begin|left|right)\b/.test(src)) return [src];
    let depth=0, start=0;
    const parts=[];
    for(let i=0;i<src.length;i++) {
      if (src[i]==='\\') { i++; continue; }
      if ('{[('.includes(src[i])) depth++;
      if ('}])'.includes(src[i])) depth--;
      if (!depth && /[,，]/.test(src[i])) {
        parts.push(src.slice(start,i+1)); start=i+1;
      }
    }
    parts.push(src.slice(start));
    return parts.filter(p=>p.trim());
  }
  function formula(info) {
    const area=tag('span',info.block?'bv-equation':'bv-inline');
    const parts=info.block?mathParts(info.source):[info.source];
    for (const src of parts) {
      const span=tag('span','bv-math');
      try {
        if(src.length>3000) throw Error();
        globalThis.katex.render(src.trim(),span,{displayMode:info.block,throwOnError:true,
          strict:'ignore',trust:false,output:'htmlAndMathml',maxExpand:480,maxSize:8});
      } catch {
        span.className='bv-math-fallback';
        span.textContent=cleanMath(src);
      }
      area.append(span);
    }
    return area;
  }
  function prepare(raw, partial=false) {
    const items=[];
    // Keep TeX syntax out of Markdown's backslash and underscore processing.
    // Preserve code literally. Private-use delimiters belong to this call only.
    let source=raw.replace(/\r\n?/g,'\n').replace(/[\uE170\uE171]/g,'')
      .replace(/\x60{3}[\s\S]*?\x60{3}|\x60[^\n\x60]+\x60|\\\[([\s\S]*?)\\\]|\\\(([\s\S]*?)\\\)|\$\$([\s\S]*?)\$\$|(?<!\\)\$(?!\s|\$)([^\n$]+?)(?<!\\)\$/g,
      (match,display,inline,dollars,single) => {
        if (match[0]==='\x60') return match;
        const block=display!==undefined || dollars!==undefined;
        const value=(display??inline??dollars??single).trim();
        if(!value) return '';
        items.push({block,source:value});
        return '\uE170'+(items.length-1)+'\uE171';
      });
    // Closing bold markers with stray spaces are common in Chinese replies.
    source=source.replace(/\x60{3}[\s\S]*?\x60{3}|\x60[^\n\x60]+\x60|\*\*([^\n*]+?)[ \t]*\*\*/g,
      (match,s)=>s===undefined ? match : '**'+s.trim()+'**');
    if (partial) {
      source=source.replace(/(?:\\\[|\\\(|\$\$)[^]*$/,'…');
      if ((source.match(/\*\*/g)||[]).length%2) source=source.replace(/\*\*([^*]*)$/,'$1');
    }
    return {source,items};
  }
  function render(el, raw, opts={}) {
    if (!globalThis.marked?.lexer || typeof document.createTextNode!=='function') {
      el.textContent=raw; return;
    }
    const {source,items}=prepare(raw,opts.partial);
    const root=tag('div','bv-answer');
    const appendText=(to,s) => {
      const segs=plain(s).split(/\uE170(\d+)\uE171/g);
      for(let i=0;i<segs.length;i++){
        if(i%2) { if(items[+segs[i]])to.append(formula(items[+segs[i]])); }
        else if(segs[i]) to.append(document.createTextNode(segs[i]));
      }
    };
    const lexer=src=>globalThis.marked.lexer(src,{gfm:true,breaks:false});
    function timeTag(m) {
      const active=typeof opts.seek==='function' && Number.isFinite(opts.until) && m.start<=opts.until;
      const badge=tag(active?'button':'span','bv-time');
      const label=format(m.start)+(m.end!==null?'–'+format(m.end):'');
      badge.textContent=label;
      if(active){
        badge.type='button';
        badge.title='从 '+format(m.start)+' 回放';
        badge.setAttribute('aria-label',badge.title);
        badge.onclick=()=>opts.seek(m.start);
      }
      return badge;
    }
    function paintMoment(to,m,depth) {
      const row=tag('div','bv-moment');
      const heading=tag('div','bv-moment-head');
      heading.append(timeTag(m));
      if(m.title){
        const title=tag('div',m.end===null?'bv-moment-quote':'bv-moment-title');
        const tokens=lexer(m.title);
        draw(title,tokens[0]?.tokens||tokens,depth+1,false);
        heading.append(title);
      }
      row.append(heading);
      if(m.rest) draw(row,lexer(m.rest),depth+1,true);
      to.append(row);
    }
    function draw(to,tokens,depth,blocks) {
      if(depth>24) throw Error('嵌套层级过多');
      for(const t of tokens||[]) {
        if(t.type==='space' || t.type==='def') continue;
        if(t.type==='list'){
          let list=null;
          t.items.forEach((item,i)=>{
            const point=moment(item.text);
            if(point){paintMoment(to,point,depth);list=null;return;}
            if(!list){
              list=tag(t.ordered?'ol':'ul');
              if(t.ordered)list.start=Number(t.start||1)+i;
              to.append(list);
            }
            const li=tag('li');
            if(item.task)li.append(document.createTextNode(item.checked?'✓ ':'□ '));
            draw(li,item.tokens,depth+1,true);
            list.append(li);
          });
          continue;
        }
        if(t.type==='table'){
          const box=tag('div','bv-table'),table=tag('table');
          for(const [i,cells] of [t.header,...t.rows].entries()){
            const tr=tag('tr');
            for(const cell of cells){
              const td=tag(i===0?'th':'td');
              draw(td,cell.tokens,depth+1,false);tr.append(td);
            }
            table.append(tr);
          }
          box.append(table);to.append(box);continue;
        }
        if(t.type==='br'||t.type==='hr'){to.append(tag(t.type));continue;}
        if(t.type==='code'||t.type==='codespan'){
          const code=text(tag('code'),t.text);
          if(t.type==='code') { const box=tag('pre');box.append(code);to.append(box); }
          else to.append(code);
          continue;
        }
        if(t.type==='html'||t.type==='image'){
          // Neither model HTML nor image URLs may run or initiate a request.
          to.append(document.createTextNode(t.text||''));continue;
        }
        if (blocks && t.type==='paragraph' && /\n(?=[【[(（][\d:：]+[\]】）)])/.test(t.text)) {
          // Local transcripts can contain consecutive timestamped lines.
          for(const line of t.text.split(/\n(?=[【[(（][\d:：]+[\]】）)])/))
            draw(to,lexer(line),depth+1,true);
          continue;
        }
        if(t.type==='paragraph' || t.type==='heading'){
          const point=blocks && moment(t.text);
          if(point){paintMoment(to,point,depth);continue;}
        }
        const name={paragraph:'p',strong:'strong',em:'em',del:'del',blockquote:'blockquote',
          heading:t.depth<=2?'h3':'h4'}[t.type];
        const node=name?tag(name):to;
        if(t.tokens?.length)draw(node,t.tokens,depth+1,t.type==='blockquote');
        else appendText(node,t.text??t.raw??'');
        if(node!==to)to.append(node);
      }
    }
    try {
      draw(root,lexer(source),0,true);
      el.replaceChildren(root);
      el.classList.add('formatted');
    } catch {
      el.textContent=raw;
    }
  }
  globalThis.BoardViewAnswers=Object.freeze({render});
})();
