window.__ModuleLoader__.load({
  id: "@local/gongwen-template",
  factory: function (require) {
    const exports = {};
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    const react = require("react");
    const {createElement:h, useState, useEffect, useRef} = react.default || react;
    const PACKAGE_NAME = "@local/gongwen-template", KEY = "gongwenTemplate";
    const FILE_ADDRESS_PREFIX = "dsh-resource://file/";
    function encodeSegment(s) { return encodeURIComponent(s).replace(/%3A/gi, ":"); }
    function encodePath(p) { return String(p || "").replace(/\\/g, "/").replace(/^(?:\.\/)+/, "").split("/").map(encodeSegment).join("/"); }
    function fileAddressFor(sessionId, absolutePath) {
      return FILE_ADDRESS_PREFIX + "session/" + encodeSegment(sessionId) + "/" + encodePath(absolutePath);
    }
    async function openInSidebar(filePath, {openFile,sidebarRight,sessionId}) {
      if (typeof openFile === "function") {
        await Promise.resolve(openFile(filePath));
        return true;
      }
      if (typeof sidebarRight?.openResource === "function") {
        const activeSession = (typeof sidebarRight.mounted?.getSnapshot === "function" ? sidebarRight.mounted.getSnapshot() : null) || sessionId;
        if (activeSession) {
          await sidebarRight.openResource(fileAddressFor(activeSession,filePath),{destination:"sidebar"});
          return true;
        }
      }
      return false;
    }
    async function showDocument(filePath, context) {
      if (await openInSidebar(filePath,context).catch(()=>false)) return;
      const error = new Error("右侧 Word 预览暂不可用，请用本机 Word/WPS 打开或查看下方文件路径。");
      error.local = true;
      throw error;
    }
    const border = "1px solid #8994a544";
    const style = {border,borderRadius:12,padding:12,margin:"10px 0",fontSize:13,lineHeight:1.5,
      background:"#8994a507",overflowWrap:"anywhere",boxSizing:"border-box",minWidth:0,maxWidth:"100%"};
    const row = {display:"flex",alignItems:"center",flexWrap:"wrap",gap:6,margin:"7px 0"};
    const line = {...row,margin:0,flexWrap:"nowrap"};
    const muted = {fontSize:12,opacity:0.72};
    const truncate = {whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"};
    const group = {borderTop:border,marginTop:9,paddingTop:9};
    const input = {font:"inherit",color:"inherit",background:"transparent",border,borderRadius:7,
      padding:"5px 8px",boxSizing:"border-box",minWidth:0,maxWidth:"100%"};
    const link = {...input,border:0,cursor:"pointer",padding:"3px 0",textAlign:"left"};
    const tones = {
      blue:{color:"color-mix(in srgb, #3980f4 62%, currentColor)",background:"#3980f41a"},
      amber:{color:"color-mix(in srgb, #dd9116 62%, currentColor)",background:"#e5a3221c"},
      green:{color:"color-mix(in srgb, #12a776 65%, currentColor)",background:"#14ad751a"},
      neutral:{background:"#8994a51a"}
    };
    function pill(text,tone="neutral") {
      return h("span",{style:{...tones[tone],fontSize:12,fontWeight:550,padding:"2px 7px",borderRadius:12}},text);
    }
    function button(text,onClick,disabled,primary) {
      return h("button",{type:"button",disabled,onClick,style:{...input,cursor:disabled?"default":"pointer",opacity:disabled?0.55:1,
        ...(primary ? {background:"#235ec4",color:"white",borderColor:"transparent",fontWeight:600} : {})}},text);
    }
    function disclosure(label,open,toggle) {
      return h("button",{type:"button",style:{...link,width:"100%",fontWeight:550},"aria-expanded":open,
        onClick:()=>toggle(!open)},label+(open?" ▾":" ▸"));
    }
    function field(label,value,change,multi) {
      return h("label",{style:{display:"grid",minWidth:0,gap:3,margin:"5px 0",fontSize:12}},label,
        h(multi ? "textarea" : "input",{value:value ?? "",style:{...input,width:"100%",fontSize:13,
          ...(multi ? {minHeight:76,resize:"vertical"} : {})},onChange:e=>change(e.target.value)}));
    }
    function toggle(label,checked,change,disabled) {
      return h("label",{style:{...line,fontSize:12}},h("input",{type:"checkbox",checked,disabled,
        style:{margin:0,accentColor:"#326bcc"},onChange:e=>change(e.target.checked)}),label);
    }
    const fieldset = {margin:0,border:0,padding:0,minWidth:0};
    async function rpcCall(connection, method, args) {
      if (Object.hasOwn(args,"sessionId") && (typeof args.sessionId!=="string" || !args.sessionId.trim())) {
        const error = new Error("无法确认当前会话，请重新打开原对话后重试。");
        error.local = true;
        throw error;
      }
      const res = await connection.rpc.call("/api","gongwenTemplate/"+method,{args});
      if (res?.ok) return res.value;
      const error = new Error(res?.error?.message || "操作失败，请刷新后重试。");
      error.code = res?.error?.code;
      error.local = true;
      throw error;
    }
    // 生成预览和成品还要在本机量版式，慢不一定是网络的原因。
    const MEASURING = "正在生成并检查版式，请稍等…";
    function useAction() {
      const [busy,setBusy] = useState(""), [error,setError] = useState("");
      const seq = useRef(0);
      async function run(action, slow = "网络较慢，正在重试，请稍等…") {
        const id = ++seq.current;
        setError("");
        setBusy("处理中…");
        const timer = setTimeout(()=>{ if (seq.current === id) setBusy(slow); },5000);
        try { await action(); }
        catch(e) { if (seq.current === id) setError(e.local ? e.message : "无法连接小智办公，请重试。"); }
        finally {
          clearTimeout(timer);
          if (seq.current === id) setBusy("");
        }
      }
      return {run,busy:!!busy,notice:error ? h("p",{role:"alert",style:{color:"#c44c38"}},error) : busy ? h("small",null,busy) : null};
    }
    const UI_CSS = `
.gwt {
  --gwt-text:var(--dsw-alias-label-primary,#1f1f1f);
  --gwt-muted:var(--dsw-alias-label-secondary,#5c5c5c);
  --gwt-subtle:var(--dsw-alias-label-tertiary,#8a8a8a);
  --gwt-line:var(--dsw-alias-border-l2,rgba(0,0,0,.08));
  --gwt-line-strong:var(--dsw-alias-border-l3,rgba(0,0,0,.14));
  --gwt-surface:var(--dsw-alias-bg-layer-2,#f7f7f7);
  --gwt-raised:var(--dsw-alias-bg-layer-3,#fff);
  --gwt-input-bg:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.03));
  --gwt-hover:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));
  --gwt-primary-bg:var(--dsw-alias-button-primary-fill,#1f1f1f);
  --gwt-primary-fg:var(--dsw-alias-label-primary-foreground,#fff);
  --gwt-red:var(--dsw-alias-state-error-primary,#d94848);
  --gwt-blue:var(--dsw-alias-state-business-primary,#3b82f6);
  --gwt-amber:var(--dsw-alias-state-warn-primary,#d97706);
  --gwt-green:var(--dsw-alias-state-success-primary,#16a34a);
  --gwt-tone:var(--gwt-muted);
  color:var(--gwt-text);font:13px/1.5 system-ui,-apple-system,"PingFang SC",sans-serif;
  font-variant-numeric:tabular-nums;min-width:0;text-align:left;
}
body[data-ds-dark-theme] .gwt {
  --gwt-text:var(--dsw-alias-label-primary,#f3f4f6);
  --gwt-muted:var(--dsw-alias-label-secondary,#9ca3af);
  --gwt-subtle:var(--dsw-alias-label-tertiary,#71717a);
  --gwt-line:var(--dsw-alias-border-l2,rgba(255,255,255,.08));
  --gwt-line-strong:var(--dsw-alias-border-l3,rgba(255,255,255,.12));
  --gwt-surface:var(--dsw-alias-bg-layer-2,#1f1f21);
  --gwt-raised:var(--dsw-alias-bg-layer-3,#27272a);
  --gwt-input-bg:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.22));
  --gwt-hover:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06));
  --gwt-primary-bg:var(--dsw-alias-button-primary-fill,#f3f4f6);
  --gwt-primary-fg:var(--dsw-alias-label-primary-foreground,#1f1f1f);
}
.gwt,.gwt *{box-sizing:border-box}
.gwt.gwt-settings{max-width:720px;padding:6px 0 12px}
.gwt .gwt-library{display:flex;flex-direction:column;gap:16px;container-type:inline-size;min-width:0;white-space:normal}
.gwt .gwt-flex,.gwt .gwt-head,.gwt .gwt-toolbar,.gwt .gwt-note,.gwt .gwt-fields,.gwt .gwt-preview{
  display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0
}
.gwt .gwt-head,.gwt .gwt-note{justify-content:space-between}
.gwt .gwt-heading{font-size:17px;font-weight:600;line-height:24px;margin:0;color:inherit;overflow-wrap:anywhere}
.gwt svg{flex:none}
.gwt button,.gwt input{font:inherit;color:inherit;margin:0;border:0;background:transparent;min-width:0;padding:0;
  transition:background-color .15s,color .15s,box-shadow .15s,opacity .15s}
.gwt button{cursor:pointer;border-radius:6px}
.gwt button:disabled,.gwt input:disabled{opacity:.5;cursor:not-allowed}
.gwt button:focus-visible,.gwt .gwt-search:focus-within,.gwt .gwt-path:focus-visible{
  outline:2px solid var(--dsw-focus-ring-color,var(--gwt-blue));outline-offset:2px
}
.gwt .gwt-btn{display:inline-flex;justify-content:center;align-items:center;gap:5px;height:32px;padding:0 11px;
  border-radius:7px;white-space:nowrap;box-shadow:inset 0 0 0 1px var(--gwt-line-strong)}
.gwt .gwt-btn:hover:enabled,.gwt .gwt-segment button:hover:enabled{background-color:var(--gwt-hover)}
.gwt .gwt-primary,.gwt .gwt-danger{background:var(--gwt-primary-bg);color:var(--gwt-primary-fg);font-weight:550;box-shadow:none}
.gwt .gwt-primary:hover:enabled{background-color:color-mix(in srgb,var(--gwt-primary-bg) 90%,var(--gwt-primary-fg))}
.gwt .gwt-danger{background:color-mix(in srgb,var(--gwt-red) 82%,black);color:white}
.gwt .gwt-danger:hover:enabled{background-color:color-mix(in srgb,var(--gwt-red) 74%,black)}
.gwt .gwt-icon{height:28px;width:28px;padding:0;color:var(--gwt-muted);box-shadow:none}
.gwt .gwt-trash:hover:enabled{background-color:color-mix(in srgb,var(--gwt-red) 12%,transparent);color:var(--gwt-red)}
.gwt .gwt-toolbar{gap:10px 14px}
.gwt .gwt-search,.gwt .gwt-segment{display:flex;align-items:center;height:32px;border-radius:8px;
  box-shadow:inset 0 0 0 1px var(--gwt-line-strong);color:var(--gwt-muted);background:var(--gwt-input-bg)}
.gwt .gwt-search{flex:1;min-width:min(200px,100%);gap:7px;padding:0 2px 0 10px;transition:box-shadow .15s}
.gwt .gwt-search:hover{box-shadow:inset 0 0 0 1px var(--gwt-subtle)}
.gwt .gwt-search input{outline:none;box-shadow:none;flex:1;height:100%;color:var(--gwt-text)}
.gwt .gwt-search input::placeholder{color:var(--gwt-muted);opacity:1}
.gwt .gwt-segment{padding:3px;max-width:100%;overflow-x:auto;scrollbar-width:none;background:var(--gwt-surface)}
.gwt .gwt-segment button{padding:0 11px;height:100%;white-space:nowrap;flex:none}
.gwt .gwt-segment button[aria-pressed=true]{background:var(--gwt-raised);color:var(--gwt-text);font-weight:550;box-shadow:0 1px 4px #0001}
.gwt .gwt-segment button:focus-visible{outline-offset:-2px}
.gwt .gwt-list{list-style:none;margin:0;padding:0;background:var(--gwt-raised);border-radius:12px;border:1px solid var(--gwt-line-strong)}
.gwt .gwt-row{list-style:none;display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0;padding:14px}
.gwt .gwt-row+.gwt-row{border-top:1px solid var(--gwt-line)}
.gwt .gwt-main{flex:1;display:flex;align-items:flex-start;gap:11px;text-align:left}
.gwt .gwt-main:hover:enabled .gwt-row-title{ text-decoration:underline;text-underline-offset:3px}
.gwt .gwt-tile,.gwt .gwt-tag,.gwt .gwt-chip{display:inline-flex;align-items:center;justify-content:center;
  background:color-mix(in srgb,var(--gwt-tone) 11%,transparent);color:color-mix(in srgb,var(--gwt-tone) 50%,var(--gwt-text))}
.gwt .gwt-tile{width:34px;height:34px;border-radius:8px;flex:none;margin-top:4px;color:color-mix(in srgb,var(--gwt-tone) 83%,var(--gwt-text))}
.gwt .gwt-red,.gwt .gwt-note-err{--gwt-tone:var(--gwt-red)}
.gwt .gwt-blue{--gwt-tone:var(--gwt-blue)}
.gwt .gwt-amber{--gwt-tone:var(--gwt-amber)}
.gwt .gwt-tag-ok{--gwt-tone:var(--gwt-green)}
.gwt .gwt-tag{padding:1px 7px;gap:5px;font-size:12px;line-height:18px;border-radius:99px;white-space:nowrap}
.gwt .gwt-tag-neutral{color:color-mix(in srgb,var(--gwt-muted) 80%,var(--gwt-text))}
.gwt .gwt-tag-dot::before{content:"";width:6px;height:6px;background:var(--gwt-tone);border-radius:50%}
.gwt .gwt-info{flex:1;min-width:0;display:grid;gap:3px;color:var(--gwt-muted);font-size:12px}
.gwt .gwt-title-line{display:flex;align-items:center;gap:7px;white-space:nowrap;min-width:0}
.gwt .gwt-row-title,.gwt .gwt-summary,.gwt .gwt-type{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gwt .gwt-row-title{font-size:14px;font-weight:600;color:var(--gwt-text);line-height:21px;min-width:0}
.gwt .gwt-type{display:block;max-width:24%;flex:none}
.gwt .gwt-version{font:11px/18px var(--dsw-font-mono,ui-monospace,monospace)}
.gwt .gwt-title-line svg{transition:transform .15s}
.gwt .gwt-main[aria-expanded=true] .gwt-title-line svg{transform:rotate(180deg)}
.gwt .gwt-tools{gap:6px}
.gwt .gwt-tools .gwt-btn,.gwt .gwt-preview .gwt-btn,.gwt .gwt-note .gwt-btn{height:28px;font-size:12px;padding:0 9px;border-radius:6px}
.gwt .gwt-tools .gwt-icon{padding:0}
.gwt .gwt-draft{background:color-mix(in srgb,var(--gwt-text) 9%,transparent);font-weight:550;box-shadow:none}
.gwt .gwt-draft:hover:enabled{background-color:color-mix(in srgb,var(--gwt-text) 15%,transparent)}
.gwt .gwt-fields,.gwt .gwt-preview{flex-basis:100%;padding-left:45px;gap:6px;font-size:12px;color:var(--gwt-muted)}
.gwt .gwt-chip{padding:1px 6px;border-radius:5px;border:1px solid color-mix(in srgb,var(--gwt-tone) 20%,transparent);
  background:color-mix(in srgb,var(--gwt-tone) 5%,transparent);overflow-wrap:anywhere}
.gwt .gwt-preview .gwt-segment{height:28px}
.gwt .gwt-path{flex-basis:100%;user-select:all;overflow-wrap:anywhere;white-space:normal;font:12px/18px ui-monospace,monospace}
.gwt .gwt-foot{display:flex;align-items:flex-start;gap:6px;color:var(--gwt-muted);font-size:12px;margin:0}
.gwt .gwt-foot svg{margin-top:2px}
.gwt .gwt-note{padding:8px 10px;white-space:normal;overflow-wrap:anywhere;border-radius:8px;font-size:12px;
  background:color-mix(in srgb,var(--gwt-tone) 9%,transparent);color:color-mix(in srgb,var(--gwt-tone) 45%,var(--gwt-text))}
.gwt .gwt-empty{display:flex;flex-direction:column;align-items:center;text-align:center;padding:26px 10px;gap:9px;color:var(--gwt-muted)}
.gwt .gwt-empty strong{color:var(--gwt-text);font-size:14px}
.gwt .gwt-empty .gwt-btn{margin-top:6px}
.gwt .gwt-skeleton{height:12px;border-radius:5px;background:linear-gradient(105deg,var(--gwt-line) 30%,var(--gwt-line-strong) 50%,var(--gwt-line) 70%);
  background-size:220% 100%;animation:gwt-shimmer 1.5s linear infinite}
.gwt .gwt-skeleton.gwt-tile{height:34px;margin:0}
.gwt .gwt-info .gwt-skeleton:first-child{width:48%}
.gwt .gwt-info .gwt-skeleton:last-child{width:72%;margin-top:4px}
@keyframes gwt-shimmer{from{background-position:115% 0}to{background-position:-115% 0}}
.gwt.gwt-actions{display:inline-flex;align-items:center;gap:8px}
.gwt .gwt-modal{margin:auto;padding:24px;width:min(768px,calc(100vw - 32px));max-height:85vh;overflow:auto;
  border:1px solid var(--gwt-line);border-radius:16px;color:var(--gwt-text);background:var(--gwt-surface);
  box-shadow:var(--dsw-elevation-prominent,0 16px 48px #0003);font:inherit;white-space:normal;text-align:left}
.gwt .gwt-modal::backdrop{background:var(--dsw-alias-bg-mask-1,#0006);backdrop-filter:blur(4px)}
.gwt .gwt-compact .gwt-head{gap:12px}
.gwt .gwt-confirm{width:min(400px,calc(100vw - 32px));overflow-wrap:anywhere}
.gwt .gwt-confirm p{margin:10px 0 20px;color:var(--gwt-muted)}
.gwt .gwt-end{justify-content:flex-end}
.gwt .gwt-examples{margin-top:28px}
.gwt .gwt-cards{margin-top:12px;display:flex;gap:12px;flex-wrap:wrap}
.gwt .gwt-card{flex:1 1 220px;display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:76px;
  padding:16px;border:1px solid var(--gwt-line-strong);border-radius:12px;text-align:left;font-weight:500;backdrop-filter:blur(14px);
  background-color:color-mix(in srgb,var(--gwt-surface) 75%,transparent);
  background-image:var(--gwt-paper,none),radial-gradient(circle at var(--gwt-x,20%) var(--gwt-y,50%),#da802822,transparent 110px),linear-gradient(120deg,#db804510,#ce4a4010);
  background-size:auto 100%,cover,cover;background-position:right center;background-repeat:no-repeat}
.gwt .gwt-card:hover:enabled{background-color:var(--gwt-raised);box-shadow:0 4px 14px #0001}
.gwt button:enabled:active{opacity:.74;transition-duration:0s}
@container (max-width:550px){
  .gwt .gwt-row>.gwt-main{flex-basis:100%}
  .gwt .gwt-tools{padding-left:45px}
}
@container (max-width:360px){
  .gwt .gwt-row{padding:12px 10px}
  .gwt .gwt-tools,.gwt .gwt-preview,.gwt .gwt-fields{padding-left:0}
  .gwt .gwt-title-line{flex-wrap:wrap;gap:4px 6px}
  .gwt .gwt-row-title{flex-basis:100%}
  .gwt .gwt-type{max-width:45%}
}
@media (prefers-reduced-motion:reduce){.gwt *{transition:none!important;animation:none!important}}
`;
    const paths = {
      search:"M13 8a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 12l5 5",
      refresh:"M17 3v5h-5M3 17v-5h5M17 8a7.2 7.2 0 0 0-13-2M3 12a7.2 7.2 0 0 0 13 2",
      plus:"M10 3v14M3 10h14",
      document:"M11 2H5a1.5 1.5 0 0 0-1.5 1.5v13A1.5 1.5 0 0 0 5 18h10a1.5 1.5 0 0 0 1.5-1.5V7.5L11 2Zm0 0v5.5h5.5M7 14h5",
      pen:"M3 17l1-4L14.5 2.5l3 3L7 16l-4 1Zm9-12 3 3M5 2v5M2.5 4.5h5M15 13v4M13 15h4",
      eye:"M1 10Q10-3 19 10Q10 23 1 10Zm12 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
      trash:"M2.5 5h15M7 5V2h6v3M4 5l1 12h10l1-12M8 8v6M12 8v6",
      chevron:"m5 8 5 5 5-5",
      cloud:"M8 15H5a4 4 0 0 1-1-7.9A6 6 0 0 1 15 6M11 12h7v6h-7zM12.5 12v-2a2 2 0 0 1 4 0v2",
      close:"M5 5l10 10M15 5 5 15",
      external:"M11 3h6v6M17 3l-8 8M7 4H3v13h13v-4",
      arrow:"M3 10h14m-6-6 6 6-6 6"
    };
    function icon(name,size=16) {
      return h("svg",{width:size,height:size,viewBox:"0 0 20 20",fill:"none",stroke:"currentColor",strokeWidth:1.6,
        strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":"true"},h("path",{d:paths[name]}),
        name==="document" && h("path",{d:"M7 10.5h6",stroke:"var(--gwt-red)",opacity:.85}));
    }
    function control(label,onClick,{glyph,variant="",disabled=false,...attrs}={}) {
      return h("button",{type:"button",className:"gwt-btn "+variant,onClick,disabled,...attrs},
        glyph && icon(glyph,14),label);
    }
    function segments(label,choices,selected,change,disabled=false) {
      return h("div",{className:"gwt-segment",role:"group","aria-label":label},choices.map(([key,text])=>
        h("button",{key,type:"button","aria-pressed":key===selected,disabled,onClick:()=>change(key)},text)));
    }
    function useLaunch(ctx,onStarted) {
      const [fallback,setFallback] = useState(""), [starting,setStarting] = useState(false);
      async function launch(prompt) {
        setStarting(true);
        setFallback("");
        try {
          const workspace = ctx?.get("uiWorkspace");
          if (!workspace?.startSession) return setFallback(prompt);
          await workspace.startSession(undefined,{prompt,whenDraftExists:"append"});
          onStarted?.();
        } catch { setFallback(prompt); }
        finally { setStarting(false); }
      }
      const hint = fallback && h("div",{className:"gwt-note",role:"status"},"请复制到对话中使用",
        h("span",{className:"gwt-path",tabIndex:0},fallback));
      return {launch,starting,hint};
    }
    function Modal({label,onDismiss,small,children}) {
      const ref = useRef(null);
      const native = typeof window.HTMLDialogElement?.prototype?.showModal==="function";
      useEffect(()=>{
        const dialog = ref.current;
        if (native && dialog) {
          dialog.showModal();
          return ()=>dialog.close();
        }
      },[]);
      const attrs = {"aria-label":label,className:"gwt-modal"+(small?" gwt-confirm":"")};
      if (small && !native) return h("div",{...attrs,role:"dialog"},children);
      return h("dialog",{...attrs,ref,open:native?undefined:true,onCancel:e=>{
        e.preventDefault();
        e.stopPropagation();
        onDismiss();
      }},children);
    }
    function ConfirmDialog({item,onDismiss,onConfirm,busy,error}) {
      const label = "删除「"+item.name+"」？";
      return h(Modal,{label,small:true,onDismiss},
        h("h3",{className:"gwt-heading"},label),
        h("p",null,"将删除该模板的全部版本（当前 v"+item.currentVersion+"），已生成的历史公文文件不受影响。"),
        error && h("p",{role:"alert",className:"gwt-note gwt-note-err"},error),
        h("div",{className:"gwt-flex gwt-end"},
          control("取消",onDismiss,{disabled:busy,autoFocus:true}),
          control(busy?"删除中…":"确认删除",onConfirm,{disabled:busy,variant:"gwt-danger"})));
    }
    function tone(type) {
      if (/纪要|决定|通报|批复/.test(type)) return "gwt-red";
      if (/通知|函|公告/.test(type)) return "gwt-blue";
      if (/请示|报告|意见/.test(type)) return "gwt-amber";
      return "gwt-tag-neutral";
    }
    function updated(value) {
      if (typeof value!=="string" || !/^\d{4}-\d\d-\d\d(?:T|$)/.test(value) || !Number.isFinite(Date.parse(value))) return "";
      const day = new Date(value.slice(0,10));
      if (day.toISOString().slice(0,10)!==value.slice(0,10)) return "";
      return " · 更新于 "+(day.getUTCMonth()+1)+"月"+day.getUTCDate()+"日";
    }
    function skeleton() {
      return h("ul",{className:"gwt-list","aria-label":"正在加载模板","aria-busy":true},[0,1].map(key=>
        h("li",{key,className:"gwt-row","aria-hidden":"true"},h("span",{className:"gwt-skeleton gwt-tile"}),
          h("span",{className:"gwt-info"},h("span",{className:"gwt-skeleton"}),h("span",{className:"gwt-skeleton"})))));
    }
    function chips(detail) {
      if (!detail) return h("div",{className:"gwt-fields","aria-label":"正在加载字段","aria-busy":true},
        h("span",{className:"gwt-skeleton",style:{width:"65%"}}));
      return h("div",{className:"gwt-fields"},detail.fields.map(f=>{
        const manual = f.policy==="user_only";
        return h("span",{key:f.key,className:"gwt-chip "+(manual?"gwt-amber":"gwt-blue")},f.label+(manual?"（人工）":""));
      }),detail.hasBody && h("span",{className:"gwt-chip"},"正文区"),
      !detail.fields.length && !detail.hasBody && "没有可填写的字段");
    }
    const importPrompt = "请把我的公文文档保存为个人公文模板（可直接拖入或 @ 指定本机 .docx 文件）";
    const itemKey = t=>t.id+":"+t.currentVersion;
    const message = e=>e.local ? e.message : "无法连接小智办公，请重试。";
    const libraryListeners = new Set();
    function notifyLibraries() {
      return Promise.all([...libraryListeners].map(reload=>reload()));
    }
    function Library({connection,ctx,sidebarRight,compact=false,onDismiss}) {
      const [items,setItems] = useState(null), [query,setQuery] = useState(""), [type,setType] = useState("");
      const [filtered,setFiltered] = useState(null), [loading,setLoading] = useState(true);
      const [expanded,setExpanded] = useState(""), [details,setDetails] = useState({});
      const [preview,setPreview] = useState(null), [working,setWorking] = useState("");
      const [pending,setPending] = useState(null), [deleting,setDeleting] = useState(false);
      const [failure,setFailure] = useState(null), [deleteError,setDeleteError] = useState("");
      const revision = useRef(0);
      const {launch,starting,hint} = useLaunch(ctx,onDismiss);
      const list = filtered?.items || items || [];
      const types = [...new Set([...list.map(t=>t.docType),type].filter(v=>v?.trim()))];
      const keyword = query.trim().toLowerCase();
      const visible = list.filter(t=>(!type || t.docType===type) &&
        [t.name,t.docType,t.summary].some(value=>value?.toLowerCase().includes(keyword)));

      async function refresh(search="") {
        const id = ++revision.current;
        setLoading(true);
        setFailure(null);
        setFiltered(null);
        setPreview(null);
        setExpanded("");
        if (!search) setDetails({});
        setWorking("");
        try {
          const rows = await rpcCall(connection,"listTemplates",{query:search});
          if (id!==revision.current) return;
          if (search) {
            setItems(null);
            setFiltered({items:rows});
          } else {
            setItems(rows);
            setType(old=>rows.some(t=>t.docType===old)?old:"");
          }
        } catch(e) {
          if (id===revision.current) setFailure({text:message(e),retry:()=>refresh(search)});
        } finally { if (id===revision.current) setLoading(false); }
      }
      useEffect(()=>{
        const reload = ()=>refresh();
        reload();
        libraryListeners.add(reload);
        return ()=>{revision.current++;libraryListeners.delete(reload);};
      },[connection]);
      async function expand(t) {
        const key = itemKey(t), id = revision.current;
        if (expanded===key) return setExpanded("");
        setExpanded(key);
        if (details[key]) return;
        setFailure(null);
        try {
          const detail = await rpcCall(connection,"getTemplateDetail",{templateId:t.id,version:t.currentVersion});
          if (id===revision.current) setDetails(prev=>({...prev,[key]:detail}));
        } catch(e) {
          if (id!==revision.current) return;
          setExpanded(old=>old===key?"":old);
          setFailure({text:message(e),retry:()=>expand(t)});
        }
      }
      function sidebarReady() {
        return !!(sidebarRight?.openResource && sidebarRight.mounted?.getSnapshot?.());
      }
      async function show(t,mode="annotated",openExternal=!sidebarReady()) {
        const id = revision.current, key = itemKey(t);
        const request = external=>rpcCall(connection,"previewTemplate",{
          templateId:t.id,version:t.currentVersion,mode,openExternal:external});
        setWorking(key);
        setFailure(null);
        try {
          const result = await request(openExternal);
          if (id!==revision.current) return;
          setPreview({...result,key});
          if (!openExternal) await showDocument(result.previewPath,{sidebarRight});
        } catch(e) {
          if (id!==revision.current) return;
          setFailure({text:message(e),retry:()=>show(t,mode,openExternal)});
          // 本机应用未启动时仍提供已经生成的文件路径。
          if (openExternal && e.code==="OPEN_FAILED") {
            const result = await request(false).catch(()=>null);
            if (result && id===revision.current) setPreview({...result,key});
          }
        } finally { if (id===revision.current) setWorking(""); }
      }
      async function confirmDelete() {
        setDeleting(true);
        setDeleteError("");
        try {
          await rpcCall(connection,"deleteTemplate",{templateId:pending.id,expectedVersion:pending.currentVersion});
          setPending(null);
          setItems(prev=>prev?.filter(t=>t.id!==pending.id));
          await notifyLibraries();
        } catch(e) { setDeleteError(message(e)); }
        finally { setDeleting(false); }
      }
      function previewBar(t) {
        return h("div",{className:"gwt-preview"},
          segments("预览模式",[["annotated","标注模式"],["clean","成稿效果"]],preview.mode,
            mode=>show(t,mode),!!working),
          control("右侧查看",()=>show(t,preview.mode,false),{glyph:"eye",disabled:!!working || !sidebarReady()}),
          control("用 Word/WPS 打开",()=>show(t,preview.mode,true),{glyph:"external",disabled:!!working}),
          h("code",{className:"gwt-path",tabIndex:0},preview.previewPath));
      }
      function templateRow(t) {
        const key = itemKey(t), color = tone(t.docType), open = expanded===key;
        const summary = t.summary || "无摘要", date = updated(t.updatedAt);
        const removeLabel = "删除 "+t.name;
        return h("li",{key,className:"gwt-row"},
          h("button",{type:"button",className:"gwt-main","aria-expanded":open,onClick:()=>expand(t),
            disabled:loading || (open && !details[key])},
            h("span",{className:"gwt-tile "+color},icon("document")),
            h("span",{className:"gwt-info"},
              h("span",{className:"gwt-title-line"},
                h("span",{className:"gwt-row-title",title:t.name},t.name),
                t.docType && h("span",{className:"gwt-tag gwt-type "+color,title:t.docType},t.docType),
                h("span",{className:"gwt-tag gwt-tag-neutral gwt-version"},"v"+t.currentVersion),
                h("span",null,t.slotCount+" 字段"),icon("chevron",14)),
              h("span",{className:"gwt-summary",title:summary+date},summary+date))),
          h("div",{className:"gwt-flex gwt-tools"},
            control("起草",()=>launch("请使用我的「"+t.name+"」模板起草一份公文："),{glyph:"pen",variant:"gwt-draft",disabled:starting}),
            control(working===key?"预览中…":"预览",()=>show(t),{glyph:"eye",disabled:!!working || loading}),
            control(null,()=>{setDeleteError("");setPending(t);},{glyph:"trash",variant:"gwt-icon gwt-trash",
              "aria-label":removeLabel,title:removeLabel,disabled:loading || deleting || !!working})),
          open && chips(details[key]),preview?.key===key && previewBar(t));
      }
      function add(label) {
        return control(label,()=>launch(importPrompt),{glyph:"plus",variant:"gwt-primary",disabled:starting});
      }
      function changeQuery(value) {
        setQuery(value);
        if (!value && (items===null || loading)) return refresh("");
      }
      function clearFilters() {
        setType("");
        return changeQuery("");
      }
      function results() {
        if (!items && loading) return skeleton();
        if (visible.length) return h("ul",{className:"gwt-list","aria-busy":loading},visible.map(templateRow));
        if (!items && !filtered) return null;
        if (keyword || type) return h("div",{className:"gwt-empty"},
          h("strong",null,"没有找到匹配的模板"),control("清除筛选",clearFilters));
        return h("div",{className:"gwt-empty"},
          h("span",{className:"gwt-tile gwt-red"},icon("document")),
          h("strong",null,"还没有个人公文模板"),
          "在对话中发送一份单位红头或历史公文 .docx，即可自动提取版式并保存。",add("导入第一个模板"));
      }
      return h("section",{className:"gwt-library"+(compact?" gwt-compact":""),"aria-label":"公文模板库"},
        h("div",{className:"gwt-head"},
          h("div",{className:"gwt-flex"},h("h2",{className:"gwt-heading"},"公文模板库"),
            items && h("span",{className:"gwt-tag gwt-tag-neutral"},items.length+" 个个人模板")),
          h("div",{className:"gwt-flex"},
            control(loading && items?"刷新中…":"刷新",()=>refresh(),{glyph:"refresh",disabled:loading || deleting}),
            add("导入新模板"),
            onDismiss && control(null,onDismiss,{glyph:"close",variant:"gwt-icon","aria-label":"关闭模板库"}))),
        h("div",{className:"gwt-toolbar"},
          h("div",{className:"gwt-search"},icon("search"),
            h("input",{value:query,"aria-label":"搜索模板",placeholder:"搜索模板名称、文种或摘要…",
              onChange:e=>changeQuery(e.target.value),
              onKeyDown:e=>{if (e.key==="Enter" && !e.nativeEvent?.isComposing && !loading && (items || filtered)) return refresh(query);}}),
            query && control(null,()=>changeQuery(""),{glyph:"close",variant:"gwt-icon","aria-label":"清空搜索"})),
          (list.length>0 || !!type) && segments("文种",[["","全部"],...types.map(v=>[v,v])],type,setType)),
        hint,
        failure && h("div",{role:"alert",className:"gwt-note gwt-note-err"},failure.text,
          control("重试",failure.retry,{disabled:loading || !!working})),
        results(),
        h("p",{className:"gwt-foot"},icon("cloud",14),"模板安全保存在当前小智办公个人云端，历史来样正文已脱敏清理。"),
        pending && h(ConfirmDialog,{item:pending,busy:deleting,error:deleteError,
          onDismiss:()=>{if (!deleting) setPending(null);},onConfirm:confirmDelete}));
    }
    const PAGE_SIZE = 50;
    // 还没提交的修改，按草稿或任务编号留着：刷新、来了新修订、卡片关掉再打开都不丢，提交成功或点了「放弃修改」才清掉。
    // base 是改的时候看到的数据，用来分辨哪些内容别处也改过。
    const unsent = new Map();
    // 同一份任务的补充卡在几轮对话里都有的，共用一份没提交的内容：在哪张卡上填的，别的卡马上跟着变。
    const twins = new Map();
    function clashNote(names) {
      return names.length>0 && h("p",{role:"alert",style:tones.amber},"「"+names.join("」「")+"」也有新的改动，已先保留您手里的修改。不想要的话，请点「放弃修改」。");
    }
    const roleLabels = {
      copy_no:"份号",secret_level:"密级和保密期限",urgency:"紧急程度",
      red_head:"版头红头",form_name:"表名",doc_no:"发文字号",issuer_person:"签发人",title:"公文标题",addressee:"主送机关",
      h1:"一级标题",h2:"二级标题",h3:"三级标题",body:"正文",signer:"落款单位",date:"成文日期",note:"附注",
      cc:"抄送",print_info:"印发信息",copies:"共印份数",banji:"版记分隔",page:"页码",label:"固定栏目",approval:"签字审核栏",
      protected:"签字审核栏",cell:"表格单元格",divider:"分隔线",title_continuation:"公文标题（续）",doc_no_continuation:"发文字号（续）",addressee_continuation:"主送机关（续）"
    };
    function isBlankSpacer(b) {
      return !String(b.text || "").trim() && b.disposition==="KEEP" && !b.slots?.length && !b.readOnly;
    }
    function blockLabel(b) {
      const role = isBlankSpacer(b) ? "排版空行" : roleLabels[b.role] || "段落";
      const part = b.part?.includes("header") ? " · 页眉" : b.part?.includes("footer") ? " · 页脚" : "";
      return role+" · #"+b.id.slice(1)+part+(b.box?" · 文本框":"");
    }
    function badge(value,manual=false) {
      return h("span",{style:{...tones[manual?"amber":"blue"],borderRadius:"50%",width:20,lineHeight:"20px",
        fontSize:12,fontWeight:600,textAlign:"center",flexShrink:0}},String(value));
    }
    const manualKey = /^(doc_no|issuer_person|date|signer|note|print_info|copies|copy_no|secret_level|urgency)$/i;
    function humanOnly(s) {
      const name = String(s.label || "").normalize("NFKC").replace(/\s+/g,"").replace(/[:：]+$/,"");
      return s.policyLocked || manualKey.test(s.key) || manualKey.test(name) ||
        /^(发文字号|文号|成文日期|成文时间|日期|签发人|签发|签署人|落款|落款机关|落款单位|发文机关|发文单位|署名|附注|印发机关及日期|印发机关|印发日期|共印份数|印发份数|份号|密级|密级和保密期限|密级与保密期限|保密期限|紧急程度|缓急|缓急程度)$/.test(name);
    }
    // 客户端独立加载，示例规则与 lib/ooxml-renderer.js 保持一致。
    const samples = {
      copy_no:'000001', secret_level:'秘密★1年', urgency:'特急',
      doc_no:'示例政发〔2026〕12号', issuer_person:'张明', title:'关于开展重点工作专项督查的通知',
      addressee:'各县（区）人民政府，市政府各部门：', signer:'示例市人民政府办公室',
      date:'2026年5月18日', note:'（此件公开发布）', cc:'抄送：市委各部门，市人大常委会办公室。',
      print_info:'示例市人民政府办公室　2026年5月18日印发', copies:'30', red_head:'示例市人民政府文件'
    };
    const labelSamples = [
      [/份号/,samples.copy_no], [/共印/,samples.copies], [/密级|保密期限/,samples.secret_level], [/紧急程度|缓急/,samples.urgency],
      [/发文字号|文号/,samples.doc_no], [/标题/,samples.title], [/主送/,samples.addressee],
      [/抄送/,samples.cc], [/印发/,samples.print_info], [/红头|发文机关标志/,samples.red_head],
      [/电话|手机|联系方式/,'010-12345678'], [/日期|时间/,samples.date], [/姓名|签发人|签署人|联系人|申请人|填表人/,'张明'],
      [/部门|处室|科室/,'综合协调处'], [/金额|预算|经费/,'12,800.00 元'], [/单位|机关|落款|署名/,samples.signer],
      [/附注/,samples.note], [/事项|事由|项目名称/,'重点工作专项督查']
    ];
    function sampleValueForSlot({key,label}) {
      const name = label?.normalize('NFKC').replace(/\s+/g,'');
      return labelSamples.find(([pattern]) => pattern.test(name))?.[1] ?? (Object.hasOwn(samples,key) ? samples[key] : '示例·'+label);
    }
    function slotsFor(b) {
      return b.slots?.length ? b.slots : [{label:"字段"+b.id.slice(1),required:true,policy:"model"}];
    }
    // 新转换的字段尚无宿主 key，别名与 lib/ooxml-parser.js 保持一致。
    const fieldAliases = new Map();
    for (const [key,names] of Object.entries({
      copy_no:["份号"], secret_level:["密级和保密期限","密级","密级与保密期限","保密期限"], urgency:["紧急程度","缓急","缓急程度"],
      title:["公文标题","标题"], date:["成文日期","日期","成文时间"], doc_no:["发文字号","文号"],
      signer:["落款机关","署名","落款","落款单位","发文机关","发文单位"], addressee:["主送机关","主送"],
      body:["正文","正文区","BODY_FLOW"], red_head:["发文机关标志"], issuer_person:["签发人","签发","签署人"],
      note:["附注"], cc:["抄送机关"], print_info:["印发机关及日期"], copies:["共印份数","印发份数"]
    })) for (const name of [key,...names]) fieldAliases.set(name,key);
    const normalizedLabel = s=>s.label.normalize("NFKC").trim().replace(/[:：]+$/,"").trim();
    // 其他页沿用全局摘要，本页按编辑后的段落顺序重排编号。
    function reviewView(d,changes,stale) {
      // revived：宿主那里还不是字段，这次才恢复的。它带着清除时的旧键，可能已经归了别的格子，先只当成单独一项。
      const blocks = d.blocks.map(b=>({...b,...changes.blocks?.[b.id],wasPending:!stale && b.disposition==="REVIEW",revived:b.disposition!=="FIELD"}));
      const revived = new Set(blocks.filter(b=>b.revived).map(b=>b.id));
      const count = (total,match)=>(total || 0)+blocks.filter(match).length-d.blocks.filter(match).length;
      const fixed = b=>b.disposition==="REMOVE" || (b.disposition==="KEEP" && !isBlankSpacer(b));
      const currentIds = new Set(blocks.map(b=>b.id));
      const summary = d.fieldSummary || [];
      const saved = new Map(summary.map(s=>[s.key,s]));
      const shared = new Map();
      for (const b of blocks) if (b.disposition==="FIELD" && !b.revived && changes.blocks?.[b.id]?.slots) {
        for (const s of b.slots) if (s.key) shared.set(s.key,{label:s.label,required:s.required,policy:s.policy});
      }
      const fields = summary.filter(s=>!currentIds.has(s.id)).map(s=>({...s,...shared.get(s.key)}));
      for (const b of blocks) if (b.disposition==="FIELD") {
        for (const s of slotsFor(b)) fields.push({...s,id:b.id,...(b.revived ? {key:undefined,policyLocked:humanOnly(s)} : {})});
      }
      fields.sort((a,b)=>Number(a.id.slice(1))-Number(b.id.slice(1)));
      const known = new Map(fields.filter(s=>s.key).map(s=>[normalizedLabel(s),s.key]));
      function fieldKey(s,id) {
        if (s.key && !revived.has(id)) return s.key;
        const label = normalizedLabel(s);
        return fieldAliases.get(label.replace(/\s+/g,"")) || known.get(label) || label || id;
      }
      const byKey = new Map();
      for (const s of fields) {
        const key = fieldKey(s,s.id), previous = byKey.get(key);
        const locked = previous?.locked || humanOnly({...s,key});
        const manual = previous?.manual || locked || s.policy==="user_only";
        const index = previous?.index ?? (changes.blocks ? byKey.size+1 : saved.get(key)?.index ?? byKey.size+1);
        const ids = previous?.ids || new Set();
        ids.add(s.id);
        const required = !!previous?.required || s.required===true;
        byKey.set(key,{index,manual,locked,required,ids,label:s.label,sample:sampleValueForSlot({...s,key})});
      }
      const manual = [...byKey.values()].filter(s=>s.manual).length;
      return {blocks,byKey,infoFor:(s,id)=>byKey.get(fieldKey(s,id)),manual,model:byKey.size-manual,
        review:count(d.reviewCount-(d.askedCount || 0),b=>b.disposition==="REVIEW" && !b.asked), flow:count(d.flowCount,b=>b.disposition==="FLOW"),
        blank:count(d.blankCount,isBlankSpacer), keep:count(d.keepCount,b=>b.disposition==="KEEP" && !isBlankSpacer(b)),
        fixed:count((d.keepCount || 0)+(d.removeCount || 0),fixed)};
    }
    // 重新识别后还是不是同一处字段：键没变，或者换了键但仍是同一类。同类有几处时，看在原文里的位置。
    const slotKind = s=>s.origin?.key || (s.family==="day" ? "date" : s.family) || s.key;
    function sameSlot(was,before,slots) {
      const like = list=>list.filter(s=>s.key===was.key || slotKind(s)===slotKind(was)), found = like(slots);
      return found.find(s=>s.start===was.start) || (found.length===1 && like(before).length===1 ? found[0] : null);
    }
    // 一段里手里真正改过的几样，放到最新的字段上。没有剩下要提交的就返回空，对不上字段的放在 lost 里。
    function mergeBlock(old,now,patch) {
      const disposition = patch.disposition ?? old.disposition, differs = disposition!==now.disposition, clash = differs && old.disposition!==now.disposition;
      if (disposition!=="FIELD" || !patch.slots) return {patch:differs && {id:now.id,disposition},clash};
      const before = slotsFor(old), slots = slotsFor(now).map(s=>({...s})), lost = [];
      let moved = false, both = false;
      before.forEach((was,i)=>{
        const mine = patch.slots[i] || {}, keys = ["label","required","policy","kind"].filter(key=>mine[key]!==undefined && mine[key]!==was[key]);
        if (!keys.length) return;
        const slot = sameSlot(was,before,slots);
        if (!slot) return lost.push({was,mine});
        for (const key of keys) if (mine[key]!==slot[key]) {
          if (was[key]!==slot[key]) both = true;
          slot[key] = mine[key];
          moved = true;
        }
      });
      // 自己没改过归属、改的字段又都不在了的，别把这一段改回字段。
      const changed = moved || differs && disposition!==old.disposition;
      const part = key=>({id:now.id,disposition,slots:lost.map(x=>x[key])});
      return {patch:changed && {id:now.id,disposition,slots,...(!slots[0].key ? slots[0] : {})},clash:changed && (clash || both),lost:lost.length>0 && {old:part("was"),patch:part("mine")}};
    }
    // 把手里没提交的修改放到最新数据上。两边都改了同一项的留手里的，clash 记下是哪几项。
    // held 是以前就对不上字段的修改，每次都再试一遍，还对不上就接着留在 lost 里。
    function mergeDraft(base,data,changes,held) {
      const next = {}, blocks = {}, images = {}, clash = [], lost = [];
      for (const [key,label] of [["name","模板名称"],["docType","文种"],["summary","摘要"]]) {
        if (changes[key]===undefined || changes[key]===data[key]) continue;
        next[key] = changes[key];
        if (base[key]!==data[key]) clash.push(label);
      }
      const id = changes.overwriteTemplateId;
      if (id!==undefined) {
        // 升级对象换成最新一版，不然提交时总会说版本不对。已经不在了的照样留着，等用户重新选，不能退回以前选过的。
        const expectedVersion = data.templates.find(t=>t.id===id)?.currentVersion ?? changes.expectedVersion;
        if (id!==(data.overwriteTemplateId ?? null) || expectedVersion!==(data.expectedVersion ?? null)) Object.assign(next,{overwriteTemplateId:id,expectedVersion});
        if (next.overwriteTemplateId!==undefined && ((base.overwriteTemplateId ?? null)!==(data.overwriteTemplateId ?? null) || expectedVersion!==changes.expectedVersion)) clash.push("保存方式");
      } else if (data.overwriteTemplateId) {
        // 早就选好、已经交上去的升级对象，别处又升了一版的，换成最新的，请用户重新看过再存。
        const newest = data.templates.find(t=>t.id===data.overwriteTemplateId)?.currentVersion;
        if (newest!==undefined && data.expectedVersion!=null && newest!==data.expectedVersion) { Object.assign(next,{overwriteTemplateId:data.overwriteTemplateId,expectedVersion:newest}); clash.push("保存方式"); }
      }
      for (const change of Object.values(changes.images || {})) {
        const kept = list=>!!list.find(img=>img.id===change.id)?.keep;
        if (change.keep===kept(data.images)) continue;
        images[change.id] = change;
        if (kept(base.images)!==kept(data.images)) clash.push("图片 "+change.id);
      }
      for (const row of [...held,...Object.values(changes.blocks || {}).map(patch=>({old:base.blocks.find(b=>b.id===patch.id),patch}))]) {
        const {old,patch} = row, {id} = patch, now = data.blocks.find(b=>b.id===id);
        // 以前留着的，不在这一页或者这一段已经不填了，接着留着，不把它改回字段。
        if (held.includes(row) && now?.disposition!=="FIELD") { lost.push(row); continue; }
        if (!old || !now) { blocks[id] = patch; continue; }
        const merged = mergeBlock(old,{...now,...blocks[id]},patch);
        if (merged.patch) blocks[id] = merged.patch;
        if (merged.clash) clash.push(blockLabel(now));
        if (merged.lost) lost.push(merged.lost);
      }
      if (Object.keys(blocks).length) next.blocks = blocks;
      if (Object.keys(images).length) next.images = images;
      return {changes:next,clash,lost};
    }
    function Block({block:b,infoFor,change,expanded,expand}) {
      const slots = slotsFor(b), active = b.disposition==="FIELD";
      const flow = b.flowEligible ?? (b.part==="word/document.xml" && !b.cell && !b.box);
      function editSlot(index,patch) {
        const key = slots[index].key;
        if (!key && patch.label && ["copy_no","secret_level","urgency"].includes(fieldAliases.get(normalizedLabel(patch).replace(/\s+/g,"")))) {
          patch = {...patch,required:infoFor(patch,b.id)?.required ?? false,policy:"user_only"};
        }
        const updated = slots.map((s,i)=>i===index || (key && s.key===key) ? {...s,...patch} : s);
        const {label,required,policy,kind} = updated[index];
        change({disposition:"FIELD",slots:updated,...(!updated[0].key ? updated[0] : {})},key,
          {label,required,policy,...(!b.cell && kind ? {kind} : {})});
      }
      function modeSelect(s,i) {
        if (b.readOnly) return pill(b.role==="label"?"固定栏目":"签字审核栏 · 留空");
        const info = infoFor(s,b.id);
        const locked = humanOnly(s) || info?.locked;
        const mode = active ? (info.manual ? "user_only" : "model") : b.disposition;
        function select(value) {
          if (value==="model" || value==="user_only") {
            // 清除后还没提交就恢复的，跟着同编号字段现在的名称和必填走，不把别处改回旧的。
            const peer = !active && !b.revived && s.key ? info : null;
            if (!locked || value!=="model") editSlot(i,{...(peer ? {label:peer.label,required:peer.required} : {}),policy:value});
          } else change({disposition:value});
        }
        const tint = mode==="user_only" ? {...tones.amber,borderColor:"#dd911680"} :
          ["model","FLOW"].includes(mode) ? {...tones.blue,borderColor:"#3980f475"} : {};
        return h("select",{style:{...input,...tint,width:90,fontSize:12,padding:"5px 3px",flexShrink:0},
          "aria-label":(active?s.label+" · ":"")+blockLabel(b),value:mode,onChange:e=>select(e.target.value)},
          (mode==="REVIEW" || (mode==="REMOVE" && b.wasPending)) && h("option",{value:"REVIEW",disabled:mode==="REVIEW"},"待确认"),
          !locked && h("option",{value:"model"},"AI 撰写"),
          h("option",{value:"user_only"},"每次填写"),
          (flow || mode==="FLOW") && h("option",{value:"FLOW",disabled:!flow},"正文区"),
          h("option",{value:"KEEP"},"固定保留"),h("option",{value:"REMOVE"},"清除历史"));
      }
      return (active ? slots : slots.slice(0,1)).map((s,i)=>{
        const id = b.id+"-"+i, open = !!expanded[id];
        const info = active && infoFor(s,b.id);
        const title = active ? s.label : isBlankSpacer(b) ? "排版空行" : roleLabels[b.role] || "段落";
        const sample = info?.sample ? "例："+info.sample : b.text || "（空行或图形）";
        return h("div",{key:id,style:{borderTop:border,padding:"7px 0"}},
          h("div",{style:line},
            info && badge(info.index,info.manual),
            h("div",{style:{flex:1,minWidth:0}},
              h("div",{style:line},h("span",{title,style:{...truncate,fontWeight:550}},title),
                active && s.required && h("span",{style:{color:"#de4646"}},"*")),
              h("div",{title:sample,style:{...muted,...truncate}},sample)),
            modeSelect(s,i),
            h("button",{type:"button","aria-label":"查看详情 "+title,"aria-expanded":open,
              style:{...link,padding:"5px 4px"},onClick:()=>expand({...expanded,[id]:!open})},open?"▴":"▾")),
          open && h("div",{style:{...tones.neutral,padding:8,borderRadius:7,marginTop:6}},
            active && field("字段名称",s.label,label=>editSlot(i,{label})),
            active && h("div",{style:row},toggle("必填",s.required,required=>editSlot(i,{required})),
              !b.cell && toggle("多行",s.kind==="multi",v=>editSlot(i,{kind:v?"multi":"single"}))),
            info?.ids?.size>1 && h("div",{style:muted},"同编号字段共用填写方式。"),
            active && slots.length>1 && h("div",{style:muted},"正文区、固定保留和清除历史会作用于整段。"),
            h("div",{style:muted},"原始定位："+blockLabel(b)+" · 原文「"+(b.text || "空行或图形")+"」")));
      });
    }
    const pickTitles = {title:"标题是哪几段？",doc_no:"文号是哪一段？",addressee:"主送机关是哪几段？",body_start:"正文从哪一段开始？",body_end:"正文到哪一段结束？",
      appendix:"附件从哪一段开始？",signer:"落款是哪几段？",date:"成文日期是哪一段？"};
    // 第一屏：六项识别结果，加上需要用户点一下的疑问。认错的可以直接指给它看。
    function Overview({outline,layout,revision,reply,pick,settleLine,listLines,reload,run,cancel}) {
      const [all,showAll] = useState(false), [opened,setPicker] = useState(null), [everyLine,showLines] = useState(false);
      // 草稿变了，先前打开的选择就作废，免得旧的选择盖掉新的结果。
      const picker = opened?.revision===revision ? opened : null;
      const {doubts,cleared = [],kept = [],unsaid = {total:0,lines:[]}} = outline;
      // 预览时查出来的问题，对得上哪一项就写在哪一项下面。
      const items = outline.items.map(x=>({...x,hint:[x.hint,...(layout?.issues || []).filter(n=>n.item===x.item).map(n=>n.text)].filter(Boolean).join("；")}));
      const hinted = items.filter(x=>x.hint && x.status!=="ask").length, shown = all ? doubts : doubts.slice(0,3);
      const wide = {...input,display:"block",width:"100%",textAlign:"left",cursor:"pointer",margin:"4px 0"};
      const status = {
        found:h("span",{style:{...tones.green,background:"none"}},"✓ 已认出"),
        ask:h("span",{style:{...tones.amber,background:"none",fontWeight:600}},"请确认"),
        kept:h("span",{style:muted},"签名栏，原样保留"),
        absent:h("span",{style:muted},"来样里没有"),
        missing:h("span",{style:muted},"没找到")
      };
      // from 为空时，由宿主停在这一项最可能出现的位置。
      function fetchLines(place,item,from,query,chosen) {
        return run(async()=>{
          const data = await listLines(item,from,query);
          // 别的窗口改过这份草稿，先显示最新结果。
          if (data.draftRevision!==revision) return reload();
          setPicker({place,item,query,data,revision,chosen:chosen || data.selected});
        });
      }
      const open = (place,item)=>picker?.place===place && picker.item===item ? setPicker(null) : fetchLines(place,item,null,"");
      function settle(action) {
        setPicker(null);
        return action();
      }
      function pickerBox(place) {
        if (picker?.place!==place) return null;
        const {item,query,data,chosen} = picker, single = data.limit===1, body = item.startsWith("body_");
        const toggleLine = id=>setPicker({...picker,chosen:single ? [id] : chosen.includes(id) ? chosen.filter(x=>x!==id) : chosen.length<data.limit ? [...chosen,id] : chosen});
        const move = from=>fetchLines(place,item,from,query,chosen);
        const end = data.from+data.lines.length;
        return h("div",{role:"group","aria-label":pickTitles[item],style:{...tones.neutral,borderRadius:8,padding:8,margin:"4px 0 8px"}},
          body && h("div",{style:row},[["body_start","从哪里开始"],["body_end","到哪里结束"]].map(([key,text])=>
            h("button",{key,type:"button","aria-pressed":item===key,onClick:()=>item!==key && fetchLines(place,key,null,""),
              style:{...link,padding:"3px 8px",...(item===key ? {...tones.blue,fontWeight:600} : {})}},text))),
          h("strong",null,pickTitles[item]),
          h("div",{style:muted},body ? "点一段。表格里的文字不能选，请选表格旁边的那一段，正文里的旧表格会一起清除。" :
            single ? "点一段。" : "可以选几段，最多 "+data.limit+" 段。"),
          h("div",{style:{...line,margin:"6px 0"}},
            h("input",{style:{...input,flex:1},value:query,"aria-label":"查找段落",placeholder:"输入原文里的几个字",
              onChange:e=>setPicker({...picker,query:e.target.value}),
              onKeyDown:e=>{if (e.key==="Enter" && !e.nativeEvent?.isComposing) return fetchLines(place,item,null,query,chosen);}}),
            button("查找",()=>fetchLines(place,item,null,query,chosen))),
          data.from>0 && h("button",{type:"button",style:link,onClick:()=>move(Math.max(0,data.from-data.size))},"▴ 前面还有 "+data.from+" 段"),
          h("div",{role:single ? "radiogroup" : "group","aria-label":"来样段落",style:{maxHeight:280,overflowY:"auto"}},
            data.lines.map(x=>{
              const on = chosen.includes(x.id);
              return h("button",{key:x.id,type:"button",role:single ? "radio" : "checkbox","aria-checked":on,onClick:()=>toggleLine(x.id),
                style:{...link,display:"block",width:"100%",padding:"4px 6px",borderRadius:6,...(on ? {...tones.blue,fontWeight:600} : {})}},
                (on ? "✓ " : "")+x.text+(x.cell ? "（表格里）" : ""));
            }),
            !data.lines.length && h("div",{style:muted},"没有找到，请换几个字再试。")),
          end<data.total && h("button",{type:"button",style:link,onClick:()=>move(end)},"▾ 后面还有 "+(data.total-end)+" 段"),
          h("div",{style:row},
            button(single ? "就是这一段" : "就是选中的 "+chosen.length+" 段",()=>settle(()=>pick(item,chosen)),!chosen.length,true),
            item!=="body_end" && button(item==="appendix" ? "没有附件" : body ? "来样里没有正文" : "来样里没有",()=>settle(()=>pick(item,[]))),
            button("取消",()=>setPicker(null))));
      }
      // 说不清是什么的几行，一行一行写全，少了什么一眼看得见。还没定的排在前面，三样里必须选一样；已经清掉的只是告诉用户一声，跟着旧正文一起清掉的排在最后。
      function absent() {
        const act = {...link,...tones.blue,background:"none",padding:"3px 4px",flexShrink:0}, waiting = unsaid.lines.filter(x=>x.open), gone = unsaid.lines.filter(x=>!x.open);
        const part = (rows,total,title,told)=>total>0 && h("div",{role:"group","aria-label":title,style:{border,borderRadius:9,padding:"6px 10px",margin:"8px 0",...(rows===waiting ? tones.amber : {})}},
          h("strong",null,title),
          h("div",{style:muted},told),
          (everyLine ? rows : rows.slice(0,6)).map(x=>h("div",{key:x.id,style:{...line,borderTop:border,padding:"4px 0"}},
            h("span",{style:{...muted,width:52,flexShrink:0}},x.old ? "旧正文里" : x.where),
            h("span",{style:{flex:1,minWidth:0,overflowWrap:"anywhere"}},x.text),
            x.keep && h("button",{type:"button","aria-label":"每份都留 "+x.text,style:act,onClick:()=>settle(()=>settleLine({id:x.id,disposition:"KEEP"}))},"每份都留"),
            !x.locked && h("button",{type:"button","aria-label":"每次填写 "+x.text,style:act,onClick:()=>settle(()=>settleLine({id:x.id,disposition:"FIELD",policy:"user_only",required:false}))},"每次填写"),
            x.open && h("button",{type:"button","aria-label":"清除 "+x.text,style:act,onClick:()=>settle(()=>settleLine({id:x.id,disposition:"REMOVE"}))},"清除"))),
          !everyLine && rows.length>6 && h("button",{type:"button",style:{...link,marginTop:4},onClick:()=>showLines(true)},"查看其余 "+(rows.length-6)+" 行"),
          (everyLine || rows.length<=6) && total>rows.length && h("div",{style:muted},"后面还有 "+(total-rows.length)+" 行没有列出，请在「逐段查看和修改」里翻页看。"));
        return h("div",null,
          part(waiting,unsaid.open || 0,"这 "+unsaid.open+" 行还没定，不处理就不能保存","每一行都要选一样：每份都一样的点「每份都留」，每次要换的点「每次填写」，用不上的点「清除」。"),
          part([...gone.filter(x=>!x.old),...gone.filter(x=>x.old)],unsaid.total-(unsaid.open || 0),"这 "+(unsaid.total-(unsaid.open || 0))+" 行已经清掉，不会出现在新公文里","用不上的不用点。要留的，每份都一样的点「每份都留」，每次要换的点「每次填写」。"));
      }
      const question = d=>h("div",{key:d.id,style:{marginTop:10}},
        d.question && h("div",{style:{fontWeight:600}},d.question),
        h("div",{style:d.question ? muted : undefined},d.reason),
        d.question ? h("div",{role:"group","aria-label":d.question,style:{marginTop:4}},
          d.now && h("button",{type:"button",style:wide,onClick:()=>settle(()=>reply(d.id,null))},"现在的识别没错："+d.now),
          d.options.map((text,i)=>h("button",{key:i,type:"button",style:wide,onClick:()=>settle(()=>reply(d.id,i))},"应该是："+text)),
          h("button",{type:"button",style:wide,"aria-expanded":picker?.place===d.id,onClick:()=>open(d.id,d.item)},"都不对，我来指"),
          pickerBox(d.id)) :
        h("div",{style:{...row,margin:"5px 0 0"}},
          d.options.map((text,i)=>h("span",{key:i},button(text,()=>settle(()=>reply(d.id,i))))),
          button(d.item==="kind" ? "保持现在的识别" : "我要逐段选择",()=>settle(()=>reply(d.id,null))),
          d.item==="kind" && cancel));
      return h("div",null,
        h("div",{role:"group","aria-label":"识别结果",style:{border,borderRadius:9,padding:"3px 10px",margin:"8px 0"}},
          items.map((x,i)=>{
            const place = "row:"+x.item, item = x.item==="body" ? x.at || "body_start" : x.item;
            return h("div",{key:x.item,style:i ? {borderTop:border} : undefined},
              h("div",{style:{...line,padding:"5px 0"}},
                h("span",{style:{...muted,width:30,flexShrink:0}},x.label),
                h("span",{title:x.text,style:{flex:1,minWidth:0,whiteSpace:"pre-line",overflowWrap:"anywhere"}},x.text || "—"),
                h("span",{style:{fontSize:12,flexShrink:0}},x.hint && x.status!=="ask" ? h("span",{style:{...tones.amber,background:"none"}},"建议看一眼") : status[x.status]),
                h("button",{type:"button","aria-label":"修改"+x.label,"aria-expanded":picker?.place===place,style:{...link,...tones.blue,background:"none",padding:"3px 4px",flexShrink:0},
                  onClick:()=>picker?.place===place ? setPicker(null) : open(place,item)},picker?.place===place ? "收起" : "改")),
              x.note && h("div",{style:{...muted,padding:"0 0 6px 38px"}},x.note),
              x.hint && h("div",{style:{...muted,padding:"0 0 6px 38px"}},x.hint),
              pickerBox(place));
          })),
        kept.slice(0,2).map(x=>h("div",{key:x.id,style:{...muted,overflowWrap:"anywhere"}},x.text)),
        cleared.map(x=>h("div",{key:x.id,style:{...line,...muted}},h("span",{style:{flex:1,minWidth:0}},x.text),
          h("button",{type:"button",style:{...link,...tones.blue,background:"none",padding:"3px 4px",flexShrink:0},
            onClick:()=>settle(()=>reply(x.id,x.itemised ? 0 : null))},x.itemised ? "改回一起清除" : "改为逐段处理"))),
        unsaid.total>0 && absent(),
        h("div",{style:muted},"请对照来样看一眼这六项。认错了点「改」，指给它看是哪一段，其余内容会跟着重新识别。"+
          (hinted ? "标着「建议看一眼」的 "+hinted+" 项不影响保存。" : "")),
        doubts.length>0 && h("div",{role:"group","aria-label":"需要确认的地方",style:{...tones.amber,borderRadius:9,padding:"8px 10px",margin:"8px 0"}},
          h("strong",null,"有 "+doubts.length+" 处需要您确认"),
          shown.map(question),
          doubts.length>shown.length && h("button",{type:"button",style:{...link,marginTop:6,fontWeight:550},onClick:()=>showAll(true)},
            "查看其余 "+(doubts.length-shown.length)+" 处")));
    }
    function ReviewGroups({view,changes,edit}) {
      const [expanded,expand] = useState({}), [showFlow,setFlow] = useState(false);
      const [showAll,setAll] = useState(false), [showFixed,setFixed] = useState(false), [showPages,setPages] = useState(false), [showBlanks,setBlanks] = useState(false);
      const {blocks,infoFor} = view;
      // 上面的提问已经包含的段落不再逐段列出。
      const reviews = blocks.filter(b=>b.disposition==="REVIEW" && !b.asked);
      const pending = reviews.filter(b=>!b.readOnly);
      // 大段文字、附件和表格栏目名不随其他段落一起清除，避免误删。
      const minor = pending.filter(b=>b.clearable!==false), major = pending.length-minor.length;
      const flows = blocks.filter(b=>b.disposition==="FLOW");
      const fixed = blocks.filter(b=>["KEEP","REMOVE"].includes(b.disposition));
      const pages = fixed.filter(b=>b.role==="page" && b.disposition==="KEEP" && !b.slots?.length && !changes.blocks?.[b.id]);
      const merged = pages.length>1;
      function clearPending() {
        const updates = {...changes.blocks};
        for (const {id} of minor) updates[id] = {id,disposition:"REMOVE"};
        edit({blocks:updates});
      }
      function changeBlock(b,patch,key,fieldPatch) {
        const updates = {...changes.blocks,[b.id]:{id:b.id,...changes.blocks?.[b.id],...patch}};
        // 退回待确认只撤销本地改动，宿主不接受 REVIEW 补丁。
        if (b.wasPending && patch.disposition==="REVIEW") delete updates[b.id];
        // 仅提交本页段落，其他页的同键字段由宿主同步。刚恢复的段落先单独提交，等宿主重新分组后再一起改。
        if (key && fieldPatch && !b.revived) for (const other of blocks) {
          const id = other.id;
          if (id===b.id || other.revived || other.disposition!=="FIELD" || !other.slots?.some(s=>s.key===key)) continue;
          const slots = other.slots.map(s=>s.key===key ? {...s,...fieldPatch,...(other.cell ? {kind:"cell"} : {})} : s);
          updates[id] = {id,...updates[id],slots};
        }
        edit({blocks:updates});
      }
      const block = b=>h(Block,{key:b.id,block:b,infoFor,expanded,expand,
        change:(patch,key,fieldPatch)=>changeBlock(b,patch,key,fieldPatch)});
      return h("div",null,
        view.review>0 && h("div",{style:{...tones.amber,padding:8,borderRadius:8,marginTop:8}},
          h("div",{style:{...row,margin:0,justifyContent:"space-between"}},
            h("strong",null,"待确认段落（"+view.review+" 项）"),
            minor.length>0 && h("button",{type:"button",onClick:clearPending,
              style:{...link,border,padding:"3px 8px",fontSize:12,marginLeft:"auto"}},
              major>0?"清除其中 "+minor.length+" 段零散文字":pending.length===view.review?"全部设为清除历史":"本页待确认全部清除")),
          major>0 && h("div",{style:muted},"其中 "+major+" 段是大段文字、附件或表格栏目名，不会随零散文字一起清除。"),
          reviews.map(block),reviews.length<view.review && h("div",{style:muted},"其他页还有待确认段落，请翻页核对。")),
        h("div",{style:group},disclosure("逐段查看和修改",showAll,setAll)),
        showAll && h("div",{style:group},h("strong",null,"需要填写 / 生成的区域"),
          blocks.filter(b=>b.disposition==="FIELD").map(block),
          view.flow>0 && h("div",{style:{borderTop:border,paddingTop:4}},
            h("div",{style:line},badge("正"),disclosure("正文内容 · "+view.flow+" 段样式原型 · AI 撰写",showFlow,setFlow)),
            showFlow && flows.map(block),
            showFlow && flows.length<view.flow && h("div",{style:muted},"其他正文段落可翻页查看。"))),
        showAll && (view.fixed>0 || view.blank>0 || fixed.length>0) && h("div",{style:group},
          disclosure("已自动锁定 "+view.fixed+" 项固定版式（红头、页码等）",showFixed,setFixed),
          showFixed && h("div",null,
            merged && disclosure("页脚页码（已合并 "+pages.length+" 处）",showPages,setPages),
            merged && showPages && pages.map(block),
            fixed.filter(b=>!(merged && pages.includes(b)) && (showBlanks || !isBlankSpacer(b))).map(block),
            view.blank>0 && toggle("显示排版空行（"+view.blank+" 个）",showBlanks,setBlanks))));
    }
    // 自动检查的结论。旧记录没有这一项时不显示，没查成的也要说清，不能当成没问题。
    function LayoutNote({layout,done}) {
      // 旧记录里的 none 是当时没有可比的线和页码。
      if (!layout || layout.status==="none") return null;
      const {status,issues = [],unfinished,ends} = layout, checked = done ? "已自动检查版式" : "已试写几份和来样比对", partly = ends ? "这份比较长，只看了头两页和末两页，中间没查" : "", missed = "这次没能自动检查版式，请自己看一眼红线、版记和页码";
      if (status==="review" || status==="stop") return h("div",{role:"alert",style:{...tones.amber,padding:8,borderRadius:8,margin:"6px 0"}},
        h("strong",null,status==="stop" ? "这份模板还不能保存" : done ? "成品里有几处建议看一眼" : "建议看一眼，不影响保存"),
        issues.map((x,i)=>h("div",{key:i},"· "+(x.text ?? x))),(unfinished || ends) && h("div",null,unfinished ? missed : partly));
      return h("div",{style:muted},status==="unchecked" ? missed : "✓ "+checked+"，没有发现问题"+(partly && "。"+partly));
    }
    function NoteList({notes}) {
      return notes?.length ? h("div",{role:"alert",style:{...tones.amber,padding:8,borderRadius:8,margin:"6px 0"}},
        h("strong",null,"内容待核对"),notes.map((text,i)=>h("div",{key:i},"· "+text))) : null;
    }
    function PreviewBar({preview,current,generate,view,open,disabled}) {
      return h("div",{style:{...group,...tones.neutral,padding:8,borderRadius:9,borderTop:0}},
        h("div",{style:line},[["annotated","标注模式"],["clean","成稿效果"]].map(([mode,label])=>{
          const selected = current && preview.mode===mode;
          return h("button",{key:mode,type:"button","aria-pressed":selected,disabled,onClick:()=>generate(mode),
            style:{...link,flex:1,textAlign:"center",padding:5,...(selected?{...tones.blue,fontWeight:600}:{})}},label);
        })),
        current ? h("div",null,
          h(LayoutNote,{layout:preview.layout}),
          h("div",{style:muted},"✓ 预览已生成（侧栏使用通用字体防乱码，母版与成品保留原字体）"),
          h("div",{style:{...row,justifyContent:"center"}},button("右侧查看",view),button("Word/WPS 打开",open)),
          h("div",{style:{...muted,...truncate,userSelect:"text"},title:preview.previewPath},preview.previewPath)) :
          h("div",{style:muted},"内容已修改，选择模式可重新预览。"));
    }
    function Review({connection,item,sessionId,openFile,sidebarRight}) {
      const {draftId} = item;
      const viewer = {openFile,sidebarRight,sessionId};
      const [d,setDraft] = useState(null), [page,setPage] = useState(unsent.get(draftId)?.page || 1), [preview,setPreview] = useState(null);
      const [stale,setStale] = useState(false), [merged,setMerged] = useState({clash:[],lost:[]});
      const [changes,setChanges] = useState({}), [done,setDone] = useState(null), [details,setDetails] = useState(false);
      const {run,busy,notice} = useAction();
      const dirty = Object.keys(changes).length>0;
      function store(changes,base,page,lost = merged.lost) {
        if (Object.keys(changes).length || lost.length) unsent.set(draftId,{changes,base,page,lost});
        else unsent.delete(draftId);
      }
      function keep(next,...rest) {
        setChanges(next);
        store(next,...rest);
      }
      // quick 表示不必先联网取最新的模板列表，点「刷新」时才取。
      async function load(target,quick = true) {
        const data = await rpcCall(connection,"getImportDraft",{draftId,page:target,pageSize:PAGE_SIZE,quick});
        if (data.status==="SAVED") return setDone(data);
        const mine = unsent.get(draftId), result = mergeDraft(mine?.base || data,data,mine?.changes || {},mine?.lost || []);
        if (data.overwriteTemplateId || ["summary","overwriteTemplateId"].some(key=>key in result.changes)) setDetails(true);
        setDraft(data);
        setPage(target);
        keep(result.changes,data,target,result.lost);
        setMerged(result);
        setStale(false);
      }
      useEffect(()=>{run(()=>load(page));},[draftId]);
      // 刚发现上次其实已经存好时，宿主会选好升级对象。先换成最新的核对卡，再把这件事说清楚。
      function act(action,slow) {
        return run(async()=>{
          try { await action(); }
          catch(e) {
            if (e.code==="SAVED_EARLIER") await load(page).catch(()=>{});
            throw e;
          }
        },slow);
      }
      function edit(patch) {
        if (stale) return;
        const next = {...changes,...patch};
        if (next.blocks && !Object.keys(next.blocks).length) delete next.blocks;
        keep(next,d,page);
      }
      function discard() {
        keep({},d,page,[]);
        setMerged({clash:[],lost:[]});
      }
      async function persist() {
        if (!dirty) return d.draftRevision;
        const patch = {...changes};
        for (const key of ["blocks","images"]) if (patch[key]) patch[key] = Object.values(patch[key]);
        const {draftRevision} = await rpcCall(connection,"updateImportDraft",{draftId,expectedRevision:d.draftRevision,patch});
        // 已经交上去了，只剩对不上字段的还留着。界面照旧显示到重新加载为止。
        store({},d,page);
        setStale(true);
        setPreview(null);
        setDraft(prev=>({...prev,draftRevision}));
        return draftRevision;
      }
      function generate(mode) {
        return act(async()=>{
          const expectedRevision = await persist();
          try {
            const p = await rpcCall(connection,"previewImportDraft",{draftId,expectedRevision,mode});
            setPreview(p);
            await showDocument(p.previewPath,viewer);
          } finally {
            // 保存成功后即使预览失败，也要同步规范化后的字段、编号和修订号。
            if (dirty) await load(page);
          }
        },MEASURING);
      }
      function send(patch) {
        return act(async()=>{
          const expectedRevision = await persist();
          setPreview(null);
          try { await rpcCall(connection,"updateImportDraft",{draftId,expectedRevision,patch}); }
          finally { await load(page); }
        });
      }
      const reply = (id,choice)=>send({answer:{id,choice}}), pick = (item,ids)=>send({pick:{item,ids}}), settleLine = block=>send({blocks:[block]});
      const listLines = (item,from,query)=>rpcCall(connection,"listPickLines",{draftId,item,from,query});
      function changePage(target) {
        return act(async()=>{await persist();await load(target);});
      }
      const cancel = button("取消导入",()=>run(async()=>{
        setDone(await rpcCall(connection,"cancelImportDraft",{draftId}));
        unsent.delete(draftId);
      }),busy);
      if (done) return h(Result,{item:done,connection,...viewer});
      if (!d) return h("section",{style},h("strong",null,"模板识别核对卡"),notice,
        h("div",{style:row},button("重新加载",()=>run(()=>load(page)),busy),cancel));
      const current = {...d,...changes}, view = reviewView(d,changes,stale);
      const doubts = d.outline?.doubts.length || 0, waiting = view.review+doubts;
      const overLimit = view.byKey.size>12;
      // 选好的升级对象已经被删掉的，重新选过才能预览和保存。
      const gone = !!current.overwriteTemplateId && !d.templates.some(t=>t.id===current.overwriteTemplateId);
      const ready = !stale && !!preview && !dirty && preview.draftRevision===d.draftRevision;
      function confirm() {
        return act(async()=>{
          setDone(await rpcCall(connection,"confirmImportDraft",{
            draftId,expectedRevision:preview.draftRevision,expectedCleanHash:preview.cleanHash,sessionId}));
          await notifyLibraries();
        });
      }
      return h("section",{style},
        h("fieldset",{disabled:busy,style:fieldset},
          h("div",{style:line},h("strong",{style:{flex:1,fontSize:14}},"模板识别核对卡"),
            waiting ? pill("待确认 "+waiting+" 项","amber") : pill("已自动识别","green"),
            (dirty || merged.lost.length>0) && !stale && button("放弃修改",discard,busy),
            button("刷新",()=>run(()=>{setPreview(null);return load(page,false);}),busy)),
          stale && !busy && h("p",{role:"alert",style:tones.amber},"修改已保存，但核对卡未同步。请点击「刷新」后重新预览。"),
          d.notice && h("div",{role:"alert",style:{...tones.amber,padding:8,borderRadius:8}},d.notice),
          clashNote(merged.clash),
          merged.lost.length>0 && h("p",{role:"alert",style:tones.amber},"「"+merged.lost.flatMap(({old})=>old.slots.map(s=>s.label+" · #"+old.id.slice(1))).join("」「")+"」的修改对不上重新识别后的字段，没有放进去，先替您留着。请核对后重新修改；不需要的话，请点「放弃修改」。"),
          gone && h("p",{role:"alert",style:tones.amber},"您选的那份模板已经不在了，请重新选择保存方式。选好以后才能预览和保存。"),
          h("fieldset",{disabled:stale,style:fieldset},
          d.outline && h(Overview,{outline:d.outline,layout:ready ? preview.layout : null,revision:d.draftRevision,reply,pick,settleLine,listLines,reload:()=>load(page),run,cancel}),
          h("div",{style:{display:"grid",gap:8,gridTemplateColumns:"minmax(0,1fr) 28%"}},
            field("模板名称",current.name,name=>edit({name})),field("文种",current.docType,docType=>edit({docType}))),
          (d.metaNotes || []).map(text=>h("div",{key:text,style:{...tones.amber,background:"none",fontSize:12}},text)),
          disclosure("模板详情与保存方式",details,setDetails),
          details && h("div",null,field("摘要",current.summary,summary=>edit({summary})),
            h("label",{style:{display:"grid",gap:3,fontSize:12}},"保存方式",
              h("select",{style:input,value:current.overwriteTemplateId || "",onChange:e=>edit({
                overwriteTemplateId:e.target.value || null,expectedVersion:d.templates.find(t=>t.id===e.target.value)?.currentVersion ?? null})},
                gone && h("option",{value:current.overwriteTemplateId,disabled:true},"请重新选择"),
                h("option",{value:""},"新建个人模板"),
                d.templates.map(t=>h("option",{key:t.id,value:t.id},"升级 "+t.name+" · v"+t.currentVersion))))),
          h("div",{style:row},pill("字段 "+view.byKey.size+"/12"),pill("AI 撰写 "+view.model,"blue"),pill("人工填写 "+view.manual,"amber"),
            pill("正文区 "+view.flow+" 段","blue"),pill("固定保留 "+view.keep)),
          overLimit && h("div",{role:"alert",style:{color:"color-mix(in srgb, #e44736 80%, currentColor)",background:"#e4473614",padding:7,borderRadius:7}},
            "可填字段最多 12 项（当前 "+view.byKey.size+" 项），请将多余项改为固定保留或清除"),
          d.images.length>0 && !d.images.some(img=>changes.images?.[img.id]?.keep ?? img.keep) &&
            h("div",{style:muted},"检测到 "+d.images.length+" 张图片（默认剥离），"+(d.images.some(img=>img.note) ? "其中有版头的横线，" : "")+"若含红头/徽标请在下方勾选保留"),
          d.warnings.length>0 && h("div",{style:{...tones.amber,fontSize:12,padding:7,borderRadius:7,marginBottom:5}},
            d.warnings.map(w=>h("div",{key:w},w))),
          h("div",{style:muted},"仅上传干净母版，历史正文与未勾选图片将自动剥离"),
          h(ReviewGroups,{view,changes,edit}),
          d.total>PAGE_SIZE && h("div",{style:row},button("上一页",()=>changePage(page-1),page===1),
            page+" / "+Math.ceil(d.total/PAGE_SIZE),button("下一页",()=>changePage(page+1),page*PAGE_SIZE>=d.total),
            h("span",{style:muted},"翻页自动保存")),
          d.images.length>0 && h("div",{style:group},h("strong",null,"固定图片 · 请勿勾选公章或签名"),
            d.images.map(img=>h("div",{key:img.id,style:line},
              (img.thumbnail || img.thumbnailId) && h("img",{src:img.thumbnail || d.images.find(other=>other.id===img.thumbnailId)?.thumbnail,
                alt:img.id,style:{width:62,height:46,objectFit:"contain"}}),
              toggle("保留 "+({header:"版头",body:"正文",footer:"页脚"})[img.placement]+" · "+(img.blockId || img.id)+" · "+img.format,
                changes.images?.[img.id]?.keep ?? img.keep,keep=>edit({images:{...changes.images,[img.id]:{id:img.id,keep}}}),!img.supported),
              img.note && h("span",{style:{...tones.amber,background:"none",fontSize:12}},img.note)))),
          !stale && preview && h(PreviewBar,{preview,current:ready,generate,disabled:overLimit || gone || busy,
            view:()=>run(()=>showDocument(preview.previewPath,viewer)),
            open:()=>run(()=>rpcCall(connection,"openDocument",{kind:"preview",targetId:draftId,revision:preview.draftRevision ?? null,sessionId}))})),
          notice,
          h("div",{style:{...line,...group,justifyContent:"space-between"}},cancel,
            ready ? button(doubts?"请先确认上面 "+doubts+" 处":preview.layout?.status==="stop"?"改好上面的问题才能保存":current.overwriteTemplateId?"确认发布新版本":"确认并保存模板",confirm,busy || gone || doubts>0 || preview.layout?.status==="stop",true) :
              button("预览模板效果",()=>generate(preview?.mode || "annotated"),busy || stale || overLimit || gone,true))));
    }
    function Supplement({connection,item,sessionId,openFile,sidebarRight,onBack,onGenerated}) {
      const {jobId} = item, folder = unsent.get(jobId)?.outputDir || "";
      const [job,setJob] = useState(null), [userFields,setFields] = useState({}), [outputDir,setDir] = useState(folder);
      const [done,setDone] = useState(null), [clash,setClash] = useState([]);
      const [showOptional,setOptional] = useState(false);
      const [showFilled,setFilled] = useState(false), [showDir,setShowDir] = useState(!!folder);
      const {run,busy,notice} = useAction(), mine = useRef(null);
      const stored = (data,key)=>key==="bodyMarkdown" ? data.bodyMarkdown : data.fields[key];
      const pending = ()=>unsent.get(jobId)?.fields || {};
      function show() {
        setFields(pending());
        setDir(unsent.get(jobId)?.outputDir || "");
      }
      useEffect(()=>{
        const cards = twins.get(jobId) || new Set();
        // 别的卡交上去以后，这张卡显示的任务内容和修订号也要跟着换。
        show.reload = ()=>run(load);
        mine.current = show;
        twins.set(jobId,cards.add(show));
        return ()=>{cards.delete(show);};
      },[jobId]);
      function keep(fields,outputDir,base) {
        if (Object.keys(fields).length || outputDir) unsent.set(jobId,{fields,outputDir,base});
        else unsent.delete(jobId);
        for (const card of new Set([show,...twins.get(jobId) || []])) card();
      }
      async function load() {
        const data = await rpcCall(connection,"getWritingJob",{jobId});
        // 手里填过的留着，已经和任务里一样的不用再交。
        const mine = unsent.get(jobId), base = mine?.base, changed = key=>(stored(base,key) ?? "")!==(stored(data,key) ?? "");
        const fields = Object.fromEntries(Object.entries(mine?.fields || {}).filter(([key,text])=>text!==(stored(data,key) ?? "")));
        const touched = Object.keys(fields).some(key=>!data.missing.some(s=>s.key===key));
        setJob(data);
        // 落款、日期待本人确认时直接展开，不藏在折叠项里。改过还没交的也一样。
        setOptional(touched || !data.missing.length || !!data.unconfirmed?.length);
        setFilled(touched || !data.missing.length);
        setClash(Object.keys(fields).filter(changed).map(key=>key==="bodyMarkdown" ? "正文" : data.slots.find(s=>s.key===key)?.label || key));
        keep(fields,mine?.outputDir || "",data);
      }
      useEffect(()=>{run(load);},[jobId,item.jobRevision]);
      if (done) return h(Result,{item:done,connection,sessionId,openFile,sidebarRight});
      const missing = new Set(job?.missing.map(s=>s.key));
      const noBody = missing.has("bodyMarkdown");
      const slots = [...(job?.slots || [])];
      if (job?.hasBody || noBody) slots.push({key:"bodyMarkdown",label:"正文",kind:"multi",required:true});
      const value = key=>userFields[key] ?? (key==="bodyMarkdown" ? job.bodyMarkdown : job.fields[key]);
      const incomplete = slots.some(s=>s.required && !value(s.key)?.trim());
      // 分组只看加载时的草稿，避免输入过程中字段跳组。
      const optionalManual = slots.filter(s=>!missing.has(s.key) && s.policy==="user_only" && !job.fields[s.key]?.trim());
      const filled = slots.filter(s=>!missing.has(s.key) && !optionalManual.includes(s));
      const previewLabels = optionalManual.slice(0,2).map(s=>s.label).join("、") +
        (optionalManual.length>2 ? "等 "+optionalManual.length+" 项" : "");
      function editor(s) {
        const label = s.label+(s.required?" *":"")+(s.policy==="user_only"?" · 仅人工填写":"");
        return h("div",{key:s.key},field(label,value(s.key),v=>keep({...pending(),[s.key]:v},outputDir,job),s.kind!=="single"));
      }
      async function submit() {
        const result = await rpcCall(connection,"submitSupplementAndRender",{jobId,expectedRevision:job.jobRevision,userFields,outputDir,sessionId});
        // 交上去的已经收下。等结果的工夫又在别的卡上填的留着。
        const later = Object.fromEntries(Object.entries(pending()).filter(([key,text])=>text!==userFields[key])), dir = unsent.get(jobId)?.outputDir || "";
        const others = [...twins.get(jobId) || []].filter(card=>card!==mine.current);
        if (result.status!=="GENERATED") {
          // 只有保存目录还要留着。
          keep(later,dir,job);
          for (const card of others) card.reload();
          return load();
        }
        keep(later,dir===outputDir ? "" : dir,job);
        for (const card of others) card.reload();
        (onGenerated || setDone)(result);
      }
      return h("section",{style},
        h("div",{style:row},h("strong",{style:{flex:1,fontSize:14}},"写作补充核对卡"),
          onBack && button("返回结果",onBack,busy),
          (Object.keys(userFields).length>0 || !!outputDir) && button("放弃修改",()=>{keep({},"");setClash([]);},busy),
          button("刷新核对卡",()=>run(load),busy)),
        notice,clashNote(clash),job && h("fieldset",{style:fieldset,disabled:busy},
          h("div",{style:row},job.templateName,pill("v"+job.version+" · 修订 "+job.jobRevision)),
          h("div",{style:muted},"草稿已保留。您手动填写的字段仅限本人修改。"),
          missing.size>0 && h("div",{style:{borderLeft:"3px solid #dd911680",paddingLeft:8,marginTop:8}},
            h("div",{style:line},h("strong",null,"待补填项"),pill("待补填 "+missing.size,"amber")),
            noBody && h("div",{style:muted},"正文尚缺。可在下方手填，或让助手补写正文。"),
            slots.filter(s=>missing.has(s.key)).map(editor)),
          optionalManual.length>0 && h("div",{style:group},disclosure("更多选填人工项（"+previewLabels+"）",showOptional,setOptional),
            job.unconfirmed?.length>0 && h("div",{style:{...tones.amber,padding:7,borderRadius:7}},
              "请核对"+slots.filter(s=>job.unconfirmed.includes(s.key)).map(s=>s.label).join("、")+"，确实不需要时可以留空。"),
            showOptional && h("div",{style:muted},"留空则不在成品中显示，填写后仅限本人修改。"),
            showOptional && optionalManual.map(editor)),
          filled.length>0 && h("div",{style:group},disclosure("已填写内容（可微调）",showFilled,setFilled),
            showFilled && filled.map(editor)),
          h("div",{style:group},disclosure("自定义保存目录（可选）",showDir,setShowDir),
            showDir && field("输出目录（可选绝对路径）",outputDir,dir=>keep(pending(),dir,job))),
          h("div",{style:{...group,textAlign:"right"}},button("确认补充并生成",()=>run(submit,MEASURING),busy || incomplete,true))));
    }
    function Result({item,connection,sessionId,openFile,sidebarRight}) {
      const {run,busy,notice} = useAction();
      const [editing,setEditing] = useState(false), [generated,setGenerated] = useState(null), [original,setOriginal] = useState(false);
      // 右侧看的是去掉专用字体的副本。做不出副本时退回原文件，缺字体的电脑上汉字可能是空白，要说明。
      async function show() {
        const copy = await rpcCall(connection,"previewOutput",{outputPath:item.outputPath}).catch(()=>null);
        await showDocument(copy?.previewPath || item.outputPath,{openFile,sidebarRight,sessionId});
        setOriginal(!copy?.previewPath);
      }
      if (generated && generated.jobRevision > (item.jobRevision ?? 0)) item = generated;
      const editable = item.status==="GENERATED" && item.jobId && sessionId;
      if (editable && editing) return h(Supplement,{connection,item,sessionId,openFile,sidebarRight,
        onBack:()=>setEditing(false),onGenerated:result=>{setGenerated(result);setEditing(false);}});
      if (item.status==="CANCELLED") return h("section",{style},pill("导入已取消"),item.note && h("div",{style:muted},item.note));
      if (item.status==="SAVED") return h("section",{style},
        h("div",{style:line},pill("已保存","green"),h("strong",null,item.name+" · v"+item.version)),
        Object.keys(unsent.get(item.draftId)?.changes || {}).length>0 && h("div",{style:muted},"刚才还没提交的修改没有存进去。需要的话，请重新导入，并选择升级这份模板。"));
      return h("section",{style},
        h("div",{style:line},item.audit?.layout?.status==="review" || item.audit?.notes?.length ? pill("已生成 · 待核对","amber") : pill("已生成","green"),h("strong",null,"成品交付结果卡"+(item.version?" · v"+item.version:""))),
        h("p",{style:muted},item.audit?.layout?.status==="review" ? "请对照下面的提醒，在 Word 或 WPS 中核对。" : "结构和必填项检查通过，请在 Word 或 WPS 中核对分页。"),
        h(NoteList,{notes:item.audit?.notes}),h(LayoutNote,{layout:item.audit?.layout,done:true}),notice,
        h("div",{style:row},
          item.outputPath && button("在右侧 Word 预览",()=>run(show),busy,true),
          item.outputPath && item.jobId && sessionId && button("用本机 Word/WPS 打开",()=>run(()=>rpcCall(connection,"openDocument",{
            kind:"output",targetId:item.jobId,revision:item.jobRevision ?? null,sessionId})),busy),
          editable && button("修改 / 补充字段",()=>setEditing(true),busy)),
        item.outputPath && (original ? h("p",{style:{...muted,...tones.amber,padding:"6px 8px",borderRadius:8}},"未能换成通用字体，右侧可能看不到汉字，请改用本机 Word/WPS 打开。") :
          h("p",{style:muted},"右侧预览使用通用字体，成品文件保留原字体。")),
        h("code",{style:{...muted,userSelect:"text"}},item.outputPath));
    }
    function payload(data) {
      if (typeof data==="string") {
        if (!data.includes("gongwen-")) return;
        try { return payload(JSON.parse(data)); } catch { return; }
      }
      if (!data || typeof data!=="object" || data.isError || data.error) return;
      if (["gongwen-template-review","gongwen-draft-supplement","gongwen-generated-result"].includes(data.kind)) return data;
      for (const v of Array.isArray(data) ? data : [data.message,data.value,data.result,data.structuredContent,data.content,data.text]) {
        const found = payload(v);
        if (found) return found;
      }
    }
    const completion = "plugin:gongwen-template/completion";
    function update(state,event) {
      const {data,surfaceOp} = event;
      const events = surfaceOp?.op==="replace" ? state.events.filter(e=>e.seq<surfaceOp.startSeq || e.seq>surfaceOp.endSeq) : [...state.events,event];
      const calls = new Set(), cards = new Map();
      for (const e of events) {
        const d = e.data, id = d.message?.source?.callId || d.message?.toolCallId || d.callId;
        if (e.type==="tool/call" && ["gwt_import","gwt_render"].includes(d.name)) calls.add(id);
        const card = e.type===completion ? d : e.type==="tool/result" && calls.has(id) && e.surfaceOp==="append" ? payload(d) : null;
        const key = card && (card.draftId || card.jobId || (card.kind==="gongwen-generated-result" && card.outputPath));
        if (key) cards.set(key,card);
      }
      return {events,turn:data.turn,value:[...cards.values()]};
    }
    const eventDefinition = {
      kind:KEY,
      match(e) {
        if (e.data?.turn==null || (!["tool/call","tool/result",completion].includes(e.type) && e.surfaceOp?.op!=="replace")) return null;
        return {role:"start",id:String(e.data.turn)};
      },
      start(_,m) { return update({events:[]},m.event); },
      update(c,m) { return update(c.state,m.event); },
      buildLocationData({state},scope) { return scope==="turn"?{kind:"turn",turn:state.turn,key:KEY,value:state.value}:null; }
    };
    function TurnTail({turn,connection,sessionId,session,openFile,sidebarRight}) {
      const cards = turn?.data?.get(KEY) || [];
      return cards.map(item=>h(item.kind==="gongwen-template-review"?Review:item.kind==="gongwen-draft-supplement"?Supplement:Result,
        {key:item.draftId || item.jobId || item.outputPath,connection,item,openFile,sidebarRight,sessionId:sessionId ?? session?.id ?? turn?.sessionId}));
    }
    function Badge({connection}) {
      const [status,setStatus] = useState(null);
      useEffect(()=>{
        let live = true;
        async function reload() {
          const value = await rpcCall(connection,"getStatus",{}).catch(()=>({connected:false}));
          if (live) setStatus(value);
        }
        reload();
        libraryListeners.add(reload);
        return ()=>{live=false;libraryListeners.delete(reload);};
      },[connection]);
      if (!status) return null;
      return h("span",{className:"gwt"},h("style",null,UI_CSS),
        h("span",{className:"gwt-tag "+(status.connected?"gwt-tag-ok gwt-tag-dot":"gwt-tag-neutral")},
          status.connected?"个人模板 · "+status.items.length:"模板库未连接"));
    }
    function Actions({connection,ctx,sidebarRight}) {
      const [show,setShow] = useState(false);
      const {launch,starting,hint} = useLaunch(ctx);
      const close = ()=>setShow(false);
      return h("div",{className:"gwt gwt-actions"},h("style",null,UI_CSS),
        control("管理模板",()=>setShow(true),{"aria-haspopup":"dialog"}),
        control("试用",()=>launch("列出我的个人公文模板，并帮我按模板起草一份公文"),{variant:"gwt-primary",disabled:starting}),
        hint,show && h(Modal,{label:"管理模板",onDismiss:close},
          h(Library,{connection,ctx,sidebarRight,compact:true,onDismiss:close})));
    }
    function ownsSubject(s) { return s?.kind==="bundle" && s.pkg?.name===PACKAGE_NAME; }
    function PromptCard({prompt,launch,starting}) {
      const frame = useRef(null);
      useEffect(()=>()=>{if(frame.current!=null) cancelAnimationFrame(frame.current);},[]);
      let paper = "";
      try { paper = require.asset?.("plugins/" + PACKAGE_NAME + "/assets/paper.svg") || ""; } catch {}
      function glow(e) {
        if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches || frame.current!=null) return;
        const node = e.currentTarget, {clientX,clientY} = e;
        frame.current = requestAnimationFrame(()=>{
          frame.current = null;
          const bounds = node.getBoundingClientRect();
          node.style.setProperty("--gwt-x",clientX-bounds.left+"px");
          node.style.setProperty("--gwt-y",clientY-bounds.top+"px");
        });
      }
      return h("button",{type:"button",className:"gwt-card",onPointerMove:glow,onClick:()=>launch(prompt),disabled:starting,
        style:paper?{"--gwt-paper":'url("'+paper+'")'}:{}},prompt,icon("arrow"));
    }
    function Examples({ctx}) {
      const {launch,starting,hint} = useLaunch(ctx);
      return h("section",{className:"gwt-examples"},h("h2",{className:"gwt-heading"},"试试这样问"),
        h("div",{className:"gwt-cards"},["列出我的个人公文模板","用我的通知模板起草一份会议通知"].map(prompt=>
          h(PromptCard,{key:prompt,prompt,launch,starting}))),hint);
    }
    exports.inject = ["slots","connection","uiConversation","sidebarRight"];
    exports.eventDefinition = eventDefinition;
    exports.apply = function (ctx) {
      const slots = ctx.get("slots"), connection = ctx.get("connection"), sidebarRight = ctx.get("sidebarRight");
      if (!slots) return;
      const register = (name,meta,component) => slots.inject(name,()=>slots.register({name,...meta},component));
      register("settings.section",{id:"gongwen-template-settings",order:35,label:"公文模板库"},()=>{
        return h("div",{className:"gwt gwt-settings"},h("style",null,UI_CSS),h(Library,{connection,ctx,sidebarRight}));
      });
      for (const [slot,Component] of [["actions",Actions],["badge",Badge]]) {
        register("plugins.detail."+slot,{id:"gongwen-template-"+slot},props=>ownsSubject(props?.subject)?h(Component,{connection,ctx,sidebarRight}):null);
      }
      register("plugins.bundle.config",{key:PACKAGE_NAME},props=>props?.view==="page"?
        h("div",{className:"gwt gwt-page"},h("style",null,UI_CSS),h(Library,{connection,ctx,sidebarRight}),h(Examples,{ctx})):null);
      const attach = c => {
        c.get("uiConversation").events.register(eventDefinition);
        register("conversation.chat.turnTail",{id:"gongwen-template-cards",order:28,inject:sessionId=>({sessionId})},props=>h(TurnTail,{...props,connection,sidebarRight}));
      };
      if (ctx.get("uiConversation")?.events) attach(ctx);
      else ctx.inject?.(["uiConversation"],attach);
    };
    return exports;
  }
});
