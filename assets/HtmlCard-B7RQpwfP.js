import{Ii as e,Li as t}from"./tokens-BNluI2os.js";import{E as n,I as r,O as i,P as a,S as o,V as s,W as c,b as l,dt as u,g as d,l as f,m as p,o as m,p as h,r as g,s as _,t as v,u as y}from"./_plugin-vue_export-helper-DxqypbMh.js";import{i as b,t as x}from"./htmlcard-tjjhPxnS.js";import{t as S}from"./createLucideIcon-6XZzivdp.js";import{t as C}from"./plus--2wFE8Ut.js";import{t as w}from"./refresh-cw-COOpW3dd.js";import{t as T}from"./trash-2-DDsKnWSS.js";var E=S(`code`,[[`path`,{d:`m16 18 6-6-6-6`,key:`eg8j8`}],[`path`,{d:`m8 6-6 6 6 6`,key:`ppft3o`}]]),D={class:`hcard`},O={class:`hhead`},k=[`value`],A={key:1,class:`htitle`},j={class:`hacts`},M={key:0,class:`hedit`},N={key:0,class:`herr`},P={key:1,class:`hbody`},F=[`title`,`srcdoc`],I={key:0,class:`htoast`},L={key:2,class:`hempty`},R=v(d({__name:`HtmlCard`,props:{variant:{},chromeless:{type:Boolean}},setup(d){let v=l(`cardData`),S=s(``),R=s(!1),z=s(!1),B=s(``),V=s(``),H=s(``),U=s(0),W=s(null),G=s(``),K=m(()=>v.state.htmlCards),q=m(()=>K.value.find(e=>e.id===S.value)??K.value[0]??null);function J(e){return`<!doctype html><html><head><meta charset="utf-8">
<title>${e.title.replace(/[<>"]/g,``)}</title>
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
    var SNIPPET = ${b(e.html)};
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
</body></html>`}function Y(){let e=W.value?.contentWindow;e&&q.value&&e.postMessage({__modulo:`init`,vars:{title:q.value.title,dark:document.documentElement.dataset.theme===`dark`,width:W.value?.clientWidth??0,height:W.value?.clientHeight??0}},`*`)}function X(e){let t=W.value?.contentWindow??null;if(!x(e.data,e.source,t))return;let n=e.data.payload;typeof n.notice==`string`&&(G.value=n.notice.slice(0,120),window.setTimeout(()=>G.value=``,2500))}a(()=>[S.value,U.value],()=>Y(),{flush:`post`}),o(()=>window.removeEventListener(`message`,X)),window.addEventListener(`message`,X);function Z(){z.value=!0,R.value=!1,B.value=``,V.value=`<b>你好</b> —— 这里可以写 HTML，脚本也能跑（沙箱里，碰不到应用数据）`,H.value=``}function Q(){q.value&&(R.value=!0,z.value=!1,B.value=q.value.title,V.value=q.value.html,H.value=``)}function $(){H.value&&=``}function ee(){if(z.value){let e=v.addHtmlCard(B.value,V.value);if(e)return void(H.value=e);let t=K.value[K.value.length-1];t&&(S.value=t.id),z.value=!1}else if(q.value){let e=v.updateHtmlCard(q.value.id,{title:B.value,html:V.value});if(e)return void(H.value=e);R.value=!1}U.value++}function te(){z.value=!1,R.value=!1,H.value=``}function ne(){q.value&&(v.removeHtmlCard(q.value.id),S.value=K.value[0]?.id??``,U.value++)}return a(()=>document.documentElement.dataset.theme,()=>Y()),(a,o)=>(n(),y(`div`,D,[_(`header`,O,[K.value.length>1?r((n(),y(`select`,{key:0,"onUpdate:modelValue":o[0]||=e=>S.value=e,"aria-label":`选择自定卡`,onChange:o[1]||=e=>U.value++},[(n(!0),y(g,null,i(K.value,e=>(n(),y(`option`,{key:e.id,value:e.id},u(e.title),9,k))),128))],544)),[[e,S.value]]):(n(),y(`span`,A,u(q.value?.title??`自定卡`),1)),_(`span`,j,[q.value&&!R.value?(n(),y(`button`,{key:0,title:`编辑片段`,onClick:Q},[p(c(E),{size:12})])):f(``,!0),q.value&&!R.value?(n(),y(`button`,{key:1,title:`重新载入`,onClick:o[2]||=e=>U.value++},[p(c(w),{size:12})])):f(``,!0),q.value&&!R.value?(n(),y(`button`,{key:2,title:`删除这张自定卡`,onClick:ne},[p(c(T),{size:12})])):f(``,!0),!q.value&&!z.value?(n(),y(`button`,{key:3,title:`新建一张自定卡`,onClick:Z},[p(c(C),{size:12})])):f(``,!0)])]),z.value||R.value?(n(),y(`div`,M,[r(_(`input`,{"onUpdate:modelValue":o[3]||=e=>B.value=e,class:`htinput`,placeholder:`卡片小标题（可空）`,"aria-label":`自定卡标题`,onInput:$},null,544),[[t,B.value]]),r(_(`textarea`,{"onUpdate:modelValue":o[4]||=e=>V.value=e,class:`htarea`,spellcheck:`false`,"aria-label":`HTML 片段`,onInput:$,placeholder:`<b>你好</b>：可以写 HTML、<style> 和 <script>（沙箱里跑）`},null,544),[[t,V.value]]),H.value?(n(),y(`p`,N,u(H.value),1)):f(``,!0),_(`div`,{class:`hrow`},[_(`button`,{class:`hok`,onClick:ee},`保存`),_(`button`,{class:`hcancel`,onClick:te},`取消`),o[5]||=_(`span`,{class:`htip`},`片段跑在沙箱里：碰不到应用数据，但其副作用（联网/占 CPU）由你负责`,-1)])])):q.value?(n(),y(`div`,P,[(n(),y(`iframe`,{ref_key:`frameEl`,ref:W,class:`hframe`,sandbox:`allow-scripts`,title:q.value.title,srcdoc:J(q.value),key:`${q.value.id}:${U.value}`,onLoad:Y},null,40,F)),G.value?(n(),y(`p`,I,u(G.value),1)):f(``,!0)])):(n(),y(`div`,L,[o[7]||=_(`p`,null,`还没有自定卡：写一段 HTML，它就会在这里渲染出来。`,-1),_(`button`,{class:`hok`,onClick:Z},[p(c(C),{size:11}),o[6]||=h(` 新建`,-1)]),o[8]||=_(`p`,{class:`htip`},`沙箱隔离：片段跑在独立 origin 里，读不到应用的数据`,-1)]))]))}}),[[`__scopeId`,`data-v-25af00f9`]]);export{R as default};