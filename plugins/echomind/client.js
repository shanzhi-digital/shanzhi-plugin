// @local/echomind DSH web client bundle (zero JSX/TS, zero third-party deps)
// Registers:
//   1. settings.section (id="echomind-settings", label="EchoMind 会议配置", order=32)
//      - multi-account Feishu browser PKCE authorization (mirrors @local/contract-sure & @local/salesforge)
//      - runtime permissions, native binaries & offline speech models setup
//      - voiceprints & admin company management
//   2. Plugin page contributions (only for @local/echomind):
//      - plugins.detail.actions ("管理" + "试用")
//      - plugins.detail.badge (connection / live recording status)
//      - plugins.bundle.config ("试试这样问" panel under README)
//   3. Global recording surfaces:
//      - shell.overlay (id="echomind-recorder-bar"): floating live dual-track recorder & progress pill (renders null when idle)
//      - sidebar.footer.action (id="echomind-recorder-trigger"): quick recording launcher & recent meetings drawer
//   4. conversation.chat.turnTail (id="echomind-cards", order=27):
//      - echomind-auth-required: in-place Feishu connect card
//      - echomind-recording-card: live recording / transcription progress card
//      - echomind-minutes-card: grounded minutes summary, DataHub knowledge toggle, open full inspector & audio player
//      - echomind-todo-draft: interactive todo confirmation card; Feishu tasks are created only after clicking confirm here
// Class prefixes: "emu-" / "emx-" (isolated from "csu-"/"csx-" and "sfu-"/"sfx-").

window.__ModuleLoader__.load({
  id: "@local/echomind",
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    var react = require("react");
    var React = react && react.default ? react.default : react;
    var h = React.createElement;
    var useState = React.useState;
    var useEffect = React.useEffect;
    var useRef = React.useRef;

    var KEY = "echomind";
    var PACKAGE_NAME = "@local/echomind";
    var AUTH_REQUIRED_KIND = "echomind-auth-required";
    var RECORDING_CARD_KIND = "echomind-recording-card";
    var MINUTES_CARD_KIND = "echomind-minutes-card";
    var TODO_DRAFT_KIND = "echomind-todo-draft";
    var RECORDING_EVENT_RECORD_TYPE = "plugin:echomind/recording-event";
    var MINUTES_PRESENTED_RECORD_TYPE = "plugin:echomind/minutes-presented";
    var TODO_DRAFT_RECORD_TYPE = "plugin:echomind/todo-draft";
    var TODO_PUSHED_RECORD_TYPE = "plugin:echomind/todos-pushed";
    var TODO_CANCELLED_RECORD_TYPE = "echomind/todo-cancelled";

    function isCancelledRecord(type) {
      return type === TODO_CANCELLED_RECORD_TYPE || type === "plugin:" + TODO_CANCELLED_RECORD_TYPE;
    }

    function isRecordType(type) {
      return (
        type === RECORDING_EVENT_RECORD_TYPE ||
        type === MINUTES_PRESENTED_RECORD_TYPE ||
        type === TODO_DRAFT_RECORD_TYPE ||
        type === TODO_PUSHED_RECORD_TYPE ||
        isCancelledRecord(type)
      );
    }

    var TRY_PROMPT = "检查一下我的 EchoMind 录音环境和飞书登录状态，顺便列出最近的会议纪要";
    var EXAMPLE_PROMPTS = [
      "准备开腾讯会议了，帮我检查一下麦克风和系统录音权限，确认没问题就开始双轨录音",
      "把最近一场会议的纪要和待办草稿列出来，帮我核对负责人和截止时间后生成飞书推送确认卡",
      "检索我历史会议里提到「上线」或「回款」的原话出处，标明发言人、时间点和对应会议",
    ];

    // Verbatim copy of icon.svg (verified by client.test.js)
    var ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">\n  <rect x="3" y="3" width="42" height="42" rx="12" fill="#FBF5EE" stroke="#1F1F1F" stroke-width="2.2"/>\n  <path d="M13 24v0M18 17v14M24 12v24M30 17v14M35 24v0" stroke="#1F1F1F" stroke-width="3.2" stroke-linecap="round"/>\n  <circle cx="35.5" cy="12.5" r="4.5" fill="#D97757"/>\n</svg>\n';

    var EXAMPLES_LOOK = {
      name: "EchoMind 会议纪要",
      icon: "data:image/svg+xml," + encodeURIComponent(ICON_SVG),
      brand: ["#C25B3A", "#F2A58A"],
      onBrand: ["#ffffff", "#26120B"],
      glow: ["rgba(217,119,87,.24)", "rgba(242,165,138,.2)"],
      fallback: [
        "radial-gradient(55% 110% at 0% 100%,#f9d8c5,rgba(249,216,197,0) 70%),radial-gradient(50% 100% at 100% 45%,#f4e4d2,rgba(244,228,210,0) 70%),#fbf6f0",
        "radial-gradient(55% 110% at 100% 0%,#542d20,rgba(84,45,32,0) 70%),radial-gradient(50% 100% at 0% 100%,#3e261d,rgba(62,38,29,0) 70%),#1b1512",
      ],
    };

    var AUTH_CARD_TITLES = {
      "no-account": "还没有连接 EchoMind 飞书账户",
      expired: "EchoMind 飞书登录已过期",
      revoked: "EchoMind 飞书登录已失效",
    };

    var CREDENTIAL_NOTES = {
      "dsh-credentials": "会话令牌保存在小智办公凭据存储中（0600），界面不会显示令牌。",
      file: "会话令牌保存在本机插件配置文件中（仅本人可读），界面不会显示令牌。",
    };

    var SOURCE_LABELS = {
      tencent: "腾讯会议",
      feishu: "飞书会议",
      zoom: "Zoom",
      offline: "线下会议",
      other: "会议",
    };

    var PERMISSION_LABELS = {
      granted: "已允许",
      denied: "已拒绝",
      undetermined: "未授权",
      restricted: "受限",
      unknown: "未知",
    };

    function formatShortDate(iso) {
      if (!iso) return "";
      var d = new Date(iso);
      if (isNaN(d.getTime())) return "";
      return (d.getMonth() + 1) + "月" + d.getDate() + "日";
    }

    function shortOpenId(openId) {
      var s = String(openId || "");
      if (s.length <= 16) return s;
      return s.slice(0, 10) + "…" + s.slice(-4);
    }

    function voiceprintMeta(vp) {
      var enrolled = !!(vp.enrolled || (vp.seconds && vp.seconds > 0) || (vp.samples && vp.samples > 0));
      var parts = [];
      if (vp.department) parts.push(vp.department);
      if (vp.title) parts.push(vp.title);
      var deptText = parts.join(" · ");
      if (vp.status === "agreed" && enrolled) {
        var detail = [];
        if (deptText) detail.push(deptText);
        if (vp.samples) detail.push(vp.samples + " 段声音");
        if (vp.seconds) detail.push("约 " + Math.round(vp.seconds) + " 秒");
        return { tone: "ok", label: "已建立声纹", detail: detail.join(" · ") || "已录入声纹", canAsk: false, deleteLabel: "删除声纹" };
      }
      if (vp.status === "agreed") {
        return {
          tone: "clay",
          label: "已同意",
          detail: [deptText, "下次会议命名时自动记住声音"].filter(Boolean).join(" · "),
          canAsk: false,
          deleteLabel: "撤销",
        };
      }
      if (vp.status === "asked") {
        var askedDate = formatShortDate(vp.askedAt);
        return {
          tone: "warn",
          label: "等待同意",
          detail: [deptText, (askedDate ? askedDate + " " : "") + "已发送飞书同意卡片"].filter(Boolean).join(" · "),
          canAsk: true,
          askLabel: "再次提醒",
          deleteLabel: "撤回",
        };
      }
      var ansDate = formatShortDate(vp.answeredAt);
      return {
        tone: "neutral",
        label: "未同意",
        detail: [deptText, (ansDate ? ansDate + " " : "") + "本人未同意保存声纹"].filter(Boolean).join(" · "),
        canAsk: true,
        askLabel: "再问一次",
        deleteLabel: "删除记录",
      };
    }

    var UI_CSS = [
      ".emu{--emu-text:var(--dsw-alias-label-primary,#1f1f1f);--emu-muted:var(--dsw-alias-label-secondary,#5c5c5c);--emu-subtle:var(--dsw-alias-label-tertiary,#8a8a8a);--emu-line:var(--dsw-alias-border-l2,rgba(0,0,0,.08));--emu-line-strong:var(--dsw-alias-border-l3,rgba(0,0,0,.16));--emu-surface:var(--dsw-alias-bg-layer-2,#f7f7f7);--emu-raised:var(--dsw-alias-bg-layer-3,#fff);--emu-hover:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));--emu-clay:#d97757;--emu-ok:var(--dsw-alias-state-success-primary,#1a7f37);--emu-warn:var(--dsw-alias-state-warn-primary,#b45309);--emu-err:var(--dsw-alias-state-error-primary,#d1242f);--emu-info:var(--dsw-alias-state-business-primary,#2563eb);--emu-r-sm:var(--dsw-radius-sm,6px);--emu-r-md:var(--dsw-radius-md,8px);--emu-r-lg:var(--dsw-radius-lg,12px);--emu-hair:var(--dsh-hairline-width,.5px)}",
      ".emu,.emu *{box-sizing:border-box}",
      ".emu-actions{display:inline-flex;align-items:center;gap:8px;flex:none}",
      ".emu-row-actions{display:inline-flex;align-items:center;gap:6px;flex:none;white-space:nowrap}",
      ".emu-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:34px;padding:0 13px;border:0;border-radius:var(--emu-r-md);background:transparent;color:var(--emu-text);font:inherit;font-size:13px;line-height:20px;font-weight:500;cursor:pointer;white-space:nowrap;text-decoration:none}",
      ".emu-btn-sm{height:28px;padding:0 10px;font-size:12px;line-height:18px;border-radius:var(--emu-r-sm)}",
      ".emu-btn:disabled{opacity:.42;cursor:not-allowed}",
      ".emu-btn-primary{background:var(--dsw-alias-button-primary-fill,#1f1f1f);color:var(--dsw-alias-label-primary-foreground,#fff)}",
      ".emu-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,#383838)}",
      ".emu-btn-clay{background:var(--emu-clay);color:#fff}",
      ".emu-btn-clay:hover:not(:disabled){opacity:.9}",
      ".emu-btn-outline{box-shadow:inset 0 0 0 var(--emu-hair) var(--emu-line-strong)}",
      ".emu-btn-outline:hover:not(:disabled),.emu-btn-ghost:hover:not(:disabled){background:var(--emu-hover)}",
      ".emu-btn-danger{color:var(--emu-err)}",
      ".emu-icon-btn{display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;padding:0;border:0;border-radius:var(--emu-r-sm);background:transparent;color:var(--emu-muted);cursor:pointer}",
      ".emu-icon-btn:hover:not(:disabled){background:var(--emu-hover);color:var(--emu-text)}",
      ".emu-tag{display:inline-flex;align-items:center;gap:4px;flex:none;padding:1px 8px;border-radius:999px;font-size:11px;line-height:17px;font-weight:500;white-space:nowrap}",
      ".emu-tag-ok{background:color-mix(in srgb,var(--emu-ok) 12%,transparent);color:var(--emu-ok)}",
      ".emu-tag-warn{background:color-mix(in srgb,var(--emu-warn) 14%,transparent);color:var(--emu-warn)}",
      ".emu-tag-err{background:color-mix(in srgb,var(--emu-err) 12%,transparent);color:var(--emu-err)}",
      ".emu-tag-clay{background:color-mix(in srgb,var(--emu-clay) 14%,transparent);color:var(--emu-clay)}",
      ".emu-tag-neutral{background:var(--dsw-alias-bg-module-platform,rgba(0,0,0,.05));color:var(--emu-muted)}",
      ".emu-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:currentColor;flex:none}",
      ".emu-dot-pulse{background:var(--emu-clay);animation:emu-pulse 1.2s ease-in-out infinite}",
      "@keyframes emu-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.4;transform:scale(.82)}}",
      ".emu-stack{display:flex;flex-direction:column;gap:12px;width:100%;max-width:100%;min-width:0}",
      ".emu-section{display:flex;flex-direction:column;gap:10px;width:100%;max-width:100%;min-width:0}",
      ".emu-section+.emu-section{margin-top:18px}",
      ".emu-section-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}",
      ".emu-section-title{margin:0;font-size:14px;line-height:20px;font-weight:600;color:var(--emu-text)}",
      ".emu-section-hint{font-size:12px;line-height:18px;color:var(--emu-muted)}",
      ".emu-card{display:flex;flex-direction:column;gap:10px;width:100%;max-width:100%;min-width:0;padding:14px 16px;border-radius:var(--emu-r-lg);background:var(--emu-raised);box-shadow:inset 0 0 0 var(--emu-hair) var(--emu-line-strong);color:var(--emu-text);font-size:13px;line-height:20px}",
      ".emu-list{margin:0;padding:0;list-style:none;width:100%;max-width:100%;min-width:0;border-radius:var(--emu-r-lg);background:var(--emu-raised);box-shadow:inset 0 0 0 var(--emu-hair) var(--emu-line-strong);overflow:hidden}",
      ".emu-row-item{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 14px;min-width:0}",
      ".emu-row-item+.emu-row-item{border-top:var(--emu-hair) solid var(--emu-line)}",
      ".emu-avatar{display:inline-flex;align-items:center;justify-content:center;flex:none;width:32px;height:32px;border-radius:50%;background:color-mix(in srgb,var(--emu-clay) 16%,transparent);color:var(--emu-clay);font-size:13px;font-weight:600}",
      ".emu-grow{flex:1;min-width:0}",
      ".emu-title-line{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13.5px;font-weight:500;min-width:0}",
      ".emu-sub{font-size:12px;color:var(--emu-muted);overflow:hidden;text-overflow:ellipsis;overflow-wrap:anywhere}",
      ".emu-row{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0}",
      ".emu-row-end{justify-content:flex-end}",
      ".emu-note{margin:0;padding:8px 12px;border-radius:var(--emu-r-md);font-size:12px;line-height:18px}",
      ".emu-note-ok{background:color-mix(in srgb,var(--emu-ok) 10%,transparent);color:var(--emu-ok)}",
      ".emu-note-warn{background:color-mix(in srgb,var(--emu-warn) 12%,transparent);color:var(--emu-warn)}",
      ".emu-note-err{background:color-mix(in srgb,var(--emu-err) 10%,transparent);color:var(--emu-err)}",
      ".emu-field{display:flex;flex-direction:column;gap:5px;min-width:0}",
      ".emu-label{font-size:12px;color:var(--emu-muted)}",
      ".emu-input{width:100%;height:32px;padding:0 10px;border:0;border-radius:var(--emu-r-md);background:var(--emu-surface);box-shadow:inset 0 0 0 var(--emu-hair) var(--emu-line-strong);color:var(--emu-text);font:inherit;font-size:13px}",
      ".emu-input:focus{outline:2px solid var(--emu-clay);outline-offset:-1px}",
      ".emu-disclosure{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:2px 0;border:0;background:transparent;color:var(--emu-text);font:inherit;font-size:14px;font-weight:600;cursor:pointer;text-align:left}",
      ".emu-mono{font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);overflow-wrap:anywhere}",
      "dialog.emu-modal{width:min(580px,calc(100vw - 32px));max-width:none;max-height:min(800px,calc(100vh - 48px));margin:auto;padding:0;border:0;border-radius:var(--dsw-radius-panel,16px);background:var(--emu-surface);color:var(--emu-text);box-shadow:var(--dsw-elevation-prominent,0 16px 48px rgba(0,0,0,.22));font-size:13px;line-height:20px;overflow:hidden}",
      "dialog.emu-modal.emu-modal-lg{width:min(860px,calc(100vw - 36px))}",
      "dialog.emu-modal[open]{display:flex;flex-direction:column}",
      "dialog.emu-modal::backdrop{background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.42))}",
      ".emu-modal-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex:none;padding:18px 16px 12px 22px;border-bottom:var(--emu-hair) solid var(--emu-line)}",
      ".emu-modal-title{margin:0;font-size:15.5px;font-weight:600}",
      ".emu-modal-body{flex:1;min-height:0;overflow:auto;padding:16px 22px 20px}",
      ".emu-modal-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:none;padding:12px 22px 18px;border-top:var(--emu-hair) solid var(--emu-line)}",
      ".emu-floating-rec{position:fixed;right:20px;bottom:20px;z-index:45;width:356px;max-width:calc(100vw - 24px);padding:12px 14px;border-radius:16px;background:var(--emu-raised);box-shadow:0 12px 36px rgba(0,0,0,.18),inset 0 0 0 1px var(--emu-line-strong);color:var(--emu-text)}",
      ".emu-floating-pill{display:inline-flex;align-items:center;gap:6px;width:auto;padding:5px 8px 5px 13px;border-radius:999px;font-size:13px;white-space:nowrap}",
      ".emu-floating-pill .emu-btn{padding:0 7px;border-radius:999px}",
      ".emu-meters{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:10px 0}",
      ".emu-meter-bars{display:flex;height:8px;gap:2px;margin-top:4px}",
      ".emu-meter-bar{flex:1;border-radius:2px;background:var(--emu-line);transition:background .07s}",
      ".emu-meter-bar-on{background:var(--emu-text)}",
      ".emu-meter-bar-peak{background:var(--emu-clay)}",
      ".emu-progress-track{height:6px;border-radius:999px;background:var(--emu-line);overflow:hidden}",
      ".emu-progress-fill{height:100%;border-radius:999px;background:var(--emu-clay);transition:width .2s ease}",
      ".emu-tail{display:flex;flex-direction:column;gap:10px;margin-top:10px}",
      ".emu-todo-row{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:var(--emu-r-md);background:var(--emu-surface);box-shadow:inset 0 0 0 var(--emu-hair) var(--emu-line)}",
      ".emu-todo-row .emu-btn-outline.emu-btn-danger{box-shadow:inset 0 0 0 var(--emu-hair) currentColor}",
      ".emu-todo-grid{display:grid;grid-template-columns:1fr 140px 128px;gap:8px}",
      ".emu-todo-fields{grid-template-columns:minmax(0,1fr) 140px}",
      "@media (max-width:640px){.emu-todo-grid{grid-template-columns:1fr}}",
      ".emu-cite{display:inline-flex;align-items:center;padding:0 6px;margin-left:4px;border:0;border-radius:4px;background:color-mix(in srgb,var(--emu-clay) 14%,transparent);color:var(--emu-clay);font-size:11px;cursor:pointer}",
      ".emu-seg{display:flex;gap:10px;padding:8px 10px;border-radius:var(--emu-r-md);cursor:pointer}",
      ".emu-points{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:6px}",
      ".emu-todos{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}",
      ".emu-todos>li{display:flex;align-items:flex-start;gap:8px;overflow-wrap:anywhere}",
      ".emu-todos input[type=checkbox]{margin:3px 0 0;flex:none;cursor:pointer;accent-color:var(--emu-text)}",
      ".emu-todos input[type=checkbox]:disabled{cursor:default}",
      ".emu-linklike{padding:0;border:0;background:transparent;color:var(--emu-text);font:inherit;font-weight:500;text-align:left;cursor:pointer}",
      ".emu-linklike:hover{text-decoration:underline}",
      ".emu-textarea{width:100%;min-height:44px;padding:7px 10px;border:0;border-radius:var(--emu-r-md);background:var(--emu-surface);box-shadow:inset 0 0 0 var(--emu-hair) var(--emu-line-strong);color:var(--emu-text);font:inherit;font-size:13px;line-height:20px;resize:vertical}",
      ".emu-textarea:focus{outline:2px solid var(--emu-clay);outline-offset:-1px}",
      ".emu-flag{color:var(--emu-clay);font-weight:600}",
      ".emu-seg:hover{background:var(--emu-hover)}",
      ".emu-seg-active{background:color-mix(in srgb,var(--emu-clay) 12%,transparent);box-shadow:inset 2px 0 0 var(--emu-clay)}",
      ".emu-tabs{display:inline-flex;gap:4px;padding:3px;border-radius:var(--emu-r-md);background:var(--emu-surface)}",
      ".emu-tab{border:0;background:transparent;color:var(--emu-muted);padding:4px 12px;border-radius:var(--emu-r-sm);font:inherit;font-size:12.5px;cursor:pointer}",
      ".emu-tab-on{background:var(--emu-raised);color:var(--emu-text);font-weight:500;box-shadow:0 1px 2px rgba(0,0,0,.08)}",
      ".emu-footer-btn{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border:0;border-radius:var(--emu-r-md);background:transparent;color:var(--emu-text);font:inherit;font-size:12.5px;cursor:pointer}",
      ".emu-footer-btn:hover{background:var(--emu-hover)}",
      ".emx-wrap{position:relative;overflow:hidden;border-radius:16px;padding:22px 20px;margin-top:14px;color:var(--emu-text);box-shadow:inset 0 0 0 var(--emu-hair) var(--emu-line-strong)}",
      ".emx-head{display:flex;align-items:center;gap:10px;margin-bottom:14px}",
      ".emx-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}",
      "@media (max-width:780px){.emx-grid{grid-template-columns:1fr}}",
      ".emx-card{position:relative;display:flex;flex-direction:column;justify-content:space-between;gap:10px;padding:14px;border:0;border-radius:12px;background:color-mix(in srgb,var(--emu-raised) 82%,transparent);backdrop-filter:blur(10px);box-shadow:inset 0 0 0 var(--emu-hair) var(--emu-line-strong);color:inherit;text-align:left;font:inherit;font-size:13px;line-height:19px;cursor:pointer;transition:transform .14s ease}",
      ".emx-card:hover{transform:translateY(-1px)}",
    ].join("\n");

    // ---- Shared utilities ----
    function noop() {}

    function rpcCall(connection, method, args, signal) {
      if (!connection || !connection.rpc || typeof connection.rpc.call !== "function") {
        return Promise.resolve({ ok: false, error: { code: "NO_CONNECTION", message: "当前未连接宿主 RPC 服务。" } });
      }
      return connection.rpc.call("/api", "echomind/" + method, { args: args || {} }, signal);
    }

    function extractRpcError(res, fallback) {
      if (res && res.error) {
        if (typeof res.error === "string") return res.error;
        if (typeof res.error.message === "string" && res.error.message) return res.error.message;
      }
      if (res && typeof res.message === "string" && res.message) return res.message;
      return fallback || "操作失败，请稍后重试。";
    }

    function callRpc(connection, method, args, signal) {
      return Promise.resolve()
        .then(function () { return rpcCall(connection, method, args, signal); })
        .then(function (res) {
          if (res && res.ok === true) return res.value;
          var err = new Error(extractRpcError(res, "请求失败，请稍后重试。"));
          if (res && res.error) {
            err.code = res.error.code;
            err.data = res.error.data;
          }
          throw err;
        });
    }

    function errorText(err, fallback) {
      if (err && typeof err.message === "string" && err.message) return err.message;
      return fallback || "操作失败，请稍后重试。";
    }

    /** RPC 错误是否是某个错误码；宿主没把 code 带过来时按报错原文兜底。 */
    function isErrorCode(err, code, pattern) {
      if (!err) return false;
      if (err.code === code || (err.data && err.data.code === code)) return true;
      return !!(pattern && typeof err.message === "string" && pattern.test(err.message));
    }

    function formatClockMs(ms) {
      var s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
      var hVal = Math.floor(s / 3600);
      var mVal = Math.floor((s % 3600) / 60);
      var sVal = s % 60;
      var pad = function (n) { return n < 10 ? "0" + n : String(n); };
      return hVal > 0 ? hVal + ":" + pad(mVal) + ":" + pad(sVal) : pad(mVal) + ":" + pad(sVal);
    }

    function TransferProgress(props) {
      var progress = props.progress;
      if (!progress) return null;
      var total = Number(progress.total) || 0;
      var received = Math.max(0, Number(progress.received) || 0);
      var pct = total > 0 ? Math.min(100, Math.round(received * 100 / total)) : null;
      var label = props.models ? "离线语音模型" : progress.kind === "capture" ? "录音组件" : progress.kind === "transcribe" ? "转写组件" : "原生组件";
      return h("div", null,
        h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
          h("strong", null, "正在下载" + label),
          h("span", { className: "emu-sub emu-mono" },
            (received / 1e6).toFixed(1) + " MB" + (pct === null ? "" : " / " + (total / 1e6).toFixed(1) + " MB · " + pct + "%")),
        ),
        h("progress", { "aria-label": label, max: total || 1, value: total > 0 ? received : undefined, style: { width: "100%", accentColor: "var(--emu-clay)" } }),
      );
    }

    function DownloadProgress(props) {
      var live = props.live || {};
      if (!live.binaryInstall && !live.modelDownload) return null;
      return h("div", { className: "emu-stack" },
        h(TransferProgress, { progress: live.binaryInstall }),
        h(TransferProgress, { progress: live.modelDownload, models: true }),
      );
    }

    function missingMirror(err) {
      return isErrorCode(err, "MIRROR_NOT_CONFIGURED", /MIRROR_NOT_CONFIGURED|未配置.*镜像/);
    }

    function isHttpUrl(url) {
      return typeof url === "string" && /^https?:\/\//i.test(url);
    }

    function openExternal(url) {
      if (!isHttpUrl(url) || typeof window === "undefined" || !window || typeof window.open !== "function") return;
      try { return !!window.open(url, "_blank", "noopener"); } catch (_) { return false; }
    }

    function ownsSubject(subject) {
      return !!subject && subject.kind === "bundle" && !!subject.pkg && subject.pkg.name === PACKAGE_NAME;
    }

    function createServices(getSvc, fallbackConnection) {
      return {
        connection: function () { return getSvc("connection") || fallbackConnection; },
        workspace: function () { return getSvc("uiWorkspace"); },
        navigation: function () { return getSvc("pluginNavigation"); },
      };
    }

    function serviceOf(services, name) {
      if (!services || typeof services[name] !== "function") return undefined;
      try { return services[name](); } catch (_) { return undefined; }
    }

    function startSessionWithPrompt(services, prompt) {
      var workspace = serviceOf(services, "workspace");
      if (!workspace || typeof workspace.startSession !== "function") return false;
      try {
        var pending = workspace.startSession(undefined, { prompt: prompt, whenDraftExists: "append" });
        if (pending && typeof pending.then === "function") pending.then(noop, noop);
        return true;
      } catch (_) {
        return false;
      }
    }

    // ---- Shared Account Store & Live Runtime Store ----
    var EMPTY_ACCOUNT_SNAP = { status: "idle", state: null, error: "" };

    function createAccountStore(getConnection) {
      var snapshot = EMPTY_ACCOUNT_SNAP;
      var listeners = [];
      var inflight = null;
      var fetchedAt = 0;
      var generation = 0;

      function publish(patch) {
        snapshot = Object.assign({}, snapshot, patch);
        listeners.slice().forEach(function (fn) { try { fn(); } catch (_) {} });
      }

      function refresh(force) {
        if (inflight && !force) return inflight;
        var seq = ++generation;
        if (!snapshot.state) publish({ status: "loading", error: "" });
        inflight = callRpc(getConnection(), "getState", {})
          .then(function (value) {
            if (seq !== generation) return snapshot.state;
            fetchedAt = Date.now();
            publish({ status: "ready", state: value, error: "" });
            return value;
          })
          .catch(function (err) {
            if (seq !== generation) return snapshot.state;
            publish({ status: snapshot.state ? "ready" : "error", error: errorText(err, "读取 EchoMind 配置失败。") });
            throw err;
          })
          .finally(function () { if (seq === generation) inflight = null; });
        return inflight;
      }

      return {
        getSnapshot: function () { return snapshot; },
        subscribe: function (fn) {
          listeners.push(fn);
          return function () {
            var idx = listeners.indexOf(fn);
            if (idx >= 0) listeners.splice(idx, 1);
          };
        },
        ensure: function (maxAgeMs) {
          var age = maxAgeMs == null ? 10000 : maxAgeMs;
          if (!snapshot.state || Date.now() - fetchedAt > age) refresh().catch(noop);
        },
        refresh: refresh,
        applyState: function (state) {
          generation += 1;
          inflight = null;
          fetchedAt = Date.now();
          publish({ status: "ready", state: state, error: "" });
        },
      };
    }

    function useStoreSnapshot(store, maxAgeMs) {
      var [snap, setSnap] = useState(function () { return store ? store.getSnapshot() : EMPTY_ACCOUNT_SNAP; });
      useEffect(function () {
        if (!store) return undefined;
        setSnap(store.getSnapshot());
        var unsub = store.subscribe(function () { setSnap(store.getSnapshot()); });
        if (maxAgeMs !== false && typeof store.ensure === "function") store.ensure(maxAgeMs);
        return unsub;
      }, [store]);
      return snap;
    }

    // Live recording + pipeline snapshot store: polls at 220ms ONLY while recording/processing is active.
    function createLiveStore(getConnection) {
      var snap = { recording: null, jobs: [], modelDownload: null, binaryInstall: null, recorderBarMode: "expanded" };
      var listeners = [];
      var timer = null;
      var activeSubscribers = 0;
      var requestSeq = 0;
      var transfers = 0;
      var startWarnings = null;
      var statuses = new Map();

      function notify() {
        listeners.slice().forEach(function (fn) { try { fn(); } catch (_) {} });
      }

      function isBusy(next) {
        if (transfers || next.recording || next.modelDownload || next.binaryInstall) return true;
        return !!(next.jobs && next.jobs.some(function (j) { return j && !waitingReason(j) && !j.error; }));
      }

      function scheduleNext(busy) {
        if (timer) { clearTimeout(timer); timer = null; }
        if (activeSubscribers <= 0) return;
        // 录音或后台转写进行中采用 220ms 刷新双轨电平；完全空闲时降到 8000ms 低功耗探测。
        timer = setTimeout(pollOnce, busy ? 220 : 8000);
      }

      function pollOnce() {
        if (activeSubscribers <= 0) return;
        if (timer) { clearTimeout(timer); timer = null; }
        var seq = ++requestSeq;
        callRpc(getConnection(), "getLiveSnapshot", {})
          .then(function (val) {
            if (seq !== requestSeq) return;
            if (val && typeof val === "object") {
              if (val.recording) statuses.delete(val.recording.meetingId);
              if (startWarnings && (!val.recording || startWarnings.meetingId !== val.recording.meetingId)) startWarnings = null;
              var recording = val.recording || null;
              if (startWarnings) {
                recording = Object.assign({}, recording, {
                  warnings: Array.from(new Set(startWarnings.warnings.concat(recording.warnings || []))),
                });
              }
              (val.jobs || []).forEach(function (job) { statuses.delete(job.meetingId); });
              snap = {
                recording: recording,
                recorderBarMode: recording && snap.recording && recording.meetingId === snap.recording.meetingId
                  ? snap.recorderBarMode : "expanded",
                jobs: Array.isArray(val.jobs) ? val.jobs : [],
                modelDownload: val.modelDownload || null,
                binaryInstall: val.binaryInstall || null,
              };
              notify();
            }
            scheduleNext(isBusy(snap));
          })
          .catch(function () {
            if (seq === requestSeq) scheduleNext(isBusy(snap));
          });
      }

      return {
        getSnapshot: function () { return snap; },
        subscribe: function (fn) {
          listeners.push(fn);
          activeSubscribers += 1;
          if (activeSubscribers === 1) pollOnce();
          return function () {
            var idx = listeners.indexOf(fn);
            if (idx >= 0) listeners.splice(idx, 1);
            activeSubscribers = Math.max(0, activeSubscribers - 1);
            if (activeSubscribers === 0) requestSeq += 1;
            if (activeSubscribers === 0 && timer) { clearTimeout(timer); timer = null; }
          };
        },
        poke: pollOnce,
        setRecorderBarMode: function (mode) {
          if (["expanded", "minimized", "hidden"].indexOf(mode) === -1 || snap.recorderBarMode === mode) return;
          snap = Object.assign({}, snap, { recorderBarMode: mode });
          notify();
        },
        started: function (rec) {
          if (rec && rec.meetingId) {
            startWarnings = Array.isArray(rec.warnings) && rec.warnings.length ? rec : null;
            statuses.delete(rec.meetingId);
            snap = Object.assign({}, snap, { recording: rec, recorderBarMode: "expanded" });
            notify();
          }
          pollOnce();
        },
        trackTransfer: function (promise) {
          transfers += 1;
          pollOnce();
          return promise.finally(function () {
            transfers -= 1;
            pollOnce();
          });
        },
        meetingStatus: function (meetingId) {
          var cached = statuses.get(meetingId);
          if (cached && Date.now() < cached.until) return cached.promise;
          var entry = { until: Infinity };
          entry.promise = callRpc(getConnection(), "getMeetingDetail", { meetingId: meetingId })
            .then(function (res) { return res && res.meeting && res.meeting.status; })
            .finally(function () { entry.until = Date.now() + 8000; });
          if (statuses.size >= 100) statuses.delete(statuses.keys().next().value);
          statuses.set(meetingId, entry);
          return entry.promise;
        },
      };
    }

    function useLiveSnapshot(liveStore) {
      var [snap, setSnap] = useState(function () { return liveStore ? liveStore.getSnapshot() : { recording: null, jobs: [] }; });
      useEffect(function () {
        if (!liveStore) return undefined;
        setSnap(liveStore.getSnapshot());
        return liveStore.subscribe(function () { setSnap(liveStore.getSnapshot()); });
      }, [liveStore]);
      return snap;
    }

    // ---- Conversation Event Projection (for conversation.chat.turnTail) ----
    var KNOWN_CARD_KINDS = [AUTH_REQUIRED_KIND, RECORDING_CARD_KIND, MINUTES_CARD_KIND, TODO_DRAFT_KIND];

    function withinRanges(seq, ranges) {
      if (typeof seq !== "number") return false;
      for (var i = 0; i < ranges.length; i++) {
        if (seq >= ranges[i].startSeq && seq <= ranges[i].endSeq) return true;
      }
      return false;
    }

    function callIdentity(event) {
      var d = event && event.data;
      if (!d) return undefined;
      if (d.message && d.message.source && d.message.source.callId) return d.message.source.callId;
      if (d.message && d.message.toolCallId) return d.message.toolCallId;
      return d.callId;
    }

    function isFailedValue(value) {
      if (!value || typeof value !== "object") return false;
      if (value.error != null && value.error !== false) return true;
      if (value.isError) return true;
      if (value.message && isFailedValue(value.message)) return true;
      if (value.result && isFailedValue(value.result)) return true;
      return false;
    }

    function extractToolPayload(value) {
      if (typeof value === "string") {
        if (value.indexOf("echomind-") === -1) return null;
        try {
          return extractToolPayload(JSON.parse(value));
        } catch (_) {
          return null;
        }
      }
      if (!value || typeof value !== "object" || isFailedValue(value)) return null;
      if (typeof value.kind === "string" && KNOWN_CARD_KINDS.indexOf(value.kind) !== -1) return value;
      var keys = ["structuredContent", "value", "result", "message", "output"];
      for (var i = 0; i < keys.length; i++) {
        if (value[keys[i]] != null) {
          var found = extractToolPayload(value[keys[i]]);
          if (found) return found;
        }
      }
      if (Array.isArray(value.content)) {
        for (var j = 0; j < value.content.length; j++) {
          var part = value.content[j];
          if (part && part.type === "text" && typeof part.text === "string") {
            var foundText = extractToolPayload(part.text);
            if (foundText) return foundText;
          }
        }
      }
      if (typeof value.text === "string") {
        return extractToolPayload(value.text);
      }
      return null;
    }

    function initialProjection(turn) {
      return {
        turn: turn,
        calls: new Map(),
        results: new Map(),
        pluginRecords: [],
        invalidated: new Set(),
        replacedRanges: [],
        value: { turn: turn, authRequired: null, recordingCards: [], minutesCards: [], todoDrafts: [], pushedByDraft: {} },
      };
    }

    function rebuildProjectionValue(state) {
      var authRequired = null;
      var recordingCards = [];
      var minutesMap = new Map();
      var draftMap = new Map();
      var pushedByDraft = {};

      function rememberMinutes(payload, seq, callId) {
        if (!payload.meetingId) return;
        var prev = minutesMap.get(payload.meetingId);
        if (prev && prev.seq > seq) return;
        minutesMap.set(payload.meetingId, Object.assign({}, payload, { seq: seq, callId: callId }));
      }

      for (var r = 0; r < state.pluginRecords.length; r++) {
        var rec = state.pluginRecords[r];
        if (rec.type === MINUTES_PRESENTED_RECORD_TYPE && rec.data) {
          // 部分旧记录只有标题和 ID，保留工具结果中的完整纪要。
          var payload = extractToolPayload(rec.data.output) || rec.data;
          if (payload.minutes || payload.kind === MINUTES_CARD_KIND) rememberMinutes(payload, rec.seq, rec.data.callId);
        } else if (isCancelledRecord(rec.type) && rec.data && rec.data.draftId) {
          pushedByDraft[rec.data.draftId] = Object.assign({}, rec.data, { status: "cancelled" });
        } else if (rec.type === TODO_PUSHED_RECORD_TYPE && rec.data && rec.data.draftId) {
          pushedByDraft[rec.data.draftId] = Object.assign({ status: "pushed" }, rec.data);
        } else if (rec.type === TODO_DRAFT_RECORD_TYPE && rec.data && rec.data.draftId && Array.isArray(rec.data.todos)) {
          draftMap.set(rec.data.draftId, Object.assign({ seq: rec.seq }, rec.data));
        }
      }

      state.calls.forEach(function (call, callId) {
        var res = state.results.get(callId);
        if (!res || res.failed || !res.payload || typeof res.payload !== "object") return;
        var p = res.payload;
        if (p.kind === AUTH_REQUIRED_KIND) {
          if (!authRequired || (res.seq || 0) >= (authRequired.seq || 0)) {
            authRequired = Object.assign({ seq: res.seq, callId: callId, toolName: call.name }, p);
          }
        } else if (p.kind === RECORDING_CARD_KIND) {
          recordingCards.push(Object.assign({ seq: res.seq, callId: callId }, p));
        } else if (p.kind === MINUTES_CARD_KIND && p.meetingId) {
          rememberMinutes(p, res.seq, callId);
        } else if (p.kind === TODO_DRAFT_KIND && p.draftId && !draftMap.has(p.draftId)) {
          draftMap.set(p.draftId, Object.assign({ seq: res.seq, callId: callId }, p));
        }
      });

      var bySeq = function (a, b) { return (a.seq || 0) - (b.seq || 0); };
      recordingCards.sort(bySeq);
      var minutesCards = Array.from(minutesMap.values()).sort(bySeq);
      var todoDrafts = Array.from(draftMap.values()).sort(bySeq);

      return Object.assign({}, state, {
        value: {
          turn: state.turn,
          authRequired: authRequired,
          recordingCards: recordingCards,
          minutesCards: minutesCards,
          todoDrafts: todoDrafts,
          pushedByDraft: pushedByDraft,
        },
      });
    }

    function updateProjection(state, event) {
      if (!state || !event || !event.data) return state;
      if (event.data.turn != null && event.data.turn !== state.turn) return state;

      if (event.surfaceOp && event.surfaceOp.op === "replace") {
        var startSeq = event.surfaceOp.startSeq;
        var endSeq = event.surfaceOp.endSeq;
        if (typeof startSeq !== "number" || typeof endSeq !== "number" || startSeq > endSeq) return state;
        var range = { startSeq: startSeq, endSeq: endSeq };
        var invalidated = new Set(state.invalidated);
        state.calls.forEach(function (call, id) {
          var res = state.results.get(id);
          if (withinRanges(call.callSeq, [range]) || (res && withinRanges(res.seq, [range]))) {
            invalidated.add(id);
          }
        });
        var nextCalls = new Map();
        state.calls.forEach(function (v, k) { if (!invalidated.has(k)) nextCalls.set(k, v); });
        var nextResults = new Map();
        state.results.forEach(function (v, k) { if (!invalidated.has(k)) nextResults.set(k, v); });
        var nextRecords = state.pluginRecords.filter(function (rec) {
          return !withinRanges(rec.seq, [range]) && !withinRanges(rec.data && rec.data.callSeq, [range]);
        });
        return rebuildProjectionValue(Object.assign({}, state, {
          calls: nextCalls,
          results: nextResults,
          pluginRecords: nextRecords,
          invalidated: invalidated,
          replacedRanges: state.replacedRanges.concat([range]),
        }));
      }

      if (isRecordType(event.type)) {
        if (withinRanges(event.seq, state.replacedRanges) || withinRanges(event.data && event.data.callSeq, state.replacedRanges)) {
          return state;
        }
        for (var r = 0; r < state.pluginRecords.length; r++) {
          if (state.pluginRecords[r].seq === event.seq && state.pluginRecords[r].type === event.type) return state;
        }
        return rebuildProjectionValue(Object.assign({}, state, {
          pluginRecords: state.pluginRecords.concat([{ type: event.type, seq: event.seq, data: event.data }]),
        }));
      }

      if (event.type === "tool/call") {
        var callData = event.data || {};
        var name = callData.name;
        var cid = callData.callId;
        if (
          typeof name !== "string" || !name ||
          typeof cid !== "string" || !cid ||
          state.calls.has(cid) || state.invalidated.has(cid) ||
          withinRanges(event.seq, state.replacedRanges)
        ) {
          return state;
        }
        var calls = new Map(state.calls);
        calls.set(cid, { name: name, callSeq: event.seq });
        return rebuildProjectionValue(Object.assign({}, state, { calls: calls }));
      }

      if (event.type !== "tool/result" || (event.surfaceOp != null && event.surfaceOp !== "append")) return state;
      var resCallId = callIdentity(event);
      var callItem = resCallId ? state.calls.get(resCallId) : null;
      if (!callItem || state.results.has(resCallId) || state.invalidated.has(resCallId)) return state;
      if (withinRanges(event.seq, state.replacedRanges) || withinRanges(callItem.callSeq, state.replacedRanges)) return state;
      if (typeof event.seq === "number" && typeof callItem.callSeq === "number" && event.seq <= callItem.callSeq) return state;

      var failed = isFailedValue(event.data);
      var payload = failed ? null : extractToolPayload(event.data);
      var results = new Map(state.results);
      results.set(resCallId, { seq: event.seq, failed: failed, payload: payload });
      return rebuildProjectionValue(Object.assign({}, state, { results: results }));
    }

    var eventDefinition = {
      kind: KEY,
      match: function (event) {
        if (!event || !event.data || event.data.turn == null) return null;
        if (event.type === "tool/call" && typeof event.data.name === "string" && event.data.name) {
          return { id: String(event.data.turn), role: "start" };
        }
        if (
          event.type === "tool/result" ||
          isRecordType(event.type) ||
          (event.surfaceOp && event.surfaceOp.op === "replace")
        ) {
          return { id: String(event.data.turn), role: "start" };
        }
        return null;
      },
      start: function (_context, match) {
        return updateProjection(initialProjection(match.event.data.turn), match.event);
      },
      update: function (context, match) {
        return updateProjection(context.state, match.event);
      },
      buildLocationData: function (context, scope, previous) {
        var st = context.state;
        if (scope !== "turn" || !st) return null;
        if (previous && previous.kind === "turn" && previous.turn === st.turn && previous.value === st.value) {
          return previous;
        }
        return { kind: "turn", turn: st.turn, key: KEY, value: st.value };
      },
    };

    // ---- Modal Primitive ----
    var dialogCounter = 0;

    function Modal(props) {
      var ref = useRef(null);
      var idRef = useRef("");
      if (!idRef.current) { dialogCounter += 1; idRef.current = "emu-dlg-" + dialogCounter; }
      useEffect(function () {
        var el = ref.current;
        if (el && typeof el.showModal === "function" && !el.open) {
          try { el.showModal(); } catch (_) { try { el.setAttribute("open", ""); } catch (__) {} }
        }
        return function () {
          if (el && el.open && typeof el.close === "function") {
            try { el.close(); } catch (_) {}
          }
        };
      }, []);

      return h("dialog", {
        ref: ref,
        className: "emu emu-modal" + (props.large ? " emu-modal-lg" : ""),
        "aria-labelledby": idRef.current + "-title",
        onCancel: function (e) { e.preventDefault(); if (props.onClose) props.onClose(); },
        onKeyDown: function (e) { e.stopPropagation(); },
        onClick: function (e) {
          e.stopPropagation();
          if (props.dismissOnBackdrop && e.target === e.currentTarget && props.onClose) props.onClose();
        },
      },
        h("style", null, UI_CSS),
        h("div", { className: "emu-modal-head" },
          h("h2", { id: idRef.current + "-title", className: "emu-modal-title" }, props.title),
          h("button", { type: "button", className: "emu-icon-btn", "aria-label": "关闭", disabled: !props.onClose, onClick: props.onClose }, "✕"),
        ),
        h("div", { className: "emu-modal-body" }, props.body),
        props.footer ? h("div", { className: "emu-modal-foot" }, props.footer) : null,
      );
    }

    // ---- Feishu Browser Authorization Dialog (mirrors contract-sure & salesforge UX) ----
    function AuthorizeDialog(props) {
      var conn = serviceOf(props.services, "connection");
      var initCode = (props.initialJoinCode || "").toUpperCase();
      var [joinCode, setJoinCode] = useState(initCode);
      var [phase, setPhase] = useState("input"); // input | starting | waiting | approved | error
      var [authData, setAuthData] = useState(null);
      var [error, setError] = useState("");
      var [approvedAccount, setApprovedAccount] = useState(null);
      var reqIdRef = useRef("");
      var timerRef = useRef(null);
      var closedRef = useRef(false);
      var expiryRef = useRef(null);
      var expiresAtRef = useRef(0);
      var [opened, setOpened] = useState(false);

      function endRequest(cancel) {
        clearTimeout(timerRef.current);
        clearTimeout(expiryRef.current);
        var id = reqIdRef.current;
        reqIdRef.current = "";
        if (cancel && id) callRpc(conn, "cancelAuthorization", { requestId: id }).catch(noop);
      }

      useEffect(function () {
        closedRef.current = false;
        return function () {
          closedRef.current = true;
          endRequest(true);
        };
      }, []);

      function failAuth(message) {
        endRequest(true);
        setPhase("error");
        setError(message);
      }

      function pollNext(requestId, intervalMs, failures) {
        timerRef.current = setTimeout(function () {
          if (closedRef.current || reqIdRef.current !== requestId) return;
          if (Date.now() >= expiresAtRef.current) return failAuth("本次授权已过期，请重新发起授权。");
          callRpc(conn, "pollAuthorization", { requestId: requestId })
            .then(function (res) {
              if (closedRef.current || reqIdRef.current !== requestId) return;
              if (res.status === "pending") {
                pollNext(requestId, intervalMs, 0);
              } else if (res.status === "approved") {
                endRequest(false);
                setApprovedAccount(res.account || null);
                setPhase("approved");
                if (props.store) props.store.refresh(true).catch(noop);
                if (props.onApproved) props.onApproved(res.account || null);
              } else {
                failAuth(res.message || (res.status === "denied" ? "你取消了飞书授权。" : "本次授权已过期，请重试。"));
              }
            })
            .catch(function () {
              if (closedRef.current || reqIdRef.current !== requestId) return;
              if (failures >= 4) return failAuth("连续 5 次无法获取授权结果，请检查网络后重试。");
              pollNext(requestId, intervalMs, failures + 1);
            });
        }, Math.min(intervalMs * Math.pow(2, failures), 6000));
      }

      function beginAuth() {
        setPhase("starting");
        setError("");
        callRpc(conn, "startAuthorization", { joinCode: joinCode.trim().toUpperCase() })
          .then(function (res) {
            if (closedRef.current) {
              callRpc(conn, "cancelAuthorization", { requestId: res.requestId }).catch(noop);
              return;
            }
            reqIdRef.current = res.requestId;
            var url = res.verifyUrl || res.authorizeUrl;
            if (!isHttpUrl(url) || !res.requestId) return failAuth("未取得有效的飞书授权链接，请重试。");
            var expires = typeof res.expiresAt === "number" ? res.expiresAt : Date.parse(res.expiresAt);
            var remaining = Number.isFinite(expires) ? expires - Date.now() : 300000;
            var expired = function () { failAuth("本次授权已过期，请重新发起授权。"); };
            if (remaining <= 0) return expired();
            expiresAtRef.current = Date.now() + remaining;
            expiryRef.current = setTimeout(expired, remaining);
            setAuthData(Object.assign({}, res, { verifyUrl: url }));
            setPhase("waiting");
            setOpened(openExternal(url));
            pollNext(res.requestId, res.pollIntervalMs || 1500, 0);
          })
          .catch(function (err) {
            if (closedRef.current) return;
            setPhase("error");
            setError(errorText(err, "发起飞书授权失败，请检查服务器地址和公司加入码。"));
          });
      }

      function handleClose() {
        closedRef.current = true;
        endRequest(true);
        if (props.onClose) props.onClose();
      }

      var body;
      var footer;

      if (phase === "approved") {
        body = h("div", { className: "emu-stack" },
          h("p", { className: "emu-note emu-note-ok", role: "status" },
            "已成功连接飞书账户" + (approvedAccount && approvedAccount.name ? "「" + approvedAccount.name + "」" : "") +
            (approvedAccount && approvedAccount.companyName ? "（" + approvedAccount.companyName + "）" : "") + "。"),
        );
        footer = h("button", { type: "button", className: "emu-btn emu-btn-primary", onClick: handleClose }, "完成");
      } else if (phase === "waiting" && authData) {
        body = h("div", { className: "emu-stack" },
          h("p", { style: { margin: 0 } },
            (opened ? "已打开浏览器前往飞书授权" : "如果浏览器没有自动打开，请点击下方链接或复制地址前往飞书授权") + (authData.companyName ? "（" + authData.companyName + "）" : "") +
            "，请在浏览器中点击「允许」，完成后这里会自动更新。"),
          !opened ? h("input", { className: "emu-input", readOnly: true, "aria-label": "飞书授权地址", value: authData.verifyUrl, onFocus: function (e) { e.target.select(); } }) : null,
          h("div", { className: "emu-row" },
            h("a", { href: authData.verifyUrl, target: "_blank", rel: "noopener noreferrer" }, "打开飞书授权页"),
            h("span", { className: "emu-sub" }, "正在等待浏览器授权回调…"),
          ),
        );
        footer = h("button", { type: "button", className: "emu-btn emu-btn-outline", onClick: handleClose }, "取消");
      } else {
        body = h("div", { className: "emu-stack" },
          error ? h("p", { className: "emu-note emu-note-err", role: "alert" }, error) : null,
          h("div", { className: "emu-field" },
            h("label", { className: "emu-label", htmlFor: "emu-joincode" }, "公司加入码（6 位，默认公司可留空）"),
            h("input", {
              id: "emu-joincode",
              className: "emu-input emu-mono",
              type: "text",
              maxLength: 16,
              placeholder: "例如 ABC123（留空则使用默认公司）",
              value: joinCode,
              disabled: phase === "starting",
              onChange: function (e) {
                setJoinCode(e.target.value);
                if (props.onJoinCodeChange) props.onJoinCodeChange(e.target.value);
              },
            }),
          ),
          h("p", { className: "emu-sub", style: { margin: 0 } }, "将打开系统浏览器完成飞书 OAuth 授权，会话令牌仅保存在小智办公凭据库，界面不接触明文密钥。"),
        );
        footer = h("div", { className: "emu-row emu-row-end" },
          h("button", { type: "button", className: "emu-btn emu-btn-outline", onClick: handleClose }, "取消"),
          h("button", { type: "button", className: "emu-btn emu-btn-primary", disabled: phase === "starting", onClick: beginAuth },
            phase === "starting" ? "正在发起…" : phase === "error" ? "重试授权" : "前往飞书授权"),
        );
      }

      return h(Modal, { title: "连接 EchoMind 飞书账户", body: body, footer: footer, onClose: handleClose });
    }

    // ---- Dual-Track Audio Level Meter (18 steps, mirrors Recorder.tsx) ----
    function LevelMeter(props) {
      var db = typeof props.db === "number" ? props.db : -90;
      var level = Math.max(0, Math.min(1, (db + 60) / 54));
      var lit = Math.round(level * 18);
      var bars = [];
      for (var i = 0; i < 18; i++) {
        var cls = "emu-meter-bar";
        if (i < lit) cls += i >= 15 ? " emu-meter-bar-peak" : " emu-meter-bar-on";
        bars.push(h("span", { key: String(i), className: cls }));
      }
      return h("div", null,
        h("div", { className: "emu-row", style: { justifyContent: "space-between", fontSize: "11.5px", color: "var(--emu-muted)" } },
          h("span", null, props.label),
          h("span", { className: "emu-mono" }, db <= -89 ? "—" : Math.round(db) + " dB"),
        ),
        h("div", { className: "emu-meter-bars", role: "meter", "aria-label": props.label + "音量", "aria-valuenow": Math.round(db) }, bars),
      );
    }

    // ---- Full Meeting Detail & Synced Audio Playback Modal ----
    var MEETING_STATUS_LABELS = {
      waiting_binary: "等待安装组件",
      waiting_models: "等待下载语音模型",
      waiting_auth: "等待连接飞书",
      recording: "录音中",
      transcribing: "转写中",
      review: "待确认待办",
      ready: "已生成",
      pushed: "已推送飞书",
      failed: "处理失败",
    };
    var TRANSCRIPT_PAGE_SIZE = 200;
    var MARK_NEAR_MS = 10000; // 重点标记离关联句子超过这么久，就按打点时刻播放
    var POINT_SECTIONS = [
      { key: "conclusions", title: "结论" },
      { key: "decisions", title: "决定" },
      { key: "openQuestions", title: "待议问题" },
    ];

    function formatDateTime(iso) {
      if (!iso) return "";
      var d = new Date(iso);
      if (isNaN(d.getTime())) return "";
      var pad = function (n) { return n < 10 ? "0" + n : String(n); };
      return (d.getMonth() + 1) + "月" + d.getDate() + "日 " + pad(d.getHours()) + ":" + pad(d.getMinutes());
    }

    function copyPoints(list) {
      return (Array.isArray(list) ? list : []).map(function (p) {
        return { text: String((p && p.text) || ""), evidence: Array.isArray(p && p.evidence) ? p.evidence.slice() : [] };
      });
    }

    function minutesDraftOf(meeting) {
      var m = (meeting && meeting.minutes) || {};
      return {
        title: String((meeting && meeting.title) || ""),
        overview: String(m.overview || ""),
        chapters: (Array.isArray(m.chapters) ? m.chapters : []).map(function (c) {
          return { id: c.id, title: String(c.title || ""), summary: String(c.summary || ""), start: c.start };
        }),
        conclusions: copyPoints(m.conclusions),
        decisions: copyPoints(m.decisions),
        openQuestions: copyPoints(m.openQuestions),
      };
    }

    function projectDraft(draft) {
      var points = function (list) {
        return list.map(function (p) { return { text: p.text, evidence: p.evidence }; });
      };
      return {
        title: draft.title,
        overview: draft.overview,
        chapters: draft.chapters.map(function (c) { return { id: c.id, title: c.title, summary: c.summary }; }),
        conclusions: points(draft.conclusions),
        decisions: points(draft.decisions),
        openQuestions: points(draft.openQuestions),
      };
    }

    /** 只提交和打开编辑器时相比改过的部分，没动的部分（含它们的出处）保持原样；议题只提交改过的那几项、改过的字段。 */
    function minutesPatchOf(draft, base) {
      var next = projectDraft(draft);
      var prev = base ? projectDraft(base) : null;
      var patch = {};
      Object.keys(next).forEach(function (key) {
        if (key === "chapters" && prev) {
          var prevById = {};
          prev.chapters.forEach(function (c) { prevById[c.id] = c; });
          var changed = [];
          next.chapters.forEach(function (c) {
            var p = prevById[c.id];
            var edit = { id: c.id };
            if (!p || p.title !== c.title) edit.title = c.title;
            if (!p || p.summary !== c.summary) edit.summary = c.summary;
            if (Object.keys(edit).length > 1) changed.push(edit);
          });
          if (changed.length > 0) patch.chapters = changed;
          return;
        }
        if (!prev || JSON.stringify(next[key]) !== JSON.stringify(prev[key])) patch[key] = next[key];
      });
      return patch;
    }

    // 已推送行完整回传供宿主核对。草稿只提交可编辑字段，新建行由宿主生成编号。
    function todoDraftOf(todo) {
      if (todo.feishuTaskId) return todo;
      var row = {
        title: todo.title || "",
        detail: todo.detail || "",
        ownerPersonId: todo.ownerPersonId || null,
        ownerMention: todo.ownerMention || null,
        external: !!todo.external,
        due: todo.due || null,
      };
      if (todo.id) row.id = todo.id;
      return row;
    }

    function segDomId(meetingId, segId) {
      return "emu-seg-" + String(meetingId || "") + "-" + String(segId || "");
    }

    // 通讯录按当前账户隔离，远端请求独立于本地会议和音频。
    function useDirectory(conn, accountState, disabled) {
      var accountId = accountState && accountState.activeAccountId;
      var [cache, setCache] = useState(null);
      useEffect(function () {
        var current = true;
        setCache(null);
        if (disabled || (accountState !== undefined && !accountId)) return;
        callRpc(conn, "listDirectory", { refresh: false })
          .then(function (res) {
            if (current) setCache({ accountId: accountId, people: Array.isArray(res && res.people) ? res.people : [] });
          })
          .catch(noop);
        return function () { current = false; };
      }, [accountId, disabled]);
      return cache && cache.accountId === accountId ? cache.people : [];
    }

    function deletionNotice(res) {
      return h("p", { className: "emu-note " + (res.warning ? "emu-note-warn" : "emu-note-ok"), role: res.warning ? "alert" : "status" },
        res.warning || "本机会议已删除。");
    }

    // 列表和详情共用同一套内联确认。切换会议或关闭页面时，旧请求不能关闭新弹窗。
    function useMeetingDeletion(conn, onDeleted, scopeId) {
      var [confirmId, setConfirmId] = useState("");
      var [deleting, setDeleting] = useState(false);
      var [failure, setFailure] = useState("");
      var pending = useRef(null);
      useEffect(function () {
        setConfirmId("");
        setDeleting(false);
        setFailure("");
        return function () { pending.current = null; };
      }, [scopeId]);

      function ask(id) {
        if (pending.current) return;
        setConfirmId(id);
        setFailure("");
      }

      function remove(id) {
        if (pending.current || confirmId !== id) return;
        setDeleting(true);
        setFailure("");
        var request = callRpc(conn, "deleteMeeting", { meetingId: id });
        pending.current = request;
        request.then(function (res) {
          if (request !== pending.current) return;
          if (!res || !res.ok || res.meetingId !== id) throw new Error("删除会议失败，请刷新后重试。");
          setConfirmId("");
          onDeleted(id, res);
        }).catch(function (err) {
          if (request === pending.current) setFailure(errorText(err, "删除会议失败，请重试。"));
        }).finally(function () {
          if (request !== pending.current) return;
          pending.current = null;
          setDeleting(false);
        });
      }

      function confirmation(id, disabled) {
        if (confirmId !== id) return null;
        return h("div", { className: "emu-note emu-note-warn", style: { width: "100%" } },
          h("div", null, "确定删除这场会议吗？将永久删除本机录音、逐字稿与纪要（已推送到飞书的任务不受影响）。"),
          failure && scopeId ? h("p", { className: "emu-note emu-note-err", role: "alert" }, failure) : null,
          h("div", { className: "emu-row emu-row-end", style: { marginTop: "6px" } },
            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", disabled: deleting, onClick: function () { ask(""); } }, "取消"),
            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline emu-btn-danger", disabled: deleting || disabled, onClick: function () { remove(id); } },
              deleting ? "正在删除…" : "确认删除"),
          ),
        );
      }
      return { ask: ask, failure: failure, confirmId: confirmId, deleting: deleting, confirmation: confirmation };
    }

    function duplicateNotice(hit) {
      return h("div", { className: "emu-note emu-note-warn" },
        "和已推送的飞书任务「" + (hit.title || "") + "」很像，已默认不勾选；确认是新事项再勾上。");
    }

    function isActiveMeeting(live, id) {
      return !!(live.recording && live.recording.meetingId === id)
        || (live.jobs || []).some(function (job) { return job.meetingId === id && !job.error && !waitingReason(job); });
    }

    function MeetingDetailModal(props) {
      var live = useLiveSnapshot(props.liveStore);
      var conn = serviceOf(props.services, "connection");
      var meetingId = props.meetingId;
      var [detail, setDetail] = useState(null);
      var accountState = useStoreSnapshot(props.store, 10000).state;
      var directory = useDirectory(conn, props.store ? accountState : undefined, false);
      var [transcript, setTranscript] = useState(null);
      var [playback, setPlayback] = useState(null);
      var [fallbackAudioUrl, setFallbackAudioUrl] = useState("");
      var [tab, setTab] = useState(props.initialTab || "minutes"); // minutes | transcript
      var [activeSegId, setActiveSegId] = useState(props.initialSegmentId || "");
      var [scrollSeq, setScrollSeq] = useState(0); // 每次跳到某句话加一：只在跳转时滚动，加载更多不把视图拉回去
      var [searchKw, setSearchKw] = useState("");
      var [appliedKw, setAppliedKw] = useState("");
      var [speakerFilter, setSpeakerFilter] = useState("");
      var [pageBusy, setPageBusy] = useState(false);
      var [rate, setRate] = useState(1);
      var [loading, setLoading] = useState(true);
      var [error, setError] = useState("");
      var [notice, setNotice] = useState("");
      var [editingSpeaker, setEditingSpeaker] = useState(null);
      var [savingSpeaker, setSavingSpeaker] = useState(false);
      var [renamePersonId, setRenamePersonId] = useState("");
      var [renameLabel, setRenameLabel] = useState("");
      var [rememberVoice, setRememberVoice] = useState(false);
      var [editing, setEditing] = useState(false);
      var [draft, setDraft] = useState(null);
      var [saving, setSaving] = useState(false);
      var [confirmRegen, setConfirmRegen] = useState(false);
      var [draftBase, setDraftBase] = useState(null); // { revision, snapshot }：打开编辑器那一刻的纪要
      var [todoDraft, setTodoDraft] = useState(null);
      var [todoDraftBase, setTodoDraftBase] = useState(null);
      var [savingTodos, setSavingTodos] = useState(false);
      var [todoError, setTodoError] = useState("");
      var [todoSelection, setTodoSelection] = useState(function () { return new Map(); });
      var [pushingTodos, setPushingTodos] = useState(false);
      var deletion = useMeetingDeletion(conn, function (id, res) {
        if (props.onDeleted) props.onDeleted(id, res);
        if (props.onClose) props.onClose();
      }, meetingId);
      var deleting = deletion.deleting;
      var editingTodos = todoDraft !== null;
      var writeBusy = pushingTodos || deleting || savingSpeaker;
      var editingBlocked = writeBusy || !!deletion.confirmId;
      var [speakerSel, setSpeakerSel] = useState(""); // 下拉框当前选的说话人（筛选结果回来前就生效）
      var audioRef = useRef(null);
      var playbackRef = useRef(null);
      var pageSeqRef = useRef(0);
      var navSeqRef = useRef(0); // 每次跳转播放递增：较早发出的跨页定位、音频切片回来时不再抢播放位置
      var mountedRef = useRef(true);
      var blobUrlRef = useRef("");
      var sliceRef = useRef(null);
      var seekRef = useRef(null);
      var [audioNote, setAudioNote] = useState("");
      var timersRef = useRef([]);
      var loadSeqRef = useRef(0);
      var refreshSeqRef = useRef(0);

      useEffect(function () {
        setEditingSpeaker(null);
        setRenamePersonId("");
        setRenameLabel("");
        setRememberVoice(false);
      }, [accountState && accountState.activeAccountId]);

      function later(fn, ms) {
        var t = setTimeout(function () {
          timersRef.current = timersRef.current.filter(function (x) { return x !== t; });
          if (mountedRef.current) fn();
        }, ms);
        timersRef.current.push(t);
      }

      function releaseBlobUrl() {
        if (blobUrlRef.current && typeof URL !== "undefined" && URL.revokeObjectURL) {
          try { URL.revokeObjectURL(blobUrlRef.current); } catch (_) {}
        }
        blobUrlRef.current = "";
      }

      /** 逐字稿翻页、筛选、定位共用：只采用最后一次请求的结果，先发出去的慢请求回来也不覆盖。 */
      function runPageRequest(promise, onPage, failText) {
        var seq = ++pageSeqRef.current;
        setPageBusy(true);
        return promise
          .then(function (page) { if (seq === pageSeqRef.current) onPage(page); })
          .catch(function (err) { if (seq === pageSeqRef.current) setError(errorText(err, failText)); })
          .finally(function () { if (seq === pageSeqRef.current) setPageBusy(false); });
      }

      function fetchPage(opts) {
        var o = opts || {};
        return callRpc(conn, "getTranscriptPage", {
          meetingId: meetingId,
          offset: o.offset || 0,
          limit: o.limit || TRANSCRIPT_PAGE_SIZE,
          speakerId: o.speakerId || "",
          keyword: o.keyword || "",
          aroundSegmentId: o.aroundSegmentId || "",
        });
      }

      function reloadDetail() {
        // 保存后可以立即继续编辑，前一次保存触发的慢刷新不能覆盖后一次的结果。
        var openLoadSeq = loadSeqRef.current;
        var targetId = meetingId;
        var seq = ++refreshSeqRef.current;
        function stale() {
          return openLoadSeq !== loadSeqRef.current || seq !== refreshSeqRef.current || !mountedRef.current;
        }
        return callRpc(conn, "getMeetingDetail", { meetingId: targetId })
          .then(function (res) {
            if (stale() || (res.meeting.id && res.meeting.id !== targetId)) return;
            setDetail(res);
            return res;
          })
          .catch(function (err) {
            if (!stale()) setError(errorText(err, "刷新会议详情失败。"));
          });
      }

      function initialLoad() {
        var seq = ++loadSeqRef.current;
        setLoading(true);
        setError("");
        var focusId = props.initialSegmentId || "";
        Promise.all([
          callRpc(conn, "getMeetingDetail", { meetingId: meetingId }),
          fetchPage({ offset: 0, aroundSegmentId: focusId }).catch(function () { return null; }),
          callRpc(conn, "getPlaybackInfo", { meetingId: meetingId }).catch(function () { return null; }),
        ]).then(function (arr) {
          if (seq !== loadSeqRef.current) return;
          setDetail(arr[0]);
          setTranscript(arr[1]);
          setPlayback(arr[2]);
          playbackRef.current = arr[2];
          if (!arr[2] || !arr[2].url) {
            if (arr[0] && arr[0].meeting && arr[0].meeting.hasAudio) loadSlice(0, navSeqRef.current, false);
          }
          setLoading(false);
          // 从纪要卡片的出处点进来：等播放器挂上后跳到那句话。
          var segs = (arr[1] && arr[1].segments) || [];
          var target = focusId ? segs.find(function (s) { return s.id === focusId; }) : null;
          if (target) {
            // 这 60ms 里用户要是已经点了别的句子，就不再跳回入口那句。
            var entryNav = navSeqRef.current;
            later(function () {
              if (entryNav !== navSeqRef.current) return;
              seekToMs(target.start, target.id);
            }, 60);
          }
        }).catch(function (err) {
          if (seq !== loadSeqRef.current) return;
          setError(errorText(err, "加载会议详情失败。"));
          setLoading(false);
        });
      }

      useEffect(function () {
        mountedRef.current = true;
        setEditing(false);
        setDraft(null);
        setDraftBase(null);
        setSaving(false);
        setEditingSpeaker(null);
        setSavingSpeaker(false);
        setPushingTodos(false);
        setTodoSelection(new Map());
        setConfirmRegen(false);
        setNotice("");
        closeTodoEditor();
        setSavingTodos(false);
        setFallbackAudioUrl("");
        setAudioNote("");
        sliceRef.current = null;
        seekRef.current = null;
        initialLoad();
        return function () {
          mountedRef.current = false;
          loadSeqRef.current += 1;
          refreshSeqRef.current += 1;
          navSeqRef.current += 1;
          timersRef.current.forEach(function (t) { clearTimeout(t); });
          timersRef.current = [];
          releaseBlobUrl();
        };
      }, [meetingId]);

      // 跳到某句话（或切回逐字稿页）后把它滚到视野中间；翻页加载更多时不动，免得打断连续阅读。
      useEffect(function () {
        if (!activeSegId || tab !== "transcript" || typeof document === "undefined") return;
        var el = document.getElementById(segDomId(meetingId, activeSegId));
        if (el && typeof el.scrollIntoView === "function") {
          try { el.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (_) {}
        }
      }, [scrollSeq, tab]);

      function seekToMs(ms, segId) {
        var nav = ++navSeqRef.current;
        if (segId) {
          setActiveSegId(segId);
          setScrollSeq(function (n) { return n + 1; });
        }
        var audio = audioRef.current;
        var info = playbackRef.current;
        if (audio && info && info.url && !sliceRef.current) {
          seekRef.current = { nav: nav, ms: ms };
          try {
            audio.currentTime = Math.max(0, (Number(ms) || 0) / 1000);
            audio.playbackRate = rate;
            Promise.resolve(audio.play()).then(function () {
              if (nav === navSeqRef.current) seekRef.current = null;
            }).catch(function () { loadSlice(ms, nav, true); });
            return;
          } catch (_) {}
        }
        loadSlice(ms, nav, true);
      }

      // play() 拒绝与 audio.error 可能同时发生，同一次跳转只取一次切片。
      function loadSlice(ms, nav, autoplay) {
        if (!mountedRef.current || nav !== navSeqRef.current) return;
        if (sliceRef.current && sliceRef.current.nav === nav) return;
        sliceRef.current = { nav: nav, autoplay: autoplay };
        setAudioNote("正在读取本地音频片段…");
        callRpc(conn, "getAudioSlice", { meetingId: meetingId, startMs: ms || 0, durationMs: 30000 })
          .then(function (slice) {
            if (nav !== navSeqRef.current || !mountedRef.current) return;
            if (!slice || !slice.base64) throw new Error("未取得本地音频片段。");
            var bin = atob(slice.base64);
            var bytes = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            var blobUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
            releaseBlobUrl();
            blobUrlRef.current = blobUrl;
            setFallbackAudioUrl(blobUrl);
            setAudioNote("正在使用本地音频片段（最多 30 秒），点击逐字稿可切换位置。");
          })
          .catch(function () {
            if (mountedRef.current && nav === navSeqRef.current) setAudioNote("无法读取本地音频，请点击逐字稿重试。");
          });
      }

      useEffect(function () {
        var slice = sliceRef.current;
        var audio = audioRef.current;
        if (!fallbackAudioUrl || !audio || !slice || slice.nav !== navSeqRef.current) return;
        audio.playbackRate = rate;
        if (slice.autoplay) {
          Promise.resolve().then(function () { return audio.play(); }).catch(function () {
            if (mountedRef.current && slice.nav === navSeqRef.current) setAudioNote("片段已加载，请点击播放。");
          });
        }
      }, [fallbackAudioUrl]);

      function handleAudioError(e) {
        if (fallbackAudioUrl) {
          setAudioNote("本地音频片段播放失败，请点击逐字稿重试。");
          return;
        }
        var audio = e.currentTarget;
        var seek = seekRef.current;
        loadSlice(seek ? seek.ms : Math.round((audio.currentTime || 0) * 1000),
          seek ? seek.nav : navSeqRef.current, !!seek || !audio.paused);
      }

      /**
       * 从哪里开始播：一般从句首播。重点标记（markMs）离关联的那句话超过 10 秒（比如打在长时间静默里）时，
       * 按打点时刻播，句子只用来翻页和高亮。
       */
      function playFromMs(seg, markMs) {
        if (markMs == null) return seg.start;
        var start = Number(seg.start);
        var end = Number(seg.end);
        if (markMs > end + MARK_NEAR_MS || markMs < start - MARK_NEAR_MS) return markMs;
        return seg.start;
      }

      /** 出处、重点标记来自会议详情；详情和逐字稿不是同一版时（期间重新分离过），旧编号可能对应别的句子。 */
      function citationsOutdated() {
        // 作废还在路上的跨页定位和音频切片：提示「已更新」之后不能再跳到旧句子开始播放。
        navSeqRef.current += 1;
        setNotice("逐字稿已经更新（可能重新区分过说话人），原来的出处可能对应别的句子，已刷新会议详情，请重新点出处。");
        setActiveSegId("");
        setSpeakerFilter("");
        setSpeakerSel("");
        setAppliedKw("");
        setSearchKw("");
        applyFilters("", "", true);
        reloadDetail();
      }

      /** 跳到某句话：当前页里有就直接播；没有就清掉筛选，翻到包含它的那一页再播。 */
      function jumpToSegment(segId, fallbackMs, markMs) {
        setTab("transcript");
        // 出处属于详情加载时的那版逐字稿（旧详情没有版本号时退回当前分页的版本）。
        var srcRevision = (detail && detail.meeting && detail.meeting.transcriptRevision) || (transcript && transcript.revision) || "";
        if (segId && srcRevision && transcript && transcript.revision && transcript.revision !== srcRevision) {
          citationsOutdated();
          return;
        }
        var segs = (transcript && transcript.segments) || [];
        var hit = segId ? segs.find(function (s) { return s.id === segId; }) : null;
        if (hit) {
          seekToMs(playFromMs(hit, markMs), hit.id);
          return;
        }
        if (!segId) {
          if (fallbackMs != null) seekToMs(fallbackMs, "");
          return;
        }
        var nav = ++navSeqRef.current;
        runPageRequest(fetchPage({ aroundSegmentId: segId }), function (page) {
          // 等这一页的时候用户已经点了别的句子：不再换页、不抢播放位置。
          if (nav !== navSeqRef.current) return;
          // 新版里同一个编号可能是别人说的另一句话：不跳，刷新详情让用户从新纪要里重新点。
          if (page && page.revision && srcRevision && page.revision !== srcRevision) {
            citationsOutdated();
            return;
          }
          setSpeakerFilter("");
          setSpeakerSel("");
          setAppliedKw("");
          setSearchKw("");
          setTranscript(page);
          var found = ((page && page.segments) || []).find(function (s) { return s.id === segId; });
          if (found) seekToMs(playFromMs(found, markMs), found.id);
          else if (fallbackMs != null) seekToMs(fallbackMs, "");
        }, "定位逐字稿失败。");
      }

      /** quiet：由版本变化触发的重载，提示和刷新详情已经做过。 */
      function applyFilters(keyword, speakerId, quiet) {
        var baseRevision = transcript && transcript.revision;
        // 下拉框里的说话人来自会议详情：所选编号属于详情那一版逐字稿（详情没有版本号时退回已加载分页的版本）。
        var speakerRevision = (detail && detail.meeting && detail.meeting.transcriptRevision) || baseRevision;
        runPageRequest(fetchPage({ offset: 0, keyword: keyword, speakerId: speakerId }), function (page) {
          var changed = !!(page && page.revision && baseRevision && page.revision !== baseRevision);
          // 版本变了就不能拿旧编号筛新版（新版里同一个编号可能是另一个人），清掉说话人只按关键词重查。
          if (speakerId && page && page.revision && speakerRevision && page.revision !== speakerRevision) {
            transcriptChanged(page, speakerRevision, keyword);
            return;
          }
          setAppliedKw(keyword);
          setSpeakerFilter(speakerId);
          setTranscript(page);
          // 换了版本：旧版里选中的句子编号在新版里可能是另一句，不再高亮。
          if (changed) setActiveSegId("");
          if (changed && !quiet) {
            setNotice("逐字稿已经更新（可能重新区分过说话人），已按新版重新加载。");
            reloadDetail();
          }
        }, "搜索逐字稿失败。");
      }

      /** 已加载的分页属于旧版逐字稿（期间重新分离过说话人）：不再拼接，按关键词从头重新加载。 */
      function transcriptChanged(page, baseRevision, keyword) {
        if (!page || !page.revision || !baseRevision || page.revision === baseRevision) return false;
        // 重新分离后说话人编号会重排，旧的说话人筛选可能指向别人或已不存在：清掉，只保留关键词。
        setNotice("逐字稿已经更新（可能重新区分过说话人），已重新加载，说话人筛选已清除。");
        setActiveSegId("");
        setSpeakerSel("");
        applyFilters(keyword != null ? keyword : appliedKw, "", true);
        reloadDetail();
        return true;
      }

      function loadMore() {
        if (!transcript || transcript.nextOffset == null || pageBusy) return;
        var baseRevision = transcript.revision;
        runPageRequest(fetchPage({ offset: transcript.nextOffset, keyword: appliedKw, speakerId: speakerFilter }), function (page) {
          if (!page) return;
          if (transcriptChanged(page, baseRevision)) return;
          setTranscript(function (prev) {
            var base = prev || page;
            return Object.assign({}, page, {
              offset: base.offset,
              segments: ((base && base.segments) || []).concat(page.segments || []),
            });
          });
        }, "加载逐字稿失败。");
      }

      function loadEarlier() {
        if (!transcript || !transcript.offset || pageBusy) return;
        var newOffset = Math.max(0, transcript.offset - TRANSCRIPT_PAGE_SIZE);
        var count = transcript.offset - newOffset;
        var baseRevision = transcript.revision;
        runPageRequest(fetchPage({ offset: newOffset, limit: count, keyword: appliedKw, speakerId: speakerFilter }), function (page) {
          if (!page) return;
          if (transcriptChanged(page, baseRevision)) return;
          setTranscript(function (prev) {
            var base = prev || page;
            var merged = (page.segments || []).concat((base && base.segments) || []);
            var end = newOffset + merged.length;
            return Object.assign({}, base, {
              offset: newOffset,
              total: page.total,
              segments: merged,
              hasMore: end < page.total,
              nextOffset: end < page.total ? end : null,
            });
          });
        }, "加载逐字稿失败。");
      }

      function patchDetailMeeting(patch) {
        setDetail(function (prev) {
          if (!prev || !prev.meeting) return prev;
          return Object.assign({}, prev, { meeting: Object.assign({}, prev.meeting, patch) });
        });
      }

      function patchTodoSnapshot(res, status) {
        var patch = { todos: res.todos, todosRevision: res.todosRevision, status: status, todoLookalikes: res.todoLookalikes || {} };
        if (res.todosEditedAt !== undefined) patch.todosEditedAt = res.todosEditedAt;
        // 新版本号只能和同一快照的标题、正文一起应用。旧宿主缺字段时等详情刷新。
        if (res.title !== undefined && res.minutes !== undefined && res.minutesRevision !== undefined) {
          patch.title = res.title;
          patch.minutes = res.minutes;
          patch.minutesRevision = res.minutesRevision;
        }
        patchDetailMeeting(patch);
      }

      function saveSpeakerRename() {
        if (!editingSpeaker || editing || editingTodos || editingBlocked) return;
        var seq = loadSeqRef.current;
        setSavingSpeaker(true);
        // 上一次保存的报错（比如「正在处理」）不再适用，由这次的结果决定提示。
        setError("");
        var chosen = members.find(function (p) { return p.id === renamePersonId; });
        var finalLabel = renameLabel.trim() || (chosen ? chosen.name : editingSpeaker.label);
        callRpc(conn, "renameSpeaker", {
          meetingId: meetingId,
          speakerId: editingSpeaker.id,
          personId: renamePersonId || null,
          label: finalLabel,
          rememberVoice: !!rememberVoice,
          revision: editingSpeaker.revision || "",
        }).then(function (res) {
          if (seq !== loadSeqRef.current) return;
          setEditingSpeaker(null);
          var patch = {};
          ["speakers", "title", "minutes", "todos", "todosRevision", "todosEditedAt", "todoLookalikes"].forEach(function (key) {
            if (res && res[key] !== undefined) patch[key] = res[key];
          });
          if (patch.title !== undefined && patch.minutes !== undefined && res.minutesRevision !== undefined) patch.minutesRevision = res.minutesRevision;
          patchDetailMeeting(patch);
          setNotice("已更新说话人名称，并同步更新纪要与待办中的对应称呼。" + (res && res.voiceprintWarning
            ? res.voiceprintWarning
            : res && res.voiceprint && res.voiceprint.status === "asked" ? "已向对方发送飞书声纹同意卡片。" : ""));
          reloadDetail();
        }).catch(function (err) {
          if (seq !== loadSeqRef.current) return;
          if (isErrorCode(err, "TRANSCRIPT_CHANGED", /说话人编号可能变了/)) {
            setEditingSpeaker(null);
            setNotice("逐字稿已经更新（可能重新区分过说话人），说话人编号可能变了，已刷新会议详情，请重新选择要命名的说话人。");
            // 已加载的分页、高亮和说话人筛选都属于旧版：按新版从头重载，只保留关键词。
            setActiveSegId("");
            setSpeakerSel("");
            applyFilters(appliedKw, "", true);
            reloadDetail();
            return;
          }
          setError(errorText(err, "更新说话人失败。"));
        }).finally(function () { if (seq === loadSeqRef.current) setSavingSpeaker(false); });
      }

      /** revision：确认框打开时的纪要版本。确认之后纪要又被修订过，服务端会拒绝，这里刷新后重新确认。 */
      function runRegenerate(overwrite, revision) {
        setConfirmRegen(false);
        setError("");
        callRpc(conn, "regenerateMinutes", { meetingId: meetingId, overwriteEdits: !!overwrite, baseRevision: revision || "" })
          .then(function () { setNotice("已开始重新生成纪要，完成后重新打开会议即可查看。已推送飞书的待办会保留，不会重复列出。"); })
          .catch(function (e) {
            // 详情是旧的（纪要刚在别处修订过）：刷新后让用户按最新的修订确认是否覆盖。
            if (isErrorCode(e, "MINUTES_EDITED", /人工修订过/)) {
              reloadDetail().then(function (res) {
                var mm = res && res.meeting;
                if (mm) setConfirmRegen({ revision: mm.minutesRevision || "" });
              });
              return;
            }
            setError(errorText(e));
          });
      }

      function requestRegenerate() {
        var m = detail && detail.meeting;
        if (m && ((m.minutes && m.minutes.editedAt) || m.todosEditedAt)) {
          setConfirmRegen({ revision: m.minutesRevision || "" });
          return;
        }
        runRegenerate(false, "");
      }

      function startEditing() {
        var m = detail && detail.meeting;
        if (!m || !m.minutes || editingTodos || pushingTodos || deleting) return;
        setEditingSpeaker(null);
        setConfirmRegen(false);
        setDraft(minutesDraftOf(m));
        setDraftBase({
          meetingId: m.id, transcriptRevision: m.transcriptRevision || "", loadSeq: loadSeqRef.current,
          revision: m.minutesRevision || "", snapshot: minutesDraftOf(m),
        });
        setEditing(true);
        setNotice("");
        setError("");
      }

      function patchDraft(patch) {
        setDraft(function (prev) { return Object.assign({}, prev, patch); });
      }

      function patchChapter(idx, patch) {
        setDraft(function (prev) {
          return Object.assign({}, prev, {
            chapters: prev.chapters.map(function (c, i) { return i === idx ? Object.assign({}, c, patch) : c; }),
          });
        });
      }

      function patchPoint(key, idx, text) {
        setDraft(function (prev) {
          var next = {};
          next[key] = prev[key].map(function (p, i) { return i === idx ? { text: text, evidence: p.evidence } : p; });
          return Object.assign({}, prev, next);
        });
      }

      function removePoint(key, idx) {
        setDraft(function (prev) {
          var next = {};
          next[key] = prev[key].filter(function (_, i) { return i !== idx; });
          return Object.assign({}, prev, next);
        });
      }

      function addPoint(key) {
        setDraft(function (prev) {
          var next = {};
          next[key] = prev[key].concat([{ text: "", evidence: [] }]);
          return Object.assign({}, prev, next);
        });
      }

      function saveMinutes() {
        if (!draft || saving || !currentDraft(draftBase)) return;
        if (!draft.overview.trim()) {
          setError("会议概要不能为空。");
          return;
        }
        var patch = minutesPatchOf(draft, draftBase && draftBase.snapshot);
        if (Object.keys(patch).length === 0) {
          setEditing(false);
          setDraft(null);
          setDraftBase(null);
          setNotice("纪要没有改动。");
          return;
        }
        var baseRevision = (draftBase && draftBase.revision) || "";
        setSaving(true);
        setError("");
        callRpc(conn, "updateMeetingMinutes", { meetingId: meetingId, minutes: patch, baseRevision: baseRevision })
          .then(function (res) {
            if (!currentDraft(draftBase)) return;
            var m = detail && detail.meeting;
            var kbOff = !!(m && m.knowledge && m.knowledge.off);
            // 直接用保存后的结果刷新界面，不等详情重新加载，免得马上再编辑时拿到旧内容。
            if (res && res.minutes) {
              patchDetailMeeting({ title: res.title, minutes: res.minutes, minutesRevision: res.minutesRevision });
            }
            setEditing(false);
            setDraft(null);
            setDraftBase(null);
            setNotice(kbOff ? "已保存修订。" : "已保存修订，知识库里的这场纪要会随之更新。");
            return reloadDetail();
          })
          .catch(function (err) {
            if (!currentDraft(draftBase)) return;
            if (isErrorCode(err, "MINUTES_CHANGED", /编辑期间更新过/)) {
              setError("这场会议的纪要在你编辑期间更新过（重新生成或在别处修订过）。草稿还留着，请先复制需要的内容，点取消后重新打开编辑。");
              reloadDetail();
              return;
            }
            setError(errorText(err, "保存纪要失败。"));
          })
          .finally(function () { if (currentDraft(draftBase)) setSaving(false); });
      }

      function currentDraft(base) {
        return mountedRef.current && base && base.loadSeq === loadSeqRef.current && base.meetingId === meetingId
          && meeting && meeting.id === meetingId;
      }

      function startEditingTodos() {
        if (!meeting || editing || pushingTodos || deleting) return;
        setEditingSpeaker(null);
        var rows = Array.isArray(meeting.todos) ? meeting.todos : [];
        var snapshot = rows.map(todoDraftOf);
        setTodoDraftBase({
          meetingId: meeting.id, transcriptRevision: meeting.transcriptRevision || "", loadSeq: loadSeqRef.current,
          revision: meeting.todosRevision || "",
          snapshot: snapshot,
          byId: new Map(rows.map(function (t) { return [t.id, t]; })),
        });
        setTodoDraft(snapshot);
        setConfirmRegen(false);
        setNotice("");
        setError("");
        setTodoError("");
      }

      function patchTodo(idx, patch) {
        setTodoDraft(function (prev) {
          return prev.map(function (t, i) { return i === idx ? Object.assign({}, t, patch) : t; });
        });
      }

      function closeTodoEditor() {
        setTodoDraft(null);
        setTodoDraftBase(null);
        setTodoError("");
      }

      function saveTodos() {
        if (!editingTodos || savingTodos || !currentDraft(todoDraftBase)) return;
        var payload = todoDraft;
        if (payload.some(function (t) { return !t.feishuTaskId && !t.title.trim(); })) {
          setTodoError("有待办标题为空，请填写或删除后再保存。");
          return;
        }
        if (JSON.stringify(payload) === JSON.stringify(todoDraftBase.snapshot)) {
          closeTodoEditor();
          setNotice("待办没有改动。");
          return;
        }
        setSavingTodos(true);
        setTodoError("");
        var seq = loadSeqRef.current;
        callRpc(conn, "updateMeetingTodos", { meetingId: meetingId, todos: payload, baseRevision: todoDraftBase.revision })
          .then(function (res) {
            if (seq !== loadSeqRef.current) return;
            patchTodoSnapshot(res, res.status);
            closeTodoEditor();
            setNotice("已保存待办修改。");
            reloadDetail();
          })
          .catch(function (err) {
            if (seq !== loadSeqRef.current) return;
            if (isErrorCode(err, "TODOS_CHANGED", /待办在你编辑期间更新过/)) {
              setTodoError("待办在你编辑期间更新过。草稿还留着，请先复制需要的内容，点取消后刷新会议详情再试。");
              reloadDetail();
              return;
            }
            setTodoError(errorText(err, "保存待办失败。"));
          })
          .finally(function () { if (seq === loadSeqRef.current) setSavingTodos(false); });
      }

      function pushTodos(todoIds) {
        if (!meeting || !todoIds.length || editing || editingTodos || editingBlocked || otherAccount) return;
        var seq = loadSeqRef.current;
        setPushingTodos(true);
        setConfirmRegen(false);
        setEditingSpeaker(null);
        setNotice("");
        setError("");
        setTodoError("");
        callRpc(conn, "pushMeetingTodos", { meetingId: meetingId, todoIds: todoIds, baseRevision: meeting.todosRevision, expectedAccountId: activeAccountId })
          .then(function (res) {
            if (seq !== loadSeqRef.current) return;
            patchTodoSnapshot(res, res.meetingStatus);
            if (res.failed) {
              setTodoError("推送到「" + res.failed.title + "」时出错：" + (res.failed.message || res.error || "请稍后重试。")
                + (res.failed.retryable === false ? "" : "（已推送的条目已保存，可继续点击确认从断点重试）"));
              if (res.failed.retryable === false) {
                setTodoSelection(function (prev) { return new Map(prev).set(res.failed.id, false); });
                return;
              }
            } else {
              setNotice("已推送 " + res.pushed.length + " 条待办到飞书。");
            }
            reloadDetail();
          })
          .catch(function (err) {
            if (seq !== loadSeqRef.current) return;
            if (isErrorCode(err, "TODOS_CHANGED", /待办在你操作期间更新过/)) {
              setTodoError("待办在你操作期间更新过，请刷新会议详情后再确认推送。");
              reloadDetail();
              return;
            }
            setTodoError(errorText(err, "推送飞书待办失败，请稍后重试。"));
          })
          .finally(function () { if (seq === loadSeqRef.current) setPushingTodos(false); });
      }

      var meeting = detail && detail.meeting;
      var deleteBlocked = editing || editingTodos || writeBusy || !!editingSpeaker || isActiveMeeting(live, meetingId);
      var activeAccountId = accountState && accountState.activeAccountId;
      var activeOpenId = accountState && accountState.activeAccount && accountState.activeAccount.openId;
      var otherAccount = !activeAccountId || !!(meeting && (
        (meeting.ownerAccountId && meeting.ownerAccountId !== activeAccountId) ||
        (!meeting.ownerAccountId && meeting.recorderId && activeOpenId && meeting.recorderId !== activeOpenId)
      ));
      var members = otherAccount ? [] : directory.filter(function (p) { return p.id && !p.external; });
      var speakers = (meeting && meeting.speakers) || [];
      var speakerNameMap = {};
      speakers.forEach(function (sp) {
        var p = directory.find(function (d) { return d.id === sp.personId; });
        speakerNameMap[sp.id] = (sp.source === "manual" && sp.label) || (!otherAccount && p && p.name) || sp.label || sp.id;
      });
      var marks = (meeting && Array.isArray(meeting.marks)) ? meeting.marks : [];
      var markedSegIds = {};
      marks.forEach(function (mk) { if (mk.segmentId) markedSegIds[mk.segmentId] = true; });
      // 没有本地录音也照样显示：点了能定位到逐字稿里那一句。
      var marksRow = marks.length > 0
        ? h("div", { className: "emu-row" },
            h("span", { className: "emu-label" }, "重点标记"),
            marks.map(function (mk, idx) {
              return h("button", {
                key: String(mk.atMs) + "-" + idx,
                type: "button",
                className: "emu-btn emu-btn-sm emu-btn-outline",
                title: "跳到录音时标记的这一刻",
                onClick: function () { jumpToSegment(mk.segmentId, mk.atMs, mk.atMs); },
              }, "⚑ " + formatClockMs(mk.atMs));
            }),
          )
        : null;

      function cites(evidence, base) {
        return (evidence || []).map(function (ev) {
          return h("button", { key: ev, type: "button", className: "emu-cite", onClick: function () {
            if (base && base.transcriptRevision && meeting.transcriptRevision && base.transcriptRevision !== meeting.transcriptRevision) {
              setTodoError("逐字稿已更新，原话出处可能已变化，请取消编辑并刷新后再查看。");
              return;
            }
            jumpToSegment(ev);
          } }, ev);
        });
      }

      function renderTodosCard() {
        var todos = editingTodos ? todoDraft : (Array.isArray(meeting.todos) ? meeting.todos : []);
        var pending = editingTodos ? [] : todos.filter(function (t) { return !t.feishuTaskId; }).map(function (t) { return t.id; });
        var lookalikes = meeting.todoLookalikes || {};
        function checkedTodo(id) {
          return todoSelection.has(id) ? todoSelection.get(id) : !Object.prototype.hasOwnProperty.call(lookalikes, id);
        }
        var selected = pending.filter(checkedTodo);
        var allSelected = selected.length === pending.length;
        var pushDisabled = editing || editingTodos || editingBlocked || otherAccount || !!editingSpeaker;
        var people = members;
        var names = new Map(people.map(function (p) { return [p.id, p.name]; }));
        var options = editingTodos && people.map(function (p) {
          return h("option", { key: p.id, value: p.id }, p.name + (p.department ? " · " + p.department : ""));
        });

        function summary(t) {
          var owner = t.external ? (t.ownerMention || "外部联系人") + "（外部）"
            : t.ownerPersonId ? (names.get(t.ownerPersonId) || t.ownerMention || "原负责人")
            : t.ownerMention ? t.ownerMention + "（待确认）" : "待定";
          return h(editingTodos ? "div" : "li", { key: t.id, className: editingTodos ? "emu-todo-row" : "" },
            !editingTodos && !t.feishuTaskId ? h("input", {
              type: "checkbox", "aria-label": "选择待办 " + t.title, checked: checkedTodo(t.id), disabled: pushDisabled,
              onChange: function (e) {
                var checked = e.target.checked;
                setTodoSelection(function (prev) { return new Map(prev).set(t.id, checked); });
              },
            }) : null,
            h("div", { className: "emu-grow" },
              h("div", { className: "emu-row" },
                h("span", null, t.title),
                t.feishuTaskId
                  ? h("span", { className: "emu-tag emu-tag-ok" }, "已推送飞书")
                  : h("span", { className: "emu-tag emu-tag-warn" }, "待确认"),
                t.feishuTaskId && isHttpUrl(t.feishuTaskUrl)
                  ? h("button", { type: "button", className: "emu-cite", onClick: function () { openExternal(t.feishuTaskUrl); } }, "打开飞书任务")
                  : null,
              ),
              h("div", { className: "emu-sub" }, "负责人：" + owner + " · 截止：" + (t.due || t.dueText || "未定"), cites(t.evidence, todoDraftBase)),
              t.detail ? h("div", { className: "emu-sub", style: { whiteSpace: "pre-wrap" } }, t.detail) : null,
              !t.feishuTaskId && Object.prototype.hasOwnProperty.call(lookalikes, t.id)
                ? duplicateNotice(lookalikes[t.id]) : null,
            ),
          );
        }

        function unavailableMember(t) {
          var original = todoDraftBase.byId.get(t.id);
          return !t.external && !!t.ownerPersonId && (!original || original.external || t.ownerPersonId !== original.ownerPersonId)
            && (otherAccount || !names.has(t.ownerPersonId));
        }

        function editorRow(t, idx) {
          if (t.feishuTaskId) return summary(t);
          var original = todoDraftBase.byId.get(t.id) || {};
          var originalId = original.ownerPersonId || null;
          var mentioned = !originalId && !original.external && original.ownerMention;
          var unavailable = unavailableMember(t);
          function chooseOwner(e) {
            var value = e.target.value;
            var external = value === "__external__";
            var personId = external ? null : value || null;
            var sameOwner = external ? original.external : !original.external && personId === originalId;
            patchTodo(idx, {
              external: external,
              ownerPersonId: personId,
              ownerMention: sameOwner ? original.ownerMention || null : (external && mentioned) || null,
            });
          }
          return h("div", { key: t.id || "new-" + idx, className: "emu-todo-row" },
            h("div", { className: "emu-row" },
              h("input", {
                className: "emu-input emu-grow", placeholder: "待办事项标题", "aria-label": "待办事项标题",
                value: t.title, disabled: savingTodos, onChange: function (e) { patchTodo(idx, { title: e.target.value }); },
              }),
              h("button", {
                type: "button", className: "emu-btn emu-btn-sm emu-btn-outline emu-btn-danger", disabled: savingTodos,
                onClick: function () { setTodoDraft(function (prev) { return prev.filter(function (_, i) { return i !== idx; }); }); },
              }, "删除"),
            ),
            h("div", { className: "emu-todo-grid emu-todo-fields" },
              h("div", { className: "emu-row" },
                h("select", {
                  className: "emu-input emu-grow", "aria-label": "负责人", disabled: savingTodos,
                  value: unavailable ? "__unavailable__" : t.external ? "__external__" : (t.ownerPersonId || ""),
                  onChange: chooseOwner,
                },
                  h("option", { value: "" }, mentioned ? "待定（原提及：" + mentioned + "）" : "待定"),
                  h("option", { value: "__external__" }, "外部跟进"),
                  !original.external && originalId && !names.has(originalId)
                    ? h("option", { value: originalId }, original.ownerMention || "原负责人") : null,
                  unavailable
                    ? h("option", { value: "__unavailable__", disabled: true, hidden: true }, "已选成员暂不可用") : null,
                  options,
                ),
                t.external ? h("input", {
                  className: "emu-input emu-grow", placeholder: "外部联系人（可选）", "aria-label": "外部联系人",
                  value: t.ownerMention || "", disabled: savingTodos,
                  onChange: function (e) { patchTodo(idx, { ownerMention: e.target.value || null }); },
                }) : null,
              ),
              h("input", {
                className: "emu-input", type: "text", placeholder: "YYYY-MM-DD", "aria-label": "截止日期",
                value: t.due || "", disabled: savingTodos, onChange: function (e) { patchTodo(idx, { due: e.target.value || null }); },
              }),
            ),
            h("input", {
              className: "emu-input", placeholder: "补充说明（可选）", "aria-label": "补充说明",
              value: t.detail, disabled: savingTodos, onChange: function (e) { patchTodo(idx, { detail: e.target.value }); },
            }),
            original.evidence && original.evidence.length ? h("div", null, cites(original.evidence, todoDraftBase)) : null,
          );
        }

        var blocked = editingTodos && todos.some(unavailableMember);
        return h("div", { className: "emu-card" },
          h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
            h("strong", null, "待办（" + todos.length + "）"),
            editingTodos ? null : h("button", {
              type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", disabled: editing || editingBlocked, onClick: startEditingTodos,
            }, "编辑待办"),
          ),
          editingTodos ? h("div", { className: "emu-sub" }, "修改仅保存到本机会议记录；已推送飞书的待办不可在本地修改或删除。") : null,
          editingTodos && (otherAccount || blocked) ? h("div", { className: "emu-note emu-note-warn" },
            !otherAccount ? "所选负责人不在当前通讯录中，请重新选择。"
              : blocked ? "已切换账户。请切回会议所属账户，或将新选的成员改为原负责人、待定或外部跟进后再保存。"
              : "当前账户与会议所属账户不同。仅可保留原负责人、选择待定或外部跟进。",
          ) : null,
          !todos.length ? h("div", { className: "emu-sub" }, "暂无待办事项")
            : editingTodos ? todos.map(editorRow) : h("ul", { className: "emu-todos" }, todos.map(summary)),
          otherAccount && pending.length > 0 ? h("div", { className: "emu-note emu-note-warn" },
            !activeAccountId ? "请先连接飞书账户后再推送待办到飞书" : "当前账户与会议所属账户不同，请切回原账户后再推送飞书待办。") : null,
          todoError ? h("div", { className: "emu-note emu-note-err", role: "alert" }, todoError) : null,
          pending.length > 0 ? h("div", { className: "emu-row emu-row-end" },
            pending.length > 1 ? h("button", {
              type: "button", className: "emu-btn emu-btn-sm emu-btn-ghost", disabled: pushDisabled,
              onClick: function () { setTodoSelection(new Map(pending.map(function (id) { return [id, !allSelected]; }))); },
            }, allSelected ? "取消全选" : "全选") : null,
            selected.length > 0 ? h("button", {
              type: "button", className: "emu-btn emu-btn-sm emu-btn-primary", disabled: pushDisabled,
              onClick: function () { pushTodos(selected); },
            }, pushingTodos ? "正在推送…" : "确认并推送到飞书（" + selected.length + "）") : null,
          ) : null,
          editingTodos ? h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
            h("button", {
              type: "button", className: "emu-btn emu-btn-sm emu-btn-ghost", disabled: savingTodos || todos.length >= 200,
              onClick: function () { setTodoDraft(function (prev) { return prev.concat([todoDraftOf({})]); }); },
            }, "+ 添加待办"),
            h("div", { className: "emu-row" },
              h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", disabled: savingTodos, onClick: closeTodoEditor }, "取消"),
              h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-primary", disabled: savingTodos || blocked, onClick: saveTodos },
                savingTodos ? "正在保存…" : "保存待办"),
            ),
          ) : null,
        );
      }

      function renderMinutesView(minutes) {
        return h("div", { className: "emu-stack" },
          !minutes ? h("p", { className: "emu-sub" }, "该会议尚未生成纪要。")
            : editing && draft ? renderMinutesEditor() : renderMinutesSummary(minutes),
          renderTodosCard(),
        );
      }

      function renderMinutesSummary(minutes) {
        var chapters = Array.isArray(minutes.chapters) ? minutes.chapters : [];
        return h("div", { className: "emu-stack" },
          h("div", { className: "emu-card" },
            h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
              h("div", { className: "emu-row" },
                h("strong", null, "概要"),
                minutes.editedAt ? h("span", { className: "emu-tag emu-tag-clay" }, "已人工修订 · " + formatDateTime(minutes.editedAt)) : null,
              ),
              h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", disabled: editingTodos || editingBlocked, onClick: startEditing }, "编辑纪要"),
            ),
            h("p", { style: { margin: 0, whiteSpace: "pre-wrap" } }, minutes.overview),
          ),
          chapters.length > 0
            ? h("div", { className: "emu-card" },
                h("strong", null, "议题"),
                h("ol", { className: "emu-points" },
                  chapters.map(function (c) {
                    return h("li", { key: c.id },
                      h("button", {
                        type: "button",
                        className: "emu-linklike",
                        onClick: function () { jumpToSegment(c.firstSegmentId, c.start); },
                      }, h("span", { className: "emu-mono emu-sub" }, formatClockMs(c.start) + " "), c.title),
                      c.summary ? h("div", { className: "emu-sub", style: { whiteSpace: "pre-wrap" } }, c.summary) : null,
                    );
                  }),
                ),
              )
            : null,
          POINT_SECTIONS.map(function (sec) {
            var list = Array.isArray(minutes[sec.key]) ? minutes[sec.key] : [];
            if (list.length === 0) return null;
            return h("div", { key: sec.key, className: "emu-card" },
              h("strong", null, sec.title),
              h("ul", { className: "emu-points" },
                list.map(function (pt, idx) {
                  return h("li", { key: String(idx) }, pt.text, cites(pt.evidence));
                }),
              ),
            );
          }),
        );
      }

      function renderMinutesEditor() {
        return h("div", { className: "emu-stack" },
          h("p", { className: "emu-note emu-note-warn", style: { margin: 0 } }, "修改只影响纪要文字；原话出处保留，新加的条目没有出处。保存后知识库里的这场纪要会随之更新。"),
          h("label", { className: "emu-field" },
            h("span", { className: "emu-label" }, "会议标题"),
            h("input", { className: "emu-input", value: draft.title, disabled: saving, onChange: function (e) { patchDraft({ title: e.target.value }); } }),
          ),
          h("label", { className: "emu-field" },
            h("span", { className: "emu-label" }, "概要"),
            h("textarea", { className: "emu-textarea", rows: 4, value: draft.overview, disabled: saving, onChange: function (e) { patchDraft({ overview: e.target.value }); } }),
          ),
          draft.chapters.length > 0
            ? h("div", { className: "emu-field" },
                h("span", { className: "emu-label" }, "议题"),
                draft.chapters.map(function (c, idx) {
                  return h("div", { key: c.id, className: "emu-todo-row" },
                    h("div", { className: "emu-row" },
                      h("span", { className: "emu-mono emu-sub" }, formatClockMs(c.start)),
                      h("input", { className: "emu-input emu-grow", value: c.title, disabled: saving, onChange: function (e) { patchChapter(idx, { title: e.target.value }); } }),
                    ),
                    h("textarea", { className: "emu-textarea", rows: 2, value: c.summary, disabled: saving, onChange: function (e) { patchChapter(idx, { summary: e.target.value }); } }),
                  );
                }),
              )
            : null,
          POINT_SECTIONS.map(function (sec) {
            var list = draft[sec.key];
            return h("div", { key: sec.key, className: "emu-field" },
              h("span", { className: "emu-label" }, sec.title),
              list.map(function (pt, idx) {
                return h("div", { key: sec.key + "-" + idx, className: "emu-row", style: { alignItems: "flex-start", flexWrap: "nowrap" } },
                  h("textarea", { className: "emu-textarea emu-grow", rows: 2, value: pt.text, disabled: saving, onChange: function (e) { patchPoint(sec.key, idx, e.target.value); } }),
                  h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline emu-btn-danger", disabled: saving, onClick: function () { removePoint(sec.key, idx); } }, "删除"),
                );
              }),
              h("div", null,
                h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-ghost", disabled: saving, onClick: function () { addPoint(sec.key); } }, "+ 添加一条"),
              ),
            );
          }),
          h("div", { className: "emu-row emu-row-end" },
            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", disabled: saving, onClick: function () { setEditing(false); setDraft(null); setDraftBase(null); setError(""); } }, "取消"),
            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-primary", disabled: saving, onClick: saveMinutes }, saving ? "正在保存…" : "保存修订"),
          ),
        );
      }

      function renderTranscript() {
        var segs = (transcript && transcript.segments) || [];
        var offset = (transcript && transcript.offset) || 0;
        var total = (transcript && transcript.total) || 0;
        return h("div", { className: "emu-stack" },
          h("div", { className: "emu-row" },
            speakers.length > 0
              ? h("select", {
                  className: "emu-input",
                  style: { width: "150px" },
                  value: speakerSel,
                  disabled: pageBusy,
                  onChange: function (e) { setSpeakerSel(e.target.value); applyFilters(searchKw.trim(), e.target.value); },
                },
                  h("option", { value: "" }, "全部说话人"),
                  speakers.map(function (sp) { return h("option", { key: sp.id, value: sp.id }, speakerNameMap[sp.id] || sp.label); }),
                )
              : null,
            h("input", {
              className: "emu-input emu-grow",
              placeholder: "搜索原话关键词…",
              value: searchKw,
              onChange: function (e) { setSearchKw(e.target.value); },
              onKeyDown: function (e) { if (e.key === "Enter") applyFilters(searchKw.trim(), speakerSel); },
            }),
            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", disabled: pageBusy, onClick: function () { applyFilters(searchKw.trim(), speakerSel); } }, "搜索"),
            appliedKw || speakerFilter || speakerSel
              ? h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-ghost", disabled: pageBusy, onClick: function () { setSearchKw(""); setSpeakerSel(""); applyFilters("", ""); } }, "清除筛选")
              : null,
          ),
          h("div", { className: "emu-card", style: { maxHeight: "360px", overflow: "auto" } },
            offset > 0
              ? h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-ghost", disabled: pageBusy, onClick: loadEarlier }, "加载前面 " + Math.min(offset, TRANSCRIPT_PAGE_SIZE) + " 句")
              : null,
            segs.length === 0
              ? h("p", { className: "emu-sub", style: { margin: 0 } }, appliedKw || speakerFilter ? "没有找到符合条件的原话。" : "这场会议还没有本地逐字稿。")
              : null,
            segs.map(function (seg) {
              var isAct = seg.id === activeSegId;
              return h("div", {
                key: seg.id,
                id: segDomId(meetingId, seg.id),
                className: "emu-seg" + (isAct ? " emu-seg-active" : ""),
                onClick: function () { seekToMs(seg.start, seg.id); },
              },
                h("span", { className: "emu-mono emu-sub", style: { flex: "none", width: "48px" } }, formatClockMs(seg.start)),
                h("span", { style: { flex: "none", fontWeight: 500, minWidth: "56px" } }, speakerNameMap[seg.speakerId] || seg.speakerId),
                h("span", { className: "emu-grow" },
                  markedSegIds[seg.id] ? h("span", { className: "emu-flag", title: "录音时标记的重点" }, "⚑ ") : null,
                  seg.text,
                ),
              );
            }),
            transcript && transcript.hasMore
              ? h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-ghost", disabled: pageBusy, onClick: loadMore }, pageBusy ? "加载中…" : "加载更多")
              : null,
          ),
          total > 0
            ? h("span", { className: "emu-sub" }, "第 " + (offset + 1) + "–" + (offset + segs.length) + " 句，共 " + total + " 句")
            : null,
        );
      }

      var body = loading
        ? h("p", { className: "emu-sub" }, "正在加载会议详情与本地录音…")
        : !meeting
          ? h("p", { className: "emu-note emu-note-err" }, error || "找不到该会议。")
          : h("div", { className: "emu-stack" },
              error ? h("p", { className: "emu-note emu-note-err", role: "alert" }, error) : null,
              notice ? h("p", { className: "emu-note emu-note-ok", role: "status" }, notice) : null,
              h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
                h("span", { className: "emu-sub" }, [formatDateTime(meeting.startedAt), MEETING_STATUS_LABELS[meeting.status]].filter(Boolean).join(" · ")),
                h("button", {
                  type: "button", className: "emu-btn emu-btn-sm emu-btn-ghost emu-btn-danger", disabled: deleteBlocked || !!deletion.confirmId,
                  onClick: function () { setConfirmRegen(false); deletion.ask(meetingId); },
                }, "删除会议"),
              ),
              deletion.confirmation(meetingId, deleteBlocked),
              meeting.minutes ? h(KnowledgeToggle, {
                conn: conn,
                meetingId: meetingId,
                disabled: deleting,
                knowledge: Object.assign({}, meeting.knowledge, { status: detail.knowledgeStatus }),
                onChange: function (kb) {
                  setDetail(function (prev) {
                    return Object.assign({}, prev, { meeting: Object.assign({}, prev.meeting, { knowledge: kb }), knowledgeStatus: kb.status });
                  });
                  if (props.onKnowledge) props.onKnowledge(kb);
                },
              }) : null,
              // Audio player bar
              meeting.hasAudio
                ? h("div", { className: "emu-card" },
                    h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
                      h("span", { style: { fontWeight: 500 } }, "双轨时间轴音频回放"),
                      h("div", { className: "emu-row" },
                        [1, 1.25, 1.5, 2].map(function (r) {
                          return h("button", {
                            key: String(r),
                            type: "button",
                            className: "emu-btn emu-btn-sm " + (rate === r ? "emu-btn-primary" : "emu-btn-outline"),
                            onClick: function () {
                              setRate(r);
                              if (audioRef.current) audioRef.current.playbackRate = r;
                            },
                          }, r + "x");
                        }),
                      ),
                    ),
                    h("audio", {
                      ref: audioRef,
                      controls: true,
                      preload: "metadata",
                      onError: handleAudioError,
                      src: fallbackAudioUrl || (playback && playback.url) || undefined,
                      style: { width: "100%", height: "36px" },
                    }),
                    audioNote ? h("span", { className: "emu-sub", role: "status" }, audioNote) : null,
                    marksRow,
                  )
                : marksRow
                  ? h("div", { className: "emu-card" }, marksRow)
                  : null,
              // Speakers & Voiceprint bar
              speakers.length > 0
                ? h("div", { className: "emu-card" },
                    h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
                      h("span", { style: { fontWeight: 500 } }, "说话人（点击可命名并选择记住声纹）"),
                      h("div", { className: "emu-row" },
                        h("button", {
                          type: "button",
                          className: "emu-btn emu-btn-sm emu-btn-outline",
                          disabled: editing || editingTodos || editingBlocked || !!editingSpeaker,
                          onClick: requestRegenerate,
                        }, "重新生成纪要"),
                      ),
                    ),
                    confirmRegen && !editing && !editingTodos && !editingBlocked && !editingSpeaker
                      ? h("div", { className: "emu-note emu-note-warn" },
                          h("div", null, "这场纪要或待办人工修订过，重新生成会覆盖这些修订（已推送飞书的待办会保留）。"),
                          h("div", { className: "emu-row emu-row-end", style: { marginTop: "6px" } },
                            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", onClick: function () { setConfirmRegen(false); } }, "取消"),
                            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-clay", onClick: function () { runRegenerate(true, confirmRegen && confirmRegen.revision); } }, "仍然重新生成"),
                          ),
                        )
                      : null,
                    h("div", { className: "emu-row" },
                      speakers.map(function (sp) {
                        var conf = sp.source === "voiceprint" && sp.confidence ? " · 声纹 " + Math.round(sp.confidence * 100) + "%" : "";
                        return h("button", {
                          key: sp.id,
                          type: "button",
                          className: "emu-btn emu-btn-sm emu-btn-outline",
                          disabled: editing || editingTodos || editingBlocked,
                          onClick: function () {
                            setConfirmRegen(false);
                            // 记下打开表单时的逐字稿版本：之后重新分离过，同一个编号可能已经是另一个人。
                            setEditingSpeaker(Object.assign({}, sp, { revision: (meeting && meeting.transcriptRevision) || "" }));
                            setRenamePersonId(members.some(function (p) { return p.id === sp.personId; }) ? sp.personId : "");
                            setRenameLabel(speakerNameMap[sp.id] || sp.label);
                            setRememberVoice(false);
                          },
                        }, (speakerNameMap[sp.id] || sp.label) + conf);
                      }),
                    ),
                    editingSpeaker
                      ? h("div", { className: "emu-todo-row" },
                          h("div", { className: "emu-row" },
                            h("strong", null, "命名 " + editingSpeaker.id),
                            members.length > 0
                              ? h("select", {
                                  className: "emu-input",
                                  style: { width: "180px" },
                                  value: renamePersonId,
                                  disabled: savingSpeaker,
                                  onChange: function (e) {
                                    setRenamePersonId(e.target.value);
                                    var found = members.find(function (p) { return p.id === e.target.value; });
                                    if (found) setRenameLabel(found.name);
                                  },
                                },
                                  h("option", { value: "" }, "不关联通讯录 / 自定义名称"),
                                  members.map(function (p) {
                                    return h("option", { key: p.id, value: p.id }, p.name + (p.department ? " · " + p.department : ""));
                                  }),
                                )
                              : null,
                            h("input", {
                              className: "emu-input",
                              style: { width: "160px" },
                              placeholder: "说话人姓名",
                              value: renameLabel,
                              disabled: savingSpeaker,
                              onChange: function (e) { setRenameLabel(e.target.value); },
                            }),
                          ),
                          h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
                            renamePersonId
                              ? h("label", { className: "emu-row", style: { fontSize: "12px", cursor: "pointer" } },
                                  h("input", { type: "checkbox", checked: rememberVoice, disabled: savingSpeaker, onChange: function (e) { setRememberVoice(e.target.checked); } }),
                                  "记住声音（需对方在飞书卡片点击同意）",
                                )
                              : h("span", { className: "emu-sub" }, "选择通讯录同事后可勾选记住声音"),
                            h("div", { className: "emu-row" },
                              h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", disabled: savingSpeaker, onClick: function () { setEditingSpeaker(null); } }, "取消"),
                              h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-primary", disabled: editingBlocked, onClick: saveSpeakerRename }, savingSpeaker ? "正在保存…" : "保存"),
                            ),
                          ),
                        )
                      : null,
                  )
                : null,
              // Tabs: Minutes vs Transcript
              h("div", { className: "emu-tabs" },
                h("button", { type: "button", className: "emu-tab" + (tab === "minutes" ? " emu-tab-on" : ""), onClick: function () { setTab("minutes"); } }, "结构化纪要"),
                h("button", { type: "button", className: "emu-tab" + (tab === "transcript" ? " emu-tab-on" : ""), onClick: function () { setTab("transcript"); } }, "本地逐字稿 (" + (meeting.segmentsCount || 0) + ")"),
              ),
              tab === "minutes" ? renderMinutesView(meeting.minutes) : renderTranscript(),
            );

      return h(Modal, {
        title: (meeting && meeting.title) || "会议详情与回放",
        large: true,
        body: body,
        dismissOnBackdrop: !editing && !editingTodos && !writeBusy && !deletion.confirmId,
        onClose: pushingTodos || deleting ? undefined : props.onClose,
      });
    }

    // ---- Account & Environment Settings Panel ----
    function AccountPanel(props) {
      var store = props.store;
      var services = props.services;
      var conn = serviceOf(services, "connection");
      var snap = useStoreSnapshot(store, 10000);
      var state = snap.state;
      var accounts = (state && state.accounts) || [];
      var activeId = state && state.activeAccountId;

      var [authOpen, setAuthOpen] = useState(false);
      var [runtime, setRuntime] = useState(null);
      var live = useLiveSnapshot(props.liveStore);
      var transferring = !!(live.binaryInstall || live.modelDownload);
      var runtimeSeq = useRef(0);
      var vpSeq = useRef(0);
      var [joinCode, setJoinCode] = useState("");
      var [confirmServer, setConfirmServer] = useState(null);
      var [focusMirror, setFocusMirror] = useState(props.focusMirror || "");
      var binaryInput = useRef(null);
      var modelInput = useRef(null);
      var [voiceData, setVoiceData] = useState(null);
      var voiceprints = voiceData && voiceData.accountId === activeId ? voiceData.voiceprints : null;
      var vpColleagues = voiceprints ? voiceData.colleagues : [];
      var [inviteOpenId, setInviteOpenId] = useState("");
      var [confirmDeleteVp, setConfirmDeleteVp] = useState(null);
      var [companies, setCompanies] = useState(null);
      var [showAdvanced, setShowAdvanced] = useState(!!props.focusMirror);
      var [showVoiceprints, setShowVoiceprints] = useState(false);
      var [showCompanies, setShowCompanies] = useState(false);
      var [serverUrl, setServerUrl] = useState("");
      var [binaryMirrorUrl, setBinaryMirrorUrl] = useState("");
      var [modelMirrorUrl, setModelMirrorUrl] = useState("");
      var [recordingsDir, setRecordingsDir] = useState("");
      var [busy, setBusy] = useState("");
      var [note, setNote] = useState(null);
      var [newAppId, setNewAppId] = useState("");
      var [newAppSecret, setNewAppSecret] = useState("");

      useEffect(function () {
        if (!state) return;
        setServerUrl(state.serverUrl || "");
        setBinaryMirrorUrl(state.binaryMirrorUrl || "");
        setModelMirrorUrl(state.modelMirrorUrl || "");
        setRecordingsDir(state.recordingsDir || "");
      }, [state && state.serverUrl, state && state.binaryMirrorUrl, state && state.modelMirrorUrl, state && state.recordingsDir]);

      function refreshRuntime() {
        var seq = ++runtimeSeq.current;
        callRpc(conn, "getRuntimeStatus", {}).then(function (r) {
          if (seq === runtimeSeq.current) setRuntime(r);
        }).catch(function (err) {
          if (seq !== runtimeSeq.current) return;
          setRuntime(null);
          if (missingMirror(err)) {
            setShowAdvanced(true);
            setFocusMirror("binary");
          }
          setNote({ tone: "err", text: errorText(err, "环境检查失败，请刷新重试。") });
        });
      }

      useEffect(function () {
        if (state && !transferring) refreshRuntime();
        return function () { runtimeSeq.current += 1; };
      }, [state, transferring]);

      useEffect(function () {
        setJoinCode((state && state.lastJoinCode) || "");
      }, [state && state.lastJoinCode]);

      useEffect(function () {
        setConfirmServer(null);
        setVoiceData(null);
        setInviteOpenId("");
        setConfirmDeleteVp(null);
        setCompanies(null);
        setShowCompanies(false);
        setNewAppId("");
        setNewAppSecret("");
        if (activeId && showVoiceprints) loadVoiceprints();
        return function () { vpSeq.current += 1; };
      }, [activeId]);

      useEffect(function () {
        if (!showAdvanced || !focusMirror) return;
        var el = focusMirror === "models" ? modelInput.current : binaryInput.current;
        // 原生 dialog 在父组件 effect 中才显示，等弹窗挂载后再定位。
        var timer = setTimeout(function () {
          if (el) el.focus();
          setFocusMirror("");
        }, 0);
        return function () { clearTimeout(timer); };
      }, [showAdvanced, focusMirror]);

      function handleSwitch(accountId) {
        setBusy("switch:" + accountId);
        callRpc(conn, "setActiveAccount", { accountId: accountId })
          .then(function (next) { store.applyState(next); setNote({ tone: "ok", text: "已切换当前飞书账户。" }); })
          .catch(function (err) { setNote({ tone: "err", text: errorText(err) }); })
          .finally(function () { setBusy(""); });
      }

      function handleDisconnect(accountId) {
        setBusy("disc:" + accountId);
        callRpc(conn, "disconnectAccount", { accountId: accountId })
          .then(function (next) { store.applyState(next); setNote({ tone: "ok", text: "已断开账户并吊销会话。" }); })
          .catch(function (err) { setNote({ tone: "err", text: errorText(err) }); })
          .finally(function () { setBusy(""); });
      }

      function handleTestConnection() {
        setBusy("test");
        setNote(null);
        callRpc(conn, "testConnection", { serverUrl: serverUrl.trim(), joinCode: joinCode.trim().toUpperCase() })
          .then(function (res) { setNote({ tone: "ok", text: (res && res.message) || "服务器连接正常。" }); })
          .catch(function (err) { setNote({ tone: "err", text: errorText(err, "连接服务器失败。") }); })
          .finally(function () { setBusy(""); });
      }

      function handleSaveSettings(disconnectAccounts) {
        if (accounts.length && serverUrl.trim() !== state.serverUrl && (!disconnectAccounts || confirmServer !== serverUrl.trim())) {
          setConfirmServer(serverUrl.trim());
          return;
        }
        setConfirmServer(null);
        setBusy("save");
        setNote(null);
        callRpc(conn, "saveSettings", {
          patch: {
            serverUrl: serverUrl.trim(),
            binaryMirrorUrl: binaryMirrorUrl.trim(),
            modelMirrorUrl: modelMirrorUrl.trim(),
            recordingsDir: recordingsDir.trim(),
            ...(disconnectAccounts ? { disconnectAccounts: true } : {}),
          },
        })
          .then(function (next) {
            store.applyState(next);
            setNote({ tone: "ok", text: "配置已保存。" });
            refreshRuntime();
          })
          .catch(function (err) {
            setNote({ tone: "err", text: errorText(err, "保存设置失败。") });
          })
          .finally(function () { setBusy(""); });
      }

      function runTransfer(kind, promise) {
        setBusy(kind);
        setNote(null);
        if (props.liveStore) promise = props.liveStore.trackTransfer(promise);
        promise.then(function () {
          setNote({ tone: "ok", text: "下载完成，请查看下方环境检查结果。" });
        }).catch(function (err) {
          if (missingMirror(err)) {
            setShowAdvanced(true);
            setFocusMirror(kind);
          }
          setNote({ tone: "err", text: errorText(err) });
        }).finally(function () {
          setBusy("");
          refreshRuntime();
        });
      }

      function handleInstallBinaries(force) {
        runTransfer("binary", callRpc(conn, "installBinaries", { mirrorUrl: binaryMirrorUrl.trim(), force: force }));
      }

      function handleDownloadModels() {
        runTransfer("models", callRpc(conn, "downloadModels", { modelMirrorUrl: modelMirrorUrl.trim() }));
      }

      function loadVoiceprints() {
        if (!activeId || store.getSnapshot().state.activeAccountId !== activeId) return;
        var seq = ++vpSeq.current;
        callRpc(conn, "listVoiceprints", {})
          .then(function (res) {
            if (seq !== vpSeq.current) return;
            setVoiceData({
              accountId: activeId,
              voiceprints: Array.isArray(res && res.voiceprints) ? res.voiceprints : [],
              colleagues: Array.isArray(res && res.colleagues) ? res.colleagues : [],
            });
          })
          .catch(function (err) { if (seq === vpSeq.current) setNote({ tone: "err", text: errorText(err) }); });
      }

      function handleAskVoiceprint(openId, displayName) {
        setBusy("vp-ask:" + openId);
        setNote(null);
        callRpc(conn, "askVoiceprintConsent", { openId: openId, meetingTitle: "" })
          .then(function () {
            setNote({ tone: "ok", text: "已向「" + (displayName || shortOpenId(openId)) + "」发送飞书声纹同意卡片。" });
            setInviteOpenId("");
            loadVoiceprints();
          })
          .catch(function (err) { setNote({ tone: "err", text: errorText(err, "发送声纹同意卡片失败。") }); })
          .finally(function () { setBusy(""); });
      }

      function handleConfirmDeleteVoiceprint() {
        if (!confirmDeleteVp) return;
        var target = confirmDeleteVp;
        setBusy("vp-del:" + target.openId);
        setNote(null);
        callRpc(conn, "deleteVoiceprint", { openId: target.openId })
          .then(function () {
            setConfirmDeleteVp(null);
            setNote({ tone: "ok", text: "已删除「" + (target.name || shortOpenId(target.openId)) + "」的声纹记录。" });
            loadVoiceprints();
          })
          .catch(function (err) {
            setConfirmDeleteVp(null);
            setNote({ tone: "err", text: errorText(err, "删除声纹失败。") });
          })
          .finally(function () { setBusy(""); });
      }

      function loadCompanies() {
        callRpc(conn, "listCompanies", {})
          .then(function (res) { if (store.getSnapshot().state.activeAccountId === activeId) setCompanies(Array.isArray(res && res.companies) ? res.companies : []); })
          .catch(function (err) { setNote({ tone: "err", text: errorText(err) }); });
      }

      var activeAccount = state && state.activeAccount;
      var bins = (runtime && runtime.binaries) || {};
      var probeFailed = !!(runtime && (runtime.modelsError || runtime.permissionsError));
      var checks = (runtime && runtime.readiness) || {};
      var permissions = (runtime && runtime.permissions) || {};
      var downloadBusy = !!busy || transferring || !!bins.installing;

      function checkRow(key, title, fallbackOk, fallbackLabel, action) {
        var check = checks[key];
        var failed = (probeFailed && key === "binaries") ||
          (key === "models" && runtime && runtime.modelsError) ||
          ((key === "microphone" || key === "systemAudio") && runtime && runtime.permissionsError);
        var ok = !failed && (check ? check.ok : fallbackOk);
        var label = failed ? "检查失败" : ok ? "已就绪" : fallbackLabel || "待准备";
        var reason = !failed && !ok && check && check.reason;
        return h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
          h("div", { className: "emu-grow", style: { minWidth: "125px" } },
            h("div", null, title),
            reason && !/下方.*卡片/.test(reason) ? h("div", { className: "emu-sub" }, reason) : null,
          ),
          h("span", { className: "emu-tag emu-tag-" + (ok ? "ok" : "warn"), style: { whiteSpace: "normal" } }, label),
          action,
        );
      }

      function permissionRow(key, title, kind) {
        var granted = ["granted", "notRequired", "not_required"].indexOf(permissions[key]) >= 0;
        return checkRow(key, title, granted, PERMISSION_LABELS[permissions[key]] || "待检查",
          h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", onClick: function () {
            callRpc(conn, "openPrivacySettings", { kind: kind }).catch(function (err) { setNote({ tone: "err", text: errorText(err) }); });
          } }, "系统设置"));
      }

      var storageNote = CREDENTIAL_NOTES[(state && state.credentialStorageKind) || "dsh-credentials"];

      return h("div", { className: "emu emu-stack" },
        h("style", null, UI_CSS),
        snap.error ? h("p", { className: "emu-note emu-note-err", role: "alert" }, snap.error) : null,
        state && state.configWarning ? h("p", { className: "emu-note emu-note-warn", role: "alert" }, state.configWarning) : null,
        note ? h("p", { className: "emu-note emu-note-" + note.tone, role: note.tone === "err" ? "alert" : "status" }, note.text) : null,

        // 1. Accounts section
        props.compact ? null : h("div", { className: "emu-section" },
          h("div", { className: "emu-section-head" },
            h("h3", { className: "emu-section-title" }, "飞书账户"),
            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-primary", onClick: function () { setAuthOpen(true); } }, "+ 连接飞书账户"),
          ),
          accounts.length === 0
            ? h("div", { className: "emu-card" },
                h("p", { className: "emu-sub", style: { margin: 0 } }, "尚未连接 EchoMind 飞书账户。连接后可使用 DeepSeek 纪要、日历参会人匹配、声纹识别与飞书任务推送。"),
              )
            : h("ul", { className: "emu-list" },
                accounts.map(function (acc) {
                  var isAct = acc.id === activeId;
                  var tone = acc.status === "ok" ? "ok" : "err";
                  var label = acc.status === "ok" ? "已连接" : (acc.status === "expired" ? "已过期" : "已失效");
                  return h("li", { key: acc.id, className: "emu-row-item" },
                    h("span", { className: "emu-avatar" }, (acc.name || "E").slice(0, 1)),
                    h("div", { className: "emu-grow" },
                      h("div", { className: "emu-title-line" },
                        h("span", null, acc.name || acc.openId),
                        isAct ? h("span", { className: "emu-tag emu-tag-clay" }, "当前使用") : null,
                        h("span", { className: "emu-tag emu-tag-" + tone }, label),
                        acc.admin ? h("span", { className: "emu-tag emu-tag-neutral" }, "管理员") : null,
                      ),
                      h("div", { className: "emu-sub" },
                        (acc.companyName ? acc.companyName + " · " : "") +
                        (acc.missingScopes && acc.missingScopes.length > 0 ? "缺少权限，请重新授权" : "已授权飞书日历与任务")),
                    ),
                    h("div", { className: "emu-row-actions" },
                      !isAct ? h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", disabled: !!busy, onClick: function () { handleSwitch(acc.id); } }, "设为当前") : null,
                      h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline emu-btn-danger", disabled: !!busy, onClick: function () { handleDisconnect(acc.id); } }, "断开"),
                    ),
                  );
                }),
              ),
          h("p", { className: "emu-sub", style: { margin: 0 } }, storageNote),
        ),

        // 2. Runtime binaries, models & OS permissions
        h("div", { className: "emu-section" },
          h("div", { className: "emu-section-head" },
            h("h3", { className: "emu-section-title" }, "本机录音与离线转写环境"),
            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", onClick: refreshRuntime }, "刷新检查"),
          ),
          h("div", { className: "emu-card" },
            h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
              h("span", { className: "emu-sub" }, "组件和模型默认从 EchoMind 官方服务器下载，无需填写镜像。"),
            ),
            checkRow("account", "飞书账户", activeAccount && activeAccount.status === "ok", "未连接",
              !(checks.account ? checks.account.ok : activeAccount && activeAccount.status === "ok")
                ? h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-primary", onClick: function () { setAuthOpen(true); } }, "连接飞书账户") : null),
            checkRow("binaries", "原生录音转写组件", bins.ready, runtime ? "缺少组件" : "待检查",
              probeFailed || !(checks.binaries ? checks.binaries.ok : bins.ready)
                ? h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-primary",
                    disabled: downloadBusy || bins.supported === false || !state, onClick: function () { handleInstallBinaries(probeFailed); } },
                    busy === "binary" ? "安装中…" : probeFailed ? "重新安装/修复" : "安装缺失组件") : null),
            checkRow("models", "离线语音模型", runtime && runtime.models && runtime.models.ready, "待检查",
              !(checks.models ? checks.models.ok : runtime && runtime.models && runtime.models.ready)
                ? h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", disabled: downloadBusy || !state ||
                    !(bins.transcribe && bins.transcribe.ready) || !!runtime.modelsError, onClick: handleDownloadModels },
                    busy === "models" ? "下载中…" : "下载模型") : null),
            permissionRow("microphone", "麦克风权限", "mic"),
            permissionRow("systemAudio", "系统声音权限", "systemAudio"),
            runtime && runtime.modelsError ? h("div", { className: "emu-note emu-note-err", role: "alert" }, "模型检查失败，" + runtime.modelsError) : null,
            runtime && runtime.permissionsError ? h("div", { className: "emu-note emu-note-err", role: "alert" }, "权限检查失败，" + runtime.permissionsError) : null,
            h(DownloadProgress, { live: live }),
            runtime
              ? h("div", { className: "emu-sub emu-mono" }, "工作区录音目录：" + runtime.recordingsDir + "（共 " + runtime.meetingsCount + " 场会议）")
              : null,
          ),
        ),

        // 3. Voiceprints collapsible section
        props.compact || !activeId ? null : h("div", { className: "emu-section" },
          h("button", {
            type: "button",
            className: "emu-disclosure",
            "aria-expanded": showVoiceprints ? "true" : "false",
            onClick: function () {
              var next = !showVoiceprints;
              setShowVoiceprints(next);
              if (next && voiceprints === null) loadVoiceprints();
            },
          },
            h("span", { className: "emu-row", style: { gap: "8px" } },
              h("span", null, "人员与声纹"),
              voiceprints && voiceprints.length > 0
                ? h("span", { className: "emu-tag emu-tag-neutral" }, voiceprints.length + " 人")
                : null,
            ),
            h("span", { className: "emu-sub", style: { flex: "none" } }, showVoiceprints ? "收起" : "展开"),
          ),
          showVoiceprints
            ? h("div", { className: "emu-stack" },
                h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
                  h("span", { className: "emu-sub", style: { flex: 1 } }, "仅保存加密声音特征、不保存录音；需本人在飞书卡片同意才会录入，可随时删除。"),
                  h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", onClick: loadVoiceprints }, "刷新"),
                ),
                !voiceprints
                  ? h("div", { className: "emu-card" }, h("span", { className: "emu-sub" }, "正在加载公司声纹列表…"))
                  : voiceprints.length === 0
                    ? h("div", { className: "emu-card" }, h("span", { className: "emu-sub" }, "公司暂无已保存声纹。在会议详情中命名说话人并勾选「记住声音」，或在下方邀请同事即可发送飞书同意卡片。"))
                    : h("ul", { className: "emu-list" },
                        voiceprints.map(function (vp) {
                          var meta = voiceprintMeta(vp);
                          var personName = vp.name || shortOpenId(vp.openId);
                          var initial = (vp.name || "?").slice(0, 1);
                          return h("li", { key: vp.openId, className: "emu-row-item" },
                            h("span", { className: "emu-avatar", title: vp.openId }, initial),
                            h("div", { className: "emu-grow" },
                              h("div", { className: "emu-title-line" },
                                h("span", { title: vp.name ? vp.openId : undefined }, personName),
                                vp.isSelf ? h("span", { className: "emu-tag emu-tag-neutral" }, "我") : null,
                                h("span", { className: "emu-tag emu-tag-" + meta.tone }, meta.label),
                              ),
                              h("div", { className: "emu-sub" }, meta.detail || shortOpenId(vp.openId)),
                            ),
                            h("div", { className: "emu-row-actions" },
                              meta.canAsk
                                ? h("button", {
                                    type: "button",
                                    className: "emu-btn emu-btn-sm emu-btn-outline",
                                    disabled: !!busy,
                                    onClick: function () { handleAskVoiceprint(vp.openId, personName); },
                                  }, meta.askLabel)
                                : null,
                              h("button", {
                                type: "button",
                                className: "emu-btn emu-btn-sm emu-btn-outline emu-btn-danger",
                                disabled: !!busy,
                                onClick: function () { setConfirmDeleteVp({ openId: vp.openId, name: personName, label: meta.deleteLabel }); },
                              }, meta.deleteLabel),
                            ),
                          );
                        }),
                      ),
                (function () {
                  if (!voiceprints) return null;
                  var existingIds = {};
                  voiceprints.forEach(function (v) { existingIds[v.openId] = true; });
                  var invitable = vpColleagues.filter(function (c) { return !c.isSelf && !existingIds[c.id]; });
                  if (invitable.length === 0) return null;
                  var chosen = invitable.find(function (c) { return c.id === inviteOpenId; });
                  return h("div", { className: "emu-row" },
                    h("select", {
                      className: "emu-input",
                      style: { flex: 1, minWidth: "160px" },
                      value: inviteOpenId,
                      onChange: function (e) { setInviteOpenId(e.target.value); },
                    },
                      h("option", { value: "" }, "选择同事发送飞书声纹同意卡片…"),
                      invitable.map(function (c) {
                        return h("option", { key: c.id, value: c.id }, c.name + (c.department ? " · " + c.department : ""));
                      }),
                    ),
                    h("button", {
                      type: "button",
                      className: "emu-btn emu-btn-sm emu-btn-outline",
                      disabled: !inviteOpenId || !!busy,
                      onClick: function () { handleAskVoiceprint(inviteOpenId, chosen && chosen.name); },
                    }, "邀请建立声纹"),
                  );
                })(),
              )
            : null,
        ),

        // 4. Admin-only company management
        !props.compact && activeAccount && activeAccount.admin
          ? h("div", { className: "emu-section" },
              h("button", {
                type: "button",
                className: "emu-disclosure",
                "aria-expanded": showCompanies ? "true" : "false",
                onClick: function () {
                  var next = !showCompanies;
                  setShowCompanies(next);
                  if (next && companies === null) loadCompanies();
                },
              }, h("span", null, "公司管理（管理员）"), h("span", { className: "emu-sub", style: { flex: "none" } }, showCompanies ? "收起" : "展开")),
              showCompanies
                ? h("div", { className: "emu-stack" },
                    (companies || []).length > 0
                      ? h("ul", { className: "emu-list" },
                          (companies || []).map(function (c) {
                            return h("li", { key: c.id, className: "emu-row-item" },
                              h("div", { className: "emu-grow" },
                                h("div", { className: "emu-title-line" },
                                  h("span", null, c.name),
                                  c.disabled ? h("span", { className: "emu-tag emu-tag-neutral" }, "已停用") : h("span", { className: "emu-tag emu-tag-ok" }, "启用中"),
                                ),
                                h("div", { className: "emu-sub emu-mono" }, "加入码：" + c.joinCode),
                              ),
                              h("div", { className: "emu-row-actions" },
                                h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", onClick: function () { callRpc(conn, "checkCompany", { companyId: c.id }).then(loadCompanies).catch(noop); } }, "核对"),
                                h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", onClick: function () { callRpc(conn, "toggleCompany", { companyId: c.id, enabled: !!c.disabled }).then(loadCompanies).catch(noop); } }, c.disabled ? "启用" : "停用"),
                              ),
                            );
                          }),
                        )
                      : null,
                    h("div", { className: "emu-card" },
                      h("div", { className: "emu-row" },
                        h("input", { className: "emu-input", style: { flex: 1, minWidth: "140px" }, placeholder: "新公司飞书 App ID (cli_...)", value: newAppId, onChange: function (e) { setNewAppId(e.target.value); } }),
                        h("input", { className: "emu-input", style: { flex: 1, minWidth: "140px" }, type: "password", placeholder: "App Secret", value: newAppSecret, onChange: function (e) { setNewAppSecret(e.target.value); } }),
                        h("button", {
                          type: "button",
                          className: "emu-btn emu-btn-sm emu-btn-primary",
                          onClick: function () {
                            callRpc(conn, "addCompany", { appId: newAppId.trim(), appSecret: newAppSecret.trim() })
                              .then(function () { setNewAppId(""); setNewAppSecret(""); loadCompanies(); })
                              .catch(function (e) { setNote({ tone: "err", text: errorText(e) }); });
                          },
                        }, "添加公司"),
                      ),
                    ),
                  )
                : null,
            )
          : null,

        // 5. Advanced server & mirror settings
        h("div", { className: "emu-section" },
          h("button", {
            type: "button",
            className: "emu-disclosure",
            "aria-expanded": showAdvanced ? "true" : "false",
            onClick: function () { setShowAdvanced(!showAdvanced); },
          }, h("span", null, "高级设置（服务器与自定义镜像）"), h("span", { className: "emu-sub" }, showAdvanced ? "收起" : "展开")),
          showAdvanced
            ? h("div", { className: "emu-card" },
                h("div", { className: "emu-field" },
                  h("label", { className: "emu-label", htmlFor: "emu-server-url" }, "EchoMind 服务端地址"),
                  h("input", { id: "emu-server-url", className: "emu-input", value: serverUrl, onChange: function (e) { setConfirmServer(null); setServerUrl(e.target.value); } }),
                ),
                h("div", { className: "emu-field" },
                  h("label", { className: "emu-label", htmlFor: "emu-test-code" }, "测试连接与授权的公司加入码（留空使用默认公司）"),
                  h("input", { id: "emu-test-code", className: "emu-input", value: joinCode, onChange: function (e) { setJoinCode(e.target.value); } }),
                ),
                h("div", { className: "emu-sub" },
                  "默认从 EchoMind 官方服务器下载。仅在自定义下载源时填写，安装或下载会直接使用并保存填入的地址。清空后点「保存配置」可恢复默认。",
                  bins.effectiveMirrorUrl ? " 当前生效的组件地址为 " + bins.effectiveMirrorUrl : "",
                ),
                h("div", { className: "emu-field" },
                  h("label", { className: "emu-label", htmlFor: "emu-bin-mirror" }, "自定义录音转写组件镜像（可选）"),
                  h("input", { id: "emu-bin-mirror", ref: binaryInput, className: "emu-input", placeholder: "https://.../echomind-binaries", value: binaryMirrorUrl, onChange: function (e) { setBinaryMirrorUrl(e.target.value); } }),
                ),
                h("div", { className: "emu-field" },
                  h("label", { className: "emu-label", htmlFor: "emu-model-mirror" }, "自定义语音模型镜像（可选）"),
                  h("input", { id: "emu-model-mirror", ref: modelInput, className: "emu-input", placeholder: "https://.../sherpa-onnx", value: modelMirrorUrl, onChange: function (e) { setModelMirrorUrl(e.target.value); } }),
                ),
                h("div", { className: "emu-field" },
                  h("label", { className: "emu-label", htmlFor: "emu-rec-dir" }, "自定义录音目录（留空则使用小智办公工作区默认路径）"),
                  h("input", { id: "emu-rec-dir", className: "emu-input", placeholder: "留空自动使用小智办公工作区", value: recordingsDir, onChange: function (e) { setRecordingsDir(e.target.value); } }),
                ),
                confirmServer !== null ? h("div", { className: "emu-note emu-note-warn", role: "alert" },
                  h("p", null, "切换到 " + confirmServer + " 将断开全部 " + accounts.length + " 个飞书账户，之后需重新授权。"),
                  h("div", { className: "emu-row emu-row-end" },
                    h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", onClick: function () { setConfirmServer(null); } }, "取消"),
                    h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-clay", disabled: !!busy, onClick: function () { handleSaveSettings(true); } }, "确认断开并保存"),
                  ),
                ) : h("div", { className: "emu-row emu-row-end" },
                  h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", disabled: !!busy, onClick: handleTestConnection }, busy === "test" ? "测试中…" : "测试连接"),
                  h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-primary", disabled: !!busy, onClick: function () { handleSaveSettings(false); } }, busy === "save" ? "保存中…" : "保存配置"),
                ),
              )
            : null,
        ),

        authOpen
          ? h(AuthorizeDialog, {
              store: store,
              services: services,
              initialJoinCode: joinCode,
              onJoinCodeChange: setJoinCode,
              onClose: function () { setAuthOpen(false); },
            })
          : null,
        confirmDeleteVp
          ? h(Modal, {
              title: "确认" + (confirmDeleteVp.label || "删除声纹") + "？",
              body: h("p", { style: { margin: 0 } },
                "将删除「" + confirmDeleteVp.name + "」的声纹与同意记录，后续会议将不再自动识别其声音，如需恢复需重新同意。"),
              footer: h("div", { className: "emu-row emu-row-end" },
                h("button", { type: "button", className: "emu-btn emu-btn-outline", disabled: !!busy, onClick: function () { setConfirmDeleteVp(null); } }, "取消"),
                h("button", { type: "button", className: "emu-btn emu-btn-primary", style: { background: "var(--emu-err)" }, disabled: !!busy, onClick: handleConfirmDeleteVoiceprint },
                  busy ? "正在处理…" : "确认" + (confirmDeleteVp.label || "删除")),
              ),
              onClose: function () { setConfirmDeleteVp(null); },
            })
          : null,
      );
    }

    function SettingsSection(props) {
      return h("div", { className: "emu", style: { width: "100%", minWidth: 0 } },
        h(AccountPanel, { store: props.store, liveStore: props.liveStore, services: props.services }),
      );
    }

    // ---- Plugin Detail Page Contributions ----
    function DetailBadge(props) {
      var snap = useStoreSnapshot(props.store, 10000);
      var live = useLiveSnapshot(props.liveStore);
      if (live && live.recording) {
        return h("span", { className: "emu emu-tag emu-tag-clay" },
          h("style", null, UI_CSS),
          h("span", { className: "emu-dot emu-dot-pulse" }),
          "录音中 " + formatClockMs(live.recording.elapsedMs),
        );
      }
      var active = snap.state && snap.state.activeAccount;
      var ok = !!(active && active.status === "ok");
      return h("span", { className: "emu emu-tag " + (ok ? "emu-tag-ok" : "emu-tag-neutral") },
        h("style", null, UI_CSS),
        ok ? "已连接 · " + active.name : "未连接飞书",
      );
    }

    function DetailActions(props) {
      var [manageOpen, setManageOpen] = useState(false);
      return h("div", { className: "emu emu-actions" },
        h("style", null, UI_CSS),
        h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", onClick: function () { setManageOpen(true); } }, "管理"),
        h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-primary", onClick: function () { startSessionWithPrompt(props.services, TRY_PROMPT); } }, "试用"),
        manageOpen
          ? h(Modal, {
              title: "EchoMind 会议配置",
              body: h(AccountPanel, { store: props.store, liveStore: props.liveStore, services: props.services }),
              dismissOnBackdrop: true,
              onClose: function () { setManageOpen(false); },
            })
          : null,
      );
    }

    function ExamplesSection(props) {
      return h("div", { className: "emu emx-wrap", style: { background: EXAMPLES_LOOK.fallback[0] } },
        h("style", null, UI_CSS),
        h(AccountPanel, { compact: true, store: props.store, liveStore: props.liveStore, services: props.services }),
        h("div", { className: "emx-head" },
          h("img", { src: EXAMPLES_LOOK.icon, width: 28, height: 28, alt: "EchoMind", style: { borderRadius: "8px" } }),
          h("strong", { style: { fontSize: "14.5px" } }, "试试这样问 EchoMind"),
        ),
        h("div", { className: "emx-grid" },
          EXAMPLE_PROMPTS.map(function (prompt, idx) {
            return h("button", {
              key: String(idx),
              type: "button",
              className: "emx-card",
              onClick: function () { startSessionWithPrompt(props.services, prompt); },
            },
              h("span", null, prompt),
              h("span", { className: "emu-sub", style: { color: EXAMPLES_LOOK.brand[0], fontWeight: 500 } }, "立即试试 →"),
            );
          }),
        ),
      );
    }

    var WAITING_MESSAGES = {
      binary: "缺少组件，录音已安全保存",
      models: "缺少语音模型，录音已安全保存",
      auth: "本地转写已完成，连接飞书后生成纪要",
    };
    var WAITING_ACTIONS = { binary: "一键安装并继续", models: "下载模型并继续", auth: "连接飞书账户" };

    function waitingReason(item) {
      if (!item) return "";
      var key = String(item.pendingReason || item.step || item.status || "").replace(/^waiting_/, "");
      return Object.prototype.hasOwnProperty.call(WAITING_MESSAGES, key) ? key : "";
    }

    function RecordingWarnings(props) {
      var rec = props.recording || {};
      var warnings = Array.isArray(rec.warnings) ? rec.warnings.slice() : [];
      var [error, setError] = useState("");
      if (rec.lastError) warnings.push(rec.lastError.message || rec.lastError.code || "录音设备异常");
      if (!warnings.length) return null;
      function privacy(kind) {
        callRpc(props.conn, "openPrivacySettings", { kind: kind }).catch(function (err) { setError(errorText(err)); });
      }
      return h("div", { className: "emu-note emu-note-" + (rec.lastError ? "err" : "warn"), role: "alert" },
        warnings.map(function (warning, i) { return h("div", { key: i }, warning); }),
        h("div", { className: "emu-row" },
          h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", onClick: function () { privacy("systemAudio"); } }, "去系统设置开启系统声音"),
          h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", onClick: function () { privacy("mic"); } }, "麦克风设置"),
        ),
        error || null,
      );
    }

    // 恢复入口独立于当前浮条，任务切换时仍保留授权或镜像配置窗口。
    function useMeetingRecovery(props, onRefresh) {
      var conn = serviceOf(props.services, "connection");
      var [auth, setAuth] = useState(null);
      var [mirror, setMirror] = useState("");
      var [error, setError] = useState("");
      var [busy, setBusy] = useState(false);

      function run(item, approved) {
        if (busy) return;
        var reason = waitingReason(item);
        var id = item.meetingId || item.id;
        setError("");
        if (reason === "auth" && !approved) {
          var state = props.store && props.store.getSnapshot().state;
          var active = state && state.activeAccount;
          if (item.meetingId || !active || active.status !== "ok" || active.feishuAuthExpired ||
              (item.ownerAccountId && item.ownerAccountId !== active.id)) {
            setAuth(item);
            return;
          }
          approved = active;
        }
        if (approved && item.ownerAccountId && item.ownerAccountId !== approved.id) {
          setError("请切换到录制这场会议的飞书账户后继续。");
          return;
        }
        setBusy(true);
        var promise;
        if (reason === "binary") promise = callRpc(conn, "installBinaries", { force: false });
        if (reason === "models") promise = callRpc(conn, "downloadModels", {});
        if (promise && props.liveStore) promise = props.liveStore.trackTransfer(promise);
        Promise.resolve(promise).then(function (res) {
          if (!reason) return callRpc(conn, "retryMeeting", { meetingId: id });
          if (res && Array.isArray(res.resumedMeetingIds) && res.resumedMeetingIds.indexOf(id) >= 0) return;
          // 优先让后端按原参数自动续跑，只有仍在原等待状态的历史会议才补发重试。
          return callRpc(conn, "getMeetingDetail", { meetingId: id }).then(function (detail) {
            if (detail && waitingReason(detail.job || detail.meeting) === reason) {
              if (approved && detail.meeting && detail.meeting.ownerAccountId && detail.meeting.ownerAccountId !== approved.id) {
                throw new Error("请切换到录制这场会议的飞书账户后继续。");
              }
              return callRpc(conn, "retryMeeting", { meetingId: id });
            }
          });
        }).catch(function (err) {
          if (missingMirror(err)) setMirror(reason === "models" ? "models" : "binary");
          setError(errorText(err, "继续处理失败，请重试。"));
        }).finally(function () {
          setBusy(false);
          if (props.liveStore) props.liveStore.poke();
          if (onRefresh) onRefresh();
        });
      }

      return {
        run: run, busy: busy, error: error, clear: function () { setError(""); },
        dialog: auth ? h(AuthorizeDialog, {
          store: props.store, services: props.services,
          onApproved: function (account) { run(auth, account || {}); },
          onClose: function () { setAuth(null); },
        }) : mirror ? h(Modal, {
          title: "配置下载镜像",
          body: h(AccountPanel, { compact: true, focusMirror: mirror, store: props.store, services: props.services, liveStore: props.liveStore }),
          onClose: function () { setMirror(""); setError(""); },
        }) : null,
      };
    }

    // ---- Global Floating Recorder Bar (shell.overlay, renders null when completely idle) ----
    // 浮条和侧栏共享显示方式与录音命令，旧版 store 仍能在组件内切换显示方式。
    var legacyBarModes = new WeakMap();
    function useRecorderControls(conn, liveStore, live) {
      var rec = live.recording;
      var id = rec && rec.meetingId;
      var [busy, setBusy] = useState(false);
      var [error, setError] = useState("");
      var [, refresh] = useState(0);
      var shared = liveStore && typeof liveStore.setRecorderBarMode === "function";
      var legacy = !shared && liveStore && legacyBarModes.get(liveStore);
      if (!shared && liveStore && !legacy) {
        legacy = { listeners: new Set(), id: id, mode: "expanded" };
        legacyBarModes.set(liveStore, legacy);
      }
      useEffect(function () {
        setError("");
        setBusy(false);
        if (!legacy) return;
        if (legacy.id !== id) {
          legacy.id = id;
          legacy.mode = "expanded";
        }
        legacy.listeners.add(refresh);
        return function () { legacy.listeners.delete(refresh); };
      }, [legacy, id]);

      function current() {
        var latest = liveStore && liveStore.getSnapshot().recording;
        return latest && latest.meetingId === id;
      }

      function setMode(mode) {
        if (!current()) return;
        if (shared) liveStore.setRecorderBarMode(mode);
        else {
          legacy.mode = mode;
          legacy.listeners.forEach(function (update) { update(function (n) { return n + 1; }); });
        }
      }

      function send(command) {
        if (busy || !rec || rec.stopping || !current()) return;
        setBusy(true);
        setError("");
        callRpc(conn, "controlRecording", { command: command, meetingId: id })
          .then(function () { if (current() && liveStore.poke) liveStore.poke(); })
          .catch(function (err) { if (current()) setError(errorText(err)); })
          .finally(function () { if (current()) setBusy(false); });
      }

      return {
        mode: shared ? live.recorderBarMode || "expanded" : legacy && legacy.id === id ? legacy.mode : "expanded",
        setMode: setMode,
        error: error,
        buttons: rec && h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
          h("div", { className: "emu-row", style: { gap: "6px" } },
            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", disabled: busy || rec.stopping, onClick: function () { send("mark"); } }, "标记" + (rec.marks && rec.marks.length ? " (" + rec.marks.length + ")" : "")),
            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", disabled: busy || rec.stopping, onClick: function () { send(rec.paused ? "resume" : "pause"); } }, rec.paused ? "继续" : "暂停"),
          ),
          h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-clay", disabled: busy || rec.stopping, onClick: function () { send("stop"); } }, rec.stopping ? "收尾中…" : "结束记录"),
        ),
      };
    }

    function FloatingRecorderBar(props) {
      var conn = serviceOf(props.services, "connection");
      var live = useLiveSnapshot(props.liveStore);
      var controls = useRecorderControls(conn, props.liveStore, live);
      var [cmdError, setCmdError] = useState("");
      var [deleted, setDeleted] = useState(null);
      var [detailMeetingId, setDetailMeetingId] = useState("");
      var [dismissed, setDismissed] = useState({});
      var recovery = useMeetingRecovery(props);
      var rec = live && live.recording;
      var dl = live && (live.modelDownload || live.binaryInstall);
      var activeJob = (live.jobs || []).find(function (job) {
        if (deleted && job.meetingId === deleted.meetingId) return false;
        return !dismissed[job.meetingId] || dismissed[job.meetingId] !== waitingReason(job);
      });
      var reason = waitingReason(activeJob);
      var jobKey = (live.jobs || []).map(function (j) { return j.meetingId + ":" + waitingReason(j); }).join(",");
      useEffect(function () {
        // 仅在当前等待阶段隐藏提示，保留后端的会议和续跑参数。
        setDismissed(function (prev) {
          var next = {};
          (live.jobs || []).forEach(function (j) {
            if (prev[j.meetingId] && prev[j.meetingId] === waitingReason(j)) next[j.meetingId] = prev[j.meetingId];
          });
          return next;
        });
      }, [jobKey]);

      function handleDismiss(meetingId) {
        recovery.clear();
        if (reason) {
          setDismissed(function (prev) { return Object.assign({}, prev, { [meetingId]: reason }); });
          return;
        }
        callRpc(conn, "dismissJob", { meetingId: meetingId })
          .then(function () { if (props.liveStore) props.liveStore.poke(); })
          .catch(function (err) { setCmdError(errorText(err)); });
      }

      var cardNode = null;
      var hideProps = {
        type: "button", "aria-label": "隐藏悬浮录音条", title: "隐藏悬浮录音条（可在左下角会议记录重新展开）",
        onClick: function () { controls.setMode("hidden"); },
      };
      if (rec && controls.mode === "hidden") {
        // 隐藏浮条不关闭已打开的恢复或会议详情弹窗，也不暂停录音。
        cardNode = null;
      } else if (rec && controls.mode === "minimized") {
        cardNode = h("div", { className: "emu-floating-rec emu-floating-pill", role: "region", "aria-label": "EchoMind 录音条" },
          h("span", { className: "emu-dot " + (rec.paused ? "" : "emu-dot-pulse") }),
          h("span", { className: "emu-mono" }, (rec.paused ? "已暂停 · " : "") + formatClockMs(rec.elapsedMs)),
          rec.lastError || (rec.warnings && rec.warnings.length)
            ? h("span", { className: "emu-dot", style: { color: "var(--emu-warn)" }, role: "img", "aria-label": "录音有警告", title: "录音有警告，展开查看" }) : null,
          h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-ghost", "aria-label": "展开录音条", onClick: function () { controls.setMode("expanded"); } }, "展开"),
          h("button", Object.assign({ className: "emu-btn emu-btn-sm emu-btn-ghost" }, hideProps), "隐藏"),
        );
      } else if (rec) {
        cardNode = h("div", { className: "emu-floating-rec", role: "region", "aria-label": "EchoMind 正在录音" },
          h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
            h("div", { className: "emu-row", style: { gap: "6px" } },
              h("span", { className: "emu-dot " + (rec.paused ? "" : "emu-dot-pulse") }),
              h("strong", { style: { fontSize: "13px" } }, rec.paused ? "录音已暂停" : "正在记录"),
              h("span", { className: "emu-sub" }, "· " + (SOURCE_LABELS[rec.source] || "会议")),
            ),
            h("div", { className: "emu-row-actions" },
              h("span", { className: "emu-mono", style: { fontSize: "16px", fontWeight: 600 } }, formatClockMs(rec.elapsedMs)),
              h("button", { type: "button", className: "emu-icon-btn", "aria-label": "最小化录音条", title: "最小化录音条", onClick: function () { controls.setMode("minimized"); } }, "−"),
              h("button", Object.assign({ className: "emu-icon-btn" }, hideProps), "✕"),
            ),
          ),
          h(RecordingWarnings, { conn: conn, recording: rec }),
          controls.error ? h("p", { className: "emu-note emu-note-err", role: "alert" }, controls.error) : null,
          h(DownloadProgress, { live: live }),
          h("div", { className: "emu-meters" },
            h(LevelMeter, { label: "我", db: rec.micDb }),
            h(LevelMeter, { label: "远端", db: rec.systemDb }),
          ),
          controls.buttons,
        );
      } else if (deleted && deleted.warning) {
        cardNode = h("div", { className: "emu-floating-rec emu-row" },
          h("div", { className: "emu-grow" }, deletionNotice(deleted)),
          h("button", { type: "button", className: "emu-icon-btn", "aria-label": "关闭", onClick: function () { setDeleted(null); } }, "✕"),
        );
      } else if (dl) {
        cardNode = h("div", { className: "emu-floating-rec", role: "status" }, h(DownloadProgress, { live: live }));
      } else if (reason) {
        cardNode = h("div", { className: "emu-floating-rec emu-stack", role: "status" },
          h("strong", null, WAITING_MESSAGES[reason]),
          activeJob.error && !/下方.*卡片/.test(activeJob.error) ? h("div", { className: "emu-sub" }, activeJob.error) : null,
          recovery.error ? h("p", { className: "emu-note emu-note-err", role: "alert" }, recovery.error) : null,
          h("div", { className: "emu-row emu-row-end" },
            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", onClick: function () { handleDismiss(activeJob.meetingId); } }, "稍后处理"),
            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-clay", disabled: recovery.busy, onClick: function () { recovery.run(activeJob); } },
              recovery.busy ? "正在处理…" : WAITING_ACTIONS[reason]),
          ),
        );
      } else if (activeJob && activeJob.error) {
        cardNode = h("div", { className: "emu-floating-rec", role: "alert" },
          h("div", { className: "emu-row", style: { justifyContent: "space-between", marginBottom: "6px" } },
            h("strong", { style: { fontSize: "13px" } }, "会议处理未完成"),
            h("button", { type: "button", className: "emu-icon-btn", "aria-label": "关闭", onClick: function () { handleDismiss(activeJob.meetingId); } }, "✕"),
          ),
          h("p", { className: "emu-note emu-note-err", style: { marginBottom: "8px" } }, recovery.error || cmdError || activeJob.error),
          h("div", { className: "emu-row emu-row-end" },
            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", onClick: function () { setDetailMeetingId(activeJob.meetingId); } }, "查看详情"),
            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-primary", disabled: recovery.busy, onClick: function () { recovery.run(activeJob); } }, "重试"),
          ),
        );
      } else if (activeJob) {
        cardNode = h("div", { className: "emu-floating-rec", role: "status" },
          h("div", { className: "emu-row", style: { justifyContent: "space-between", marginBottom: "6px" } },
            h("strong", { style: { fontSize: "13px" } }, activeJob.label || "正在处理会议"),
            h("span", { className: "emu-mono emu-sub" }, Math.round((activeJob.overallProgress || 0) * 100) + "%"),
          ),
          h("div", { className: "emu-progress-track" },
            h("div", { className: "emu-progress-fill", style: { width: Math.round((activeJob.overallProgress || 0) * 100) + "%" } }),
          ),
        );
      }

      if (!cardNode && !detailMeetingId && !recovery.dialog) return null;
      return h("div", { className: "emu" },
        h("style", null, UI_CSS),
        cardNode,
        recovery.dialog,
        detailMeetingId
          ? h(MeetingDetailModal, {
              key: detailMeetingId, liveStore: props.liveStore,
              store: props.store,
              meetingId: detailMeetingId,
              services: props.services,
              onDeleted: function (_id, res) {
                setDeleted(res);
                if (props.liveStore && props.liveStore.poke) props.liveStore.poke();
              },
              onClose: function () { setDetailMeetingId(""); },
            })
          : null,
      );
    }

    // ---- Sidebar Footer Quick Launcher (sidebar.footer.action) ----
    function SidebarRecorderTrigger(props) {
      var conn = serviceOf(props.services, "connection");
      var live = useLiveSnapshot(props.liveStore);
      var controls = useRecorderControls(conn, props.liveStore, live);
      var [open, setOpen] = useState(false);
      var [meetings, setMeetings] = useState([]);
      var [deleted, setDeleted] = useState(null);
      var deletion = useMeetingDeletion(conn, meetingDeleted);
      var [detected, setDetected] = useState([]);
      var [title, setTitle] = useState("");
      var [source, setSource] = useState("other");
      var [error, setError] = useState("");
      var [starting, setStarting] = useState(false);
      var [inspectId, setInspectId] = useState("");
      var [runtime, setRuntime] = useState(null);
      var [checking, setChecking] = useState(false);
      var [setupOpen, setSetupOpen] = useState(false);
      var account = useStoreSnapshot(props.store, 10000).state;
      var recovery = useMeetingRecovery(props, refreshMeetings);
      var listSeq = useRef(0);
      var jobsKey = (live.jobs || []).map(function (j) { return j.meetingId + ":" + (waitingReason(j) || j.error || "busy"); }).join(",");
      var transferring = !!(live.binaryInstall || live.modelDownload);

      function meetingDeleted(id, res) {
        listSeq.current += 1;
        setMeetings(function (prev) { return prev.filter(function (m) { return m.id !== id; }); });
        setDeleted(res);
        setError("");
        setOpen(true);
        if (props.liveStore && props.liveStore.poke) props.liveStore.poke();
      }

      function refreshMeetings() {
        var seq = ++listSeq.current;
        callRpc(conn, "listMeetings", { query: { limit: 12 } })
          .then(function (r) { if (seq === listSeq.current) setMeetings((r && r.meetings) || []); })
          .catch(function (err) { if (seq === listSeq.current) setError(errorText(err)); });
      }

      useEffect(function () {
        if (!open) return;
        refreshMeetings();
        return function () { listSeq.current += 1; };
      }, [open, jobsKey, account && account.activeAccountId]);

      useEffect(function () {
        if (!open || setupOpen) return;
        var current = true;
        setChecking(true);
        callRpc(conn, "getRuntimeStatus", {})
          .then(function (res) { if (current) setRuntime(res); })
          .catch(function () { if (current) setError("暂时无法检查录音环境，请确认麦克风与系统声音权限。"); })
          .finally(function () { if (current) setChecking(false); });
        return function () { current = false; };
      }, [open, setupOpen, account && account.activeAccountId, transferring]);

      function openLauncher() {
        deletion.ask("");
        setDeleted(null);
        setOpen(true);
        setError("");
        setRuntime(null);
        setChecking(true);
        setMeetings([]);
        setDetected([]);
        recovery.clear();
        callRpc(conn, "detectMeetings", {})
          .then(function (arr) {
            var list = Array.isArray(arr) ? arr : [];
            setDetected(list);
            if (list.length > 0 && list[0].app) setSource(list[0].app);
          })
          .catch(noop);
      }

      function handleStart() {
        setStarting(true);
        setError("");
        callRpc(conn, "startRecording", { options: { title: title.trim(), source: source } })
          .then(function (started) {
            if (props.liveStore) props.liveStore.started(started);
            setOpen(false);
          })
          .catch(function (err) { setError(errorText(err, "开始录音失败。")); })
          .finally(function () { setStarting(false); });
      }

      var rec = live && live.recording;
      var missingCapture = runtime && runtime.binaries && runtime.binaries.capture && !runtime.binaries.capture.ready;
      var denied = runtime && runtime.permissions && runtime.permissions.systemAudio === "denied";
      var loggedIn = runtime && runtime.readiness && runtime.readiness.account
        ? runtime.readiness.account.ok : account && account.activeAccount && account.activeAccount.status === "ok";
      var jobCount = (live && live.jobs && live.jobs.length) || 0;

      return h("div", { className: "emu" },
        h("style", null, UI_CSS),
        h("button", { type: "button", className: "emu-footer-btn", onClick: openLauncher, title: "EchoMind 会议录音与纪要" },
          rec ? h("span", { className: "emu-dot emu-dot-pulse" }) : h("img", { src: EXAMPLES_LOOK.icon, width: 16, height: 16, alt: "" }),
          h("span", null, rec ? "录音 " + formatClockMs(rec.elapsedMs) : "会议记录"),
          jobCount > 0 ? h("span", { className: "emu-tag emu-tag-clay" }, String(jobCount)) : null,
        ),
        open
          ? h(Modal, {
              title: "EchoMind 会议记录",
              dismissOnBackdrop: !deletion.confirmId,
              onClose: deletion.deleting ? undefined : function () { setOpen(false); },
              body: h("div", { className: "emu-stack" },
                deleted ? deletionNotice(deleted) : null,
                deletion.failure ? h("p", { className: "emu-note emu-note-err", role: "alert" }, deletion.failure) : null,
                error ? h("p", { className: "emu-note emu-note-err", role: "alert" }, error) : null,
                recovery.error ? h("p", { className: "emu-note emu-note-err", role: "alert" }, recovery.error) : null,
                h(DownloadProgress, { live: live }),
                !rec
                  ? h("div", { className: "emu-card" },
                      missingCapture || (runtime && runtime.permissionsError)
                        ? h("div", { className: "emu-row emu-note emu-note-warn" },
                            missingCapture ? "需要先安装本机录音组件。" : "录音组件检查失败。",
                            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", onClick: function () { setSetupOpen(true); } }, "检查与安装"),
                          ) : null,
                      denied ? h(RecordingWarnings, { conn: conn, recording: { warnings: ["系统声音权限已拒绝，线上会议可能录不到远端参会人的声音。"] } }) : null,
                      !checking && !loggedIn ? h("p", { className: "emu-note emu-note-warn" }, "尚未连接飞书。录音会保存在本机，之后连接飞书账户即可生成纪要。") : null,
                      runtime && runtime.permissionsError ? h("p", { className: "emu-note emu-note-err" }, runtime.permissionsError) : null,
                      detected.length > 0
                        ? h("p", { className: "emu-note emu-note-ok" }, "检测到正在运行：" + detected.map(function (d) { return d.name; }).join("、"))
                        : null,
                      h("div", { className: "emu-row" },
                        h("input", { className: "emu-input", style: { flex: 1 }, placeholder: "会议标题（可选，默认按日历或时间命名）", value: title, onChange: function (e) { setTitle(e.target.value); } }),
                        h("select", { className: "emu-input", style: { width: "120px" }, value: source, onChange: function (e) { setSource(e.target.value); } },
                          h("option", { value: "tencent" }, "腾讯会议"),
                          h("option", { value: "feishu" }, "飞书会议"),
                          h("option", { value: "zoom" }, "Zoom"),
                          h("option", { value: "offline" }, "线下会议"),
                          h("option", { value: "other" }, "其他"),
                        ),
                      ),
                      h("div", { className: "emu-row emu-row-end" },
                        h("button", { type: "button", className: "emu-btn emu-btn-clay", disabled: starting || checking || !!missingCapture, onClick: handleStart }, checking ? "检查录音环境…" : starting ? "正在启动…" : "开始双轨记录"),
                      ),
                    )
                  : h("div", { className: "emu-card" },
                      h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
                        h("strong", null, (rec.paused ? "已暂停 · " : "正在记录 · ") + formatClockMs(rec.elapsedMs)),
                        h("div", { className: "emu-row" },
                          controls.mode === "expanded"
                            ? h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-ghost", onClick: function () { controls.setMode("minimized"); } }, "最小化录音条") : null,
                          controls.mode === "expanded"
                            ? h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-ghost", onClick: function () { controls.setMode("hidden"); } }, "隐藏悬浮录音条")
                            : h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", onClick: function () { controls.setMode("expanded"); } }, "显示悬浮录音条"),
                        ),
                      ),
                      h(RecordingWarnings, { conn: conn, recording: rec }),
                      controls.error ? h("p", { className: "emu-note emu-note-err", role: "alert" }, controls.error) : null,
                      controls.buttons,
                    ),
                h("div", { className: "emu-section" },
                  h("h4", { className: "emu-section-title" }, "最近会议"),
                  meetings.length === 0
                    ? h("p", { className: "emu-sub", style: { margin: 0 } }, "暂无本地会议记录。")
                    : h("ul", { className: "emu-list" },
                        meetings.map(function (m) {
                          var reason = waitingReason(m);
                          var retryable = !!reason || m.status === "failed";
                          var active = isActiveMeeting(live, m.id);
                          var confirming = deletion.confirmId === m.id;
                          return h("li", { key: m.id, className: "emu-row-item", style: { flexWrap: "wrap" } },
                            h("div", { className: "emu-grow", style: { minWidth: "150px" } },
                              h("div", { className: "emu-title-line" }, m.title || m.id,
                                h("span", { className: "emu-tag emu-tag-" + (retryable ? "warn" : "neutral") }, MEETING_STATUS_LABELS[m.status] || m.status)),
                              h("div", { className: "emu-sub" }, (SOURCE_LABELS[m.source] || "会议") + " · " + formatClockMs(m.durationMs)),
                              reason ? h("div", { className: "emu-sub" }, WAITING_MESSAGES[reason]) : null,
                            ),
                            retryable ? h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-primary",
                              title: WAITING_ACTIONS[reason] || "重试", disabled: recovery.busy || transferring || confirming || deletion.deleting,
                              onClick: function () { recovery.run(m); } }, "继续处理") : null,
                            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", disabled: deletion.deleting,
                              onClick: function () { deletion.ask(""); setOpen(false); setInspectId(m.id); } }, "查看与回放"),
                            h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-ghost emu-btn-danger",
                              disabled: active || confirming || deletion.deleting, onClick: function () { setDeleted(null); deletion.ask(m.id); } }, "删除"),
                            deletion.confirmation(m.id, active),
                          );
                        }),
                      ),
                ),
              ),
            })
          : null,
        recovery.dialog,
        setupOpen ? h(Modal, {
          title: "本机录音与离线转写环境",
          body: h(AccountPanel, { compact: true, store: props.store, services: props.services, liveStore: props.liveStore }),
          onClose: function () { setSetupOpen(false); },
        }) : null,
        inspectId
          ? h(MeetingDetailModal, { key: inspectId, liveStore: props.liveStore, store: props.store, meetingId: inspectId, services: props.services,
              onDeleted: meetingDeleted, onClose: function () { setInspectId(""); } })
          : null,
      );
    }

    // ---- Conversation TurnTail Cards ----
    function AuthRequiredCard(props) {
      var info = props.info || {};
      var [open, setOpen] = useState(false);
      var title = AUTH_CARD_TITLES[info.reason] || AUTH_CARD_TITLES["no-account"];
      return h("div", { className: "emu emu-card" },
        h("style", null, UI_CSS),
        h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
          h("strong", null, title),
          h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-primary", onClick: function () { setOpen(true); } }, "连接飞书账户"),
        ),
        h("p", { className: "emu-sub", style: { margin: 0 } }, info.message || "请在浏览器完成飞书授权后回复「继续」。"),
        open
          ? h(AuthorizeDialog, {
              store: props.store,
              services: props.services,
              onClose: function () { setOpen(false); },
            })
          : null,
      );
    }

    function RecordingProgressCard(props) {
      var item = props.item || {};
      var live = useLiveSnapshot(props.liveStore);
      var [openDetail, setOpenDetail] = useState(false);
      var [deleted, setDeleted] = useState(null);
      var job = (live && live.jobs || []).find(function (j) { return j.meetingId === item.meetingId; });
      var rec = live.recording && live.recording.meetingId === item.meetingId ? live.recording : null;
      var conn = serviceOf(props.services, "connection");
      var [status, setStatus] = useState("");
      var active = !!(rec || job);

      useEffect(function () {
        if (active || !item.meetingId || (deleted && deleted.meetingId === item.meetingId)) return;
        var current = true;
        var timer;
        setStatus("");
        function refreshStatus() {
          var request = props.liveStore && props.liveStore.meetingStatus
            ? props.liveStore.meetingStatus(item.meetingId)
            : callRpc(conn, "getMeetingDetail", { meetingId: item.meetingId }).then(function (res) { return res.meeting.status; });
          request.then(function (next) {
            if (!current) return;
            setStatus(next || "unknown");
            if ((next === "recording" || next === "transcribing") && props.liveStore && props.liveStore.poke) {
              props.liveStore.poke();
            }
            if (next === "recording" || next === "transcribing" || waitingReason({ status: next })) {
              timer = setTimeout(refreshStatus, 8100);
            }
          }).catch(function () { if (current) setStatus("unknown"); });
        }
        refreshStatus();
        return function () { current = false; clearTimeout(timer); };
      }, [item.meetingId, active, props.liveStore, deleted]);

      if (deleted && deleted.meetingId === item.meetingId) {
        return h("div", { className: "emu" }, h("style", null, UI_CSS), deletionNotice(deleted));
      }

      var reason = waitingReason(job);
      var label = rec ? (rec.paused ? "录音已暂停" : "录音中")
        : job ? MEETING_STATUS_LABELS["waiting_" + reason] || (job.error ? "处理失败" : job.label || "处理中")
        : MEETING_STATUS_LABELS[status] || (status || !item.meetingId ? "状态未知" : "正在查询状态…");

      return h("div", { className: "emu emu-card" },
        h("style", null, UI_CSS),
        h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
          h("strong", null, item.title || item.meetingId || "EchoMind 会议"),
          h("span", { className: "emu-tag emu-tag-" + (active ? "clay" : "neutral") }, label),
        ),
        rec || (!active && (!status || status === "recording") && item.warnings)
          ? h(RecordingWarnings, { conn: conn, recording: rec || item }) : null,
        job && !reason && !job.error
          ? h("div", { className: "emu-progress-track" },
              h("div", { className: "emu-progress-fill", style: { width: Math.round((job.overallProgress || 0) * 100) + "%" } }),
            )
          : null,
        reason || (job && job.error) || (rec && item.message)
          ? h("p", { className: "emu-sub", style: { margin: 0 } }, WAITING_MESSAGES[reason] || (job && job.error) || item.message) : null,
        item.meetingId
          ? h("div", { className: "emu-row emu-row-end" },
              h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", onClick: function () { setOpenDetail(true); } }, "打开会议详情与回放"),
            )
          : null,
        openDetail
          ? h(MeetingDetailModal, { key: item.meetingId, liveStore: props.liveStore, store: props.store, meetingId: item.meetingId, services: props.services,
              onDeleted: function (_id, res) { setDeleted(res); }, onClose: function () { setOpenDetail(false); } })
          : null,
      );
    }

    function KnowledgeToggle(props) {
      var kb = props.knowledge || {};
      var [busy, setBusy] = useState(false);
      var [failure, setFailure] = useState(null);
      var error = failure ? failure.message : (kb.status && kb.status.error);
      useEffect(function () {
        if (failure && failure.status !== kb.status) setFailure(null);
      }, [kb.status]);

      function toggleKnowledge(nextOn) {
        if (busy) return;
        setBusy(true);
        setFailure(null);
        callRpc(props.conn, "setKnowledgeSync", { meetingId: props.meetingId, enabled: nextOn })
          .then(function (res) {
            var mismatch = res && typeof res.off === "boolean" && res.off === nextOn;
            var failed = !res || res.error || res.ok === false || mismatch;
            var message = failed ? extractRpcError(res, "知识库同步状态未按请求更新，请重试。") : "";
            var off = res && typeof res.off === "boolean" ? res.off : (failed ? !!kb.off : !nextOn);
            var status = { error: message, sync: res && res.sync };
            props.onChange({ off: off, status: status });
            if (failed) setFailure({ nextOn: nextOn, message: message, status: status });
          })
          .catch(function (err) { setFailure({ nextOn: nextOn, message: errorText(err), status: kb.status }); })
          .finally(function () { setBusy(false); });
      }

      return h("div", { className: "emu-row", style: { justifyContent: "space-between", paddingTop: "6px" } },
        h("label", { className: "emu-row", style: { fontSize: "12px", cursor: "pointer" } },
          h("input", { type: "checkbox", disabled: busy || !!props.disabled, checked: !kb.off, onChange: function (e) { toggleKnowledge(e.target.checked); } }),
          "放进 DataHub「会议纪要」知识库",
        ),
        busy ? h("span", { className: "emu-sub" }, "正在更新…")
          : error ? h("div", { className: "emu-row emu-note emu-note-err", role: "alert" },
              error,
              h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", disabled: !!props.disabled, onClick: function () { toggleKnowledge(failure ? failure.nextOn : !kb.off); } }, "重试"),
            )
          : h("span", { className: "emu-sub" }, kb.off ? "已关闭同步" : "仅同步纪要与确认待办"),
      );
    }

    function MeetingMinutesCard(props) {
      var item = props.item || {};
      var conn = serviceOf(props.services, "connection");
      var [detailOpen, setDetailOpen] = useState(false);
      var [detailTab, setDetailTab] = useState("minutes");
      var [detailSegId, setDetailSegId] = useState("");
      var [knowledge, setKnowledge] = useState(item.knowledge || {});
      var [deleted, setDeleted] = useState(null);

      if (deleted && deleted.meetingId === item.meetingId) {
        return h("div", { className: "emu" }, h("style", null, UI_CSS), deletionNotice(deleted));
      }

      var minutes = item.minutes;
      return h("div", { className: "emu emu-card" },
        h("style", null, UI_CSS),
        h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
          h("div", { className: "emu-title-line" },
            h("strong", null, item.title || item.meetingId),
            h("span", { className: "emu-tag emu-tag-neutral" }, item.sourceLabel || "会议"),
            h("span", { className: "emu-tag emu-tag-ok" }, item.statusLabel || "已生成"),
          ),
          h("button", {
            type: "button",
            className: "emu-btn emu-btn-sm emu-btn-outline",
            onClick: function () { setDetailTab("minutes"); setDetailSegId(""); setDetailOpen(true); },
          }, "逐字稿与音频回放"),
        ),
        minutes && minutes.overview ? h("p", { style: { margin: 0 } }, minutes.overview) : null,
        minutes && Array.isArray(minutes.decisions) && minutes.decisions.length > 0
          ? h("div", null,
              h("div", { className: "emu-label", style: { marginBottom: "4px" } }, "关键决定"),
              h("ul", { style: { margin: 0, paddingLeft: "18px" } },
                minutes.decisions.slice(0, 5).map(function (pt, i) {
                  return h("li", { key: String(i) },
                    pt.text,
                    (pt.evidence || []).slice(0, 2).map(function (ev) {
                      return h("button", {
                        key: ev,
                        type: "button",
                        className: "emu-cite",
                        onClick: function () { setDetailTab("transcript"); setDetailSegId(ev); setDetailOpen(true); },
                      }, ev);
                    }),
                  );
                }),
              ),
            )
          : null,
        h(KnowledgeToggle, { conn: conn, meetingId: item.meetingId, knowledge: knowledge, onChange: setKnowledge }),
        detailOpen
          ? h(MeetingDetailModal, {
              key: item.meetingId, liveStore: props.liveStore,
              store: props.store,
              meetingId: item.meetingId,
              initialTab: detailTab,
              onKnowledge: setKnowledge,
              onDeleted: function (_id, res) { setDeleted(res); },
              initialSegmentId: detailSegId,
              services: props.services,
              onClose: function () { setDetailOpen(false); },
            })
          : null,
      );
    }

    function TodoConfirmCard(props) {
      var item = props.item || {};
      var conn = serviceOf(props.services, "connection");
      var [rows, setRows] = useState(function () {
        return (Array.isArray(item.todos) ? item.todos : []).map(function (t) { return Object.assign({ selected: true }, t); });
      });
      var [localOutcome, setOutcome] = useState(null);
      var persisted = props.outcome;
      var outcome = persisted && (persisted.status === "pushed" || persisted.status === "cancelled")
        ? persisted : localOutcome || persisted;
      var [busy, setBusy] = useState(false);
      var [error, setError] = useState("");

      var pushedDone = outcome && outcome.status === "pushed";
      var cancelled = outcome && outcome.status === "cancelled";
      var locked = !!(pushedDone || cancelled || busy);
      var accountState = useStoreSnapshot(props.store, 10000).state;
      var directory = useDirectory(conn, props.store ? accountState : undefined, !!(pushedDone || cancelled));

      function patchRow(idx, patch) {
        setRows(function (prev) {
          return prev.map(function (r, i) { return i === idx ? Object.assign({}, r, patch) : r; });
        });
      }

      function handleConfirm() {
        if (locked) return;
        setBusy(true);
        setError("");
        callRpc(conn, "confirmPushTodos", { draftId: item.draftId, editedTodos: rows })
          .then(function (res) {
            setOutcome(res);
            if (res && res.failed) {
              setError("推送到「" + res.failed.title + "」时出错：" + res.failed.message
                + (res.failed.retryable === false ? "" : "（已推送的条目已保存，可点确认从断点继续）"));
              if (res.failed.retryable === false) {
                setRows(function (prev) { return prev.map(function (r) {
                  return r.id === res.failed.id ? Object.assign({}, r, { selected: false }) : r;
                }); });
              }
            }
          })
          .catch(function (err) { setError(errorText(err, "推送飞书任务失败，请重试。")); })
          .finally(function () { setBusy(false); });
      }

      function handleCancel() {
        if (locked) return;
        setBusy(true);
        callRpc(conn, "cancelTodoDraft", { draftId: item.draftId })
          .then(function () { setOutcome({ status: "cancelled" }); })
          .catch(function (err) { setError(errorText(err)); })
          .finally(function () { setBusy(false); });
      }

      return h("div", { className: "emu emu-card" },
        h("style", null, UI_CSS),
        h("div", { className: "emu-row", style: { justifyContent: "space-between" } },
          h("strong", null, "确认并推送飞书待办 · " + (item.meetingTitle || item.meetingId)),
          pushedDone
            ? h("span", { className: "emu-tag emu-tag-ok" }, "已推送 " + ((outcome.pushed && outcome.pushed.length) || outcome.pushedCount || 0) + " 条")
            : cancelled
              ? h("span", { className: "emu-tag emu-tag-neutral" }, "已取消")
              : h("span", { className: "emu-tag emu-tag-warn" }, "等待确认"),
        ),
        error ? h("p", { className: "emu-note emu-note-err", role: "alert" }, error) : null,
        h("div", { className: "emu-stack" },
          rows.map(function (r, idx) {
            return h("div", { key: r.id || String(idx), className: "emu-todo-row" },
              h("div", { className: "emu-todo-grid" },
                h("div", { className: "emu-row" },
                  h("input", { type: "checkbox", checked: r.selected !== false, disabled: locked, onChange: function (e) { patchRow(idx, { selected: e.target.checked }); } }),
                  h("input", { className: "emu-input", style: { flex: 1 }, value: r.title || "", disabled: locked, onChange: function (e) { patchRow(idx, { title: e.target.value }); } }),
                ),
                directory.length > 0
                  ? h("select", {
                      className: "emu-input",
                      value: r.external ? "__external__" : (r.ownerPersonId || ""),
                      disabled: locked,
                      onChange: function (e) {
                        var v = e.target.value;
                        if (v === "__external__") patchRow(idx, { external: true, ownerPersonId: null });
                        else patchRow(idx, { external: false, ownerPersonId: v || null });
                      },
                    },
                      h("option", { value: "" }, "待定（指派给自己）"),
                      h("option", { value: "__external__" }, "外部跟进（归记录人）"),
                      directory.map(function (p) { return h("option", { key: p.id, value: p.id }, p.name); }),
                    )
                  : h("input", { className: "emu-input", value: r.ownerName || r.ownerMention || "待定", disabled: true }),
                h("input", { className: "emu-input", type: "text", placeholder: "YYYY-MM-DD", value: r.due || "", disabled: locked, onChange: function (e) { patchRow(idx, { due: e.target.value || null }); } }),
              ),
              h("input", {
                className: "emu-input",
                type: "text",
                placeholder: "补充说明（可选）",
                value: r.detail || "",
                disabled: locked,
                onChange: function (e) { patchRow(idx, { detail: e.target.value }); },
              }),
              r.possibleDuplicate ? duplicateNotice(r.possibleDuplicate)
                : null,
            );
          }),
        ),
        item.knowledge
          ? h("div", { className: "emu-sub" },
              item.knowledge.off
                ? "知识库同步：已关闭"
                : (item.knowledge.synced ? "知识库同步：纪要已同步至 DataHub「会议纪要」" : "知识库同步：待同步（推送确认后自动更新）"))
          : null,
        pushedDone || cancelled
          ? null
          : h("div", { className: "emu-row emu-row-end" },
              h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-outline", disabled: busy, onClick: handleCancel }, "取消"),
              h("button", { type: "button", className: "emu-btn emu-btn-sm emu-btn-clay", disabled: busy, onClick: handleConfirm }, busy ? "正在推送…" : "确认并推送到飞书"),
            ),
      );
    }

    function TurnTail(props) {
      var turn = props && props.turn;
      var data = turn && turn.data && typeof turn.data.get === "function"
        ? turn.data.get(KEY)
        : (turn && turn.plugins ? turn.plugins[KEY] : null);
      if (!data) return null;
      var cards = [];
      (data.recordingCards || []).forEach(function (item) {
        cards.push(h(RecordingProgressCard, { key: "rec-" + item.callId, item: item, store: props.store, services: props.services, liveStore: props.liveStore }));
      });
      (data.minutesCards || []).forEach(function (item) {
        cards.push(h(MeetingMinutesCard, { key: "min-" + item.meetingId + "-" + item.seq, item: item, liveStore: props.liveStore, store: props.store, services: props.services }));
      });
      (data.todoDrafts || []).forEach(function (item) {
        cards.push(h(TodoConfirmCard, {
          key: "todo-" + item.draftId,
          item: item,
          store: props.store,
          outcome: (data.pushedByDraft && data.pushedByDraft[item.draftId]) || null,
          services: props.services,
        }));
      });
      if (data.authRequired) {
        cards.push(h(AuthRequiredCard, {
          key: "auth-" + String(data.authRequired.callId || ""),
          info: data.authRequired,
          store: props.store,
          services: props.services,
        }));
      }
      if (cards.length === 0) return null;
      return cards.length === 1 ? cards[0] : h("div", { className: "emu emu-tail" }, cards);
    }

    // ---- Cordis Client Plugin Entrypoint ----
    exports.inject = ["slots", "connection", "uiConversation", "sidebarRight"];
    exports.SettingsSection = SettingsSection;
    exports.AccountPanel = AccountPanel;
    exports.AuthorizeDialog = AuthorizeDialog;
    exports.AuthRequiredCard = AuthRequiredCard;
    exports.RecordingProgressCard = RecordingProgressCard;
    exports.MeetingMinutesCard = MeetingMinutesCard;
    exports.TodoConfirmCard = TodoConfirmCard;
    exports.MeetingDetailModal = MeetingDetailModal;
    exports.FloatingRecorderBar = FloatingRecorderBar;
    exports.SidebarRecorderTrigger = SidebarRecorderTrigger;
    exports.DetailActions = DetailActions;
    exports.DetailBadge = DetailBadge;
    exports.ExamplesSection = ExamplesSection;
    exports.TurnTail = TurnTail;
    exports.createAccountStore = createAccountStore;
    exports.createLiveStore = createLiveStore;
    exports.eventDefinition = eventDefinition;
    exports.ICON_SVG = ICON_SVG;
    exports.TRY_PROMPT = TRY_PROMPT;
    exports.EXAMPLE_PROMPTS = EXAMPLE_PROMPTS;

    exports.apply = function (ctx) {
      // Strictly read optional services via ctx.get to avoid Cordis Proxy ReflectService throws.
      var getSvc = function (svcName, targetCtx) {
        var c = targetCtx || ctx;
        if (!c || typeof c.get !== "function") return undefined;
        return c.get(svcName);
      };

      var slots = getSvc("slots");
      if (!slots) return;

      var uiConversation = getSvc("uiConversation");
      var connection = getSvc("connection");
      var services = createServices(getSvc, connection);
      var store = createAccountStore(services.connection);
      var liveStore = createLiveStore(services.connection);

      // 1. settings.section ("EchoMind 会议配置")
      slots.inject("settings.section", function () {
        var BoundSettings = function (props) {
          return h(SettingsSection, Object.assign({}, props, { store: store, liveStore: liveStore, services: services }));
        };
        return slots.register({
          name: "settings.section",
          id: "echomind-settings",
          order: 32,
          label: "EchoMind 会议配置",
        }, BoundSettings);
      });

      // 2. Plugin detail page contributions (no hooks in outer Entry)
      var registerDetail = function (slotName, id, Component) {
        slots.inject(slotName, function () {
          var Entry = function (props) {
            return ownsSubject(props && props.subject)
              ? h(Component, { store: store, liveStore: liveStore, services: services })
              : null;
          };
          return slots.register({ name: slotName, id: id }, Entry);
        });
      };
      registerDetail("plugins.detail.actions", "echomind-actions", DetailActions);
      registerDetail("plugins.detail.badge", "echomind-status", DetailBadge);

      slots.inject("plugins.bundle.config", function () {
        var Examples = function (props) {
          return props && props.view === "page" ? h(ExamplesSection, { store: store, liveStore: liveStore, services: services }) : null;
        };
        return slots.register({ name: "plugins.bundle.config", key: PACKAGE_NAME }, Examples);
      });

      // 3. Global recording overlay (shell.overlay: list slot) & sidebar quick launcher (sidebar.footer.action: list slot)
      slots.inject("shell.overlay", function () {
        var OverlayEntry = function () {
          return h(FloatingRecorderBar, { store: store, services: services, liveStore: liveStore });
        };
        return slots.register({ name: "shell.overlay", id: "echomind-recorder-bar" }, OverlayEntry);
      });

      slots.inject("sidebar.footer.action", function () {
        var FooterEntry = function () {
          return h(SidebarRecorderTrigger, { store: store, services: services, liveStore: liveStore });
        };
        return slots.register({ name: "sidebar.footer.action", id: "echomind-recorder-trigger" }, FooterEntry);
      });

      // 4. conversation.chat.turnTail ("echomind-cards")
      var registeredTurnTail = false;
      var registerTurnTail = function (convSvc) {
        if (registeredTurnTail || !convSvc || !convSvc.events || typeof convSvc.events.register !== "function") return;
        registeredTurnTail = true;
        convSvc.events.register(eventDefinition);
        slots.inject("conversation.chat.turnTail", function () {
          var ConnectedTurnTail = function (props) {
            return h(TurnTail, Object.assign({}, props, { store: store, liveStore: liveStore, services: services }));
          };
          return slots.register({
            name: "conversation.chat.turnTail",
            id: "echomind-cards",
            order: 27,
          }, ConnectedTurnTail);
        });
      };

      if (uiConversation && uiConversation.events && typeof uiConversation.events.register === "function") {
        registerTurnTail(uiConversation);
      } else if (ctx && typeof ctx.inject === "function") {
        ctx.inject(["uiConversation"], function (subCtx) {
          registerTurnTail(getSvc("uiConversation", subCtx));
        });
      }
    };

    return module.exports;
  },
});
