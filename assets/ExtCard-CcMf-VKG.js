import{Li as e,Un as t,kn as n}from"./tokens-BNluI2os.js";import{E as r,I as i,O as a,P as o,S as ee,V as s,W as c,b as l,dt as u,g as d,l as f,m as p,o as m,p as h,r as g,s as _,t as v,u as y}from"./_plugin-vue_export-helper-DxqypbMh.js";import{a as te,c as ne,i as re,n as ie,o as ae,t as oe}from"./extcard-2gEr1DtE.js";import{i as se,t as ce}from"./htmlcard-tjjhPxnS.js";import{t as le}from"./folder-open-eqaTkhsK.js";import{t as ue}from"./plus--2wFE8Ut.js";import{t as de}from"./trash-2-DDsKnWSS.js";import{n as fe,t as pe}from"./notify-Cbpj8sOH.js";function me(e,t){let n=[],r=0;for(let i of e){let e=t.addExtCard(i.json);e===null?r++:n.push(`${i.dir}：${e}`)}return{total:e.length,installed:r,skips:n}}function he(e){return e.total===0?`cards 目录里没有卡包 —— 把卡包文件夹（内含 card.json）放进去再扫`:`扫描到 ${e.total} 个：新装 ${e.installed} 个`+(e.skips.length?`，跳过 ${e.skips.length} 个`:``)}var b={key:0,class:`xcard`},x={class:`xhead`},S={class:`xcount`},C={key:0,class:`xlist`},w={class:`xname`},T=[`title`],E={class:`xmeta`},D=[`onClick`],O={key:1,class:`xempty`},k={class:`ximport`},A={key:0,class:`xerr`},j={class:`xrowbtn`},M=[`disabled`],N=[`disabled`],P={key:1,class:`xtip`},F={key:2,class:`xtip`},I={key:3,class:`xskips`},L={key:1,class:`xcard`},R={class:`xbody`},ge=[`title`,`srcdoc`],_e={key:2,class:`xcard`},z=v(d({__name:`ExtCard`,props:{variant:{},chromeless:{type:Boolean},moduleId:{}},setup(d){let v=d,z=l(`cardData`),B=l(`reminders`,null),V=m(()=>!v.moduleId||!te(v.moduleId)),H=s(``),U=s(``),W=m(()=>z.state.extCards);function ve(){let e=z.addExtCard(H.value);if(e){U.value=e;return}H.value=``,U.value=``}function ye(){U.value&&=``}function be(e){z.removeExtCard(e)}let G=s(!1),K=s(``),q=s([]);async function xe(){if(n&&!G.value){G.value=!0,K.value=``,q.value=[];try{let{invoke:e}=await t(async()=>{let{invoke:e}=await import(`./core-DGUCiFc_.js`).then(e=>e.a);return{invoke:e}},[]),n=me(await e(`extcards_scan`),z);q.value=n.skips,K.value=he(n)}catch(e){K.value=`扫描失败：${String(e)}`}finally{G.value=!1}}}function J(e){return e.length===0?`未声明权限`:e.map(e=>e===`state`?`状态`:`通知`).join(` + `)}let Y=m(()=>V.value?null:z.state.extCards.find(e=>re(e.id)===v.moduleId)??null),X=s(null),Se=s(0);function Ce(e){return`<!doctype html><html><head><meta charset="utf-8">
<title>${e.title.replace(/[<>"]/g,``)}</title>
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
    var SNIPPET = ${se(e.html)};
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
</body></html>`}function Z(){let e=X.value?.contentWindow;e&&Y.value&&e.postMessage({__modulo:`init`,vars:{title:Y.value.title,dark:document.documentElement.dataset.theme===`dark`,width:X.value?.clientWidth??0,height:X.value?.clientHeight??0}},`*`)}function Q(e,t,n,r){X.value?.contentWindow?.postMessage(ie(e,t,n,r),`*`)}async function we(e,t){B&&fe(n,B.state.settings.systemNotifications)&&await pe([{key:`extcard:${t}`,title:t,body:e}])}function $(e){let t=X.value?.contentWindow??null;if(!Y.value||!ce(e.data,e.source,t))return;let n=ae(e.data.payload);if(!n)return;if(!oe(Y.value.permissions,n.method)){Q(n.rid,!1,void 0,ne(n.method));return}let r=Y.value.id;if(n.method===`getState`)Q(n.rid,!0,JSON.parse(JSON.stringify(z.state.extState[r]??null)));else if(n.method===`setState`){let e=z.setExtState(r,n.args);e===null?Q(n.rid,!0,n.args):Q(n.rid,!1,void 0,e)}else we(n.args.text,Y.value.title),Q(n.rid,!0,null)}return ee(()=>window.removeEventListener(`message`,$)),window.addEventListener(`message`,$),o(()=>document.documentElement.dataset.theme,()=>Z()),(t,o)=>V.value?(r(),y(`div`,b,[_(`header`,x,[o[1]||=_(`span`,{class:`xtitle`},`原生卡`,-1),_(`span`,S,u(W.value.length)+` / `+u(c(8)),1)]),W.value.length?(r(),y(`div`,C,[(r(!0),y(g,null,a(W.value,e=>(r(),y(`div`,{key:e.id,class:`xrow`},[_(`span`,w,u(e.title),1),_(`span`,{class:`xperm`,title:e.permissions.length?`manifest 里声明的宿主能力`:`manifest 没写 permissions —— 桥调用会被拒`},u(J(e.permissions)),9,T),_(`span`,E,u(e.group)+` · `+u(e.variants.length)+` 个形态`,1),_(`button`,{class:`xdel`,title:`卸载这张扩展卡（版面上的实例刷新后消失）`,onClick:t=>be(e.id)},[p(c(de),{size:12})],8,D)]))),128)),o[2]||=_(`p`,{class:`xtip`},`装好的卡在「添加卡片」里，按分组归位；卸载后它的状态一并清除。`,-1)])):(r(),y(`p`,O,`还没有装任何卡包。把卡包 JSON 粘到下面，或在桌面壳里把卡包文件夹放进 cards 目录再扫。`)),_(`div`,k,[i(_(`textarea`,{"onUpdate:modelValue":o[0]||=e=>H.value=e,class:`xtarea`,spellcheck:`false`,"aria-label":`卡包 JSON`,placeholder:`{"id":"hello","title":"问候","html":"<b>你好</b>","variants":[{"id":"std","name":"标准","minW":2,"minH":2,"idealW":3,"idealH":3}]}`,onInput:ye},null,544),[[e,H.value]]),U.value?(r(),y(`p`,A,u(U.value),1)):f(``,!0),_(`div`,j,[_(`button`,{class:`xok`,disabled:!H.value.trim(),onClick:ve},[p(c(ue),{size:11}),o[3]||=h(` 导入卡包`,-1)],8,M),c(n)?(r(),y(`button`,{key:0,class:`xok`,disabled:G.value,title:`扫描应用数据目录下的 cards 文件夹`,onClick:xe},[p(c(le),{size:11}),h(` `+u(G.value?`扫描中…`:`扫描 cards 目录`),1)],8,N)):f(``,!0),o[4]||=_(`span`,{class:`xtip`},`沙箱隔离：碰不到应用数据；桥只有读写自身状态与发通知，且要卡包声明`,-1)]),c(n)?f(``,!0):(r(),y(`p`,P,`扫描是桌面壳的功能（读应用数据目录里的卡包文件夹）；网页版用上面的粘贴导入。`)),K.value?(r(),y(`p`,F,u(K.value),1)):f(``,!0),q.value.length?(r(),y(`div`,I,[(r(!0),y(g,null,a(q.value,(e,t)=>(r(),y(`p`,{key:t,class:`xerr`},`跳过 `+u(e),1))),128))])):f(``,!0)])])):Y.value?(r(),y(`div`,L,[_(`div`,R,[(r(),y(`iframe`,{ref_key:`frameEl`,ref:X,class:`xframe`,sandbox:`allow-scripts`,title:Y.value.title,srcdoc:Ce(Y.value),key:`${Y.value.id}:${Se.value}`,onLoad:Z},null,40,ge))])])):(r(),y(`div`,_e,[...o[5]||=[_(`p`,{class:`xempty`},`这张扩展卡已被卸载。删掉这个格子即可；刷新后版面会自动清掉它。`,-1)]]))}}),[[`__scopeId`,`data-v-2239835f`]]);export{z as default};