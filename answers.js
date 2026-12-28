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
  const sec = s => s.split(/[:：]/).reduce((v,n)=>60*v+Number(n),0);
  // Only decorate existing text. The model's Markdown determines the entire
  // structure, regardless of which timestamps occur in a reply.
  const stamp = /(?:\d{1,2}[:：][0-5]\d|\d{1,3})[:：][0-5]\d/.source;
  const clock = new RegExp('(?<![\\w:=+*/])('+stamp+')(?:[ \\t]*(?:->|[-~–—−～至到])[ \\t]*('+stamp+'))?(?!\\w|[:：]\\d)','g');
  function appendProse(to, value, opts) {
    let pos=0;
    if (typeof opts.seek==='function' && Number.isFinite(opts.until)) {
      for (const match of value.matchAll(clock)) {
        const [label,from,through]=match;
        const at=match.index, after=at+label.length;
        // A single bare m:ss could equally well be a ratio. Only square
        // brackets designate a single timestamp in classroom transcripts.
        if(!through && !(value[at-1]==='[' && value[after]===']') &&
                       !(value[at-1]==='【' && value[after]==='】')) continue;
        const start=sec(from), end=through?sec(through):start;
        if(end<start || end>opts.until) continue;
        if(pos<at)to.append(document.createTextNode(value.slice(pos,at)));
        const jump=text(tag('button','bv-time'),label);
        jump.type='button';
        jump.title='从 '+from+' 回放';
        jump.setAttribute('aria-label',label+'，'+jump.title);
        jump.onclick=()=>opts.seek(start);
        to.append(jump);
        pos=after;
      }
    }
    if(pos<value.length)to.append(document.createTextNode(value.slice(pos)));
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
        else if(segs[i]) appendProse(to,segs[i],opts);
      }
    };
    function draw(to,tokens,depth) {
      if(depth>24) throw Error('嵌套层级过多');
      for(const [i,t] of (tokens||[]).entries()) {
        if(t.type==='space' || t.type==='def') continue;
        if(t.type==='list'){
          const list=tag(t.ordered?'ol':'ul');
          if(t.ordered)list.start=Number(t.start??1);
          to.append(list);
          for(const item of t.items) {
            const li=tag('li');
            if(item.task)li.append(document.createTextNode(item.checked?'✓ ':'□ '));
            draw(li,item.tokens,depth+1);
            list.append(li);
          }
          continue;
        }
        if(t.type==='table'){
          const box=tag('div','bv-table'),table=tag('table');
          for(const [i,cells] of [t.header,...t.rows].entries()){
            const tr=tag('tr');
            for(const cell of cells){
              const td=tag(i===0?'th':'td');
              draw(td,cell.tokens,depth+1);tr.append(td);
            }
            table.append(tr);
          }
          box.append(table);to.append(box);continue;
        }
        if(t.type==='br') {
          // Display equations supply their own line breaks.
          const prev=/\uE170(\d+)\uE171$/.exec(tokens[i-1]?.text||'');
          const next=/^\uE170(\d+)\uE171/.exec(tokens[i+1]?.text||'');
          if (!items[prev?.[1]]?.block && !items[next?.[1]]?.block) to.append(tag('br'));
          continue;
        }
        if(t.type==='hr'){to.append(tag('hr'));continue;}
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
        const name={paragraph:'p',strong:'strong',em:'em',del:'del',blockquote:'blockquote',
          heading:t.depth<=2?'h3':'h4'}[t.type];
        const node=name?tag(name):to;
        if(t.tokens?.length)draw(node,t.tokens,depth+1);
        else appendText(node,t.text??t.raw??'');
        if(node!==to)to.append(node);
      }
    }
    try {
      draw(root,globalThis.marked.lexer(source,{gfm:true,breaks:true}),0);
      el.replaceChildren(root);
      el.classList.add('formatted');
    } catch {
      el.textContent=raw;
    }
  }
  globalThis.BoardViewAnswers=Object.freeze({render});
})();
