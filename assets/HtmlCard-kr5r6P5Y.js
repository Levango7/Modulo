import{$o as e,Ao as C,Co as n,Do as r,Eo as i,Io as a,Mo as o,Oo as s,Ro as c,Uo as l,Vo as u,Xo as d,bi as f,bo as p,li as m,mo as h,po as g,qo as _,ui as v,vo as y,wo as b,xo as x,yi as S}from"./tokens-CtdprFSQ.js";import{t}from"./plus-CYKG8Tfm.js";import{t as w}from"./refresh-cw-C6p73Zmu.js";import{t as T}from"./trash-2-CpYh3Pmh.js";var E=m(`code`,[[`path`,{d:`m16 18 6-6-6-6`,key:`eg8j8`}],[`path`,{d:`m8 6-6 6 6 6`,key:`ppft3o`}]]),D={class:`hcard`},O={class:`hhead`},k=[`value`],A={key:1,class:`htitle`},j={class:`hacts`},M={key:0,class:`hedit`},N={key:0,class:`herr`},P={key:1,class:`hbody`},F=[`title`,`srcdoc`],I={key:0,class:`htoast`},L={key:2,class:`hempty`},R=v(s({__name:`HtmlCard`,props:{variant:{},chromeless:{type:Boolean}},setup(s){let m=C(`cardData`),v=_(``),R=_(!1),z=_(!1),B=_(``),V=_(``),H=_(``),U=_(0),W=_(null),G=_(``),K=p(()=>m.state.htmlCards),q=p(()=>K.value.find(e=>e.id===v.value)??K.value[0]??null);function J(){let e=W.value?.contentWindow;e&&q.value&&e.postMessage({__modulo:`init`,vars:{title:q.value.title,dark:document.documentElement.dataset.theme===`dark`,width:W.value?.clientWidth??0,height:W.value?.clientHeight??0}},`*`)}function Y(e){let C=W.value?.contentWindow??null;if(!S(e.data,e.source,C))return;let n=e.data.payload;typeof n.notice==`string`&&(G.value=n.notice.slice(0,120),window.setTimeout(()=>G.value=``,2500))}function X(){z.value=!0,R.value=!1,B.value=``,V.value=`<b>你好</b> —— 这里可以写 HTML，脚本也能跑（沙箱里，碰不到应用数据）`,H.value=``}function Z(){q.value&&(R.value=!0,z.value=!1,B.value=q.value.title,V.value=q.value.html,H.value=``)}function Q(){H.value&&=``}function $(){if(z.value){let e=m.addHtmlCard(B.value,V.value);if(e)return void(H.value=e);let C=K.value[K.value.length-1];C&&(v.value=C.id),z.value=!1}else if(q.value){let e=m.updateHtmlCard(q.value.id,{title:B.value,html:V.value});if(e)return void(H.value=e);R.value=!1}U.value++}function ee(){z.value=!1,R.value=!1,H.value=``}function te(){q.value&&(m.removeHtmlCard(q.value.id),v.value=K.value[0]?.id??``,U.value++)}return u(()=>[v.value,U.value],()=>J(),{flush:`post`}),o(()=>window.removeEventListener(`message`,Y)),window.addEventListener(`message`,Y),u(()=>document.documentElement.dataset.theme,()=>J()),(C,o)=>{var s;return a(),b(`div`,D,[x(`header`,O,[K.value.length>1?l((a(),b(`select`,{key:0,"onUpdate:modelValue":o[0]||=e=>v.value=e,"aria-label":`选择自定卡`,onChange:o[1]||=e=>U.value++},[(a(!0),b(y,null,c(K.value,C=>(a(),b(`option`,{key:C.id,value:C.id},e(C.title),9,k))),128))],544)),[[g,v.value]]):(a(),b(`span`,A,e(q.value?.title??`自定卡`),1)),x(`span`,j,[q.value&&!R.value?(a(),b(`button`,{key:0,title:`编辑片段`,onClick:Z},[r(d(E),{size:12})])):n(``,!0),q.value&&!R.value?(a(),b(`button`,{key:1,title:`重新载入`,onClick:o[2]||=e=>U.value++},[r(d(w),{size:12})])):n(``,!0),q.value&&!R.value?(a(),b(`button`,{key:2,title:`删除这张自定卡`,onClick:te},[r(d(T),{size:12})])):n(``,!0),!q.value&&!z.value?(a(),b(`button`,{key:3,title:`新建一张自定卡`,onClick:X},[r(d(t),{size:12})])):n(``,!0)])]),z.value||R.value?(a(),b(`div`,M,[l(x(`input`,{"onUpdate:modelValue":o[3]||=e=>B.value=e,class:`htinput`,placeholder:`卡片小标题（可空）`,"aria-label":`自定卡标题`,onInput:Q},null,544),[[h,B.value]]),l(x(`textarea`,{"onUpdate:modelValue":o[4]||=e=>V.value=e,class:`htarea`,spellcheck:`false`,"aria-label":`HTML 片段`,onInput:Q,placeholder:`<b>你好</b>：可以写 HTML、<style> 和 <script>（沙箱里跑）`},null,544),[[h,V.value]]),H.value?(a(),b(`p`,N,e(H.value),1)):n(``,!0),x(`div`,{class:`hrow`},[x(`button`,{class:`hok`,onClick:$},`保存`),x(`button`,{class:`hcancel`,onClick:ee},`取消`),o[5]||=x(`span`,{class:`htip`},`片段跑在沙箱里：碰不到应用数据，但其副作用（联网/占 CPU）由你负责`,-1)])])):q.value?(a(),b(`div`,P,[(a(),b(`iframe`,{ref_key:`frameEl`,ref:W,class:`hframe`,sandbox:`allow-scripts`,title:q.value.title,srcdoc:(s=q.value,`<!doctype html><html><head><meta charset="utf-8">
<title>${s.title.replace(/[<>"]/g,``)}</title>
<style>
  :root { color-scheme: light dark; }
  html, body { margin: 0; padding: 0; background: transparent; color: var(--text-1);
    font: 13px/1.5 system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif; }
  body { padding: 8px; }
</style></head>
<body>
<script>
  window.MODULO = { vars: {} };
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || typeof d !== 'object' || d.__modulo !== 'init') return;
    window.MODULO.vars = d.vars || {};
    if (typeof window.onModuloInit === 'function') { try { window.onModuloInit(window.MODULO.vars) } catch (err) {} }
  });
  ;(function () {
    var SNIPPET = ${f(s.html)};
    var parsed = new DOMParser().parseFromString(SNIPPET, 'text/html');
    var nodes = Array.prototype.slice.call(parsed.body.childNodes);
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node.tagName === 'SCRIPT') {
        var s = document.createElement('script');
        s.textContent = node.textContent || '';
        document.body.appendChild(s);
      } else {
        document.body.appendChild(document.importNode(node, true));
      }
    }
  })();
<\/script>
</body></html>`),key:`${q.value.id}:${U.value}`,onLoad:J},null,40,F)),G.value?(a(),b(`p`,I,e(G.value),1)):n(``,!0)])):(a(),b(`div`,L,[o[7]||=x(`p`,null,`还没有自定卡：写一段 HTML，它就会在这里渲染出来。`,-1),x(`button`,{class:`hok`,onClick:X},[r(d(t),{size:11}),o[6]||=i(` 新建`,-1)]),o[8]||=x(`p`,{class:`htip`},`沙箱隔离：片段跑在独立 origin 里，读不到应用的数据`,-1)]))])}}}),[[`__scopeId`,`data-v-25af00f9`]]);export{R as default};