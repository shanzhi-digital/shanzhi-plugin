window.__ModuleLoader__.load({
  id: "@local/gongwen-template",
  factory: function (require) {
    const exports = {};
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    const react = require("react");
    const {createElement:h, useState, useEffect, useRef} = react.default || react;
    const PACKAGE_NAME = "@local/gongwen-template", KEY = "gongwenTemplate";
    const style = {
      border:"1px solid #93836e50", borderRadius:14, padding:16, margin:"10px 0", lineHeight:1.65,
      overflowWrap:"anywhere", background:"linear-gradient(120deg,#ac633108,transparent)"
    };
    const row = {display:"flex",alignItems:"center",flexWrap:"wrap",gap:8,margin:"8px 0"};
    const input = {font:"inherit",color:"inherit",background:"transparent",border:"1px solid #93836e80",borderRadius:7,padding:"5px 9px",maxWidth:"100%"};
    function button(text, onClick, disabled, primary) {
      return h("button",{type:"button",disabled,onClick,style:{...input,cursor:disabled?"default":"pointer",opacity:disabled?0.55:1,
        ...(primary ? {background:"#963931",color:"white"} : {})}},text);
    }
    function field(label, value, change, multi) {
      return h("label",{style:{display:"grid",gap:3,margin:"6px 0"}}, label,
        h(multi ? "textarea" : "input",{value:value ?? "",style:input,onChange:e=>change(e.target.value)}));
    }
    function toggle(label, checked, change, disabled) {
      return h("label",null,h("input",{type:"checkbox",checked,disabled,onChange:e=>change(e.target.checked)})," "+label);
    }
    async function rpcCall(connection, method, args) {
      if (Object.hasOwn(args,"sessionId") && (typeof args.sessionId!=="string" || !args.sessionId.trim())) {
        const error = new Error("无法确认当前会话，请重新打开原对话后重试。");
        error.local = true;
        throw error;
      }
      const res = await connection.rpc.call("/api","gongwenTemplate/"+method,{args});
      if (res?.ok) return res.value;
      const error = new Error(res?.error?.message || "操作失败，请刷新后重试。");
      error.local = true;
      throw error;
    }
    function useAction() {
      const [busy,setBusy] = useState(false), [error,setError] = useState("");
      const seq = useRef(0);
      async function run(action) {
        const id = ++seq.current;
        setError("");
        setBusy(true);
        try { await action(); }
        catch(e) { if (seq.current === id) setError(e.local ? e.message : "无法连接小智办公，请重试。"); }
        finally { if (seq.current === id) setBusy(false); }
      }
      return {run,busy,notice:error ? h("p",{role:"alert",style:{color:"#c44c38"}},error) : busy ? h("small",null,"处理中…") : null};
    }
    function Library({connection}) {
      const [items,setItems] = useState([]), [query,setQuery] = useState(""), [pending,setPending] = useState(null);
      const {run,busy,notice} = useAction();
      const refresh = async () => {
        setPending(null);
        setItems(await rpcCall(connection,"listTemplates",{query}));
      };
      useEffect(()=>{run(refresh);},[]);
      return h("section",{style},h("strong",null,"公文模板库")," · 个人模板",
        h("div",{style:row},field("按名称、文种或摘要查找",query,setQuery),button("查询",()=>run(refresh),busy)),
        notice,!notice && !items.length && h("small",null,"暂无匹配的模板。可在对话中导入单位来样。"),
        items.map(t=>h("div",{key:t.id,style:{...row,borderTop:"1px solid #93836e40",paddingTop:10}},
          h("div",{style:{flex:1}},h("strong",null,t.name)," · "+t.docType+" · v"+t.currentVersion+" · "+t.slotCount+" 项",
            h("div",null,t.summary)),
          pending === t.id ? h("div",{style:row},"删除全部版本？",
            button("取消",()=>setPending(null),busy),
            button("确认删除",()=>run(async()=>{
              await rpcCall(connection,"deleteTemplate",{templateId:t.id,expectedVersion:t.currentVersion});
              await refresh();
            }),busy,true)) : button("删除",()=>setPending(t.id),busy))));
    }
    const dispositions = {REVIEW:"待确认",KEEP:"固定保留",FIELD:"可填字段",FLOW:"正文区",REMOVE:"历史清除"};
    function Block({block:b, change}) {
      const slots = b.slots.length ? b.slots : [{label:"字段"+b.id.slice(1),required:true,policy:"model"}];
      function editSlot(index,patch) {
        const updated = slots.map((s,i)=>i===index ? {...s,...patch} : s);
        change(b.slots[0]?.key ? {slots:updated} : {...updated[0],slots:updated});
      }
      return h("div",{style:{borderTop:"1px solid #93836e40",padding:"10px 0"}},
        h("small",null,b.id+" · "+b.part+(b.box?" · 文本框":"")),
        h("div",{style:row},h("div",{style:{flex:1,minWidth:120,whiteSpace:"pre-wrap"}},b.text || "（空行或图形）"),
          b.readOnly ? h("strong",null,b.role==="label"?"固定栏目":"签字审核栏 · 留空") :
          h("select",{style:input,"aria-label":"块归属 "+b.id,value:b.disposition,onChange:e=>change({disposition:e.target.value})},
            Object.entries(dispositions).map(([key,title])=>h("option",{key,value:key,disabled:key==="REVIEW" ||
              (key==="FLOW" && (b.cell || b.box || b.part!=="word/document.xml"))},title)))),
        b.disposition==="FIELD" && slots.map((s,i)=>h("div",{style:row,key:i},
          field("字段名称",s.label,label=>editSlot(i,{label})),
          toggle("必填",s.required,required=>editSlot(i,{required})),
          toggle("仅人工填写",s.policy==="user_only",v=>editSlot(i,{policy:v?"user_only":"model"}),s.policyLocked || ["doc_no","issuer_person","date","signer","note","print_info"].includes(s.key)),
          !b.cell && toggle("多行",s.kind==="multi",v=>editSlot(i,{kind:v?"multi":"single"})))));
    }
    function Review({connection,item,sessionId}) {
      const {draftId} = item;
      const [d,setDraft] = useState(null), [page,setPage] = useState(1), [preview,setPreview] = useState(null);
      const [changes,setChanges] = useState({}), [done,setDone] = useState(null);
      const {run,busy,notice} = useAction();
      async function load(target) {
        const data = await rpcCall(connection,"getImportDraft",{draftId,page:target,pageSize:10});
        if (data.status==="SAVED") return setDone(data);
        setDraft(data);
        setPage(target);
        setChanges({});
      }
      useEffect(()=>{run(()=>load(1));},[draftId]);
      function edit(patch) {
        setPreview(null);
        setChanges(prev=>({...prev,...patch}));
      }
      async function save(target) {
        if (Object.keys(changes).length) {
          const patch = {...changes};
          for (const key of ["blocks","images"]) if (patch[key]) patch[key] = Object.values(patch[key]);
          await rpcCall(connection,"updateImportDraft",{draftId,expectedRevision:d.draftRevision,patch});
        }
        await load(target);
      }
      if (done) return h(Result,{item:done});
      const current = {...d,...changes};
      return h("section",{style},h("strong",null,"模板识别核对卡"),notice,
        !d && h("div",{style:row},button("重新加载",()=>run(()=>load(page)),busy),
          button("取消导入",()=>run(async()=>setDone(await rpcCall(connection,"cancelImportDraft",{draftId}))),busy)),
        d && h("fieldset",{disabled:busy,style:{border:0,padding:0,minWidth:0}},
          button("刷新核对卡",()=>run(()=>{setPreview(null);return load(page);}),busy),
          h("small",null,"第 "+d.draftRevision+" 次修订 · 请核对所有固定文字及图片，确认后仅上传干净母版和模板描述。"),
          d.warnings.map(w=>h("p",{key:w},w)),
          h("div",{style:row},field("模板名称",current.name,name=>edit({name})),field("文种",current.docType,docType=>edit({docType}))),
          field("摘要",current.summary,summary=>edit({summary})),
          h("label",null,"保存方式 ",h("select",{style:input,value:current.overwriteTemplateId || "",onChange:e=>edit({overwriteTemplateId:e.target.value || null,expectedVersion:d.templates.find(t=>t.id===e.target.value)?.currentVersion ?? null})},
            h("option",{value:""},"新建个人模板"),d.templates.map(t=>h("option",{key:t.id,value:t.id},"升级 "+t.name+" · v"+t.currentVersion)))),
          h("h4",null,"段落归属 · 共 "+d.total+" 块"),
          d.blocks.map(b=>h(Block,{key:b.id,block:{...b,...changes.blocks?.[b.id]},
            change:patch=>edit({blocks:{...changes.blocks,[b.id]:{id:b.id,...changes.blocks?.[b.id],...patch}}})})),
          h("div",{style:row},button("上一页",()=>run(()=>save(page-1)),page===1),page+" / "+Math.ceil(d.total/10),
            button("下一页",()=>run(()=>save(page+1)),page*10>=d.total),"翻页时保存本页修改"),
          d.images.length>0 && h("h4",null,"固定图片 · 请勿勾选公章或签名"),
          d.images.map(img=>h("div",{key:img.id,style:row},
            (img.thumbnail || img.thumbnailId) && h("img",{src:img.thumbnail || d.images.find(other=>other.id===img.thumbnailId)?.thumbnail,alt:img.id,style:{width:86,height:60,objectFit:"contain"}}),
            toggle("保留 "+({header:"版头",body:"正文",footer:"页脚"})[img.placement]+" · "+(img.blockId || img.id)+" · "+img.format,
              changes.images?.[img.id]?.keep ?? img.keep, keep=>edit({images:{...changes.images,[img.id]:{id:img.id,keep}}}),!img.supported))),
          h("div",{style:row},button("取消导入",()=>run(async()=>setDone(await rpcCall(connection,"cancelImportDraft",{draftId})))),
            button("保存修改",()=>run(()=>save(page))),
            button("生成本机预览",()=>run(async()=>setPreview(await rpcCall(connection,"previewImportDraft",{draftId,expectedRevision:d.draftRevision}))),
              !!Object.keys(changes).length,true)),
          Object.keys(changes).length>0 && h("small",null,"请先保存修改，再生成预览。"),
          preview && h("div",null,h("p",null,"历史残留检查通过。请用 Word 或 WPS 查看预览文件。"),
            h("code",null,preview.previewPath),h("div",{style:row},button(current.overwriteTemplateId?"确认发布新版本":"确认保存到个人模板库",
              ()=>run(async()=>setDone(await rpcCall(connection,"confirmImportDraft",{draftId,expectedRevision:preview.draftRevision,expectedCleanHash:preview.cleanHash,sessionId}))),false,true)))));
    }
    function Supplement({connection,item,sessionId}) {
      const {jobId} = item;
      const [job,setJob] = useState(null), [userFields,setFields] = useState({}), [outputDir,setDir] = useState("");
      const [done,setDone] = useState(null);
      const {run,busy,notice} = useAction();
      async function load() {
        setJob(await rpcCall(connection,"getWritingJob",{jobId}));
        setFields({});
      }
      useEffect(()=>{run(load);},[jobId,item.jobRevision]);
      if (done) return h(Result,{item:done});
      const noBody = job?.missing.some(s=>s.key==="bodyMarkdown");
      return h("section",{style},h("strong",null,"写作补充核对卡"),notice,
        job && h("div",null,job.templateName+" · v"+job.version+" · 修订 "+job.jobRevision,
          h("p",null,noBody?"正文尚缺。可在下方手填，或让助手补写正文。":"草稿已保留。手动修改的字段将仅允许您继续修改。"),
          job.slots.map(s=>h("div",{key:s.key},field(s.label+(s.required?" *":"")+(s.policy==="user_only"?" · 仅人工填写":""),
            userFields[s.key] ?? job.fields[s.key],v=>setFields(prev=>({...prev,[s.key]:v})),s.kind!=="single"))),
          noBody && field("正文 *",userFields.bodyMarkdown,bodyMarkdown=>setFields(prev=>({...prev,bodyMarkdown})),true),
          field("输出目录（可选绝对路径）",outputDir,setDir),
          button("确认补充并生成",()=>run(async()=>{
            const result = await rpcCall(connection,"submitSupplementAndRender",{jobId,expectedRevision:job.jobRevision,userFields,outputDir,sessionId});
            if (result.status==="GENERATED") setDone(result);
            else await load();
          }),busy || (noBody && !userFields.bodyMarkdown?.trim()) || job.slots.some(s=>s.required && !(userFields[s.key] ?? job.fields[s.key])?.trim()),true)),
        button("刷新核对卡",()=>run(load),busy));
    }
    function Result({item}) {
      return h("section",{style},item.status==="SAVED"?"已保存 "+item.name+" · v"+item.version:
        item.status==="CANCELLED"?"导入已取消":h("div",null,h("strong",null,"成品交付结果卡 · v"+item.version),
          h("p",null,"结构和必填项检查通过，请在 Word 或 WPS 中核对分页。"),h("code",null,item.outputPath)));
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
        if (card && (card.draftId || card.jobId)) cards.set(card.draftId || card.jobId,card);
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
    function TurnTail({turn,connection,sessionId,session}) {
      const cards = turn?.data?.get(KEY) || [];
      return cards.map(item=>h(item.kind==="gongwen-template-review"?Review:item.kind==="gongwen-draft-supplement"?Supplement:Result,
        {key:item.draftId || item.jobId,connection,item,sessionId:sessionId ?? session?.id ?? turn?.sessionId}));
    }
    function Badge({connection}) {
      const [status,setStatus] = useState(null);
      useEffect(()=>{rpcCall(connection,"getStatus",{}).then(setStatus,()=>setStatus({connected:false}));},[]);
      return h("small",null,!status?"连接中…":status.connected?"个人模板 · "+status.items.length:"模板库未连接");
    }
    function Actions({connection}) {
      const [show,setShow] = useState(false);
      return h("div",null,button(show?"收起":"管理模板",()=>setShow(!show)),show && h(Library,{connection}));
    }
    function ownsSubject(s) { return s?.kind==="bundle" && s.pkg?.name===PACKAGE_NAME; }
    function PromptCard({prompt,launch}) {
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
      const art = paper ? 'url("'+paper+'") right center/auto 100% no-repeat,' : "";
      return h("button",{type:"button",onPointerMove:glow,onClick:()=>launch(prompt),style:{
        ...input,flex:"1 1 220px",minHeight:86,textAlign:"left",padding:"12px 40px 12px 16px",cursor:"pointer",
        backdropFilter:"blur(10px)",background:art+"radial-gradient(circle at var(--gwt-x,20%) var(--gwt-y,50%),#cc75302e,transparent 100px),linear-gradient(125deg,#cd77351c,#ddc09c1c)"
      }},prompt);
    }
    function Examples({ctx}) {
      const [fallback,setFallback] = useState("");
      async function launch(prompt) {
        const workspace = ctx.get("uiWorkspace");
        try {
          if (workspace?.startSession) await workspace.startSession(undefined,{prompt,whenDraftExists:"append"});
          else setFallback(prompt);
        } catch { setFallback(prompt); }
      }
      return h("section",{style},h("strong",null,"试试这样问"),h("div",{style:row},
        ["列出我的个人公文模板","用我的通知模板起草一份会议通知"].map(prompt=>h(PromptCard,{key:prompt,prompt,launch}))),
        fallback && h("p",null,"复制到对话中使用 · "+fallback));
    }
    exports.inject = ["slots","connection","uiConversation","sidebarRight"];
    exports.eventDefinition = eventDefinition;
    exports.apply = function (ctx) {
      const slots = ctx.get("slots"), connection = ctx.get("connection");
      if (!slots) return;
      const register = (name,meta,component) => slots.inject(name,()=>slots.register({name,...meta},component));
      register("settings.section",{id:"gongwen-template-settings",order:35,label:"公文模板库"},()=>h(Library,{connection}));
      for (const [slot,Component] of [["actions",Actions],["badge",Badge]]) {
        register("plugins.detail."+slot,{id:"gongwen-template-"+slot},props=>ownsSubject(props?.subject)?h(Component,{connection}):null);
      }
      register("plugins.bundle.config",{key:PACKAGE_NAME},props=>props?.view==="page"?h(Examples,{ctx}):null);
      const attach = c => {
        c.get("uiConversation").events.register(eventDefinition);
        register("conversation.chat.turnTail",{id:"gongwen-template-cards",order:28},props=>h(TurnTail,{...props,connection}));
      };
      if (ctx.get("uiConversation")?.events) attach(ctx);
      else ctx.inject?.(["uiConversation"],attach);
    };
    return exports;
  }
});
