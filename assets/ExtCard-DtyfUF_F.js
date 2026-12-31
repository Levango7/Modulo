const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/tokens-CtdprFSQ.js","assets/tokens-lTZdJQ3q.css"])))=>i.map(i=>d[i]);
import{$o as c,Ao as h,Co as B,Do as r,Eo as i,Er as a,Io as o,Mo as s,Oo as e,Ro as l,Uo as ee,Ur as te,Vo as ne,Xo as u,_i as re,bi as ie,bo as d,gi as ae,hi as oe,mi as se,mo as f,pi as p,qo as m,ui as t,vi as ce,vo as g,wo as _,xo as v,yi as le}from"./tokens-CtdprFSQ.js";import{t as ue}from"./folder-open-CPMJg1_5.js";import{t as de}from"./plus-CYKG8Tfm.js";import{t as et}from"./trash-2-CpYh3Pmh.js";import{n as tt,t as y}from"./notify-C4_v93Oc.js";function b(e,t){let n=[],r=0;for(let i of e){let e=t.addExtCard(i.json);e===null?r++:n.push(`${i.dir}：${e}`)}return{total:e.length,installed:r,skips:n}}function x(e){return e.total===0?`cards 目录里没有卡包 —— 把卡包文件夹（内含 card.json）放进去再扫`:`扫描到 ${e.total} 个：新装 ${e.installed} 个`+(e.skips.length?`，跳过 ${e.skips.length} 个`:``)}var S={key:0,class:`xcard`},C={class:`xhead`},w={class:`xcount`},T={key:0,class:`xlist`},E={class:`xname`},D=[`title`],O={class:`xmeta`},k=[`onClick`],A={key:1,class:`xempty`},j={class:`ximport`},M={key:0,class:`xerr`},N={class:`xrowbtn`},P=[`disabled`],F=[`disabled`],I={key:1,class:`xtip`},L={key:2,class:`xtip`},nt={key:3,class:`xskips`},R={key:1,class:`xcard`},z={class:`xbody`},rt=[`title`,`srcdoc`],it={key:2,class:`xcard`},n=t(e({__name:`ExtCard`,props:{variant:{},chromeless:{type:Boolean},moduleId:{}},setup(e){let t=e,n=h(`cardData`),V=h(`reminders`,null),H=d(()=>!t.moduleId||!ae(t.moduleId)),U=m(``),W=m(``),G=d(()=>n.state.extCards);function at(){let e=n.addExtCard(U.value);e?W.value=e:(U.value=``,W.value=``)}function ot(){W.value&&=``}let K=m(!1),q=m(``),J=m([]);async function st(){if(a&&!K.value){K.value=!0,q.value=``,J.value=[];try{let{invoke:e}=await te(async()=>{let{invoke:e}=await import(`./tokens-CtdprFSQ.js`).then(e=>e.co);return{invoke:e}},__vite__mapDeps([0,1])),t=b(await e(`extcards_scan`),n);J.value=t.skips,q.value=x(t)}catch(e){q.value=`扫描失败：${String(e)}`}finally{K.value=!1}}}let Y=d(()=>H.value?null:n.state.extCards.find(e=>oe(e.id)===t.moduleId)??null),X=m(null),ct=m(0);function Z(){let e=X.value?.contentWindow;e&&Y.value&&e.postMessage({__modulo:`init`,vars:{title:Y.value.title,dark:document.documentElement.dataset.theme===`dark`,width:X.value?.clientWidth??0,height:X.value?.clientHeight??0}},`*`)}function Q(e,t,n,r){X.value?.contentWindow?.postMessage(se(e,t,n,r),`*`)}async function lt(e,t){V&&tt(a,V.state.settings.systemNotifications)&&await y([{key:`extcard:${t}`,title:t,body:e}])}function $(e){let t=X.value?.contentWindow??null;if(!Y.value||!le(e.data,e.source,t))return;let r=re(e.data.payload);if(!r)return;if(!p(Y.value.permissions,r.method)){Q(r.rid,!1,void 0,ce(r.method));return}let i=Y.value.id;if(r.method===`getState`)Q(r.rid,!0,JSON.parse(JSON.stringify(n.state.extState[i]??null)));else if(r.method===`setState`){let e=n.setExtState(i,r.args);e===null?Q(r.rid,!0,r.args):Q(r.rid,!1,void 0,e)}else lt(r.args.text,Y.value.title),Q(r.rid,!0,null)}return s(()=>window.removeEventListener(`message`,$)),window.addEventListener(`message`,$),ne(()=>document.documentElement.dataset.theme,()=>Z()),(e,t)=>{var s;return H.value?(o(),_(`div`,S,[v(`header`,C,[t[1]||=v(`span`,{class:`xtitle`},`原生卡`,-1),v(`span`,w,c(G.value.length)+` / `+c(u(8)),1)]),G.value.length?(o(),_(`div`,T,[(o(!0),_(g,null,l(G.value,e=>{var t;return o(),_(`div`,{key:e.id,class:`xrow`},[v(`span`,E,c(e.title),1),v(`span`,{class:`xperm`,title:e.permissions.length?`manifest 里声明的宿主能力`:`manifest 没写 permissions —— 桥调用会被拒`},c((t=e.permissions).length===0?`未声明权限`:t.map(e=>e===`state`?`状态`:`通知`).join(` + `)),9,D),v(`span`,O,c(e.group)+` · `+c(e.variants.length)+` 个形态`,1),v(`button`,{class:`xdel`,title:`卸载这张扩展卡（版面上的实例刷新后消失）`,onClick:t=>function(e){n.removeExtCard(e)}(e.id)},[r(u(et),{size:12})],8,k)])}),128)),t[2]||=v(`p`,{class:`xtip`},`装好的卡在「添加卡片」里，按分组归位；卸载后它的状态一并清除。`,-1)])):(o(),_(`p`,A,`还没有装任何卡包。把卡包 JSON 粘到下面，或在桌面壳里把卡包文件夹放进 cards 目录再扫。`)),v(`div`,j,[ee(v(`textarea`,{"onUpdate:modelValue":t[0]||=e=>U.value=e,class:`xtarea`,spellcheck:`false`,"aria-label":`卡包 JSON`,placeholder:`{"id":"hello","title":"问候","html":"<b>你好</b>","variants":[{"id":"std","name":"标准","minW":2,"minH":2,"idealW":3,"idealH":3}]}`,onInput:ot},null,544),[[f,U.value]]),W.value?(o(),_(`p`,M,c(W.value),1)):B(``,!0),v(`div`,N,[v(`button`,{class:`xok`,disabled:!U.value.trim(),onClick:at},[r(u(de),{size:11}),t[3]||=i(` 导入卡包`,-1)],8,P),u(a)?(o(),_(`button`,{key:0,class:`xok`,disabled:K.value,title:`扫描应用数据目录下的 cards 文件夹`,onClick:st},[r(u(ue),{size:11}),i(` `+c(K.value?`扫描中…`:`扫描 cards 目录`),1)],8,F)):B(``,!0),t[4]||=v(`span`,{class:`xtip`},`沙箱隔离：碰不到应用数据；桥只有读写自身状态与发通知，且要卡包声明`,-1)]),u(a)?B(``,!0):(o(),_(`p`,I,`扫描是桌面壳的功能（读应用数据目录里的卡包文件夹）；网页版用上面的粘贴导入。`)),q.value?(o(),_(`p`,L,c(q.value),1)):B(``,!0),J.value.length?(o(),_(`div`,nt,[(o(!0),_(g,null,l(J.value,(e,t)=>(o(),_(`p`,{key:t,class:`xerr`},`跳过 `+c(e),1))),128))])):B(``,!0)])])):Y.value?(o(),_(`div`,R,[v(`div`,z,[(o(),_(`iframe`,{ref_key:`frameEl`,ref:X,class:`xframe`,sandbox:`allow-scripts`,title:Y.value.title,srcdoc:(s=Y.value,`<!doctype html><html><head><meta charset="utf-8">
<title>${s.title.replace(/[<>"]/g,``)}</title>
<style>
  :root { color-scheme: light dark; }
  html, body { margin: 0; padding: 0; background: transparent; color: var(--text-1);
    font: 13px/1.5 system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif; }
  body { padding: 8px; }
</style></head>
<body>
<script>
  window.MODULO = { vars: {}, bridge: null };
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || typeof d !== 'object') return;
    if (d.__modulo === 'init') {
      window.MODULO.vars = d.vars || {};
      if (typeof window.onModuloInit === 'function') { try { window.onModuloInit(window.MODULO.vars) } catch (err) {} }
      return;
    }
    if (d.__modulo === 'bridge') {
      var resolve = __pending[d.rid];
      if (!resolve) return;
      delete __pending[d.rid];
      resolve({ ok: !!d.ok, value: d.value, error: d.error });
    }
  });
  var __seq = 0; var __pending = {};
  window.MODULO.bridge = {
    call: function (method, args) {
      return new Promise(function (resolve) {
        var rid = 'r' + (++__seq);
        __pending[rid] = resolve;
        parent.postMessage({ __modulo: 'ext', payload: { bridge: { rid: rid, method: method, args: args === undefined ? null : args } } }, '*');
      });
    },
    getState: function () { return window.MODULO.bridge.call('getState'); },
    setState: function (v) { return window.MODULO.bridge.call('setState', v === undefined ? null : v); },
    notify: function (text) { return window.MODULO.bridge.call('notify', { text: String(text) }); }
  };
  ;(function () {
    var SNIPPET = ${ie(s.html)};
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
</body></html>`),key:`${Y.value.id}:${ct.value}`,onLoad:Z},null,40,rt))])])):(o(),_(`div`,it,[...t[5]||=[v(`p`,{class:`xempty`},`这张扩展卡已被卸载。删掉这个格子即可；刷新后版面会自动清掉它。`,-1)]]))}}}),[[`__scopeId`,`data-v-2239835f`]]);export{n as default};