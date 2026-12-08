// @local/kaneo DSH web client bundle (zero JSX/TS, zero third-party deps)
// Registers:
//   1. settings.section (id="kaneo-settings", label="研发看板配置", order=32)
//   2. conversation.chat.turnTail (id="kaneo-cards", order=27)
//      - AuthRequiredCard for tool results of kind "kaneo-auth-required"
//      - PendingActionCard for tool results of kind "kaneo-action-pending" (delete confirmation)
//   3. Plugin page contributions (only for @local/kaneo):
//      - plugins.detail.actions ("管理" + "试用")
//      - plugins.detail.badge (connection status)
//      - plugins.bundle.config ("试试这样问" panel under README)
// Class prefixes use "knu-" / "knx-" to avoid colliding with sibling plugins.

window.__ModuleLoader__.load({
  id: "@local/kaneo",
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

    var KEY = "kaneo";
    var PACKAGE_NAME = "@local/kaneo";
    var AUTH_REQUIRED_KIND = "kaneo-auth-required";
    var ACTION_PENDING_KIND = "kaneo-action-pending";
    var ACTION_RECORD_TYPE = "plugin:kaneo/action-done";

    var TRY_PROMPT = "看看今天大家在看板上的开发进展，谁的任务快做完了需要催产品经理准备下一版功能设计";
    var EXAMPLE_PROMPTS = [
      "帮我给当前项目录一条新需求：报表导出支持自定义勾选列和拖拽排序，顺便拆成 4 条前后端验收子任务",
      "盘点一下团队今天在 Kaneo 看板上的开发进展，标出快做完且没有下一个待开发任务的研发，提醒产品经理排期",
      "统计近 30 天每位研发完成的需求数、修复的 Bug 数和逾期任务数，用图表给我展示对比情况",
    ];

    var ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect x="4" y="6" width="11" height="36" rx="4" fill="#6366F1"/><rect x="18.5" y="6" width="11" height="25" rx="4" fill="#38BDF8"/><rect x="33" y="6" width="11" height="16" rx="4" fill="#34D399"/><circle cx="38.5" cy="34.5" r="7.5" fill="#10B981"/><path d="M35.2 34.5l2.2 2.2 4.4-4.4" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>\n';
    var EXAMPLES_LOOK = {
      name: "研发看板",
      icon: "data:image/svg+xml," + encodeURIComponent(ICON_SVG),
      brand: ["#4338CA", "#818CF8"],
      onBrand: ["#ffffff", "#0f172a"],
      glow: ["rgba(99,102,241,.24)", "rgba(56,189,248,.22)"],
      fallback: [
        "radial-gradient(55% 110% at 0% 100%,#c7d2fe,rgba(199,210,254,0) 70%),radial-gradient(50% 100% at 100% 60%,#bae6fd,rgba(186,230,253,0) 70%),radial-gradient(40% 80% at 100% 0%,#bbf7d0,rgba(187,247,208,0) 70%),#eef2ff",
        "radial-gradient(55% 100% at 100% 0%,#1e1b4b,rgba(30,27,75,0) 70%),radial-gradient(55% 100% at 0% 100%,#0c4a6e,rgba(12,74,110,0) 70%),radial-gradient(45% 90% at 100% 60%,#064e3b,rgba(6,78,59,0) 70%),#0f172a",
      ],
    };

    var AUTH_CARD_TITLES = {
      "no-account": "还没有连接 Kaneo 研发看板账户",
      expired: "Kaneo 研发看板授权已过期",
      revoked: "Kaneo 研发看板授权已失效",
    };
    var CREDENTIAL_NOTES = {
      "dsh-credentials": "令牌和 GitHub Token 保存在小智办公凭据存储中，界面不会回显明文。",
      file: "令牌和 GitHub Token 保存在本机插件配置文件中（仅本人可读），界面不会回显明文。",
    };

    var UI_CSS = [
      ".knu{--knu-text:var(--dsw-alias-label-primary,#1f1f1f);--knu-muted:var(--dsw-alias-label-secondary,#5c5c5c);--knu-subtle:var(--dsw-alias-label-tertiary,#8a8a8a);--knu-line:var(--dsw-alias-border-l2,rgba(0,0,0,.08));--knu-line-strong:var(--dsw-alias-border-l3,rgba(0,0,0,.16));--knu-surface:var(--dsw-alias-bg-layer-2,#f7f7f7);--knu-raised:var(--dsw-alias-bg-layer-3,#fff);--knu-hover:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));--knu-ok:var(--dsw-alias-state-success-primary,#1a7f37);--knu-warn:var(--dsw-alias-state-warn-primary,#b45309);--knu-err:var(--dsw-alias-state-error-primary,#d1242f);--knu-info:var(--dsw-alias-state-business-primary,#4f46e5);--knu-r-sm:var(--dsw-radius-sm,6px);--knu-r-md:var(--dsw-radius-md,8px);--knu-r-lg:var(--dsw-radius-lg,12px);--knu-hair:var(--dsh-hairline-width,.5px)}",
      ".knu,.knu *{box-sizing:border-box}",
      ".knu-actions{display:inline-flex;align-items:center;gap:8px}",
      ".knu-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:36px;padding:0 14px;border:0;border-radius:var(--knu-r-md);background:transparent;color:var(--knu-text);font:inherit;font-size:14px;line-height:22px;font-weight:400;cursor:pointer;white-space:nowrap;text-decoration:none}",
      ".knu-btn-sm{height:28px;padding:0 10px;font-size:12px;line-height:18px;border-radius:var(--knu-r-sm)}",
      ".knu-btn:disabled{opacity:.4;cursor:not-allowed}",
      ".knu-btn:focus-visible,.knu-icon-btn:focus-visible,.knu-disclosure:focus-visible,.knu-text-btn:focus-visible,.knu-link:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--knu-info));outline-offset:1px}",
      ".knu-btn-primary{background:var(--dsw-alias-button-primary-fill,#1f1f1f);color:var(--dsw-alias-label-primary-foreground,#fff)}",
      ".knu-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,#3a3a3a)}",
      ".knu-btn-outline{box-shadow:inset 0 0 0 var(--knu-hair) var(--knu-line-strong)}",
      ".knu-btn-outline:hover:not(:disabled),.knu-btn-ghost:hover:not(:disabled){background:var(--knu-hover)}",
      ".knu-btn-danger{color:var(--knu-err)}",
      ".knu-btn-danger.knu-btn-primary{background:var(--knu-err);color:#fff}",
      ".knu-icon-btn{display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;padding:0;border:0;border-radius:var(--knu-r-sm);background:transparent;color:var(--knu-muted);cursor:pointer}",
      ".knu-icon-btn:hover:not(:disabled){background:var(--knu-hover);color:var(--knu-text)}",
      ".knu-tag{display:inline-flex;align-items:center;gap:4px;flex:none;padding:1px 8px;border-radius:999px;font-size:11px;line-height:17px;font-weight:500;white-space:nowrap}",
      ".knu-tag-ok{background:color-mix(in srgb,var(--knu-ok) 10%,transparent);color:var(--knu-ok)}",
      ".knu-tag-warn{background:color-mix(in srgb,var(--knu-warn) 12%,transparent);color:var(--knu-warn)}",
      ".knu-tag-err{background:color-mix(in srgb,var(--knu-err) 10%,transparent);color:var(--knu-err)}",
      ".knu-tag-neutral{background:var(--dsw-alias-bg-module-platform,rgba(0,0,0,.05));color:var(--knu-muted)}",
      ".knu-tag-dot:before{content:'';width:6px;height:6px;border-radius:50%;background:currentColor}",
      "dialog.knu-modal{width:min(580px,calc(100vw - 32px));max-width:none;max-height:min(780px,calc(100vh - 48px));margin:auto;padding:0;border:0;border-radius:var(--dsw-radius-panel,16px);background:var(--knu-surface);color:var(--knu-text);box-shadow:var(--dsw-elevation-prominent,0 16px 48px rgba(0,0,0,.2));font-size:13px;line-height:20px;overflow:hidden}",
      "dialog.knu-modal[open]{display:flex;flex-direction:column}",
      "dialog.knu-modal.knu-modal-sm{width:min(420px,calc(100vw - 32px))}",
      "dialog.knu-modal::backdrop{background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.4))}",
      ".knu-modal-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex:none;padding:20px 14px 12px 24px}",
      ".knu-modal-title{margin:0;font-size:16px;line-height:24px;font-weight:500}",
      ".knu-modal-body{flex:1;min-height:0;overflow:auto;padding:0 24px 20px}",
      ".knu-modal-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:none;padding:0 24px 24px}",
      ".knu-stack{display:flex;flex-direction:column;gap:12px}",
      ".knu-section{display:flex;flex-direction:column;gap:10px}",
      ".knu-section+.knu-section{margin-top:20px}",
      ".knu-section-head{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 10px}",
      ".knu-section-title{margin:0;font-size:14px;line-height:20px;font-weight:500}",
      ".knu-section-hint{font-size:12px;line-height:18px;color:var(--knu-muted)}",
      ".knu-list{margin:0;padding:0;list-style:none;border-radius:var(--knu-r-lg);background:var(--knu-raised);box-shadow:inset 0 0 0 var(--knu-hair) var(--knu-line-strong)}",
      ".knu-account{display:flex;align-items:center;gap:12px;padding:12px 14px}",
      ".knu-account+.knu-account{border-top:var(--knu-hair) solid var(--knu-line)}",
      ".knu-avatar{display:inline-flex;align-items:center;justify-content:center;flex:none;width:32px;height:32px;border-radius:50%;background:color-mix(in srgb,var(--knu-info) 14%,transparent);color:var(--knu-info);font-size:14px;font-weight:600}",
      ".knu-avatar-off{background:var(--dsw-alias-bg-module-platform,rgba(0,0,0,.05));color:var(--knu-subtle)}",
      ".knu-account-main{display:flex;flex-direction:column;gap:2px;flex:1;min-width:0}",
      ".knu-account-name{display:flex;align-items:center;flex-wrap:wrap;gap:6px;font-size:14px;line-height:20px;font-weight:500}",
      ".knu-account-meta{overflow:hidden;font-size:12px;line-height:18px;color:var(--knu-muted);text-overflow:ellipsis;white-space:nowrap}",
      ".knu-account-side{display:flex;align-items:center;gap:6px;flex:none}",
      ".knu-empty{display:flex;flex-direction:column;align-items:flex-start;gap:12px;padding:16px;border-radius:var(--knu-r-lg);background:var(--knu-raised);box-shadow:inset 0 0 0 var(--knu-hair) var(--knu-line-strong);color:var(--knu-muted)}",
      ".knu-empty p{margin:0}",
      ".knu-note{margin:0;padding:8px 12px;border-radius:var(--knu-r-md);font-size:12px;line-height:18px}",
      ".knu-note-ok{background:color-mix(in srgb,var(--knu-ok) 10%,transparent);color:var(--knu-ok)}",
      ".knu-note-err{background:color-mix(in srgb,var(--knu-err) 10%,transparent);color:var(--knu-err)}",
      ".knu-note-warn{background:color-mix(in srgb,var(--knu-warn) 12%,transparent);color:var(--knu-warn)}",
      ".knu-muted{color:var(--knu-muted)}",
      ".knu-inline{display:inline-flex;align-items:center;gap:6px}",
      ".knu-disclosure{display:flex;align-items:center;justify-content:space-between;width:100%;padding:0;border:0;background:transparent;color:var(--knu-text);font:inherit;font-size:14px;line-height:20px;font-weight:500;text-align:left;cursor:pointer}",
      ".knu-disclosure svg{color:var(--knu-muted);transition:transform .15s ease}",
      ".knu-disclosure[aria-expanded=true] svg{transform:rotate(180deg)}",
      ".knu-form{display:flex;flex-direction:column;gap:12px;padding:14px 16px;border-radius:var(--knu-r-lg);background:var(--knu-raised);box-shadow:inset 0 0 0 var(--knu-hair) var(--knu-line-strong)}",
      ".knu-field{display:flex;flex-direction:column;gap:5px;min-width:0}",
      ".knu-label{font-size:12px;line-height:18px;color:var(--knu-muted)}",
      ".knu-input,.knu-textarea{width:100%;padding:6px 10px;border:0;border-radius:var(--knu-r-md);background:var(--knu-surface);box-shadow:inset 0 0 0 var(--knu-hair) var(--knu-line-strong);color:var(--knu-text);font:inherit;font-size:13px}",
      ".knu-input{height:32px}",
      ".knu-textarea{min-height:76px;line-height:20px;resize:vertical;font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace)}",
      ".knu-row{display:flex;align-items:center;flex-wrap:wrap;gap:8px}",
      ".knu-row-end{justify-content:flex-end}",
      ".knu-foot-note{display:flex;align-items:flex-start;gap:6px;margin:16px 0 0;font-size:12px;line-height:18px;color:var(--knu-subtle)}",
      ".knu-auth{display:flex;flex-direction:column;align-items:center;gap:12px;padding:4px 0;text-align:center}",
      ".knu-auth-text{max-width:420px;margin:0;font-size:14px;line-height:22px}",
      ".knu-auth-sub{margin:0;font-size:12px;line-height:18px;color:var(--knu-muted)}",
      ".knu-code{padding:10px 20px;border-radius:var(--knu-r-lg);background:var(--knu-raised);box-shadow:inset 0 0 0 var(--knu-hair) var(--knu-line-strong);font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:28px;line-height:38px;font-weight:600;letter-spacing:.14em;user-select:all}",
      ".knu-result-icon{display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:50%}",
      ".knu-result-ok{background:color-mix(in srgb,var(--knu-ok) 12%,transparent);color:var(--knu-ok)}",
      ".knu-result-warn{background:color-mix(in srgb,var(--knu-warn) 12%,transparent);color:var(--knu-warn)}",
      ".knu-result-err{background:color-mix(in srgb,var(--knu-err) 10%,transparent);color:var(--knu-err)}",
      ".knu-spinner{display:inline-block;flex:none;width:12px;height:12px;border:2px solid color-mix(in srgb,currentColor 25%,transparent);border-top-color:currentColor;border-radius:50%;animation:knu-spin .8s linear infinite}",
      "@keyframes knu-spin{to{transform:rotate(360deg)}}",
      "@media (prefers-reduced-motion:reduce){.knu-spinner{animation:none}.knu-disclosure svg{transition:none}}",
      ".knu-link,.knu-text-btn{color:var(--knu-info);font-size:12px;line-height:18px;text-decoration:none}",
      ".knu-text-btn{padding:0;border:0;background:transparent;font:inherit;cursor:pointer}",
      ".knu-link:hover,.knu-text-btn:hover{text-decoration:underline}",
      ".knu-card{display:flex;align-items:flex-start;gap:12px;margin:16px 0 8px;padding:14px 16px;border-radius:var(--knu-r-lg);background:var(--knu-surface);box-shadow:inset 0 0 0 var(--knu-hair) var(--knu-line-strong);color:var(--knu-text);font-size:13px;line-height:20px}",
      ".knu-card-icon{display:inline-flex;align-items:center;justify-content:center;flex:none;width:32px;height:32px;border-radius:50%;background:color-mix(in srgb,var(--knu-warn) 12%,transparent);color:var(--knu-warn)}",
      ".knu-card-icon-ok{background:color-mix(in srgb,var(--knu-ok) 12%,transparent);color:var(--knu-ok)}",
      ".knu-card-main{display:flex;flex-direction:column;gap:4px;flex:1;min-width:0}",
      ".knu-card-title{margin:0;font-size:14px;line-height:20px;font-weight:500}",
      ".knu-card-text{margin:0;color:var(--knu-muted)}",
      ".knu-card-actions{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin-top:8px}",
      ".knu-action-card{display:flex;flex-direction:column;gap:12px;margin:16px 0 8px;padding:14px 16px;border-radius:var(--knu-r-lg);background:var(--knu-surface);box-shadow:inset 0 0 0 var(--knu-hair) var(--knu-line-strong);color:var(--knu-text);font-size:13px;line-height:20px}",
      ".knu-action-head{display:flex;align-items:center;justify-content:space-between;gap:8px}",
      ".knu-action-list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;border-radius:var(--knu-r-md);background:var(--knu-raised);box-shadow:inset 0 0 0 var(--knu-hair) var(--knu-line)}",
      ".knu-action-item{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:8px 12px;border-top:var(--knu-hair) solid var(--knu-line)}",
      ".knu-action-item:first-child{border-top:0}",
      ".knu-action-state{flex:none;font-size:12px;color:var(--knu-muted)}",
      ".knu-action-state-ok{color:var(--knu-ok)}",
      ".knu-action-state-err{color:var(--knu-err)}",
      ".knu-settings{max-width:640px;padding:4px 0 12px;color:var(--knu-text);font-size:13px;line-height:20px}",
      ".knu-settings-hint{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;margin:0 0 16px;font-size:12px;line-height:18px;color:var(--knu-muted)}",
      ".knu-confirm-text{margin:0;font-size:14px;line-height:22px}",
      ".knu-prompt-box{width:100%;min-height:64px;padding:10px 12px;border:0;border-radius:var(--knu-r-md);background:var(--knu-raised);box-shadow:inset 0 0 0 var(--knu-hair) var(--knu-line-strong);color:var(--knu-text);font:inherit;font-size:13px;line-height:20px;resize:none}",
    ].join("\n");

    var EXAMPLES_CSS = [
      ".knx{--knx-brand:var(--knx-brand-l);--knx-on-brand:var(--knx-on-brand-l);--knx-glow:var(--knx-glow-l);--knx-glow-core:rgba(255,255,255,.75);--knx-fallback:var(--knx-fallback-l);--knx-ring:rgba(15,23,42,.07);--knx-card-bg:rgba(255,255,255,.68);--knx-card-bg-hover:rgba(255,255,255,.88);--knx-card-line:rgba(255,255,255,.92);--knx-card-ring:rgba(15,23,42,.07);--knx-card-shadow:0 1px 2px rgba(15,23,42,.05),0 8px 24px -14px rgba(15,23,42,.24);--knx-card-shadow-hover:0 2px 6px rgba(15,23,42,.06),0 18px 36px -16px rgba(15,23,42,.32);--knx-go-bg:rgba(15,23,42,.06);display:flex;flex-direction:column;gap:12px;color:var(--knu-text)}",
      "body[data-ds-dark-theme] .knx{--knx-brand:var(--knx-brand-d);--knx-on-brand:var(--knx-on-brand-d);--knx-glow:var(--knx-glow-d);--knx-glow-core:rgba(255,255,255,.06);--knx-fallback:var(--knx-fallback-d);--knx-ring:rgba(255,255,255,.08);--knx-card-bg:rgba(15,23,42,.52);--knx-card-bg-hover:rgba(30,41,59,.68);--knx-card-line:rgba(255,255,255,.08);--knx-card-ring:rgba(0,0,0,.3);--knx-card-shadow:0 1px 2px rgba(0,0,0,.3),0 10px 28px -14px rgba(0,0,0,.7);--knx-card-shadow-hover:0 2px 6px rgba(0,0,0,.35),0 20px 40px -16px rgba(0,0,0,.8);--knx-go-bg:rgba(255,255,255,.08)}",
      ".knx-head{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 10px}",
      ".knx-title{margin:0;font-size:14px;line-height:20px;font-weight:500}",
      ".knx-hint{font-size:12px;line-height:18px;color:var(--knu-muted)}",
      ".knx-panel{position:relative;isolation:isolate;overflow:hidden;padding:clamp(20px,5vw,40px) clamp(14px,4.5vw,36px);border-radius:20px;background:var(--knx-fallback)}",
      ".knx-panel::after{content:'';position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 1px var(--knx-ring);pointer-events:none}",
      ".knx-glow{position:absolute;inset:0;z-index:-1;background:radial-gradient(260px circle at var(--knx-x,50%) var(--knx-y,50%),var(--knx-glow-core),transparent 70%),radial-gradient(480px circle at var(--knx-x,50%) var(--knx-y,50%),var(--knx-glow),transparent 72%);opacity:0;transition:opacity .6s ease;pointer-events:none}",
      ".knx-panel[data-glow] .knx-glow{opacity:1}",
      ".knx-list{display:flex;flex-direction:column;gap:10px;max-width:760px;margin:0 auto}",
      ".knx-card{display:flex;align-items:center;gap:16px;width:100%;min-height:68px;padding:14px 14px 14px 18px;border:1px solid var(--knx-card-line);border-radius:16px;background:var(--knx-card-bg);box-shadow:0 0 0 .5px var(--knx-card-ring),var(--knx-card-shadow);-webkit-backdrop-filter:blur(18px) saturate(1.5);backdrop-filter:blur(18px) saturate(1.5);color:var(--knu-text);font:inherit;font-size:14px;line-height:22px;text-align:left;cursor:pointer;transition:translate .28s cubic-bezier(.2,.8,.2,1),background-color .22s ease,box-shadow .28s ease}",
      ".knx-card:hover:not(:disabled){translate:0 -2px;background-color:var(--knx-card-bg-hover);box-shadow:0 0 0 .5px var(--knx-card-ring),var(--knx-card-shadow-hover)}",
      ".knx-text{display:-webkit-box;flex:1;min-width:0;overflow:hidden;-webkit-box-orient:vertical;-webkit-line-clamp:3}",
      ".knx-mention{display:inline-flex;align-items:center;gap:5px;height:22px;margin-right:6px;vertical-align:bottom;color:var(--knx-brand);font-weight:600}",
      ".knx-mention img{flex:none;width:16px;height:16px}",
      ".knx-go{display:inline-flex;align-items:center;justify-content:center;flex:none;width:32px;height:32px;border-radius:50%;background:var(--knx-go-bg);color:var(--knu-muted)}",
      ".knx-card:hover:not(:disabled) .knx-go{background:var(--knx-brand);color:var(--knx-on-brand)}",
      "@media (prefers-reduced-motion:reduce){.knx-glow{display:none}.knx-card{transition:none}.knx-card:hover:not(:disabled){translate:none}}",
    ].join("\n");

    // ---- Session event projection (mirrors event-projection.js) ----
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

    function isCardKind(kind) {
      return kind === AUTH_REQUIRED_KIND || kind === ACTION_PENDING_KIND;
    }

    function extractPayload(value) {
      if (typeof value === "string") {
        if (value.indexOf(AUTH_REQUIRED_KIND) === -1 && value.indexOf(ACTION_PENDING_KIND) === -1) return null;
        try {
          return extractPayload(JSON.parse(value));
        } catch (_) {
          return null;
        }
      }
      if (!value || typeof value !== "object" || isFailedValue(value)) return null;
      if (isCardKind(value.kind)) return value;
      var keys = ["structuredContent", "value", "result", "message"];
      for (var i = 0; i < keys.length; i++) {
        if (value[keys[i]] != null) {
          var found = extractPayload(value[keys[i]]);
          if (found) return found;
        }
      }
      if (Array.isArray(value.content)) {
        for (var j = 0; j < value.content.length; j++) {
          var block = value.content[j];
          if (block && block.type === "text" && typeof block.text === "string") {
            var foundText = extractPayload(block.text);
            if (foundText) return foundText;
          }
        }
      }
      return null;
    }

    function projectionValueOf(state) {
      return {
        turn: state.turn,
        authRequired: state.authRequired,
        pendingActions: state.pendingActions,
        actionStatusById: state.actionStatusById,
      };
    }

    function refreshProjection(state) {
      var authRequired = null;
      var pendingActions = [];
      state.calls.forEach(function (call, callId) {
        var result = state.results.get(callId);
        if (!result || result.failed || !result.payload) return;
        var p = result.payload;
        if (p.kind === ACTION_PENDING_KIND) {
          if (typeof p.actionId === "string" && Array.isArray(p.items) && p.items.length) {
            pendingActions.push({
              seq: result.seq,
              callId: callId,
              actionId: p.actionId,
              action: "delete",
              title: typeof p.title === "string" ? p.title : "",
              items: p.items.filter(function (it) { return it && typeof it === "object"; }),
              skipped: Array.isArray(p.skipped) ? p.skipped.filter(function (it) { return it && typeof it === "object"; }) : [],
            });
          }
          return;
        }
        if (!authRequired || (result.seq || 0) >= (authRequired.seq || 0)) {
          authRequired = {
            seq: result.seq,
            callId: callId,
            toolName: call.name,
            reason: typeof p.reason === "string" ? p.reason : "no-account",
            message: typeof p.message === "string" ? p.message : "",
            serverUrl: typeof p.serverUrl === "string" ? p.serverUrl : "",
          };
        }
      });
      pendingActions.sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); });
      var actionStatusById = {};
      state.records.forEach(function (rec) {
        if (rec.type === ACTION_RECORD_TYPE && rec.data && typeof rec.data.actionId === "string" && typeof rec.data.status === "string") {
          actionStatusById[rec.data.actionId] = {
            status: rec.data.status,
            results: Array.isArray(rec.data.results) ? rec.data.results : [],
          };
        }
      });
      var next = Object.assign({}, state, {
        authRequired: authRequired,
        pendingActions: pendingActions,
        actionStatusById: actionStatusById,
      });
      next.value = projectionValueOf(next);
      return next;
    }

    function initialProjection(turn) {
      var st = {
        turn: turn,
        calls: new Map(),
        results: new Map(),
        records: [],
        invalidated: new Set(),
        replacedRanges: [],
        authRequired: null,
        pendingActions: [],
        actionStatusById: {},
      };
      st.value = projectionValueOf(st);
      return st;
    }

    function updateProjection(state, event) {
      if (!state || (event.data && event.data.turn != null && event.data.turn !== state.turn)) return state;
      if (event.surfaceOp && event.surfaceOp.op === "replace") {
        var startSeq = event.surfaceOp.startSeq;
        var endSeq = event.surfaceOp.endSeq;
        if (typeof startSeq !== "number" || typeof endSeq !== "number" || startSeq > endSeq) return state;
        var range = { startSeq: startSeq, endSeq: endSeq };
        var invalidated = new Set(state.invalidated);
        state.calls.forEach(function (call, id) {
          var res = state.results.get(id);
          if (withinRanges(call.callSeq, [range]) || (res && withinRanges(res.seq, [range]))) invalidated.add(id);
        });
        var nextCalls = new Map();
        state.calls.forEach(function (v, k) { if (!invalidated.has(k)) nextCalls.set(k, v); });
        var nextResults = new Map();
        state.results.forEach(function (v, k) { if (!invalidated.has(k)) nextResults.set(k, v); });
        return refreshProjection(Object.assign({}, state, {
          calls: nextCalls,
          results: nextResults,
          records: state.records.filter(function (rec) { return !withinRanges(rec.seq, [range]); }),
          invalidated: invalidated,
          replacedRanges: state.replacedRanges.concat([range]),
        }));
      }

      if (event.type === ACTION_RECORD_TYPE) {
        if (withinRanges(event.seq, state.replacedRanges)) return state;
        for (var r = 0; r < state.records.length; r++) {
          if (state.records[r].seq === event.seq) return state;
        }
        return refreshProjection(Object.assign({}, state, {
          records: state.records.concat([{ seq: event.seq, type: event.type, data: event.data }]),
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
        var callsCopy = new Map(state.calls);
        callsCopy.set(cid, { callSeq: event.seq, name: name });
        return refreshProjection(Object.assign({}, state, { calls: callsCopy }));
      }

      if (event.type !== "tool/result" || event.surfaceOp !== "append") return state;
      var resCallId = callIdentity(event);
      var callItem = state.calls.get(resCallId);
      if (!callItem || state.results.has(resCallId) || state.invalidated.has(resCallId)) return state;
      if (withinRanges(event.seq, state.replacedRanges) || withinRanges(callItem.callSeq, state.replacedRanges)) return state;
      if (typeof event.seq === "number" && event.seq <= callItem.callSeq) return state;

      var failedFlag = isFailedValue(event.data);
      var payload = failedFlag ? null : extractPayload(event.data);
      var resultsCopy = new Map(state.results);
      resultsCopy.set(resCallId, { seq: event.seq, failed: failedFlag, payload: payload });
      return refreshProjection(Object.assign({}, state, { results: resultsCopy }));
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
          event.type === ACTION_RECORD_TYPE ||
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
        var state = context.state;
        if (scope !== "turn" || !state) return null;
        if (previous && previous.kind === "turn" && previous.turn === state.turn && previous.value === state.value) {
          return previous;
        }
        return { kind: "turn", turn: state.turn, key: KEY, value: state.value };
      },
    };

    // ---- RPC helpers ----
    function rpcCall(connection, method, args, signal) {
      if (!connection || !connection.rpc || typeof connection.rpc.call !== "function") {
        return Promise.resolve({ ok: false, error: { code: "NO_CONNECTION", message: "当前未连接宿主 RPC 服务。" } });
      }
      return connection.rpc.call("/api", "kaneo/" + method, { args: args || {} }, signal);
    }

    function extractRpcError(res, fallback) {
      if (res && res.error) {
        if (typeof res.error === "string") return res.error;
        if (typeof res.error.message === "string" && res.error.message) return res.error.message;
      }
      if (res && typeof res.message === "string" && res.message) return res.message;
      return fallback || "操作失败，请重试。";
    }

    function callRpc(connection, method, args, signal) {
      return Promise.resolve()
        .then(function () { return rpcCall(connection, method, args, signal); })
        .then(function (res) {
          if (res && res.ok === true) return res.value;
          throw new Error(extractRpcError(res, "请求失败，请重试。"));
        });
    }

    function errorText(err, fallback) {
      if (err && typeof err.message === "string" && err.message) return err.message;
      return fallback || "操作失败，请重试。";
    }

    function noop() {}

    function isAccountState(value) {
      return !!value && typeof value === "object" && Array.isArray(value.accounts);
    }

    function activeAccountOf(state) {
      if (!isAccountState(state) || !state.activeAccountId) return null;
      for (var i = 0; i < state.accounts.length; i++) {
        if (state.accounts[i] && state.accounts[i].id === state.activeAccountId) return state.accounts[i];
      }
      return null;
    }

    function hasUsableAccount(state) {
      var active = activeAccountOf(state);
      return !!active && active.status === "ok";
    }

    function displayName(account) {
      if (!account) return "";
      return String(account.name || account.email || account.id || "");
    }

    function fullName(account) {
      if (!account) return "";
      var n = account.name ? String(account.name) : "";
      var e = account.email ? String(account.email) : "";
      if (n && e && n !== e) return n + "（" + e + "）";
      return n || e || String(account.id || "");
    }

    function pad2(n) {
      return n < 10 ? "0" + n : String(n);
    }

    function formatClock(iso) {
      if (!iso) return "";
      var d = new Date(iso);
      if (isNaN(d.getTime())) return "";
      return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
    }

    function formatRepoMappingsText(list) {
      if (!Array.isArray(list) || !list.length) return "";
      return list
        .map(function (m) {
          if (!m || !m.projectKey || !m.repo) return "";
          var suffix = m.baseBranch && m.baseBranch !== "main" ? " @" + m.baseBranch : "";
          return m.projectKey + " = " + m.repo + suffix;
        })
        .filter(Boolean)
        .join("\n");
    }

    function parseRepoMappingsText(raw) {
      var lines = String(raw || "").split(/\r?\n/);
      var out = [];
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (!line || line.charAt(0) === "#") continue;
        var eq = line.indexOf("=");
        if (eq === -1) return { error: "第 " + (i + 1) + " 行格式应为：项目代号或名称 = owner/repo（可选 @基准分支）" };
        var projectKey = line.slice(0, eq).trim();
        var rhs = line.slice(eq + 1).trim();
        var at = rhs.indexOf("@");
        var repo = (at === -1 ? rhs : rhs.slice(0, at)).trim();
        var baseBranch = (at === -1 ? "main" : rhs.slice(at + 1)).trim() || "main";
        if (!projectKey || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
          return { error: "第 " + (i + 1) + " 行仓库格式不对，需要写成 owner/repo（如 myorg/myrepo）。" };
        }
        out.push({ projectKey: projectKey, repo: repo, baseBranch: baseBranch });
      }
      return { value: out };
    }

    var EMPTY_SNAPSHOT = { status: "idle", state: null, error: "" };

    function createAccountStore(getConnection) {
      var snapshot = EMPTY_SNAPSHOT;
      var listeners = [];
      var inflight = null;
      var fetchedAt = 0;

      function publish(patch) {
        snapshot = Object.assign({}, snapshot, patch);
        listeners.slice().forEach(function (fn) {
          try { fn(); } catch (_) {}
        });
      }

      function refresh() {
        if (inflight) return inflight;
        if (!snapshot.state) publish({ status: "loading", error: "" });
        inflight = callRpc(getConnection(), "getState", {})
          .then(function (value) {
            if (!isAccountState(value)) throw new Error("插件返回的账户信息格式不对。");
            return value;
          })
          .then(function (value) {
            inflight = null;
            fetchedAt = Date.now();
            publish({ status: "ready", state: value, error: "" });
            return value;
          }, function (err) {
            inflight = null;
            publish({ status: "error", error: errorText(err, "读取账户失败。") });
            throw err;
          });
        return inflight;
      }

      return {
        getSnapshot: function () { return snapshot; },
        subscribe: function (fn) {
          listeners.push(fn);
          return function () {
            var idx = listeners.indexOf(fn);
            if (idx !== -1) listeners.splice(idx, 1);
          };
        },
        refresh: refresh,
        ensure: function (maxAgeMs) {
          if (inflight) return;
          var limit = typeof maxAgeMs === "number" ? maxAgeMs : 15000;
          if (snapshot.status !== "ready" || Date.now() - fetchedAt > limit) refresh().catch(noop);
        },
        apply: function (state) {
          if (!isAccountState(state)) return false;
          fetchedAt = Date.now();
          publish({ status: "ready", state: state, error: "" });
          return true;
        },
      };
    }

    function useAccountSnapshot(store, maxAgeMs) {
      var [snap, setSnap] = useState(function () {
        return store ? store.getSnapshot() : EMPTY_SNAPSHOT;
      });
      useEffect(function () {
        if (!store) return undefined;
        setSnap(store.getSnapshot());
        var unsubscribe = store.subscribe(function () {
          setSnap(store.getSnapshot());
        });
        if (maxAgeMs !== false) store.ensure(maxAgeMs);
        return unsubscribe;
      }, [store]);
      return snap;
    }

    function createServices(getSvc, fallbackConnection) {
      return {
        connection: function () { return getSvc("connection") || fallbackConnection; },
        workspace: function () { return getSvc("uiWorkspace"); },
        navigation: function () { return getSvc("pluginNavigation"); },
      };
    }

    function serviceOf(services, svcName) {
      if (!services || typeof services[svcName] !== "function") return undefined;
      try {
        return services[svcName]();
      } catch (_) {
        return undefined;
      }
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

    function canOpenPluginPage(services) {
      var nav = serviceOf(services, "navigation");
      return !!nav && typeof nav.openBundle === "function";
    }

    function openPluginPage(services) {
      var nav = serviceOf(services, "navigation");
      if (!nav || typeof nav.openBundle !== "function") return;
      try { nav.openBundle(PACKAGE_NAME); } catch (_) {}
    }

    function isHttpUrl(url) {
      return typeof url === "string" && /^https?:\/\//i.test(url);
    }

    function openExternal(url) {
      if (!isHttpUrl(url) || typeof window === "undefined" || !window || typeof window.open !== "function") return;
      try { window.open(url, "_blank", "noopener"); } catch (_) {}
    }

    function hostOf(url) {
      if (!isHttpUrl(url)) return "";
      try { return new URL(url).host; } catch (_) { return ""; }
    }

    function ownsSubject(subject) {
      return !!subject && subject.kind === "bundle" && !!subject.pkg && subject.pkg.name === PACKAGE_NAME;
    }

    var ICON_PATHS = {
      close: ["M5.5 5.5l9 9", "M14.5 5.5l-9 9"],
      plus: ["M10 4.5v11", "M4.5 10h11"],
      chevron: ["M5.5 8l4.5 4.5L14.5 8"],
      user: ["M10 10.2a3.1 3.1 0 1 0 0-6.2 3.1 3.1 0 0 0 0 6.2z", "M4.2 16.2c1.1-2.5 3.2-3.8 5.8-3.8s4.7 1.3 5.8 3.8"],
      spark: ["M10 3.2l1.5 4.2 4.3 1.6-4.3 1.6L10 14.8l-1.5-4.2-4.3-1.6 4.3-1.6z"],
      next: ["M4.5 10h11", "M11 5.5l4.5 4.5-4.5 4.5"],
      check: ["M5 10.4l3.2 3.1L15 6.7"],
      alert: ["M10 3.6l7 12.4H3z", "M10 8.4v3.4", "M10 14.1v.1"],
      lock: ["M6.4 9V7.2a3.6 3.6 0 0 1 7.2 0V9", "M5 9h10a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1z"],
      cross: ["M10 16.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z", "M7.7 7.7l4.6 4.6", "M12.3 7.7l-4.6 4.6"],
      clock: ["M10 16.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z", "M10 6.5V10l2.4 1.5"],
    };

    function icon(iconName, size) {
      var s = size || 16;
      var paths = ICON_PATHS[iconName] || [];
      return h("svg", {
        width: s,
        height: s,
        viewBox: "0 0 20 20",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.6,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
        focusable: "false",
      }, paths.map(function (d, i) { return h("path", { key: i, d: d }); }));
    }

    function noteBlock(note) {
      if (!note) return null;
      return h("p", { className: "knu-note knu-note-" + note.tone, role: note.tone === "err" ? "alert" : "status" }, note.text);
    }

    function resultBlock(tone, iconName, text, sub) {
      return h("div", { className: "knu-auth", role: "status" },
        h("span", { className: "knu-result-icon knu-result-" + tone }, icon(iconName, 22)),
        h("p", { className: "knu-auth-text" }, text),
        sub ? h("p", { className: "knu-auth-sub" }, sub) : null,
      );
    }

    var dialogSeq = 0;

    function Modal(props) {
      var ref = useRef(null);
      var pressedBackdrop = useRef(false);
      var idRef = useRef("");
      if (!idRef.current) {
        dialogSeq += 1;
        idRef.current = "knu-dialog-" + dialogSeq;
      }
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

      function requestClose() {
        if (props.onClose) props.onClose();
      }

      return h("dialog", {
        ref: ref,
        className: "knu knu-modal" + (props.size === "sm" ? " knu-modal-sm" : ""),
        "aria-labelledby": idRef.current + "-title",
        onCancel: function (event) { event.preventDefault(); requestClose(); },
        onKeyDown: function (event) { event.stopPropagation(); },
        onMouseDown: function (event) { pressedBackdrop.current = event.target === event.currentTarget; },
        onClick: function (event) {
          event.stopPropagation();
          if (props.dismissOnBackdrop && pressedBackdrop.current && event.target === event.currentTarget) requestClose();
          pressedBackdrop.current = false;
        },
      },
        h("style", null, UI_CSS),
        h("div", { className: "knu-modal-head" },
          h("h2", { id: idRef.current + "-title", className: "knu-modal-title" }, props.title),
          h("button", { type: "button", className: "knu-icon-btn", "aria-label": "关闭", onClick: requestClose }, icon("close")),
        ),
        h("div", { className: "knu-modal-body" }, props.body),
        props.footer ? h("div", { className: "knu-modal-foot" }, props.footer) : null,
      );
    }

    function ConfirmDialog(props) {
      var busy = !!props.busy;
      return h(Modal, {
        size: "sm",
        title: props.title,
        onClose: busy ? noop : props.onCancel,
        dismissOnBackdrop: !busy,
        body: h("div", { className: "knu-stack" },
          h("p", { className: "knu-confirm-text" }, props.message),
          props.error ? h("p", { className: "knu-note knu-note-err", role: "alert" }, props.error) : null,
        ),
        footer: [
          h("button", { key: "cancel", type: "button", className: "knu-btn knu-btn-outline", disabled: busy, onClick: props.onCancel }, "取消"),
          h("button", {
            key: "confirm",
            type: "button",
            className: "knu-btn knu-btn-primary" + (props.danger ? " knu-btn-danger" : ""),
            disabled: busy,
            onClick: props.onConfirm,
          }, busy ? "处理中…" : props.confirmLabel),
        ],
      });
    }

    function pollDelay(interval) {
      var seconds = Number(interval);
      if (!Number.isFinite(seconds) || seconds <= 0) seconds = 3;
      return Math.min(Math.max(seconds, 1), 30) * 1000;
    }

    function AuthorizeDialog(props) {
      var store = props.store;
      var services = props.services;
      var [phase, setPhase] = useState("starting");
      var [request, setRequest] = useState(null);
      var [account, setAccount] = useState(null);
      var [message, setMessage] = useState("");
      var runRef = useRef(null);
      var latest = useRef(props);
      latest.current = props;

      function connection() {
        return serviceOf(services, "connection");
      }

      function stop() {
        var run = runRef.current;
        runRef.current = null;
        if (!run) return null;
        run.stopped = true;
        if (run.timer != null) clearTimeout(run.timer);
        run.timer = null;
        return run;
      }

      function schedule(run, req) {
        run.timer = setTimeout(function () {
          run.timer = null;
          poll(run, req);
        }, pollDelay(req.interval));
      }

      function poll(run, req) {
        if (run.stopped) return;
        callRpc(connection(), "pollAuthorization", { requestId: req.requestId }).then(function (res) {
          if (run.stopped) return;
          run.failures = 0;
          var status = res && res.status;
          if (status === "approved") {
            stop();
            if (store && !store.apply(res.state)) store.refresh().catch(noop);
            setAccount(res.account || null);
            setPhase("approved");
            if (latest.current.onApproved) latest.current.onApproved(res.account || null);
          } else if (status === "denied" || status === "expired") {
            stop();
            setPhase(status);
          } else if (status === "error") {
            stop();
            setMessage((res && res.message) || "授权没有完成，请重试。");
            setPhase("error");
          } else {
            var nextReq = res && res.interval ? Object.assign({}, req, { interval: res.interval }) : req;
            schedule(run, nextReq);
          }
        }).catch(function (err) {
          if (run.stopped) return;
          run.failures = (run.failures || 0) + 1;
          if (run.failures < 3) {
            schedule(run, req);
            return;
          }
          stop();
          setMessage(errorText(err, "查询授权结果失败，请重试。"));
          setPhase("error");
        });
      }

      function begin() {
        stop();
        var run = { stopped: false, cancelled: false, timer: null, requestId: null, failures: 0 };
        runRef.current = run;
        setPhase("starting");
        setRequest(null);
        setAccount(null);
        setMessage("");
        callRpc(connection(), "startAuthorization", {}).then(function (req) {
          if (!req || typeof req.requestId !== "string" || !req.requestId) {
            throw new Error("Kaneo 没有返回授权请求，请重试。");
          }
          if (run.stopped) {
            if (run.cancelled) callRpc(connection(), "cancelAuthorization", { requestId: req.requestId }).catch(noop);
            return;
          }
          run.requestId = req.requestId;
          setRequest(req);
          setPhase("waiting");
          openExternal(req.verifyUrl);
          schedule(run, req);
        }).catch(function (err) {
          if (run.stopped) return;
          stop();
          setMessage(errorText(err, "无法发起授权，请重试。"));
          setPhase("error");
        });
      }

      useEffect(function () {
        begin();
        return function () { stop(); };
      }, []);

      function finish() {
        if (latest.current.onClose) latest.current.onClose();
      }

      function cancel() {
        var run = stop();
        var requestId = (run && run.requestId) || null;
        if (run) run.cancelled = true;
        if (requestId) callRpc(connection(), "cancelAuthorization", { requestId: requestId }).catch(noop);
        finish();
      }

      var waiting = phase === "starting" || phase === "waiting";
      var cancelButton = h("button", { key: "cancel", type: "button", className: "knu-btn knu-btn-outline", onClick: cancel }, "取消");
      var closeButton = h("button", { key: "close", type: "button", className: "knu-btn knu-btn-outline", onClick: finish }, "关闭");
      var retryButton = h("button", { key: "retry", type: "button", className: "knu-btn knu-btn-primary", onClick: begin }, "重试");
      var body;
      var footer;

      if (phase === "starting") {
        body = h("div", { className: "knu-auth", role: "status" },
          props.intro ? h("p", { className: "knu-auth-text" }, props.intro) : null,
          h("p", { className: "knu-auth-sub knu-inline" }, h("span", { className: "knu-spinner" }), "正在向 Kaneo 申请浏览器授权…"),
        );
        footer = [cancelButton];
      } else if (phase === "waiting" && request) {
        var verifyUrl = request.verifyUrl;
        var until = formatClock(request.expiresAt);
        var host = hostOf(verifyUrl);
        body = h("div", { className: "knu-auth", "aria-live": "polite" },
          props.intro ? h("p", { className: "knu-auth-sub" }, props.intro) : null,
          h("p", { className: "knu-auth-text" }, "已在浏览器打开 Kaneo 设备授权页，请核对下方校验码后点击「批准」"),
          h("div", { className: "knu-code", "aria-label": "校验码 " + String(request.userCode || "") }, String(request.userCode || "")),
          h("p", { className: "knu-auth-sub knu-inline" },
            h("span", { className: "knu-spinner" }),
            "等待你在浏览器中批准授权" + (until ? "（" + until + " 前有效）" : ""),
          ),
          isHttpUrl(verifyUrl)
            ? h("a", { className: "knu-link", href: verifyUrl, target: "_blank", rel: "noopener noreferrer" }, "没有自动打开？点这里打开授权页")
            : null,
          host ? h("p", { className: "knu-auth-sub" }, "授权页地址：" + host) : null,
        );
        footer = [cancelButton];
      } else if (phase === "approved") {
        body = resultBlock("ok", "check", account ? "已连接：" + fullName(account) : "已连接", props.approvedHint || null);
        footer = [h("button", { key: "done", type: "button", className: "knu-btn knu-btn-primary", onClick: finish }, "完成")];
      } else if (phase === "denied") {
        body = resultBlock("err", "cross", "你在 Kaneo 里拒绝了这次授权", "如果是误点拒绝，可以重新发起。");
        footer = [closeButton, retryButton];
      } else if (phase === "expired") {
        body = resultBlock("warn", "clock", "授权请求已过期", "有效期内未完成授权，请重新发起。");
        footer = [closeButton, retryButton];
      } else {
        body = resultBlock("err", "alert", message || "授权没有完成，请重试。");
        footer = [closeButton, retryButton];
      }

      return h(Modal, {
        title: props.title || "连接 Kaneo 研发看板账户",
        onClose: waiting ? cancel : finish,
        body: body,
        footer: footer,
      });
    }

    function PromptFallbackDialog(props) {
      var [copied, setCopied] = useState("");
      var areaRef = useRef(null);
      function copy() {
        var clip = typeof navigator !== "undefined" && navigator ? navigator.clipboard : null;
        if (clip && typeof clip.writeText === "function") {
          clip.writeText(props.prompt).then(function () { setCopied("ok"); }, function () { setCopied("manual"); });
        } else {
          setCopied("manual");
        }
      }
      return h(Modal, {
        size: "sm",
        title: "开始试用",
        dismissOnBackdrop: true,
        onClose: props.onClose,
        body: h("div", { className: "knu-stack" },
          h("p", { className: "knu-confirm-text" }, "当前页面不支持直接打开新会话，请手动新建会话后输入："),
          h("textarea", { ref: areaRef, className: "knu-prompt-box", readOnly: true, rows: 3, value: props.prompt, "aria-label": "试用提示词" }),
          copied === "ok" ? noteBlock({ tone: "ok", text: "已复制。" }) : null,
          copied === "manual" ? noteBlock({ tone: "warn", text: "请手动选中后复制。" }) : null,
        ),
        footer: [
          h("button", { key: "close", type: "button", className: "knu-btn knu-btn-outline", onClick: props.onClose }, "关闭"),
          h("button", { key: "copy", type: "button", className: "knu-btn knu-btn-primary", onClick: copy }, "复制"),
        ],
      });
    }

    function usePromptLauncher(store, services) {
      var [authPrompt, setAuthPrompt] = useState(null);
      var [fallbackPrompt, setFallbackPrompt] = useState(null);
      var [checking, setChecking] = useState(false);

      function openSession(prompt) {
        if (!startSessionWithPrompt(services, prompt)) setFallbackPrompt(prompt);
      }

      function decide(state, prompt) {
        if (hasUsableAccount(state)) openSession(prompt);
        else setAuthPrompt(prompt);
      }

      function launch(prompt) {
        if (checking) return;
        var snap = store ? store.getSnapshot() : EMPTY_SNAPSHOT;
        if (snap.status === "ready" && snap.state) {
          decide(snap.state, prompt);
          return;
        }
        if (!store) {
          setAuthPrompt(prompt);
          return;
        }
        setChecking(true);
        store.refresh().then(function (state) {
          setChecking(false);
          decide(state, prompt);
        }, function () {
          setChecking(false);
          setAuthPrompt(prompt);
        });
      }

      var dialogs = [
        authPrompt != null ? h(AuthorizeDialog, {
          key: "authorize",
          store: store,
          services: services,
          intro: "试用前需要先连接 Kaneo 账户，连接后会直接打开新会话。",
          onClose: function () { setAuthPrompt(null); },
          onApproved: function () {
            var prompt = authPrompt;
            setAuthPrompt(null);
            openSession(prompt);
          },
        }) : null,
        fallbackPrompt != null ? h(PromptFallbackDialog, {
          key: "fallback",
          prompt: fallbackPrompt,
          onClose: function () { setFallbackPrompt(null); },
        }) : null,
      ];

      return { launch: launch, checking: checking, dialogs: dialogs };
    }

    function SettingsForm(props) {
      var store = props.store;
      var services = props.services;
      var state = props.state;
      var repoTextFromState = formatRepoMappingsText(state.repoMappings);
      var [serverUrl, setServerUrl] = useState(state.serverUrl || "http://49.234.186.241:3245");
      var [githubApiUrl, setGithubApiUrl] = useState(state.githubApiUrl || "https://api.github.com");
      var [githubTokenInput, setGithubTokenInput] = useState("");
      var [repoText, setRepoText] = useState(repoTextFromState);
      var [busy, setBusy] = useState("");
      var [note, setNote] = useState(null);
      var [confirmServer, setConfirmServer] = useState(null);

      useEffect(function () {
        setServerUrl(state.serverUrl || "http://49.234.186.241:3245");
        setGithubApiUrl(state.githubApiUrl || "https://api.github.com");
        setRepoText(repoTextFromState);
      }, [state.serverUrl, state.githubApiUrl, repoTextFromState]);

      function connection() {
        return serviceOf(services, "connection");
      }

      function testServer() {
        var trimmed = String(serverUrl || "").trim();
        if (!isHttpUrl(trimmed)) {
          setNote({ tone: "err", text: "服务器地址需要以 http:// 或 https:// 开头。" });
          return;
        }
        setBusy("test");
        setNote(null);
        callRpc(connection(), "testConnection", { serverUrl: trimmed }).then(function (res) {
          setBusy("");
          setNote({
            tone: "ok",
            text: res && res.changed
              ? "可以连接到这个 Kaneo 服务器。保存设置后原来的账户会断开并需重新连接。"
              : "连接正常（Kaneo /api/health 响应成功）。",
          });
        }, function (err) {
          setBusy("");
          setNote({ tone: "err", text: errorText(err, "连接测试失败。") });
        });
      }

      function doSave(disconnectAccounts) {
        var trimmedServer = String(serverUrl || "").trim();
        var trimmedGh = String(githubApiUrl || "").trim();
        if (!isHttpUrl(trimmedServer)) {
          setNote({ tone: "err", text: "服务器地址需要以 http:// 或 https:// 开头。" });
          return;
        }
        if (trimmedGh && !isHttpUrl(trimmedGh)) {
          setNote({ tone: "err", text: "GitHub API 地址需要以 http:// 或 https:// 开头。" });
          return;
        }
        var parsedRepos = parseRepoMappingsText(repoText);
        if (parsedRepos.error) {
          setNote({ tone: "err", text: parsedRepos.error });
          return;
        }
        var patch = {
          serverUrl: trimmedServer,
          githubApiUrl: trimmedGh || "https://api.github.com",
          repoMappings: parsedRepos.value,
        };
        if (disconnectAccounts) patch.disconnectAccounts = true;
        if (githubTokenInput.trim()) patch.githubToken = githubTokenInput.trim();

        setBusy("save");
        setNote(null);
        callRpc(connection(), "saveSettings", { patch: patch }).then(function (res) {
          setBusy("");
          setConfirmServer(null);
          setGithubTokenInput("");
          if (store && res && res.state) store.apply(res.state);
          setNote({
            tone: "ok",
            text: res && res.disconnected ? "设置已保存，原来的账户都已断开，请重新连接。" : "设置已保存。",
          });
        }, function (err) {
          setBusy("");
          setConfirmServer(null);
          setNote({ tone: "err", text: errorText(err, "保存设置失败。") });
        });
      }

      function onSaveClick() {
        var trimmedServer = String(serverUrl || "").trim().replace(/\/+$/, "").replace(/\/api$/i, "");
        var currentServer = String(state.serverUrl || "").trim().replace(/\/+$/, "").replace(/\/api$/i, "");
        if (trimmedServer !== currentServer && state.accounts && state.accounts.length > 0) {
          setConfirmServer({ busy: false, error: "" });
          return;
        }
        doSave(false);
      }

      function clearGhToken() {
        setBusy("clear-gh");
        setNote(null);
        var clearPatch = { clearGithubToken: true };
        callRpc(connection(), "saveSettings", { patch: clearPatch }).then(function (res) {
          setBusy("");
          setGithubTokenInput("");
          if (store && res && res.state) store.apply(res.state);
          setNote({ tone: "ok", text: "已清除已保存的 GitHub Token。" });
        }, function (err) {
          setBusy("");
          setNote({ tone: "err", text: errorText(err, "清除失败。") });
        });
      }

      var ghStatus = state.githubTokenSource === "stored"
        ? "已保存在本机凭据库（留空则保持不变）"
        : state.githubTokenSource === "env"
          ? "当前正使用环境变量 GITHUB_TOKEN"
          : "未配置（仅公有仓库可读；私有仓库需填只读 PAT）";

      return h("div", { className: "knu-form" },
        noteBlock(note),
        h("label", { className: "knu-field" },
          h("span", { className: "knu-label" }, "Kaneo 服务器地址"),
          h("input", {
            type: "url",
            className: "knu-input",
            "aria-label": "服务器地址",
            placeholder: "http://49.234.186.241:3245",
            value: serverUrl,
            disabled: !!busy,
            onChange: function (e) { setServerUrl(e.target.value); },
          }),
        ),
        h("label", { className: "knu-field" },
          h("span", { className: "knu-label" }, "项目与 GitHub 仓库映射（可选，每行一条：项目名或代号 = owner/repo @main）"),
          h("textarea", {
            className: "knu-textarea",
            "aria-label": "项目与 GitHub 仓库映射",
            placeholder: "lvyue = myorg/contract-sure @main\nsales = myorg/sales-system @dev",
            value: repoText,
            disabled: !!busy,
            onChange: function (e) { setRepoText(e.target.value); },
          }),
        ),
        h("label", { className: "knu-field" },
          h("span", { className: "knu-label" }, "GitHub API 地址（可选，默认官方 https://api.github.com）"),
          h("input", {
            type: "url",
            className: "knu-input",
            "aria-label": "GitHub API 地址",
            placeholder: "https://api.github.com",
            value: githubApiUrl,
            disabled: !!busy,
            onChange: function (e) { setGithubApiUrl(e.target.value); },
          }),
        ),
        h("label", { className: "knu-field" },
          h("span", { className: "knu-label" }, "GitHub Token（可选，用于读取私有仓库分支 Diff：" + ghStatus + "）"),
          h("input", {
            type: "password",
            className: "knu-input",
            "aria-label": "GitHub Token",
            placeholder: state.githubTokenSource === "stored" ? "已保存（如需替换请重新粘贴）" : "github_pat_...",
            value: githubTokenInput,
            disabled: !!busy,
            onChange: function (e) { setGithubTokenInput(e.target.value); },
          }),
        ),
        h("div", { className: "knu-row" },
          h("button", { type: "button", className: "knu-btn knu-btn-outline knu-btn-sm", disabled: !!busy, onClick: testServer }, busy === "test" ? "测试中…" : "测试连接"),
          h("button", { type: "button", className: "knu-btn knu-btn-primary knu-btn-sm", disabled: !!busy, onClick: onSaveClick }, busy === "save" ? "保存中…" : "保存设置"),
          state.githubTokenSource === "stored"
            ? h("button", { type: "button", className: "knu-btn knu-btn-ghost knu-btn-sm knu-btn-danger", disabled: !!busy, onClick: clearGhToken }, "清除 GitHub Token")
            : null,
        ),
        confirmServer ? h(ConfirmDialog, {
          title: "更换 Kaneo 服务器地址？",
          message: "更换服务器地址会断开全部账户，之后需要在新服务器重新连接。",
          confirmLabel: "断开并保存",
          danger: true,
          busy: busy === "save",
          error: "",
          onCancel: function () { setConfirmServer(null); },
          onConfirm: function () { doSave(true); },
        }) : null,
      );
    }

    function AccountPanel(props) {
      var store = props.store;
      var services = props.services;
      var snap = useAccountSnapshot(store, 15000);
      var state = snap.state;
      var [auth, setAuth] = useState(null);
      var [apiKeyOpen, setApiKeyOpen] = useState(false);
      var [apiKeyInput, setApiKeyInput] = useState("");
      var [apiKeyBusy, setApiKeyBusy] = useState(false);
      var [settingsOpen, setSettingsOpen] = useState(!!props.settingsOpen);
      var [busyId, setBusyId] = useState("");
      var [confirm, setConfirm] = useState(null);
      var [notice, setNotice] = useState(null);

      function connection() {
        return serviceOf(services, "connection");
      }

      function setActive(account) {
        if (busyId) return;
        setBusyId(account.id);
        setNotice(null);
        callRpc(connection(), "setActiveAccount", { accountId: account.id }).then(function (res) {
          setBusyId("");
          if (store && res && res.state) store.apply(res.state);
          setNotice({ tone: "ok", text: "已切换当前账户为：" + fullName(account) + "。" });
        }, function (err) {
          setBusyId("");
          setNotice({ tone: "err", text: errorText(err, "切换账户失败。") });
        });
      }

      function disconnect() {
        var cur = confirm;
        if (!cur || cur.busy) return;
        setConfirm({ account: cur.account, busy: true, error: "" });
        callRpc(connection(), "disconnectAccount", { accountId: cur.account.id }).then(function (res) {
          if (store && res && res.state) store.apply(res.state);
          setConfirm(null);
          setNotice({ tone: "ok", text: "已断开 " + fullName(cur.account) + "。" });
        }, function (err) {
          setConfirm({ account: cur.account, busy: false, error: errorText(err, "断开失败。") });
        });
      }

      function submitApiKey() {
        var trimmed = String(apiKeyInput || "").trim();
        if (!trimmed) {
          setNotice({ tone: "err", text: "请先粘贴 Kaneo API Key。" });
          return;
        }
        setApiKeyBusy(true);
        setNotice(null);
        callRpc(connection(), "connectWithApiKey", { apiKey: trimmed }).then(function (res) {
          setApiKeyBusy(false);
          setApiKeyInput("");
          setApiKeyOpen(false);
          if (store && res && res.state) store.apply(res.state);
          setNotice({ tone: "ok", text: "已通过 API Key 连接：" + fullName(res && res.account) + "。" });
        }, function (err) {
          setApiKeyBusy(false);
          setNotice({ tone: "err", text: errorText(err, "API Key 连接失败。") });
        });
      }

      var accounts = state && Array.isArray(state.accounts) ? state.accounts : [];
      var activeId = state ? state.activeAccountId : null;
      var listBody;
      if (!state && snap.status === "error") {
        listBody = h("div", { className: "knu-stack" },
          h("p", { className: "knu-note knu-note-err", role: "alert" }, "读取账户失败：" + (snap.error || "未知错误")),
          h("div", null, h("button", { type: "button", className: "knu-btn knu-btn-outline knu-btn-sm", onClick: function () { if (store) store.refresh().catch(noop); } }, "重试")),
        );
      } else if (!state) {
        listBody = h("p", { className: "knu-muted knu-inline", role: "status" }, h("span", { className: "knu-spinner" }), "正在读取账户…");
      } else if (!accounts.length) {
        listBody = h("div", { className: "knu-empty" },
          h("p", null, "还没有连接 Kaneo 研发看板账户。连接后即可在小智办公里直接录需求、提 Bug、改需求、核验分支进度和出周期统计。"),
          h("div", { className: "knu-row" },
            h("button", { type: "button", className: "knu-btn knu-btn-primary knu-btn-sm", onClick: function () { setAuth({}); } }, icon("plus", 13), "浏览器一键授权"),
            h("button", { type: "button", className: "knu-btn knu-btn-outline knu-btn-sm", onClick: function () { setApiKeyOpen(!apiKeyOpen); } }, "使用 API Key 连接"),
          ),
        );
      } else {
        listBody = h("div", { className: "knu-stack" },
          h("ul", { className: "knu-list", "aria-label": "已连接的账户" },
            accounts.map(function (acc) {
              var isActive = acc.id === activeId;
              var ok = acc.status === "ok";
              return h("li", { key: acc.id, className: "knu-account" },
                h("span", { className: "knu-avatar" + (ok ? "" : " knu-avatar-off") }, (displayName(acc).charAt(0) || "K").toUpperCase()),
                h("div", { className: "knu-account-main" },
                  h("div", { className: "knu-account-name" },
                    h("span", null, displayName(acc)),
                    isActive ? h("span", { className: "knu-tag knu-tag-ok" }, "当前使用") : null,
                    !ok ? h("span", { className: "knu-tag knu-tag-warn" }, "授权已失效") : null,
                  ),
                  h("div", { className: "knu-account-meta" }, (acc.email || acc.userId) + " · " + (acc.authType === "api-key" ? "API Key" : "浏览器授权")),
                ),
                h("div", { className: "knu-account-side" },
                  !isActive && ok
                    ? h("button", { type: "button", className: "knu-btn knu-btn-outline knu-btn-sm", disabled: !!busyId, onClick: function () { setActive(acc); } }, "切换")
                    : null,
                  !ok
                    ? h("button", { type: "button", className: "knu-btn knu-btn-primary knu-btn-sm", onClick: function () { setAuth({ account: acc }); } }, "重新授权")
                    : null,
                  h("button", { type: "button", className: "knu-btn knu-btn-ghost knu-btn-sm knu-btn-danger", disabled: !!busyId, onClick: function () { setConfirm({ account: acc, busy: false, error: "" }); } }, "断开"),
                ),
              );
            }),
          ),
          h("div", { className: "knu-row" },
            h("button", { type: "button", className: "knu-btn knu-btn-outline knu-btn-sm", onClick: function () { setAuth({}); } }, icon("plus", 13), "连接另一个账户"),
            h("button", { type: "button", className: "knu-btn knu-btn-ghost knu-btn-sm", onClick: function () { setApiKeyOpen(!apiKeyOpen); } }, "使用 API Key 连接"),
          ),
        );
      }

      var credentialNote = state ? CREDENTIAL_NOTES[state.credentialStoreKind] : "";

      return h("div", { className: "knu" },
        h("style", null, UI_CSS),
        notice ? h("div", { style: { marginBottom: "12px" } }, noteBlock(notice)) : null,
        h("section", { className: "knu-section" },
          h("div", { className: "knu-section-head" },
            h("h3", { className: "knu-section-title" }, "已连接的账户"),
            accounts.length ? h("span", { className: "knu-section-hint" }, accounts.length + " 个") : null,
          ),
          listBody,
          apiKeyOpen ? h("div", { className: "knu-form" },
            h("label", { className: "knu-field" },
              h("span", { className: "knu-label" }, "粘贴 Kaneo 个人 API Key（在 Kaneo「设置 → 账户 → API Keys」生成，保存后不再回显）"),
              h("input", {
                type: "password",
                className: "knu-input",
                "aria-label": "Kaneo API Key",
                placeholder: "输入或粘贴 API Key",
                value: apiKeyInput,
                disabled: apiKeyBusy,
                onChange: function (e) { setApiKeyInput(e.target.value); },
              }),
            ),
            h("div", { className: "knu-row" },
              h("button", { type: "button", className: "knu-btn knu-btn-primary knu-btn-sm", disabled: apiKeyBusy, onClick: submitApiKey }, apiKeyBusy ? "验证并连接中…" : "验证并连接"),
              h("button", { type: "button", className: "knu-btn knu-btn-ghost knu-btn-sm", disabled: apiKeyBusy, onClick: function () { setApiKeyOpen(false); setApiKeyInput(""); } }, "取消"),
            ),
          ) : null,
        ),
        h("section", { className: "knu-section" },
          h("button", {
            type: "button",
            className: "knu-disclosure",
            "aria-expanded": settingsOpen,
            onClick: function () { setSettingsOpen(!settingsOpen); },
          }, h("span", null, "服务器与 GitHub 设置"), icon("chevron")),
          settingsOpen
            ? (state ? h(SettingsForm, { store: store, services: services, state: state }) : h("p", { className: "knu-muted" }, "读取到状态后才能修改设置。"))
            : null,
        ),
        credentialNote ? h("p", { className: "knu-foot-note" }, icon("lock", 14), h("span", null, credentialNote)) : null,
        auth ? h(AuthorizeDialog, {
          store: store,
          services: services,
          title: auth.account ? "重新授权" : "连接 Kaneo 研发看板账户",
          intro: auth.account ? "请在打开的 Kaneo 页面里用 " + fullName(auth.account) + " 登录并批准授权。" : null,
          onClose: function () { setAuth(null); },
          onApproved: function (acc) {
            if (acc) setNotice({ tone: "ok", text: "已连接：" + fullName(acc) + "。" });
          },
        }) : null,
        confirm ? h(ConfirmDialog, {
          title: "断开 " + fullName(confirm.account) + "？",
          message: "断开后会删除本机保存的该账户凭据，之后需要重新授权或填入 API Key 才能使用。",
          confirmLabel: "断开连接",
          danger: true,
          busy: confirm.busy,
          error: confirm.error,
          onCancel: function () { setConfirm(null); },
          onConfirm: disconnect,
        }) : null,
      );
    }

    function ManageDialog(props) {
      return h(Modal, {
        title: "管理 · 研发看板",
        dismissOnBackdrop: true,
        onClose: props.onClose,
        body: h(AccountPanel, { store: props.store, services: props.services }),
      });
    }

    function DetailActions(props) {
      var store = props.store;
      var services = props.services;
      useAccountSnapshot(store, 15000);
      var [manageOpen, setManageOpen] = useState(false);
      var launcher = usePromptLauncher(store, services);
      return h("span", { className: "knu knu-actions" },
        h("style", null, UI_CSS),
        h("button", { type: "button", className: "knu-btn knu-btn-outline knu-btn-sm", onClick: function () { setManageOpen(true); } }, icon("user", 13), "管理"),
        h("button", { type: "button", className: "knu-btn knu-btn-primary knu-btn-sm", disabled: launcher.checking, onClick: function () { launcher.launch(TRY_PROMPT); } }, icon("spark", 13), "试用"),
        manageOpen ? h(ManageDialog, { store: store, services: services, onClose: function () { setManageOpen(false); } }) : null,
        launcher.dialogs,
      );
    }

    function DetailBadge(props) {
      var snap = useAccountSnapshot(props.store, 15000);
      var state = snap.state;
      if (!state) return null;
      var active = activeAccountOf(state);
      var tag;
      if (active && active.status === "ok") {
        tag = h("span", { className: "knu-tag knu-tag-ok knu-tag-dot", title: fullName(active) }, "已连接 · " + displayName(active));
      } else if (active) {
        tag = h("span", { className: "knu-tag knu-tag-warn", title: fullName(active) }, "授权已失效");
      } else {
        tag = h("span", { className: "knu-tag knu-tag-neutral" }, "未连接");
      }
      return h("span", { className: "knu", style: { display: "inline-flex" } }, h("style", null, UI_CSS), tag);
    }

    function examplesStyle(look) {
      return {
        "--knx-brand-l": look.brand[0], "--knx-brand-d": look.brand[1],
        "--knx-on-brand-l": look.onBrand[0], "--knx-on-brand-d": look.onBrand[1],
        "--knx-glow-l": look.glow[0], "--knx-glow-d": look.glow[1],
        "--knx-fallback-l": look.fallback[0], "--knx-fallback-d": look.fallback[1],
      };
    }

    function prefersReducedMotion(win) {
      try { return !!(win && typeof win.matchMedia === "function" && win.matchMedia("(prefers-reduced-motion: reduce)").matches); } catch (_) { return false; }
    }

    function attachPointerGlow(el, win) {
      if (!el || typeof el.addEventListener !== "function" || !win || prefersReducedMotion(win)) return noop;
      var raf = typeof win.requestAnimationFrame === "function" ? win.requestAnimationFrame.bind(win) : null;
      var cancel = typeof win.cancelAnimationFrame === "function" ? win.cancelAnimationFrame.bind(win) : noop;
      if (!raf) return noop;
      var frame = 0;
      var clientX = 0;
      var clientY = 0;
      function paint() {
        frame = 0;
        var box = el.getBoundingClientRect();
        el.style.setProperty("--knx-x", Math.round(clientX - box.left) + "px");
        el.style.setProperty("--knx-y", Math.round(clientY - box.top) + "px");
      }
      function move(event) {
        if (event.pointerType === "touch") return;
        clientX = event.clientX;
        clientY = event.clientY;
        if (!frame) frame = raf(paint);
      }
      function enter(event) {
        if (event.pointerType === "touch") return;
        move(event);
        el.setAttribute("data-glow", "");
      }
      function leave() {
        el.removeAttribute("data-glow");
      }
      el.addEventListener("pointerenter", enter);
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerleave", leave);
      return function () {
        el.removeEventListener("pointerenter", enter);
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerleave", leave);
        if (frame) cancel(frame);
        frame = 0;
      };
    }

    function ExamplesSection(props) {
      var look = EXAMPLES_LOOK;
      var launcher = usePromptLauncher(props.store, props.services);
      var panelRef = useRef(null);
      useEffect(function () {
        return attachPointerGlow(panelRef.current, typeof window === "undefined" ? null : window);
      }, []);
      return h("section", { className: "knu knx", "aria-label": "试试这样问", style: examplesStyle(look) },
        h("style", null, UI_CSS),
        h("style", null, EXAMPLES_CSS),
        h("div", { className: "knx-head" },
          h("h4", { className: "knx-title" }, "试试这样问"),
          h("span", { className: "knx-hint" }, "点一下会打开新对话并填好问题，按回车发送"),
        ),
        h("div", { ref: panelRef, className: "knx-panel" },
          h("div", { className: "knx-glow", "aria-hidden": "true" }),
          h("div", { className: "knx-list" },
            EXAMPLE_PROMPTS.map(function (prompt) {
              return h("button", {
                key: prompt,
                type: "button",
                className: "knx-card",
                disabled: launcher.checking,
                onClick: function () { launcher.launch(prompt); },
              },
                h("span", { className: "knx-text" },
                  h("span", { className: "knx-mention" }, h("img", { src: look.icon, alt: "", width: 16, height: 16 }), look.name),
                  prompt,
                ),
                h("span", { className: "knx-go", "aria-hidden": "true" }, icon("next", 16)),
              );
            }),
          ),
        ),
        launcher.dialogs,
      );
    }

    function SettingsSection(props) {
      var services = props.services;
      return h("div", { className: "knu knu-settings" },
        h("style", null, UI_CSS),
        h("p", { className: "knu-settings-hint" },
          h("span", null, "也可以在插件页的「管理」里管理账户"),
          canOpenPluginPage(services)
            ? h("button", { type: "button", className: "knu-text-btn", onClick: function () { openPluginPage(services); } }, "打开插件页")
            : null,
        ),
        h(AccountPanel, { store: props.store, services: services, settingsOpen: true }),
      );
    }

    function AuthRequiredCard(props) {
      var info = props.info || {};
      var store = props.store;
      var services = props.services;
      var snap = useAccountSnapshot(store, false);
      var [checked, setChecked] = useState(false);
      var [open, setOpen] = useState(false);
      var [connected, setConnected] = useState(null);

      useEffect(function () {
        if (!store) return;
        store.refresh().then(function () { setChecked(true); }, function () { setChecked(true); });
      }, [store]);

      var reason = AUTH_CARD_TITLES[info.reason] ? info.reason : "no-account";
      var active = checked ? activeAccountOf(snap.state) : null;
      var manageLink = canOpenPluginPage(services)
        ? h("button", { type: "button", className: "knu-text-btn", onClick: function () { openPluginPage(services); } }, "去配置（或填 API Key）")
        : null;
      var dialog = open ? h(AuthorizeDialog, {
        store: store,
        services: services,
        approvedHint: "回到对话回复「继续」即可。",
        onClose: function () { setOpen(false); },
        onApproved: function (acc) { setConnected(acc || {}); },
      }) : null;

      var isDone = Boolean(connected || (active && active.status === "ok"));
      var who = connected ? fullName(connected) : active ? fullName(active) : "";

      return h("section", { className: "knu knu-card", "aria-label": "研发看板账户连接" },
        h("style", null, UI_CSS),
        h("span", { className: "knu-card-icon" + (isDone ? " knu-card-icon-ok" : "") }, icon(isDone ? "check" : "alert", 16)),
        h("div", { className: "knu-card-main" },
          h("h3", { className: "knu-card-title" }, isDone ? ("已连接 Kaneo 账户" + (who ? "：" + who : "")) : AUTH_CARD_TITLES[reason]),
          h("p", { className: "knu-card-text" }, isDone ? "现在可以在对话里回复「继续」，刚才的查询或操作就能正常执行。" : (info.message || "请先连接你的 Kaneo 研发看板账户。")),
          isDone ? null : h("div", { className: "knu-card-actions" },
            h("button", { type: "button", className: "knu-btn knu-btn-primary knu-btn-sm", onClick: function () { setOpen(true); } }, "连接账户"),
            manageLink,
          ),
        ),
        dialog,
      );
    }

    function PendingActionCard(props) {
      var item = props.item || {};
      var services = props.services;
      var [localOutcome, setLocalOutcome] = useState(null);
      var [busy, setBusy] = useState("");
      var [error, setError] = useState("");

      var outcome = props.outcome || localOutcome;
      var status = outcome ? outcome.status : "pending";
      var settled = status === "done" || status === "partial" || status === "cancelled";
      var items = Array.isArray(item.items) ? item.items : [];
      var skipped = Array.isArray(item.skipped) ? item.skipped : [];
      var resultById = {};
      if (outcome && Array.isArray(outcome.results)) {
        for (var i = 0; i < outcome.results.length; i++) {
          var r = outcome.results[i];
          if (r && r.id != null) resultById[String(r.id)] = r;
        }
      }

      function connection() {
        return serviceOf(services, "connection");
      }

      function confirm() {
        if (busy || settled) return;
        setBusy("confirm");
        setError("");
        callRpc(connection(), "confirmAction", { actionId: item.actionId }).then(function (res) {
          setBusy("");
          setLocalOutcome({ status: (res && res.status) || "done", results: (res && res.results) || [] });
        }, function (err) {
          setBusy("");
          setError(errorText(err, "删除失败，请重试。"));
        });
      }

      function cancel() {
        if (busy || settled) return;
        setBusy("cancel");
        setError("");
        callRpc(connection(), "cancelAction", { actionId: item.actionId }).then(function () {
          setBusy("");
          setLocalOutcome({ status: "cancelled", results: [] });
        }, function (err) {
          setBusy("");
          setError(errorText(err, "取消失败，请重试。"));
        });
      }

      var pillClass = status === "done" ? "knu-tag knu-tag-ok" : status === "partial" ? "knu-tag knu-tag-warn" : status === "failed" ? "knu-tag knu-tag-err" : "knu-tag knu-tag-neutral";
      var pillText = status === "done" ? "已删除" : status === "partial" ? "部分完成" : status === "cancelled" ? "已取消" : status === "failed" ? "未删除" : "待确认";
      var desc = status === "done"
        ? "已从 Kaneo 看板永久删除。"
        : status === "partial"
          ? "部分任务删除失败，原因见每条右侧。"
          : status === "cancelled"
            ? "已取消，未删除任何任务。"
            : "以下任务将以你的身份从 Kaneo 中永久删除，删除后无法恢复。点「确认删除」后才会执行。";

      return h("section", { className: "knu knu-action-card", "data-pending-action": item.actionId, "aria-label": "确认删除" },
        h("style", null, UI_CSS),
        h("div", { className: "knu-action-head" },
          h("h3", { className: "knu-card-title" }, item.title || "确认删除任务"),
          h("span", { className: pillClass }, pillText),
        ),
        h("p", { className: "knu-card-text", role: settled ? "status" : null }, desc),
        error ? h("p", { className: "knu-note knu-note-err", role: "alert" }, error) : null,
        h("ul", { className: "knu-action-list" }, items.map(function (entry) {
          var r = resultById[String(entry.id)];
          var stateNode = r
            ? h("span", { className: "knu-action-state " + (r.ok ? "knu-action-state-ok" : "knu-action-state-err") }, r.ok ? "已删除" : (r.error || "删除失败"))
            : null;
          return h("li", { key: String(entry.id), className: "knu-action-item" },
            h("span", null, entry.label || String(entry.id)),
            stateNode,
          );
        })),
        !settled && skipped.length
          ? h("p", { className: "knu-note knu-note-warn" }, "已跳过 " + skipped.length + " 条未找到的条目。")
          : null,
        settled ? null : h("div", { className: "knu-row knu-row-end" },
          h("button", { type: "button", className: "knu-btn knu-btn-sm knu-btn-ghost", disabled: !!busy, onClick: cancel }, busy === "cancel" ? "取消中…" : "取消"),
          h("button", { type: "button", className: "knu-btn knu-btn-sm knu-btn-primary knu-btn-danger", disabled: !!busy, onClick: confirm }, busy === "confirm" ? "删除中…" : (status === "failed" ? "重试删除" : "确认删除")),
        ),
      );
    }

    function TurnTail(props) {
      var turn = props.turn;
      var data = turn && turn.data && typeof turn.data.get === "function" ? turn.data.get(KEY) : null;
      if (!data) return null;
      var authRequired = data.authRequired || null;
      var actions = Array.isArray(data.pendingActions) ? data.pendingActions : [];
      var actionStatus = data.actionStatusById || {};
      if (!authRequired && !actions.length) return null;
      var cards = [];
      actions.forEach(function (item) {
        cards.push(h(PendingActionCard, {
          key: "action-" + item.actionId,
          item: item,
          outcome: actionStatus[item.actionId] || null,
          services: props.services,
        }));
      });
      if (authRequired) {
        cards.push(h(AuthRequiredCard, {
          key: "auth-" + String(authRequired.callId || ""),
          info: authRequired,
          store: props.store,
          services: props.services,
        }));
      }
      return cards.length === 1 ? cards[0] : h("div", null, cards);
    }

    // ---- Cordis Client Plugin Entrypoint ----
    exports.inject = ["slots", "connection", "uiConversation"];
    exports.SettingsSection = SettingsSection;
    exports.TurnTail = TurnTail;
    exports.AccountPanel = AccountPanel;
    exports.AuthorizeDialog = AuthorizeDialog;
    exports.AuthRequiredCard = AuthRequiredCard;
    exports.PendingActionCard = PendingActionCard;
    exports.DetailActions = DetailActions;
    exports.DetailBadge = DetailBadge;
    exports.ExamplesSection = ExamplesSection;
    exports.createAccountStore = createAccountStore;
    exports.eventDefinition = eventDefinition;
    exports.TRY_PROMPT = TRY_PROMPT;
    exports.EXAMPLE_PROMPTS = EXAMPLE_PROMPTS;
    exports.EXAMPLES_LOOK = EXAMPLES_LOOK;
    exports.ICON_SVG = ICON_SVG;
    exports.attachPointerGlow = attachPointerGlow;

    exports.apply = function (ctx) {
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

      // 1. settings.section ("研发看板配置")
      slots.inject("settings.section", function () {
        var BoundSettings = function (props) {
          return h(SettingsSection, Object.assign({}, props, { store: store, services: services }));
        };
        return slots.register({
          name: "settings.section",
          id: "kaneo-settings",
          order: 32,
          label: "研发看板配置",
        }, BoundSettings);
      });

      // 2. Plugin detail slots (outer entry holds NO React hooks before ownsSubject)
      var registerDetail = function (slotName, id, Component) {
        slots.inject(slotName, function () {
          var Entry = function (props) {
            return ownsSubject(props && props.subject) ? h(Component, { store: store, services: services }) : null;
          };
          return slots.register({ name: slotName, id: id }, Entry);
        });
      };
      registerDetail("plugins.detail.actions", "kaneo-actions", DetailActions);
      registerDetail("plugins.detail.badge", "kaneo-status", DetailBadge);

      slots.inject("plugins.bundle.config", function () {
        var Examples = function (props) {
          return props && props.view === "page" ? h(ExamplesSection, { store: store, services: services }) : null;
        };
        return slots.register({ name: "plugins.bundle.config", key: PACKAGE_NAME }, Examples);
      });

      // 3. conversation.chat.turnTail ("kaneo-cards")
      var registeredTurnTail = false;
      var registerTurnTail = function (convSvc) {
        if (registeredTurnTail || !convSvc || !convSvc.events || typeof convSvc.events.register !== "function") return;
        registeredTurnTail = true;
        convSvc.events.register(eventDefinition);
        slots.inject("conversation.chat.turnTail", function () {
          var ConnectedTurnTail = function (props) {
            return h(TurnTail, Object.assign({}, props, { store: store, services: services }));
          };
          return slots.register({
            name: "conversation.chat.turnTail",
            id: "kaneo-cards",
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
